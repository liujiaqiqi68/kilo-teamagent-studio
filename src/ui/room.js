"use strict";
const captions={approval:"等你批准",question:"等你答复",busy:"执行中",finished:"已完成",failed:"遇到错误",retry:"重试中",incomplete:"待核对",waiting:"等待中",idle:"待派单",unknown:"待连接"};
const api=acquireVsCodeApi();

const reduced=matchMedia("(prefers-reduced-motion: reduce)");
let current=null,crewState={},sceneDirty=true,lastPainting=-1;
let followedSession="",sampledPeak=0,lastGood=null,detailFilter=null;
function element(tag,cls,txt){const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n}
function clockText(t){return new Date(t).toLocaleTimeString("zh-CN",{hour12:false,hour:"2-digit",minute:"2-digit",second:"2-digit"})}
function roleView(key,s){
 const group=key==="lead"?(s.root?[s.root]:[]):s.children.filter(x=>x.role===key);
 const rank=severity;
 const ordered=group.slice().sort((a,b)=>(rank[a.state]??5)-(rank[b.state]??5)||(b.ended||b.started||0)-(a.ended||a.started||0));
 const item=ordered[0],state=item?.state||(s.connection==="offline"?"unknown":"idle");
 const active=group.filter(x=>x.state==="busy"||x.state==="retry").length,done=group.filter(x=>x.state==="finished").length;
 return {state,group,active,done,item};
}
function routeText(item,config){
 if(item?.model)return "调用 "+item.model+" · "+(item.variant||"档位未报告");
 if(config?.personal)return "个人选择 "+config.personal+" · "+(config.personalEffort||config.variant||"默认档位");
 if(config?.model?.startsWith("teamagent-profile/"))return "请选择本机模型";
 return config?.model?"项目配置 "+config.model+" · "+(config.variant||"默认档位"):"尚无模型记录";
}
function childLabel(x){return x.title||"子任务 "+String(x.id).slice(-6)}
const selectRoot=byId("rootSelect"),filesButton=byId("files"),handoffButton=byId("handoff");
let menuSignature="",pendingWatch=null,attentionID="";
const attentionButton=byId("attentionRoot");
function fileCount(n){filesButton.textContent=n?"交付文件 · "+n:"登记文件"}
function deskView(s){
 const roots=Array.isArray(s.roots)?s.roots:[];
 const section=byId("sessionTools");
 section.hidden=!roots.length&&!s.watch;
 if(section.hidden)return;
 if(pendingWatch!==null&&pendingWatch===s.watch)pendingWatch=null;
 const locked=pendingWatch!==null||s.connection!=="ready"||!s.root;
 filesButton.disabled=locked;handoffButton.disabled=locked;
 fileCount(s.fileCount||0);
 const blocked=roots.filter(r=>r.attention>0&&r.id!==s.root?.id);
 attentionID=blocked[0]?.id||"";
 attentionButton.hidden=!attentionID;
 attentionButton.disabled=s.connection==="stale"||s.connection==="offline"||pendingWatch!==null;
 if(attentionID){attentionButton.textContent=blocked.length+" 项任务等你处理";attentionButton.title="查看 "+(blocked[0].title||"待处理会话")}
 byId("sessionCount").textContent="查看会话 · "+roots.length;
 const wanted=pendingWatch??s.watch??"";
 const opts=[["","自动跟随活跃任务"],...roots.map(r=>[r.id,(r.title||"未命名任务")+" · "+(captions[r.state]||"待核对")+(r.attention?" · 待处理 "+r.attention:"")+" · "+r.id.slice(-6)])];
 if(wanted&&!opts.some(([id])=>id===wanted))opts.push([wanted,"已固定 · 暂不可用 · "+wanted.slice(-6)]);
 const sig=JSON.stringify(opts);
 if(sig!==menuSignature){selectRoot.replaceChildren(...opts.map(([v,t])=>new Option(t,v)));menuSignature=sig}
 selectRoot.value=wanted;
 selectRoot.disabled=s.connection==="stale"||s.connection==="offline";
}
selectRoot.onchange=()=>{
 pendingWatch=selectRoot.value;lastGood=null;filesButton.disabled=true;handoffButton.disabled=true;
 byId("source").dataset.kind="pending";byId("source").textContent="正在切换";
 byId("caption").textContent="正在切换，等待所选会话的本机进度。";
 api.postMessage({type:"pin",id:pendingWatch});
};
attentionButton.onclick=()=>{if(attentionID){selectRoot.value=attentionID;selectRoot.onchange()}};
filesButton.onclick=()=>{if(current?.root&&!filesButton.disabled)api.postMessage({type:"files",id:current.root.id})};
handoffButton.onclick=()=>{if(current?.root&&!handoffButton.disabled)api.postMessage({type:"handoff",id:current.root.id})};
function present(s){
 current=s;deskView(s);const list=Array.isArray(s.children)?s.children:[];s.children=list;
 const healthy=["ready","waiting","stale"].includes(s.connection),root=s.root;
 const source=byId("source");source.dataset.kind=s.connection;
 source.textContent=s.connection==="stale"?"上次读数 · 正在重连":s.connection==="ready"?"本机实时":s.connection==="waiting"?"本机已连接 · 等待派单":"连接中断";
 byId("project").textContent=root?(root.title||"TeamAgent 协作任务"):s.connection==="waiting"?"等待团队派单":"等待连接 Kilo";
 byId("caption").textContent=s.hint||(s.watch?"已固定此会话，其他任务更新时继续显示这一项。":"自动跟随本项目的活跃团队会话。");
 byId("observed").textContent=healthy?list.length:"—";
 const busyCount=list.filter(x=>x.state==="busy").length;
 if(root){if(root.id!==followedSession){followedSession=root.id;sampledPeak=0;detailFilter=null}sampledPeak=Math.max(sampledPeak,busyCount)}
 byId("working").textContent=healthy?busyCount:"—";byId("peak").textContent=healthy&&root?sampledPeak:"—";
 byId("done").textContent=healthy?list.filter(x=>x.state==="finished").length:"—";
 byId("bayStatus").textContent=root?(captions[root.state]||"状态待确认"):"等待信号";
 displayFleet(s);
 const flagged=(root?[root,...list]:list).filter(x=>issueStates.has(x.state)).sort((a,b)=>severity[a.state]-severity[b.state]);
 const issue=flagged.length;
 byId("signalTitle").textContent=issue?"需要关注":"主控动态";
 byId("signal").textContent=issue?issue+" 个需关注 · "+flagged.slice(0,2).map(x=>(x.role==="lead"?"主控":"#"+tagFor(x)+" "+ROLE[x.role].name)+" "+captions[x.state]).join("，")+(flagged.some(x=>["approval","question"].includes(x.state))?"。请回 Kilo 对话处理。":""):!root?(s.hint||"等待团队会话"):root.state==="finished"?"主控已结束本轮，子任务状态见右侧。":root.state==="failed"?"主控返回错误，请在 Kilo 查看原因。":list.length?"已收到 "+list.length+" 个子会话，来自 "+new Set(list.map(x=>x.role)).size+" 个子岗位。":"主控已接单，正在等待第一个子会话。";
 const events=[];for(const x of list){if(x.started)events.push({time:x.started,x,text:"已派单"});if(x.ended&&["finished","failed"].includes(x.state))events.push({time:x.ended,x,text:captions[x.state]})}
 events.sort((a,b)=>b.time-a.time);const el=byId("events");el.replaceChildren();
 for(const e of events.slice(0,3)){const li=element("li");li.style.setProperty("--t",ROLE[e.x.role]?.t||"#95b4cb");
   li.append(element("small","",clockText(e.time)+" · "+(ROLE[e.x.role]?.name||"其他")+" · "+e.text));const t=element("div","line",childLabel(e.x));t.title=t.textContent;li.append(t);el.append(li)}
 if(!events.length){const li=element("li");li.append(element("small","","会话状态"),element("div","line",s.connection==="offline"?"等待连接恢复":"尚未收到子任务事件"));el.append(li)}
 byId("clock").textContent=s.connection==="stale"?"上次读数 "+clockText(s.at)+" · 等待恢复":"本机读数 "+clockText(s.at)+" · 自动刷新";
 if(byId("details").open)renderDetails();
}
function renderDetails(){
 const box=byId("detailList");box.replaceChildren();let all=current?.root?[current.root,...current.children.slice().sort((a,b)=>(severity[a.state]??9)-(severity[b.state]??9)||(unitNumbers.get(a.id)-unitNumbers.get(b.id)))]:[];
 const f=detailFilter;
 byId("detailHeading").textContent=f?.title||"全部任务";
 if(f?.kind==="role")all=all.filter(x=>x.role===f.key);
 if(f?.kind==="member")all=all.filter(x=>x.id===f.key);
 if(f?.kind==="state")all=all.filter(x=>x.role!=="lead"&&(f.key==="risk"?issueStates.has(x.state):f.key==="active"?x.state==="busy":f.key==="done"?x.state==="finished":!issueStates.has(x.state)&&!["busy","finished"].includes(x.state)));
 if(all.some(x=>x.state==="failed"))box.append(element("p","empty","红色保留本次调用的错误记录。请核对同一项任务的后续回执，确认是否已修复。"));
 if(!all.length&&f){box.append(element("p","empty","这个岗位暂时没有收到子任务。"));return}
 if(!all.length){box.append(element("p","empty","收到团队会话后，这里会列出各项任务。"));return}
 for(const x of all){const div=element("div","detailRow");const title=element("p","",childLabel(x));title.append(element("small","",routeText(x,current.routes?.[x.role])+(x.tool?" · 最近工具 "+x.tool:"")));const times=[x.started?"派单 "+clockText(x.started):"",x.ended?"结束 "+clockText(x.ended):""].filter(Boolean);
 if(times.length)title.append(element("small","",times.join(" · ")));
 const tag=element("span","stateTag",captions[x.state]||x.state);tag.dataset.s=x.state;const person=element("div","person"),face=element("canvas");portrait(face,x.role,x.role==="lead"?"":x.id);person.append(face,element("b","",x.role==="lead"?"主控":"#"+tagFor(x)));title.prepend(document.createTextNode((ROLE[x.role]?.name||x.role)+" · "));div.dataset.member=x.id;div.append(person,title,tag);box.append(div)}
}
function openDetails(f=null){detailFilter=f;renderDetails();if(!byId("details").open)byId("details").showModal()}
byId("all").onclick=()=>openDetails();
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
 if(msg.type==="file-count"&&current?.root?.id===msg.id){current.fileCount=msg.count;fileCount(msg.count);return}
 if(msg.type==="profile"){profileAllowed=msg.available===true;hasPersonal=!!msg.pair;modelButton.textContent=hasPersonal?"我的模型":"首次设置";effortButton.title="更改本人全队或分组思考档位";modelButton.hidden=!profileAllowed||!setupButton.hidden;effortButton.hidden=modelButton.hidden||!hasPersonal;modelButton.title=msg.pair?"主控 "+msg.pair.lead+" · 看图 "+msg.pair.vision:"选择自己在 Kilo 使用的两个模型";return}
 if(msg.type==="status"&&msg.snapshot?.mode==="live"&&Array.isArray(msg.snapshot.children)){
   if(pendingWatch!==null&&msg.snapshot.watch!==pendingWatch)return;
   reloadButton.hidden=true;setupButton.hidden=true;modelButton.hidden=!profileAllowed;effortButton.hidden=modelButton.hidden||!hasPersonal;
   if(["waiting","ready"].includes(msg.snapshot.connection)){lastGood=msg.snapshot;present(msg.snapshot)}
   else if(lastGood)present({...lastGood,connection:"stale",hint:msg.snapshot.hint||"正在重连，保留上次收到的进度。"});
   else present(msg.snapshot);
 }else if(msg.type==="notice"){
   if(lastGood&&msg.reason==="lost"){reloadButton.hidden=true;present({...lastGood,connection:"stale",hint:"正在重连。以下保留上次收到的进度。"});}
   else showNotice(msg.title,msg.detail,msg.reload===true,msg.setup===true);
 }
});
showNotice("连接本项目","正在读取当前项目的团队进度。");
api.postMessage({type:"ready"});
