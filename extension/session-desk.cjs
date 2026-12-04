"use strict";
const vscode = require("vscode");
const path = require("node:path");
const fs = require("node:fs/promises");
const {COPYFILE_EXCL} = require("node:fs").constants;
const {createHash,randomUUID} = require("node:crypto");
const {inside,fingerprint,verify,handoff,fileStates,workflowFiles} = require("./handoff.cjs");

const digest = value => createHash("sha256").update(value).digest("hex");
const cleanKey = value => process.platform === "win32" ? value.toLowerCase() : value;
const valid = id => typeof id === "string" && /^ses_[\w-]{8,120}$/.test(id);
function sameRecord(a,b){
  return a?.path === b?.path && a?.sha256 === b?.sha256 &&
    a?.bytes === b?.bytes && a?.registered === b?.registered;
}
function decisionFields(value){
  if(!value || !["user","model"].includes(value.source))return null;
  const note={source:value.source};
  for(const [key,limit] of [["decision",500],["reason",1000],["evidence",1000],["next",1000]]){
    if(typeof value[key]!=="string" || value[key].length>limit)return null;
    note[key]=value[key].replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g," ").trim();
    if(key!=="evidence"&&!note[key])return null;
  }
  return note;
}
async function writeNewMarkdown(destination,content,current){
  const staging=path.join(path.dirname(destination),".teamagent-"+randomUUID()+".tmp");
  const handle=await fs.open(staging,"wx",0o600);
  try{
    try{await handle.writeFile(content,"utf8")}finally{await handle.close()}
    if(!current())return false;
    try{await fs.link(staging,destination)}
    catch(error){
      if(!["ENOTSUP","EOPNOTSUPP","ENOSYS","EPERM"].includes(error.code))throw error;
      await fs.copyFile(staging,destination,COPYFILE_EXCL);
    }
    return true;
  }finally{await fs.unlink(staging)}
}

