"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto");
const {SLOTS,groupOf,routeOK,effortFor}=require("./personal.cjs");
const groups=["lead","vision","review","planning"];
const profileFile=()=>path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),".local","share"),"TeamAgentStudio","personal-models-v1.json");
const validVariant=v=>typeof v==="string"&&v.length>0&&v.length<=160&&v.trim()===v&&!/[\x00-\x1f\x7f]/.test(v);
const validRoute=v=>routeOK(v)&&!Object.values(SLOTS).includes(v);
function cleanProfile(input){
  if(input?.version!==1||!validRoute(input.lead)||!validRoute(input.vision))return null;
  const result={version:1,lead:input.lead,vision:input.vision},effort={};
  if(input.planning!==undefined){if(!validRoute(input.planning))throw Error("invalid planner route");result.planning=input.planning}
  if(input.review!==undefined){
    if(!validRoute(input.review))throw Error("invalid reviewer model");
    result.review=input.review;
  }
  if(input.reviewSameAsLead===true&&result.review&&result.review===result.lead)result.reviewSameAsLead=true;
  if(input.effort!==undefined&&(!input.effort||typeof input.effort!=="object"||Array.isArray(input.effort)))throw Error("invalid effort preferences");
  for(const group of groups){
    if(!input.effort||!Object.hasOwn(input.effort,group))continue;
    const v=input.effort[group];
    if(v!==null&&!validVariant(v))throw Error("invalid variant");
    effort[group]=v;
  }
  if(input.effort!==undefined)result.effort=effort;
  return result;
}
async function readProfile(){
  try{
    const raw=await fs.readFile(profileFile(),"utf8");
    if(raw.length>8192)throw Error("invalid profile");
    return cleanProfile(JSON.parse(raw));
  }catch(e){if(e.code==="ENOENT")return null;throw e}
}
async function lockProfile(file){
  const key=crypto.createHash("sha256").update(file.toLowerCase()).digest("hex").slice(0,32);
  const endpoint=process.platform==="win32"?"\\\\.\\pipe\\teamagent-preferences-"+key:path.join(os.tmpdir(),"teamagent-pref-"+key+".sock");
  for(let i=0;i<30;i++){
    const lock=require("node:net").createServer(s=>s.destroy());
    try{await new Promise((resolve,reject)=>{lock.once("error",reject);lock.listen(endpoint,resolve)});return lock}
    catch(e){if(e.code!=="EADDRINUSE")throw e;await new Promise(r=>setTimeout(r,40))}
  }
  const error=Error("preferences busy");error.code="PROFILE_CHANGED";throw error;
}
async function saveProfile(selection,expected){
  const profile=cleanProfile(selection);
  if(!profile)throw Error("invalid model selection");
  const file=profileFile(),tmp=file+"."+crypto.randomUUID()+".tmp";
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  const lock=await lockProfile(file);
  try{
    if(expected!==undefined&&JSON.stringify(await readProfile())!==JSON.stringify(cleanProfile(expected))){
      const error=Error("preferences changed");error.code="PROFILE_CHANGED";throw error;
    }
    await fs.writeFile(tmp,JSON.stringify(profile,null,2)+"\n",{flag:"wx",mode:0o600});
    await fs.rename(tmp,file);
  }finally{await fs.rm(tmp,{force:true}).catch(()=>{});await new Promise(r=>lock.close(r))}
  return profile;
}
function applyEfforts(cfg,profile){
  const agents=cfg?.agent,effort=profile?.effort;
  if(!agents?.teamagent||!effort)return;
  const main=agents.teamagent.model,mainVariant=agents.teamagent.variant,visual=agents["teamagent-vision"]?.model;
  for(const [name,agent] of Object.entries(agents)){
    if(!agent||typeof agent!=="object")continue;
    const group=groupOf(name,agent.model,main,visual);
    if(!group)continue;
    const value=effortFor(group,profile,agent.model,agent.variant,mainVariant);if(value===undefined)continue;
    const updated={...agent};
    if(value===null)delete updated.variant;
    else updated.variant=value;
    agents[name]=updated;
  }
}
async function server(){return {config:async cfg=>{const profile=await readProfile();if(profile)applyEfforts(cfg,profile)}}}
module.exports={id:"teamagent-personal-effort",server,validVariant,cleanProfile,readProfile,saveProfile,applyEfforts};

