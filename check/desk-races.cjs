"use strict";
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

// Optional positional arguments let the same checks run against an unpacked older VSIX.
const extension = path.resolve(process.argv[2] || path.join(__dirname, "../extension"));
const output = path.resolve(process.argv[3] || path.join(__dirname, "../evidence/desk-races.json"));
const A = "ses_aaaaaaaaaaa11111111", B = "ses_bbbbbbbbbbb22222222";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
function gate(){
  let started, resume;
  const entered = new Promise(resolve => {started = resolve});
  const wait = new Promise(resolve => {resume = resolve});
  return {entered, resume, pause:() => {started(); return wait}};
}

async function fixture(root){
  await fs.mkdir(root);
  const name = "周报 [周五].txt", file = path.join(root, name), data = new Map();
  const info = [], warnings = [], opened = [], shown = [], counts = [];
  const hooks = {confirm:null, progress:null, open:null, pick:null};
  let rootId = A, watch = "", connected = true, sample = 0;
  const store = {
    keys:() => [...data.keys()],
    get:(k,fallback) => data.has(k) ? data.get(k) : fallback,
    update:async(k,v) => {if(v === undefined)data.delete(k); else data.set(k,v)}
  };
  const snapshot = () => connected ? {
    connection:"ready", watch, at:Date.now(), root:{id:rootId,state:"busy",title:rootId === A ? "甲" : "乙"},
    children:[], routes:{}, roots:[{id:A},{id:B}], sample:++sample
  } : null;
  const api = {
    Uri:{file:fsPath => ({scheme:"file",fsPath})}, ProgressLocation:{Window:1}, ViewColumn:{Active:1},
    workspace:{openTextDocument:async doc => {
      opened.push(doc.content);
      if(hooks.open){const h = hooks.open; hooks.open = null; await h()}
      return doc;
    }},
    window:{
      showQuickPick:async items => items[0],
      showOpenDialog:async() => {
        if(hooks.pick){const h = hooks.pick; hooks.pick = null; await h()}
        return [api.Uri.file(file)];
      },
      withProgress:async(_options,work) => {
        if(hooks.progress){const h = hooks.progress; hooks.progress = null; await h()}
        return work();
      },
      showWarningMessage:async(message,options) => {
        warnings.push({message,modal:!!options?.modal});
        if(options?.modal) return hooks.confirm ? hooks.confirm() : "更新基准";
      },
      showInformationMessage:async message => {info.push(message)},
      showTextDocument:async doc => {shown.push(doc.content)}
    }
  };
  const entry = {closed:false, panel:{webview:{postMessage:async m => {counts.push(m);return true}}},
    feed:{current:snapshot, select:id => {watch = id; rootId = id || A; desk.observe?.(snapshot())}}};
  const modulePath = require.resolve(path.join(extension,"session-desk.cjs")), original = Module._load;
  delete require.cache[modulePath];
  let factory;
  try{
    Module._load = function(name,...args){return name === "vscode" ? api : original.call(this,name,...args)};
    factory = require(modulePath).sessionDesk;
  }finally{Module._load = original}
  const desk = factory(root,store,entry,() => true);
  desk.observe?.(snapshot());
  return {
    desk,hooks,file,name,info,warnings,opened,shown,counts,store,
    action:(type,id=A) => desk.action({type,id}),
    connect:value => {connected = value; desk.observe?.(snapshot())},
    follow:id => {rootId = id; desk.observe?.(snapshot())},
    recordEntry:() => [...data.entries()].find(([,v]) => v?.path === name),
    documentIds:docs => docs.map(content => content.includes(A) ? A : content.includes(B) ? B : "unknown"),
    seed:async() => {await fs.writeFile(file,"version 1"); await desk.action({type:"files",id:A})}
  };
}

