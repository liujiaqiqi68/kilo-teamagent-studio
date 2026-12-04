"use strict";

const fs = require("node:fs");
const {readPair,routeOK}=require("./personal.cjs");
const path = require("node:path");
const {planSummary,registerNativePlan,registerIntent,recordNativeChild,runWorkflow,validatePlan,ledgerFile,readLedger,summary,bytesAt,validSession,MAX_PLAN}=require("./workflow.cjs");

const normalize = name => {
  const value=fs.realpathSync.native(name);
  return process.platform==="win32"?value.toLowerCase():value;
};
function routeText(model) {
  if(typeof model?.providerID!=="string"||typeof model.modelID!=="string"||model.providerID.includes("/"))return "";
  const route=model.providerID+"/"+model.modelID;
  return routeOK(route)?route:"";
}
function matches(pattern, value) {
  if(typeof pattern!=="string")return false;
  const pieces=pattern.split("*").map(s=>s.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,"\\$&"));
  return new RegExp("^"+pieces.join(".*")+"$","u").test(value);
}
function permitted(rules, role) {
  let allowed=false;
  for(const rule of rules){
    if(matches(rule.permission,"task") && matches(rule.pattern,role))allowed=rule.action==="allow";
  }
  return allowed;
}
const planPath=session=>"teamagent-plans/"+session+".json";
const statusOf=(root,session)=>summary(readLedger(ledgerFile(root,session)));
async function sameModelConfirmed(leadRoute) {
  const pair=await readPair();
  return !!leadRoute && pair?.reviewSameAsLead===true && pair.lead===leadRoute && pair.review===leadRoute;
}
function finished(message, agent, messageID) {
  const info=message?.info;
  if(!info||info.role!=="assistant"||info.agent!==agent||!messageID||info.parentID!==messageID)return {state:"unknown"};
  if(info.error || (info.finish==="error" && Number.isFinite(info.time?.completed)))return {state:"failed"};
  return {state:info.finish==="stop"&&Number.isFinite(info.time?.completed)?"finished":"unknown",route:routeText(info),completedAt:info.time?.completed};
}
function createWorkflowTools(client,root,teamAgentActive=async()=>true) {
  async function request(api,name,options={}) {
    if(typeof api?.[name]!=="function")throw Error("当前 Kilo 缺少工作流接口 "+name);
    const reply=await api[name]({...options,query:{directory:root,...options.query}});
    if(reply?.error||reply?.data==null)throw Error("Kilo 工作流请求未获有效回执");
    return reply.data;
  }
  async function primary(ctx) {
    if(!validSession(ctx?.sessionID) || (ctx.agent && ctx.agent!=="teamagent"))throw Error("请从 Teamagent 主会话运行");
    const current=await request(client.session,"get",{path:{id:ctx.sessionID}});
    if(current.id!==ctx.sessionID || current.parentID || !current.directory || normalize(current.directory)!==normalize(root))
      throw Error("当前会话与本项目主会话不符");
    const messages=await request(client.session,"messages",{path:{id:ctx.sessionID},query:{limit:8}});
    const assistant=messages.find(m=>m.info?.id===ctx.messageID&&m.info.role==="assistant")?.info;
    if(assistant?.agent!=="teamagent")throw Error("无法核对本次调用的 Teamagent 主控身份");
    return {current,assistant};
  }
  async function adapterFor(ctx,primaryInfo,plan) {
    for (const name of ["create","prompt","abort","get","messages","children"]) if(typeof client.session?.[name]!=="function")
      throw Error("当前 Kilo 缺少受控派单需要的 "+name+" 接口");
    const agents=await request(client.app,"agents");
    if(!Array.isArray(agents))throw Error("Kilo 岗位清单不可读取");
    const lead=agents.find(a=>a.name==="teamagent");
    if(!Array.isArray(lead?.permission))throw Error("Kilo 未返回主控的有效岗位授权");
    const extra=primaryInfo.current.permission ?? [];
    if(!Array.isArray(extra))throw Error("当前会话的权限格式尚未验证");
    if(extra.some(r=>r.action==="ask"))throw Error("当前会话设置了逐次批准。请在原会话确认受影响的步骤；受控流程未创建子会话");
    const rules=[...lead.permission,...extra];
    const roles=new Map();
    const leadRoute=routeText(primaryInfo.assistant);
    const enforceReviewDiversity=plan.requireDifferentReview || !await sameModelConfirmed(leadRoute);
    for(const task of plan.tasks){
      const role=agents.find(a=>a.name===task.agent);
      if(!role||!["subagent","all"].includes(role.mode)||!permitted(rules,task.agent))
        throw Error("该主控未获准直接委派岗位 "+task.agent+"，请在项目岗位权限中核对");
      if(enforceReviewDiversity && task.agent==="teamagent-review" &&
        (!leadRoute || !routeText(role.model) || routeText(role.model)===leadRoute))
        throw Error("计划要求不同复核路由，请在「我的模型」选择另一条复核路由");
      roles.set(task.agent,role);
    }
    const config=await request(client.config,"get");
    const primaryTools=Array.isArray(config.experimental?.primary_tools)?config.experimental.primary_tools.filter(t=>typeof t==="string"):[];
    const alwaysDeny=["task","question","suggest","agent_manager","teamagent_run","teamagent_status","teamagent_plan",...primaryTools];
    const activeModel={providerID:primaryInfo.assistant.providerID,modelID:primaryInfo.assistant.modelID};
    async function sandboxIsOff(){
      if(!await teamAgentActive().catch(()=>false))throw Error("项目登记已撤销，已停止派发新任务");
      let reply;
      try{
        if(typeof client.sandbox?.status==="function")reply=await client.sandbox.status({path:{sessionID:ctx.sessionID},query:{directory:root}});
        else if(typeof client._client?.get==="function")reply=await client._client.get({url:"/session/{sessionID}/sandbox",path:{sessionID:ctx.sessionID},query:{directory:root}});
      }catch{}
      if(typeof reply?.data?.enabled!=="boolean"||reply.error)throw Error("无法核对本会话的 Kilo 沙箱状态，请使用 Kilo 原生 task 派单");
      if(reply.data.enabled)throw Error("本会话启用了 Kilo 沙箱，请用原生 task 派单以继承其隔离策略");
    }
    await sandboxIsOff();
    function permissionFor(role){
      // A positive grant from the parent must never grant a tool the child role denied.
      const inherited=extra.filter(r=>r.action==="deny");
      const specific=lead.permission.filter(r=>r.permission!=="*" && r.permission!=="task" && r.action==="deny");
      const blocked=[...alwaysDeny];
      // Kilo's native task denies mutation tools restricted by the caller.
      for(const permission of ["write","notebook_edit","notebook_execute","repo_clone","board_read","board_post"]){
        const matching=rules.filter(r=>matches(r.permission,permission));
        const last=matching.filter(r=>matches(r.pattern,"*")).at(-1);
        if(last?.action==="deny" && !matching.some(r=>r.action==="allow"&&r.pattern!=="*"))blocked.push(permission);
      }
      if(!role.permission?.some(r=>r.permission==="todowrite"))blocked.push("todowrite");
      return [...specific,...inherited,...blocked.map(permission=>({permission,pattern:"*",action:"deny"}))];
    }
    function select(role){
      let configured;
      if(!routeText(role.model)&&config.subagent_model){
        const route=config.subagent_model,slash=typeof route==="string"?route.indexOf("/"):-1;
        if(slash<=0)throw Error("Kilo 子代理默认模型使用自定义简称，请在岗位绑定完整路由或使用原生 task");
        configured={providerID:route.slice(0,slash),modelID:route.slice(slash+1)};
      }
      const model=routeText(role.model)?role.model:configured||activeModel;
      if(!routeText(model))throw Error("无法核对本次派工模型");
      const variant=config.subagent_variant_overrides?.[routeText(model)] ||
        (routeText(role.model)?role.variant:configured?config.subagent_variant:primaryInfo.assistant.variant);
      return {model,...(typeof variant==="string"&&variant?{variant}:{})};
    }
    const parent=ctx.sessionID;
    const childTitle=(t,key)=>plan.id+" / "+t.id+" [TA-"+key+"] (@"+t.agent+" subagent)";
    return {
      leadRoute,enforceReviewDiversity,expectedRoute:task=>routeText(select(roles.get(task.agent)).model),
      async create(task,key){
        await sandboxIsOff();
        const child=await request(client.session,"create",{body:{parentID:parent,agent:task.agent,title:childTitle(task,key),
          permission:permissionFor(roles.get(task.agent))}});
        if(!validSession(child.id)||child.parentID!==parent||!child.directory||normalize(child.directory)!==normalize(root))
          throw Error("子会话注册回执不匹配");
        return child.id;
      },
      async findChild(task,key){
        const list=await request(client.session,"children",{path:{id:parent}});
        const matches=Array.isArray(list)?list.filter(c=>c.title===childTitle(task,key)&&c.parentID===parent&&c.directory&&normalize(c.directory)===normalize(root)):[];
        return matches.length===1?matches[0].id:null;
      },
      async prompt(id,task,messageID){
        await sandboxIsOff();
        const role=roles.get(task.agent);
        const body={messageID,agent:task.agent,...select(role),parts:[{type:"text",text:task.prompt}]};
        return finished(await request(client.session,"prompt",{path:{id},body}),task.agent,messageID);
      },
      async lookup(id,task,messageID){
        const child=await request(client.session,"get",{path:{id}});
        if(child.id!==id||child.parentID!==parent||!child.directory||normalize(child.directory)!==normalize(root))return {state:"unknown"};
        for(const limit of [16,64,256,1024]){
          const messages=await request(client.session,"messages",{path:{id},query:{limit}});
          if(!Array.isArray(messages))return {state:"unknown"};
          if(!messages.length)return {state:"empty"};
          const last=messages.filter(m=>m.info?.role==="assistant"&&m.info.parentID===messageID)
            .sort((a,b)=>(b.info.time?.created||0)-(a.info.time?.created||0))[0];
          if(last)return finished(last,task.agent,messageID);
          if(messages.length<limit)break;
        }
        return {state:"unknown"};
      },
      abort:id=>request(client.session,"abort",{path:{id}})
    };
  }
  async function beforeTool(input,output){
    if(input?.tool!=="task" || !validSession(input.sessionID))return;
    const session=await request(client.session,"get",{path:{id:input.sessionID}});
    if(session.parentID || !session.directory || normalize(session.directory)!==normalize(root))return;
    const messages=await request(client.session,"messages",{path:{id:input.sessionID},query:{limit:4}});
    const last=messages.filter(m=>m.info?.role==="assistant").sort((a,b)=>(b.info.time?.created||0)-(a.info.time?.created||0))[0];
    if(last?.info?.agent!=="teamagent")return;
    const role=output?.args?.subagent_type;
    if(role==="teamagent-review"){
      const mainRoute=routeText(last.info);
      const roles=await request(client.app,"agents");
      const review=Array.isArray(roles)&&roles.find(a=>a.name===role);
      if(!review||!routeText(review.model)||!mainRoute)throw Error("实际复核或主控路由不可核对，请检查「我的模型」");
      const requested=output.args;
      if((requested.model && ![routeText(review.model),review.model.modelID].includes(requested.model)) ||
         (requested.provider && requested.provider!==review.model.providerID)){
        throw Error("派单指定的复核模型与已选复核岗位不同，请在「我的模型」确认复核路由");
      }
      if(routeText(review.model)===mainRoute&&!await sameModelConfirmed(mainRoute))throw Error("复核与当前主控使用同一路由，请在「我的模型」改选复核模型或显式确认共用");
      requested.model=review.model.modelID;
      requested.provider=review.model.providerID;
    }
    await registerIntent(ledgerFile(root,input.sessionID),input.callID,typeof role==="string"?role.slice(0,80):"unknown",routeText(last.info));
  }
  async function afterTool(input,output){
    if(input?.tool!=="task"||!validSession(input.sessionID)||!validSession(output?.metadata?.sessionId))return;
    await recordNativeChild(ledgerFile(root,input.sessionID),input.callID,output.metadata.sessionId);

  }
  const tool={
    teamagent_plan:{
      description:"在原生派单之前登记本会话的计划，适用于人工复核或定性工作。计划文件取自 teamagent_status。",args:{},
      async execute(_,ctx){
        await primary(ctx);
        const raw=JSON.parse(bytesAt(root,planPath(ctx.sessionID),MAX_PLAN).toString("utf8").replace(/^\uFEFF/,""));
        return JSON.stringify(await registerNativePlan(ledgerFile(root,ctx.sessionID),raw));
      }
    },
    teamagent_status:{
      description:"查看本次受控工作流和专属计划路径。先调用本工具，再写入计划，最后调用 teamagent_run。",args:{},
      async execute(_,ctx){
        await primary(ctx);
        const status=statusOf(root,ctx.sessionID);
        return JSON.stringify({planPath:planPath(ctx.sessionID),workflow:status,plan:planSummary(ledgerFile(root,ctx.sessionID)),
          instructions:"每项任务必须有 id、agent、prompt、dependsOn 和 checks。可用 JSON Pointer 精确比值（equals 或 equalsFrom）、文件 sha256、可选 fresh。已有冻结计划直接调用 teamagent_run 可核对原子会话。"});
      }
    },
    teamagent_run:{
      description:"按本主会话的计划文件启动或恢复原生 Kilo 子会话，执行依赖、并发、派单预算、超时和本地文件验收。",args:{},
      async execute(_,ctx){
        const scope=await primary(ctx);
        const file=ledgerFile(root,ctx.sessionID);
        const existing=readLedger(file);
        let raw;
        try { raw=JSON.parse(bytesAt(root,planPath(ctx.sessionID),MAX_PLAN).toString("utf8").replace(/^\uFEFF/,"")); }
        catch(e) {
          if(e.code==="ENOENT"&&existing)raw=existing.plan;
          else throw Error("请将有效的 JSON 计划写入 "+planPath(ctx.sessionID));
        }
        const plan=validatePlan(raw),adapter=await adapterFor(ctx,scope,plan);
        return JSON.stringify(await runWorkflow({root,session:ctx.sessionID,plan,adapter,signal:ctx.abort}));
      }
    }
  };
  return {tool,beforeTool,afterTool};
}
module.exports={createWorkflowTools,statusOf,planOf:(root,id)=>planSummary(ledgerFile(root,id)),permitted};
