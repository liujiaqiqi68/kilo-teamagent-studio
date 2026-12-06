"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const SLOTS=Object.freeze({lead:"teamagent-profile/main",vision:"teamagent-profile/visual",review:"teamagent-profile/review"});
const GROUPS=Object.freeze({"teamagent":"lead","teamagent-api":"lead","teamagent-review":"review","teamagent-web":"vision","teamagent-vision":"vision"});
const recoveryRule="TeamAgent 子任务失败后的处理\n保留原任务编号、子会话 ID、可读的原始错误和已有回执。拿不到错误正文时标明缺口。先确认失败发生在哪一步以及是否已产生外部结果。对只读任务或已确认可安全重复的步骤，能解决原因就只修复失败项并重试一次，其他独立工作照常。验证同一项产物或端到端回执后才报告恢复，并关联原失败与补派记录。对于上传、消息推送、写入或提交，先核对服务端或目标侧回执；结果不明、权限不足或需人工批准时暂停该步并说明所需信息。已成功的操作不重复执行。";
function routeOK(s){
  if(typeof s!=="string"||s.length>320||s!==s.trim()||s.includes("://"))return false;
  const i=s.indexOf("/");if(i<1)return false;
  const p=s.slice(0,i),m=s.slice(i+1);
  return /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*$/u.test(p)&&m===m.trim()&&/^[\p{L}\p{N}_@][\p{L}\p{M}\p{N} _./:@+\-[\]()]*$/u.test(m)&&!m.endsWith("/")&&!m.includes("//");
}
const validRoute=v=>routeOK(v)&&!Object.values(SLOTS).includes(v);
const validPair=p=>p?.version===1&&validRoute(p.lead)&&validRoute(p.vision)&&(p.review===undefined||validRoute(p.review))&&(p.planning===undefined||validRoute(p.planning));
const filePath=()=>path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),".local","share"),"TeamAgentStudio","personal-models-v1.json");
async function readPair(){
  try{
    const raw=await fs.readFile(filePath(),"utf8");if(raw.length>8192)return null;
    const p=JSON.parse(raw.replace(/^\uFEFF/,""));return validPair(p)?{version:1,lead:p.lead,vision:p.vision,...(p.planning?{planning:p.planning}:{}),...(p.review?{review:p.review}:{}),...(p.reviewSameAsLead===true?{reviewSameAsLead:true}:{})}:null;
  }catch(err){if(err.code==="ENOENT"||err instanceof SyntaxError)return null;throw err}
}
async function savePair(lead,vision,review){
  const {readProfile,saveProfile}=require("./effort.cjs"),prior=await readProfile();
  const next={...prior,version:1,lead,vision};if(review!==undefined)next.review=review;
  return saveProfile(next,prior);
}
function reviewRoute(pair,projectReview,projectLead,projectVision){
  const lead=pair?.lead||projectLead;
  if(validRoute(pair?.review)&&(pair.review!==lead||pair.reviewSameAsLead===true))return pair.review;
  if(validRoute(projectReview)&&projectReview!==projectLead&&projectReview!==projectVision&&projectReview!==lead)return projectReview;
  const vision=pair?.vision||projectVision;
  return validRoute(vision)&&vision!==lead?vision:null;
}
function planningRoute(pair,projectModel,projectLead){
  return pair?.planning||(validRoute(projectModel)&&projectModel!==projectLead?projectModel:pair?.lead||projectLead);
}
function effortFor(group,profile,route,projectVariant,projectLeadVariant){
  const prefs=profile?.effort;if(!prefs)return undefined;
  if(Object.hasOwn(prefs,group))return prefs[group];
  if(group==="planning"){
    if(typeof projectVariant==="string" && projectVariant && projectVariant!==projectLeadVariant)return undefined;
    return route===profile.lead?prefs.lead:undefined;
  }
  if(group!=="review")return undefined;
  if(route===profile.vision&&route!==profile.lead)return prefs.vision;
  if(route===profile.lead)return prefs.lead;
  return undefined;
}
function groupOf(name,model,baseMain,baseVision){
  if(name==="teamagent-plan")return "planning";
  if(Object.hasOwn(GROUPS,name))return GROUPS[name];
  if(!name.startsWith("teamagent-")||!model)return null;
  if(model===SLOTS.lead)return "lead";
  if(model===SLOTS.vision)return "vision";
  if(model===SLOTS.review)return "review";
  if(baseMain===baseVision)return null;
  return model===baseMain?"lead":model===baseVision?"vision":null;
}
function applyPair(cfg,pair){
  if(!cfg?.agent?.teamagent)return;
  const agents=cfg.agent,baseMain=agents.teamagent.model,baseVision=agents["teamagent-vision"]?.model;
  const selected=validPair(pair)?pair:null;
  const review=reviewRoute(selected,agents["teamagent-review"]?.model,baseMain,baseVision);
  for(const [name,agent] of Object.entries(agents)){
    if(!agent||typeof agent!=="object")continue;
    const group=groupOf(name,agent.model,baseMain,baseVision);
    if(group==="review"&&!review){agents[name]={...agent,disable:true};continue}
    const model=group==="review"?review:group==="planning"
      ?planningRoute(selected,agent.model,baseMain)
      :selected?.[group];
    if(model&&model!==agent.model)agents[name]={...agent,model};
  }
  const lead=agents.teamagent;
  if(selected&&typeof lead.prompt==="string"&&!lead.prompt.includes(recoveryRule))agents.teamagent={...lead,prompt:lead.prompt+"\n\n"+recoveryRule};
}
async function server(){
  return {config:async cfg=>applyPair(cfg,await readPair())};
}
// Both Kilo's project plugin loader and the VS Code host use this same implementation.
module.exports={id:"teamagent-personal-models",server,SLOTS,GROUPS,groupOf,routeOK,reviewRoute,planningRoute,effortFor,readPair,savePair,applyPair};