const checks = {
  async autosave_before_confirmation(x,observed){
    await x.seed();
    await fs.writeFile(x.file,"version 2");
    x.hooks.confirm = async() => {await fs.writeFile(x.file,"version 3");return "更新基准"};
    await x.action("files");
    observed.retained = x.recordEntry()[1].sha256;
    observed.retryFeedback = x.warnings.some(w => !w.modal && w.message.includes(x.name) && /重新|重试/.test(w.message));
    x.hooks.confirm = null;
    await x.action("files");
    observed.afterRetry = x.recordEntry()[1].sha256;
    await fs.writeFile(x.file,"version 4");
    x.hooks.confirm = async() => {await fs.unlink(x.file);return "更新基准"};
    await x.action("files");
    observed.afterRemoval = x.recordEntry()[1].sha256;
    assert.equal(observed.retained,digest("version 1"));
    assert.equal(observed.retryFeedback,true);
    assert.equal(observed.afterRetry,digest("version 3"));
    assert.equal(observed.afterRemoval,digest("version 3"));
  },
  async baseline_replaced_while_confirming(x,observed){
    await x.seed();
    await fs.writeFile(x.file,"version 2");
    const [key,prior] = x.recordEntry(), other = {...prior,sha256:digest("other window"),registered:prior.registered + 1};
    x.hooks.confirm = async() => {await x.store.update(key,other);return "更新基准"};
    await x.action("files");
    observed.retained = x.recordEntry()[1].sha256;
    observed.retryFeedback = x.warnings.some(w => !w.modal && /重新|重试/.test(w.message));
    const hold = gate();x.hooks.progress = hold.pause;
    const drafting = x.action("handoff");await hold.entered;
    try{await x.store.update(key,{...other,registered:other.registered + 1})}
    finally{hold.resume();await drafting}
    observed.draftsAfterConcurrentRegistration = x.shown.length;
    assert.equal(observed.retained,other.sha256);
    assert.equal(observed.retryFeedback,true);
    assert.equal(observed.draftsAfterConcurrentRegistration,0);
  },
  async baseline_removed_while_confirming(x,observed){
    await x.seed();
    await fs.writeFile(x.file,"version 2");
    const [key] = x.recordEntry();
    x.hooks.confirm = async() => {await x.store.update(key,undefined);return "更新基准"};
    await x.action("files");
    observed.registered = x.desk.count(A);
    assert.equal(observed.registered,0);
  },
  async switch_allows_new_target_and_discards_old_draft(x,observed){
    const hold = gate();x.hooks.progress = hold.pause;
    const first = x.action("handoff");await hold.entered;
    try{await x.action("pin",B);await x.action("handoff",B)}
    finally{hold.resume();await first}
    observed.shown = x.documentIds(x.shown);
    const sameTarget = gate();x.hooks.progress = sameTarget.pause;
    const next = x.action("handoff",B);await sameTarget.entered;
    x.follow(B);x.follow(B);sameTarget.resume();await next;
    observed.afterNormalHeartbeats = x.documentIds(x.shown.slice(observed.shown.length));
    assert.deepEqual(observed.shown,[B]);
    assert.deepEqual(observed.afterNormalHeartbeats,[B]);
  },
  async switch_during_document_creation(x,observed){
    const hold = gate();x.hooks.open = hold.pause;
    const first = x.action("handoff");await hold.entered;
    try{await x.action("pin",B);await x.action("handoff",B)}
    finally{hold.resume();await first}
    observed.shown = x.documentIds(x.shown);
    assert.deepEqual(observed.shown,[B]);
  },
  async disconnect_cancels_pending_draft(x,observed){
    const hold = gate();x.hooks.progress = hold.pause;
    const first = x.action("handoff");await hold.entered;
    x.connect(false);hold.resume();await first;
    observed.shown = x.documentIds(x.shown);
    assert.deepEqual(observed.shown,[]);
  },
  async reconnect_or_automatic_round_trip_needs_fresh_request(x,observed){
    for(const change of ["reconnect","auto_follow"]){
      const start = x.shown.length, hold = gate();x.hooks.progress = hold.pause;
      const first = x.action("handoff");await hold.entered;
      try{
        if(change === "reconnect"){x.connect(false);x.connect(true)}
        else{x.follow(B);x.follow(A)}
        await x.action("handoff");
        observed[change+"ShownBeforeOldCompletes"] = x.documentIds(x.shown.slice(start));
      }finally{hold.resume();await first}
      observed[change+"Total"] = x.shown.length-start;
    }
    for(const change of ["reconnect","auto_follow"]){
      assert.deepEqual(observed[change+"ShownBeforeOldCompletes"],[A]);
      assert.equal(observed[change+"Total"],1);
    }
  },
  async prompt_open_when_switching_keeps_session_records_separate(x,observed){
    await fs.writeFile(x.file,"shared file");
    const hold = gate();x.hooks.pick = hold.pause;
    const first = x.action("files");await hold.entered;
    try{await x.action("pin",B);await x.action("files",B)}
    finally{hold.resume();await first}
    observed.countA = x.desk.count(A);observed.countB = x.desk.count(B);
    assert.equal(observed.countA,0);assert.equal(observed.countB,1);
  },
  async duplicate_clicks_give_feedback_and_show_once(x,observed){
    const hold = gate();x.hooks.progress = hold.pause;
    const first = x.action("handoff");await hold.entered;
    try{await x.action("handoff")}
    finally{hold.resume();await first}
    observed.feedback = [...x.info,...x.warnings.map(w => w.message)];
    observed.shown = x.documentIds(x.shown);
    assert.deepEqual(observed.shown,[A]);assert(observed.feedback.some(m => /正在|进行中/.test(m)));
  },
  async same_title_has_role_and_full_child_id(_x,observed){
    const {handoff} = require(path.join(extension,"handoff.cjs"));
    const children = ["failed","busy","finished"].map((state,i) => ({
      title:"合并周报",state,id:"ses_shared_prefix_"+i+"_shared_suffix",agent:i === 0 ? "teamagent-web" : "teamagent-api"
    }));
    const draft = handoff({root:{id:A,state:"busy"},at:Date.now(),children},[]);
    const lines = draft.split("\n").filter(line => line.includes("合并周报"));
    observed.rows = children.map(child => lines.some(line => line.includes(child.id) && line.includes(child.agent)));
    assert.deepEqual(observed.rows,[true,true,true]);
  }
};

