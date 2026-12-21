"use strict";
const fs=require("node:fs/promises"), path=require("node:path"),os=require("node:os"),http=require("node:http"),crypto=require("node:crypto");
const {combine}=require("./panel-state.cjs");
// v4 changes request identities and strict review evidence. Do not mix older reporters.
const protocol=4;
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
async function openFeed(project,{onState,onWaiting,onBoard,selection=""}){
  const root=await realProject(project),projectKey=hash(root),id=crypto.randomBytes(16).toString("hex"),key=crypto.randomBytes(32).toString("hex");
  const dir=path.join(localRoot(),"TeamAgentStudio","panels-v1",projectKey);
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const file=path.join(dir,"panel-"+id+".json"),staging=file+".new";
  let closed=false,period=null,latest=null,writing=null,dirty=false,lastAnnounced="";
  let selectedAt=Date.now(),lastReceived=0,everConnected=false,revision=0;
  const reporters=new Map(),closedRequests=new Set();
  const pageSources=new Set();
  let pageVersion=-1,clearedVersion=-1,pageOwner="",ticket="",behind=false,lastPage=0;
  let watch=validSession(selection)?selection:"",follow="",board="";
  function revokeBoard(){
    const root=board,old=ticket;
    board="";ticket="";pageOwner="";revision++;
    void requestRenew().catch(renewError);
    onBoard?.(root,{state:"unavailable"},old);
  }
  function loseSource(){
    pageOwner="";
    if(board)onBoard?.(board,{state:"refresh"},ticket);
  }
  function prune(now){
    for(const [tag,p] of reporters)if(now-p.received>freshFor){
      reporters.delete(tag);
      if(pageOwner===tag)loseSource();
    }
  }
  function announce(now) {
    prune(now);
    latest=combine([...reporters.values()],process.pid,closedRequests,watch);
    if(latest){
      // Never promote a cached success over a newer local ledger or a read failure.
      if(latest.root&&latest.workflow?.auditStatus==="复核通过"){
        try{latest.workflow=require("./workflow-tools.cjs").statusOf(root,latest.root.id)}
        catch{latest.workflow=null}
      }
      // A root may only be represented in another observer's catalogue. Ask for its
      // complete tree on the next sample without changing the user's manual pin.
      const rank=r=>r.attention>0?2:["busy","retry"].includes(r.state)||r.working?1:0;
      const options=latest.roots.filter(r=>validSession(r.id)&&rank(r)>0);
      options.sort((a,b)=>rank(b)-rank(a)||Number(!!a.unreadable)-Number(!!b.unreadable)||Number(b.localActivity)-Number(a.localActivity)||
        (b.updated||0)-(a.updated||0)||a.id.localeCompare(b.id));
      const preferred=watch?"":options[0]?.id||"";
      if(preferred!==follow){follow=preferred;void requestRenew().catch(renewError)}
      lastAnnounced="live";onState(latest);return
    }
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
          const page=packet.board;
          if(board&&page?.state==="absent"&&page.id===board&&pageSources.has(packet.instance))revokeBoard();
          if(pageOwner&&packet.instance===pageOwner&&
            (packet.snapshot.connection!=="ready"||packet.snapshot.root?.id!==board||packet.snapshot.partialTree))loseSource();
          if(board&&page?.state==="revoked"&&page.id===board){
            revokeBoard();
          }
          delete packet.board; // never retain board contents in the status cache
          reporters.set(packet.instance,{...packet,received:now});
          lastReceived=now;everConnected=true;announce(now);
          if(pageOwner&&now-lastPage>=16000)loseSource();
          if(page&&page.state!=="temporary"&&page.state!=="absent"&&board&&latest?.connection==="ready"&&!latest.partialTree&&latest.root?.id===board&&
             packet.snapshot.connection==="ready"&&packet.snapshot.root?.id===board&&!packet.snapshot.partialTree)
          {
            if(page.state==="ready"&&Number.isSafeInteger(page.revision)&&Array.isArray(page.rows)){
              // Kilo uses next_seq - 1 as revision. Reset advances only cleared_seq.
              // Within this open view no observer may restore a pre-reset page.
              if(page.revision>=pageVersion&&!(page.revision<=clearedVersion&&page.rows.length)){
                pageVersion=page.revision;behind=false;
                if(!page.rows.length)clearedVersion=pageVersion;
                lastPage=now;pageSources.add(packet.instance);pageOwner=packet.instance;onBoard?.(board,page,ticket);
              }else if(!pageOwner){
                behind=true;
                onBoard?.(board,{state:"behind"},ticket);
              }
            }else if(page.state!=="ready"&&(page.state!=="unsupported"||!pageOwner||pageOwner===packet.instance)){
              if(page.state==="unsupported"){
                pageOwner="";
                onBoard?.(board,behind?{state:"behind"}:page,ticket);
              }else revokeBoard();
            }
          }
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
    await fs.writeFile(staging,JSON.stringify({protocol,project:projectKey,port,key,watch,follow,board,revision,until:stamp+18000}),{mode:0o600});
    // A Windows reader can hold the destination during a lease update. Keep the
    // last complete lease in place and retry only transient sharing failures.
    for(let i=0;!closed;i++){
      try{await fs.rename(staging,file);break}
      catch(e){
        if(i>=4||!["EPERM","EACCES","EBUSY"].includes(e.code))throw e;
        await new Promise(done=>setTimeout(done,20*(2**i)));
      }
    }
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
  return {close,observeBoard(id,token=""){
    if(closed||(id===board&&(!id||ticket===token)))return;
    if(id!==""&&(!validSession(id)||latest?.connection!=="ready"||latest.partialTree||
      latest.root?.id!==id||Date.now()-lastReceived>freshFor))return;
    pageSources.clear();board=id;ticket=id?token:"";pageVersion=-1;clearedVersion=-1;pageOwner="";behind=false;revision++;
    void requestRenew().catch(renewError);
  },current:()=>latest?.connection==="offline"||Date.now()-lastReceived<=freshFor?latest:null,select(id){
    if((id!==""&&!validSession(id))||id===watch)return;
    watch=id;follow="";board="";ticket="";revision++;reporters.clear();latest=null;lastReceived=0;selectedAt=Date.now();lastAnnounced="";
    void requestRenew().catch(renewError);
  }};
}
module.exports={hasTeam,prepareBridge,openFeed,realProject,parseConfig};

