"use strict";
const {routeOK}=require("./personal.cjs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");

const labels = {
  scheduled: "已安排定时执行", offline: "会话离线", busy: "执行中", retry: "重试中", approval: "等待批准", question: "等待答复",
  failed: "报错", finished: "本轮已结束", incomplete: "待核对", waiting: "等待中"
};
const fileStates = {same: "与登记版本一致", changed: "已变更", missing: "文件缺失", outside: "超出项目范围", unstable: "读取时发生变化", unreadable: "暂不可读"};
function inside(root, target) {
  const rel = path.relative(root, target);
  return !!rel && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}
async function fingerprint(project, relative) {
  if (typeof relative !== "string" || !relative || path.isAbsolute(relative)) return {state:"outside"};
  let handle;
  try {
    const root = await fs.realpath(project);
    const file = path.resolve(root, relative);
    if (!inside(root, file)) return {state:"outside"};
    const real = await fs.realpath(file);
    if (!inside(root, real)) return {state:"outside"};
    handle = await fs.open(real, "r");
    const before = await handle.stat({bigint:true});
    if (!before.isFile()) return {state:"unreadable"};
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({autoClose:false})) hash.update(chunk);
    const after = await fs.stat(file, {bigint:true});
    if (await fs.realpath(file) !== real || before.dev !== after.dev || before.ino !== after.ino ||
        before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) return {state:"unstable"};
    return {state:"read", sha256:hash.digest("hex"), bytes:Number(after.size)};
  } catch (err) {
    return {state:err.code === "ENOENT" || err.code === "ENOTDIR" ? "missing" : "unreadable"};
  } finally {if (handle) await handle.close();}
}
async function verify(project, records) {
  const findings=[], checked=new Map();
  for (const record of records) {
    if(!checked.has(record.path))checked.set(record.path,await fingerprint(project,record.path));
    const current=checked.get(record.path);
    const state=current.state==="read" ? (current.sha256===record.sha256 ? "same" : "changed") : current.state;
    findings.push({path:record.path, state, baseline:record.sha256, sha256:current.sha256, bytes:current.bytes, registered:record.registered});
  }
  return findings;
}
const text=value=>String(value||"").replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g," ").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/[\\\x60*_[\]()#!|~]/g,"\\$&");
function receiptFile(ref){
  if(!ref || typeof ref.path!=="string" || typeof ref.sha256!=="string" || !/^[a-f\d]{64}$/i.test(ref.sha256))return null;
  const name=ref.path.replace(/\\/g,"/");
  if(!name || name.length>2048 || /[:<>"|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name))return null;
  const parts=name.split("/");
  if(parts.some(s=>!s || s==="." || s===".." || /[ .]$/.test(s) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s)))return null;
  return {path:name,sha256:ref.sha256.toLowerCase()};
}
function receiptKey(ref){return ref.path+"\0"+ref.sha256}
function workflowFiles(flow){
  const unique=new Map();
  for(const task of Array.isArray(flow?.tasks)?flow.tasks:[]){
    for(const raw of [...(Array.isArray(task?.evidence)?task.evidence:[]),...(Array.isArray(task?.inputs)?task.inputs:[])]){
      const file=receiptFile(raw);
      if(file)unique.set(receiptKey(file),file);
    }
  }
  return [...unique.values()];
}
const workflowLabels={checking:"核对岗位",queued:"等待派发",dispatching:"正在派发",running:"执行中",passed:"验收通过",failed:"验收失败",blocked:"已阻断",uncertain:"结果待确认"};
const workflowState=state=>Object.hasOwn(workflowLabels,state)?workflowLabels[state]:"未识别的状态 "+text(state);
function reviewReceipts(lead,members,workflow,plan){
  const native=new Map((plan?.reviews||[]).map(r=>[r.childId,r.leadRoute]));
  const observed=new Map();
  for(const r of members)if(r.role==="review"||r.agent==="teamagent-review")observed.set(r.id,r.model);
  for(const r of workflow?.tasks||[])if(r.agent==="teamagent-review"&&r.childId&&r.route)observed.set(r.childId,r.route);
  const rows=[];
  for(const [id,route] of observed){
    const primary=workflow?.tasks?.some(t=>t.childId===id)?workflow.leadRoute:native.get(id);
    const fallback=!primary&&lead.model?"（当前主控采样 "+text(lead.model)+"）":"";
    const result=routeOK(primary)&&routeOK(route)?(primary===route?"与主控共用路由":"与主控路由不同"):"实际路由证据不足";
    rows.push("- "+text(id)+" · "+result+" · 主控 "+text(primary||"派单时路由未知")+fallback+" · 复核 "+text(route||"未知"));
  }
  return rows.length?["## 实际复核路由","",...rows,""]:[];
}
function recordedNotes(notes,source,stamp){
  const rows=[];
  for(const note of notes.filter(n=>n.source===source)){
    rows.push("- "+text(note.decision)+" · "+stamp(note.created),
      "  - 原因："+text(note.reason),"  - 依据（人工填写）："+(text(note.evidence)||"尚未提供"),
      "  - 下一步："+text(note.next));
  }
  return rows.length?rows:[source==="user"?"本会话尚未登记用户确认的决定。":"本会话尚未登记待确认的模型建议。"];
}
function machineRows(flow,verified,sessionID){
  if(!flow || typeof flow.id!=="string" || !Array.isArray(flow.tasks))return ["本次采样未报告结构化工作流验收。"];
  const count=n=>Number.isSafeInteger(n)&&n>=0?String(n):"未报告";
  const label=flow.reviewPending&&flow.state==="passed"?"执行结束，仍需复核":workflowState(flow.state);
  const rows=["工作流 "+text(flow.id)+" · 运行结束时记录 "+label+"。并发上限 "+count(flow.concurrency)+"，派单预算已用 "+count(flow.dispatches)+" / "+count(flow.maxDispatches)+" 次。",""];
  const checks=new Map(verified.map(f=>[receiptKey({path:f.path,sha256:f.baseline}),f]));
  const references=workflowFiles(flow);
  const stale=references.some(ref=>checks.get(receiptKey(ref))?.state!=="same");
  if(flow.auditStatus)rows.push(stale?"流程审核 待重新验收 · 历史回执 "+text(flow.auditStatus):"流程审核 "+text(flow.auditStatus),"");
  if(flow.context)rows.push("派工原文 "+count(flow.context.bytes)+" 字节 · SHA-256 "+text(flow.context.sha256),"");
  const files=checks;
  const changed=verified.filter(f=>f.state!=="same").length;
  if(changed)rows.push("本次复核发现 "+changed+" 项文件证据已变化或无法读取。请按下列明细重新验收。","");
  for(const task of flow.tasks){
    if(!task || typeof task.id!=="string")continue;
    rows.push("- "+text(task.id)+" · "+(task.reviewPending?"待独立复核":workflowState(task.state))+(task.childId?" · 子会话 "+sessionID(task.childId):"")+
      (typeof task.rule==="string"?" · 规则 "+text(task.rule):""),
      "  - 门禁说明："+(text(task.reason)||"本次未报告原因"));
    if(task.audit)rows.push((task.reviewPending?"  - 原始回执 ":"  - 专业复核 ")+text(task.audit.decision)+" · "+text(task.audit.reason));
    if(task.reviewRoutes?.shared?.length)rows.push("  - 复核共用路由 · "+task.reviewRoutes.shared.map(text).join("、")+"。本次意见不能证明独立复核。");
    if(task.reviewRoutes?.missing?.length)rows.push("  - 路由待核 · "+task.reviewRoutes.missing.map(text).join("、"));
    for(const input of task.inputs||[]){
      const ref=receiptFile(input), current=ref&&files.get(receiptKey(ref));
      rows.push("  - 岗位输入 "+text(input.path)+" · "+(input.complete?"派工时完整读取":"派工时覆盖待确认")+" · 当时 SHA-256 "+text(input.sha256)+" · "+(current?fileStates[current.state]:"本次未复核"));
      if(current?.state==="changed")rows.push("    - 本次 SHA-256 "+text(current.sha256));
    }
    for(const raw of Array.isArray(task.evidence)?task.evidence:[]){
      const ref=receiptFile(raw);
      if(!ref){rows.push("  - 文件证据缺少有效的项目相对路径或 SHA-256，未复核。");continue}
      const check=files.get(receiptKey(ref));
      rows.push("  - "+text(ref.path)+(typeof raw.rule==="string"?" · 规则 "+text(raw.rule):"")+" · 门禁 SHA-256 "+ref.sha256+" · "+
        (check?(check.state==="same"?"本次复核一致":fileStates[check.state]):"本次未复核"));
      if(check?.state==="changed")rows.push("    - 本次 SHA-256 "+check.sha256);
    }
  }
  return rows;
}
function adapterRows(info){
  const version=info?.kiloVersion&&info.kiloVersion!=="unknown"?text(info.kiloVersion):"未报告";
  const rows=["","## Kilo 与 SDK 观测","","Kilo "+version+" · 协议 "+(Number.isSafeInteger(info?.protocol)?info.protocol:"未报告")+" · "+
    ({available:"本次观测接口可用",limited:"观测范围受限",unavailable:"本次观测接口不可用"}[info?.status]||"SDK 能力未报告")];
  if(!info)return rows;
  if(info.discoveryLimited)rows.push("- 会话列表采集不完整，其他会话请回 Kilo 核对。");
  const coverage=Object.values(info.pendingCoverage||{});
  if(coverage.includes("list-unavailable"))rows.push("- 待办列表暂不可读，请回 Kilo 核对。");
  else if(coverage.includes("events-only"))rows.push("- 部分待办只能观察实时事件，请回 Kilo 核对更早的待办。");
  for(const [key,label] of [["missingMethods","缺少方法"],["unknownStates","未识别状态"],["unknownEvents","未识别事件"],["invalidResponses","非预期返回"]]){
    if(Array.isArray(info[key])&&info[key].length)rows.push("- "+label+"："+info[key].map(text).join("、"));
  }
  return rows;
}
function handoff(snapshot, findings, notes=[], verified=[]) {
  const lead=snapshot.root, observed=new Map();
  for(const row of snapshot.children||[]){
    if(!row||typeof row.id!=="string"||!row.id||row.id===lead.id)continue;
    if(!observed.has(row.id)||(row.ended||0)>=(observed.get(row.id).ended||0))observed.set(row.id,row);
  }
  const members=[...observed.values()];
  const needs=new Set(["failed","approval","question","retry","incomplete"]);
  const value=r=>labels[r.state]||"状态未知";
  const open=[lead,...members].filter(r=>needs.has(r.state));
  const instructions = {approval:"回原会话核对请求后批准或拒绝",question:"回原会话补答问题",failed:"查看报错和已有产物，确认副作用后再决定是否补跑",retry:"等待本轮重试结果",incomplete:"对照约定的通过条件补验"};
  const pending=members.filter(r=>!needs.has(r.state)&&r.state!=="finished");
  const end=members.filter(r=>r.state==="finished");
  const failed=members.filter(r=>r.state==="failed").length;
  const frozen=typeof snapshot.workflow?.id==="string"&&Array.isArray(snapshot.workflow.tasks);
  const plan=snapshot.plan,hasPlan=["declared","dispatch-intent"].includes(plan?.source)&&Number.isSafeInteger(plan.count)&&plan.count>=0;
  const planned=frozen?snapshot.workflow.tasks.length:hasPlan?plan.count:"未登记";
  const planSource=frozen?"冻结工作流":!hasPlan?"未登记":plan.source==="declared"?"开工前冻结的计划":"逐笔登记的派单意向，事先总数未知";
  const stamp=v=>new Intl.DateTimeFormat("zh-CN",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",timeZoneName:"shortOffset"}).format(new Date(v));
  const sessionID=id=>/^ses_[A-Za-z0-9_-]{8,120}$/.test(id) ? "`"+id+"`" : text(id);
  function task(row){
    const role=row.agent||row.role||(row===lead?"主控":"");
    const label=row.role&&snapshot.routes?.[row.role]?.label;
    const who=label&&role&&label!==role?label+"（"+role+"）":label||role||"待确认";
    return text(row.title||"未命名任务")+" · 岗位 "+text(who)+" · "+sessionID(row.id);
  }
  const rows=[
    "# "+text(lead.title||"团队任务")+" · 交接单","",
    "会话 "+sessionID(lead.id)+"  ","状态采样（本机时间） "+stamp(snapshot.at)+"  ","主控 "+value(lead)+"。",
    "计划 "+planned+" · 实派 "+(snapshot.partialTree?"待核（已看到 "+members.length+"）":members.length)+" · 已结束 "+(end.length+failed)+" · 失败 "+failed+"。",
    "计划来源："+planSource+"。实派按 Kilo 子会话 ID 去重，已结束包含失败，验收结论见机器验收。",
    ...(snapshot.noDispatch===true&&snapshot.connection==="ready"&&lead.state==="finished"&&!members.length?["","**未派单／单人完成**。本次完整采样中，主控已结束，实际子会话为零。"]:[]),"",
    "## 用户确认的决定","",...recordedNotes(notes,"user",stamp),"",
    "## 模型建议（待用户确认）","",...recordedNotes(notes,"model",stamp),"",
    "## 机器验收与文件证据","",...machineRows(snapshot.workflow,verified,sessionID),
    ...reviewReceipts(lead,members,snapshot.workflow,snapshot.plan),...adapterRows(snapshot.compatibility),"",
    "## 接手先看","",
    ...(snapshot.partialTree?["- 子会话列表尚未同步，请先回 Kilo 核对待办。"]:[]),
    ...(open.length?open.map(r=>"- "+value(r)+" · "+task(r)+"。"+instructions[r.state]) : snapshot.partialTree?[]:["采样时未观察到待批准、待答复、报错或重试。"]),
    ...pending.map(r=>"- "+value(r)+" · "+task(r)),"",
    "## 正常结束的子任务","",
    ...(end.length?end.map(r=>"- "+task(r)):["暂无正常结束的子任务。"]),"",
    "## 文件复核","",
    ...(findings.length?findings.flatMap(f=>{
      const out=["- "+text(f.path)+" · "+fileStates[f.state]];
      if(f.sha256)out.push("  - 本次 SHA-256  "+f.sha256+"（"+f.bytes+" 字节）");
      if(f.state!=="same")out.push("  - 登记 SHA-256  "+f.baseline);
      return out;
    }):["本会话尚未登记交付文件。"]),
    "","文件复核比较登记时与本次读取的字节。业务口径、版式和人工签收另按相应证据核对。",""
  ];
  return rows.join("\n");
}
module.exports={fingerprint,verify,handoff,inside,fileStates,workflowFiles};
