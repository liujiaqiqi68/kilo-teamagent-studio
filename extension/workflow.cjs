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
// 1.8.0 accepts only protocol 2. A downgrade must not dispatch a suspended queue.
const LEDGER_PROTOCOL=3;
const comparable=record=>[2,LEDGER_PROTOCOL].includes(record.protocol);
const expectsReceipt=(record,task)=>record.plan.requireDifferentReview||task.agent==="teamagent-review";
const reservation=row=>typeof row.messageID==="string"&&/^msg_[a-f0-9]{36}$/.test(row.messageID)&&
  typeof row.dispatchKey==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.dispatchKey);
const linked=row=>validSession(row.childId)&&reservation(row);
// Bind the original reservation before create, then bind its exact returned
// child. A valid but unrelated empty sibling must never receive a first send.
const dispatchHash=(r,x)=>hash(JSON.stringify([r.session,r.digest,x.id,x.messageID,x.dispatchKey,x.childId,
  x.expectedRoute,x.expectedVariant,x.policyDigest,x.inputHashes]));
function dispatchShape(r){
  const held=r.rows.filter(x=>x.phase||x.dispatchKey||x.messageID||x.childId);
  for(const key of ["messageID","dispatchKey","childId"]){
    const ids=held.map(x=>x[key]).filter(Boolean);
    if(new Set(ids).size!==ids.length||ids.includes(r.session))return false;
  }
  return held.length===r.dispatches&&r.rows.every(x=>{
    if(!own(x,"phase"))return !own(x,"dispatchHash")&&!own(x,"dispatchKey")&&!own(x,"messageID")&&!own(x,"childId")&&
      ["queued","checking","blocked","failed"].includes(x.state);
    if(!reservation(x)||x.dispatchHash!==dispatchHash(r,x)||!Number.isSafeInteger(x.deadline)||x.deadline<=0)return false;
    if(x.phase==="creating")return (!own(x,"childId")||validSession(x.childId))&&
      ["dispatching","uncertain","blocked","failed"].includes(x.state);
    return x.phase==="prompting"&&validSession(x.childId)&&["running","uncertain","blocked","failed","passed"].includes(x.state);
  });
}
const validReceipt=row=>linked(row)&&row.phase==="prompting"&&row.requiresReceipt===true&&typeof row.receiptDigest==="string"&&/^[a-f0-9]{64}$/.test(row.receiptDigest);
const hasReceiptFields=row=>own(row,"requiresReceipt")||own(row,"receiptDigest")||own(row,"acceptedHash");
// Detect incomplete storage, not deliberate rewriting by the local account.
// issueAt is a UI timestamp maintained after validation; the rest is frozen.
function acceptance(record,{acceptedHash,issueAt,...row}){
  return hash(JSON.stringify([record.session,record.digest,record.leadRoute,record.leadTurnVerified,record.strictReview,row]));
}
const receiptGap=record=>record.protocol===LEDGER_PROTOCOL&&(record.digest!==hash(JSON.stringify(record.plan))||
  record.rows.length!==record.plan.tasks.length||record.rows.some((row,i)=>
  row.id!==record.plan.tasks[i].id||
  (own(row,"acceptedHash")&&row.state!=="passed")||
  (row.state==="passed"&&record.plan.tasks[i].dependsOn.some(id=>!record.rows.some(r=>r.id===id&&r.state==="passed")))||
  (hasReceiptFields(row)&&(!linked(row)||row.phase!=="prompting"||row.retryProbe||["queued","checking","dispatching"].includes(row.state)))||
  expectsReceipt(record,record.plan.tasks[i])&&(
    (row.state==="passed"&&(!validReceipt(row)||row.acceptedHash!==acceptance(record,row)||
      (record.plan.requireDifferentReview&&(!routeOK(row.expectedRoute)||row.expectedRoute!==row.route))))||
    ((row.phase==="prompting"||own(row,"receiptDigest"))&&row.requiresReceipt!==true))));