function sessionDesk(root,store,entry,trusted){
  const namespace = "teamagent.v2."+digest(cleanKey(root))+".";
  const pinKey = namespace+"pin";
  let selected = store.get(pinKey,"");
  if(!valid(selected))selected = "";
  let pinWrite = Promise.resolve(), observedTarget;
  const pending = new Map();
  const prefix = id => namespace+id+".file.";
  const fileKey = (id,p) => prefix(id)+digest(cleanKey(p));
  const records = id => store.keys().filter(k => k.startsWith(prefix(id))).map(k => store.get(k))
    .filter(r => r && typeof r.path === "string" && /^[0-9a-f]{64}$/.test(r.sha256)).sort((a,b) => a.path.localeCompare(b.path));
  const count = id => records(id).length;
  const notePrefix=id=>namespace+id+".decision.";
  function notes(id){
    const rows=[];
    for(const key of store.keys().filter(k=>k.startsWith(notePrefix(id))).sort()){
      const saved=store.get(key), fields=decisionFields(saved);
      if(fields&&Number.isSafeInteger(saved.created)&&saved.created>0&&saved.created<=8640000000000000)rows.push({...fields,created:saved.created});
    }
    return rows.sort((a,b)=>a.created-b.created);
  }

  function targetOf(s){
    return s?.connection === "ready" && s.watch === selected && valid(s.root?.id) &&
      (!selected || selected === s.root.id) ? s.root.id : "";
  }
  function observe(snapshot){
    const target = targetOf(snapshot);
    if(target !== observedTarget)pending.clear();
    observedTarget = target;
  }
  function active(id){
    const s = entry.feed?.current();
    return !entry.closed && trusted() && targetOf(s) === id &&
      (observedTarget === undefined || observedTarget === id) ? s : null;
  }
  async function pin(id){
    if(entry.closed || !entry.feed || !trusted() || (id !== "" && !valid(id)) || id === selected)return;
    pending.clear();
    observedTarget = undefined;
    selected = id;
    entry.feed.select(id);
    const writing = pinWrite.then(() => store.update(pinKey,id || undefined));
    pinWrite = writing.catch(() => {});
    await writing;
  }

  async function register(id,current){
    const previous = records(id), failures = [];
    let written = 0;
    function report(){
      if(!current())return;
      if(failures.length)void vscode.window.showWarningMessage("本次已写入 "+written+" 项。"+failures.join("、")+"。请核对后重新选择文件。");
      else void vscode.window.showInformationMessage("本会话已登记 "+count(id)+" 份文件。生成交接单时会重新核对。");
    }
    if(previous.length){
      const actions = [{label:"登记或更新文件",action:"add"},{label:"移除登记",action:"remove"}];
      const choice = await vscode.window.showQuickPick(actions,{title:"本会话的 "+previous.length+" 份交付文件"});
      if(!choice || !current())return;
      if(choice.action === "remove"){
        const items = previous.map(record => ({label:record.path,record}));
        const chosen = await vscode.window.showQuickPick(items,{title:"选择要移除登记的文件",canPickMany:true});
        for(const item of chosen || []){
          if(!current())return;
          const key = fileKey(id,item.label);
          if(!sameRecord(store.get(key),item.record)){failures.push(item.label+"（登记基准已更改）");continue}
          await store.update(key,undefined);
          written++;
        }
        if(failures.length)report();
        return;
      }
    }
    const files = await vscode.window.showOpenDialog({title:"登记这项任务交付的文件",openLabel:"登记文件",
      defaultUri:vscode.Uri.file(root),canSelectFiles:true,canSelectFolders:false,canSelectMany:true});
    if(!files?.length || !current())return;
    const changes = [];
    const progress = (title,fn) => vscode.window.withProgress({location:vscode.ProgressLocation.Window,title},fn);
    await progress("正在读取所选文件的 SHA-256",async() => {
      for(const uri of files){
        if(!current())return;
        if(uri.scheme !== "file" || !inside(root,uri.fsPath)){failures.push(path.basename(uri.fsPath)+"（超出项目范围）");continue}
        const relative = path.relative(root,uri.fsPath).split(path.sep).join("/");
        const key = fileKey(id,relative), before = store.get(key);
        const file = await fingerprint(root,relative);
        if(!current())return;
        if(file.state !== "read"){failures.push(relative+"（"+(fileStates[file.state] || "暂不可读")+"）");continue}
        if(!sameRecord(before,store.get(key))){failures.push(relative+"（登记基准已更改）");continue}
        const candidate = {path:relative,sha256:file.sha256,bytes:file.bytes};
        if(before){
          if(before.sha256 !== candidate.sha256)changes.push({key,before:{...before},candidate});
        }else{
          await store.update(key,{...candidate,registered:Date.now()});
          written++;
        }
      }
    });
    if(!current())return;
    if(changes.length){
      const detail = changes.map(({before,candidate}) => [
        candidate.path, "登记 SHA-256  "+before.sha256, "新 SHA-256  "+candidate.sha256
      ].join("\n")).join("\n\n");
      const answer = await vscode.window.showWarningMessage("这些文件与登记版本不同。将所列版本作为新的复核基准？",
        {modal:true,detail},"更新基准");
      if(!current())return;
      if(answer === "更新基准")await progress("正在核对确认的文件版本",async() => {
        for(const {key,before,candidate} of changes){
          if(!current())return;
          const file = await fingerprint(root,candidate.path);
          if(!current())return;
          if(!sameRecord(before,store.get(key))){failures.push(candidate.path+"（确认期间登记基准已更改）");continue}
          if(file.state !== "read" || file.sha256 !== candidate.sha256){
            failures.push(candidate.path+"（确认期间"+(file.state === "read" ? "文件已变更" : fileStates[file.state] || "暂不可读")+"）");
            continue;
          }
          await store.update(key,{...candidate,registered:Date.now()});
          written++;
        }
      });
    }
    report();
  }

  async function saveDecision(id,raw,current){
    const note=decisionFields(raw);
    if(!note){void vscode.window.showWarningMessage("请填写决定、原因和下一步，并核对文字长度。");return false}
    const human=note.source==="user", title=current()?.root.title||id;
    const submit=human?"确认决定":"保存为待确认建议";
    const message=human?"确认将这条决定登记到「"+title+"」？":"将这条模型建议登记到「"+title+"」，供用户复核？";
    const detail=[note.decision,"原因："+note.reason,"依据："+(note.evidence||"尚未提供"),"下一步："+note.next].join("\n");
    const accepted=await vscode.window.showInformationMessage(message,{modal:true,detail},submit);
    if(accepted!==submit||!current())return false;
    await store.update(notePrefix(id)+randomUUID(),{...note,created:Date.now()});
    if(current())void vscode.window.showInformationMessage(human?"已登记用户决定，生成该会话的交接单时可查看。":"已登记为待确认的模型建议。");
    return true;
  }
  async function exportCopy(id,current){
    const time=new Date().toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z");
    const uri=await vscode.window.showSaveDialog({title:"将本次交接导出为新文件",saveLabel:"导出 Markdown",
      defaultUri:vscode.Uri.file(path.join(root,"交接单-"+id.slice(-12)+"-"+time+".md")),filters:{Markdown:["md"]}});
    if(!uri||!current())return;
    if(uri.scheme!=="file"){void vscode.window.showWarningMessage("请选择本机 Markdown 的保存位置。");return}
    return uri.fsPath;
  }
  async function draft(id,current,exportToFile){
    const destination=exportToFile?await exportCopy(id,current):null;
    if(exportToFile&&!destination)return;
    const baseline = records(id);
    const recorded=notes(id);
    const initial=current(), flowId=initial?.workflow?.id, receipts=workflowFiles(initial?.workflow);
    const findings = await vscode.window.withProgress({location:vscode.ProgressLocation.Window,title:"正在复核本会话交付文件"},
      () => verify(root,[...baseline,...receipts]));
    function checked(){
      const snapshot = current();
      if(!snapshot)return null;
      const now = records(id);
      if(now.length!==baseline.length||!now.every((r,i)=>sameRecord(r,baseline[i]))){
        void vscode.window.showWarningMessage("文件登记在复核期间已更改。请重新生成该会话的交接单。");return null;
      }
      if(JSON.stringify(notes(id))!==JSON.stringify(recorded)||snapshot.workflow?.id!==flowId||
        JSON.stringify(workflowFiles(snapshot.workflow))!==JSON.stringify(receipts)){
        void vscode.window.showWarningMessage("决定或工作流证据在复核期间已更新。请重新生成该会话的交接单。");return null;
      }
      return snapshot;
    }
    const snapshot = checked();
    if(!snapshot)return;
    const content=handoff(snapshot,findings.slice(0,baseline.length),recorded,findings.slice(baseline.length));
    if(destination){
      try{if(!await writeNewMarkdown(destination,content,checked))return}
      catch(error){
        if(error.code!=="EEXIST")throw error;
        if(current())void vscode.window.showWarningMessage("该文件名已存在。请用新的文件名导出，或打开交接草稿继续编辑。");
        return;
      }
      if(current())void vscode.window.showInformationMessage("交接单已导出到 "+destination);
      return;
    }
    const doc = await vscode.workspace.openTextDocument({language:"markdown",content});
    if(checked())await vscode.window.showTextDocument(doc,{viewColumn:vscode.ViewColumn.Active,preview:false});
  }

  async function action(msg){
    if(msg.type === "pin"){await pin(msg.id);return}
    const {type,id} = msg;
    if(!valid(id) || !["files","handoff","decision"].includes(type) || entry.closed || !trusted())return;
    const snapshot = active(id);
    if(!snapshot){
      void vscode.window.showInformationMessage("所选会话的实时状态已变化，请等待连接后重试。");
      return;
    }
    if(observedTarget === undefined)observe(snapshot);
    const key = type+"."+id;
    if(pending.has(key)){
      const task = {handoff:"生成交接单",files:"处理交付文件",decision:"登记决定"}[type];
      void vscode.window.showInformationMessage("「"+(snapshot.root.title || id)+"」正在"+task+"。");
      return;
    }
    const token = Symbol();
    pending.set(key,token);
    const current = () => pending.get(key) === token ? active(id) : null;
    try{
      if(type === "files"){
        await register(id,current);
        if(current())await entry.panel.webview.postMessage({type:"file-count",id,count:count(id)});
      }else if(type==="decision"){
        let saved=false;
        try{saved=await saveDecision(id,msg.record,current)}
        finally{if(current())await entry.panel.webview.postMessage({type:"decision-result",id,saved})}
      }else await draft(id,current,msg.export===true);
    }finally{
      if(pending.get(key) === token)pending.delete(key);
    }
  }
  return {action,count,observe,selection:() => selected};
}
module.exports = {sessionDesk};
