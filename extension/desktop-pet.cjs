"use strict";
const path=require("node:path");
const {spawn}=require("node:child_process");
const {read,identity,oncePerFlow,dedup,navigationKey}=require("./fish-state.cjs");

function desktopPet(base,handlers){
  let acceptedRoute="";
  let child=null,ready=false,stopping=false,restart=null,interval=null,quiet=false,view=read(null,[]),avatar=identity("");
  let busy=false,pending=null,lastSent="",lastSeen=0,cheers=0,disposed=false;
  let rewardFor=oncePerFlow(),navigation="",revision=0;
  let gesture=0,action="jump",position=null;
  const coordinate=v=>Number.isSafeInteger(v)&&Math.abs(v)<=100000;
  function expire(){
    if(!lastSeen||Date.now()-lastSeen<18000||view.kind==="offline"||view.kind==="stale")return false;
    view={...read(null,[]),kind:"stale",label:"状态待刷新",speech:"等协作舱发回新进度。"};acceptedRoute="";avatar=identity("");rewardFor(view);return true;
  }
  function write(force=false){
    const c=child;if(!c||!ready||!c.stdin.writable||c.stdin.destroyed)return;
    expire();
    const key=navigationKey(view,avatar);
    if(key!==navigation){navigation=key;revision=revision>=2147483646?1:revision+1;}
    const message=JSON.stringify({version:1,rev:revision,index:avatar.index,seed:avatar.seed,model:avatar.name,kind:view.kind,label:view.label,speech:view.speech,quiet,cheer:cheers,jump:gesture,action,...position})+"\n";
    if(busy){pending=message;return;}
    if(!force&&message===lastSent)return;
    pending=null;lastSent=message;
    busy=!c.stdin.write(message);
  }
  function close(){
    if(restart){clearTimeout(restart);restart=null;handlers.state(false,false);}
    const c=child;if(!c||stopping)return;stopping=true;ready=false;busy=false;pending=null;lastSent="";if(interval)clearInterval(interval);interval=null;
    if(!c.stdin.destroyed)c.stdin.end();
    const timer=setTimeout(()=>{if(c.exitCode===null&&c.signalCode===null)c.kill();},1400);timer.unref();
    handlers.state(false,true);
  }
  function start(retrying=false){
    if(disposed||child||restart)return;
    gesture=0;action="jump";
    const saved=handlers.position?.();
    position=saved&&coordinate(saved.left)&&coordinate(saved.top)?{left:saved.left,top:saved.top}:null;
    const env={};
    for(const key of ["SystemRoot","WINDIR","TEMP","TMP","TMPDIR","USERPROFILE","LOCALAPPDATA","APPDATA","SystemDrive"]){
      if(process.env[key])env[key]=process.env[key];
    }
    const c=spawn(path.join(base,"desktop","TeamAgent-Pet.exe"),[],{cwd:path.join(base,"desktop"),env,windowsHide:true,stdio:["pipe","pipe","ignore"],shell:false});
    child=c;ready=false;stopping=false;busy=false;pending=null;lastSent="";rewardFor=oncePerFlow();rewardFor(view);
    handlers.state(false,true);
    let buffer="";
    const timeout=setTimeout(()=>{if(child===c&&!ready&&!stopping){close();handlers.failure("start");}},9000);timeout.unref();
    const finish=(code)=>{clearTimeout(timeout);if(c!==child)return;
      const intended=stopping;child=null;ready=false;stopping=false;busy=false;pending=null;lastSent="";if(interval)clearInterval(interval);interval=null;
      if(!intended&&!disposed&&code===3&&!retrying){
        handlers.state(false,true);restart=setTimeout(()=>{restart=null;start(true);},1550);restart.unref();return;
      }
      handlers.state(false,false);if(!intended&&!disposed)handlers.failure(code===3?"busy":code===0?"closed":"start");};
    c.on("error",()=>finish(4));c.on("exit",finish);
    c.stdin.on("error",()=>{if(c===child&&!stopping&&!disposed){close();handlers.failure("pipe");}});
    c.stdin.on("drain",()=>{if(c!==child)return;busy=false;if(pending)write(true);});
    c.stdout.setEncoding("utf8");c.stdout.on("data",part=>{
      if(c!==child||stopping)return;
      buffer+=part;if(buffer.length>1024){close();return;}
      const lines=buffer.split("\n");buffer=lines.pop();
      for(const raw of lines){
        const verb=raw.trim();
        if(verb==="ready"&&!ready){clearTimeout(timeout);ready=true;handlers.state(true,false);write(true);interval=setInterval(()=>write(true),4500);interval.unref();}
        else if(ready&&/^open:[0-9]{1,10}$/.test(verb)){
          if(expire())write(true);
          const currentKey=navigationKey(view,avatar);
          const matched=Number(verb.slice(5))===revision&&navigation===currentKey&&view.target;
          handlers.command("open",matched?currentKey:null);
        }else if(ready&&verb.startsWith("position:")){
          const match=/^position:(-?\d{1,6}),(-?\d{1,6})$/.exec(verb);
          if(!match)continue;
          const left=Number(match[1]),top=Number(match[2]);
          if(coordinate(left)&&coordinate(top)){
            position={left,top};handlers.savePosition?.(position);
          }
        }else if(ready&&["show","quiet","normal","hide"].includes(verb))handlers.command(verb);
      }
    });
  }
  return {start,close,isOn:()=>!!child||!!restart,setQuiet(v){quiet=v===true;write();},
    perform(next){
      if(!ready||stopping||!["jump","dance","wave"].includes(next))return false;
      action=next;gesture=gesture>=2147483646?1:gesture+1;write(true);return true;
    },
    switching(){lastSeen=Date.now();view={...read(null,[]),kind:"switch",label:"切换会话",speech:"等所选会话的第一条回执。"};acceptedRoute="";avatar=identity("");rewardFor(view);write();},
    accept(msg,selection,observedAt=Date.now()){
      if(msg?.type==="status"){
        const s=msg.snapshot;
        if(s?.mode!=="live"||s.watch!==selection||(selection&&s.root&&s.root.id!==selection))return;
        lastSeen=observedAt;view=read(s,dedup(s));acceptedRoute=s.connection==="ready"?s.root?.model||"":"";avatar=identity(acceptedRoute,s.petCharacter);
      }else if(msg?.type==="notice"){
        lastSeen=Date.now();const lost=msg.reason==="lost";view=read(lost?{connection:"stale"}:null,[]);acceptedRoute="";avatar=identity("");
      }else return;
      if(rewardFor(view)&&ready&&!quiet)cheers++;write();
    },
    remap(root,route,override){
      if(expire())write(true);
      if(root===view.root&&acceptedRoute===route&&route){avatar=identity(route,override);write(true);}
    },
    dispose(){disposed=true;close();}
  };
}
module.exports={desktopPet};
