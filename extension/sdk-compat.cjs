"use strict";
let nativeVersionCache;
const methods=["status","list","get","messages","children"];
const allowedStates=new Set(["idle","busy","retry"]);
const finish=new Set(["stop","tool-calls","length","content-filter","error","other","unknown","cancelled","canceled"]);
// Public SDK v2 Event union from Kilo 7.8.25 and 7.8.32. Stream payloads only prompt a fresh sample.
const sessionEvent=new Set((
  "compacted created deleted diff drain.interrupted drained error host.availability host.continuation idle "+
  "network.asked network.rejected network.replied network.restored queue.changed status turn.close turn.open updated wakeup "+
  "next.agent.switched next.compaction.delta next.compaction.ended next.compaction.started next.context.updated next.model.switched "+
  "next.moved next.prompt.admitted next.prompt.promoted next.prompted next.reasoning.delta next.reasoning.ended next.reasoning.started "+
  "next.retried next.revert.cleared next.revert.committed next.revert.staged next.shell.ended next.shell.started "+
  "next.step.ended next.step.failed next.step.started next.synthetic next.text.delta next.text.ended next.text.started "+
  "next.tool.called next.tool.failed next.tool.input.delta next.tool.input.ended next.tool.input.started next.tool.progress next.tool.success"
).split(" ").map(name=>"session."+name));
const issueEvent=new Set(["permission.asked","permission.replied","question.asked","question.replied","question.rejected"]);
const name=x=>typeof x==="string"&&/^[\w.-]{1,64}$/.test(x)?x:"unrecognized";
function probe(client){
  const missingMethods=methods.filter(k=>typeof client?.session?.[k]!=="function").map(k=>"session."+k);
  let kiloVersion="unknown",lastVersionAttempt=0;
  async function refreshVersion(){
    if(kiloVersion!=="unknown"||Date.now()-lastVersionAttempt<30000)return;
    lastVersionAttempt=Date.now();
    if(nativeVersionCache){kiloVersion=nativeVersionCache;return}
    const parse=value=>typeof value==="string"&&/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(value.trim())?value.trim():"unknown";
    if(typeof client?.global?.health==="function"){
      let timer;
      try{
        const result=await Promise.race([client.global.health(),new Promise(resolve=>{timer=setTimeout(resolve,500);timer.unref?.()})]);
        kiloVersion=parse(result?.data?.version);
      }catch{}finally{clearTimeout(timer)}
    }
    // Older public SDK bindings omit global.health. Ask the same running Kilo binary for its version.
    if(kiloVersion==="unknown"&&/^kilo(?:\.exe)?$/i.test(require("node:path").basename(process.execPath))){
      const {execFile}=require("node:child_process");
      const cwd=process.env.LOCALAPPDATA||require("node:os").tmpdir();
      kiloVersion=await new Promise(done=>execFile(process.execPath,["--version"],{cwd,windowsHide:true,timeout:2500,maxBuffer:2048,
        env:{...process.env,KILO_PURE:"1",KILO_DISABLE_AUTOUPDATE:"1",KILO_DISABLE_MODELS_FETCH:"1",KILO_DISABLE_TELEMETRY:"1",DO_NOT_TRACK:"1"}},
        (err,stdout)=>done(err?"unknown":parse(stdout))));
    }
    if(kiloVersion!=="unknown")nativeVersionCache=kiloVersion;
  }
  const uncertain=new Map(),errors=new Map();let unscoped=0;
  const unknownStates=new Set(),unknownEvents=new Set(),invalidResponses=new Set();
  function add(set,key){if(set.size<8)set.add(name(key))}
  function snapshot(){return {status:missingMethods.length?"unavailable":unknownStates.size||unknownEvents.size||invalidResponses.size?"limited":"available",
    kiloVersion,missingMethods:[...missingMethods],unknownStates:[...unknownStates],unknownEvents:[...unknownEvents],invalidResponses:[...invalidResponses]}}
  function response(method,data,scope={}){
    let valid=method==="status"?data&&typeof data==="object"&&!Array.isArray(data):method==="get"?data&&typeof data.id==="string":Array.isArray(data);
    if(valid&&method==="status")for(const v of Object.values(data)){
      if(!v||typeof v.type!=="string"){valid=false;break}
      if(!allowedStates.has(v.type))add(unknownStates,v.type);
    }
    if(valid&&method==="messages")valid=data.every(m=>m?.info&&(m.info.role==="user"||m.info.role==="assistant"));
    if(valid&&(method==="children"||method==="list"))valid=data.every(s=>s&&typeof s.id==="string"&&typeof s.directory==="string");
    if(valid&&method==="children"){
      const seen=new Set();
      valid=data.every(s=>{
        if(s.parentID!==scope.parentID||s.id===scope.parentID||seen.has(s.id)||!scope.same?.(s))return false;
        seen.add(s.id);return true;
      });
    }
    if(!valid){add(invalidResponses,"session."+method);throw Error("sdk-shape-"+method)}
    invalidResponses.delete("session."+method);
    return data;
  }
  function mark(event){
    const p=event?.properties||{},id=p.sessionID||p.info?.id;
    if(typeof id==="string"&&/^ses_[\w-]{8,120}$/.test(id)){
      if(uncertain.size>=256)uncertain.delete(uncertain.keys().next().value);
      uncertain.set(id,Date.now());
    }else unscoped=Date.now();
  }
  function errorEvidence(id,info){
    const event=errors.get(id);
    if(!event)return {pending:false,at:0};
    const validMsg=v=>typeof v==="string"&&/^msg_[\w-]{1,120}$/.test(v);
    const started=Number(info.time?.created)||0,ended=Number(info.time?.completed)||0;
    const user=info.role==="user"?info.id:info.parentID;
    if(info.role==="user"&&validMsg(user)&&started&&started<=event.at&&!event.user&&!event.bound)event.user=user;
    if(event.user&&validMsg(user)&&event.user!==user)return {pending:false,at:0};
    const msg=info.role==="assistant"&&validMsg(info.id)?info.id:"";
    const failure=info.error||info.finish==="error";
    if(!event.bound&&failure&&msg&&(!event.user||event.user===user)&&
       started>0&&started<=event.at&&(!ended||ended>=event.at)){
      event.bound=msg;
    }
    if(event.bound)return {pending:false,at:event.bound===msg&&failure?event.at:0,linked:event.bound===msg&&!!failure};
    if(started>event.at||ended>event.at)return {pending:false,at:0};
    return {pending:true,at:event.at};
  }
  function knownTurn(state,reason,id,completed){
    const at=Math.max(unscoped,uncertain.get(id)||0);
    if(at&&(!completed||completed<=at))return false;
    if(state&&!allowedStates.has(state)){add(unknownStates,state);return false}
    if(reason&&!finish.has(reason)){add(unknownStates,"finish."+name(reason));return false}return true;
  }
  function event(e){
    if(!e||typeof e.type!=="string"){add(invalidResponses,"event");mark(e);return false}
    if(e.type.startsWith("session.")){
      if(e.type==="session.error"){
        const id=e.properties?.sessionID,time=e.properties?.timestamp;
        if(typeof id==="string"&&/^ses_[\w-]{8,120}$/.test(id)){
          if(errors.size>=256&&!errors.has(id))errors.delete(errors.keys().next().value);
          const received=Date.now(),stamp=Number.isSafeInteger(time)&&time>0?Math.min(time,received):received;
          if(!errors.has(id)||stamp>errors.get(id).at)errors.set(id,{at:stamp,user:"",bound:""});
        }else{add(invalidResponses,"session.error");mark(e)}
      }
      if(!sessionEvent.has(e.type)){add(unknownEvents,e.type);mark(e);return false}
      if(e.type==="session.status"&&!allowedStates.has(e.properties?.status?.type)){add(unknownStates,e.properties?.status?.type);mark(e);return false}
      return true;
    }
    if(!/^(permission|question)\./.test(e.type))return true;
    if(!issueEvent.has(e.type)){add(unknownEvents,e.type);mark(e);return false}
    const p=e.properties;
    const valid=p&&(/\.asked$/.test(e.type)?typeof p.id==="string"&&typeof p.sessionID==="string":typeof p.requestID==="string");
    if(!valid){add(invalidResponses,e.type);mark(e)}
    return !!valid;
  }
  return {snapshot,response,knownTurn,errorEvidence,event,missingMethods,refreshVersion};
}
function requestTracker(client,local,run){
  const requests=new Map(),replies=new Map(),versions={approval:0,question:0};
  const services={approval:"permission",question:"question"};
  const coverage={approval:"events-only",question:"events-only"},transport={approval:"none",question:"none"};
  let last=0;
  const valid=id=>typeof id==="string"&&/^ses_[\w-]{8,120}$/.test(id);
  const requestId=id=>typeof id==="string"&&id.length>0&&id.length<=180;
  function put(key,item){
    if(requests.size>=2048&&!requests.has(key))requests.delete(requests.keys().next().value);
    requests.set(key,item);
  }
  function event(e){
    const type=e.type,p=e.properties||{};
    const kind=type.startsWith("permission.")?"approval":type.startsWith("question.")?"question":null;
    if(!kind)return;
    if(type==="permission.asked"||type==="question.asked"){
      if(!valid(p.sessionID)||!requestId(p.id)||p.blocking===false)return;
      const key=kind+"|"+p.id;
      if(replies.has(key))return;
      versions[kind]++;put(key,{id:p.id,kind,session:p.sessionID,eventAt:Date.now()});
    }else if(["permission.replied","question.replied","question.rejected"].includes(type)&&requestId(p.requestID)){
      const key=kind+"|"+p.requestID;versions[kind]++;requests.delete(key);
      if(replies.size>=4096)replies.delete(replies.keys().next().value);
      replies.set(key,Date.now()+30000);
    }
  }
  async function refresh(){
    const now=Date.now();if(now-last<4400)return;last=now;
    for(const [key,until] of replies)if(until<=now)replies.delete(key);
    await Promise.all(Object.entries(services).map(async([kind,service])=>{
      const api=client?.[service],native=client?._client;
      const typed=typeof api?.list==="function";
      if(!typed&&typeof native?.get!=="function")return;
      transport[kind]=typed?"sdk":"rest";
      const before=versions[kind];
      try{
        // Two fixed public Kilo routes on its injected transport preserve the original connection and authentication.
        const r=await run(signal=>typed?api.list({query:{directory:local},signal}):
          native.get({url:"/"+service,query:{directory:local},signal,throwOnError:false})),rows=r?.data;
        if(r?.error&&[404,405].includes(r.response?.status)){coverage[kind]="events-only";return}
        if(r?.error||!Array.isArray(rows)||rows.length>2048||
          !rows.every(x=>x&&valid(x.sessionID)&&requestId(x.id)))throw Error("pending request list unavailable");
        if(versions[kind]!==before){last=0;return}
        const present=new Set();
        for(const item of rows){
          const key=kind+"|"+item.id;
          if(item.blocking===false||replies.has(key))continue;
          present.add(key);put(key,{id:item.id,kind,session:item.sessionID,eventAt:requests.get(key)?.eventAt||0});
        }
        for(const [key,item] of requests)
          if(item.kind===kind&&!present.has(key)&&now-item.eventAt>2200)requests.delete(key);
        coverage[kind]="list+events";
      }catch{coverage[kind]="list-unavailable"}
    }));
  }
  function bySession(){
    const result=new Map();
    for(const req of requests.values())if(req.kind==="approval"||!result.has(req.session))result.set(req.session,req.kind);
    return result;
  }
  return {requests,event,refresh,bySession,coverage:()=>({...coverage}),transport:()=>({...transport})};
}
module.exports={probe,requestTracker};
