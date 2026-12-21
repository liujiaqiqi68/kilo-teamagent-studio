"use strict";
const captions={scheduled:"已定时",offline:"会话离线",approval:"等你批准",question:"等你答复",busy:"执行中",finished:"已完成",failed:"遇到错误",retry:"重试中",incomplete:"待核对",pastFailed:"历史失败",pastIncomplete:"历史未完成",waiting:"等待中",idle:"待派单",unknown:"待连接"};
const api=acquireVsCodeApi();
const fish=createFishCompanion(api,
  member=>openDetails(member?{kind:"member",key:member,title:"需要关注的会话"}:null),
  ()=>{const box=byId("workflow");if(!box.hidden){box.open=true;box.querySelector("summary").focus();box.scrollIntoView({block:"nearest"});}}
);

const reduced=matchMedia("(prefers-reduced-motion: reduce)");
let current=null,crewState={},sceneDirty=true,lastPainting=-1;
let followedSession="",sampledPeak=0,lastGood=null,detailFilter=null;
let alertRows=new Set();
function screenState(row){
 if(!alertRows.has(row.id)){
   if(row.state==="failed")return "pastFailed";
   if(row.state==="incomplete")return "pastIncomplete";
 }
 return row.state;
}
function element(tag,cls,txt){const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n}
function clockText(t){return new Date(t).toLocaleTimeString("zh-CN",{hour12:false,hour:"2-digit",minute:"2-digit",second:"2-digit"})}
function roleView(key,s){
 const group=key==="lead"?(s.root?[s.root]:[]):s.children.filter(x=>x.role===key);
 const rank=severity;
 const ordered=group.slice().sort((a,b)=>(rank[screenState(a)]??5)-(rank[screenState(b)]??5)||(b.ended||b.started||0)-(a.ended||a.started||0));
 const item=ordered[0];
 let state=item?screenState(item):(s.connection==="offline"?"unknown":"idle");
 if(state==="finished"&&group.some(x=>screenState(x)==="pastFailed"))state="pastFailed";
 const active=group.filter(x=>x.state==="busy"||x.state==="retry").length,done=group.filter(x=>x.state==="finished").length;
 return {state,group,active,done,item};
}
function routeUsable(route){
 if(typeof route!=="string"||route.trim()!==route||route.length>320||route.includes("//"))return false;
 const i=route.indexOf("/"),p=route.slice(0,i),m=route.slice(i+1);
 return i>0&&/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*$/u.test(p)&&m===m.trim()&&/^[\p{L}\p{N}_@][\p{L}\p{M}\p{N} _./:@+\-[\]()]*$/u.test(m)&&!m.endsWith("/");
}
function routeText(item,config){
 if(item?.model){
   const lead=current?.workflow?.tasks?.some(t=>t.childId===item.id)?current.workflow.leadRoute:current?.plan?.reviews?.find(r=>r.childId===item.id)?.leadRoute;
   const review=item.role==="review"&&routeUsable(lead)&&routeUsable(item.model)?(item.model===lead?" · 与主控共用路由":" · 与主控路由不同"):"";
   return "调用 "+item.model+" · "+(item.variant||"档位未报告")+review;
 }
 if(config?.personal)return "个人选择 "+config.personal+" · "+(config.personalEffort||config.variant||"默认档位");
 if(config?.model?.startsWith("teamagent-profile/"))return "请选择本机模型";
 return config?.model?"项目配置 "+config.model+" · "+(config.variant||"默认档位"):"尚无模型记录";
}
function childLabel(x){return x.title||"子任务 "+String(x.id).slice(-6)}
const selectRoot=byId("rootSelect"),filesButton=byId("files"),handoffButton=byId("handoff"),decisionButton=byId("decision"),exportButton=byId("exportHandoff");
const decisionDialog=byId("decisionDialog"),decisionForm=byId("decisionForm"),decisionSave=byId("decisionSave");
let decisionSession="";
let menuSignature="",pendingWatch=null,attentionID="";
const attentionButton=byId("attentionRoot");
function fileCount(n){filesButton.textContent=n?"交付文件 · "+n:"登记文件"}
const workflowStates={checking:"核对岗位",queued:"等待派发",dispatching:"正在派发",running:"执行中",passed:"验收通过",failed:"验收失败",blocked:"已阻断",uncertain:"结果待确认"};
function workflowState(state){return Object.hasOwn(workflowStates,state)?workflowStates[state]:"未识别的状态 "+String(state||"")}
let workflowSignature="";
let profilePair=null;
byId("plannerSettings").onclick=()=>api.postMessage({type:"planning"});
function showProfile(s){
 const panel=byId("profileRoutes"),pair=profilePair,routes=s?.routes||{};
 panel.hidden=!pair;
 if(!pair)return;
 const effort=v=>v===null?"模型默认":v===undefined?"沿用岗位档位":String(v);
 byId("profileLead").textContent=pair.lead+" · "+effort(pair.effort?.lead);
 const planner=routes["role:teamagent-plan"];
 const planRoute=pair.planning||planner?.personal||planner?.model||pair.planningEffective||pair.lead;
 const fallback=Object.hasOwn(pair.effort||{},"planning")?pair.effort.planning:planRoute===pair.lead?pair.effort?.lead:pair.planningEffortEffective;
 const currentPlanner=planner&&planner.personal===planRoute;
 const shownPlannerEffort=currentPlanner?(planner.personalEffort||effort(planner.variant||undefined)):effort(fallback);
 byId("profilePlanner").textContent=planRoute+" · "+shownPlannerEffort;
 byId("profileVision").textContent=pair.vision+" · "+effort(pair.effort?.vision);
 const review=routes.review,personalReview=Object.hasOwn(pair,"reviewEffective")?pair.reviewEffective:pair.review;
 const route=review?.reviewDisabled?null:(review?.personal??personalReview);
 const same=review?.reviewSameModel??pair.reviewSameRoute;
 byId("profileReview").textContent=route?route+" · "+(review?.personalEffort||effort(pair.reviewEffortEffective))+
   (same?" · 已确认与主控同模型":""):"未启用，需选择独立模型或确认使用同模型";
}
function showWorkflow(s){
 const compat=s.compatibility,warn=byId("adapterWarning");
 warn.hidden=!compat&&!s.root;
 if(!warn.hidden){
   const details=[];
   const version=compat?.kiloVersion&&compat.kiloVersion!=="unknown"?compat.kiloVersion:"未报告";
   warn.dataset.level=compat?.status||"unknown";
   for(const [key,label] of [["missingMethods","缺少方法"],["unknownStates","未识别状态"],["unknownEvents","未识别事件"],["invalidResponses","非预期返回"]]){
     if(Array.isArray(compat?.[key])&&compat[key].length)details.push(label+"："+compat[key].join("、"));
   }
   const coverage=Object.values(compat?.pendingCoverage||{});
   if(compat?.discoveryLimited)details.push("部分会话暂不可读");
   if(s.partialTree)details.push("子会话列表正在同步，请回 Kilo 核对待办");
   if(coverage.includes("list-unavailable"))details.push("待办列表暂不可读，请回 Kilo 核对");
   else if(coverage.includes("events-only"))details.push("部分待办仅可观察实时事件");
   const status=["offline","stale"].includes(s.connection)&&compat?.status==="available"?"接口已识别，本次会话暂不可读":({available:"SDK 观测可用",limited:"SDK 观测受限",unavailable:"SDK 观测不可用"})[compat?.status]||"SDK 能力未报告";
   warn.textContent="Kilo "+version+" · 协议 "+(Number.isSafeInteger(compat?.protocol)?compat.protocol:"未报告")+" · "+status+(details.length?" · "+details.join(" / "):"");
 }
 const panel=byId("workflow"),flow=s.root&&s.workflow;
 panel.hidden=!flow||typeof flow.id!=="string"||!Array.isArray(flow.tasks);
 if(panel.hidden){workflowSignature="";panel.open=false;return}
 const sig=JSON.stringify([s.root.id,flow,s.connection]);
 if(sig===workflowSignature)return;
 workflowSignature=sig;
 const n=value=>Number.isSafeInteger(value)&&value>=0?value:"—";
 const overview=flow.reviewPending&&flow.state==="passed"?"执行结束":workflowState(flow.state);
 byId("workflowOverview").textContent=(s.connection==="stale"?"上次读数 · ":"运行记录 · ")+overview+(flow.auditStatus?" · "+flow.auditStatus:"")+" · 并发上限 "+n(flow.concurrency)+" · 派单预算已用 "+n(flow.dispatches)+"/"+n(flow.maxDispatches)+" 次";
 byId("workflowId").textContent="工作流 "+flow.id+(flow.context?" · 原始任务 "+flow.context.bytes+" 字节 · "+flow.context.sha256.slice(0,12):"");
 const list=byId("workflowTasks");list.replaceChildren();
 for(const task of flow.tasks){
   if(!task||typeof task.id!=="string")continue;
   const li=element("li"),line=element("div","workflowLine"),state=element("span","workflowState",task.reviewPending?"待独立复核":workflowState(task.state));
   state.dataset.state=task.reviewPending?"uncertain":task.state;line.append(element("b","",task.id),state);li.append(line);
   if(task.reason)li.append(element("p","",task.reason));
   if(task.audit)li.append(element("small","", (task.reviewPending?"原始回执 ":"复核结论 ")+task.audit.decision));
   if(task.inputs?.length)li.append(element("small","", "派工时完整读取 "+task.inputs.filter(f=>f.complete).length+" / "+task.inputs.length+" 份指定输入"));

   if(task.agent==="teamagent-review"&&task.route){
     const kind=routeUsable(flow.leadRoute)&&routeUsable(task.route)?(task.route===flow.leadRoute?"与主控共用路由":"与主控路由不同"):"主控路由待核";
     li.append(element("p","",kind+" · "+task.route));
   }
   if(task.reviewRoutes?.shared?.length)li.append(element("p","routeNote","复核共用路由 · "+task.reviewRoutes.shared.join("、")));
   if(task.reviewRoutes?.missing?.length)li.append(element("p","routeNote","路由待核 · "+task.reviewRoutes.missing.join("、")));
   const meta=[];
   if(task.childId)meta.push("子会话 "+task.childId);
   if(Array.isArray(task.evidence)&&task.evidence.length)meta.push("已报告 "+task.evidence.length+" 项文件证据");
   if(meta.length)li.append(element("small","",meta.join(" · ")));
   list.append(li);
 }
}
function closeDecision(){if(decisionDialog.open)decisionDialog.close();decisionSession="";decisionSave.disabled=false}
decisionButton.onclick=()=>{
 if(!current?.root||decisionButton.disabled)return;
 decisionForm.reset();decisionSession=current.root.id;
 byId("decisionSession").textContent=(current.root.title||"团队任务")+" · "+decisionSession;
 decisionSave.disabled=false;decisionDialog.showModal();byId("decisionText").focus();
};
byId("decisionClose").onclick=closeDecision;byId("decisionCancel").onclick=closeDecision;
decisionDialog.addEventListener("close",()=>{decisionSession="";decisionSave.disabled=false});
decisionForm.addEventListener("submit",e=>{
 e.preventDefault();
 if(decisionSave.disabled||decisionButton.disabled||!decisionSession||current?.root?.id!==decisionSession)return;
 const record={source:byId("decisionSource").value,decision:byId("decisionText").value.trim(),reason:byId("decisionReason").value.trim(),evidence:byId("decisionEvidence").value.trim(),next:byId("decisionNext").value.trim()};
 for(const [field,value] of [["decisionText",record.decision],["decisionReason",record.reason],["decisionNext",record.next]]){
   if(!value){byId(field).focus();return}
 }
 decisionSave.disabled=true;api.postMessage({type:"decision",id:decisionSession,record});
});
function deskView(s){
 const roots=Array.isArray(s.roots)?s.roots:[];
 const section=byId("sessionTools");
 section.hidden=!roots.length&&!s.watch&&!s.root;
 if(decisionSession&&(s.connection!=="ready"||s.root?.id!==decisionSession))closeDecision();
 // Clear controls even when the last wait disappeared during a disconnect.
 if(pendingWatch!==null&&pendingWatch===s.watch)pendingWatch=null;
 const locked=pendingWatch!==null||s.connection!=="ready"||!s.root;
 filesButton.disabled=locked;handoffButton.disabled=locked;decisionButton.disabled=locked;exportButton.disabled=locked;
 fileCount(s.fileCount||0);
 const blocked=roots.filter(r=>r.attention>0&&r.id!==s.root?.id);
 attentionID=blocked[0]?.id||"";
 attentionButton.hidden=!attentionID;
 attentionButton.disabled=s.connection==="stale"||s.connection==="offline"||pendingWatch!==null;
 if(attentionID){attentionButton.textContent=blocked.length+" 项任务等你处理"+(blocked[0].unreadable?" · 会话暂不可读":"");attentionButton.title="查看 "+(blocked[0].title||"待处理会话")}
 byId("sessionCount").textContent="查看会话 · "+roots.length;
 const wanted=pendingWatch??s.watch??"";
 const opts=[["","自动跟随活跃任务"],...roots.map(r=>[r.id,(r.title||"未命名任务")+" · "+(captions[r.state]||"待核对")+(r.attention?" · 待处理 "+r.attention:"")+" · "+r.id.slice(-6)])];
 if(wanted&&!opts.some(([id])=>id===wanted))opts.push([wanted,"已固定 · 暂不可用 · "+wanted.slice(-6)]);
 const sig=JSON.stringify(opts);
 if(sig!==menuSignature){selectRoot.replaceChildren(...opts.map(([v,t])=>new Option(t,v)));menuSignature=sig}
 selectRoot.value=wanted;
 selectRoot.disabled=!s.watch&&!roots.length&&(s.connection==="stale"||s.connection==="offline");
}
selectRoot.onchange=()=>{
 fish.switching();
 byId("failedRecords").disabled=true;
 closeSwarm();swarm.hidden=true;pendingWatch=selectRoot.value;lastGood=null;filesButton.disabled=true;handoffButton.disabled=true;decisionButton.disabled=true;exportButton.disabled=true;closeDecision();
 byId("workflow").hidden=true;byId("noDispatch").hidden=true;byId("adapterWarning").hidden=true;
 for(const id of ["planned","observed","done","failed","working","peak"])byId(id).textContent="—";
 byId("planSource").textContent="";
 byId("source").dataset.kind="pending";byId("source").textContent="正在切换";
 byId("caption").textContent="正在切换，等待所选会话的本机进度。";
 api.postMessage({type:"pin",id:pendingWatch});
};
attentionButton.onclick=()=>{if(attentionID){selectRoot.value=attentionID;selectRoot.onchange()}};
filesButton.onclick=()=>{if(current?.root&&!filesButton.disabled)api.postMessage({type:"files",id:current.root.id})};
handoffButton.onclick=()=>{if(current?.root&&!handoffButton.disabled)api.postMessage({type:"handoff",id:current.root.id})};
exportButton.onclick=()=>{if(current?.root&&!exportButton.disabled)api.postMessage({type:"handoff",id:current.root.id,export:true})};
// Swarm is a separate, read-only feed. Never put posts in status snapshots or the handoff.
const swarm=byId("swarm"),swarmTitle=byId("swarmTitle"),swarmList=byId("swarmList");
let swarmRoot="",swarmTicket="",swarmPage=null,swarmMode="all",swarmTimer,swarmSignature="";
function closeSwarm(){
 if(swarmRoot)api.postMessage({type:"swarm-watch",id:""});
 clearTimeout(swarmTimer);swarmPage=null;swarmRoot="";swarmTicket="";swarmSignature="";swarmMode="all";
 swarmTitle.setAttribute("aria-expanded","false");byId("swarmFeed").hidden=true;
 byId("swarmHint").textContent="查看模型交流";byId("swarmInfo").textContent="";swarmList.replaceChildren();
}
function swarmGuard(){
 clearTimeout(swarmTimer);
 swarmTimer=setTimeout(()=>{if(swarmRoot){swarmPage={state:"timeout"};paintSwarm()}},16000);
}
function paintSwarm(){
 if(!swarmRoot||current?.root?.id!==swarmRoot)return;
 const tools=swarmMode==="tools",focus=swarmMode==="focus";
 const categories={INFO:"进展",ASK:"提问",HOLD:"阻塞",VETO:"异议",RESULT:"结果"};
 const priority=k=>["ASK","HOLD","VETO"].includes(k);
 const page=swarmPage,ready=page?.state==="ready"&&Array.isArray(page.rows);
 const data=ready?page.rows.slice(0,40):[];
 byId("swarmHint").textContent=ready?"最近 "+data.length+" 条":"本机会话";
 for(const b of swarm.querySelectorAll("[data-view]"))b.setAttribute("aria-pressed",String(b.dataset.view===swarmMode));
 let rows=[],info;
 if(tools){
   rows=[current.root,...current.children].filter(x=>x.tool).sort((a,b)=>(b.updated||0)-(a.updated||0)).slice(0,60)
      .map(x=>({from:(x.id===swarmRoot?"主控":x.agent||x.role||"成员")+" · "+x.id.slice(-5),at:x.updated,body:"最近观察到的工具  "+x.tool,status:captions[x.state]||"待确认"}));
   info=rows.length?"每个会话显示最近一次可见工具和会话更新时间。标签表示会话状态。":"暂未观察到工具调用。";
 }else{
   rows=data.filter(x=>!focus||priority(x.kind));
   info=!page?"正在读取本会话的 Kilo Swarm 留言…":!ready?
    (page.state==="behind"?"当前窗口的留言版本较旧，等待同步。工具动态仍可查看。":page.state==="timeout"?"未收到更新，旧留言已收起。请等当前任务结束后重载项目窗口。":page.state==="unsupported"?"当前 Kilo 没有可用的留言接口，仍可看工具动态。":"暂时读不到留言，请核对 Kilo Swarm 和会话权限。工具动态仍可用。"):
    !data.length?"这支小队还没有留言。可查看工具动态，或展开下方的派单提示。":
    !rows.length?"最近收到的留言里暂无提问、阻塞或异议。":
    (page.more?"只显示最近 40 条中的匹配项。":"最新在前。")+"仅本机展示，长文会截断。留言不能替代验收。";
 }
 byId("swarmInfo").textContent=info;
 const signature=JSON.stringify([swarmMode,rows]);if(signature===swarmSignature)return;
 const keep=swarmList.scrollTop;
 swarmSignature=signature;swarmList.replaceChildren();
 for(const m of rows){
   const item=element("li"),head=element("div","swarmMeta");
   const badge=element("span","",tools?m.status:categories[m.kind]||"留言");
   badge.dataset.tone=priority(m.kind)?"focus":m.kind==="RESULT"?"ok":"default";
   const who=tools?m.from:m.from+" → "+(["*","all","ALL"].includes(m.to)?"全体":m.to)+(m.reply?" · 回复":"");
   head.append(badge,element("b","",who),element("time","",m.at?new Date(m.at).toLocaleString("zh-CN",{month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}):""));
   item.append(head,element("p","",m.body));swarmList.append(item);
 }
 swarmList.scrollTop=keep;
}
swarmTitle.onclick=()=>{
 if(swarmRoot){closeSwarm();return}
 if(!current?.root?.id||current.connection!=="ready"||pendingWatch!==null||current.partialTree)return;
 swarmTicket=crypto.randomUUID();swarmRoot=current.root.id;
 swarmTitle.setAttribute("aria-expanded","true");byId("swarmFeed").hidden=false;
 api.postMessage({type:"swarm-watch",id:swarmRoot,ticket:swarmTicket});swarmGuard();paintSwarm();
};
for(const b of swarm.querySelectorAll("[data-view]"))b.onclick=()=>{swarmMode=b.dataset.view;swarmList.scrollTop=0;paintSwarm()};
document.addEventListener("visibilitychange",()=>{if(document.hidden)closeSwarm()});
function present(s){
 current=s;deskView(s);showWorkflow(s);showProfile(s);const observed=new Map();
 for(const row of Array.isArray(s.children)?s.children:[]){
   if(!row||typeof row.id!=="string"||!row.id||row.id===s.root?.id)continue;
   if(!observed.has(row.id)||(row.ended||0)>=(observed.get(row.id).ended||0))observed.set(row.id,row);
 }
 const list=[...observed.values()];s.children=list;
 alertRows=new Set(TeamFish.recentIssues(s,list).filter(e=>e.type==="member").map(e=>e.id));
 if(pendingWatch!==null)fish.switching();else fish.update(s,list);
 const healthy=["ready","waiting","stale"].includes(s.connection),root=s.root;
 swarm.hidden=!root||s.connection!=="ready"||!!s.partialTree||pendingWatch!==null;
 if(swarmRoot&&(swarm.hidden||swarmRoot!==root?.id))closeSwarm();
 if(swarmRoot)paintSwarm();
 const source=byId("source");source.dataset.kind=s.connection;
 source.textContent=s.connection==="stale"?"上次读数 · 正在重连":s.connection==="ready"?"本机实时":s.connection==="waiting"?"本机已连接 · 等待派单":"连接中断";
 byId("project").textContent=root?(root.title||"TeamAgent 协作任务"):s.connection==="waiting"?"等待团队派单":"等待连接 Kilo";
 byId("caption").textContent=s.hint||(s.watch?"已固定此会话，其他任务更新时继续显示这一项。":"自动跟随本项目的活跃团队会话。");
 const frozen=typeof s.workflow?.id==="string"&&Array.isArray(s.workflow.tasks);
 const hasPlan=["declared","dispatch-intent"].includes(s.plan?.source)&&Number.isSafeInteger(s.plan.count)&&s.plan.count>=0;
 const planned=frozen?s.workflow.tasks.length:hasPlan?s.plan.count:"未登记";
 byId("planned").textContent=healthy&&root?planned:"—";
 byId("planSource").textContent=healthy&&root?(frozen?"冻结工作流":!hasPlan?"计划未登记":s.plan.source==="declared"?"开工前冻结的计划":"逐笔登记的派单意向，事先总数未知"):"";
 byId("observed").textContent=healthy&&root?(s.partialTree?"待核":list.length):"—";
 const busyCount=list.filter(x=>x.state==="busy").length;
 if(root){if(root.id!==followedSession){followedSession=root.id;sampledPeak=0;detailFilter=null}sampledPeak=Math.max(sampledPeak,busyCount)}
 byId("working").textContent=healthy&&root?busyCount:"—";byId("peak").textContent=healthy&&root?sampledPeak:"—";
 const ended=list.filter(x=>x.state==="finished"||x.state==="failed").length,failed=list.filter(x=>x.state==="failed").length;
 byId("done").textContent=healthy&&root?ended:"—";byId("failed").textContent=healthy&&root?failed:"—";
 byId("failedRecords").disabled=!healthy||!failed;
 const solo=byId("noDispatch");
 if(s.partialTree)byId("working").textContent="—";
 solo.hidden=!(!s.partialTree&&s.noDispatch===true&&root?.state==="finished"&&!list.length&&["ready","stale"].includes(s.connection));
 if(!solo.hidden)byId("noDispatchDetail").textContent=(s.connection==="stale"?"上次采样":"本次采样")+"中主控已结束，实际子会话为零。";
 byId("bayStatus").textContent=root?(captions[root.state]||"状态待确认"):"等待信号";
 displayFleet(s);
 const flagged=(root?[root,...list]:list).filter(x=>issueStates.has(screenState(x))).sort((a,b)=>severity[a.state]-severity[b.state]);
 const issue=flagged.length;
 byId("signalTitle").textContent=issue?"需要关注":"主控动态";
 byId("signal").textContent=issue?issue+" 个需关注 · "+flagged.slice(0,2).map(x=>(x.role==="lead"?"主控":"#"+tagFor(x)+" "+ROLE[x.role].name)+" "+captions[x.state]).join("，")+(flagged.some(x=>["approval","question"].includes(x.state))?"。请回 Kilo 对话处理。":""):!root?(s.hint||"等待团队会话"):["finished","failed"].includes(root.state)?"主控已结束本轮，子任务状态见右侧。":list.length?"已收到 "+list.length+" 个子会话，来自 "+new Set(list.map(x=>x.role)).size+" 个子岗位。":"主控已接单，正在等待第一个子会话。";
 const pauses=[["scheduled","已定时"],["offline","会话离线"]].map(([state,label])=>{
   const n=list.filter(x=>x.state===state).length;
   return n?label+" "+n:"";
 }).filter(Boolean);
 if(root&&!issue){
   if(["scheduled","offline"].includes(root.state))
     byId("signal").textContent=root.state==="scheduled"?"主控已安排定时执行。":"主控会话处于离线状态。";
   if(pauses.length)byId("signal").textContent+=" 子会话中"+pauses.join(" · ")+"。";
 }
 const events=[];for(const x of list){if(x.started)events.push({time:x.started,x,text:"已派单"});if(x.ended&&["finished","failed"].includes(x.state))events.push({time:x.ended,x,text:captions[x.state]})}
 events.sort((a,b)=>b.time-a.time);const el=byId("events");el.replaceChildren();
 for(const e of events.slice(0,3)){const li=element("li");li.style.setProperty("--t",ROLE[e.x.role]?.t||"#95b4cb");
   li.append(element("small","",clockText(e.time)+" · "+(ROLE[e.x.role]?.name||"其他")+" · "+e.text));const t=element("div","line",childLabel(e.x));t.title=t.textContent;li.append(t);el.append(li)}
 if(!events.length){const li=element("li");li.append(element("small","","会话状态"),element("div","line",s.connection==="offline"?"等待连接恢复":"尚未收到子任务事件"));el.append(li)}
 const lastUpdate=Number.isFinite(s.at)&&s.at>0?clockText(s.at):"";
 if(lastUpdate)byId("clock").textContent=s.connection==="stale"?"上次读数 "+lastUpdate+" · 等待恢复":"本机读数 "+lastUpdate+" · 自动刷新";
 else byId("clock").textContent=s.connection==="stale"?"等待读数恢复":"等待本机读数";
 if(byId("details").open)renderDetails();
}
function renderDetails(){
 const box=byId("detailList");box.replaceChildren();let all=current?.root?[current.root,...current.children.slice().sort((a,b)=>(severity[a.state]??9)-(severity[b.state]??9)||(unitNumbers.get(a.id)-unitNumbers.get(b.id)))]:[];
 const f=detailFilter;
 byId("detailHeading").textContent=f?.title||"全部任务";
 if(f?.kind==="role")all=all.filter(x=>x.role===f.key);
 if(f?.kind==="member")all=all.filter(x=>x.id===f.key);
 if(f?.kind==="failedRecords")all=all.filter(x=>x.id!==current.root.id&&x.state==="failed");
 if(f?.kind==="state")all=all.filter(x=>x.role!=="lead"&&fleetBucket(x)===f.key);
 if(all.some(x=>x.state==="failed"))box.append(element("p","empty","红色保留本次调用的错误记录。请核对同一项任务的后续回执，确认是否已修复。"));
 if(!all.length&&f){box.append(element("p","empty","这个岗位暂时没有收到子任务。"));return}
 if(!all.length){box.append(element("p","empty","收到团队会话后，这里会列出各项任务。"));return}
 for(const x of all){const div=element("div","detailRow");const title=element("p","",childLabel(x));title.append(element("small","",routeText(x,current.routes?.[x.role])+(x.tool?" · 最近工具 "+x.tool:"")));const times=[x.started?"派单 "+clockText(x.started):"",x.ended?"结束 "+clockText(x.ended):""].filter(Boolean);
 if(times.length)title.append(element("small","",times.join(" · ")));
 const tag=element("span","stateTag",captions[x.state]||x.state);tag.dataset.s=x.state;const person=element("div","person"),face=element("canvas");portrait(face,x.role,x.role==="lead"?"":x.id);person.append(face,element("b","",x.role==="lead"?"主控":"#"+tagFor(x)));title.prepend(document.createTextNode((ROLE[x.role]?.name||x.role)+" · "));div.dataset.member=x.id;div.append(person,title,tag);box.append(div)}
}
function openDetails(f=null){detailFilter=f;renderDetails();if(!byId("details").open)byId("details").showModal()}
byId("all").onclick=()=>openDetails();
byId("failedRecords").onclick=()=>openDetails({kind:"failedRecords",title:"子会话失败记录"});
function inspectAvatar(target){
 const role=target.closest("[data-roster-role]")?.dataset.rosterRole;
 if(role)return openDetails({kind:"role",key:role,title:ROLE[role].name+" · "+ROLE[role].pet});
 const node=target.closest("[data-unit]");if(!node)return;
 const id=node.dataset.unit,unit=positions.find(u=>u.id===id);if(!unit)return;
 if(id.startsWith("group:"))return openDetails({kind:unit.type==="group"?"state":"role",key:id.slice(6),title:unit.name});
 if(id.startsWith("standby:"))return openDetails({kind:"role",key:unit.role,title:unit.name});
 openDetails({kind:"member",key:id,title:unit.name});
}
for(const area of [byId("roster"),byId("crew")]){
 area.addEventListener("click",e=>inspectAvatar(e.target));
 area.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();inspectAvatar(e.target)}});
}
byId("close").onclick=()=>byId("details").close();
function paint(t){
 const animate=current?.connection==="ready"&&!reduced.matches&&!document.hidden&&positions.some(x=>x.state==="busy"||x.state==="retry");
 if(sceneDirty||(animate&&t-lastPainting>=70)){drawDeck(byId("space"),positions,t/1000,!animate);lastPainting=t;sceneDirty=false}
 requestAnimationFrame(paint);
}
let measuredWidth=0;
new ResizeObserver(()=>{const w=byId("scene").clientWidth;if(current&&Math.abs(w-measuredWidth)>1){measuredWidth=w;displayFleet(current)}sceneDirty=true}).observe(byId("scene"));
byId("formation").onclick=()=>{forceIndividuals=!forceIndividuals;if(current)present(current)};
reduced.addEventListener("change",()=>{sceneDirty=true});requestAnimationFrame(paint);
const reloadButton=byId("reloadHost"),setupButton=byId("setupTeam"),modelButton=byId("myModels"),effortButton=byId("myEffort");
effortButton.onclick=()=>api.postMessage({type:"effort"});
let profileAllowed=false,hasPersonal=false;
modelButton.onclick=()=>api.postMessage({type:"models"});
setupButton.onclick=()=>api.postMessage({type:"setup"});
reloadButton.onclick=()=>api.postMessage({type:"reload"});
function showNotice(title,detail,reload=false,setup=false){
 setupButton.hidden=!setup;modelButton.hidden=!profileAllowed||setup;effortButton.hidden=modelButton.hidden||!hasPersonal;
 const empty={mode:"live",connection:"offline",at:Date.now(),children:[],hint:detail};
 present(empty);
 byId("source").dataset.kind="pending";byId("source").textContent="等待连接";
 byId("project").textContent=title;byId("clock").textContent="收到本机 Kilo 状态后自动刷新";
 reloadButton.hidden=!reload;
}
window.addEventListener("message",event=>{
 const msg=event.data;
 if(!msg||typeof msg!=="object")return;
 if(msg.type==="swarm-dismiss"){closeSwarm();return}
 if(msg.type==="swarm-page"){
   if(swarmRoot&&msg.ticket===swarmTicket&&msg.id===swarmRoot&&current?.root?.id===msg.id&&current.connection==="ready"){
     if(!["ready","unsupported","refresh","behind"].includes(msg.page?.state)){
       closeSwarm();byId("swarmHint").textContent="读取中断 · 点此重试";return;
     }
     swarmPage=msg.page.state==="refresh"?null:msg.page;swarmGuard();paintSwarm();
   }
   return;
 }
 if(msg.type==="fish-pin-resolved"){
   if(pendingWatch!==msg.requested)return;
   pendingWatch=null;lastGood=null;
   const s=msg.snapshot;
   if(s?.mode==="live"&&s.watch===msg.selection&&Array.isArray(s.children)){lastGood=s;present(s);}
   else present({mode:"live",connection:"stale",watch:msg.selection,root:null,children:[],routes:{},roots:[]});
   return;
 }
 if(msg.type==="fish-character"){fish.applyCharacter(msg);return}
 if(msg.type==="fish-desktop"){fish.host(msg);return}
 if(msg.type==="fish-show-record"){fish.inspect(msg.navigation);return}
 if(msg.type==="decision-result"&&decisionSession===msg.id){if(msg.saved)closeDecision();else decisionSave.disabled=false;return}
 if(msg.type==="file-count"&&current?.root?.id===msg.id){current.fileCount=msg.count;fileCount(msg.count);return}
 if(msg.type==="profile"){
   profileAllowed=msg.available===true;profilePair=msg.pair||null;hasPersonal=!!profilePair;showProfile(current);
   modelButton.textContent=hasPersonal?"我的模型":"首次设置";effortButton.title="更改本人全队或分组思考档位";
   modelButton.hidden=!profileAllowed||!setupButton.hidden;effortButton.hidden=modelButton.hidden||!hasPersonal;
   modelButton.title="设置个人主控、看图和复核模型";return;
 }
 if(msg.type==="status"&&msg.snapshot?.mode==="live"&&Array.isArray(msg.snapshot.children)){
   if(pendingWatch!==null&&msg.snapshot.watch!==pendingWatch)return;
   reloadButton.hidden=true;setupButton.hidden=true;modelButton.hidden=!profileAllowed;effortButton.hidden=modelButton.hidden||!hasPersonal;
   if(["waiting","ready"].includes(msg.snapshot.connection)){lastGood=msg.snapshot;present(msg.snapshot)}
   else if(msg.snapshot.unassignedWait){lastGood=null;present({...msg.snapshot,partialTree:true,noDispatch:false,hint:"有待办归属尚未确认，请回 Kilo 核对。"})}
   else if(msg.snapshot.roots?.some(r=>r.attention>0)){
     lastGood=null;
     present({...msg.snapshot,partialTree:true,noDispatch:false,hint:"目录中有待办，会话暂不可读。请回 Kilo 核对。"});
   }
   else {lastGood=null;present(msg.snapshot)}
 }else if(msg.type==="notice"){
   if(lastGood&&msg.reason==="lost"){reloadButton.hidden=true;present({...lastGood,connection:"stale",hint:"正在重连。以下保留上次收到的进度。"});}
   else showNotice(msg.title,msg.detail,msg.reload===true,msg.setup===true);
 }
});
showNotice("连接本项目","正在读取当前项目的团队进度。");
api.postMessage({type:"ready"});
