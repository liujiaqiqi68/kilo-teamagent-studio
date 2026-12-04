"use strict";
const fs=require("node:fs/promises"), path=require("node:path"),os=require("node:os"),http=require("node:http"),crypto=require("node:crypto");
const {combine}=require("./panel-state.cjs");
const protocol=3;
const freshFor=14000;
const validSession=v=>typeof v==='string'&&/^ses_[A-Za-z0-9_-]{8,120}$/.test(v);
const localRoot=()=>process.env.LOCALAPPDATA||path.join(os.homedir(),".local","share");
const normalized=p=>process.platform==="win32"?path.resolve(p).toLowerCase():path.resolve(p);
const hash=p=>crypto.createHash("sha256").update(normalized(p),"utf8").digest("hex").slice(0,32);
async function realProject(p){return fs.realpath(p)}
async function hasTeam(p){try{return(await fs.stat(path.join(p,".kilo","agents","teamagent.md"))).isFile()}catch{return false}}
const {parseConfig}=require("./legacy-registration.cjs");
const {prepareBridge}=require("./trusted-runtime.cjs");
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

