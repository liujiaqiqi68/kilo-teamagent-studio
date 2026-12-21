"use strict";

const fs = require("node:fs");
const crypto=require("node:crypto");
const {readPair,routeOK}=require("./personal.cjs");
const path = require("node:path");
const {fileURLToPath}=require("node:url");
const {planSummary,registerNativePlan,registerIntent,recordNativeChild,runWorkflow,validatePlan,ledgerFile,readLedger,resumable,summary,bytesAt,validSession,MAX_PLAN,imagePath,reviewVerdict}=require("./workflow.cjs");

const normalize = name => {
  if(typeof name!=="string"||!path.isAbsolute(name)||(process.platform==="win32"&&path.parse(name).root.length<2))
    throw Error("Absolute project directory required");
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
  return {state:info.finish==="stop"&&Number.isFinite(info.time?.completed)?"finished":"unknown",route:routeText(info),variant:info.variant,
    text:publicText(message),completedAt:info.time?.completed};
}
const publicText=message=>(message?.parts||[]).filter(p=>p.type==="text"&&!p.synthetic&&!p.ignored&&typeof p.text==="string").map(p=>p.text).join("\n");
const sha=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
function attachmentRef(part,root){
  const url=typeof part.url==="string"?part.url:"";
  const ref={name:path.basename(String(part.filename||"附件")).slice(0,180)};
  let source=part.source?.path;
  if(url.startsWith("file:"))try{source=fileURLToPath(url)}catch{}
  if(typeof source==="string"){
    const relative=path.relative(root,path.resolve(root,source)).split(path.sep).join("/");
    try{
      const bytes=bytesAt(root,relative);
      ref.path=relative;ref.sha256=sha(bytes);
    }catch{}
  }
  if(url.startsWith("data:")){
    // The inline attachment owns its identity even if the old project path has since changed.
    const unknown={name:ref.name}, maxBytes=16*1024*1024;
    const comma=url.indexOf(",");
    if(comma<0||comma>512||url.length-comma-1>4*Math.ceil(maxBytes/3)||!/^data:[^,]*;base64$/i.test(url.slice(0,comma)))return unknown;
    const encoded=url.slice(comma+1);
    if(!encoded||/[^A-Za-z0-9+/=]/.test(encoded))return unknown;
    const bytes=Buffer.from(encoded,"base64"), canonical=bytes.toString("base64");
    if(bytes.length>maxBytes || (encoded!==canonical&&encoded!==canonical.replace(/=+$/,"")))return unknown;
    const digest=sha(bytes);
    if(ref.sha256!==digest)delete ref.path;
    ref.sha256=digest;
  }
  return ref;
}
function authoredText(message,session,id,root){
  if(message?.info?.role!=="user"||message.info.id!==id||message.info.sessionID!==session)return null;
  const parts=(message.parts||[]).filter(p=>p.type==="text"&&!p.synthetic&&!p.ignored&&typeof p.text==="string").map(p=>p.text);
  const text=parts.join("\n\n");
  const attachments=(message.parts||[]).filter(p=>p.type==="file"&&!p.ignored&&!p.synthetic).map(p=>attachmentRef(p,root));
  return {messageID:id,text,bytes:Buffer.byteLength(text),sha256:sha(text),...(attachments.length?{attachments}:{})};
}
function taskPrompt(task,ticket){
  if(!ticket)return task.prompt;
  const parts=[];
  if(ticket.context)parts.push("原始用户任务（本会话冻结文本）",ticket.context.text);
  if(ticket.confirmation)parts.push("本次执行确认与追加要求",ticket.confirmation.text);
  const attachments=[...(ticket.context?.attachments||[]),...(ticket.confirmation?.attachments||[])];
  if(attachments.length)parts.push("用户所选附件（原件按本岗分工读取）",JSON.stringify(attachments));
  if(ticket.shared)parts.push("已冻结的共同约束",ticket.shared);
  if(ticket.upstream.length){
    parts.push("前置岗位交付。引用其证据，对判断自行核对。",JSON.stringify(ticket.upstream));
  }
  parts.push("本岗工作指令",task.prompt);
  if(ticket.required.length)parts.push("请用 Kilo read 亲自完整读取以下项目相对路径。长文本可按 offset/limit 分段；视觉输入必须读取原图。",JSON.stringify(ticket.required));
  if(ticket.review)parts.push("完成核查后，最终公开回答只写一行 TEAMAGENT_AUDIT 加一个 JSON 对象。taskId 必须为 "+JSON.stringify(task.id)+"。证据清单为 "+JSON.stringify([...ticket.required,...task.dependsOn.map(id=>"task:"+id)])+"。decision 为 PASS、REVISE 或 BLOCKED；reason 写判断与理由；evidence 列出亲自读取的证据相对路径。缺证据写 BLOCKED，发现错误写 REVISE。");
  return parts.join("\n\n");
}
function readReceipts(root,names,turn){
  const successful=turn.flatMap(m=>(m.parts||[]).filter(p=>p.type==="tool"&&p.tool==="read"&&p.state?.status==="completed").map(p=>p.state));
  return names.map(name=>{
    let bytes;
    try{bytes=bytesAt(root,name)}catch{return {path:name,complete:false}}
    const digest=sha(bytes),normalizePath=s=>process.platform==="win32"?s.toLowerCase():s;
    const expected=normalizePath(path.resolve(root,name));
    const reads=successful.filter(r=>typeof r.input?.filePath==="string"&&normalizePath(path.resolve(root,r.input.filePath))===expected);
    if(imagePath(name)){
      const complete=reads.some(r=>(r.attachments||[]).some(a=>{
        const match=typeof a.url==="string"&&/^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=\r\n]+)$/.exec(a.url);
        return a.type==="file"&&match&&sha(Buffer.from(match[1],"base64"))===digest;
      }));
      return {path:name,sha256:digest,kind:"image",complete};
    }
    const text=bytes.toString("utf8");
    if(!Buffer.from(text,"utf8").equals(bytes))return {path:name,sha256:digest,kind:"binary",complete:false};
    const lines=text.replace(/^\uFEFF/,"").replace(/\r\n/g,"\n").split("\n");
    if(lines.at(-1)==="")lines.pop();
    const seen=new Set();
    for(const read of reads){
      if(typeof read.output!=="string")continue;
      for(const item of read.output.matchAll(/^(\d+): ([^\r\n]*)/gm)){
        const idx=Number(item[1])-1;
        if(idx>=0&&idx<lines.length&&item[2]===lines[idx])seen.add(idx);
      }
    }
    return {path:name,sha256:digest,kind:"text",linesRead:seen.size,linesTotal:lines.length,complete:reads.length>0&&seen.size===lines.length};
  });
}
function createWorkflowTools(client,root,teamAgentActive=async()=>true) {
  async function request(api,name,options={}) {
    if(typeof api?.[name]!=="function")throw Error("当前 Kilo 缺少工作流接口 "+name);
    const reply=await api[name]({...options,query:{directory:root,...options.query}});
    if(reply?.error||reply?.data==null)throw Error("Kilo 工作流请求未获有效回执");
    return reply.data;
  }
  async function userContext(session,assistant,recent){
    const id=assistant?.parentID;
    if(typeof id!=="string")throw Error("无法绑定原始用户任务，已停止派单");
    let found=recent.find(m=>m.info?.id===id);
    if(!found)found=await request(client.session,"message",{path:{id:session,messageID:id}});
    const context=authoredText(found,session,id,root);
    if(!context)throw Error("当前任务的用户输入缺少可核对的来源");
    return context;
  }
  async function primary(ctx) {
    if(!validSession(ctx?.sessionID) || (ctx.agent && ctx.agent!=="teamagent"))throw Error("请从 Teamagent 主会话运行");
    const current=await request(client.session,"get",{path:{id:ctx.sessionID}});
    if(current.id!==ctx.sessionID || current.parentID || current.time?.archived || !current.directory || normalize(current.directory)!==normalize(root))
      throw Error("当前会话与本项目主会话不符");
    const messages=await request(client.session,"messages",{path:{id:ctx.sessionID},query:{limit:8}});
    const assistant=messages.find(m=>m.info?.id===ctx.messageID&&m.info.role==="assistant")?.info;
    if(assistant?.agent!=="teamagent")throw Error("无法核对本次调用的 Teamagent 主控身份");
    return {current,assistant,taskContext:await userContext(ctx.sessionID,assistant,messages)};
  }
  async function turnMessages(id,messageID){
    for(const limit of [16,64,256,1024,4096]){
      const messages=await request(client.session,"messages",{path:{id},query:{limit}});
      if(!Array.isArray(messages))throw Error("会话消息格式不可核对");
      if(messages.length<limit||messages.some(m=>m.info?.id===messageID&&m.info.role==="user"))return messages;
    }
    throw Error("未能完整定位该次派工的消息范围");
  }
  // Check the entire segment as well as linked messages. Filtering by parentID
  // alone silently discards malformed or misattributed intermediate tool turns.
  function intactTurn(messages,id,user,valid){
    const start=messages.findIndex(m=>m.info?.role==="user"&&m.info.sessionID===id&&m.info.id===user);
    if(start<0)return false;
    let closed=false;
    for(let i=0;i<messages.length;i++){
      const m=messages[i],info=m?.info;
      if(i===start)continue;
      if(info?.role==="user"&&info.id===user)return false;
      if(i>start&&info?.role==="user"&&info.sessionID===id&&info.id)closed=true;
      if(i<start||closed){
        if(info?.parentID===user)return false;
      }else if(!valid(m))return false;
    }
    return true;
  }
  async function adapterFor(ctx,primaryInfo,plan) {
    const roles=new Map(),leadRoute=routeText(primaryInfo.assistant);
    const extra=primaryInfo.current.permission??[];
    let config,lead,rules,alwaysDeny,initialPolicies,enforceReviewDiversity;
    const activeModel={providerID:primaryInfo.assistant.providerID,modelID:primaryInfo.assistant.modelID};
    // Do not retain credentials or model configuration. Compare only the effective
    // fields used to authorize and route the dispatch to this role.
    // Permission arrays are ordered rules. Only sort object keys within them.
    const canonical=(_,v)=>v&&typeof v==="object"&&!Array.isArray(v)?
      Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v;
    const policy=(master,session,role,cfg)=>sha(JSON.stringify([master?.permission,session?.permission??[],
      role?.name,role?.mode,role?.permission,role?select(role,cfg):null,cfg?.experimental?.primary_tools],canonical));
    // Collect already-submitted replies before consulting the current dispatch policy.
    let originalLead=leadRoute;
    async function prepare(frozenLead){
      originalLead=frozenLead||leadRoute;
      await sandboxIsOff();
      for (const name of ["create","prompt","abort","get","messages","children"]) if(typeof client.session?.[name]!=="function")
        throw Error("当前 Kilo 缺少受控派单需要的 "+name+" 接口");
      const agents=await request(client.app,"agents");
      if(!Array.isArray(agents))throw Error("Kilo 岗位清单不可读取");
      lead=agents.find(a=>a.name==="teamagent");
      if(!Array.isArray(lead?.permission))throw Error("Kilo 未返回主控的有效岗位授权");
      if(!Array.isArray(extra))throw Error("当前会话的权限格式尚未验证");
      rules=[...lead.permission,...extra];
      if(plan.requireDifferentReview){
        const parent=primaryInfo.assistant.parentID;
        const recent=await turnMessages(ctx.sessionID,parent);
        const valid=intactTurn(recent,ctx.sessionID,parent,m=>m?.info?.role==="assistant"&&
          m.info.parentID===parent&&m.info.sessionID===ctx.sessionID&&m.info.agent==="teamagent"&&routeText(m.info)===leadRoute);
        const turn=recent.filter(m=>m.info?.role==="assistant"&&m.info.parentID===parent);
        if(!valid||!leadRoute||!turn.some(m=>m.info.id===ctx.messageID)||
          turn.some(m=>m.info.sessionID!==ctx.sessionID||m.info.agent!=="teamagent"||routeText(m.info)!==leadRoute))
          throw Error("主控同一轮存在路由变更或记录不全，未派单。请在固定主控模型后重新复核。");
      }
      enforceReviewDiversity=plan.requireDifferentReview || !await sameModelConfirmed(leadRoute);
      for(const task of plan.tasks){
        const role=agents.find(a=>a.name===task.agent);
        roles.set(task.agent,role);
      }
      config=await request(client.config,"get");
      const primaryTools=Array.isArray(config.experimental?.primary_tools)?config.experimental.primary_tools.filter(t=>typeof t==="string"):[];
      alwaysDeny=["task","question","suggest","agent_manager","teamagent_run","teamagent_status","teamagent_plan",...primaryTools];
      initialPolicies=new Map();
    }
    function initialPolicy(task){
      const key=task.agent;
      if(!initialPolicies.has(key))initialPolicies.set(key,policy(lead,primaryInfo.current,roles.get(key),config));
      return initialPolicies.get(key);
    }
    // The current profile controls new sends only. A historical receipt is judged
    // against the frozen route recorded before that original send.
    function dispatchRole(task){
      const role=roles.get(task.agent);
      if(extra.some(r=>r.action==="ask")||!role||!["subagent","all"].includes(role.mode)||!permitted(rules,task.agent))
        throw Error("该主控未获准直接委派岗位 "+task.agent+"，请在项目岗位权限中核对");
      if(enforceReviewDiversity&&task.agent==="teamagent-review"&&
        (!leadRoute||!routeText(role.model)||routeText(role.model)===leadRoute))
        throw Error("计划要求不同复核路由，请在「我的模型」选择另一条复核路由");
      return role;
    }
    async function authorized(task,ticket){
      try{
        // The provider directory can take time to load. Read it before the final
        // policy snapshot, never between a policy decision and the first prompt.
        const visual=ticket&&(task.kind==="vision"||ticket.required.some(imagePath));
        const model=visual?select(roles.get(task.agent)).model:null;
        const directoryImage=visual?await capability(model,{}):null;
        const cfg=await request(client.config,"get");
        const [list,current]=await Promise.all([request(client.app,"agents"),
          request(client.session,"get",{path:{id:ctx.sessionID}})]);
        if(current.id!==ctx.sessionID||current.parentID||current.time?.archived||!current.directory||normalize(current.directory)!==normalize(root))return false;
        if(!Array.isArray(list)||!list.length)return null;
        const master=list.find(a=>a.name==="teamagent"),role=list.find(a=>a.name===task.agent);
        if(!master||!role)return null;
        if(policy(master,current,role,cfg)!==initialPolicy(task))return false;
        // A strict review constrains the entire live plan, even before the
        // first producer starts. Compare the roster just read, not only its job.
        if(plan.requireDifferentReview)for(const [name,digest] of initialPolicies){
          const matches=list.filter(a=>a.name===name);
          if(!matches.length)return null;
          if(matches.length!==1||policy(master,current,matches[0],cfg)!==digest)return false;
        }
        if(!permitted([...master.permission,...(current.permission??[])],task.agent))return false;
        if(visual){
          const inputs=cfg.provider?.[model.providerID]?.models?.[model.modelID]?.modalities?.input;
          const declared=Array.isArray(inputs)?inputs.includes("image"):null;
          if(directoryImage===false||declared===false)return "image-unavailable";
          if(directoryImage!==true&&declared!==true)return "image-probe";
        }
        if(task.agent==="teamagent-review"){
          const review=routeText(select(role,cfg).model);
          if((review===leadRoute||review===originalLead)&&
             (plan.requireDifferentReview||!await sameModelConfirmed(review)))return false;
        }
        // Complete the policy checks before checking the live prompt target.
        await sandboxIsOff();
        return true;
      }catch(error){return error?.code==="TEAMAGENT_SANDBOX_ON"?"sandbox-on":null}
    }
    async function sandboxIsOff(){
      if(!await teamAgentActive().catch(()=>false))throw Error("项目登记已撤销，已停止派发新任务");
      let reply;
      try{
        if(typeof client.sandbox?.status==="function")reply=await client.sandbox.status({path:{sessionID:ctx.sessionID},query:{directory:root}});
        else if(typeof client._client?.get==="function")reply=await client._client.get({url:"/session/{sessionID}/sandbox",path:{sessionID:ctx.sessionID},query:{directory:root}});
      }catch{}
      if(typeof reply?.data?.enabled!=="boolean"||reply.error)
        throw Object.assign(Error("无法核对 Kilo 沙箱状态。未派单，请在原会话重试。"),{code:"TEAMAGENT_SANDBOX_UNKNOWN"});
      if(reply.data.enabled)throw Object.assign(Error("本会话启用了 Kilo 沙箱，请用原生 task 派单以继承其隔离策略"),{code:"TEAMAGENT_SANDBOX_ON"});
    }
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
      const ceiling=[...specific,...inherited,...blocked.map(permission=>({permission,pattern:"*",action:"deny"}))];
      if(role.name!=="teamagent-review")return ceiling;
      // Formal audit can read local evidence. Preserve each target-specific read policy exactly.
      const readRules=[];
      for(const permission of ["read","glob","grep"]){
        for(const rule of [...(role.permission||[]),...ceiling]){
          if(matches(rule.permission,permission))readRules.push({...rule,permission});
        }
      }
      return [{permission:"*",pattern:"*",action:"deny"},...readRules];

    }
    function select(role,settings=config){
      let configured;
      if(!routeText(role.model)&&settings.subagent_model){
        const route=settings.subagent_model,slash=typeof route==="string"?route.indexOf("/"):-1;
        if(slash<=0)throw Error("Kilo 子代理默认模型使用自定义简称，请在岗位绑定完整路由或使用原生 task");
        configured={providerID:route.slice(0,slash),modelID:route.slice(slash+1)};
      }
      const model=routeText(role.model)?role.model:configured||activeModel;
      if(!routeText(model))throw Error("无法核对本次派工模型");
      const variant=settings.subagent_variant_overrides?.[routeText(model)] ||
        (routeText(role.model)?role.variant:configured?settings.subagent_variant:primaryInfo.assistant.variant);
      return {model,...(typeof variant==="string"&&variant?{variant}:{})};
    }
    async function capability(model,settings=config){
      const modelIndex=new Map();
      const ref=routeText(model);
      const cfg=settings.provider?.[model.providerID]?.models?.[model.modelID];
      if(Array.isArray(cfg?.modalities?.input)&&!cfg.modalities.input.includes("image"))return false;
      try{
        const data=await request(client.provider,"list"),entries=data.all||data.providers||[];
        for(const provider of entries){
          for(const [id,m] of Object.entries(provider.models||{}))
            if(typeof m?.capabilities?.input?.image==="boolean")modelIndex.set(provider.id+"/"+id,m.capabilities.input.image);
        }
      }catch{}
      return modelIndex.get(ref)??(Array.isArray(cfg?.modalities?.input)?cfg.modalities.input.includes("image"):null);
    }
    const receiptDigest=m=>{
      const i=m?.info;
      return i?.id?sha(JSON.stringify([i.id,i.sessionID,i.parentID,i.role,i.agent,i.finish,!!i.error,
        routeText(i),i.variant,i.time?.created,i.time?.completed,!!i.summary,publicText(m),
        (m.parts||[]).filter(p=>p.type==="tool").map(p=>[p.tool,p.callID,p.state])],canonical)):"";
    };
    async function answer(id,task,messageID,ticket,provided){
      // A direct negative decision remains a stop even if the journal
      // temporarily fails. Retrying a lookup cannot silently turn it into PASS.
      if(provided&&ticket?.review){
        const direct=finished(provided,task.agent,messageID);
        if(direct.state!=="finished"||provided.info.sessionID!==id||!provided.info.id)return {state:"conflict"};
        const audit=reviewVerdict(direct.text,task.id,[...ticket.required,...task.dependsOn.map(k=>"task:"+k)]);
        if(audit.decision!=="PASS")return {state:"conflict",audit};
      }
      const messages=await turnMessages(id,messageID);
      if(!messages.length)return {state:"empty"};
      const start=messages.findIndex(m=>m.info?.role==="user"&&m.info.id===messageID&&m.info.sessionID===id);
      if(start<0)return {state:"unknown"};
      const turn=messages.filter(m=>m.info?.sessionID===id&&m.info.role==="assistant"&&m.info.parentID===messageID&&m.info.agent===task.agent);
      // A terminal direct response and the journal must agree. Never choose
      // one side of a conflicting decision, even after process recovery.
      const snapshots=new Map();
      for(const m of provided?[...turn,provided]:turn){
        const i=m.info;
        if(!i?.id)return {state:"conflict"};
        const value=receiptDigest(m);
        if(snapshots.has(i.id)&&snapshots.get(i.id)!==value)return {state:"conflict"};
        snapshots.set(i.id,value);
      }
      if(provided&&!turn.some(m=>m.info.id===provided.info.id))return {state:"unknown"};
      turn.sort((a,b)=>(a.info.time?.created||0)-(b.info.time?.created||0)||String(a.info.id).localeCompare(String(b.info.id)));
      const result=finished(turn.at(-1),task.agent,messageID);
      if(provided&&turn.at(-1)?.info?.id!==provided.info.id)return {state:"conflict"};
      if(result.state==="finished"){
        result.receiptDigest=receiptDigest(turn.at(-1));
        // Include the read/tool messages, not just the final answer. Check the immediate
        // prompt reply as well, even when an SDK listing already contains the same id.
        // The frozen dispatch route is compared by outcome. Recovery may use a newer profile.
        const expected=result.route;
        const valid=m=>m?.info?.role==="assistant"&&m.info.sessionID===id&&m.info.parentID===messageID&&
          m.info.agent===task.agent&&routeText(m.info)===expected;
        result.turnRouteVerified=turn.every(valid)&&intactTurn(messages,id,messageID,valid)&&(!provided||valid(provided));
        result.finalText=result.text;
        result.text=turn.map(publicText).filter(Boolean).join("\n\n");
        const end=messages.findIndex((m,i)=>i>start&&m.info?.role==="user"&&!(m.parts||[]).some(p=>p.type==="compaction"));
        result.compacted=messages.slice(start,end===-1?undefined:end).some(m=>m.info?.sessionID===id&&(m.info.summary===true||(m.parts||[]).some(p=>p.type==="compaction")));
        if(ticket?.required?.length)result.inputs=readReceipts(root,ticket.required,turn);
      }
      return result;
    }
    const parent=ctx.sessionID;
    async function currentChild(id,role){
      const child=await request(client.session,"get",{path:{id}});
      if(child.id!==id||child.parentID!==parent||child.time?.archived||
         typeof child.directory!=="string"||!path.isAbsolute(child.directory)||normalize(child.directory)!==normalize(root))return false;
      if(role&&!Array.isArray(child.permission))return "missing";
      if(role&&JSON.stringify(child.permission,canonical)!==JSON.stringify(permissionFor(role),canonical))return "changed";
      return true;
    }
    const childTitle=(t,key)=>plan.id+" / "+t.id+" [TA-"+key+"] (@"+t.agent+" subagent)";
    return {
      prepare,leadRoute,leadTurnVerified:plan.requireDifferentReview===true,tracksSubmission:true,
      get enforceReviewDiversity(){return enforceReviewDiversity},taskContext:primaryInfo.taskContext,
      async preflight(task,ticket){
        if(task.kind==="vision" || ticket.required.some(imagePath)){
          const canSee=await capability(select(roles.get(task.agent)).model);
          if(canSee!==true)return canSee===false?"该视觉岗位的 Kilo 路由标为不接收图像":{retryImage:true};
        }
        return "";
      },
      expectedRoute:task=>{
        const role=dispatchRole(task);
        if(plan.requireDifferentReview)initialPolicy(task);
        return routeText(select(role).model);
      },
      policyDigest:initialPolicy,
      expectedVariant:task=>select(roles.get(task.agent)).variant,
      async create(task,key,active,begin){
        const ready=await authorized(task);
        if(ready==="sandbox-on")return {state:ready};
        if(!ready)return {state:ready===null?"probe-unavailable":"policy-changed"};
        if(active&&!active())throw Error("派单已取消或超时");
        begin?.();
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
      async prompt(id,task,messageID,ticket,stillValid,begin,capture){
        const ready=await authorized(task,ticket);
        if(ready==="image-unavailable"||ready==="image-probe"||ready==="sandbox-on")return {state:ready};
        if(!ready)return {state:ready===null?"probe-unavailable":"policy-changed"};
        const role=dispatchRole(task);
        const body={messageID,agent:task.agent,...select(role),parts:[{type:"text",text:taskPrompt(task,ticket)}]};
        try{
          const target=await currentChild(id,role);
          if(target==="missing")return {state:"unverified-child"};
          if(target==="changed")return {state:"policy-changed"};
          if(!target)return {state:"target-changed"};
        }
        catch{return {state:"probe-unavailable"}}
        // Kilo has no atomic parent/child precondition on prompt. Re-read the
        // mutable parent after the child lookup and fail closed on any change.
        try{
          const leadNow=await request(client.session,"get",{path:{id:parent}});
          if(leadNow.id!==parent||leadNow.time?.archived||leadNow.parentID||!leadNow.directory||
             normalize(leadNow.directory)!==normalize(root)||policy(lead,leadNow,role,config)!==initialPolicy(task))
            return {state:"policy-changed"};
        }catch{return {state:"probe-unavailable"}}
        if(stillValid&&!stillValid())return {state:"invalidated"};
        begin?.();
        const response=await request(client.session,"prompt",{path:{id},body});
        capture(receiptDigest(response));
        return answer(id,task,messageID,ticket,response);
      },
      async lookup(id,task,messageID,ticket){
        if(!await currentChild(id))return {state:"unknown"};
        return answer(id,task,messageID,ticket);
      },
      abort:async id=>{if(await currentChild(id))return request(client.session,"abort",{path:{id}})}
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
    if(typeof output?.args?.prompt==="string"){
      const latest=await userContext(input.sessionID,last.info,messages);
      const context=readLedger(ledgerFile(root,input.sessionID)+".plan")?.context||latest;
      const confirmation=context.messageID!==latest.messageID?latest:null;
      output.args.prompt=taskPrompt({prompt:output.args.prompt},{context,confirmation,shared:"",upstream:[],required:[],review:false});
    }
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
        const scope=await primary(ctx);
        const raw=JSON.parse(bytesAt(root,planPath(ctx.sessionID),MAX_PLAN).toString("utf8").replace(/^\uFEFF/,""));
        return JSON.stringify(await registerNativePlan(ledgerFile(root,ctx.sessionID),raw,scope.taskContext,root));
      }
    },
    teamagent_status:{
      description:"查看本次受控工作流和专属计划路径。先调用本工具，再写入计划，最后调用 teamagent_run。",args:{},
      async execute(_,ctx){
        const scope=await primary(ctx);
        const status=statusOf(root,ctx.sessionID);
        return JSON.stringify({attachments:scope.taskContext.attachments||[],planPath:planPath(ctx.sessionID),workflow:status,plan:planSummary(ledgerFile(root,ctx.sessionID)),
          instructions:"主控按独立交付尽量并行。任务填写 id、kind 或 agent、prompt、dependsOn；inputs 是需亲自完整读取的相对路径。kind 可为 planning、vision、implementation、frontend、review。vision 需要原图 inputs。用户附件要用原始文件作 inputs，内嵌附件按 SHA 匹配。只有聊天附件时请用户将原件放入项目。实现岗位填写 checks。原始派工文本和上游公开成果自动随任务转交，sharedContext 可写前序已确认的完整约束。正式放行设 requireDifferentReview 为 true。复核路由须区别于主控及相关的全部上游执行岗位，独立核对证据并返回结构化 PASS。共用路由或路由不明时不得宣称独立复核通过。不同路由仍可能指向同一模型。现有流程用原会话恢复。"});
      }
    },
    teamagent_run:{
      description:"按本主会话的计划文件启动或恢复原生 Kilo 子会话，执行依赖、并发、派单预算、超时和本地文件验收。",args:{},
      async execute(_,ctx){
        const scope=await primary(ctx);
        const file=ledgerFile(root,ctx.sessionID);
        const existing=readLedger(file);
        if(existing&&!resumable(existing))return JSON.stringify(summary(existing));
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