const intact=r=>Array.isArray(r?.plan?.tasks)&&Array.isArray(r.rows)&&r.rows.length===r.plan.tasks.length&&
  r.rows.every((v,i)=>v&&typeof v.id==="string"&&v.id===r.plan.tasks[i]?.id)&&
  (r.protocol!==LEDGER_PROTOCOL?(r.protocol!==2||r.version===1):(
    r.version===2&&validSession(r.session)&&typeof r.leadTurnVerified==="boolean"&&
    typeof r.strictReview==="boolean"&&typeof r.leadRoute==="string"&&
    Number.isSafeInteger(r.deadline)&&r.deadline>0&&Number.isSafeInteger(r.dispatches)&&
    dispatchShape(r)&&r.dispatches<=r.plan.maxDispatches&&
    ["running","blocked","uncertain","passed"].includes(r.state)&&
    (r.state!=="passed"||r.rows.every(row=>row.state==="passed"))&&
    own(r,"context")&&own(r,"confirmation")&&r.sources&&typeof r.sources==="object"&&!Array.isArray(r.sources)&&
    r.digest===hash(JSON.stringify(r.plan))));
const resumable=record=>record.protocol===LEDGER_PROTOCOL&&intact(record)&&own(record,"leadTurnVerified")&&!receiptGap(record);
function priorAuditMissing(record){
  return !comparable(record) && record.plan.tasks.some(t=>t.agent==="teamagent-review");
}
// Compare the reviewer to the lead and all transitive producers of this specific deliverable.
// Different routes are not proof of different underlying models.
function reviewRoutes(tasks,task,lead,review,routeOf){
  const shared=[],missing=[];
  const check=(id,route)=>{
    if(!routeOK(route))missing.push(id);
    else if(route===review)shared.push(id);
  };
  if(!routeOK(review))missing.push("复核岗");
  check("主控",lead);
  const upstream=allAncestors(tasks,task.dependsOn||[]);
  for(const t of tasks)if(upstream.has(t.id)&&t.agent!=="teamagent-review")check(t.id,routeOf(t));
  return {shared,missing};
}
function routeIssue({shared,missing}){
  return [shared.length?"复核与以下岗位或任务共用路由："+shared.join("、"):"",
          missing.length?"缺少模型路由："+missing.join("、"):""].filter(Boolean).join("。");
}
function recordedRoutes(record,task,row){
  const routes=new Map(record.rows.map(r=>[r.id,r.route]));
  const check=reviewRoutes(record.plan.tasks,task,record.leadRoute,row.route,t=>routes.get(t.id));
  if(record.plan.requireDifferentReview){
    const covered=allAncestors(record.plan.tasks,[task.id]);
    for(const item of record.rows)if(covered.has(item.id)&&item.state==="passed"&&item.turnRouteVerified!==true&&
      !check.missing.includes(item.id))check.missing.push(item.id);
  }
  return check;
}
function summary(record) {
  if (!record) return null;
  if(!intact(record))return {id:"待核",state:"blocked",tasks:[],reviewPending:true,
    auditStatus:"计划或任务记录不完整，已停止派单"+(record.plan?.requireDifferentReview?"，待独立复核":"")};
  const {id,concurrency,maxDispatches}=record.plan;
  const reviews=record.rows.filter((_,i)=>record.plan.tasks[i].agent==="teamagent-review");
  const comparisons=new Map();
  if(comparable(record))record.rows.forEach((row,i)=>{
    const task=record.plan.tasks[i];
    if(task.agent==="teamagent-review"&&(row.route||row.state==="passed"))comparisons.set(row,recordedRoutes(record,task,row));
  });
  const overlap=[...comparisons.values()].some(x=>x.shared.length);
  const unknown=[...comparisons.values()].some(x=>x.missing.length);
  let auditStatus=priorAuditMissing(record)?"旧版复核待核":!reviews.length?"仅岗位或文件核验":reviews.every(r=>r.state==="passed"&&r.audit?.decision==="PASS")?"复核通过":reviews.some(r=>r.state==="failed"||r.state==="blocked")?"复核未通过":"等待复核";
  if(auditStatus==="复核通过"&&(overlap||unknown))auditStatus=overlap?"复核共用路由，需独立复核":"复核路由待核";
  if(auditStatus==="复核通过"&&!record.plan.requireDifferentReview)auditStatus="普通复核已返回";
  const priorTurnGap=comparable(record)&&record.plan.requireDifferentReview&&
    (record.protocol!==LEDGER_PROTOCOL||record.leadTurnVerified!==true||record.rows.some(row=>row.state==="passed"&&row.turnRouteVerified!==true));
  if(priorTurnGap)auditStatus="旧版缺少整轮路由证据，请另开复核任务";
  if(record.dispatchHold) auditStatus=record.dispatchHold;
  const archived=comparable(record)&&!resumable(record)&&record.state!=="passed";
  if(archived&&!priorTurnGap)auditStatus="旧版记录只读，请在原会话核对历史执行情况";
  const gap=receiptGap(record);
  if(gap)auditStatus=(overlap?"复核共用路由。":"")+"派单、模型或回执证据不全或冲突，已停止派单";
  const needsReview=gap||priorTurnGap||[...comparisons].some(([row,check])=>row.state==="passed"&&routeIssue(check));
  return {id,concurrency,maxDispatches,auditStatus,dispatches:record.dispatches,state:record.state,leadRoute:record.leadRoute,
    deadline:record.deadline,context:record.context?{messageID:record.context.messageID,sha256:record.context.sha256,bytes:record.context.bytes}:null,
    ...(record.confirmation?{confirmation:{messageID:record.confirmation.messageID,sha256:record.confirmation.sha256,bytes:record.confirmation.bytes}}:{}),
    ...(priorAuditMissing(record)?{state:"blocked",legacyReviewUnverified:true}:{}),
    ...(archived||record.dispatchHold||gap?{state:"blocked"}:{}),
    ...(needsReview?{reviewPending:true,...(record.plan.requireDifferentReview?{state:"blocked"}:{})}:{}),
    tasks:record.rows.map(({id,state,childId,reason,evidence,route,variant,inputs,audit,issueAt},i) =>
      ({id,state,childId,reason,evidence,route,variant,inputs,audit,issueAt,agent:record.plan.tasks[i].agent,
        ...(comparisons.has(record.rows[i])?{reviewRoutes:comparisons.get(record.rows[i])}:{}),
        ...(state==="passed"&&comparisons.has(record.rows[i])&&(gap||priorTurnGap||routeIssue(comparisons.get(record.rows[i])))?
          {reviewPending:true,reason:"原回执已保留，仍需独立复核"}:{}),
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
  if(result?.state==="conflict")return Object.assign(row,{state:"failed",audit:result.audit,
    reason:"助手回执未通过、缺失或冲突，已停止后续依赖任务"});
  if(result?.state==="failed")return Object.assign(row,{state:"failed",reason:"Kilo 子会话返回运行错误"});
  if(result?.state!=="finished")return Object.assign(row,{state:"uncertain",reason:"子会话缺少可确认的结束回执，已停止重复派单"});
  if(expectsReceipt(record,task)&&(!validReceipt(row)||row.receiptDigest!==result.receiptDigest))
    return Object.assign(row,{state:"failed",reason:"直接回执缺失或与消息记录冲突，无法放行。请独立核查原子会话"});
  if(!Number.isFinite(result.completedAt))return Object.assign(row,{state:"uncertain",reason:"缺少本次子任务的结束时间"});
  if(result.completedAt>Math.min(row.deadline,record.deadline))return Object.assign(row,{state:"failed",reason:"子会话在验收时限之后才完成"});
  if(result.compacted)return Object.assign(row,{state:"uncertain",reason:"Kilo 报告本次子任务上下文压缩，完整资料同轮可见性待核；请按证据分项验收"});
  if (routeOK(result.route)) row.route=result.route;
  if(row.expectedRoute && row.route!==row.expectedRoute)
    return Object.assign(row,{state:"failed",reason:"实际模型回执不完整或与派工时的岗位路由不符"});
  if(record.plan.requireDifferentReview&&(!row.expectedRoute||!row.route||result.turnRouteVerified!==true))
    return Object.assign(row,{state:"failed",reason:"本轮助手消息路由有变更或证据不全，严格复核未通过"});
  row.turnRouteVerified=result.turnRouteVerified===true;
  if(record.strictReview && task.agent==="teamagent-review" &&
     (!record.leadRoute || !row.route || row.route===record.leadRoute))
    return Object.assign(row,{state:"failed",reason:"复核与主控缺少可区别的实际模型路由"});
  if(record.plan.requireDifferentReview&&task.agent==="teamagent-review"){
    const problem=routeIssue(recordedRoutes(record,task,row));
    if(problem)return Object.assign(row,{state:"failed",reason:problem});
  }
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
  const reviewReason=record.plan.requireDifferentReview?"复核通过，文件和读证回执已核对":"普通复核已返回，文件和读证回执已核对";
  Object.assign(row,{state:"passed",reason:ticket.review?reviewReason:task.checks.length?"子会话结束，文件验收通过":"专业结论已返回，输入已核对",evidence:check.evidence});
  if(expectsReceipt(record,task))row.acceptedHash=acceptance(record,row);
  return row;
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
      delete row.acceptedHash;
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
        delete row.acceptedHash;
        Object.assign(row,{state:"blocked",reason:row.childId?"本项已派出，此后发现上游证据失效":"前置任务未通过验收"});changed=true;
      }
    }
  }
}
async function runWorkflow({root,session,plan,adapter,signal}) {
  const file=ledgerFile(root,session);
  const historic=readLedger(file);
  if(historic&&!resumable(historic))return summary(historic);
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
    if(rec&&!resumable(rec))return summary(rec);
    if(rec){
      ensure(rec.version===2&&rec.session===session&&rec.digest===digest,
        "本会话已有另一份冻结计划；打开新团队会话可执行新计划");
      if(parsed.requireDifferentReview&&(!rec.leadTurnVerified||rec.rows.some(r=>r.state==="passed"&&r.turnRouteVerified!==true)))
        return summary(rec);
      // A previously accepted 1.8.0 review cannot open additional gates after upgrade.
      if(parsed.requireDifferentReview&&rec.rows.some((row,i)=>
        row.state==="passed"&&parsed.tasks[i]?.agent==="teamagent-review"&&routeIssue(recordedRoutes(rec,parsed.tasks[i],row))))
        return {...summary(rec),state:"blocked"};
    }
    async function dispatchConflict(){
      if(adapter.prepare)await bounded(()=>adapter.prepare(rec?.leadRoute),Math.min(Date.now()+15000,rec?.deadline??Infinity),signal);
      if(parsed.requireDifferentReview){
        if(rec&&adapter.leadRoute!==rec.leadRoute)return "主控路由和原始派工不一致，本次未继续派单";
        if(adapter.leadTurnVerified!==true||!routeOK(adapter.leadRoute))return "主控路由证据不全，严格计划未派单";
      }
      if(typeof adapter.expectedRoute!=="function")return parsed.requireDifferentReview?"严格计划缺少预期路由，未派单。":"";
      const existing=new Map((rec?.rows||[]).map(row=>[row.id,row]));
      // A permanently failed branch cannot dispatch. Do not demand current
      // routing of that retired role to let an independent branch resume.
      const retired=new Set();
      for(const [id,r] of existing)if(r.state==="failed"||
        (r.state==="blocked"&&(r.childId||r.reason!=="前置任务未通过验收")))retired.add(id);
      const unavailable=t=>retired.has(t.id)||(retired.size>0&&
        [...allAncestors(parsed.tasks,t.dependsOn)].some(id=>retired.has(id)));
      for(const task of parsed.tasks){
        if(unavailable(task))continue;
        const prior=existing.get(task.id);
        const resuming=prior?.phase==="creating"&&["dispatching","running","uncertain"].includes(prior.state);
        if(!resuming&&prior&&prior.state!=="queued"&&prior.state!=="checking"&&
           !(prior.state==="blocked"&&!prior.childId&&prior.reason==="前置任务未通过验收"))continue;
        const route=adapter.expectedRoute(task);
        if(parsed.requireDifferentReview&&!routeOK(route))return "严格计划的岗位预期路由无效，未派单。";
        if(rec?.strictReview&&task.agent==="teamagent-review"&&(!route||!rec.leadRoute||rec.leadRoute===route))
          return "复核路由与原主控冲突或不全，保留此前回执。请更换复核岗位路由。";
        if(resuming&&(!prior.expectedRoute||prior.expectedRoute!==route))
          return "恢复时岗位路由与派工记录不符，本次未继续派单。";
        if(resuming&&adapter.expectedVariant&&prior.expectedVariant!==adapter.expectedVariant(task))
          return "恢复时思考档位与派工记录不符，请恢复原档位再继续。";
      }
      if(!parsed.requireDifferentReview)return "";
      const intended=t=>{
        const r=existing.get(t.id);
        if(r?.state==="passed")return r.route;
        // A check interrupted before create has no immutable route or child.
        // Inspect current choices for *all* unsent work before dispatch resumes.
        return r?.dispatchKey||r?.childId?r.expectedRoute:adapter.expectedRoute(t);
      };
      for(const task of parsed.tasks)if(task.agent==="teamagent-review"&&!unavailable(task)){
        const problem=routeIssue(reviewRoutes(parsed.tasks,task,adapter.leadRoute,intended(task),intended));
        if(problem)return problem+"。请在「我的模型」调整复核岗后重试，本次未派单。";
      }
      return "";
    }
    const restoring=!!rec;
    if(!rec){
      const problem=await dispatchConflict();ensure(!problem,problem);
      const context=declared?.context||adapter.taskContext||null;
      const confirmation=adapter.taskContext&&context?.messageID!==adapter.taskContext.messageID?adapter.taskContext:null;
      const sources=declared?.sources||pinSources(root,parsed);
      checkContextFiles(sources,parsed,context,confirmation);
      rec={version:2,protocol:LEDGER_PROTOCOL,session,context,confirmation,plan:parsed,sources,digest,state:"running",leadTurnVerified:adapter.leadTurnVerified===true,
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
    function claim(row,id){
      if(id===session||rec.rows.some(x=>x!==row&&x.childId===id)){
        Object.assign(row,{state:"failed",reason:"子会话编号冲突，未发送本项指令"});save();return false;
      }
      row.childId=id;row.dispatchHash=dispatchHash(rec,row);return true;
    }
    const emptyChildren=[];
    function release(row){
      if(!row.childId&&row.dispatchKey){
        rec.dispatches--;delete row.dispatchKey;delete row.messageID;delete row.phase;delete row.dispatchHash;
      }
    }
    // Only the adapter can certify that a failed read preceded any side effect.
    // A timeout / lost response stays uncertain and never enters this retry path.
    const probeFailed=(row,image=false,timedOut=false,child=false)=>{
      release(row);
      Object.assign(row,{state:"blocked",retryProbe:Date.now()<rec.deadline,reason:signal?.aborted?
        "本次已取消，未发送指令。仅重新运行原计划时核验。":timedOut?"提交前的查询超时，确认未发出指令。请在原会话重试。":image?
        "图像能力未声明或暂不可查，未发送指令。可在原会话重新核验。":child?
        "Kilo 未返回子会话权限，未发送指令。可在原会话重试，或在新会话使用原生 task。":"未发送指令，权限查询暂不可用。恢复后可在原会话重新核验。"});
      save();
    };
    if(restoring)for(const row of rec.rows)if(row.state==="blocked"&&row.retryProbe){
      if(row.childId){
        delete row.retryProbe;Object.assign(row,{phase:"creating",state:"dispatching",reason:""});
      }else{
        for(const k of Object.keys(row))if(k!=="id")delete row[k];
        row.state="queued";
      }
    }
    const policyChanged=row=>{
      Object.assign(row,{state:"blocked",reason:"岗位配置、授权或运行环境已变化或无法确认，未发送工作指令"});save();
    };
    const sandboxOn=row=>{
      release(row);
      Object.assign(row,{state:"blocked",reason:"主会话已启用 Kilo 沙箱，未发送指令。请在原会话核对任务并使用原生 task。"});save();
    };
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
        if(validSession(correlated)){if(!claim(row,correlated))continue;save()}
      }catch{}
      if(row.childId)try {result=await bounded(()=>adapter.lookup(row.childId,task,row.messageID,assignment(rec,task)),Date.now()+5000,signal)}catch{}
      if(row.phase==="creating" && result?.state==="empty" && row.childId){
        if(!signal?.aborted && Date.now()<rec.deadline){
          // The original create is now positively correlated. This remains a
          // first send even after its response missed the original item deadline.
          // A child ID must be written with phase=prompting before this scheduler can send any prompt.
          emptyChildren.push({row,task});
          continue;
        }
        if(signal?.aborted&&Date.now()<rec.deadline){probeFailed(row,false,true);continue}
        Object.assign(row,{state:"failed",reason:"已找回原子会话，任务时限已过且未发送工作指令"});
      }else outcome(row,task,result,rec,root);
      save();
    }
    if(restoring&&(emptyChildren.length||rec.rows.some(r=>r.state==="queued"||
       (r.state==="blocked"&&r.reason==="前置任务未通过验收"&&!r.childId)))){
      let conflict;
      try{conflict=await dispatchConflict()}catch(error){
        conflict=error?.code==="TEAMAGENT_SANDBOX_ON"?"本会话启用了 Kilo 沙箱，已停止派单。请核对现有回执并使用原生 task。":
          error?.code==="TEAMAGENT_SANDBOX_UNKNOWN"?"沙箱状态暂时无法确认，已保留回执。请在原会话重试。":
          "当前授权或岗位路由不可用于后续派单，已派回执保留。";
      }
      if(conflict){
        if(rec.dispatchHold!==conflict||rec.state!=="blocked"){rec.dispatchHold=conflict;rec.state="blocked";save()}
        return summary(rec);
      }
    }
    if(rec.dispatchHold){delete rec.dispatchHold;rec.state="running";save()}
    for(const {row,task} of emptyChildren){
      // Like a fresh dispatch, count only this item's own work after global checks.
      row.state="dispatching";
      row.deadline=Math.min(rec.deadline,Date.now()+(task.timeoutMs||parsed.timeoutMs));
      await promptOriginal(row,task,true);
    }
    for(const row of rec.rows)if(row.state==="blocked"&&row.reason==="前置任务未通过验收"&&!row.childId)
      Object.assign(row,{state:"queued",reason:""});
    async function promptOriginal(row,task,recovered=false){
      if(!linked(row)||row.phase!=="creating"||hasReceiptFields(row)){
        Object.assign(row,{state:"blocked",reason:"已有提交标记或直接回执，禁止重发，请核对原子会话"});save();return;
      }
      if(adapter.policyDigest&&(!row.policyDigest||row.policyDigest!==adapter.policyDigest(task))){
        policyChanged(row);return;
      }
      const ticket=assignment(rec,task),upstream=allAncestors(parsed.tasks,task.dependsOn);
      if(recovered&&adapter.preflight){
        let reason;
        try{reason=await bounded(()=>adapter.preflight(task,ticket),Math.min(row.deadline,rec.deadline),signal)}
        catch{
          if(Date.now()<rec.deadline){probeFailed(row,true,true);return}
          reason="恢复时岗位能力无法重新核验，未发送指令";
        }
        if(reason?.retryImage){probeFailed(row,true);return}
        if(reason){Object.assign(row,{state:"blocked",reason});save();return}
      }
      const open=()=>!signal?.aborted&&Date.now()<Math.min(row.deadline,rec.deadline)&&
        (row.state==="dispatching"||row.state==="running");
      const stillValid=()=>{
        if(!open())return false;
        try{
          confirmGates(rec,root,upstream);
          return [...upstream].every(id=>rows.get(id)?.state==="passed")&&
            ticket.required.every(name=>row.inputHashes?.[name]===hash(bytesAt(root,name)))&&open();
        }catch{return false}
      };
      const invalid=()=>{
        if((signal?.aborted||Date.now()>=row.deadline)&&Date.now()<rec.deadline){probeFailed(row,false,true);return}
        Object.assign(row,{state:"blocked",reason:open()?"前置任务或输入证据已失效，未发送工作指令":"任务已取消或超时，未发送工作指令"});save();
      };
      if(!stillValid()){invalid();return}
      // This is also the first send to an empty child recovered from a previous version.
      if(parsed.requireDifferentReview){
        const route=adapter.expectedRoute?adapter.expectedRoute(task):row.expectedRoute;
        const issue=task.agent==="teamagent-review"?routeIssue(recordedRoutes(rec,task,{route})):"";
        if(issue||!routeOK(route)||row.expectedRoute!==route){
          Object.assign(row,{state:"failed",reason:issue||"岗位路由已变或缺失，未发送工作指令"});save();return;
        }
      }
      // Save the child identity while the last permission checks are pending.
      // Only the synchronous callback just before SDK submission makes this
      // request uncertain on restart. A legacy adapter gets the conservative path.
      let submitted=false;
      const begin=()=>{
        if(submitted||!open())throw Error("dispatch closed");
        row.phase="prompting";row.state="running";
        if(expectsReceipt(rec,task)){
          row.requiresReceipt=true;
        }
        save();
        if(!open())throw Error("dispatch expired");
        submitted=true;
      };
      if(adapter.tracksSubmission)save();
      const capture=digest=>{
        if(!row.requiresReceipt)return;
        if(!submitted||row.state!=="running"||!open())throw Error("response expired");
        row.receiptDigest=digest;save();
      };
      try{
        if(!adapter.tracksSubmission)begin();
        const result=await bounded(()=>adapter.prompt(row.childId,task,row.messageID,ticket,stillValid,adapter.tracksSubmission?begin:undefined,capture),Math.min(row.deadline,rec.deadline),signal);
        if(result?.state==="unverified-child"){probeFailed(row,false,false,true);return}
        if(result?.state==="target-changed"){
          Object.assign(row,{state:"blocked",reason:"子会话归属已改变或已归档，未发送指令"});save();return;
        }
        if(result?.state==="probe-unavailable"){probeFailed(row);return}
        if(result?.state==="sandbox-on"){sandboxOn(row);return}
        if(result?.state==="image-probe"){probeFailed(row,true);return}
        if(result?.state==="image-unavailable"){
          Object.assign(row,{state:"blocked",reason:"当前岗位的图像输入能力已改变或不可核验，未发送工作指令"});save();return;
        }
        if(result?.state==="policy-changed"){policyChanged(row);return}
        if(result?.state==="invalidated"){invalid();return}
        outcome(row,task,result,rec,root);
      }catch{
        if(!submitted){
          // begin() did not return to the SDK caller. Only this live frame
          // can undo its own marker. A crash must leave it uncertain.
          row.phase="creating";delete row.requiresReceipt;
          probeFailed(row,false,true);return;
        }
        Object.assign(row,{state:"uncertain",reason:"指令提交后超时或中断；正在保留原子会话以核对回执"});
        try {await bounded(()=>adapter.abort(row.childId),Date.now()+2000)}catch{}
      }
      save();
    }
    async function execute(task,row){
      // Reserve the slot synchronously; any capability check happens before a child is created.
      row.deadline=Math.min(rec.deadline,Date.now()+(task.timeoutMs||parsed.timeoutMs));
      const ticket=assignment(rec,task);
      if(parsed.requireDifferentReview&&ticket.review&&adapter.expectedRoute){
        const problem=routeIssue(recordedRoutes(rec,task,{route:adapter.expectedRoute(task)}));
        if(problem){Object.assign(row,{state:"failed",reason:problem});save();return}
      }
      if(adapter.preflight){
        row.state="checking";save();
        let problem;
        try{problem=await bounded(()=>adapter.preflight(task,ticket),row.deadline,signal)}
        catch{
          if(Date.now()<rec.deadline){probeFailed(row,true,true);return}
          problem="岗位能力暂时无法核对，尚未创建子会话";
        }
        if(problem?.retryImage){probeFailed(row,true);return}
        if(problem){Object.assign(row,{state:"failed",reason:problem});save();return}
        if(signal?.aborted){probeFailed(row);return}
        if(Date.now()>=rec.deadline||rec.dispatches>=parsed.maxDispatches){Object.assign(row,{state:"blocked",reason:"派单前超时或预算用尽"});save();return}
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
      try{
        row.expectedRoute=adapter.expectedRoute?.(task)||"";
        row.expectedVariant=adapter.expectedVariant?.(task);
        if(adapter.policyDigest)row.policyDigest=adapter.policyDigest(task);
      }catch{policyChanged(row);return}
      if(!signal?.aborted&&Date.now()>=row.deadline&&Date.now()<rec.deadline){probeFailed(row,false,true);return}
      const dispatchKey=crypto.randomUUID();
      row.state="checking";save();
      let submitted=false;
      const active=()=>!signal?.aborted&&["checking","dispatching"].includes(row.state)&&
        Date.now()<Math.min(row.deadline,rec.deadline);
      const begin=()=>{
        if(submitted||!active()||rec.dispatches>=parsed.maxDispatches)throw Error("create closed");
        row.dispatchKey=dispatchKey;
        row.messageID="msg_"+Date.now().toString(16).padStart(12,"0")+crypto.randomBytes(12).toString("hex");
        row.dispatchHash=dispatchHash(rec,row);
        rec.dispatches++;row.state="dispatching";row.phase="creating";save();
        if(!active())throw Error("create expired");
        submitted=true;
      };
      try{
        if(!adapter.tracksSubmission)begin();
        const child=await bounded(()=>adapter.create(task,dispatchKey,active,adapter.tracksSubmission?begin:undefined),row.deadline,signal);
        if(child?.state==="probe-unavailable"){probeFailed(row);return}
        if(child?.state==="sandbox-on"){sandboxOn(row);return}
        if(child?.state==="policy-changed"){release(row);policyChanged(row);return}
        ensure(validSession(child),"子会话 ID 无效");
        if(!claim(row,child))return;
      }catch{
        if(!submitted){probeFailed(row,false,true);return}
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
        // A running preflight may release its reservation without asking Kilo to
        // create a child. Wait for that result before refusing the next task.
        if(active.size&&(active.size>=parsed.concurrency||
           rec.dispatches+rec.rows.filter(x=>x.state==="checking").length>=parsed.maxDispatches))break;
        if(signal?.aborted){probeFailed(r);continue}
        if(Date.now()>=rec.deadline || rec.dispatches>=parsed.maxDispatches){
          Object.assign(r,{state:"blocked",reason:Date.now()>=rec.deadline?"流程超时":"派单预算已用尽"});continue;
        }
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
module.exports={localName,imagePath,reviewVerdict,recordNativeChild,planSummary,registerNativePlan,registerIntent,runWorkflow,validatePlan,ledgerFile,readLedger,resumable,summary,bytesAt,validSession,MAX_PLAN};
