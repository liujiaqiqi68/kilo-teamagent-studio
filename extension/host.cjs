"use strict";
const fs=require("node:fs/promises"), native=require("node:fs"), path=require("node:path"),os=require("node:os"),http=require("node:http"),crypto=require("node:crypto");
const {combine}=require("./panel-state.cjs");
const protocol=3;
const freshFor=14000;
const validSession=v=>typeof v==='string'&&/^ses_[A-Za-z0-9_-]{8,120}$/.test(v);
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
const configNames=["kilo.jsonc","kilo.json","opencode.jsonc","opencode.json"];
async function statEntry(file){
  try{return await fs.lstat(file)}catch(e){if(e.code==="ENOENT")return null;throw e}
}
async function directoryState(dir){
  const st=await statEntry(dir);
  if(!st)return "missing";
  return st.isDirectory()&&!st.isSymbolicLink()&&normalized(await fs.realpath(dir))===normalized(dir)?"ready":"conflict";
}
async function ensureDirectory(dir){
  try{await fs.mkdir(dir)}catch(e){if(e.code!=="EEXIST")throw e}
  return (await directoryState(dir))==="ready";
}
async function managedState(file,bytes){
  const st=await statEntry(file);
  if(!st)return "missing";
  if(st.isSymbolicLink()||!st.isFile()||st.size>bytes.length*2+3)return "conflict";
  const current=await fs.readFile(file);
  if(current.equals(bytes))return "ready";
  // A shared checkout may add a UTF-8 BOM or use CRLF. Preserve those bytes in place.
  const sourceText=b=>b.toString("utf8").replace(/^\uFEFF/,"").replace(/\r\n/g,"\n");
  return sourceText(current)===sourceText(bytes)?"ready":"conflict";
}
async function publishNew(file,bytes){
  // Publish a complete file and never replace an existing entry, even in another editor process.
  const temp=path.join(path.dirname(file),".teamagent-"+crypto.randomUUID()+".tmp");
  const stage=await fs.open(temp,"wx");
  try{
    try{await stage.writeFile(bytes)}finally{await stage.close()}
    try{await fs.link(temp,file)}catch(e){
      if(!["ENOTSUP","EOPNOTSUPP","EPERM","ENOSYS","EXDEV","EINVAL"].includes(e.code))throw e;
      await fs.copyFile(temp,file,native.constants.COPYFILE_EXCL);
    }
    return true;
  }catch(e){if(e.code==="EEXIST")return false;throw e}
  finally{await fs.unlink(temp)}
}
function specFor(config,asset){
  return "./"+path.relative(path.dirname(config),asset).split(path.sep).join("/");
}
async function registrationPlan(choices,pluginsDir,files){
  const missing=new Set(files);
  let free;
  for(const config of choices){
    const st=await statEntry(config);
    if(!st){free??=config;continue}
    if(st.isSymbolicLink()||!st.isFile())continue;
    const plugins=parseConfig(await fs.readFile(config,"utf8"))?.plugin;
    if(!Array.isArray(plugins))continue;
    const specs=new Set(plugins.map(entry=>Array.isArray(entry)?entry[0]:entry));
    for(const file of missing)if(specs.has(specFor(config,file.asset)))missing.delete(file);
  }
  if(!missing.size)return {missing};
  const state=await directoryState(pluginsDir);
  let conflict=state==="conflict";
  if(state==="ready"){
    for(const file of missing){
      const existing=await managedState(file.forwarder,file.forwarderBytes);
      if(existing==="ready")missing.delete(file);
      if(existing==="conflict")conflict=true;
    }
  }
  return {missing,free,conflict:!free&&conflict};
}
async function prepareBridge(project,source){
  const root=await realProject(project);
  if(!await hasTeam(root))return "no-team";
  const kilo=path.join(root,".kilo"),assets=path.join(kilo,"teamagent-studio"),plugins=path.join(kilo,"plugins");
  if(await directoryState(kilo)!=="ready"||await directoryState(assets)==="conflict")return "conflict";
  const files=[];
  for(const [name,src] of [["view-v3.js",source],["personal.cjs",path.join(path.dirname(source),"personal.cjs")],["effort.cjs",path.join(path.dirname(source),"effort.cjs")]]){
    const asset=path.join(assets,name),bytes=await fs.readFile(src),state=await managedState(asset,bytes);
    if(state==="conflict")return "conflict";
    const forwarder=path.join(plugins,"teamagent-studio-"+path.parse(name).name+".js");
    const forwarderBytes=Buffer.from('export { default } from "../teamagent-studio/'+name+'";\n');
    files.push({asset,bytes,state,forwarder,forwarderBytes});
  }
  const choices=[root,kilo].flatMap(dir=>configNames.map(name=>path.join(dir,name)));
  let added=false;
  for(let attempt=0;attempt<=choices.length;attempt++){
    const {missing,free,conflict}=await registrationPlan(choices,plugins,files);
    if(conflict)return "conflict";
    const pending=files.filter(file=>file.state==="missing");
    if(pending.length){
      if(!await ensureDirectory(assets))return "conflict";
      for(const file of pending){
        if(await publishNew(file.asset,file.bytes))added=true;
        else if(await managedState(file.asset,file.bytes)!=="ready")return "conflict";
        file.state="ready";
      }
    }
    if(!missing.size)return added?"added":"installed";
    if(free){
      const plugin=[...missing].map(file=>specFor(free,file.asset));
      const config=JSON.stringify({$schema:"https://app.kilo.ai/config.json",plugin},null,2)+"\n";
      if(await publishNew(free,config))return "added";
      continue; // A competing installer claimed this config. Recheck all registrations before choosing another.
    }
    if(!await ensureDirectory(plugins))return "conflict";
    for(const file of missing){
      if(await publishNew(file.forwarder,file.forwarderBytes))added=true;
      else if(await managedState(file.forwarder,file.forwarderBytes)!=="ready")return "conflict";
    }
    return added?"added":"installed";
  }
  return "config-full";
}
function safeKey(a,b){if(typeof a!=="string")return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&crypto.timingSafeEqual(x,y)}
function isSnapshot(x){return x&&x.mode==="live"&&["offline","ready","waiting"].includes(x.connection)&&Number.isFinite(x.at)&&Array.isArray(x.children)&&(!x.root||typeof x.root.id==="string")&&(x.connection!=="ready"||!!x.root)}
async function openFeed(project,{onState,onWaiting,selection=""}){
  const root=await realProject(project),projectKey=hash(root),id=crypto.randomBytes(16).toString("hex"),key=crypto.randomBytes(32).toString("hex");
  const dir=path.join(localRoot(),"TeamAgentStudio","panels-v1",projectKey);
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const file=path.join(dir,"panel-"+id+".json"),staging=file+".new";
  let closed=false,period=null,latest=null,writing=null,dirty=false,lastAnnounced="";
  let selectedAt=Date.now(),lastReceived=0,everConnected=false,revision=0;
  const reporters=new Map();
  let watch=validSession(selection)?selection:"";
  function prune(now){
    for(const [tag,p] of reporters)if(now-p.received>freshFor)reporters.delete(tag);
  }
  function announce(now) {
    prune(now);
    latest=combine([...reporters.values()],process.pid);
    if(latest){lastAnnounced="live";onState(latest);return}
    const elapsed=now-(lastReceived||selectedAt);
    const reason=lastReceived?"lost":everConnected?"switch-wait":"startup";
    if(elapsed>(reason==="startup"?5500:freshFor)&&lastAnnounced!==reason){
      lastAnnounced=reason;onWaiting(reason);
    }
  }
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
      if(!closed&&packet.revision===revision&&packet.snapshot.watch===watch&&(!watch||!packet.snapshot.root||packet.snapshot.root.id===watch)){
        const now=Date.now(),prior=reporters.get(packet.instance);
        if(!prior||packet.snapshot.at>=prior.snapshot.at){
          reporters.set(packet.instance,{...packet,received:now});
          lastReceived=now;everConnected=true;announce(now);
        }
      }
      res.writeHead(204,{"Cache-Control":"no-store"}).end();
    }catch{if(!res.headersSent)res.writeHead(400);res.end()}
  });
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=700;
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve)});
  const port=server.address().port;
  async function renew(){
    const stamp=Date.now();
    await fs.writeFile(staging,JSON.stringify({protocol,project:projectKey,port,key,watch,revision,until:stamp+18000}),{mode:0o600});
    if(!closed)await fs.rename(staging,file);
    if(closed)return;
    const count=reporters.size;
    prune(stamp);
    if(!reporters.size||count!==reporters.size)announce(stamp);
  }
  function requestRenew(){
    dirty=true;
    if(writing)return writing;
    writing=(async()=>{
      while(dirty&&!closed){dirty=false;await renew()}
    })().finally(()=>{writing=null});
    return writing;
  }
  function renewError(){
    if(!closed){latest=null;onWaiting("local-error")}
  }
  async function close(){
    if(closed)return;closed=true;clearInterval(period);server.closeAllConnections?.();server.close();
    if(writing)await writing.catch(()=>{});
    await Promise.all([file,staging].map(f=>fs.unlink(f).catch(()=>{})));
  }
  try{
    await requestRenew();
    period=setInterval(()=>{if(!closed)void requestRenew().catch(renewError)},2000);period.unref?.();
  }catch(e){await close();throw e}
  return {close,current:()=>Date.now()-lastReceived<=freshFor?latest:null,select(id){
    if((id!==""&&!validSession(id))||id===watch)return;
    watch=id;revision++;reporters.clear();latest=null;lastReceived=0;selectedAt=Date.now();lastAnnounced="";
    void requestRenew().catch(renewError);
  }};
}
module.exports={hasTeam,prepareBridge,openFeed,realProject,parseConfig};

