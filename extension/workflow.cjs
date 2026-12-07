"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const net = require("node:net");
const {routeOK}=require("./personal.cjs");

const MAX_PLAN = 1024 * 1024;
const specialties=Object.freeze({planning:"teamagent-plan",vision:"teamagent-vision",implementation:"teamagent-api",frontend:"teamagent-web",review:"teamagent-review"});
const imagePath=name=>/\.(?:png|jpe?g|webp|gif)$/i.test(name);
const MAX_ARTIFACT = 16 * 1024 * 1024;
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const validSession = id => typeof id === "string" && /^ses_[A-Za-z0-9_-]{8,120}$/.test(id);
const validId = id => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id);
const own = (value, key) => value != null && Object.hasOwn(value, key);
const scalar = value => value === null || ["string", "number", "boolean"].includes(typeof value);
function ensure(ok, reason) {
  if (!ok) throw new Error(reason);
}
function integer(value, lower, upper, label) {
  ensure(Number.isSafeInteger(value) && value >= lower && value <= upper, label);
  return value;
}
function localName(value) {
  ensure(typeof value === "string" && value.length <= 400 && value.length > 0, "文件路径无效");
  for (const part of value.split("/")) {
    ensure(part && part !== "." && part !== ".." && !/[\\:\x00-\x1f<>|"?*]/.test(part) &&
      !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part), "只接受项目内的普通相对路径");
  }
  return value;
}
function pointerOK(value) {
  return typeof value === "string" && value.length <= 512 &&
    (value === "" || value.startsWith("/")) && !/~(?![01])/.test(value);
}
function validatePlan(raw, {native = false} = {}) {
  ensure(raw && typeof raw === "object" && Buffer.byteLength(JSON.stringify(raw)) <= MAX_PLAN, "计划过大或格式无效");
  ensure(validId(raw.id) && Array.isArray(raw.tasks) && raw.tasks.length >= 1 && raw.tasks.length <= 100, "计划需要编号和 1 至 100 项任务");
  const ids = new Set();
  const tasks = raw.tasks.map(t => {
    ensure(t && validId(t.id) && !ids.has(t.id), "任务编号无效或重复");
    ids.add(t.id);
    if(t.kind!==undefined)ensure(Object.hasOwn(specialties,t.kind),"未知的岗位专长");
    const agent=t.agent??specialties[t.kind];
    ensure(!t.kind || t.agent===undefined || agent===specialties[t.kind],"岗位与指定专长不一致");
    ensure(typeof agent === "string" && /^teamagent-[\p{L}\p{N}_-]{1,72}$/u.test(agent), "工作流只接受 TeamAgent 子岗位");
    ensure(typeof t.prompt === "string" && t.prompt.trim() && Buffer.byteLength(t.prompt) <= MAX_PLAN, "需要具体的任务指令");
    const deps = t.dependsOn === undefined ? [] : t.dependsOn;
    ensure(Array.isArray(deps) && deps.length <= 100 && deps.every(validId) && new Set(deps).size === deps.length, "任务依赖无效");
    if(t.inputs!==undefined)ensure(Array.isArray(t.inputs)&&t.inputs.length<=100,"每个岗位最多接受100项明确来源");
    const inputs=(t.inputs||[]).map(localName);
    ensure(new Set(inputs.map(n=>n.toLowerCase())).size===inputs.length,"输入文件重复");
    const kind=t.kind || ({ "teamagent-vision":"vision", "teamagent-plan":"planning", "teamagent-review":"review" })[agent];
    if(kind==="vision")ensure(inputs.some(imagePath),"视觉任务至少要有一份原图输入");
    const qualitative=["planning","vision","review"].includes(kind);
    const rules = (native || qualitative) && t.checks === undefined ? [] : t.checks;
    ensure(Array.isArray(rules) && (native || qualitative || rules.length >= 1) && rules.length <= 12, "每项任务需要 1 至 12 项可执行的验收条件");
    const checks = rules.map(c => {
      ensure(c && typeof c === "object", "验收条件无效");
      const result = {path: localName(c.path)};
      if (own(c, "fresh")) {
        ensure(typeof c.fresh === "boolean", "fresh 必须为布尔值");
        result.fresh = c.fresh;
      }
      ensure(["equals", "equalsFrom", "sha256"].filter(key => own(c, key)).length === 1, "每条规则只接受一种验收方式");
      if (own(c, "sha256")) {
        ensure(typeof c.sha256 === "string" && /^[0-9a-f]{64}$/i.test(c.sha256) && !own(c, "pointer"), "SHA-256 格式无效");
        return {...result, sha256: c.sha256.toLowerCase()};
      }
      ensure(pointerOK(c.pointer), "请提供 JSON Pointer");
      result.pointer = c.pointer;
      if (own(c, "equals")) {
        ensure(scalar(c.equals), "验收值必须是 JSON 标量");
        result.equals = c.equals;
      } else {
        const source = c.equalsFrom;
        ensure(source && pointerOK(source.pointer), "来源字段无效");
        result.equalsFrom = {path: localName(source.path), pointer: source.pointer};
        ensure(source.path.toLowerCase() !== c.path.toLowerCase(), "跨文件复核需要独立的来源路径");
      }
      return result;
    });
    const task = {id:t.id, agent, prompt:t.prompt, dependsOn:[...deps], checks};
    if(kind)task.kind=kind;
    if(inputs.length)task.inputs=inputs;
    if (t.timeoutMs !== undefined) task.timeoutMs = integer(t.timeoutMs, 100, 86400000, "单项超时范围无效");
    return task;
  });
  for (const t of tasks) ensure(t.dependsOn.every(d => ids.has(d)), "前置任务不存在");
  const visited = new Set();
  while (visited.size < tasks.length) {
    const next = tasks.find(t => !visited.has(t.id) && t.dependsOn.every(d => visited.has(d)));
    ensure(next, "任务依赖成环");
    visited.add(next.id);
  }
  if (own(raw,"requireDifferentReview")) ensure(typeof raw.requireDifferentReview === "boolean","复核标识无效");
  if(raw.requireDifferentReview || (!native && tasks.length>1 && tasks.some(t=>t.kind))){
    const reviewers=tasks.filter(t=>t.agent==="teamagent-review");
    ensure(reviewers.length>0,"严格复核计划至少需要一个复核岗位");
    const reviewed=allAncestors(tasks,reviewers.map(t=>t.id));
    ensure(tasks.every(t=>t.agent==="teamagent-review" || reviewed.has(t.id)),"严格复核必须覆盖每个业务任务及其前置依赖");
  }
  if(raw.sharedContext!==undefined)ensure(typeof raw.sharedContext==="string","共享背景必须是文本");
  return {id:raw.id, concurrency:integer(raw.concurrency ?? Math.min(tasks.length, 50), 1, 50, "并发范围是 1 至 50"),
    maxDispatches:integer(raw.maxDispatches ?? tasks.length, 1, 100, "派单预算范围是 1 至 100"),
    timeoutMs:integer(raw.timeoutMs ?? 900000, 100, 86400000, "流程超时范围无效"),
    requireDifferentReview:raw.requireDifferentReview === true, tasks,...(raw.sharedContext?{sharedContext:raw.sharedContext}:{})};
}
function bytesAt(root, name, limit = MAX_ARTIFACT) {
  let current = root;
  for (const part of localName(name).split("/")) {
    current = path.join(current,part);
    ensure(!fs.lstatSync(current).isSymbolicLink(), "验收路径包含链接");
  }
  const fd = fs.openSync(current, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const before = fs.fstatSync(fd);
    ensure(before.isFile() && before.nlink === 1 && before.size <= limit, "文件类型或大小不支持");
    const bytes = Buffer.alloc(before.size);
    let n = 0;
    while (n < bytes.length) {
      const read = fs.readSync(fd,bytes,n,bytes.length-n,n);
      ensure(read > 0, "读取期间文件发生变化");
      n += read;
    }
    const after = fs.fstatSync(fd);
    ensure(after.size === before.size && after.mtimeMs === before.mtimeMs, "读取期间文件发生变化");
    return bytes;
  } finally { fs.closeSync(fd); }
}
function field(bytes, pointer) {
  let value = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/,""));
  if (pointer) for (const part of pointer.slice(1).split("/")) {
    const key = part.replace(/~1/g,"/").replace(/~0/g,"~");
    ensure(value !== null && typeof value === "object" && own(value,key), "验收字段缺失");
    value = value[key];
  }
  ensure(scalar(value), "验收字段不是标量");
  return value;
}
function allAncestors(tasks, initial) {
  const byId=new Map(tasks.map(t=>[t.id,t])), seen=new Set(), pending=[...initial];
  while(pending.length){
    const id=pending.pop();
    if(seen.has(id))continue;
    seen.add(id);pending.push(...byId.get(id).dependsOn);
  }
  return seen;
}
// An independently supplied source is pinned before any sibling can change it.
function pinSources(root, plan) {
  const byId=new Map(plan.tasks.map(t=>[t.id,t])), sources=new Map();
  function generatedBefore(task, name, seen=new Set()) {
    return task.dependsOn.some(id=>{
      if(seen.has(id))return false;
      seen.add(id);
      const parent=byId.get(id);
      return parent.checks.some(rule=>rule.path.toLowerCase()===name.toLowerCase()) || generatedBefore(parent,name,seen);
    });
  }
  for(const t of plan.tasks){
    const names=[...(t.inputs||[]),...t.checks.map(c=>c.equalsFrom?.path)];
    if(t.agent==="teamagent-review")names.push(...t.checks.map(c=>c.path));
    for(const name of names){
      if(!name || sources.has(name) || generatedBefore(t,name))continue;
      try { sources.set(name,hash(bytesAt(root,name))); }
      catch { sources.set(name,null); }
    }
  }
  return Object.fromEntries(sources);
}
function checkContextFiles(sources,plan,...contexts){
  const inputs=new Set(plan.tasks.flatMap(t=>t.inputs||[]));
  for(const ref of contexts.flatMap(c=>c?.attachments||[])){
    const found=ref.sha256&&[...inputs].some(name=>(!ref.path||name===ref.path)&&sources[name]===ref.sha256);
    ensure(found,"用户原始附件尚未由岗位绑定至同一份项目文件；请将原件放入项目，在 inputs 中列出并重新开工");
  }
}
function beforeDispatch(root, task) {
  const baseline = {};
  for (const c of task.checks) if (c.fresh) {
    try { Object.defineProperty(baseline,c.path,{value:hash(bytesAt(root,c.path)),enumerable:true,configurable:true}); }
    catch (err) { if (err.code !== "ENOENT") throw err; }
  }
  return baseline;
}
function inspect(root, task, baseline, sources) {
  const evidence = new Map();
  const read = name => {
    const bytes = bytesAt(root,name);
    evidence.set(name,{path:name, sha256:hash(bytes)});
    return bytes;
  };
  for (const c of task.checks) {
    try {
      const bytes = read(c.path), digest = evidence.get(c.path).sha256;
      if (c.fresh && own(baseline,c.path) && baseline[c.path] === digest) return {reason:"要求新产物，但文件与派单前相同"};
      if (c.sha256) { if (digest !== c.sha256) return {reason:"文件 SHA-256 与验收值不符"}; }
      else {
        const value = field(bytes,c.pointer);
        let expected = c.equals;
        if (c.equalsFrom) {
          const name=c.equalsFrom.path, source=read(name);
          if (own(sources,name) && hash(source)!==sources[name]) return {reason:"来源文件的指纹与开工前不符"};
          expected=field(source,c.equalsFrom.pointer);
        }
        if (value !== expected) return {reason:"JSON 字段与验收值或来源字段不符"};
      }
    } catch { return {reason:"验收文件或字段缺失、不可安全读取或格式不符"}; }
  }
  return {evidence:[...evidence.values()]};
}
function projectKey(root) {
  const canonical = fs.realpathSync.native(root);
  return hash(process.platform === "win32" ? canonical.toLowerCase() : canonical);
}
function ledgerFile(root, session) {
  ensure(validSession(session), "会话标识无效");
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(),".local","share"),
    "TeamAgentStudio","workflows-v1",projectKey(root),session+".json");
}
function readLedger(file) {
  try { return JSON.parse(fs.readFileSync(file,"utf8")); }
  catch (e) { if (e.code === "ENOENT") return null; throw new Error("本机流程记录不可读，已停止派单"); }
}
function persist(file, record) {
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const temp=file+"."+crypto.randomUUID()+".tmp";
  let fd;
  try {
    fd=fs.openSync(temp,"wx",0o600);
    fs.writeFileSync(fd,JSON.stringify(record)); fs.fsyncSync(fd); fs.closeSync(fd); fd=undefined;
    fs.renameSync(temp,file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temp); } catch (e) { if (e.code!=="ENOENT") throw e; }
  }
}
function priorAuditMissing(record){
  return record.protocol!==2 && record.plan.tasks.some(t=>t.agent==="teamagent-review");
}
function summary(record) {
  if (!record) return null;
  const {id,concurrency,maxDispatches}=record.plan;
  const reviews=record.rows.filter((_,i)=>record.plan.tasks[i].agent==="teamagent-review");
  const auditStatus=priorAuditMissing(record)?"旧版复核待核":!reviews.length?"仅岗位或文件核验":reviews.every(r=>r.state==="passed"&&r.audit?.decision==="PASS")?"复核通过":reviews.some(r=>r.state==="failed"||r.state==="blocked")?"复核未通过":"等待复核";
  return {id,concurrency,maxDispatches,auditStatus,dispatches:record.dispatches,state:record.state,leadRoute:record.leadRoute,
    deadline:record.deadline,context:record.context?{messageID:record.context.messageID,sha256:record.context.sha256,bytes:record.context.bytes}:null,
    ...(record.confirmation?{confirmation:{messageID:record.confirmation.messageID,sha256:record.confirmation.sha256,bytes:record.confirmation.bytes}}:{}),
    ...(priorAuditMissing(record)?{state:"blocked",legacyReviewUnverified:true}:{}),
    tasks:record.rows.map(({id,state,childId,reason,evidence,route,variant,inputs,audit,issueAt},i) =>
      ({id,state,childId,reason,evidence,route,variant,inputs,audit,issueAt,agent:record.plan.tasks[i].agent,
        ...(priorAuditMissing(record)&&record.plan.tasks[i].agent==="teamagent-review"&&state==="passed"?{state:"blocked",reason:"1.5 原记录仅核验文件，需另开团队会话复核意见"}:{})}))};
}
async function lockRun(file) {
  const key=hash(file.toLowerCase()).slice(0,32);
  const name=process.platform==="win32"?"\\\\.\\pipe\\teamagent-workflow-"+key:path.join(os.tmpdir(),"ta-workflow-"+key+".sock");
  const lock=net.createServer(socket=>socket.destroy());
  try { await new Promise((done,fail)=>{lock.once("error",fail);lock.listen(name,done)}); }
  catch(e) { if(e.code==="EADDRINUSE")return null; throw e; }
  return () => new Promise(done=>lock.close(done));
}
function bounded(operation,deadline,signal) {
  let timer, stop;
  return new Promise((resolve,reject)=>{
    stop=()=>reject(new Error("interrupted"));
    timer=setTimeout(stop,Math.max(0,deadline-Date.now()));
    signal?.addEventListener("abort",stop,{once:true});
    Promise.resolve().then(()=>{
      if(signal?.aborted||Date.now()>=deadline)throw Error("interrupted");
      return operation();
    }).then(resolve,reject);
  }).finally(()=>{clearTimeout(timer);signal?.removeEventListener("abort",stop)});
}
function assignment(record,task){
  const dependencies=allAncestors(record.plan.tasks,task.dependsOn);
  const upstream=record.rows.filter(row=>dependencies.has(row.id)).map(row=>({
    id:row.id, agent:record.plan.tasks.find(t=>t.id===row.id).agent, route:row.route,
    evidence:row.evidence||[], inputs:row.inputs||[], result:row.result||""
  }));
  const required=new Set(task.inputs||[]);
  if(task.agent==="teamagent-review"){
    for(const check of task.checks){required.add(check.path);if(check.equalsFrom)required.add(check.equalsFrom.path)}
    for(const item of upstream)for(const file of [...item.evidence,...item.inputs])required.add(file.path);
  }
  return {taskId:task.id,workflowId:record.plan.id,context:record.context||null,confirmation:record.confirmation||null,shared:record.plan.sharedContext||"",
    upstream,required:[...required],review:task.agent==="teamagent-review"};
}
function reviewVerdict(text,taskId,required) {
  const lines=String(text||"").trim().split(/\r?\n/);
  const markers=lines.filter(line=>line.startsWith("TEAMAGENT_AUDIT "));
  if(markers.length!==1 || lines.filter(line=>line.trim()).length!==1 || lines.at(-1)!==markers[0])return {decision:"UNVERIFIED",reason:"缺少唯一的最终复核回执"};
  let value;
  try{
    const raw=markers[0].slice("TEAMAGENT_AUDIT ".length);
    value=JSON.parse(raw);
    const keys=new Set();
    // In valid JSON only an object key is immediately followed by a colon.
    // Scan complete string tokens so escaped quotes and key-like reason text are harmless.
    for(const token of raw.matchAll(/("(?:\\[\s\S]|[^"\\])*")\s*(:)?/g)){
      if(!token[2])continue;
      const key=JSON.parse(token[1]);
      if(keys.has(key)||!["taskId","decision","reason","evidence"].includes(key))throw Error("key");
      keys.add(key);
    }
    if(value?.evidence!==undefined && (!Array.isArray(value.evidence)||value.evidence.some(x=>typeof x!=="string")))throw Error("evidence");
  }catch{return {decision:"UNVERIFIED",reason:"复核回执格式错误、字段重复或含未知字段"}}
  if(value?.taskId!==taskId||!["PASS","REVISE","BLOCKED"].includes(value.decision)||typeof value.reason!=="string"||!value.reason.trim())
    return {decision:"UNVERIFIED",reason:"复核回执缺少匹配的任务编号、结论或理由"};
  if(value.decision==="PASS" && (!Array.isArray(value.evidence)||required.some(n=>!value.evidence.includes(n))))
    return {decision:"UNVERIFIED",reason:"通过回执未列全指定文件证据"};
  return {decision:value.decision,reason:value.reason.trim(),evidence:Array.isArray(value.evidence)?value.evidence.filter(e=>required.includes(e)):[]};
}
function outcome(row,task,result,record,root) {
  if(result?.state==="failed")return Object.assign(row,{state:"failed",reason:"Kilo 子会话返回运行错误"});
  if(result?.state!=="finished")return Object.assign(row,{state:"uncertain",reason:"子会话缺少可确认的结束回执，已停止重复派单"});
  if(!Number.isFinite(result.completedAt))return Object.assign(row,{state:"uncertain",reason:"缺少本次子任务的结束时间"});
  if(result.completedAt>Math.min(row.deadline,record.deadline))return Object.assign(row,{state:"failed",reason:"子会话在验收时限之后才完成"});
  if(result.compacted)return Object.assign(row,{state:"uncertain",reason:"Kilo 报告本次子任务上下文压缩，完整资料同轮可见性待核；请按证据分项验收"});
  if (routeOK(result.route)) row.route=result.route;
  if(row.expectedRoute && row.route!==row.expectedRoute)
    return Object.assign(row,{state:"failed",reason:"实际模型回执不完整或与派工时的岗位路由不符"});
  if(record.strictReview && task.agent==="teamagent-review" &&
     (!record.leadRoute || !row.route || row.route===record.leadRoute))
    return Object.assign(row,{state:"failed",reason:"复核与主控缺少可区别的实际模型路由"});
  const ticket=assignment(record,task);
  if(typeof result.variant==="string")row.variant=result.variant;
  if(row.expectedVariant && row.expectedVariant!==row.variant)
    return Object.assign(row,{state:"failed",reason:"本轮 Kilo 回执的思考档位缺失或与派工选择不符"});
  // The adapter verifies Kilo read receipts for this exact dispatched user message.
  const reads=Array.isArray(result.inputs)?result.inputs:[];
  row.inputs=reads;
  if(ticket.review){
    row.audit=reviewVerdict(result.finalText??result.text,task.id,[...ticket.required,...task.dependsOn.map(id=>"task:"+id)]);
    if(row.audit.decision!=="PASS")return Object.assign(row,{state:"failed",reason:"复核 "+row.audit.decision+" · "+row.audit.reason});
  }
  if(ticket.required.some(name=>!reads.some(r=>r.path===name&&r.complete===true&&r.sha256===row.inputHashes?.[name])))
    return Object.assign(row,{state:"failed",reason:"指定输入缺少本轮完整读取证据或原文件已变化"});
  if((task.kind==="planning"||task.kind==="vision")&&!result.text?.trim())return Object.assign(row,{state:"failed",reason:"专业岗位缺少可交接的观察或规划结果"});
  if(result.text && !ticket.review)row.result=result.text;
  if(ticket.review && !ticket.required.length && !task.dependsOn.length)return Object.assign(row,{state:"failed",reason:"本次复核缺少指定证据文件或待核对的上游交付"});
  const check=inspect(root,task,row.baseline || {}, record.sources);
  if(check.reason)return Object.assign(row,{state:"failed",reason:check.reason});
  return Object.assign(row,{state:"passed",reason:ticket.review?"复核通过，文件和读证回执已核对":task.checks.length?"子会话结束，文件验收通过":"专业结论已返回，输入已核对",evidence:check.evidence});
}
function confirmGates(record,root,only) {
  const rows=new Map(record.rows.map(r=>[r.id,r]));
  for(const [index,t] of record.plan.tasks.entries()) {
    const row=record.rows[index];
    if(row.state!=="passed" || (only && !only.has(t.id)))continue;
    const check=inspect(root,t,row.baseline||{}, record.sources);
    let inputsCurrent=true;
    for(const r of row.inputs||[]){
      try{if(hash(bytesAt(root,r.path))!==r.sha256)inputsCurrent=false}catch{inputsCurrent=false}
    }
    if(!inputsCurrent || check.reason || JSON.stringify(check.evidence)!==JSON.stringify(row.evidence)){
      Object.assign(row,{state:"failed",reason:"已验收的文件或来源指纹发生变化"});
    }
  }
  let changed=true;
  while(changed){
    changed=false;
    for(const [index,t] of record.plan.tasks.entries()){
      const row=record.rows[index];
      if(!["queued","passed"].includes(row.state))continue;
      if(t.dependsOn.some(id=>["failed","blocked","uncertain"].includes(rows.get(id).state))){
        Object.assign(row,{state:"blocked",reason:row.childId?"本项已派出，此后发现上游证据失效":"前置任务未通过验收"});changed=true;
      }
    }
  }
}
async function runWorkflow({root,session,plan,adapter,signal}) {
  const file=ledgerFile(root,session);
  const historic=readLedger(file);
  if(historic&&historic.protocol!==2)return summary(historic);
  const parsed=validatePlan(plan),digest=hash(JSON.stringify(parsed));
  let unlock;
  for(let i=0;i<60&&!unlock;i++){
    unlock=await lockRun(file);
    if(!unlock){
      const activeRecord=readLedger(file);
      if(activeRecord){
        ensure(activeRecord.session===session&&activeRecord.digest===digest,"本会话正在运行另一份冻结计划");
        return summary(activeRecord);
      }
      await new Promise(done=>setTimeout(done,25));
    }
  }
  ensure(unlock,"另一个窗口正在登记计划，尚无已派单回执");
  const active=new Set();
  try {
    let rec=readLedger(file);
    ensure(!readLedger(file+".plan")?.intents?.length, "本会话已经进行了原生派单；请在新团队会话启动受控流程");
    const declared=readLedger(file+".plan");
    if(declared?.source==="declared")ensure(declared.digest===digest,"文件与本会话已冻结的计划不同，已停止派单");
    if(rec&&priorAuditMissing(rec))return summary(rec);
    if(rec)ensure(rec.version===1&&rec.session===session&&rec.digest===digest,
      "本会话已有另一份冻结计划；打开新团队会话可执行新计划");
    else {
      const context=declared?.context||adapter.taskContext||null;
      const confirmation=adapter.taskContext&&context?.messageID!==adapter.taskContext.messageID?adapter.taskContext:null;
      const sources=declared?.sources||pinSources(root,parsed);
      checkContextFiles(sources,parsed,context,confirmation);
      rec={version:1,protocol:2,session,context,confirmation,plan:parsed,sources,digest,state:"running",
        leadRoute:adapter.leadRoute||"",strictReview:parsed.requireDifferentReview||adapter.enforceReviewDiversity!==false,deadline:Date.now()+parsed.timeoutMs,dispatches:0,
        rows:parsed.tasks.map(t=>({id:t.id,state:"queued"}))};
      persist(file,rec);
    }
    // Date the specific result change. Saving another row must never renew an old alert.
    const issueIdentity=r=>["failed","blocked","uncertain"].includes(r.state)?JSON.stringify([r.state,r.childId,r.reason]):"";
    const lastIssue=new Map(rec.rows.map(r=>[r.id,issueIdentity(r)]));
    const save=()=>{
      for(const row of rec.rows){
        const issue=issueIdentity(row);
        if(issue!==lastIssue.get(row.id)){
          if(issue)row.issueAt=Date.now();else delete row.issueAt;
          lastIssue.set(row.id,issue);
        }
      }
      persist(file,rec);
    };
    const rows=new Map(rec.rows.map(r=>[r.id,r]));
    for(const row of rec.rows)if(row.state==="checking"&&!row.dispatchKey)row.state="queued";
    confirmGates(rec,root);
    // An interrupted process might have submitted a request before it could save the reply.
    // Only inspect the original child. Never create a replacement for uncertain delivery.
    for(const [i,row] of rec.rows.entries()) {
      if(!["dispatching","running","uncertain"].includes(row.state))continue;
      let result;
      const task=parsed.tasks[i];
      if(!row.childId && row.dispatchKey && adapter.findChild)try{
        const correlated=await bounded(()=>adapter.findChild(task,row.dispatchKey),Date.now()+5000,signal);
        if(validSession(correlated)){row.childId=correlated;save()}
      }catch{}
      if(row.childId)try {result=await bounded(()=>adapter.lookup(row.childId,task,row.messageID,assignment(rec,task)),Date.now()+5000,signal)}catch{}
      if(row.phase==="creating" && result?.state==="empty" && row.childId){
        if(!signal?.aborted && Date.now()<Math.min(row.deadline,rec.deadline)){
          // A child ID must be written with phase=prompting before this scheduler can send any prompt.
          await promptOriginal(row,task);
          continue;
        }
        Object.assign(row,{state:"failed",reason:"已找回原子会话，任务时限已过且未发送工作指令"});
      }else outcome(row,task,result,rec,root);
      save();
    }
    for(const row of rec.rows)if(row.state==="blocked"&&row.reason==="前置任务未通过验收"&&!row.childId)
      Object.assign(row,{state:"queued",reason:""});
    async function promptOriginal(row,task){
      row.phase="prompting";row.state="running";save();
      try{
        const result=await bounded(()=>adapter.prompt(row.childId,task,row.messageID,assignment(rec,task)),Math.min(row.deadline,rec.deadline),signal);
        outcome(row,task,result,rec,root);
      }catch{
        Object.assign(row,{state:"uncertain",reason:"指令提交后超时或中断；正在保留原子会话以核对回执"});
        try {await bounded(()=>adapter.abort(row.childId),Date.now()+2000)}catch{}
      }
      save();
    }
    async function execute(task,row){
      // Reserve the slot synchronously; any capability check happens before a child is created.
      const ticket=assignment(rec,task);
      if(adapter.preflight){
        row.state="checking";save();
        let problem;try{problem=await bounded(()=>adapter.preflight(task,ticket),rec.deadline,signal)}catch{problem="岗位能力暂时无法核对，尚未创建子会话"}
        if(problem){Object.assign(row,{state:"failed",reason:problem});save();return}
        if(signal?.aborted||Date.now()>=rec.deadline||rec.dispatches>=parsed.maxDispatches){Object.assign(row,{state:"blocked",reason:"派单前已取消、超时或预算用尽"});save();return}
      }
      try{
        row.baseline=beforeDispatch(root,task);
        const hashes=new Map();
        for(const name of ticket.required){
          const actual=hash(bytesAt(root,name));
          const prior=ticket.upstream.flatMap(item=>[...item.evidence,...item.inputs]).filter(f=>f.path===name);
          if((own(rec.sources,name)&&rec.sources[name]!==actual) || prior.some(f=>f.sha256!==actual)){
            Object.assign(row,{state:"failed",reason:"输入与整项任务开工时的原件或已验收的上游指纹不符"});save();return;
          }
          hashes.set(name,actual);
        }
        row.inputHashes=Object.fromEntries(hashes);
      }
      catch{Object.assign(row,{state:"failed",reason:"派单前指定的输入或验收文件无法安全读取"});save();return}
      row.expectedRoute=adapter.expectedRoute?.(task)||"";
      row.expectedVariant=adapter.expectedVariant?.(task);
      row.deadline=Math.min(rec.deadline,Date.now()+(task.timeoutMs||parsed.timeoutMs));
      row.dispatchKey=crypto.randomUUID();
      row.messageID="msg_"+Date.now().toString(16).padStart(12,"0")+crypto.randomBytes(12).toString("hex");
      rec.dispatches++;row.state="dispatching";row.phase="creating";save();
      try{
        const child=await bounded(()=>adapter.create(task,row.dispatchKey),row.deadline,signal);
        ensure(validSession(child),"子会话 ID 无效");
        row.childId=child;
      }catch{
        Object.assign(row,{state:"uncertain",reason:"子会话创建回执未确认；保留派单标识等待核对"});
        save();return;
      }
      await promptOriginal(row,task);
    }
    while(true){
      // Recheck an accepted output when it is about to unblock a dependent.
      const prerequisites=new Set();
      for(const [i,t] of parsed.tasks.entries())
        if(rec.rows[i].state==="queued" && t.dependsOn.every(id=>rows.get(id).state==="passed"))
          for(const dep of t.dependsOn)prerequisites.add(dep);
      confirmGates(rec,root,allAncestors(parsed.tasks,prerequisites));
      const uncertain=rec.rows.some(r=>r.state==="uncertain");
      for(const [i,t] of parsed.tasks.entries()){
        const r=rows.get(t.id);
        if(r.state!=="queued"||!t.dependsOn.every(id=>rows.get(id).state==="passed"))continue;
        if(uncertain)break;
        if(signal?.aborted || Date.now()>=rec.deadline || rec.dispatches>=parsed.maxDispatches){
          Object.assign(r,{state:"blocked",reason:signal?.aborted?"已取消":Date.now()>=rec.deadline?"流程超时":"派单预算已用尽"});continue;
        }
        if(active.size>=parsed.concurrency)break;
        const promise=execute(t,rec.rows[i]);
        active.add(promise);promise.then(()=>active.delete(promise),()=>active.delete(promise));
      }
      save();
      if(!active.size)break;
      await Promise.race(active);
    }
    confirmGates(rec,root);
    rec.state=rec.rows.every(r=>r.state==="passed")?"passed":rec.rows.some(r=>r.state==="uncertain")?"uncertain":"blocked";
    save();return summary(rec);
  }finally{await Promise.allSettled([...active]);await unlock()}
}
function planSummary(file) {
  const plan=readLedger(file+".plan");
  if(!plan)return null;
  return {id:plan.id,source:plan.source,count:plan.tasks.length,tasks:plan.tasks,reviews:Object.values(plan.reviews||{}).filter(r=>r.childId)};
}
async function updateNativePlan(file, change) {
  let unlock;
  for(let i=0;i<60&&!unlock;i++){
    if(readLedger(file))throw Error("本会话已有受控流程。请通过 teamagent_run 核对或恢复原流程");
    unlock=await lockRun(file);
    if(!unlock)await new Promise(r=>setTimeout(r,25));
  }
  ensure(unlock,"本会话正在登记派单或执行受控流程");
  try {
    ensure(!readLedger(file),"受控流程使用自己的队列");
    const old=readLedger(file+".plan");
    const next=change(old);
    persist(file+".plan",next);
    return planSummary(file);
  } finally { await unlock(); }
}
function registerNativePlan(file,raw,context=null,root=null) {
  const plan=validatePlan(raw,{native:true});
  const digest=hash(JSON.stringify(plan));
  return updateNativePlan(file,old=>{
    if(old){ensure(old.digest===digest,"会话已有另一份计划或派单意向");return old}
    return {id:plan.id,source:"declared",digest,context,...(root?{sources:pinSources(root,plan)}:{}),intents:[],
      tasks:plan.tasks.map(({id,agent,dependsOn})=>({id,agent,dependsOn}))};
  });
}
function registerIntent(file,callID,agent,leadRoute="") {
  ensure(typeof callID==="string" && callID.length>0 && callID.length<=256,"无法识别此次派单请求");
  const key=hash(callID);
  return updateNativePlan(file,old=>{
    const next=old||{id:"native",source:"dispatch-intent",tasks:[],intents:[]};
    if(next.intents.includes(key))return next;
    ensure(next.intents.length<1000,"本会话登记条目已满，请从新的团队会话继续");
    next.intents.push(key);
    if(agent==="teamagent-review"&&leadRoute){next.reviews||={};next.reviews[key]={leadRoute}}
    if(next.source==="dispatch-intent")next.tasks.push({id:"order-"+next.intents.length,agent,dependsOn:[]});
    return next;
  });
}
async function recordNativeChild(file,callID,childId){
  if(typeof callID!=="string"||!validSession(childId))return;
  const key=hash(callID),old=readLedger(file+".plan");
  if(!old?.reviews?.[key])return;
  return updateNativePlan(file,current=>{
    if(current?.reviews?.[key])current.reviews[key].childId=childId;
    return current;
  });
}
module.exports={localName,imagePath,reviewVerdict,recordNativeChild,planSummary,registerNativePlan,registerIntent,runWorkflow,validatePlan,ledgerFile,readLedger,summary,bytesAt,validSession,MAX_PLAN};
