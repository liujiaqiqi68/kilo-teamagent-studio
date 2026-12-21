// User-installed Kilo plugin for an explicitly enrolled local project.
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import managedWorkflow from "./workflow-tools.cjs";
import {probe,requestTracker,readBoard,makeSessionSignals} from "./sdk-compat.cjs";
import { createHash, randomUUID } from "node:crypto";
import { request } from "node:http";

const id = "teamagent-studio-session-view-v3";
const protocol = 4;
const leaseCheckMs=1000;
const fallbackMs=4500;
const eventBatchMs=220;
const str = (v, n=160) => typeof v === "string" ? v.replace(/[\x00-\x1f\x7f]+/g," ").trim().slice(0,n) : "";
const sid = v => typeof v === "string" && /^ses_[A-Za-z0-9_-]{8,120}$/.test(v);
function normalized(file) { const p=path.resolve(file); return process.platform==="win32" ? p.toLowerCase() : p; }
const roleKey=a=>a==="teamagent"?"lead":/^teamagent-(web|api|vision|review)$/.test(a)?a.slice(10):a?"role:"+str(a,100):"pending";
const userDir=()=>process.env.LOCALAPPDATA||path.join(os.homedir(),".local","share");
const dirKey=p=>createHash("sha256").update(normalized(p),"utf8").digest("hex").slice(0,32);
async function limited(items,limit,fn){
  const output=new Array(items.length);let next=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(next<items.length){const i=next++;output[i]=await fn(items[i])}}));
  return output;
}
function reportedModelRoute(provider,model){
  if(typeof provider!=="string"||typeof model!=="string"||!model||model!==model.trim()||
     !/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*$/u.test(provider)||
     /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(model))return "";
  const route=provider+"/"+model;
  return route.length<=320?route:"";
}
function row(session,message,observation,lead,capabilities,signals){
  const observed=observation?.type,pause=observation;
  const pauseAt=pause?.since;
  const info=message?.info||{}, time=info.time||{};
  const agent=lead?"teamagent":str(info.agent||session.agent||(/\(@([^\s()]+) subagent\)\s*$/.exec(session.title||"")||[])[1],100);
  const completed=Number.isFinite(time.completed)&&time.completed>0?time.completed:null;
  const turnStart=Number.isSafeInteger(time.created)&&time.created>0?time.created:0;
  const fault=capabilities.errorEvidence(session.id,info),eventAt=fault.at;
  // A new assistant turn or terminal message overrides a held (missing) sample.
  const agentStart=info.role==="assistant"?turnStart:message?.assistantStart||0;
  const closedTurn=info.role==="assistant"&&completed&&
    (info.error||info.finish&&info.finish!=="tool-calls");
  const transitioned=pause?.held&&observed!=="idle"&&observed!=="unknown"&&
    ((observed==="offline"||observed==="scheduled")&&agentStart>pause.seen||
      closedTurn&&completed>pause.seen||message?.assistantStop>pause.seen);
  if(transitioned)signals.supersede(session.id,observation);
  const state=transitioned?undefined:observed;
  // A partial historical message may never acquire a completion timestamp.
  const failureAt=completed||(fault.linked&&eventAt)||turnStart;
  let status="waiting";
  if(!capabilities.knownTurn(state,info.finish,session.id,completed))status="unknown";
  // A live pause is not a terminal result from an earlier turn. Do not forward status payloads.
  else if((state==="scheduled"||state==="offline")&&
     (!(info.error||info.finish==="error")||failureAt<pauseAt))
    status=fault.pending?"incomplete":state;
  else if((state==="busy"||state==="retry")&&pause?.resumed&&(completed||info.error||info.finish==="error")&&failureAt<pause.phaseSince)
    status=fault.pending?"incomplete":state;
  else if(info.error||info.finish==="error")status="failed";
  else if(state==="busy"||state==="retry")status=state;
  else if(fault.pending)status="incomplete";
  else if(info.finish==="stop"&&completed)status="finished";
  else if(info.finish)status="incomplete";
  const tool=(message?.parts||[]).filter(v=>v.type==="tool").at(-1);
  return {id:session.id,parent:session.parentID||"",role:roleKey(agent),agent,
    title:str((session.title||"").replace(/\s*\(@[^()\s]+ subagent\)\s*$/,"")),
    state:status,...(state==="idle"?{idleSignal:true}:{}),
    ...(transitioned&&status==="waiting"?{released:true,stateAt:Math.max(agentStart,message?.assistantStop||0)}:{}),...(state&&pause?.seen?{stateAt:pause.seen,phaseSince:pause.phaseSince,turnAt:turnStart}:{}),model:reportedModelRoute(info.providerID,info.modelID),
    variant:str(info.variant,40),tool:str(tool?.tool,48),started:Number(session.time?.created)||0,
    updated:Math.max(Number(session.time?.updated)||0,Number(time.created)||0,Number(time.completed)||0),
    ended:["failed","finished"].includes(status)&&completed?completed:null,
    ...(status==="incomplete"&&info.finish==="stop"&&completed&&!info.error?{stopAt:completed}:{}),
    ...(status==="failed"&&info.role==="assistant"&&/^msg_[\w-]{1,120}$/.test(info.id||"")?{failureTurn:info.id}:{}),
    ...(status==="failed"||status==="incomplete"?{issueAt:eventAt||completed||turnStart,issueEventAt:eventAt,
      ...(eventAt?{issueSignature:fault.signature,issueLocalTime:fault.localTime,issuePeers:fault.peers}:{}),
      issueUser:!(fault.pending&&completed&&eventAt>completed)&&/^msg_[\w-]{1,120}$/.test((info.role==="user"?info.id:info.parentID)||"")?(info.role==="user"?info.id:info.parentID):"",issueStart:turnStart,
      issueTurn:info.role==="assistant"&&(!fault.pending||fault.linked)&&/^msg_[\w-]{1,120}$/.test(info.id||"")?info.id:""}:{})};
}
async function configured(directory){
  const names=await fs.readdir(path.join(directory,".kilo","agents")).catch(()=>[]);
  const routes=Object.create(null);
  for(const name of names.filter(n=>/^teamagent(?:-[\p{L}\p{N}_.-]+)?\.md$/u.test(n))){
    const full=path.join(directory,".kilo","agents",name);
    const handle=await fs.open(full,"r").catch(()=>null);if(!handle)continue;
    let text="";try{const bytes=Buffer.alloc(8192);const {bytesRead}=await handle.read(bytes,0,bytes.length,0);text=bytes.toString("utf8",0,bytesRead).replace(/^\uFEFF/,"")}finally{await handle.close()}
    const head=/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];if(!head)continue;
    const read=(field)=>{const raw=new RegExp("^"+field+":[ \\t]*(.*)$","m").exec(head)?.[1]?.trim()||"";if(raw.startsWith('"')){try{return String(JSON.parse(raw))}catch{}}return raw.replace(/^'|'$/g,"")};
    const desc=read("description");routes[roleKey(name.slice(0,-3))]={model:str(read("model"),300),variant:str(read("variant"),40),label:str(desc.includes(" · ")?desc.split(" · ")[0]:"",32)};
  }
  return routes;
}
async function post(lease,body){
  return new Promise(resolve=>{
    const bytes=Buffer.from(JSON.stringify(body));
    const req=request({hostname:"127.0.0.1",port:lease.port,path:"/teamagent/status",method:"POST",headers:{
      "authorization":"Bearer "+lease.key,"content-type":"application/json","content-length":bytes.length},agent:false},res=>{res.resume();res.on("end",resolve)});
    req.on("error",resolve);req.setTimeout(3500,()=>req.destroy());req.end(bytes);
  });
}
async function plugin({client,directory,teamAgentActive=async()=>true}){
  const local=await fs.realpath(directory).catch(()=>path.resolve(directory)), project=normalized(local);
  const capabilities=probe(client);
  const key=dirKey(local),leaseDir=path.join(userDir(),"TeamAgentStudio","panels-v1",key);
  const runtag=randomUUID(), sessionCache=new Map(), lookupCache=new Map(), branchCache=new Map();
  const pendingTracker=requestTracker(client,local,runSdk),humanRequests=pendingTracker.requests;
  // Ephemeral, project-local proof only. Never infer an owner from an event
  // alone or expose the request body while status/list is unavailable.
  const waitOwners=new Map(),disputed=new Set(),treeClaims=new Map();
  function checkTrees(samples,context,partial){
    const live=new Map([...humanRequests.values()].map(r=>[requestKey(r),r.session]));
    for(const key of treeClaims.keys())if(!live.has(key))treeClaims.delete(key);
    if(!context)return;
    const complete=new Set(samples.filter(x=>x.snapshot.connection==="ready").map(x=>x.snapshot.root.id));
    for(const [key,id] of live){
      const roots=treeClaims.get(key)||new Set(),owner=context.rootOf(id);
      // A different pin is not a refresh of an earlier contradictory tree.
      for(const root of complete)roots.delete(root);
      const current=new Set(samples.filter(x=>x.verified.has(id)).map(x=>x.verified.get(id)));
      if(complete.has(id))current.add(id);
      // A completed tree plus an independent directory lookup supersedes the
      // former pin. Never drop a conflicting current or unfinished sample.
      if(!partial&&owner&&current.size===1&&current.has(owner)&&complete.has(owner)&&!ambiguous.has(scopeKey(id)))
        roots.clear();
      for(const root of current)roots.add(root);
      if(roots.size)treeClaims.set(key,roots);else treeClaims.delete(key);
      if(ambiguous.has(scopeKey(id))||roots.size>1||(roots.size&&owner!==null&&!roots.has(owner))){
        disputed.add(key);waitOwners.delete(key);
      }else if(owner&&(!roots.size||roots.has(owner)))disputed.delete(key);
    }
  }
  function retainDirectory(s,context,verified){
    const live=new Map([...humanRequests.values()].map(r=>[requestKey(r),r.session]));
    const token=id=>createHash("sha256").update("work|"+id).digest("hex").slice(0,32);
    if(!s.root&&verified.size){
      s.incompleteTree={root:token(verified.values().next().value),children:[...verified.keys()].map(token)};
      s.partialTree=true;s.noDispatch=false;
    }
    s.waitSources=[...live].map(([key,id])=>[key,token(id)]);
    s.ancestry=(context?.ancestry||[]).concat(verified.edges||[]);
    s.ownerTimes={...verified.times,...context?.ownerTimes};
    s.confirmedParentKeys=context?.confirmedParentKeys||[];
    s.deletedSources=pendingTracker.deletedSessions().map(token);
    s.excludedSources=[...excludedSessions].filter(k=>!archived.has(k));
    if(s.excludedSources.length)s.excludedTimes=Object.fromEntries(s.excludedSources.map(k=>[k,excludedTime.get(k)]));
    s.ambiguousSources=[...ambiguous];
    s.archivedSources=[...archived];
    // A completed row can still correct a delayed error at a peer.
    s.eventClocks=capabilities.eventClocks();
    for(const [key,owner] of waitOwners){
      const verified=context&&live.has(key)?context.rootOf(live.get(key)):null;
      if(!live.has(key)||deniedHere.has(owner)||deniedHere.has(live.get(key))||context?.notTeam.has(owner)||(context?.failedRoots.has(owner)&&context.rootOf(owner)===null)||verified===undefined||(verified&&verified!==owner)||
        (context&&context.rootOf(owner)===undefined))waitOwners.delete(key);
    }
    for(const key of disputed)if(!live.has(key))disputed.delete(key);
    if(context){
      const conflicts=new Set();
      const record=(key,owner)=>{
        if(!live.has(key)||disputed.has(key))return;
        const other=context.rootOf(live.get(key));
        if(other!==null&&other!==owner){conflicts.add(key);waitOwners.delete(key)}
        else if(!conflicts.has(key))waitOwners.set(key,owner);
      };
      for(const r of s.roots)for(const key of r.requestKeys||[])record(key,r.id);
      for(const [key,id] of live)if(verified.has(id))record(key,verified.get(id));
      if(s.root)for(const r of [s.root,...s.children])for(const ref of r.pendingRefs||[])
        record(ref.key,s.root.id);
      for(const key of conflicts)disputed.add(key);
    }
    s.conflictedKeys=[...disputed];
    s.excludedKeys=[...live].filter(([,id])=>isOutside(id)||
      (context&&context.rootOf(id)===undefined)).map(([key])=>key);
    const directory=new Map(s.roots.map(r=>[r.id,{...r,requestKeys:new Set(r.requestKeys||[])}]));
    const missing=new Set(context?s.unassignedKeys:live.keys());
    for(const key of s.excludedKeys)missing.delete(key);
    s.cachedWaitKeys=[];
    for(const [key,id] of waitOwners){
      const source=live.get(key);
      if(!context?.rootOf(source)&&!verified.has(source))s.cachedWaitKeys.push(key);
      missing.delete(key);
      if(!directory.has(id))directory.set(id,{id,title:"已确认待办 · 会话暂不可读",state:"unknown",unreadable:true,requestKeys:new Set()});
      directory.get(id).requestKeys.add(key);
    }
    s.roots=[...directory.values()].map(r=>({...r,requestKeys:[...r.requestKeys]}));
    s.unassignedKeys=[...missing];
    if(s.root&&s.treeWaitKeys?.length){
      s.treeWaitKeys=s.treeWaitKeys.filter(k=>!waitOwners.has(k)||waitOwners.get(k)===s.root.id);
      s.partialTree=!!(s.treeActivity||s.treeWaitKeys.length);
      s.noDispatch=!s.partialTree&&s.root.state==="finished"&&!s.children.length;
    }
    if(s.root&&!s.partialTree&&/^部分活动会话归属待核|^子会话列表尚未同步/.test(s.hint||""))s.hint="";
    s.closedRequestKeys=pendingTracker.closed().map(requestKey);
  }
  let busy=false,timer,eventTimer,closed=false,routeTime=0,routes={};
  const lastBoard=new Map(),signals=makeSessionSignals(),excludedTime=new Map();
  let hasPanels=false,dirty=false,lastScan=0,lastLeases="";
  const registry=globalThis[Symbol.for("teamagent.studio.project.instances.v3")]||=new Map();
  const previous=registry.get(project);if(previous)previous();
  const absolute=p=>typeof p==="string"&&path.isAbsolute(p)&&
    (process.platform!=="win32"||path.parse(p).root.length>1);
  const same=s=>s&&sid(s.id)&&absolute(s.directory)&&normalized(s.directory)===project;
  // A failed lookup is not new evidence of project membership. An explicit
  // exclusion lasts until the same lookup verifies the project again.
  const excludedSessions=new Set(),archived=new Set(),ambiguous=new Set(),deniedHere=new Set();
  const scopeKey=id=>createHash("sha256").update("work|"+id).digest("hex").slice(0,32);
  const rejectedBoards=new Set();
  const isOutside=id=>excludedSessions.size>0&&excludedSessions.has(scopeKey(id));
  let scopeFull=false;
  async function runSdk(start,timeout=4500){
    const controller=new AbortController();let watchdog;
    try{
      return await Promise.race([start(controller.signal),new Promise((_,reject)=>{
        watchdog=setTimeout(()=>{controller.abort();reject(Error("sdk-timeout"))},timeout);watchdog.unref?.();
      })]);
    }finally{clearTimeout(watchdog)}
  }
  async function get(method,options={},timeout){
    if(capabilities.missingMethods.length)throw Error("sdk-missing");
    const res=await runSdk(signal=>client.session[method]({...options,query:{directory:local,...(options.query||{})},signal}),timeout);
    if(method==="get"&&sid(options.path?.id)&&(
      res?.data&&(res.data.id!==options.path.id||!same(res.data)||res.data.parentID||res.data.time?.archived)
    ))rejectedBoards.add(options.path.id);
    if(method==="get"&&[401,403,404,410].includes(res?.response?.status)){
      const id=options.path.id;
      // An explicit auth refusal is stronger than a bystander's local 404.
      if(res.response.status===401||res.response.status===403)rejectedBoards.add(id);
      sessionCache.delete(id);branchCache.delete(id);lookupCache.delete(id);
      // No local access is not evidence of a different project at a peer.
      if(deniedHere.size>=16384&&!deniedHere.has(id))scopeFull=true;
      else deniedHere.add(id);
      throw Error("sdk-"+res.response.status);
    }
    if(res?.error||res?.data==null)throw new Error("sdk-"+(res?.response?.status||"unavailable"));
    const value=capabilities.response(method,res.data,{parentID:options.path?.id,same});
    if(method==="get"&&value.id===options.path?.id&&sid(value.id)&&
       absolute(value.directory)){
      deniedHere.delete(value.id);
      if(!same(value)||value.time?.archived){
        const k=scopeKey(value.id);
        if(!isOutside(value.id)){
          if(excludedSessions.size>=16384)scopeFull=true;
          else excludedSessions.add(k);
        }
        if(!same(value)){archived.delete(k);if(!scopeFull)excludedTime.set(k,Date.now())}
        else if(!scopeFull)archived.add(k);
        sessionCache.delete(value.id);lookupCache.delete(value.id);branchCache.delete(value.id);
      }else if(!value.parentID||sid(value.parentID)){
        const k=scopeKey(value.id);excludedSessions.delete(k);excludedTime.delete(k);archived.delete(k);
      }
    }
    return value;
  }
  async function last(s,states,timeout){
    if(scopeFull||isOutside(s.id)||deniedHere.has(s.id))throw Error("session outside project");
    const stamp=s.time?.updated||0, active=states[s.id]?.type&&states[s.id].type!=="idle";
    const saved=sessionCache.get(s.id);
    if(!active&&saved&&saved.stamp===stamp&&saved.parent===s.parentID&&saved.terminal)return saved.value;
    const messages=await get("messages",{path:{id:s.id},query:{limit:4}},timeout);
    const recent=messages.slice().sort((a,b)=>(b.info.time?.created||0)-(a.info.time?.created||0));
    const item=recent.find(m=>m.info.role==="assistant")||null,user=recent.find(m=>m.info.role==="user")?.info;
    // A new user turn can be busy or queued before Kilo creates its first assistant message.
    const assist=item?.info,created=assist?.time?.created||0;
    const newerUser=user&&(!assist||user.time?.created>created||
      (user.time?.created===created&&user.id&&assist.parentID&&user.id!==assist.parentID));
    // A queued prompt can predate the previous assistant's error receipt.
    const failing=assist?.error||assist?.finish==="error";
    const linked=newerUser&&failing&&!assist.time?.completed?capabilities.errorEvidence(s.id,assist):null;
    const failedAfterInput=failing&&(assist.time?.completed||(linked?.linked&&linked.at))>user?.time?.created;
    if(newerUser&&!failedAfterInput){
      sessionCache.delete(s.id);
      return {info:{id:user.id,role:"user",agent:user.agent||s.agent||assist?.agent,time:{created:user.time?.created}},
        assistantStart:Number.isSafeInteger(created)?created:0,
        assistantStop:(assist?.error||assist?.finish&&assist.finish!=="tool-calls")&&Number.isSafeInteger(assist.time?.completed)?assist.time.completed:0,parts:[]};
    }
    // Keep only status fields, never message bodies, attachments, reasoning or tool inputs.
    let value=null;
    if(item){const i=item.info;value={info:{id:i.id,parentID:i.parentID,role:i.role,agent:i.agent,time:{created:i.time?.created,completed:i.time?.completed},error:Boolean(i.error),finish:i.finish,modelID:i.modelID,providerID:i.providerID,variant:i.variant},parts:(item.parts||[]).filter(p=>p.type==="tool").slice(-1).map(p=>({type:"tool",tool:p.tool}))}}
    if(sessionCache.size>500)sessionCache.clear();
    if(active)sessionCache.delete(s.id);
    else if(value)sessionCache.set(s.id,{stamp,parent:s.parentID,terminal:!!(item.info.time?.completed&&(item.info.finish==="stop"||item.info.finish==="error"||item.info.error)),value});
    return value;
  }
  // Status may refer to older roots or children outside the first list page. Only follow
  // live signals and validate every hop in this sample; never scan older conversation bodies.
  const requestKey=r=>createHash("sha256").update(r.kind+"|"+r.session+"|"+r.id).digest("hex").slice(0,32);
  let nextSeed="",nextMessage="",nextPage="",recentTeam="",lastExtra="",lastSeed="",nextRefresh="";
  function rotate(items,id){
    const index=items.findIndex(x=>(x.id||x)===id);
    return index>0?items.slice(index).concat(items.slice(0,index)):items;
  }
  async function liveRoots(candidates,states,failedRoots,links,ownerTimes){
    const lookups=new Map(),active=new Set(),pending=new Map();
    const working=Object.keys(states).filter(id=>sid(id)&&(!states[id]?.held||states[id]?.discoverOnce)&&["busy","retry"].includes(states[id]?.type));
    const requests=[...humanRequests.values()],deadline=Date.now()+1600;
    let partial=false,unknownActivity=false;
    const excluded=new Set(failedRoots),unknownWait=[],unlocatedKeys=[],work=new Set(working);
    async function link(id){
      // Reserve time for messages on roots that resolved before a slow sibling.
      const remaining=deadline-650-Date.now();
      if(remaining<=0||lookups.size>=512){partial=true;return}
      try{
        const requestedAt=Date.now(),item=await get("get",{path:{id}},remaining);
        if(item.id!==id||!absolute(item.directory)){partial=true;return}
        if(!same(item)||item.time?.archived){excluded.add(id);return}
        ownerTimes[scopeKey(id)]=requestedAt;
        if(!item.parentID)candidates.set(id,item);
        else if(sid(item.parentID))links.set(id,item.parentID);
        else partial=true;
      }catch{partial=true}
    }
    const signals=new Set([...requests.map(r=>r.session),...working]);
    const seeds=rotate([...signals],nextSeed);
    // Give the last visible older team one lane. Revalidate its full ancestry now.
    if(signals.has(lastSeed))seeds.unshift(...seeds.splice(seeds.indexOf(lastSeed),1));
    nextSeed="";
    await limited(seeds,6,async seed=>{
      let id=seed;
      const seen=new Set();
      while(id&&!excluded.has(id)&&!candidates.has(id)&&!seen.has(id)){
        seen.add(id);
        if(links.has(id)){id=links.get(id);continue}
        if(!lookups.has(id)){
          if(lookups.size>=512||deadline-650<=Date.now()){partial=true;nextSeed||=seed;break}
          lookups.set(id,link(id));
        }
        await lookups.get(id);id=links.get(id);
      }
    });
    function rootOf(id){
      const seen=new Set();
      while(links.has(id)){
        if(isOutside(id))return undefined;
        if(seen.has(id)){partial=true;return null}
        seen.add(id);id=links.get(id);
      }
      if(isOutside(id))return undefined;
      if(candidates.has(id))return id;
      if(failedRoots.has(id))return null;
      return excluded.has(id)?undefined:null;
    }
    const signaled=new Map(),workingRoots=new Set();
    for(const session of new Set([...working,...requests.map(r=>r.session)])){
      const id=rootOf(session);
      if(id===null&&work.has(session)){
        unknownActivity=true;
        unlocatedKeys.push(createHash("sha256").update("work|"+session).digest("hex").slice(0,32));
      }
      if(id){
        active.add(id);
        if(work.has(session))workingRoots.add(id);
        if(id!==session){
          if(!signaled.has(id))signaled.set(id,new Set());
          signaled.get(id).add(session);
        }
      }
    }
    for(const req of requests){
      const id=rootOf(req.session);
      let ancestor=req.session;
      for(let depth=0;links.has(ancestor)&&depth<links.size;depth++)ancestor=links.get(ancestor);
      if(id===null||failedRoots.has(ancestor))unknownWait.push(requestKey(req));
      if(id){
        if(!pending.has(id))pending.set(id,[]);
        // Share only an opaque identity, so two hosts can deduplicate one pending request.
        pending.get(id).push(requestKey(req));
      }
    }
    const ancestry=[...links].map(([child,parent])=>[scopeKey(parent),scopeKey(child)]);
    const confirmedParentKeys=[];
    for(const id of links.keys())if(rootOf(id)){
      const k=scopeKey(id);ambiguous.delete(k);confirmedParentKeys.push(k);
    }
    return {pending,active,partial,signaled,deadline,unknownWait,unknownActivity,unlocatedKeys,work,workingRoots,rootOf,signals,ancestry,links,confirmedParentKeys};
  }
  async function discover(watches,activity){
    const now=Date.now();
    const listAt=Date.now();
    if(now-routeTime>15000){routes=await configured(local);routeTime=now}
    const beforeStatus=signals.begin();
    const [status,list]=await Promise.allSettled([get("status").then(states=>({states,asOf:Date.now()})),
      get("list",{query:{roots:true,limit:60}})]);
    if(status.status!=="fulfilled")throw status.reason;
    const {asOf}=status.value,states=signals.merge(status.value.states,asOf,beforeStatus,list.status==="fulfilled");
    activity.states=states;activity.asOf=asOf;
    if(list.status!=="fulfilled")throw list.reason;
    const all=list.value;
    if(archived.size)for(const s of all)if(same(s)&&!s.parentID&&!s.time?.archived){
      const k=scopeKey(s.id);if(archived.delete(k)){excludedSessions.delete(k);excludedTime.delete(k)}
    }
    const candidates=new Map(all.filter(s=>same(s)&&!s.parentID&&!s.time?.archived&&!isOutside(s.id)).map(s=>[s.id,s]));
    const links=new Map(),ownerTimes=Object.fromEntries([...candidates.keys()].map(id=>[scopeKey(id),listAt]));
    // Older pinned roots may lie outside the discovery window. Only use the exact local project.
    const failedRoots=new Set();
    const refresh=new Set(watches.filter(Boolean)),until=Date.now()+1200;
    for(const id of candidates.keys())if(deniedHere.has(id))refresh.add(id);
    for(const r of humanRequests.values())if(candidates.has(r.session))refresh.add(r.session);
    for(const [id,state] of Object.entries(states))if(candidates.has(id)&&(!state?.held||state?.discoverOnce)&&["busy","retry"].includes(state?.type))refresh.add(id);
    const rotation=rotate([...refresh],nextRefresh);
    nextRefresh=rotation[6]||"";
    await limited(rotation,6,async id=>{
      candidates.delete(id);
      try{
        if(Date.now()>=until){failedRoots.add(id);return}
        const requestedAt=Date.now(),session=await get("get",{path:{id}},Math.max(1,until-Date.now()));
        if(session.id===id&&same(session)&&!session.time?.archived){
          ownerTimes[scopeKey(id)]=requestedAt;
          if(!session.parentID)candidates.set(id,session);
          else if(sid(session.parentID))links.set(id,session.parentID);
          else failedRoots.add(id);
        }
        else if(session.id!==id||!session.directory)failedRoots.add(id);
      }catch(e){
        if(!/sdk-(404|410)/.test(String(e)))failedRoots.add(id);
      }
    });
    const previousPage=new Set(candidates.keys());
    const live=await liveRoots(candidates,states,failedRoots,links,ownerTimes);
    live.ownerTimes=ownerTimes;
    const working=s=>live.active.has(s.id)||live.pending.has(s.id);
    const rank=s=>live.pending.has(s.id)?2:live.active.has(s.id)?1:0;
    const roots=[...candidates.values()].sort((a,b)=>rank(b)-rank(a)||(b.time?.updated||0)-(a.time?.updated||0)||a.id.localeCompare(b.id));
    const ordinaryDeadline=Date.now()+3500,notTeam=new Set();
    const inspect=async session=>{
      const cached=lookupCache.get(session.id);
      if(cached&&cached.stamp===session.time?.updated&&!cached.isTeam){
        notTeam.add(session.id);
        if(!working(session))return null;
      }
      let msg;
      const initial=previousPage.has(session.id);
      const remaining=(initial?ordinaryDeadline:live.deadline)-Date.now();
      if(remaining<=0){
        if(initial){failedRoots.add(session.id);nextPage||=session.id}
        else{live.partial=true;nextMessage||=session.id}
        return null;
      }
      try{msg=await last(session,states,remaining)}catch(e){
        failedRoots.add(session.id);return null;
      }
      const agent=msg?.info?.agent||session.agent;
      if(typeof agent!=="string"||!agent.trim()){
        if(working(session))failedRoots.add(session.id);
        return null;
      }
      if(lookupCache.size>500)lookupCache.clear();
      lookupCache.set(session.id,{stamp:session.time?.updated,isTeam:agent==="teamagent"});
      if(agent!=="teamagent"){notTeam.add(session.id);return null}
      notTeam.delete(session.id);
      const record=row(session,msg,states[session.id],true,capabilities,signals);
      return {session,record};
    };
    const extra=rotate(roots.filter(s=>!previousPage.has(s.id)),nextMessage);
    const previous=extra.findIndex(s=>s.id===lastExtra);
    if(previous>0)extra.unshift(...extra.splice(previous,1));
    nextMessage="";
    // Resume with the first unprobed root. Reserve capacity even if several pinned
    // windows all point at unresponsive sessions. Display order still follows rank.
    const recent=rotate(roots.filter(s=>previousPage.has(s.id)),nextPage);
    nextPage="";
    const pins=new Set(recent.filter(s=>watches.includes(s.id)).slice(0,2));
    const lastAvailable=recent.find(s=>s.id===recentTeam);
    if(lastAvailable)pins.add(lastAvailable);
    const page=[...pins,...recent.filter(s=>!pins.has(s))];
    const found=await Promise.all([limited(page,5,inspect),limited(extra,5,inspect)]);
    const byId=new Map(found.flat().filter(Boolean).map(t=>[t.session.id,t]));
    const teams=roots.map(s=>byId.get(s.id)).filter(Boolean);
    recentTeam=teams.find(t=>previousPage.has(t.session.id))?.session.id||"";
    lastExtra=teams.find(t=>!previousPage.has(t.session.id))?.session.id||"";
    const target=teams.find(t=>working(t.session))?.session.id;
    lastSeed=target?[...live.signals].find(id=>live.rootOf(id)===target)||"":"";
    const refs=new Map();
    for(const req of humanRequests.values()){
      if(!refs.has(req.session))refs.set(req.session,[]);
      refs.get(req.session).push({key:requestKey(req),kind:req.kind});
    }
    function overlay(item){
      const requests=refs.get(item.id);
      if(!requests)return item;
      return {...item,beforePending:{state:item.state,ended:item.ended},pendingRefs:requests,
        state:requests.some(r=>r.kind==="approval")?"approval":"question",ended:null};
    }
    const unreadable=roots.filter(s=>!byId.has(s.id)&&!notTeam.has(s.id)&&live.active.has(s.id)&&
      (s.agent==="teamagent"||(lookupCache.get(s.id)?.isTeam&&
        lookupCache.get(s.id).stamp===s.time?.updated))&&
      (failedRoots.has(s.id)||live.partial)).map(s=>({id:s.id,title:"活动会话 · 暂不可读",state:"unknown",
        working:live.workingRoots.has(s.id),rootActive:live.work.has(s.id),activeChildren:[...(live.signaled.get(s.id)||[])].filter(id=>live.work.has(id)),
        unreadable:true,attention:live.pending.get(s.id)?.length||0,requestKeys:live.pending.get(s.id)||[],updated:s.time?.updated||0}));
    // We know the local root, but not whether it belongs to Teamagent. Keep only
    // opaque evidence of its unresolved wait. Do not assign it to the shown team.
    const published=new Set([...byId.keys(),...unreadable.map(r=>r.id)]);
    for(const s of roots)if(!published.has(s.id)&&!notTeam.has(s.id)){
      for(const key of live.pending.get(s.id)||[])live.unknownWait.push(key);
    }
    return {states,teams,now:asOf,...live,refs,failedRoots,unreadable,notTeam,partial:live.partial||failedRoots.size>0,
      overlay,closedRequestKeys:pendingTracker.closed().map(requestKey)};
  }
  function catalogue(context,watch){
    return {mode:"live",connection:"waiting",watch,at:context.now,routes,root:null,children:[],
      closedRequestKeys:context.closedRequestKeys,unassignedKeys:context.unknownWait,unlocatedKeys:context.unlocatedKeys,
      roots:context.teams.map(({record})=>context.overlay({id:record.id,title:record.title,state:record.state,idleSignal:record.idleSignal,released:record.released,stateAt:record.stateAt,phaseSince:record.phaseSince,turnAt:record.turnAt,issueStart:record.issueStart,issueAt:record.issueAt,
        working:context.workingRoots.has(record.id),rootActive:context.work.has(record.id),activeChildren:[...(context.signaled.get(record.id)||[])].filter(id=>context.work.has(id)),
        attention:(context.pending.get(record.id)||[]).length,requestKeys:context.pending.get(record.id)||[],updated:record.updated,ended:record.ended})).concat(context.unreadable.map(r=>({...r,requestKeys:[...r.requestKeys]}))),
      hint:watch?"固定的会话在当前 Kilo 实例中不可用，可切回自动跟随。":"在 Kilo 选择 Teamagent 并发送任务。"};
  }
  async function collect(context,watch,follow,verified){
    const {states,teams}=context;
    const choice=watch?teams.find(t=>t.session.id===watch):teams.find(t=>t.session.id===follow)||teams[0];
    const snap=catalogue(context,watch);
    if(context.failedRoots.has(watch)||!watch&&!teams.length&&context.failedRoots.size)
      return {...snap,connection:"offline",hint:watch?"固定会话暂不可读，可切回自动跟随。":"暂时无法读取会话，正在重连。"};
    if(!choice)return snap;
    const chosen=choice.session;
    try { snap.workflow=managedWorkflow.statusOf(local,choice.record.id); snap.plan=managedWorkflow.planOf(local,choice.record.id); } catch { snap.workflow=null; }
    snap.workflowAt=Date.now();
    snap.root={...choice.record};snap.connection="ready";snap.hint="";
    let level=[{s:chosen,r:snap.root}];const seen=new Set([chosen.id]);
    while(level.length){
      const groups=await limited(level,6,async({s,r})=>{
        const stamp=s.time?.updated,done=["finished","failed"].includes(r.state);
        const cachedLeaf=branchCache.get(s.id);
        if(s.id!==chosen.id&&done&&cachedLeaf?.stamp===stamp&&cachedLeaf.until>Date.now())return [];
        const requestedAt=Date.now(),list=await get("children",{path:{id:s.id}});
        if(done&&!list.length){if(branchCache.size>500)branchCache.clear();branchCache.set(s.id,{stamp,until:Date.now()+4500})}
        const verifiedChildren=list.filter(x=>same(x)&&!x.time?.archived&&x.parentID===s.id);
        const retry=verifiedChildren.filter(x=>deniedHere.has(x.id));
        if(retry.length){
          const until=Date.now()+600;
          await limited(retry,3,async x=>{
            const ms=until-Date.now();if(ms<=0)throw Error("sdk-denied");
            const now=await get("get",{path:{id:x.id}},ms);
            if(now.id!==x.id||!same(now)||now.time?.archived||now.parentID!==s.id)throw Error("sdk-denied");
          });
        }
        // Do not lose verified ancestry if a subsequent message read fails.
        for(const child of verifiedChildren){
          verified.set(child.id,chosen.id);
          (verified.edges??=[]).push([scopeKey(s.id),scopeKey(child.id)]);
          (verified.times??={})[scopeKey(child.id)]=requestedAt;
        }
        // A direct negative project/ancestry result disagrees with this tree.
        // Do not fetch messages for such a child, even on a pinned root.
        return verifiedChildren.filter(child=>{
          if(context.links.has(child.id)&&context.links.get(child.id)!==s.id){
            if(ambiguous.size>=16384)scopeFull=true;
            else ambiguous.add(scopeKey(child.id));
            return false;
          }
          if(ambiguous.has(scopeKey(child.id)))return false;
          const owner=context.rootOf(child.id);
          return owner===null||owner===chosen.id;
        });
      });
      const fresh=groups.flat();
      for(const child of fresh){if(seen.has(child.id))capabilities.response("children",null);seen.add(child.id)}
      level=await limited(fresh,6,async s=>({s,r:row(s,await last(s,states),states[s.id],false,capabilities,signals)}));
      snap.children.push(...level.map(x=>x.r));
    }
    snap.root=context.overlay(snap.root);
    snap.children=snap.children.map(context.overlay);
    const missing=[...(context.signaled.get(chosen.id)||[])].filter(id=>!seen.has(id));
    snap.treeWaitKeys=[...context.unknownWait,...missing.flatMap(id=>(context.refs.get(id)||[]).map(r=>r.key))];
    snap.unlocatedActivity=context.unknownActivity;
    snap.treeActivity=context.unknownActivity||missing.some(id=>context.work.has(id));
    if(snap.treeWaitKeys.length||snap.treeActivity){
      snap.partialTree=true;
      snap.hint=missing.length?"子会话列表尚未同步，请回 Kilo 核对待办。":"部分活动会话归属待核，请回 Kilo 检查待办。";
    }
    snap.noDispatch=!snap.partialTree&&snap.root.state==="finished"&&snap.children.length===0;
    return snap;
  }
  // If waits change mid-read, keep the freshly sampled tree. Reconcile the
  // overlays synchronously, marking brand new unknown parents for the next pass.
  // A busy unrelated window must not starve all panel heartbeats.
  function reconcileWaits(snap,context,verified){
    const refs=new Map(),roots=new Map(snap.roots.map(r=>[r.id,r]));
    const visible=new Set(snap.children.map(r=>r.id));
    if(snap.root)visible.add(snap.root.id);
    for(const row of roots.values())row.requestKeys=[];
    const unknown=new Set(),missing=new Set();
    for(const req of humanRequests.values()){
      const key=requestKey(req);
      const id=visible.has(req.session)?snap.root?.id:roots.has(req.session)?req.session:verified.get(req.session)??context?.rootOf(req.session);
      const owner=roots.get(id);
      if(!owner){
        if(!context||(id!==undefined&&!context.notTeam.has(id)))unknown.add(key);
        continue;
      }
      owner.requestKeys.push(key);
      if(snap.root?.id===id&&!visible.has(req.session))missing.add(key);
      if(!refs.has(req.session))refs.set(req.session,[]);
      refs.get(req.session).push({key,kind:req.kind});
    }
    function overlay(row){
      if(!row)return row;
      const {pendingRefs,beforePending,...base}=row;
      if(beforePending)Object.assign(base,beforePending);
      const open=refs.get(row.id);
      return !open?base:{...base,beforePending:{state:base.state,ended:base.ended},pendingRefs:open,
        state:open.some(x=>x.kind==="approval")?"approval":"question",ended:null};
    }
    snap.roots=snap.roots.map(r=>({...overlay(r),attention:r.requestKeys.length}));
    snap.unassignedKeys=[...unknown];snap.closedRequestKeys=pendingTracker.closed().map(requestKey);
    if(!snap.root)return;
    snap.root=overlay(snap.root);snap.children=snap.children.map(overlay);
    snap.treeWaitKeys=[...unknown,...missing];
    snap.partialTree=!!(snap.treeActivity||snap.treeWaitKeys.length);
    snap.noDispatch=!snap.partialTree&&snap.root.state==="finished"&&!snap.children.length;
    if(snap.partialTree&&!snap.hint)snap.hint="部分活动会话归属待核，请回 Kilo 检查待办。";
  }
  function soon(){
    if(!hasPanels||closed||eventTimer||busy)return;
    eventTimer=setTimeout(()=>{eventTimer=null;tick().catch(()=>{})},Math.max(eventBatchMs,550-(Date.now()-lastScan)));
    eventTimer.unref?.();
  }
  async function tick(){
    if(closed||busy)return;busy=true;
    try{
      if(!await teamAgentActive().catch(()=>false)){stop();return}
      rejectedBoards.clear();
      const names=await fs.readdir(leaseDir).catch(()=>[]),now=Date.now(),leases=[];
      for(const file of names.filter(n=>/^panel-[a-f0-9]{32}\.json$/.test(n))){
        try{const raw=await fs.readFile(path.join(leaseDir,file),"utf8");if(raw.length>1024)continue;const req=JSON.parse(raw);
          if(req.protocol===protocol&&Number.isSafeInteger(req.revision)&&req.revision>=0&&(!req.watch||sid(req.watch))&&req.project===key&&Number.isInteger(req.port)&&req.port>0&&req.port<65536&&/^[a-f0-9]{64}$/.test(req.key)&&Number.isSafeInteger(req.until)&&req.until>now&&req.until<now+60000)leases.push({...req,file});
        }catch{}
      }
      hasPanels=leases.length>0;
      if(!hasPanels){lastLeases="";dirty=false;return}
      const target=l=>l.watch||(!l.follow||!sid(l.follow)?"":"auto."+l.follow);
      const fingerprint=leases.map(l=>[l.port,l.revision,target(l),sid(l.board)?l.board:""].join("/")).sort().join(",");
      if(!dirty&&lastLeases===fingerprint&&now-lastScan<fallbackMs)return;
      dirty=false;lastLeases=fingerprint;lastScan=now;
      await Promise.all([capabilities.refreshVersion(),pendingTracker.refresh()]);
      const pendingRevision=pendingTracker.revision();
      // A peer may only know a target by its lease. Revalidate it in this Kilo
      // process even when it falls outside the recent list. This does not pin it.
      const watches=[...new Set(leases.map(l=>l.watch||l.follow).filter(sid))],targets=[...new Set(leases.map(target))];
      let context,unavailable;
      const activity={};
      try{if(scopeFull)throw Error("scope");context=await discover(watches,activity)}catch(error){unavailable=error}
      // Share one in-flight read across auto-follow and pinned views of the same team.
      const pages=new Map(),ready=[];
      const collecting=limited(targets,3,async selection=>{
        const watch=selection.startsWith("auto.")?"":selection,follow=watch?"":selection.slice(5);
        let snapshot;
        const verified=new Map();
        try{
          if(unavailable)throw unavailable;
          snapshot=await collect(context,watch,follow,verified);
        }catch(error){
          snapshot={mode:"live",watch,at:Date.now(),routes,roots:[],root:null,children:[],
            ...(context?catalogue(context,watch):{
              at:activity.asOf||Date.now(),
              unlocatedKeys:Object.entries(activity.states||{}).filter(([id,state])=>sid(id)&&!state?.held&&
                ["busy","retry"].includes(state?.type)).map(([id])=>createHash("sha256").update("work|"+id).digest("hex").slice(0,32)),
              unassignedKeys:[...humanRequests.values()].map(requestKey),
              closedRequestKeys:pendingTracker.closed().map(requestKey)
            }),connection:"offline",hint:"Kilo 会话状态暂不可读（"+(/sdk-(?:[0-9]{3}|timeout)/.exec(String(error))?.[0]||"SDK")+"），正在重连。"};
        }
        const value={selection,watch,snapshot,verified};ready.push(value);return value;
      });
      // Publish available views while an unrelated tree is slow. Never
      // assert completion until all of this sample's ownership checks ran.
      while(!closed&&targets.length>1){
        let timeout;
        try{
          if(await Promise.race([collecting,new Promise(done=>{timeout=setTimeout(()=>done(null),650)})]))break;
        }finally{clearTimeout(timeout)}
        if(ready.length)await publish(ready.map(r=>({...r,snapshot:structuredClone(r.snapshot)})),true);
      }
      const all=await collecting;if(!closed)await publish(all,false);
      async function leaseOpen(l,root){
        if(closed||l.board!==root)return false;
        try{
          const a=JSON.parse(await fs.readFile(path.join(leaseDir,l.file),"utf8"));
          return a.project===key&&a.protocol===protocol&&a.key===l.key&&a.port===l.port&&
            a.revision===l.revision&&a.board===root&&target(a)===target(l)&&a.until>Date.now();
        }catch{return false}
      }
      async function publish(samples,partial){
      if(!await teamAgentActive().catch(()=>false)){stop();return}
      checkTrees(samples,context,partial);
      await limited(samples,3,async({selection,watch,snapshot,verified})=>{
        const changed=pendingRevision!==pendingTracker.revision();
        if(changed){dirty=true;checkTrees(samples,context,partial)}
        if(changed||(!snapshot.root&&verified.size))reconcileWaits(snapshot,context,verified);
        retainDirectory(snapshot,context,verified);
        if(partial){
          snapshot.noDispatch=false;snapshot.partialTree=true;snapshot.treeActivity=true;delete snapshot.unlocatedActivity;
          snapshot.workflow=null;snapshot.hint="其他窗口还在读取，当前进度待核。";
        }
        if(!snapshot.root&&(snapshot.unlocatedKeys?.length||snapshot.unassignedKeys?.length))snapshot.partialTree=true;
        snapshot.compatibility={...capabilities.snapshot(),protocol,pendingCoverage:pendingTracker.coverage(),pendingTransport:pendingTracker.transport()};
        if(context?.partial)snapshot.compatibility.discoveryLimited=true;
        if(snapshot.partialTree){
          if(snapshot.compatibility.status==="available")snapshot.compatibility.status="limited";
          snapshot.compatibility.invalidResponses.push(context?.partial?"session.ancestry":"session.children.pending");
          if(!snapshot.hint)snapshot.hint="部分活动会话未能确认所属项目或主会话，请在 Kilo 核对。";
        }
        if(snapshot.compatibility.missingMethods.length)snapshot.hint="此 Kilo 的公开 SDK 缺少 "+snapshot.compatibility.missingMethods.join("、")+"。会话进度暂不可核实。";
        else if(snapshot.connection==="offline"&&snapshot.compatibility.invalidResponses.includes("session.children"))snapshot.hint="子会话的父子关系、目录或字段无法核实，本轮派单数待确认。";
        else if(snapshot.compatibility.status==="limited"&&!snapshot.hint)snapshot.hint="Kilo 返回了尚未识别的状态或事件，相关进度需要核对。";
        if(scopeFull)snapshot={mode:"live",watch,at:Date.now(),connection:"offline",root:null,children:[],roots:[],scopeFull:true};
        const recipients=leases.filter(l=>target(l)===selection);
        const root=snapshot.root?.id;
        const wants=l=>sid(root)&&l.board===root;
        let board;
        if(!partial&&snapshot.connection==="ready"&&!snapshot.partialTree&&recipients.some(wants)&&
           (pages.has(root)||Date.now()-(lastBoard.get(root)||0)>=1600)){
          let checked=false;
          const owned=async()=>{
            if(closed||scopeFull||isOutside(root)||deniedHere.has(root)||!await teamAgentActive())return false;
            let current;
            try{current=await get("get",{path:{id:root}},400)}
            catch(error){
              // An initial local miss is only absence. On a second check
              // it invalidates the very read we were about to publish.
              if(checked&&deniedHere.has(root))rejectedBoards.add(root);
              throw error;
            }
            if(current.id!==root||!same(current)||current.parentID||current.time?.archived||closed)return false;
            checked=true;
            const valid=await Promise.all(leases.filter(wants).map(l=>leaseOpen(l,root)));
            return !closed&&valid.some(Boolean);
          };
          if(!pages.has(root)){
            if(lastBoard.size>128)lastBoard.clear();
            lastBoard.set(root,Date.now());
            pages.set(root,readBoard(client,local,root,runSdk,owned));
          }
          board=await pages.get(root);
          // The project may have changed during the GET. Never publish the old tree.
          if(isOutside(root)||deniedHere.has(root)||scopeFull){
            snapshot={mode:"live",watch,at:Date.now(),connection:"waiting",root:null,children:[],roots:[],scopeFull};
            retainDirectory(snapshot,null,new Map());board={state:"revoked",id:root};
          }
        }
        if(!closed)await Promise.all(recipients.map(async l=>post(l,{protocol,project:key,revision:l.revision,instance:runtag,owner:process.ppid,snapshot,
          ...(sid(l.board)&&(scopeFull||rejectedBoards.has(l.board)||isOutside(l.board))?
             {board:{state:"revoked",id:l.board}}:sid(l.board)&&deniedHere.has(l.board)?
             {board:{state:"absent",id:l.board}}:board&&wants(l)&&await leaseOpen(l,root)?{board}:{})})));
      });
      }
    }finally{busy=false;if(dirty)soon()}
  }
  const stop=()=>{closed=true;clearInterval(timer);clearTimeout(eventTimer);if(registry.get(project)===stop)registry.delete(project)};
  registry.set(project,stop);
  timer=setInterval(()=>{tick().catch(()=>{})},leaseCheckMs);timer.unref?.();
  const managed=managedWorkflow.createWorkflowTools(client,local,teamAgentActive);
  return {tool:managed.tool,"tool.execute.after":managed.afterTool,"tool.execute.before":managed.beforeTool,event:async({event})=>{
    if(closed)return;
    if(!capabilities.event(event)){dirty=true;soon();return}
    if(/^(?:session|message|permission|question)\./.test(event.type)){dirty=true;soon()}
    const p=event.properties||{};
    if(sid(p.sessionID)&&(event.type==="session.idle"||event.type==="session.status")){
      signals.event(p.sessionID,event.type==="session.idle"?"idle":p.status?.type,Date.now());
      sessionCache.delete(p.sessionID);
    }
    if(event.type==="session.error"||event.type.startsWith("message.")){
      const observed=p.sessionID||p.info?.sessionID||p.part?.sessionID;
      if(sid(observed)){sessionCache.delete(observed);lookupCache.delete(observed)}
    }
    if(event.type==="server.instance.disposed"&&(!p.directory||normalized(p.directory)===project)){stop();return}
    if(["session.created","session.updated","session.deleted"].includes(event.type)){
      const session=p.info||p.session;
      if(sid(session?.parentID))branchCache.delete(session.parentID);
      if(event.type==="session.deleted"&&sid(session?.id)){
        for(const [key,owner] of waitOwners)if(owner===session.id)waitOwners.delete(key);
        sessionCache.delete(session.id);lookupCache.delete(session.id);branchCache.delete(session.id);signals.remove(session.id);
      }
    }
    pendingTracker.event(event);
  }};
}
export default {id,server:plugin};

