// Project-local Kilo plugin. Only exports a summary of TeamAgent sessions to an open local panel.
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { request } from "node:http";

const id = "teamagent-studio-session-view-v3";
const protocol = 3;
const sleepTick = 1500;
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
function row(session,message,state,lead=false){
  const info=message?.info||{}, time=info.time||{};
  const agent=lead?"teamagent":str(info.agent||session.agent||(/\(@([^\s()]+) subagent\)\s*$/.exec(session.title||"")||[])[1],100);
  const status=info.error?"failed":state==="retry"?"retry":state==="busy"?"busy":info.finish==="stop"&&time.completed?"finished":info.finish?"incomplete":"waiting";
  const tool=(message?.parts||[]).filter(v=>v.type==="tool").at(-1);
  return {id:session.id,parent:session.parentID||"",role:roleKey(agent),agent,
    title:str((session.title||"").replace(/\s*\(@[^()\s]+ subagent\)\s*$/,"")),
    state:status,model:info.providerID&&info.modelID?str(info.providerID+"/"+info.modelID,300):"",
    variant:str(info.variant,40),tool:str(tool?.tool,48),started:Number(session.time?.created)||0,
    updated:Math.max(Number(session.time?.updated)||0,Number(time.created)||0,Number(time.completed)||0),
    ended:["failed","finished"].includes(status)&&time.completed?Number(time.completed):null};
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
async function plugin({client,directory}){
  const local=await fs.realpath(directory).catch(()=>path.resolve(directory)), project=normalized(local);
  const key=dirKey(local),leaseDir=path.join(userDir(),"TeamAgentStudio","panels-v1",key);
  const runtag=randomUUID(), sessionCache=new Map(), lookupCache=new Map(), branchCache=new Map(), humanRequests=new Map();
  let busy=false,timer,closed=false,routeTime=0,routes={};
  const registry=globalThis[Symbol.for("teamagent.studio.project.instances.v3")]||=new Map();
  const previous=registry.get(project);if(previous)previous();
  const same=s=>s&&sid(s.id)&&s.directory&&normalized(s.directory)===project;
  async function get(method,options={}){
    const res=await client.session[method]({...options,query:{directory:local,...(options.query||{})}});
    if(res?.error||res?.data==null)throw new Error("sdk-"+(res?.response?.status||"unavailable"));
    return res.data;
  }
  async function last(s,states){
    const stamp=s.time?.updated||0, active=states[s.id]?.type&&states[s.id].type!=="idle";
    const saved=sessionCache.get(s.id);
    if(!active&&saved&&saved.stamp===stamp&&saved.terminal)return saved.value;
    const messages=await get("messages",{path:{id:s.id},query:{limit:4}});
    const item=messages.filter(m=>m.info?.role==="assistant").sort((a,b)=>(b.info.time?.created||0)-(a.info.time?.created||0))[0]||null;
    // Keep only status fields, never message bodies, attachments, reasoning or tool inputs.
    let value=null;
    if(item){const i=item.info;value={info:{role:i.role,agent:i.agent,time:{created:i.time?.created,completed:i.time?.completed},error:Boolean(i.error),finish:i.finish,modelID:i.modelID,providerID:i.providerID,variant:i.variant},parts:(item.parts||[]).filter(p=>p.type==="tool").slice(-1).map(p=>({type:"tool",tool:p.tool}))}}
    if(sessionCache.size>500)sessionCache.clear();
    if(value)sessionCache.set(s.id,{stamp,terminal:!!(item.info.time?.completed&&(item.info.finish==="stop"||item.info.error)),value});
    return value;
  }
  const parents=new Map();
  async function pendingByRoot(teams){
    const ids=new Set(teams.map(t=>t.record.id)), totals=new Map();
    for(const [requestID,req] of humanRequests){
      let id=req.session;
      const seen=new Set();
      while(id&&!ids.has(id)&&!seen.has(id)){
        seen.add(id);
        if(!parents.has(id)){
          let item;
          try{item=await get("get",{path:{id}})}catch{break}
          if(!same(item))break;
          if(parents.size>1500)parents.clear();
          parents.set(id,item.parentID||"");
        }
        id=parents.get(id);
      }
      if(ids.has(id)){
        if(!totals.has(id))totals.set(id,[]);
        // Share only an opaque identity, so two hosts can deduplicate one pending request.
        totals.get(id).push(createHash("sha256").update(req.kind+"|"+requestID).digest("hex").slice(0,32));
      }
    }
    return totals;
  }
  async function discover(watches){
    const now=Date.now();
    if(now-routeTime>15000){routes=await configured(local);routeTime=now}
    const [states,all]=await Promise.all([get("status"),get("list",{query:{roots:true,limit:60}})]);
    const candidates=new Map(all.filter(s=>same(s)&&!s.parentID&&!s.time?.archived).map(s=>[s.id,s]));
    // Older pinned roots may lie outside the discovery window. Only use the exact local project.
    for(const id of watches.filter(id=>id&&!candidates.has(id))){
      try{
        const session=await get("get",{path:{id}});
        if(same(session)&&!session.parentID&&!session.time?.archived)candidates.set(id,session);
      }catch(e){if(!/sdk-(404|410)/.test(String(e)))throw e}
    }
    const working=s=>["busy","retry"].includes(states[s.id]?.type);
    const roots=[...candidates.values()].sort((a,b)=>Number(working(b))-Number(working(a))||(b.time?.updated||0)-(a.time?.updated||0)||a.id.localeCompare(b.id));
    const found=await limited(roots,5,async session=>{
      const cached=lookupCache.get(session.id);
      if(!working(session)&&cached?.stamp===session.time?.updated&&!cached.isTeam)return null;
      let msg;
      try{msg=await last(session,states)}catch(e){if(/sdk-(404|410)/.test(String(e)))return null;throw e}
      const agent=msg?.info?.agent||session.agent;
      if(agent||!working(session)){if(lookupCache.size>500)lookupCache.clear();lookupCache.set(session.id,{stamp:session.time?.updated,isTeam:agent==="teamagent"})}
      if(agent!=="teamagent")return null;
      const record=row(session,msg,states[session.id]?.type,true);
      return {session,record};
    });
    const teams=found.filter(Boolean);
    const waiting=new Map([...humanRequests.values()].map(x=>[x.session,x.kind]));
    for(const {record} of teams)if(waiting.has(record.id)&&!["finished","failed"].includes(record.state))record.state=waiting.get(record.id);
    return {states,teams,now,pending:await pendingByRoot(teams)};
  }
  async function collect(context,watch){
    const {states,teams,now}=context;
    const choice=watch?teams.find(t=>t.session.id===watch):teams[0];
    const snap={mode:"live",connection:"waiting",watch,at:now,routes,root:null,children:[],
      roots:teams.map(({session,record})=>({id:record.id,title:record.title,state:record.state,attention:(context.pending.get(record.id)||[]).length,requestKeys:context.pending.get(record.id)||[],updated:record.updated,ended:record.ended})),
      hint:watch?"固定的会话在当前 Kilo 实例中不可用，可切回自动跟随。":"在 Kilo 选择 Teamagent 并发送任务。"};
    if(!choice)return snap;
    const chosen=choice.session;
    snap.root={...choice.record};snap.connection="ready";snap.hint="";
    let level=[{s:chosen,r:snap.root}];const seen=new Set([chosen.id]);
    while(level.length){
      const groups=await limited(level,6,async({s,r})=>{
        const stamp=s.time?.updated,done=["finished","failed"].includes(r.state);
        const cachedLeaf=branchCache.get(s.id);
        if(s.id!==chosen.id&&done&&cachedLeaf?.stamp===stamp&&cachedLeaf.until>Date.now())return [];
        const list=await get("children",{path:{id:s.id}});
        if(done&&!list.length){if(branchCache.size>500)branchCache.clear();branchCache.set(s.id,{stamp,until:Date.now()+4500})}
        return list.filter(x=>same(x)&&x.parentID===s.id);
      });
      const fresh=groups.flat().filter(x=>{if(seen.has(x.id))return false;seen.add(x.id);return true});
      level=await limited(fresh,6,async s=>({s,r:row(s,await last(s,states),states[s.id]?.type)}));
      snap.children.push(...level.map(x=>x.r));
    }
    if(humanRequests.size){
      const attention=new Map([...humanRequests.values()].map(x=>[x.session,x.kind]));
      for(const item of [snap.root,...snap.children]){
        if(attention.has(item.id)&&!["failed","finished"].includes(item.state))item.state=attention.get(item.id);
      }
    }
    return snap;
  }
  async function tick(){
    if(closed||busy)return;busy=true;
    try{
      const names=await fs.readdir(leaseDir).catch(()=>[]),now=Date.now(),leases=[];
      for(const file of names.filter(n=>/^panel-[a-f0-9]{32}\.json$/.test(n))){
        try{const raw=await fs.readFile(path.join(leaseDir,file),"utf8");if(raw.length>1024)continue;const req=JSON.parse(raw);
          if(req.protocol===protocol&&Number.isSafeInteger(req.revision)&&req.revision>=0&&(!req.watch||sid(req.watch))&&req.project===key&&Number.isInteger(req.port)&&req.port>0&&req.port<65536&&/^[a-f0-9]{64}$/.test(req.key)&&Number.isSafeInteger(req.until)&&req.until>now&&req.until<now+60000)leases.push(req);
        }catch{}
      }
      if(!leases.length)return;
      const watches=[...new Set(leases.map(l=>l.watch||""))];
      let context,unavailable;
      try{context=await discover(watches)}catch(error){unavailable=error}
      await limited(watches,3,async watch=>{
        let snapshot;
        try{
          if(unavailable)throw unavailable;
          snapshot=await collect(context,watch);
        }catch(error){
          snapshot={mode:"live",connection:"offline",watch,at:Date.now(),routes,roots:[],root:null,children:[],hint:"Kilo 会话状态暂不可读（"+(/sdk-[0-9]{3}/.exec(String(error))?.[0]||"SDK")+"），正在重连。"};
        }
        if(!closed)await Promise.all(leases.filter(l=>(l.watch||"")===watch).map(l=>post(l,{protocol,project:key,revision:l.revision,instance:runtag,owner:process.ppid,snapshot})));
      });
    }finally{busy=false}
  }
  const stop=()=>{closed=true;clearInterval(timer);if(registry.get(project)===stop)registry.delete(project)};
  registry.set(project,stop);
  timer=setInterval(()=>{tick().catch(()=>{})},sleepTick);timer.unref?.();
  return {event:async({event})=>{
    const p=event.properties||{};
    if(event.type==="server.instance.disposed"&&(!p.directory||normalized(p.directory)===project)){stop();return}
    if(["session.created","session.updated","session.deleted"].includes(event.type)){
      const session=p.info||p.session;
      if(sid(session?.parentID))branchCache.delete(session.parentID);
      if(event.type==="session.deleted"&&sid(session?.id)){
        sessionCache.delete(session.id);lookupCache.delete(session.id);branchCache.delete(session.id);parents.delete(session.id);
      }
    }
    if((event.type==="permission.asked"||event.type==="question.asked")&&sid(p.sessionID)&&typeof p.id==="string"&&p.blocking!==false){
      if(humanRequests.size>=2048)humanRequests.delete(humanRequests.keys().next().value);
      humanRequests.set(p.id,{session:p.sessionID,kind:event.type==="permission.asked"?"approval":"question"});
    }else if(["permission.replied","question.replied","question.rejected"].includes(event.type)){
      humanRequests.delete(p.requestID);
    }
  }};
}
export default {id,server:plugin};

