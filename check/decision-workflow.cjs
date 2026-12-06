"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
const assert=require("node:assert/strict");
const crypto=require("node:crypto"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path"),Module=require("node:module");

const extension=lab.source(process.argv[2]||path.join(__dirname,"../extension"));
const output=process.argv[3]?lab.exportTo(process.argv[3],true):lab.evidence();
const A="ses_decision_AAAAAAAA",B="ses_decision_BBBBBBBB";
const hash=data=>crypto.createHash("sha256").update(data).digest("hex");
function deferred(){let release,enter;const wait=new Promise(r=>release=r),entered=new Promise(r=>enter=r);return {entered,release,pause:()=>{enter();return wait}}}

(async()=>{
 const dir=lab.scratch("teamagent-decision-check-");
 const root=path.join(dir,"项目甲"),other=path.join(dir,"项目乙");
 await fs.mkdir(root);await fs.mkdir(other);await fs.mkdir(output,{recursive:true});
 const filename="核验单.csv",bytes="项目,证据\n轮班,6\n",digest=hash(bytes);
 await fs.writeFile(path.join(root,filename),bytes);
 const received=[],shown=[],warnings=[],modals=[],info=[],map=new Map();
 let confirm=true,confirmHook=null,progressHook=null,saveHook=null,chosenFile=null;
 const api={Uri:{file:fsPath=>({scheme:"file",fsPath})},ProgressLocation:{Window:1},ViewColumn:{Active:1},window:{
   showInformationMessage:async(message,opts,button)=>{
     if(opts?.modal){modals.push({message,detail:opts.detail});if(confirmHook)await confirmHook();return confirm?button:undefined}
     info.push(message);
   },
   showWarningMessage:async message=>warnings.push(message),
   showSaveDialog:async()=>{if(saveHook)await saveHook();return chosenFile?api.Uri.file(chosenFile):undefined},
   withProgress:async(_opts,work)=>{if(progressHook){const hold=progressHook;progressHook=null;await hold()}return work()},
   showTextDocument:async doc=>shown.push(doc.content)
 },workspace:{openTextDocument:async opts=>opts}};
 const original=Module._load;let sessionDesk;
 try{Module._load=function(name,...rest){return name==="vscode"?api:original.call(this,name,...rest)};
     ({sessionDesk}=require(path.join(extension,"session-desk.cjs")))}
 finally{Module._load=original}
 const {handoff}=require(path.join(extension,"handoff.cjs"));
 const store={get:(k,d)=>map.has(k)?map.get(k):d,keys:()=>[...map.keys()],update:async(k,value)=>map.set(k,value)};
 const report={subject:"Windows temporary projects and real local file hashes; simulated VS Code and Kilo snapshots",checks:{}};
 const children=[
   {id:"ses_child_same_0001",parent:A,role:"api",title:"汇总",state:"finished",ended:23},
   {id:"ses_child_same_0001",parent:A,role:"api",title:"汇总",state:"busy",ended:0},
   {id:"ses_child_same_0002",parent:A,role:"review",title:"复核",state:"failed",ended:25}];
 const workflow={id:"release-verification",state:"blocked",concurrency:2,maxDispatches:4,dispatches:2,tasks:[
   {id:"汇总",state:"passed",childId:children[0].id,reason:"四列均满足清单规则",evidence:[{path:filename,sha256:digest,rule:"sha256"}]},
   {id:"复核",state:"failed",childId:children[2].id,reason:"缺第 4 周的签收记录",evidence:[{path:"../临时旁件.txt",sha256:digest}]},
   {id:"签收",state:"blocked",reason:"等待复核通过"},{id:"归档",state:"queued",reason:"等待签收"}]};
 const compat={status:"limited",kiloVersion:"7.8.32",protocol:3,missingMethods:["session.status"],unknownStates:["paused-test"]};
 const snap=(id=A,patch={})=>({connection:"ready",watch:"",root:{id,title:"交班样例",state:"finished"},at:Date.now(),children:[],routes:{},...patch});
 function surface(project){
   let live=snap(),desk;
   const feed={current:()=>live,select:id=>{live=snap(id||A,{watch:id})}};
   desk=sessionDesk(project,store,{feed,panel:{webview:{postMessage:async result=>{received.push(result);return true}}}},()=>true);
   const publish=s=>{live=s;desk.observe(s)};
   return {publish,act:(type,id,record)=>desk.action({type,id,record}),export:id=>desk.action({type:"handoff",id,export:true})};
 }
 const x=surface(root);
 const refreshed=()=>snap(A,{workflow,children,compatibility:compat,messageBody:"SYNTHETIC-TRANSCRIPT-FIELD"});
 x.publish(refreshed());
 const user={source:"user",decision:"只采用签收清单",reason:"会议确认了统计范围",evidence:"周五会议记录第 2 项",next:"补齐第 4 周签收后再归档"};
 const model={source:"model",decision:"建议分两批归档",reason:"复核时间较长",evidence:"",next:"等负责人确认批次"};
 await x.act("decision",A,user);await x.act("decision",A,model);
 assert.equal(modals.length,2);assert(received.filter(v=>v.type==="decision-result"&&v.saved).length===2);
 await x.act("handoff",A);
 const example=shown.at(-1),userBlock=example.split("## 用户确认的决定")[1].split("## 模型建议")[0];
 const modelBlock=example.split("## 模型建议")[1].split("## 机器验收")[0];
 assert(userBlock.includes(user.decision)&&userBlock.includes(user.reason)&&userBlock.includes(user.evidence)&&userBlock.includes(user.next)&&!userBlock.includes(model.decision));
 assert(modelBlock.includes(model.decision)&&modelBlock.includes("尚未提供")&&!modelBlock.includes(user.decision));
 assert(!example.includes("SYNTHETIC-TRANSCRIPT-FIELD"));
 assert(example.includes("计划 4 · 实派 2 · 已结束 2 · 失败 1")&&example.includes("已结束包含失败"));
 assert(example.includes("缺第 4 周的签收记录")&&example.includes("本次复核一致")&&example.includes(digest));
 assert(!example.includes("临时旁件")&&example.includes("缺少有效的项目相对路径"));
 assert(example.includes("7.8.32")&&example.includes("session.status")&&example.includes("paused-test"));
 await fs.writeFile(path.join(output,"decision-handoff-example.md"),example);
 chosenFile=path.join(root,"已导出的交接单.md");
 await x.export(A);assert.match(await fs.readFile(chosenFile,"utf8"),/只采用签收清单/);
 await fs.writeFile(chosenFile,"请保留已有文件");await x.export(A);
 assert.equal(await fs.readFile(chosenFile,"utf8"),"请保留已有文件");
 assert(!(await fs.readdir(root)).some(name=>name.startsWith(".teamagent-")));
 chosenFile=path.join(root,"失效会话不落盘.md");const picker=deferred();saveHook=picker.pause;
 const interrupted=x.export(A);await picker.entered;x.publish(snap(B));picker.release();await interrupted;
 await assert.rejects(fs.stat(chosenFile),e=>e.code==="ENOENT");saveHook=null;chosenFile=null;x.publish(refreshed());
 await x.export(A);
 report.checks.directMarkdownExportPreservesExistingAndCancelsAfterSessionSwitch=true;
 report.checks.decisionAndSuggestionSeparateNativeConfirmation=true;report.checks.onlyStructuredFieldsAndManualText=true;
 report.checks.workflowGateReasonAndIndependentFileHash=true;report.checks.unsafeEvidenceExcluded=true;report.checks.sdkLimitAndVersion=true;
 report.checks.countsFromPlanAndActualDistinctChildren={planned:4,dispatched:2,ended:2,failed:1};
 await fs.writeFile(path.join(root,filename),"已另存新版本");
 await x.act("handoff",A);assert(shown.at(-1).includes("已变更")&&shown.at(-1).includes(hash("已另存新版本")));
 await fs.unlink(path.join(root,filename));await x.act("handoff",A);assert(shown.at(-1).includes("文件缺失"));
 report.checks.changedAndMissingFileDoNotBecomeVerified=true;
 const y=surface(other);y.publish(refreshed());await y.act("handoff",A);assert(!shown.at(-1).includes(user.decision));
 const reopened=surface(root);reopened.publish(refreshed());await reopened.act("handoff",A);assert(shown.at(-1).includes(user.decision));
 x.publish(snap(B));await x.act("handoff",B);assert(!shown.at(-1).includes(user.decision));
 x.publish(refreshed());const hold=deferred();confirmHook=hold.pause;const writing=x.act("decision",A,{...user,decision:"不应落入任何会话"});await hold.entered;
 x.publish(snap(B));hold.release();await writing;confirmHook=null;
 confirm=false;await x.act("decision",B,{...user,decision:"取消登记"});confirm=true;
 await x.act("decision",B,{...user,source:"machine",decision:"错误来源"});
 assert(![...map.values()].some(v=>["不应落入任何会话","取消登记","错误来源"].includes(v.decision)));
 report.checks.workspaceAndSessionIsolatedAcrossReopen=true;report.checks.cancellationSwitchAndInvalidSourcePreventWrites=true;
 x.publish(refreshed());const paused=deferred();progressHook=paused.pause;const inFlight=x.act("handoff",A);await paused.entered;
 const changed=structuredClone(workflow);changed.tasks[0].evidence[0].sha256=hash("另一份");
 const before=shown.length;x.publish(snap(A,{workflow:changed,children}));paused.release();await inFlight;
 assert.equal(shown.length,before);assert(warnings.some(m=>m.includes("工作流证据在复核期间已更新")));
 report.checks.changedGateReceiptAbortsStaleExport=true;
 for(const [source,count,marker] of [["declared",3,"开工前冻结"],["dispatch-intent",1,"逐笔登记"]]){
   const doc=handoff(snap(A,{plan:{id:"plan-1",source,count,tasks:[]}}),[]);
   assert(doc.includes("计划 "+count+" · 实派 0")&&doc.includes(marker));
 }
 assert(handoff(snap(),[]).includes("计划 未登记"));
 const solo=snap(A,{noDispatch:true});
 assert(handoff(solo,[]).includes("未派单／单人完成"));
 for(const override of [{noDispatch:false},{connection:"offline"},{children},{root:{id:A,state:"busy"}}]){
   assert(!handoff({...solo,...override},[]).includes("未派单／单人完成"));
 }
 report.checks.zeroDispatchHasPositiveAndNegativeControls=true;report.checks.noMissingPlanCoercedToZero=true;report.checks.declaredAndRollingPlanSourcesDistinguished=true;
 report.status="PASS";report.moduleSha256={};
 for(const filename of ["session-desk.cjs","handoff.cjs"]){report.moduleSha256[filename]=hash(await fs.readFile(path.join(extension,filename)))}
 await fs.writeFile(path.join(output,"decision-handoff.json"),JSON.stringify(report,null,2)+"\n");
 console.log("Decision and workflow handoff PASS",Object.keys(report.checks).length,"checks");
})().catch(error=>{console.error(error);process.exitCode=1});

