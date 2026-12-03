"use strict";
const fs=require("node:fs/promises"), native=require("node:fs"), path=require("node:path"),os=require("node:os"),http=require("node:http"),crypto=require("node:crypto");
const protocol=1;
const localRoot=()=>process.env.LOCALAPPDATA||path.join(os.homedir(),".local","share");
const normalized=p=>process.platform==="win32"?path.resolve(p).toLowerCase():path.resolve(p);
const hash=p=>crypto.createHash("sha256").update(normalized(p),"utf8").digest("hex").slice(0,32);
async function realProject(p){return fs.realpath(p)}
async function hasTeam(p){try{return(await fs.stat(path.join(p,".kilo","agents","teamagent.md"))).isFile()}catch{return false}}
function parseConfig(raw){
  // JSONC comments and trailing commas may be present in an existing Kilo config. Keep strings intact.
  const text=raw.replace(/^\uFEFF/,"").replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,s=>s.startsWith('"')?s:" ")
    .replace(/"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g,s=>s.startsWith('"')?s:"");
  try{return JSON.parse(text)}catch{return null}
}
function listsPlugin(raw,spec){
  if(!raw.includes(spec))return false;
  const list=parseConfig(raw)?.plugin;
  return Array.isArray(list)&&list.some(v=>(Array.isArray(v)?v[0]:v)===spec);
}
async function prepareBridge(project,source){
  const root=await realProject(project);
  if(!await hasTeam(root))return "no-team";
  const dir=path.join(root,".kilo","teamagent-studio");
  const files=[
    {src:source,name:"view.js",spec:"./.kilo/teamagent-studio/view.js"},
    {src:path.join(path.dirname(source),"personal.cjs"),name:"personal.cjs",spec:"./.kilo/teamagent-studio/personal.cjs"},
    {src:path.join(path.dirname(source),"effort.cjs"),name:"effort.cjs",spec:"./.kilo/teamagent-studio/effort.cjs"}
  ];
  for(const d of [path.join(root,".kilo"),dir]){
    const stat=await fs.lstat(d).catch(e=>{if(e.code==="ENOENT")return null;throw e});
    if(stat&&(!stat.isDirectory()||stat.isSymbolicLink()||normalized(await fs.realpath(d))!==normalized(d)))return "conflict";
    if(!stat)await fs.mkdir(d,{recursive:true});
  }
  let added=false;
  for(const f of files){
    f.dst=path.join(dir,f.name);f.bytes=await fs.readFile(f.src);
    const st=await fs.lstat(f.dst).catch(e=>{if(e.code==="ENOENT")return null;throw e});
    if(st&&(st.isSymbolicLink()||!st.isFile()||!(await fs.readFile(f.dst)).equals(f.bytes)))return "conflict";
    f.exists=!!st;
  }
  for(const f of files.filter(f=>!f.exists)){
    try{await fs.copyFile(f.src,f.dst,native.constants.COPYFILE_EXCL);added=true}catch(e){if(e.code!=="EEXIST")throw e}
    const st=await fs.lstat(f.dst);
    if(!st.isFile()||st.isSymbolicLink()||!(await fs.readFile(f.dst)).equals(f.bytes))return "conflict";
  }
  const choices=["kilo.jsonc","kilo.json","opencode.jsonc","opencode.json"].map(n=>path.join(root,n));
  // A 1.1 viewer keeps its original project plugin and registration. Use a free entry for the personal router.
  for(let attempt=0;attempt<=choices.length;attempt++){
    const missing=new Set(files.map(f=>f.spec)),available=[];
    for(const file of choices){
      const st=await fs.lstat(file).catch(e=>{if(e.code==="ENOENT")return null;throw e});
      if(!st){available.push(file);continue}
      if(!st.isFile()||st.isSymbolicLink())continue;
      const raw=await fs.readFile(file,"utf8");for(const spec of missing)if(listsPlugin(raw,spec))missing.delete(spec);
    }
    if(!missing.size)return added?"added":"installed";
    if(!available.length)return "config-full";
    const registration=JSON.stringify({$schema:"https://app.kilo.ai/config.json",plugin:[...missing]},null,2)+"\n";
    try{await fs.writeFile(available[0],registration,{flag:"wx"});return "added"}catch(e){if(e.code!=="EEXIST")throw e}
    await new Promise(resolve=>setTimeout(resolve,75));
  }
  return "config-full";
}
function safeKey(a,b){if(typeof a!=="string")return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&crypto.timingSafeEqual(x,y)}
function isSnapshot(x){return x&&x.mode==="live"&&["offline","ready","waiting"].includes(x.connection)&&Number.isFinite(x.at)&&Array.isArray(x.children)&&(!x.root||typeof x.root.id==="string")&&(x.connection!=="ready"||!!x.root)}
function prefer(candidate,last,now){
  if(!last||now-last.ts>12000||candidate.instance===last.instance)return true;
  const rank=v=>Number(v.owner===process.pid)*10+(v.snapshot.root?.state==="busy"||v.snapshot.root?.state==="retry"?3:v.snapshot.connection==="ready"?2:v.snapshot.connection==="waiting"?1:0);
  return rank(candidate)>rank(last);
}
async function openFeed(project,{onState,onWaiting}){
  const root=await realProject(project),projectKey=hash(root),id=crypto.randomBytes(16).toString("hex"),key=crypto.randomBytes(32).toString("hex");
  const dir=path.join(localRoot(),"TeamAgentStudio","panels-v1",projectKey);
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const file=path.join(dir,"panel-"+id+".json"),staging=file+".new";
  let closed=false,period=null,last=null,latest=null,writing=null,lastAnnounced="";
  const server=http.createServer(async(req,res)=>{
    const port=server.address()?.port;
    if(req.method!=="POST"||req.url!=="/teamagent/status"||req.headers.host!=="127.0.0.1:"+port||!safeKey(req.headers.authorization,"Bearer "+key)){
      res.writeHead(404,{"Connection":"close"}).end();return;
    }
    const chunks=[];let bytes=0;
    try{
      for await(const c of req){bytes+=c.length;if(bytes>4*1024*1024){res.writeHead(413).end();return}chunks.push(c)}
      const packet=JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if(packet.protocol!==protocol||packet.project!==projectKey||!isSnapshot(packet.snapshot)||typeof packet.instance!=="string"||packet.instance.length>80){res.writeHead(400).end();return}
      if(!closed&&prefer(packet,last,Date.now())){
        last={...packet,ts:Date.now()};latest=packet.snapshot;lastAnnounced="live";onState(latest);
      }
      res.writeHead(204,{"Cache-Control":"no-store"}).end();
    }catch{if(!res.headersSent)res.writeHead(400);res.end()}
  });
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=700;
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve)});
  const port=server.address().port,started=Date.now();
  async function renew(){
    const stamp=Date.now();
    await fs.writeFile(staging,JSON.stringify({protocol,project:projectKey,port,key,until:stamp+18000}),{mode:0o600});
    if(!closed)await fs.rename(staging,file);
    if(closed)return;
    if((last&&stamp-last.ts>14000)||(!last&&stamp-started>5500)){
      const reason=last?"lost":"startup";
      if(lastAnnounced!==reason){latest=null;lastAnnounced=reason;onWaiting(reason)}
    }
  }
  async function close(){
    if(closed)return;closed=true;clearInterval(period);server.closeAllConnections?.();server.close();
    if(writing)await writing.catch(()=>{});
    await Promise.all([file,staging].map(f=>fs.unlink(f).catch(()=>{})));
  }
  try{
    await renew();
    period=setInterval(()=>{if(writing||closed)return;writing=renew().catch(()=>{if(!closed)onWaiting("local-error")}).finally(()=>{writing=null})},2000);period.unref?.();
  }catch(e){await close();throw e}
  return {close,current:()=>latest};
}
module.exports={hasTeam,prepareBridge,openFeed,realProject,parseConfig};

