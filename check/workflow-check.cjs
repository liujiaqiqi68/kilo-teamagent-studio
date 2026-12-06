"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const crypto=require("node:crypto");
const {runWorkflow,validatePlan,ledgerFile,readLedger,registerNativePlan,registerIntent}=require("../extension/workflow.cjs");
const {permitted}=require("../extension/workflow-tools.cjs");
const box=lab.scratch("team-workflow-test-");
process.env.LOCALAPPDATA=path.join(box,"user");
const root=path.join(box,"work");fs.mkdirSync(root);
const id=()=>"ses_"+crypto.randomUUID().replaceAll("-","");
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const save=(name,data)=>fs.writeFileSync(path.join(root,name),JSON.stringify(data));
const task=(id,deps=[])=>({id,agent:"teamagent-api",prompt:"Check "+id,dependsOn:deps,checks:[{path:id+".json",pointer:"/n",equals:42,fresh:true}]});
const template=(...tasks)=>({id:"release",timeoutMs:10000,tasks});
function stub(fn,extra={}) {
  const calls=[];let peak=0,active=0;
  return {calls,get peak(){return peak},leadRoute:"one/lead",
    create:async t=>{calls.push(t.id);return id()},
    prompt:async (child,t)=>{active++;peak=Math.max(active,peak);try{await pause(20);await fn(t);return {state:"finished",route:"two/check",completedAt:Date.now()}}finally{active--}},
    abort:async()=>true,lookup:async()=>({state:"unknown"}),...extra};
}
(async()=>{
  const cases=[];
  assert.throws(()=>validatePlan({...template(task("A")),requireDifferentReview:true}));
  assert.throws(()=>validatePlan({...template(task("A"),{...task("R"),agent:"teamagent-review"}),requireDifferentReview:true}));
  cases.push("strict review requires a reviewer and dependency coverage of every producer");
  for(const invalid of [template(task("A",["A"])),template(task("A",["X"])),template(task("A"),task("A")),
      template({...task("A"),checks:[]}),template({...task("A"),checks:[{path:"../bad",pointer:"/n",equals:42}]})]){
    assert.throws(()=>validatePlan(invalid));
  }
  cases.push("cycles, missing dependencies, duplicate IDs, absent gates and escaping paths rejected");
  assert.equal(permitted([{permission:"*",pattern:"*",action:"deny"},{permission:"task",pattern:"teamagent-*",action:"allow"},{permission:"task",pattern:"teamagent-secret",action:"ask"}],"teamagent-secret"),false);
  assert.equal(permitted([{permission:"task",pattern:"teamagent-*",action:"allow"}],"teamagent-api"),true);
  cases.push("effective task allowlist respected including later ask");
  let adapter=stub(t=>save(t.id+".json",{n:t.id==="A"?41:42}));
  let plan={...template(task("A"),task("B"),task("C",["A","B"])),concurrency:2};
  let session=id(), opt={root,session,plan,adapter};
  const [one,two]=await Promise.all([runWorkflow(opt),runWorkflow(opt)]);
  const wrong=[one,two].find(x=>x.state==="blocked");
  assert(wrong);assert.equal(adapter.peak,2);assert.deepEqual(adapter.calls,["A","B"]);
  assert.deepEqual(wrong.tasks.map(t=>t.state),["failed","passed","blocked"]);
  await runWorkflow(opt);assert.equal(adapter.calls.length,2);
  cases.push("wrong output despite success receipt blocks C, parallel A/B, duplicate invocation no extra child");
  const upstream=task("E");save("source.json",{confirmed:42});
  upstream.checks=[{path:"E.json",pointer:"/n",equalsFrom:{path:"source.json",pointer:"/confirmed"},fresh:true}];
  adapter=stub(t=>save(t.id+".json",{n:42}));
  plan=template(upstream,task("F",["E"]));session=id();opt={root,session,plan,adapter};
  const pass=await runWorkflow(opt);assert.equal(pass.state,"passed");assert.deepEqual(adapter.calls,["E","F"]);
  assert.equal(pass.tasks[0].evidence.length,2);
  assert.equal((await runWorkflow(opt)).state,"passed");assert.equal(adapter.calls.length,2);
  save("source.json",{confirmed:41});
  const drift=await runWorkflow(opt);assert.deepEqual(drift.tasks.map(t=>t.state),["failed","blocked"]);assert.equal(adapter.calls.length,2);
  cases.push("source/output compared, fingerprints rechecked after change; prior artifacts never replayed");
  adapter=stub(t=>save(t.id+".json",{n:42}));plan={...template(task("G"),task("H",["G"])),maxDispatches:1};
  assert.equal((await runWorkflow({root,session:id(),plan,adapter})).tasks[1].state,"blocked");assert.deepEqual(adapter.calls,["G"]);
  cases.push("dispatch budget is enforced before sending dependent");
  save("original.json",{n:42});adapter=stub(()=>{save("copy.json",{n:41});save("original.json",{n:41})});
  plan=template({...task("copy"),checks:[{path:"copy.json",pointer:"/n",equalsFrom:{path:"original.json",pointer:"/n"}}]});
  assert.equal((await runWorkflow({root,session:id(),plan,adapter})).state,"blocked");
  cases.push("editing both source and result cannot manufacture a pass");
  let aborts=0, originalFinish;
  const stalled=()=>{originalFinish=Date.now();return new Promise(()=>{})};
  adapter=stub(()=>{}, {prompt:stalled,abort:async()=>{aborts++}});
  plan=template({...task("I"),timeoutMs:100},task("J",["I"]));session=id();opt={root,session,adapter,plan};
  const timeout=await runWorkflow(opt);assert.equal(timeout.state,"uncertain");assert.equal(aborts,1);assert.deepEqual(adapter.calls,["I"]);
  const resumed=await runWorkflow(opt);assert.equal(resumed.state,"uncertain");assert.deepEqual(adapter.calls,["I"]);
  save("I.json",{n:42});const next=stub(t=>save(t.id+".json",{n:42}),{lookup:async child=>{assert.equal(child,timeout.tasks[0].childId);return {state:"finished",route:"two/check",completedAt:originalFinish}}});
  assert.equal((await runWorkflow({...opt,adapter:next})).state,"passed");assert.deepEqual(next.calls,["J"]);
  cases.push("timeout asks Kilo to abort, uncertain work never replayed, original child receipt recovers");
  session=id();plan={...template({...task("R"),agent:"teamagent-review"}),requireDifferentReview:true};
  adapter=stub(t=>save(t.id+".json",{n:42}),{leadRoute:"two/check"});
  assert.equal((await runWorkflow({root,session,plan,adapter})).state,"blocked");
  cases.push("required different reviewer checked against actual returned route");
  save("old.json",{n:42});adapter=stub(()=>{});plan=template(task("old"));
  assert.equal((await runWorkflow({root,session:id(),plan,adapter})).state,"blocked");cases.push("stale artifact cannot satisfy fresh-output rule");
  session=id();const file=ledgerFile(root,session);
  await registerNativePlan(file,{id:"native",tasks:[{id:"N",agent:"teamagent-review",prompt:"read and review"}]});
  await Promise.all([registerIntent(file,"same-call","teamagent-review"),registerIntent(file,"same-call","teamagent-review")]);
  assert.equal(readLedger(file+".plan").intents.length,1);
  await assert.rejects(()=>runWorkflow({root,session,plan:template(task("S")),adapter}),/原生派单/);
  cases.push("declared native plan and dispatch intents kept separate, duplicate hook ignored, no mixing");
  const declared=template(task("promised")), frozenSession=id();
  await registerNativePlan(ledgerFile(root,frozenSession),declared);
  await assert.rejects(()=>runWorkflow({root,session:frozenSession,plan:template(task("substitute")),adapter}),/冻结/);
  cases.push("declared plan cannot be replaced before the first managed dispatch");
  const tasks=[task("ancestor"),task("intermediate",["ancestor"]),task("consumer",["intermediate"])];
  adapter=stub(t=>{save(t.id+".json",{n:42});if(t.id==="intermediate")save("ancestor.json",{n:41})});
  const altered=await runWorkflow({root,session:id(),plan:template(...tasks),adapter});
  assert.deepEqual(adapter.calls,["ancestor","intermediate"]);assert.equal(altered.state,"blocked");
  cases.push("changed grandparent prevents creation of the third native child");
  let linked, pulse;
  adapter=stub(()=>{},{
    create:async (t,key)=>{linked={key,id:id()};await pause(140);return linked.id},
    findChild:async(t,key)=>key===linked.key?linked.id:null,
    lookup:async()=>({state:"empty"}),prompt:async()=>{throw Error("should not send")}
  });
  const held=id(),latePlan=template({...task("latecreate"),timeoutMs:100});
  assert.equal((await runWorkflow({root,session:held,plan:latePlan,adapter})).state,"uncertain");
  await pause(80);
  const late=await runWorkflow({root,session:held,plan:latePlan,adapter});
  assert.equal(late.tasks[0].childId,linked.id);assert.equal(late.tasks[0].state,"failed");assert.equal(late.dispatches,1);
  const overdue=id();const lateResponse=template({...task("overdue"),timeoutMs:100});
  const delayed=stub(()=>{}, {prompt:async()=>{await pause(140);pulse=Date.now();save("overdue.json",{n:42});return {state:"finished",completedAt:pulse}},
    lookup:async()=>({state:"finished",completedAt:pulse})});
  await runWorkflow({root,session:overdue,plan:lateResponse,adapter:delayed});await pause(80);
  assert.equal((await runWorkflow({root,session:overdue,plan:lateResponse,adapter:delayed})).tasks[0].state,"failed");
  cases.push("late creation correlated to original child; late completion cannot pass across restart");
  console.log(JSON.stringify({status:"PASS",cases},null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
