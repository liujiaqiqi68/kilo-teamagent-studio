"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto");
const SLOTS=Object.freeze({lead:"teamagent-profile/main",vision:"teamagent-profile/visual"});
const GROUPS=Object.freeze({"teamagent":"lead","teamagent-api":"lead","teamagent-review":"lead","teamagent-web":"vision","teamagent-vision":"vision"});
const recoveryRule="TeamAgent 子任务失败后的处理\n保留原任务编号、子会话 ID、可读的原始错误和已有回执。拿不到错误正文时标明缺口。先确认失败发生在哪一步以及是否已产生外部结果。对只读任务或已确认可安全重复的步骤，能解决原因就只修复失败项并重试一次，其他独立工作照常。验证同一项产物或端到端回执后才报告恢复，并关联原失败与补派记录。对于上传、消息推送、写入或提交，先核对服务端或目标侧回执；结果不明、权限不足或需人工批准时暂停该步并说明所需信息。已成功的操作不重复执行。";
function routeOK(s){
  if(typeof s!=="string"||s.length>320||s!==s.trim()||s.includes("://"))return false;
  const i=s.indexOf("/");if(i<1)return false;
  const p=s.slice(0,i),m=s.slice(i+1);
  return /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*$/u.test(p)&&m===m.trim()&&/^[\p{L}\p{N}_@][\p{L}\p{M}\p{N} _./:@+\-[\]()]*$/u.test(m)&&!m.endsWith("/")&&!m.includes("//");
}
const validPair=p=>p?.version===1&&routeOK(p.lead)&&routeOK(p.vision)&&!Object.values(SLOTS).includes(p.lead)&&!Object.values(SLOTS).includes(p.vision);
const filePath=()=>path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),".local","share"),"TeamAgentStudio","personal-models-v1.json");
async function readPair(){
  try{
    const raw=await fs.readFile(filePath(),"utf8");if(raw.length>4096)return null;
    const p=JSON.parse(raw);return validPair(p)?{version:1,lead:p.lead,vision:p.vision}:null;
  }catch(err){if(err.code==="ENOENT"||err instanceof SyntaxError)return null;throw err}
}
async function savePair(lead,vision){
  const data={version:1,lead,vision};if(!validPair(data))throw Error("invalid model reference");
  const file=filePath(),temp=file+"."+crypto.randomUUID()+".tmp";
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  try{
    await fs.writeFile(temp,JSON.stringify(data,null,2)+"\n",{flag:"wx",mode:0o600});
    await fs.rename(temp,file);
  }finally{await fs.rm(temp,{force:true}).catch(()=>{})}
  return data;
}
function groupOf(name,model,baseMain,baseVision){
  if(Object.hasOwn(GROUPS,name))return GROUPS[name];
  if(!name.startsWith("teamagent-")||!model)return null;
  if(model===SLOTS.lead)return "lead";
  if(model===SLOTS.vision)return "vision";
  if(baseMain===baseVision)return null;
  return model===baseMain?"lead":model===baseVision?"vision":null;
}
function applyPair(cfg,pair){
  if(!cfg?.agent?.teamagent||!validPair(pair))return;
  const agents=cfg.agent,baseMain=agents.teamagent.model,baseVision=agents["teamagent-vision"]?.model;
  for(const [name,agent] of Object.entries(agents)){
    if(!agent||typeof agent!=="object")continue;
    const group=groupOf(name,agent.model,baseMain,baseVision);
    if(group)agents[name]={...agent,model:pair[group]};
  }
  const lead=agents.teamagent;
  if(typeof lead.prompt==="string"&&!lead.prompt.includes(recoveryRule))agents.teamagent={...lead,prompt:lead.prompt+"\n\n"+recoveryRule};
}
async function server(){
  return {config:async cfg=>{const pair=await readPair();if(pair)applyPair(cfg,pair)}};
}
// Both Kilo's project plugin loader and the VS Code host use this same implementation.
module.exports={id:"teamagent-personal-models",server,SLOTS,GROUPS,groupOf,routeOK,readPair,savePair,applyPair};

