"use strict";
const vscode = require("vscode");
const path = require("node:path");
const {createHash} = require("node:crypto");
const {inside,fingerprint,verify,handoff,fileStates} = require("./handoff.cjs");

const digest = value => createHash("sha256").update(value).digest("hex");
const cleanKey = value => process.platform === "win32" ? value.toLowerCase() : value;
const valid = id => typeof id === "string" && /^ses_[\w-]{8,120}$/.test(id);
function sameRecord(a,b){
  return a?.path === b?.path && a?.sha256 === b?.sha256 &&
    a?.bytes === b?.bytes && a?.registered === b?.registered;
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

  async function draft(id,current){
    const baseline = records(id);
    const findings = await vscode.window.withProgress({location:vscode.ProgressLocation.Window,title:"正在复核本会话交付文件"},
      () => verify(root,baseline));
    function checked(){
      const snapshot = current();
      if(!snapshot)return null;
      const now = records(id);
      if(now.length === baseline.length && now.every((r,i) => sameRecord(r,baseline[i])))return snapshot;
      void vscode.window.showWarningMessage("文件登记在复核期间已更改。请重新生成该会话的交接单。");
      return null;
    }
    const snapshot = checked();
    if(!snapshot)return;
    const doc = await vscode.workspace.openTextDocument({language:"markdown",content:handoff(snapshot,findings)});
    if(checked())await vscode.window.showTextDocument(doc,{viewColumn:vscode.ViewColumn.Active,preview:false});
  }

  async function action(msg){
    if(msg.type === "pin"){await pin(msg.id);return}
    const {type,id} = msg;
    if(!valid(id) || !["files","handoff"].includes(type) || entry.closed || !trusted())return;
    const snapshot = active(id);
    if(!snapshot){
      void vscode.window.showInformationMessage("所选会话的实时状态已变化，请等待连接后重试。");
      return;
    }
    if(observedTarget === undefined)observe(snapshot);
    const key = type+"."+id;
    if(pending.has(key)){
      const task = type === "handoff" ? "生成交接单" : "处理交付文件";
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
      }else await draft(id,current);
    }finally{
      if(pending.get(key) === token)pending.delete(key);
    }
  }
  return {action,count,observe,selection:() => selected};
}
module.exports = {sessionDesk};
