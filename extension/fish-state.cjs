"use strict";
const TeamFish = (() => {

// These are notification times, not limits on retention of the real session/ledger outcome.
const alertWindowMs = 90000;
function recentIssues(s, children, includeSeen=false) {
  if (s?.connection !== "ready" || !s.root?.id || !Number.isFinite(s.at)) return [];
  const seen = new Set(!includeSeen && Array.isArray(s.petSeen) ? s.petSeen : []), alerts = [];
  function add(type, id, state, stamp, identity, source) {
    if (!Number.isSafeInteger(stamp) || stamp <= 0 || stamp > s.at + 5000 || s.at - stamp >= alertWindowMs) return;
    // The SDK can append a different completion time to an already reported assistant error.
    // A genuine message ID names that same turn across polls, reconnects and late completion.
    const stableTurn=type==="member"&&typeof identity==="string"&&/^msg_[\w-]{1,120}$/.test(identity);
    const eventAt=Number.isSafeInteger(source?.issueEventAt)&&source.issueEventAt>0?source.issueEventAt:0;
    const signature=eventAt&&/^[a-f0-9]{32}$/.test(source?.issueSignature||"")?source.issueSignature:"";
    const eventId=signature||eventAt;
    const eventKey=eventAt?JSON.stringify([s.root.id,type,id,"sdk",eventId]):"";
    const owner=typeof source?.issueUser==="string"&&/^msg_[\w-]{1,120}$/.test(source.issueUser)?
      JSON.stringify([s.root.id,type,id,"owner",source.issueUser]):"";
    const event=stableTurn?["turn",identity]:eventKey?["sdk",eventId]:["time",state,stamp,identity||""];
    const turnKey=stableTurn?JSON.stringify([s.root.id,type,id,...event]):"";
    const key=stableTurn&&eventAt?JSON.stringify([s.root.id,type,id,...event,eventId]):JSON.stringify([s.root.id,type,id,...event]);
    if (!seen.has(key)) alerts.push({type,id,state,stamp,key,stableTurn,turnKey,eventAt,eventKey,signature,owner,started:source?.issueStart,ended:source?.ended});
  }
  for (const row of [s.root, ...children]) {
    if (row.state === "failed" || row.state === "incomplete")
      add("member",row.id,row.state,row.issueAt || row.ended,row.issueTurn,row);
  }
  if (typeof s.workflow?.id === "string" && Array.isArray(s.workflow.tasks)) {
    for (const t of s.workflow.tasks) {
      if (t && ["failed","blocked","uncertain"].includes(t.state))
        add("workflow",t.id,t.state,t.issueAt,s.workflow.id);
    }
  }
  return alerts.sort((a,b) => b.stamp-a.stamp || a.key.localeCompare(b.key));
}

// All input comes from the current board after its session filter and child de-duplication.
function fishReading(s, children) {
  const base = {kind:"wait", label:"等团队", speech:"我在这里。开一个 Teamagent 任务，我就跟着它走。", count:"", target:null, root:"", flow:"", observed:false};
  // The project catalogue can have a verified pending request even when
  // reading that team's messages fails. Do not attribute it to a different root.
  const catalogueAsk={...base,kind:"ask",label:"还有待办",speech:"协作舱有任务等你处理。请回 Kilo 核对待办。"};
  const hasWait=s?.roots?.some(r=>r.attention>0);
  if(hasWait&&["waiting","offline"].includes(s.connection))return catalogueAsk;
  if(s?.unassignedWait&&!hasWait)return {...base,kind:"unknown",label:"待办归属待核",speech:"有待办还没确认属于哪个项目，请回 Kilo 核对。"};
  if(s?.lostWait&&!hasWait)return {...base,kind:"unknown",label:"待办状态待核",speech:"上次有待办的窗口已断开，请回 Kilo 核对。"};
  if (!s || s.connection === "offline") return {...base,kind:"offline",label:"尚未连接",speech:"我还没收到这个项目的进度。连接状态在上方。"};
  if (s.connection === "stale") return {...base,kind:"stale",label:"状态待刷新",speech:"信号断了一会儿。我先收起进度，等新回执。"};
  if (s.connection === "waiting") return base;
  if (s.connection !== "ready" || !s.root || !s.root.id) return {...base,kind:"unknown",label:"待核对",speech:"还缺少当前会话的状态。"};
  const root = s.root, flow = s.workflow, rows = [root,...children];
  const tasks = Array.isArray(flow?.tasks) ? flow.tasks : [];
  const realFlow = typeof flow?.id === "string" && flow.id.length > 0 && tasks.length > 0;
  const member = id => ({type:"member", id});
  const team = {type:"team"}, ledger = {type:"workflow"};
  const running = children.filter(x => x.state === "busy").length;
  const baseLive = {...base,root:root.id,flow:realFlow ? flow.id : "",count:s.partialTree?"子会话数量待核":children.length+" 个子会话 · "+running+" 个执行中",target:team};
  function read(kind,label,speech,target=team,observed=false) { return {...baseLive,kind,label,speech,target,observed:observed&&realFlow&&flow.state==="running"}; }
  const pending = rows.find(x=>x.state==="approval") || rows.find(x=>x.state==="question");
  if (pending) return read("ask",pending.state==="approval"?"等你批准":"等你答复","这一步要你决定。点开定位会话，再回 Kilo 处理。",member(pending.id));
  if (s.partialTree&&(s.roots||[]).some(r=>r.id===root.id&&r.attention>0))
    return read("ask","还有待办","子会话列表正在同步，请先回 Kilo 核对待办。");
  if(hasWait&&!s.watch)return catalogueAsk;
  const issue = recentIssues(s,children)[0];
  if (issue) {
    const isTask = issue.type === "member";
    const pending=isTask&&issue.eventAt&&!issue.stableTurn;
    return {...read("issue",pending?"收到错误事件":isTask?"新问题":"验收有新问题",pending?"Kilo 刚报告错误。对应的助手记录仍在更新。":"点开可看这次记录，也可点「收起这条提醒」。",isTask?member(issue.id):ledger),notice:s.notices?.[issue.key]||issue.key,stableTurn:issue.stableTurn};
  }
  if (s.partialTree) return read("unknown","正在同步","有活动子会话还没列出来，等下一次更新。");
  const retry = rows.find(x=>x.state==="retry");
  if (retry) return read("retry","正在重试","Kilo 正在重试。这项结果还没定。",member(retry.id),true);
  if (rows.some(x=>!["busy","finished","idle","waiting","failed","incomplete","scheduled","offline"].includes(x.state))) return read("unknown","状态待核对","有一项状态暂时读不准，先看会话记录。");
  const reviewers = tasks.filter(x=>x?.agent==="teamagent-review");
  const finishedIds = new Set(children.filter(x=>x.state==="finished").map(x=>x.id));
  const audited = realFlow && s.compatibility?.status==="available" && flow.state==="passed" && flow.auditStatus==="复核通过" &&
    tasks.every(x=>x?.state==="passed" && finishedIds.has(x.childId)) && new Set(tasks.map(x=>x.childId)).size===tasks.length &&
    reviewers.length>0 && reviewers.every(x=>x.audit?.decision==="PASS") &&
    tasks.some(x=>Array.isArray(x.evidence) && x.evidence.some(f=>typeof f?.path==="string" && f.path.length && /^[a-f0-9]{64}$/i.test(f.sha256||"")));
  const finished = root.state==="finished" && children.length>0 && children.every(x=>x.state==="finished");
  if (audited && finished) return read("verified","工作流复核通过","这次文件有验收记录，复核也通过了。点开就能查依据。",ledger);
  if (root.state==="finished" && !children.length && s.noDispatch!==false) return read("solo","主控已结束","这轮还没有观察到真实子会话。",realFlow?ledger:team);
  const review = children.find(x=>x.role==="review" && x.state==="busy");
  if (review) return read("review","正在复核","点点在核对交付。先等复核回执。",member(review.id),true);
  if (root.state==="busy" || running) return read("work","小队在忙",running?"小队正在分头工作。点开就能看谁在做什么。":"主控正在处理；收到子会话时这里会更新。",team,true);
  const paused=rows.find(x=>x.state==="offline")||rows.find(x=>x.state==="scheduled");
  if (paused) return paused.state==="offline" ?
    read("idle","会话离线","这条会话暂时离线。协作舱还连着，点开可看详情。",member(paused.id)) :
    read("idle","已定时","已安排定时执行。等 Kilo 报告开工，我再更新进度。",member(paused.id));
  if (root.state==="finished" || root.state==="failed") return read("ended","会话已结束","这一轮会话的结果已保留。",realFlow?ledger:team);
  return read("idle","等待进展","盯着这儿就交给我。需要你决定时，我会举牌。");
}


const familyNames=["等待匹配","GLM","DeepSeek","Kimi","MiMo","Claude","Gemini","ChatGPT","Qwen","Grok","Doubao","Seedance","MiniMax","Hunyuan","Wenxin","Mistral","OpenCode","Llama","Zcode","RWKV","Perplexity"];
const familyPatterns=[
  /^(?:chatglm|glm|zhipu)|智谱/i, /^deep[\s_-]*seek|深度求索/i, /^kimi|^moonshot|月之暗面/i,
  /^mimo|小米/i, /^claude|^anthropic|^sonnet|^opus|^haiku|小克/i, /^gemini|双子星/i,
  /^chatgpt|^gpt(?!q)|^codex|^o[134](?:$|[.-])/i, /^qwen|^qwq|通义|千问/i,
  /^grok|^xai/i, /^doubao|豆包/i, /^seedance|即梦/i, /^minimax|海螺/i,
  /^hunyuan|混元/i, /^wenxin|^ernie|文心/i, /^mistral|^mixtral|^codestral/i,
  /^opencode/i, /^llama|^meta-llama/i, /^zcode/i, /^rwkv/i, /^perplexity|^sonar/i
];
function autoFamily(text){
  const tokens=text.toLowerCase().split(/[^a-z0-9\u3400-\u9fff]+/u).filter(Boolean);
  const hits=[];
  familyPatterns.forEach((pattern,i)=>{if(pattern.test(text)||tokens.some(x=>pattern.test(x)))hits.push(i+1);});
  // A named specialised model takes precedence over the provider's family in a composite ID.
  if(hits.includes(11)&&hits.every(n=>n===10||n===11))return 11;
  if(hits.includes(18)&&hits.every(n=>n===1||n===18))return 18;
  return hits.length===1?hits[0]:hits.length?-1:0;
}
function identity(route,override){
  if(typeof route!=="string" || !route.trim())return {index:0,seed:"00000000",name:"等待主模型回执",canBind:false};
  const clean=route.trim();
  let hash=2166136261;
  for(const c of clean.slice(0,320).toLowerCase())hash=Math.imul(hash^c.codePointAt(0),16777619)>>>0;
  const seed=hash.toString(16).padStart(8,"0");
  const fallback={index:0,seed,name:"自定义主模型",canBind:false};
  // Validate the complete route before dropping the provider. Never display a URI or a file path.
  if(clean.length>320 || /[\\?#%\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(clean)
      || /(?:^|\/)(?:[a-z][a-z\d+.-]*:\/|(?:[a-z]|https?|file|ftp|data|mailto|urn):|(?:sk-|bearer\s)|\.{1,2}(?:\/|$))|\/\/|^\//i.test(clean))return fallback;
  const parts=clean.split("/");
  if(!parts.every(part=>/^[\p{L}\p{N}_@][\p{L}\p{M}\p{N} @._:+()[\]-]*$/u.test(part)&&part===part.trim()))return fallback;
  const manual=Number.isInteger(override)&&override>0&&override<familyNames.length?override:0;
  if(clean.includes("@")){
    if(parts.length<2 || !/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*$/u.test(parts[0]))return fallback;
    return {...fallback,index:manual,canBind:true};
  }
  const name=parts[parts.length-1],model=parts.length>1?parts.slice(1).join("/"):name;
  const match=autoFamily(model);
  const assigned=manual || Math.max(0,match);
  return {index:assigned,seed,name:name.slice(0,42).replace(/[\uD800-\uDBFF]$/,""),canBind:true};
}
function oncePerFlow(){
  const seen=new Set();let previous="",armed="";
  return next=>{
    const key=next.root&&next.flow?JSON.stringify([next.root,next.flow]):"";
    if(!key||key!==previous)armed="";
    if(key&&next.observed)armed=key;
    const reward=!!key&&next.kind==="verified"&&key===previous&&armed===key&&!seen.has(key);
    if(key&&next.kind==="verified"){armed="";seen.add(key);if(seen.size>128)seen.delete(seen.values().next().value);}
    previous=key;return reward;
  };
}
function dedup(s){
  const ids=new Map();
  for(const row of Array.isArray(s?.children)?s.children:[]){
    if(!row||typeof row.id!=="string"||!row.id||row.id===s.root?.id)continue;
    if(!ids.has(row.id)||(row.ended||0)>=(ids.get(row.id).ended||0))ids.set(row.id,row);
  }
  return [...ids.values()];
}
function navigationKey(v,avatar){return JSON.stringify([v.root,v.flow,v.kind,v.target?.type,v.target?.id,avatar.seed,avatar.index,v.notice]);}
return {read:fishReading,identity,oncePerFlow,dedup,navigationKey,familyNames,recentIssues,alertWindowMs};
})();
if(typeof module==="object" && module.exports)module.exports=TeamFish;
