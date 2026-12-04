"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");

const labels = {
  busy: "执行中", retry: "重试中", approval: "等待批准", question: "等待答复",
  failed: "报错", finished: "本轮已结束", incomplete: "待核对", waiting: "等待中"
};
const fileStates = {same: "与登记版本一致", changed: "已变更", missing: "文件缺失", outside: "超出项目范围", unstable: "读取时发生变化", unreadable: "暂不可读"};
function inside(root, target) {
  const rel = path.relative(root, target);
  return !!rel && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}
async function fingerprint(project, relative) {
  if (typeof relative !== "string" || !relative || path.isAbsolute(relative)) return {state:"outside"};
  const root = await fs.realpath(project);
  const file = path.resolve(root, relative);
  if (!inside(root, file)) return {state:"outside"};
  let handle;
  try {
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
  const findings=[];
  for (const record of records) {
    const current=await fingerprint(project,record.path);
    const state=current.state==="read" ? (current.sha256===record.sha256 ? "same" : "changed") : current.state;
    findings.push({path:record.path, state, baseline:record.sha256, sha256:current.sha256, bytes:current.bytes, registered:record.registered});
  }
  return findings;
}
const text=value=>String(value||"").replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g," ").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/[\\\x60*_[\]()#!|~]/g,"\\$&");
function handoff(snapshot, findings) {
  const lead=snapshot.root, members=snapshot.children;
  const needs=new Set(["failed","approval","question","retry","incomplete"]);
  const value=r=>labels[r.state]||"状态未知";
  const open=[lead,...members].filter(r=>needs.has(r.state));
  const instructions = {approval:"回原会话核对请求后批准或拒绝",question:"回原会话补答问题",failed:"查看报错和已有产物，确认副作用后再决定是否补跑",retry:"等待本轮重试结果",incomplete:"对照约定的通过条件补验"};
  const pending=members.filter(r=>!needs.has(r.state)&&r.state!=="finished");
  const end=members.filter(r=>r.state==="finished");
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
    "会话 "+sessionID(lead.id)+"  ","状态采样（本机时间） "+stamp(snapshot.at)+"  ","主控 "+value(lead)+"。共 "+members.length+" 个子会话，本轮已结束 "+end.length+" 个。","",
    "## 接手先看","",
    ...(open.length?open.map(r=>"- "+value(r)+" · "+task(r)+"。"+instructions[r.state]) : ["采样时未观察到待批准、待答复、报错或重试。"]),
    ...pending.map(r=>"- "+value(r)+" · "+task(r)),"",
    "## 已结束的子任务","",
    ...(end.length?end.map(r=>"- "+task(r)):["暂无已结束子任务。"]),"",
    "## 文件复核","",
    ...(findings.length?findings.flatMap(f=>{
      const out=["- "+text(f.path)+" · "+fileStates[f.state]];
      if(f.sha256)out.push("  - 本次 SHA-256  "+f.sha256+"（"+f.bytes+" 字节）");
      if(f.state!=="same")out.push("  - 登记 SHA-256  "+f.baseline);
      return out;
    }):["本会话尚未登记交付文件。"]),
    "","本次核对文件字节。业务数据、验收测试与版式仍需对应证据。","",
    "## 需要时补充业务背景","","- 已确认的业务决定及依据：","- 下一步及通过条件：",""
  ];
  return rows.join("\n");
}
module.exports={fingerprint,verify,handoff,inside,fileStates};
