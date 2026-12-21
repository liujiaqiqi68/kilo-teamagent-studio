"use strict";
let nativeVersionCache;
const methods=["status","list","get","messages","children"];
const allowedStates=new Set(["idle","busy","retry","scheduled","offline"]);
const finish=new Set(["stop","tool-calls","length","content-filter","error","other","unknown","cancelled","canceled"]);
// Public Kilo session events. Unknown protocol names stay visible as compatibility gaps.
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
const validSession=id=>typeof id==="string"&&/^ses_[\w-]{8,120}$/.test(id);
const requestId=id=>typeof id==="string"&&id.length>0&&id.length<=180;
const directoryKey=value=>typeof value==="string"&&value?
  (process.platform==="win32"?require("node:path").resolve(value).toLowerCase():value):null;
function issue(e){
  const type=e.type==="permission.updated"?"permission.asked":e.type.replace(/^(permission|question)\.v2\./,"$1.");
  if(!issueEvent.has(type))return null;
  const version=e.type.includes(".v2.")?2:1;
  const p=e.properties??(version===2?e.data:null);
  const ask=type.endsWith(".asked"),id=ask?p?.id:p?.requestID??(e.type==="permission.replied"?p?.permissionID:null);
  const valid=requestId(id)&&(validSession(p?.sessionID)||(!ask&&version===1&&p?.sessionID===undefined));
  return {valid,ask,id,session:p?.sessionID,blocking:p?.blocking!==false,version,
    kind:type.startsWith("permission.")?"approval":"question"};
}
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
  const uncertain=new Map(),errors=new Map(),seenFaults=new Map();let unscoped=0;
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
    const p=event?.properties??event?.data??{},id=p.sessionID||p.info?.id;
    if(typeof id==="string"&&/^ses_[\w-]{8,120}$/.test(id)){
      if(uncertain.size>=256)uncertain.delete(uncertain.keys().next().value);
      uncertain.set(id,Date.now());
    }else unscoped=Date.now();
  }
  function errorEvidence(id,info){
    const event=errors.get(id);
    if(!event)return {pending:false,at:0};
    event.sampled=true;
    // Bind every observation independently. The host alone knows which
    // signatures are read, so do not collapse a burst to its last timestamp.
    const candidates=[event,...event.batch].map(e=>bind(e,info)).filter(e=>e.at);
    if(!candidates.length)return {pending:false,at:0};
    const head=candidates[0];
    const first=head.signature?head:candidates.find(e=>e.signature&&
      ((e.linked&&head.linked)||(e.pending&&head.pending)))||head;
    if(!first.signature)return first;
    const other=candidates.filter(e=>e!==first&&(e.signature||e.pending&&!e.localTime));
    const safe=v=>typeof v==="string"&&/^msg_[\w-]{1,120}$/.test(v)?v:"";
    // Send validated turn identities once, never raw error data or SDK ids.
    const peers=other.length?{turn:info.role==="assistant"?safe(info.id):"",
      user:safe(info.role==="user"?info.id:info.parentID),
      rows:other.map(e=>[e.signature,e.at,e.localTime,!!e.linked,!(e.pending&&info.time?.completed&&e.at>info.time.completed)])}:undefined;
    return {...first,peers};
  }
  function bind(event,info){
    const identity={signature:event.signature,localTime:event.localTime};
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
    if(event.bound)return {pending:false,at:event.bound===msg&&failure?event.at:0,linked:event.bound===msg&&!!failure,
      ...(event.bound===msg&&failure?identity:{})};
    if(started>event.at||ended>event.at||
       (event.localTime&&!failure&&info.finish==="stop"&&ended===event.at))return {pending:false,at:0};
    return {pending:true,at:event.at,...identity};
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
          // A replay can arrive after recovery. Many SDK error events carry an id but no timestamp.
          const received=Date.now(),stamp=Number.isSafeInteger(time)&&time>0?Math.min(time,received):received;
          const prior=errors.get(id),localTime=!(Number.isSafeInteger(time)&&time>0&&time<=received);
          const signature=requestId(e.id)?require("node:crypto").createHash("sha256").update(id+"|"+e.id).digest("hex").slice(0,32):"";
          if(signature){
            if(prior&&!seenFaults.has(signature)){
              const saved=[prior,...prior.batch].find(r=>r.signature===signature);
              if(saved){
                if(seenFaults.size>=4096)seenFaults.delete(seenFaults.keys().next().value);
                seenFaults.set(signature,saved.localTime?-saved.at:saved.at);
              }
            }
            if(seenFaults.has(signature)){
              // Accept exactly one time correction, even if a different event
              // has displaced the provisional record in the meantime.
              if(localTime||seenFaults.get(signature)>0)return true;
              seenFaults.set(signature,stamp);
              const match=prior&&[prior,...prior.batch].find(e=>e.signature===signature);
              if(match){
                Object.assign(match,{at:stamp,localTime:false,bound:"",user:""});
                // Use the corrected order for subsequent comparisons too.
                const items=[prior,...prior.batch],head=items.reduce((a,b)=>
                  !b.localTime&&(a.localTime||b.at>a.at)?b:a);
                if(head!==prior){
                  prior.batch=[];
                  errors.set(id,{...head,sampled:prior.sampled,batch:items.filter(x=>x!==head)});
                }
                return true;
              }
            }
            if(seenFaults.size>=4096&&!seenFaults.has(signature))seenFaults.delete(seenFaults.keys().next().value);
            // Negative values denote local receipt time, not host evidence.
            seenFaults.set(signature,localTime?-received:stamp);
          }
          if(errors.size>=256&&!errors.has(id))errors.delete(errors.keys().next().value);
          if(prior?.sampled&&!localTime&&[prior,...prior.batch].some(x=>!x.localTime&&x.at>stamp))return true;
          if(!prior||stamp>prior.at||(!localTime&&prior.localTime)||(signature&&(prior.localTime||localTime||stamp===prior.at))){
            // A later unnumbered copy is weaker evidence than a numbered
            // observation that still binds to this very same assistant.
            const batch=prior?[{...prior,batch:[]},...prior.batch].filter(x=>
              !prior.sampled||!signature||x.localTime!==localTime).slice(0,255):[];
            errors.set(id,{at:stamp,user:"",bound:"",localTime,signature,batch});
          }else if(signature&&!prior.sampled&&prior.batch.length<255)
            prior.batch.push({at:stamp,user:"",bound:"",localTime,signature});
        }else{add(invalidResponses,"session.error");mark(e)}
      }
      if(!sessionEvent.has(e.type)){add(unknownEvents,e.type);mark(e);return false}
      if(e.type==="session.status"&&!allowedStates.has(e.properties?.status?.type)){
        add(unknownStates,e.properties?.status?.type);
        // Scoped status events use the bounded signal cache, so a later
        // explicit state can resolve them without a terminal message.
        if(typeof e.properties?.sessionID==="string"&&/^ses_[\w-]{8,120}$/.test(e.properties.sessionID))return true;
        mark(e);return false;
      }
      return true;
    }
    if(!/^(permission|question)\./.test(e.type))return true;
    const parsed=issue(e);
    if(!parsed){add(unknownEvents,e.type);mark(e);return false}
    if(!parsed.valid){add(invalidResponses,e.type);mark(e)}
    else invalidResponses.delete(e.type);
    return parsed.valid;
  }
  return {snapshot,response,knownTurn,errorEvidence,event,missingMethods,refreshVersion,
    eventClocks:()=>[...seenFaults]};
}
function requestTracker(client,local,run){
  const requests=new Map(),replies=new Map();
  // Keep a separate reverse index exactly as long as a local answer can
  // suppress a replay, even after the general owner cache has rotated.
  const inferred=new Map();
  function forgetReply(key){
    const r=replies.get(key);
    if(r?.localAnswer)inferred.delete(r.kind+"|"+r.id);
    replies.delete(key);
  }
  const services={approval:"permission",question:"question"};
  const coverage={approval:"events-only",question:"events-only"},transport={approval:"none",question:"none"};
  let last=0,revision=0,overflow=false;
  const keyOf=(kind,session,id)=>kind+"|"+session+"|"+id;
  const owners=new Map(),refreshing=new Map(),deleted=new Set(),observed={approval:0,question:0},listedVersions={approval:0,question:0};
  function changed(kind,key){
    const changes=refreshing.get(kind);
    if(!changes)return;
    if(changes.size<16384)changes.add(key);
    else changes.full=true;
  }
  function put(key,item){
    const label=item.kind+"|"+item.id;
    item.events=(item.events||0)|(requests.get(key)?.events||replies.get(key)?.events||0);
    item.witnessed=(requests.get(key)?.witnessed||replies.get(key)?.witnessed||0)|item.sources;
    forgetReply(key);
    if(requests.get(key)?.deferred)item.deferred=true;
    if(owners.size>=8192&&!owners.has(label))owners.delete(owners.keys().next().value);
    const prior=inferred.get(label)??owners.get(label);
    owners.set(label,owners.has(label)&&prior!==item.session?null:item.session);
    // A late second owner invalidates the earlier unscoped local inference.
    if(prior&&prior!==item.session){
      const oldKey=keyOf(item.kind,prior,item.id),old=replies.get(oldKey);
      if(old?.localAnswer&&!deleted.has(prior)){
        changed(item.kind,oldKey);
        put(oldKey,{...old,localAnswer:false,eventAt:Date.now(),listed:0,sources:old.witnessed});
        revision++;
      }
    }
    // Four independent 2048-row lists and a second generation can overlap during refresh.
    if(requests.size>=16384&&!requests.has(key)){overflow=true;requests.delete(requests.keys().next().value)}
    requests.set(key,item);
  }
  function retire(key,{kind,id,session},explicit=false){
    const prior=requests.get(key)??replies.get(key);
    requests.delete(key);
    // Ignore replayed asks. Absence from a list is only provisional: a later
    // authoritative list may restore it immediately without an arbitrary delay.
    if(replies.size>=4096&&!replies.has(key))forgetReply(replies.keys().next().value);
    forgetReply(key);
    replies.set(key,{kind,id,session,explicit,witnessed:prior?.witnessed||0,events:prior?.events||0});
  }
  function legacyReply(kind,id,session){
    if(owners.get(kind+"|"+id)!==session)return;
    const ref=keyOf(kind,session,id),item=requests.get(ref);
    if(!item||!(item.witnessed&1))return;
    if(item.listed&&(item.witnessed!==1||(listedVersions[kind]&1)))return;
    for(const other of requests.values())if(other.id===id&&other.kind===kind&&other.session!==session)return;
    for(const other of replies.values())if(other.id===id&&other.kind===kind&&other.session!==session)return;
    retire(ref,item);replies.get(ref).localAnswer=true;inferred.set(kind+"|"+id,session);revision++;
  }
  function event(e){
    if(e.type==="session.deleted"){
      const session=e.properties?.info?.id??e.properties?.session?.id??e.properties?.sessionID;
      if(!validSession(session))return;
      if(deleted.size>=4096&&!deleted.has(session))deleted.delete(deleted.values().next().value);
      deleted.add(session);
      for(const kind of Object.keys(services))changed(kind,session);
      for(const [key,item] of requests)if(item.session===session){retire(key,item,true);revision++}
      return;
    }
    const info=issue(e);
    if(!info?.valid)return;
    const {kind,id,version}=info;
    observed[kind]|=version;
    if(!(listedVersions[kind]&version)&&coverage[kind]==="list+events")coverage[kind]="events-only";
    let session=info.session;
    if(!session){
      // Legacy v1 replies may omit sessionID. Never guess between matching requests.
      session=owners.get(kind+"|"+id);
      if(!session)return;
      // An ID without session identity is only a local hint. Never turn it into a
      // cross-window close or discard an in-flight list that could disambiguate it.
      last=0;
      const ref=keyOf(kind,session,id);
      if(!requests.has(ref))return;
      if(refreshing.has(kind)||(requests.get(ref).listed&&(listedVersions[kind]&1)))requests.get(ref).deferred=true;
      else legacyReply(kind,id,session);
      return;
    }
    const key=keyOf(kind,session,id);
    if(deleted.has(session)){retire(key,{kind,id,session},true);return}
    if(info.ask){
      const retired=replies.get(key);
      if(!info.blocking||retired?.explicit||retired?.localAnswer||(retired?.events&version))return;
      const prior=requests.get(key);
      if(prior?.events&version)return;
      if(!prior)revision++;
      changed(kind,key);put(key,{id,kind,session,eventAt:Date.now(),events:version,listed:prior?.listed||0,sources:(prior?.sources||0)|version});
    }else{
      if(replies.get(key)?.explicit)return;
      // A different observer may be the only one that received the matching ask.
      revision++;
      changed(kind,key);retire(key,{kind,id,session},true);
    }
  }
  async function refresh(){
    const now=Date.now();if(now-last<4400)return;last=now;
    await Promise.all(Object.entries(services).map(async([kind,service])=>{
      const api=client?.[service],native=client?._client,v2=client?.v2?.[service]?.request;
      const typed=typeof api?.list==="function";
      const lists=[];
      if(typed||typeof native?.get==="function"){
        lists.push([1,signal=>typed?api.list({query:{directory:local},signal}):
          native.get({url:"/"+service,query:{directory:local},signal,throwOnError:false})]);
      }
      if(typeof v2?.list==="function")lists.push([2,signal=>v2.list({location:{directory:local}},{signal})]);
      if(!lists.length){listedVersions[kind]=0;coverage[kind]="events-only";transport[kind]="none";return}
      transport[kind]=lists.map(([v])=>v===2?"sdk-v2":typed?"sdk":"rest").join("+");
      if(refreshing.has(kind))return;
      const changes=new Set();refreshing.set(kind,changes);
      const results=await Promise.allSettled(lists.map(async([version,read])=>{
        const r=await run(read),rows=version===2?r?.data?.data:r?.data;
        if([404,405].includes(r?.response?.status))return null;
        if(r?.response?.status>=400)throw Error("pending request list unavailable");
        if(version===2&&directoryKey(r?.data?.location?.directory)!==directoryKey(local))throw Error("pending request location mismatch");
        if(r?.error||!Array.isArray(rows)||rows.length>2048||
          !rows.every(x=>x&&validSession(x.sessionID)&&requestId(x.id)))throw Error("pending request list unavailable");
        return {version,rows};
      }));
      refreshing.delete(kind);
      if(changes.size)last=0;
      if(changes.full){coverage[kind]="list-unavailable";return}
      let covered=0,failed=false,unsupported=0;
      const present=new Map();
      for(const [index,result] of results.entries()){
        if(result.status==="rejected"){failed=true;continue}
        if(!result.value){unsupported|=lists[index][0];continue}
        const {version,rows}=result.value;
        covered|=version;
        for(const item of rows){
          const key=keyOf(kind,item.sessionID,item.id);
          if(item.blocking===false||deleted.has(item.sessionID)||changes.has(item.sessionID)||(changes.has(key)&&!requests.has(key))||replies.get(key)?.explicit)continue;
          const prior=requests.get(key);
          present.set(key,(present.get(key)||0)|version);
          put(key,{id:item.id,kind,session:item.sessionID,eventAt:prior?.eventAt||0,
            listed:(prior?.listed||0)|version,sources:(prior?.sources||0)|version});
        }
      }
      // An empty v1 list cannot revoke a v2-only request, or vice versa.
      listedVersions[kind]=covered;
      let eventOnly=results.some(r=>r.status==="fulfilled"&&!r.value)||!!(observed[kind]&~covered);
      for(const [key,item] of requests)if(item.kind===kind){
        if(now-item.eventAt>2200&&!changes.has(key)&&!changes.has(item.session)){
          // When all lists that have confirmed a request agree it has closed, discard its mirrored events.
          if(item.listed&&!(item.listed&~covered)&&!(item.sources&~(covered|unsupported))&&!present.has(key)){retire(key,item);continue}
          // A failed poll can outlast a mirror on a different protocol. Keep
          // the original listing as provenance until a confirming list responds.
          item.sources=((item.sources|item.listed)&~covered)|(present.get(key)||0);
        }
        if(!item.sources)retire(key,item);
        else if(!(item.sources&covered))eventOnly=true;
      }
      for(const item of requests.values())if(item.kind===kind&&item.deferred){
        delete item.deferred;legacyReply(kind,item.id,item.session);
      }
      coverage[kind]=failed?"list-unavailable":covered&&!eventOnly?"list+events":"events-only";
    }));
  }
  function bySession(){
    const result=new Map();
    for(const req of requests.values())if(req.kind==="approval"||!result.has(req.session))result.set(req.session,req.kind);
    return result;
  }
  return {requests,event,refresh,bySession,deletedSessions:()=>[...deleted],closed:()=>[...replies.values()].filter(r=>r.explicit),
    revision:()=>revision,coverage:()=>overflow?{approval:"list-unavailable",question:"list-unavailable"}:{...coverage},transport:()=>({...transport})};
}
// Only the explicitly opened team's native Swarm feed. No session text, tool
// outputs or board writes. Never relay a raw SDK exception to the panel.
function boardLine(value,limit){
  if(typeof value!=="string")return "";
  const line=value.slice(0,4096).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g," ").trim();
  if(/(?:bearer\s|sk-[\w-]{6}|gh[pousr]_|github_pat_|tskey-|AKIA[A-Z0-9]|-----BEGIN|password|passphrase|cookie|access[_ -]?key|api[_ -]?key|authorization|secret|token\s*["':=]|密钥|口令|密码|凭据|https?:\/\/|[a-z]:[\\/]|\\\\|[\w-]{32,}|\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b)/i.test(line))
    return "〔含疑似敏感信息，已隐藏〕";
  return line.length>limit?line.slice(0,limit)+"…":line;
}
const transientCode=code=>[408,425,429].includes(code)||(code>=500&&code<600&&code!==501);
const temporaryError=e=>e?.message==="sdk-timeout"||e?.name==="AbortError"||e?.name==="TimeoutError"||
  /^(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|UND_ERR_[A-Z_]+|fetch failed|sdk-unavailable)(?:\s|$)/i.test(e?.code||e?.cause?.code||e?.message||"")||
  transientCode(Number(/^sdk-(\d{3})$/.exec(e?.message||"")?.[1]||e?.response?.status||e?.status));
async function readBoard(client,directory,id,run,owned){
  const unavailable={state:"unavailable"};
  if(!/^ses_[A-Za-z0-9_-]{8,120}$/.test(id))return unavailable;
  const native=typeof client?.kilocode?.sessionBoard==="function";
  // The plugin entrypoint in Kilo 7.x supplies the v1 client. Reuse its
  // configured transport for the same GET. No separate server or credentials.
  const transport=client?._client;
  if(!native&&typeof transport?.get!=="function")return {state:"unsupported"};
  try{
    try{if(!await owned())return unavailable}
    catch(error){
      // A slow reader has not acquired any text or contradicted a peer.
      if(temporaryError(error))
        return {state:"temporary"};
      return unavailable;
    }
    let reply;
    try{reply=await run(signal=>native?
      client.kilocode.sessionBoard({directory,sessionID:id,limit:40},{signal}):
      transport.get({url:"/kilocode/session/"+id+"/board",query:{directory,limit:40},throwOnError:false,signal}),800)}
    catch(error){
      if(temporaryError(error))
        return await owned()?{state:"temporary"}:unavailable;
      return unavailable;
    }
    if(!reply?.data&&transientCode(reply?.response?.status))
      return await owned()?{state:"temporary"}:unavailable;
    if([404,405,501].includes(reply?.response?.status))
      return await owned()?{state:"unsupported"}:unavailable;
    const b=reply?.data;
    if(reply?.error||b?.ownerSessionID!==id||!Array.isArray(b.messages)||b.messages.length>40||
      !Number.isSafeInteger(b.revision)||b.revision<0||typeof b.hasMore!=="boolean")return unavailable;
    const rows=[],seen=new Set();
    for(const m of b.messages){
      if(!m||typeof m.id!=="string"||!m.id||seen.has(m.id)||!Number.isSafeInteger(m.timestamp)||
         m.timestamp<0||m.timestamp>8640000000000000||typeof m.from!=="string"||typeof m.to!=="string"||
         !["INFO","ASK","HOLD","VETO","RESULT"].includes(m.type)||typeof m.body!=="string")return unavailable;
      seen.add(m.id);
      const alias=(name,raw)=>raw==="main"?"主控":raw==="ALL"?"全体":boardLine(name,40)||(/^ses_/.test(raw)?"成员 · "+boardLine(raw.slice(-6),6):boardLine(raw,36));
      rows.push({from:alias(m.fromLabel,m.from),to:alias(m.toLabel,m.to),kind:m.type,at:m.timestamp,
        body:boardLine(m.body,460),reply:typeof m.reply_to==="string"&&!!m.reply_to});
    }
    return await owned()?{state:"ready",revision:b.revision,more:b.hasMore,rows:rows.reverse()}:unavailable;
  }catch{return unavailable}
}
// Preserve event order even when a concurrent session list takes longer than
// status(). Callers receive an immutable-in-practice sample, not live map entries.
function makeSessionSignals(){
  const facts=new Map(),isPause=t=>t==="offline"||t==="scheduled";
  let serial=0,inFlight=null;
  function note(id,type,at,sequence,prior=facts.get(id)){
    const running=type==="busy"||type==="retry";
    // One recovery epoch spans busy and retry. A change of pause kind starts a new pause.
    // A fresh run also follows a long implicit idle or a cold start.
    const resumed=running?(prior?.resumed||at):0;
    const since=isPause(type)&&prior?.type===type?prior.since:resumed||at;
    const phaseSince=prior?.type===type?prior.phaseSince:at;
    // An agreeing poll confirms the state but does not renew event retention.
    const eventAt=sequence?at:prior?.type===type?prior.eventAt:undefined;
    const retainEvent=!sequence&&prior?.type===type&&eventAt!==undefined&&at-eventAt<=15000;
    const entry={type,since,phaseSince,seen:at,resumed,eventAt,
      sequence:retainEvent?prior.sequence:sequence,consumed:retainEvent&&!!prior.consumed};
    if(facts.size>=16384&&!facts.has(id))facts.delete(facts.keys().next().value);
    facts.set(id,entry);return entry;
  }
  return {
    begin(){
      inFlight={serial,changes:new Map(),count:0};
      return serial;
    },
    remove(id){facts.delete(id);inFlight?.changes.delete(id)},
    supersede(id,held){
      // A new turn observed during a missing poll ends the held epoch.
      // Never erase a newer event received while messages were in flight.
      const current=facts.get(id);
      if(held?.held&&current&&current.sequence===held.sequence&&current.seen===held.seen&&current.type===held.type)
        facts.delete(id);
    },
    event(id,type,at){
      if(!allowedStates.has(type))type="unknown";
      const seq=++serial;
      // Also apply events immediately: a failed poll may never call merge.
      if(inFlight){
        if(++inFlight.count<=32768){
          if(!inFlight.changes.has(id))inFlight.changes.set(id,{before:facts.get(id)||null,events:[]});
          inFlight.changes.get(id).events.push({type,at,seq});
        }else inFlight=null; // Fail back to the bounded live map on an event flood.
      }
      note(id,type,at,seq);
    },
    merge(input,at,cut,consume=true){
      const rows=Object.create(null),changes=inFlight?.serial===cut?inFlight.changes:null;
      inFlight=null;
      for(const [id,raw] of Object.entries(input)){
        if(!/^ses_[a-zA-Z0-9_-]{8,120}$/.test(id))continue;
        const last=facts.get(id),pending=changes?.get(id);
        // Replay the full transition order from the pre-poll boundary. Later
        // duplicate events update freshness but never restart the same epoch.
        const type=allowedStates.has(raw.type)?raw.type:"unknown";
        if(pending){
          let entry=note(id,type,Math.min(at,pending.events[0].at),0,pending.before);
          for(const e of pending.events)entry=note(id,e.type,e.at,e.seq,entry);
          if(type===entry.type&&at>entry.seen){
            entry={...entry,seen:at};
            facts.set(id,entry);
          }
          rows[id]=entry;continue;
        }
        if(last&&last.sequence>cut){rows[id]=last;continue}
        rows[id]=note(id,type,at,0);
      }
      for(const [id,last] of facts){
        if(rows[id])continue;
        if(last.sequence>cut){rows[id]=last;continue}
        // Kilo drops idle entries. Only retain a short grace interval for
        // explicit transitions, without extending timestamps on a missed poll.
        if(at-last.seen>15000||(last.type!=="unknown"&&!isPause(last.type)&&(last.eventAt===undefined||at-last.eventAt>15000))){facts.delete(id);continue}
        // An event just before the poll still deserves one ancestry lookup.
        rows[id]={...last,held:true,discoverOnce:!!last.sequence&&!last.consumed};
      }
      if(consume)for(const [id,row] of Object.entries(rows)){
        const fact=facts.get(id);
        if(fact?.sequence&&!fact.consumed&&fact.sequence===row.sequence)
          facts.set(id,{...fact,consumed:true});
      }
      return rows;
    }
  };
}
module.exports={probe,requestTracker,readBoard,makeSessionSignals};