(async() => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"teamagent-desk-races-"));
  const results = [];
  try{
    for(const [name,test] of Object.entries(checks)){
      const x = await fixture(path.join(dir,name)), observed = {};
      let timeout;
      try{
        const deadline = new Promise((_,reject) => {timeout = setTimeout(() => reject(Error("editor action did not complete")),8000)});
        await Promise.race([test(x,observed),deadline]);
        results.push({name,status:"PASS",observed});
      }
      catch(e){results.push({name,status:"FAIL",observed,error:e.message})}
      finally{clearTimeout(timeout)}
    }
  }finally{
    const scratch = await fs.realpath(dir), parent = await fs.realpath(os.tmpdir());
    if(path.dirname(scratch) !== parent || !path.basename(scratch).startsWith("teamagent-desk-races-"))throw Error("unexpected scratch directory");
    await fs.rm(scratch,{recursive:true,force:true});
  }
  const subjects = {};
  for(const file of ["session-desk.cjs","handoff.cjs"])subjects[file] = digest(await fs.readFile(path.join(extension,file)));
  const passed = results.filter(r => r.status === "PASS").length;
  await fs.mkdir(path.dirname(output),{recursive:true});
  const harness = digest(await fs.readFile(__filename));
  await fs.writeFile(output,JSON.stringify({node:process.version,subject:"real temporary files; simulated VS Code and workspace Memento",harness,subjects,passed,total:results.length,results},null,2)+"\n");
  console.log(passed+"/"+results.length+" desk checks passed. "+output);
  if(passed !== results.length)process.exitCode = 1;
})().catch(error => {console.error(error);process.exitCode = 1});
