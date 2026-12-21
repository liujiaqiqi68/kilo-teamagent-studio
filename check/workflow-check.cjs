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
const {createWorkflowTools}=require("../extension/workflow-tools.cjs");
const box=lab.scratch("team-workflow-test-");
process.env.LOCALAPPDATA=path.join(box,"user");
const root=path.join(box,"work");fs.mkdirSync(root);
const id=()=>"ses_"+crypto.randomUUID().replaceAll("-","");
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const save=(name,data)=>fs.writeFileSync(path.join(root,name),JSON.stringify(data));
const task=(id,deps=[])=>({id,agent:"teamagent-api",prompt:"Check "+id,dependsOn:deps,checks:[{path:id+".json",pointer:"/n",equals:42,fresh:true}]});
const template=(...tasks)=>({id:"release",timeoutMs:10000,tasks});
function notSubmitted(row){
  for(const key of ["receiptDigest","requiresReceipt","acceptedHash","turnRouteVerified","route","audit","inputs","evidence","reason","result","variant","issueAt"])delete row[key];
  Object.assign(row,{state:"dispatching",phase:"creating"});
}
function stub(fn,extra={}) {
  const calls=[];let peak=0,active=0;
  const fake={calls,get peak(){return peak},leadRoute:"one/lead",leadTurnVerified:true,
    create:async t=>{calls.push(t.id);return id()},
    prompt:async (child,t)=>{active++;peak=Math.max(active,peak);try{await pause(20);await fn(t);return {state:"finished",route:"two/check",turnRouteVerified:true,completedAt:Date.now()}}finally{active--}},
    abort:async()=>true,lookup:async()=>({state:"unknown"}),...extra};
  const send=fake.prompt;
  fake.prompt=async(...args)=>{
    const r=await send(...args);
    if(args[6]&&r?.state==="finished"){
      const receiptDigest=crypto.createHash("sha256").update(JSON.stringify(r)).digest("hex");
      args[6](receiptDigest);return {...r,receiptDigest};
    }
    return r;
  };
  return fake;
}
(async()=>{
  const cases=[];
  {
    let probes=0;
    const one=stub(t=>save(t.id+".json",{n:42}),{preflight:async()=>{probes++;await pause(20);return ""}});
    const options={root,session:id(),adapter:one,plan:{...template(task("a1"),task("a2")),maxDispatches:1,concurrency:2}};
    const result=await runWorkflow(options);
    assert.equal(probes,1);assert.equal(result.dispatches,1);assert.match(result.tasks[1].reason,/预算/);
    await runWorkflow(options);assert.equal(one.calls.length,1);assert.equal(probes,1);
  }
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
  adapter=stub(t=>save(t.id+".json",{n:42}),{leadRoute:"two/check",expectedRoute:()=>"three/expected"});
  assert.equal((await runWorkflow({root,session,plan,adapter})).state,"blocked");
  cases.push("required different reviewer checked against actual returned route");
  const strict={...template(task("origin"),task("derived",["origin"]),
    {id:"check",agent:"teamagent-review",prompt:"Check both",dependsOn:["derived"]}),requireDifferentReview:true};
  const conflict=stub(()=>{},{expectedRoute:t=>t.id==="derived"?"one/lead":"two/check"});
  await assert.rejects(()=>runWorkflow({root,session:id(),plan:strict,adapter:conflict}),/共用路由.*origin/);
  assert.equal(conflict.calls.length,0);
  const unchecked=stub(()=>{});
  await assert.rejects(()=>runWorkflow({root,session:id(),plan:strict,adapter:unchecked}),/预期路由/);
  assert.equal(unchecked.calls.length,0);
  const replay=stub(t=>save(t.id+".json",{n:42}),{expectedRoute:t=>t.id==="check"?"three/check":"two/check"});
  const same=await runWorkflow({root,session:id(),plan:strict,adapter:replay});
  assert.equal(same.state,"blocked");assert.deepEqual(same.tasks.at(-1).reviewRoutes.shared,["origin","derived"]);
  assert.equal(replay.calls.length,3);assert.match(same.tasks.at(-1).reason,/模型回执/);
  cases.push("strict review prevents indirect self-review before dispatch and rejects conflicting actual receipts");
  const valid={...template({id:"design",agent:"teamagent-plan",prompt:"Define scope"},
    {id:"audit",agent:"teamagent-review",prompt:"Read scope",dependsOn:["design"]}),requireDifferentReview:true};
  const routeFor=t=>t.id==="design"?"two/design":"three/review";
  const independent=stub(()=>{},{expectedRoute:routeFor,
    prompt:async(child,t)=>({state:"finished",route:routeFor(t),turnRouteVerified:true,completedAt:Date.now(),
      text:t.id==="design"?"scope":"TEAMAGENT_AUDIT "+JSON.stringify({taskId:"audit",decision:"PASS",reason:"ok",evidence:["task:design"]})})});
  const example=id(),args={root,session:example,plan:valid,adapter:independent};
  const actual=await runWorkflow(args);
  assert.equal(actual.auditStatus,"复核通过");assert.equal(actual.state,"passed");
  const missing=stub(()=>{},{expectedRoute:routeFor,prompt:async(c,t)=>{
    const res=await independent.prompt(c,t);return t.id==="audit"?{...res,route:""}:res;
  }});
  const absent=await runWorkflow({...args,session:id(),adapter:missing});assert.equal(absent.state,"blocked");
  assert.match(absent.tasks.at(-1).reason,/模型回执/);
  const ledger=ledgerFile(root,example),history=readLedger(ledger);
  const wf=require("../extension/workflow.cjs");
  for(const key of ["protocol","messageID","dispatchKey","childId","self","withdraw"]){
    const bad=structuredClone(history);
    if(key==="protocol")bad.protocol=2;
    else if(key==="withdraw"){bad.state="running";bad.rows[0].state="failed"}
    else{
      bad.state="running";bad.rows.forEach(notSubmitted);
      if(key==="self")bad.rows[1].childId=example;else bad.rows[1][key]=bad.rows[0][key];
    }
    assert(!wf.resumable(bad));assert.equal(wf.summary(bad).state,"blocked");
  }
  for(const [field,x] of [["version"],["version",99],["dispatches"],["dispatches",-1],["dispatches",1],["deadline"],["session"],["sources"]]){
    const bad={...history,[field]:x};const bytes=JSON.stringify(bad);fs.writeFileSync(ledger,bytes);
    assert.equal((await runWorkflow(args)).state,"blocked");assert.equal(fs.readFileSync(ledger,"utf8"),bytes);
  }
  for(const add of [false,true]){
    const copy=structuredClone(history);
    if(add)copy.rows.push(copy.rows[0]);else copy.plan.tasks.pop();
    const bytes=JSON.stringify(copy);fs.writeFileSync(ledger,bytes);
    assert.equal((await runWorkflow(args)).state,"blocked");
    assert.equal(fs.readFileSync(ledger,"utf8"),bytes);assert.equal(independent.calls.length,2);
  }
  for(const n of [0,1])for(const key of ["childId","messageID","dispatchKey","expectedRoute","mismatch","inputs","evidence","receiptDigest"]){
    const broken=structuredClone(history);
    if(key==="mismatch")broken.rows[n].route="test/other";else delete broken.rows[n][key];
    const raw=JSON.stringify(broken);fs.writeFileSync(ledger,raw);
    assert(!require("../extension/workflow.cjs").resumable(broken));
    const blocked=await runWorkflow(args);assert.equal(blocked.state,"blocked");assert.notEqual(blocked.auditStatus,"复核通过");
    assert.equal(fs.readFileSync(ledger,"utf8"),raw);assert.equal(independent.calls.length,2);
  }
  const damaged=structuredClone(history);
  delete damaged.rows[1].receiptDigest;
  fs.writeFileSync(ledger,JSON.stringify(damaged));
  assert.equal((await runWorkflow(args)).state,"blocked");
  assert.notEqual(require("../extension/workflow.cjs").summary(damaged).auditStatus,"复核通过");
  const legacyStrict=structuredClone(history);legacyStrict.protocol=2;legacyStrict.version=1;delete legacyStrict.leadTurnVerified;
  legacyStrict.state="running";legacyStrict.rows[0].state="running";legacyStrict.rows[1].state="queued";
  const legacyBytes=JSON.stringify(legacyStrict);fs.writeFileSync(ledger,legacyBytes);
  assert.equal((await runWorkflow(args)).state,"blocked");assert.equal(fs.readFileSync(ledger,"utf8"),legacyBytes);
  const emptyLedger=structuredClone(history);emptyLedger.state="running";emptyLedger.dispatches=0;
  emptyLedger.rows=emptyLedger.rows.map(r=>({id:r.id,state:"queued"}));
  const original=JSON.stringify(emptyLedger);fs.writeFileSync(ledger,original);
  const collision=stub(()=>{},{expectedRoute:()=>"same/role"});
  const reloaded=await runWorkflow({...args,adapter:collision});
  assert.equal(reloaded.state,"blocked");assert.equal(collision.calls.length,0);
  assert.equal(readLedger(ledger).dispatchHold,reloaded.auditStatus);assert.equal(readLedger(ledger).dispatches,0);
  history.rows[0].route=history.rows[1].route;
  fs.writeFileSync(ledger,JSON.stringify(history));
  const priorHash=crypto.createHash("sha256").update(fs.readFileSync(ledger)).digest("hex");
  const rechecked=await runWorkflow(args);assert.equal(rechecked.state,"blocked");
  assert(rechecked.auditStatus.includes("共用路由"));assert.equal(independent.calls.length,2);
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(ledger)).digest("hex"),priorHash);
  cases.push("independent receipt passes, historical overlap is blocked without changing the ledger or re-dispatching");
  const orphan=history.rows[1];history.state="running";
  Object.assign(orphan,{state:"dispatching",phase:"creating",route:"",expectedRoute:"three/review"});
  delete orphan.audit;fs.writeFileSync(ledger,JSON.stringify(history));
  let prompts=0;
  const recover={...independent,lookup:async()=>({state:"empty"}),prompt:async()=>{prompts++;throw Error("must not send")}};
  assert.equal((await runWorkflow({...args,adapter:recover})).state,"blocked");
  assert.equal(prompts,0);assert.equal(independent.calls.length,2);
  history.rows[0].route="two/design";fs.writeFileSync(ledger,JSON.stringify(history));
  const frozen=fs.readFileSync(ledger);
  assert.equal((await runWorkflow({...args,adapter:recover})).state,"blocked");
  assert.equal(prompts,0);assert.deepEqual(fs.readFileSync(ledger),frozen);
  notSubmitted(orphan);
  for(const key of ["dispatchKey","messageID","childId"]){
    const copy=structuredClone(history);delete copy.rows[1][key];
    if(key==="childId")copy.dispatches--;
    const bytes=JSON.stringify(copy);fs.writeFileSync(ledger,bytes);
    assert.equal((await runWorkflow({...args,adapter:recover})).state,"blocked");
    assert.equal(prompts,0);assert.equal(fs.readFileSync(ledger,"utf8"),bytes);
  }
  fs.writeFileSync(ledger,JSON.stringify(history));
  const stop=new AbortController();let resume,accepted=0;
  const pausedRecovery={...recover,prompt:async(c,t,m,ticket,valid)=>{
    await new Promise(done=>{resume=done;setImmediate(()=>stop.abort())});
    if(valid())accepted++;return {state:"invalidated"};
  }};
  assert.equal((await runWorkflow({...args,adapter:pausedRecovery,signal:stop.signal})).state,"uncertain");
  resume();await pause(15);assert.equal(accepted,0);
  cases.push("recovering an empty legacy child with an upstream conflict sends no prompt");
  // Exercise the public tool path, including the actual assembler of multi-message read evidence.
  async function runTurn(switchOn){
    const parent=id(),lead={providerID:"demo",modelID:"lead"},user="msg_task",main="msg_call";
    const model=modelID=>({providerID:"demo",modelID}),threads=new Map();
    const testPlan={id:"turn",requireDifferentReview:true,tasks:[
      {id:"plan",kind:"planning",prompt:"plan",inputs:["proof.txt"]},
      {id:"verify",kind:"review",prompt:"verify",dependsOn:["plan"]}]};
    fs.mkdirSync(path.join(root,"teamagent-plans"),{recursive:true});
    if(switchOn==="queued-review"||switchOn.startsWith("conflicting"))testPlan.tasks.push({id:"later",kind:"review",prompt:"second review",dependsOn:["verify"]});
    if(switchOn==="dup-parallel"){
      testPlan.tasks[1].dependsOn.push("peer");testPlan.tasks.push({id:"peer",kind:"planning",prompt:"peer"});
    }
    if(["ordinary","new-lead"].includes(switchOn)||switchOn.startsWith("consent")){testPlan.requireDifferentReview=false}
    if(switchOn.startsWith("probe-hang"))testPlan.tasks[0].timeoutMs=200;
    if(switchOn==="capability-retry")testPlan.tasks[1].timeoutMs=260;
    if(switchOn==="cancel"){
      testPlan.concurrency=1;testPlan.tasks[1].dependsOn.push("peer");
      testPlan.tasks.push({id:"peer",kind:"planning",prompt:"second plan"});
    }
    if(switchOn.startsWith("capability")){
      testPlan.tasks[1].inputs=["diagram.png"];fs.writeFileSync(path.join(root,"diagram.png"),"mock");
    }
    fs.writeFileSync(path.join(root,"teamagent-plans",parent+".json"),JSON.stringify(testPlan));
    fs.writeFileSync(path.join(root,"proof.txt"),"sample");
    const client={app:{agents:async()=>({data:[
      {name:"teamagent",permission:[{permission:"task",pattern:"*",action:"allow"}]},
      {name:"teamagent-plan",mode:"subagent",model:switchOn==="inherit"?undefined:model("writer")},
      {name:"teamagent-review",mode:"subagent",model:model("auditor")}]})},
      config:{get:async()=>({data:{}})},sandbox:{status:async()=>({data:{enabled:false}})},session:{
        get:async({path:{id}})=>({data:{id,directory:root,...(id===parent?{}:{parentID:parent})}}),children:async()=>({data:[]}),abort:async()=>({data:true}),
        create:async()=>({data:{parentID:parent,directory:root,id:id()}}),
        messages:async({path:{id}})=>({data:id===parent?[
          {info:{role:"user",sessionID:id,id:user},parts:[{type:"text",text:"inspect sample"}]},
          ...(switchOn==="lead"?[{info:{role:"assistant",agent:"teamagent",id:"msg_first",parentID:user,sessionID:id,...model("auditor")}}]:[]),
          {info:{role:"assistant",agent:"teamagent",id:main,parentID:user,sessionID:id,...lead}}]:threads.get(id)}),
        prompt:async({path:{id},body})=>{
          const review=body.agent==="teamagent-review",now=Date.now();
          const common={sessionID:id,role:"assistant",parentID:body.messageID,agent:body.agent,...body.model,variant:body.variant};
          const earlier=switchOn===body.agent?model(review?"writer":"auditor"):body.model;
          const final={info:{...common,id:"msg_done",finish:"stop",time:{created:now-1,completed:now}},parts:[{type:"text",
            text:review?"TEAMAGENT_AUDIT "+JSON.stringify({taskId:"verify",decision:"PASS",reason:"ok",
              evidence:["proof.txt","task:plan",...(switchOn==="cancel"?["task:peer"]:[])]}):"plan"}]};
          threads.set(id,[{info:{sessionID:id,role:"user",id:body.messageID}},
            ...(switchOn==="orphan-reply"&&review?[{info:{...common,parentID:undefined,id:"msg_orphan",finish:"tool-calls",...model("writer")}}]:[]),
            {info:{...common,...earlier,id:"msg_read",finish:"tool-calls",time:{created:now-3,completed:now-2}},
             parts:[{type:"tool",tool:"read",state:{status:"completed",input:{filePath:"proof.txt"},output:"1: sample"}}]},final]);
          return {data:final};
        }}};
    const grants=new Map(),sessionApi=Object.create(client.session);
    sessionApi.create=async x=>{
      const r=await client.session.create(x);
      if(r?.data?.id)grants.set(r.data.id,structuredClone(x.body.permission));
      return r;
    };
    sessionApi.get=async x=>{
      const r=await client.session.get(x);
      if(r?.data&&grants.has(r.data.id)&&!Object.hasOwn(r.data,"permission")&&!switchOn.endsWith("-omit"))
        r.data.permission=structuredClone(grants.get(r.data.id));
      return r;
    };
    const tools=createWorkflowTools(Object.assign(Object.create(client),{session:sessionApi}),root).tool;
    const ctx={sessionID:parent,messageID:main,agent:"teamagent"};
    if(switchOn==="ordinary-ok"){
      testPlan.requireDifferentReview=false;
      fs.writeFileSync(path.join(root,"teamagent-plans",parent+".json"),JSON.stringify(testPlan));
      const r=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(r.auditStatus,"普通复核已返回");assert.match(r.tasks.at(-1).reason,/普通复核/);
      assert.equal(r.tasks.at(-1).audit.decision,"PASS");return;
    }
    if(switchOn.startsWith("archive-")){
      const {create,get}=client.session,agents=client.app.agents;
      let sends=0,creates=0,asked=false,checks=0;
      const restore=switchOn.includes("recovery");let targets=0;
      client.session.create=async x=>{creates++;const r=await create(x);threads.set(r.data.id,[]);return r};
      client.session.prompt=async()=>{sends++;throw Error("archived")};
      client.app.agents=async()=>restore&&++checks===3?{data:[]}:agents();
      client.session.get=async x=>{
        const r=await get(x);
        if(r.data.id!==parent)asked=++targets>(restore&&switchOn.endsWith("-late")?1:0);
        else if(switchOn.endsWith("-late")){if(asked)r.data.time={archived:Date.now()}}
        else if(restore?asked:switchOn==="archive-create"?true:creates>0)r.data.time={archived:Date.now()};
        return r;
      };
      if(restore)await tools.teamagent_run.execute({},ctx);
      if(switchOn==="archive-create")await assert.rejects(()=>tools.teamagent_run.execute({},ctx),/主会话/);
      else assert.equal(JSON.parse(await tools.teamagent_run.execute({},ctx)).state,"blocked");
      assert.equal(sends,0);assert.equal(creates,switchOn==="archive-create"?0:1);return;
    }
    if(switchOn.startsWith("child-")){
      const {create,get}=client.session;let sends=0,creates=0,reads=0;
      const restoring=switchOn.includes("restore"),mode=switchOn.split("-").at(-1);
      const catalog=client.app.agents;let probes=0;
      client.app.agents=async()=>restoring&&++probes===3?{data:[]}:catalog();
      client.session.create=async x=>{creates++;const r=await create(x);threads.set(r.data.id,[]);return r};
      client.session.get=async x=>{
        const r=await get(x);
        if(r.data.id!==parent&&++reads>(restoring?1:0)){
          if(mode==="missing")return {error:true,response:{status:503}};
          if(mode==="parent")r.data.parentID=id();
          if(mode==="project")r.data.directory=path.dirname(root);
          if(mode==="permission")r.data.permission=[{permission:"*",pattern:"*",action:"allow"}];
        }
        return r;
      };
      client.session.prompt=async()=>{sends++;throw Error("crossed boundary")};
      if(restoring)await tools.teamagent_run.execute({},ctx);
      const held=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(sends,0);assert.equal(creates,1);assert.equal(held.state,"blocked");
      assert(reads>(restoring?1:0));return;
    }
    if(switchOn.startsWith("dup-")){
      const shared=id(),send=client.session.prompt;let prompts=0,creates=0;
      client.session.create=async()=>{creates++;return {data:{id:shared,parentID:parent,directory:root}}};
      client.session.prompt=req=>{prompts++;return send(req)};
      for(let i=0;i<2;i++){
        const flow=JSON.parse(await tools.teamagent_run.execute({},ctx));
        assert.equal(prompts,1);assert.equal(creates,2);assert.equal(flow.state,"blocked");
        assert(flow.tasks.some(t=>/编号冲突/.test(t.reason)));
      }
      return;
    }
    const disagree=r=>{
      const read={type:"tool",tool:"read",callID:"last_read",state:{status:"completed",input:{filePath:"proof.txt"},output:"1: sample"}};
      r.data.parts.push(read);
      const direct=structuredClone(r);
      direct.data.parts.at(-1).state={status:"error",input:{filePath:"proof.txt"},error:"denied"};
      return direct;
    };
    if(switchOn==="conflicting-restart"||switchOn==="conflicting-tool-restart"){
      const send=client.session.prompt,list=client.session.messages,file=ledgerFile(root,parent);
      let mid,child;
      client.session.get=async({path:{id}})=>({data:{id,directory:root,...(id!==parent?{parentID:parent}:{})}});
      client.session.prompt=async req=>{
        const response=await send(req);
        if(switchOn==="conflicting-tool-restart"&&req.body.agent==="teamagent-review"){
          child=req.path.id;return disagree(response);
        }
        const r=structuredClone(response);
        if(req.body.agent==="teamagent-review"){child=req.path.id;r.data.info.modelID="writer"}
        return r;
      };
      client.session.messages=async req=>{
        if(child===req.path.id&&!mid){mid=fs.readFileSync(file);return {error:true,response:{status:503}}}
        return list(req);
      };
      await tools.teamagent_run.execute({},ctx);assert(mid);
      const bad=JSON.parse(mid);delete bad.rows[1].requiresReceipt;
      fs.writeFileSync(file,JSON.stringify(bad));
      const invalid=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(invalid.state,"blocked");assert.equal(threads.size,2);
      assert.notEqual(JSON.parse(await tools.teamagent_status.execute({},ctx)).workflow.auditStatus,"复核通过");
      fs.writeFileSync(file,mid);
      const recovered=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(recovered.state,"blocked");assert.equal(threads.size,2);assert.equal(recovered.tasks[1].state,"failed");return;
    }
    if(switchOn.startsWith("conflicting")){
      const send=client.session.prompt;
      client.session.prompt=async req=>{
        const direct=await send(req);
        if(req.body.agent!=="teamagent-review")return direct;
        if(switchOn==="conflicting-tool")return disagree(direct);
        const failed=structuredClone(direct);
        failed.data.parts[0].text=failed.data.parts[0].text.replace("PASS","BLOCKED");
        if(switchOn==="conflicting-read"){
          const list=client.session.messages;
          client.session.messages=async query=>query.path.id===req.path.id?{error:true,response:{status:503}}:list(query);
          return failed;
        }
        if(switchOn==="conflicting-direct")return failed;
        const log=threads.get(req.path.id);log[log.length-1]=failed.data;return direct;
      };
      for(let i=0;i<2;i++){
        const r=JSON.parse(await tools.teamagent_run.execute({},ctx));assert.equal(r.state,"blocked");
        assert.match(r.tasks[1].reason,/回执.*冲突/);assert.equal(r.dispatches,2);assert.equal(threads.size,2);
      }
      return;
    }
    if(switchOn==="empty-roster"){
      const {prompt,create}=client.session,list=client.app.agents;let sends=0,creates=0,reads=0;
      client.app.agents=async()=>++reads===3?{data:[]}:list();
      client.session.create=async x=>{creates++;const r=await create(x);threads.set(r.data.id,[]);return r};
      client.session.get=async({path:{id}})=>({data:{id,directory:root,...(threads.has(id)?{parentID:parent}:{})}});
      client.session.prompt=async req=>{sends++;return prompt(req)};
      const first=JSON.parse(await tools.teamagent_run.execute({},ctx));assert.equal(sends,0);assert.equal(creates,1);
      const filename=ledgerFile(root,parent),initial=fs.readFileSync(filename);
      const drift=JSON.parse(initial);
      Object.assign(drift.rows[0],{expectedVariant:"low",policyDigest:"a".repeat(64)});
      assert(!require("../extension/workflow.cjs").resumable(drift));
      const sibling=id();threads.set(sibling,[]);
      for(const change of [{childId:sibling},{dispatchKey:crypto.randomUUID()},{messageID:"msg_"+"a".repeat(36)}]){
        const changed=JSON.parse(initial);Object.assign(changed.rows[0],change);
        const bytes=JSON.stringify(changed);fs.writeFileSync(filename,bytes);
        const held=JSON.parse(await tools.teamagent_run.execute({},ctx));
        assert.equal(held.state,"blocked");assert.equal(sends,0);assert.equal(creates,1);
        assert.equal(fs.readFileSync(filename,"utf8"),bytes);
      }
      threads.delete(sibling);fs.writeFileSync(filename,initial);
      const second=JSON.parse(await tools.teamagent_run.execute({},ctx));assert.equal(second.state,"passed");
      assert.equal(first.tasks[0].childId,second.tasks[0].childId);assert.equal(sends,2);assert.equal(creates,2);
      assert.equal(second.dispatches,2);return;
    }
    if(switchOn==="drift-create"||switchOn==="drift-prompt"){
      const catalog=client.app.agents,create=client.session.create;
      let reads=0,creates=0;
      client.app.agents=async()=>{const r=await catalog();if(++reads>=(switchOn==="drift-create"?2:3))r.data[2].model=model("writer");return r};
      client.session.create=async x=>{creates++;return create(x)};
      const result=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(result.state,"blocked");assert.equal(creates,switchOn==="drift-create"?0:1);assert.equal(threads.size,0);return;
    }
    if(switchOn.startsWith("probe-hang")){
      let creates=0,submits=0,probes=0,release;
      const onPrompt=switchOn==="probe-hang-prompt";
      const {create,prompt}=client.session;
      client.session.create=async x=>{creates++;const r=await create(x);threads.set(r.data.id,[]);return r};
      client.session.prompt=async x=>{submits++;return prompt(x)};
      client.session.get=async({path:{id}})=>({data:{id,directory:root,...(threads.has(id)?{parentID:parent}:{})}});
      client.sandbox.status=async()=>{
        if(++probes===(onPrompt?3:2))await new Promise(ok=>{release=ok});
        return {data:{enabled:false}};
      };
      const first=JSON.parse(await tools.teamagent_run.execute({},ctx));assert(release);
      assert.equal(creates,onPrompt?1:0);assert.equal(submits,0);assert.equal(first.state,"blocked");
      const second=JSON.parse(await tools.teamagent_run.execute({},ctx));release();await pause(15);
      assert.equal(second.state,"passed");assert.equal(creates,2);assert.equal(submits,2);
      if(onPrompt)assert.equal(first.tasks[0].childId,second.tasks[0].childId);return;
    }
    if(switchOn.startsWith("late-")){
      let enabled=false,configs=0,creates=0;const create=client.session.create;
      const beforePrompt=switchOn.endsWith("-prompt"),permission=switchOn.startsWith("late-role-");
      client.session.create=async x=>{creates++;return create(x)};
      const catalog=client.app.agents;
      client.app.agents=async()=>{const a=await catalog();if(permission&&enabled)a.data[0].permission[0].action="deny";return a};
      client.sandbox.status=async()=>enabled&&switchOn.startsWith("late-503")?{error:true,response:{status:503}}:{data:{enabled:enabled&&!permission}};
      client.config.get=async()=>{if(++configs===(beforePrompt?3:2)){await pause(8);enabled=true}return {data:{}}};
      const check=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(check.state,"blocked");assert.equal(creates,beforePrompt?1:0);assert.equal(threads.size,0);
      if(!permission)assert.match(check.tasks[0].reason,switchOn.startsWith("late-503")?/查询暂不可用/:/启用.*沙箱/);
      return;
    }
    if(switchOn==="reorder"){
      let count=0;const list=client.app.agents;
      client.app.agents=async()=>{const r=await list();
        if(++count%2===0)r.data[0].permission=[{action:"allow",pattern:"*",permission:"task"}];
        return r};
      assert.equal(JSON.parse(await tools.teamagent_run.execute({},ctx)).state,"passed");return;
    }
    if(switchOn==="budget"){
      Object.assign(testPlan,{requireDifferentReview:false,maxDispatches:1,concurrency:1,
        tasks:[{id:"first",agent:"teamagent-plan",prompt:"plan"},{id:"second",agent:"teamagent-plan",prompt:"alternative"},
          {id:"verify",kind:"review",prompt:"verify",dependsOn:["first","second"]}]});
      fs.writeFileSync(path.join(root,"teamagent-plans",parent+".json"),JSON.stringify(testPlan));
      const list=client.app.agents;let probes=0;
      client.app.agents=async()=>{const a=await list();if(++probes===2)a.data[1].mode="primary";return a};
      const held=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(held.dispatches,1);assert.equal(threads.size,1);
      assert.equal(held.tasks[0].state,"blocked");assert.equal(held.tasks[1].state,"passed");return;
    }
    if(switchOn==="unrelated"||switchOn==="related"){
      const list=client.app.agents;client.app.agents=async()=>{const a=await list();a.data[1].variant="max";return a};
      client.config.get=async()=>({data:{subagent_variant_overrides:threads.size||!changed?{}:{[switchOn==="related"?"demo/writer":"demo/unrelated"]:"low"}}});
      let changed=false;const create=client.session.create;
      client.session.create=async x=>{const r=await create(x);changed=true;return r};
      const check=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(check.tasks[0].state,switchOn==="related"?"blocked":"passed");return;
    }
    if(switchOn.startsWith("capability")){
      let images=true;
      if(switchOn==="capability-deny"||switchOn==="capability-sandbox"){
        let probes=0;const list=client.app.agents;
        client.provider={list:async()=>{probes++;return {data:{all:[{id:"demo",models:{auditor:{capabilities:{input:{image:true}}}}}]}}}};
        client.sandbox.status=async()=>({data:{enabled:probes>=2&&switchOn==="capability-sandbox"}});
        client.app.agents=async()=>{const a=await list();if(probes>=2&&switchOn==="capability-deny")
          a.data[0].permission.push({action:"deny",permission:"task",pattern:"teamagent-review"});return a};
        const r=JSON.parse(await tools.teamagent_run.execute({},ctx));
        assert.equal(r.tasks[0].state,"passed");assert.equal(r.tasks[1].state,"blocked");assert.equal(threads.size,1);return;
      }
      if(switchOn==="capability-retry"){
        let lookups=0,created=0;const create=client.session.create;
        client.provider={list:async()=>++lookups===2?{error:true,response:{status:503}}:
          {data:{all:[{id:"demo",models:{auditor:{capabilities:{input:{image:true}}}}}]}}};
        client.session.create=async x=>{created++;const r=await create(x);threads.set(r.data.id,[]);return r};
        client.session.get=async({path:{id}})=>({data:{id,directory:root,...(threads.has(id)?{parentID:parent}:{})}});
        const paused=JSON.parse(await tools.teamagent_run.execute({},ctx)),orig=paused.tasks[1].childId;
        assert(orig);assert.equal(threads.get(orig).length,0);
        const lookup=client.provider.list;client.provider.list=()=>new Promise(()=>{});
        const pending=JSON.parse(await tools.teamagent_run.execute({},ctx));
        assert.equal(pending.tasks[1].childId,orig);assert.equal(threads.get(orig).length,0);
        client.provider.list=lookup;
        const retried=JSON.parse(await tools.teamagent_run.execute({},ctx));
        assert.equal(retried.tasks[1].childId,orig);assert.equal(created,2);assert(threads.get(orig).length>0);return;
      }
      client.config.get=async()=>({data:{provider:{demo:{models:{auditor:{modalities:{input:images?["text","image"]:["text"]}}}}}}});
      if(switchOn==="capability-live"){
        const create=client.session.create;
        client.session.create=async x=>{const r=await create(x);if(x.body.agent==="teamagent-review")images=false;return r};
        const blocked=JSON.parse(await tools.teamagent_run.execute({},ctx));
        assert.equal(threads.size,1);assert(blocked.tasks[1].childId);assert.match(blocked.tasks[1].reason,/图像/);return;
      }
      await tools.teamagent_run.execute({},ctx);
      const file=ledgerFile(root,parent),rec=readLedger(file),orig=rec.rows[1].childId;assert(orig);
      rec.state="running";notSubmitted(rec.rows[1]);
      fs.writeFileSync(file,JSON.stringify(rec));threads.set(orig,[]);images=false;
      client.session.get=async({path:{id}})=>({data:{id,directory:root,...(id===orig?{parentID:parent}:{})}});
      let sent=0;client.session.create=client.session.prompt=async()=>{sent++;throw Error("no send")};
      const restored=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(sent,0);assert.equal(restored.state,"blocked");assert.match(restored.tasks[1].reason,/图像/);return;
    }
    if(switchOn.startsWith("transient")){
      let probes=0,creates=0,sends=0;const {create,prompt}=client.session,list=client.app.agents;
      const gap=switchOn==="transient-save";
      client.app.agents=async()=>!gap&&++probes===(switchOn==="transient-create"?2:3)?{error:true,response:{status:503}}:list();
      client.session.create=async x=>{creates++;const r=await create(x);threads.set(r.data.id,[]);return r};
      client.session.prompt=async x=>{sends++;return prompt(x)};
      client.session.get=async({path:{id}})=>({data:{id,directory:root,...(threads.has(id)?{parentID:parent}:{})}});
      let held,offset=0;
      const now=Date.now,rename=fs.renameSync,file=ledgerFile(root,parent);
      try{
        if(gap){
          testPlan.tasks[0].timeoutMs=1000;
          fs.writeFileSync(path.join(root,"teamagent-plans",parent+".json"),JSON.stringify(testPlan));
          Date.now=()=>now()+offset;
          fs.renameSync=(a,b)=>{rename(a,b);if(b===file&&readLedger(file).rows[0].requiresReceipt)offset=1500};
        }
        held=JSON.parse(await tools.teamagent_run.execute({},ctx));
      }finally{Date.now=now;fs.renameSync=rename}
      if(gap)assert(offset);
      assert.equal(held.state,"blocked");assert.equal(creates,switchOn==="transient-create"?0:1);
      assert.equal(held.dispatches,creates);assert.equal(sends,0);
      const resumed=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(resumed.state,"passed");assert.equal(creates,2);assert.equal(sends,2);return;
    }
    if(switchOn.startsWith("consent")){
      const profile=path.join(box,"user","TeamAgentStudio","personal-models-v1.json");
      const grant=ok=>fs.writeFileSync(profile,JSON.stringify({version:1,lead:"demo/lead",vision:"demo/image",review:"demo/lead",reviewSameAsLead:ok}));
      const {create,prompt}=client.session,catalog=client.app.agents;
      let creates=0,sends=0;
      grant(true);
      client.app.agents=async()=>{const a=await catalog();a.data[2].model=lead;return a};
      client.session.create=async req=>{if(++creates===2&&switchOn==="consent-prompt")grant(false);return create(req)};
      client.session.prompt=async req=>{if(++sends===1&&switchOn==="consent-create")grant(false);return prompt(req)};
      const s=JSON.parse(await tools.teamagent_run.execute({},ctx));grant(false);
      if(switchOn==="consent-ok"){
        const file=ledgerFile(root,parent),completed=readLedger(file);
        lead.modelID="changed";
        client.app.agents=async()=>{const a=await catalog();a.data[2].model=model("lead");return a};
        client.session.get=async({path:{id}})=>({data:{id,directory:root,...(id===parent?{}:{parentID:parent})}});
        for(const empty of [false,true]){
          const copy=structuredClone(completed);copy.state="running";
          if(empty){notSubmitted(copy.rows[1]);threads.set(copy.rows[1].childId,[])}
          else{copy.rows[1]={id:"verify",state:"queued"};copy.dispatches=1}
          fs.writeFileSync(file,JSON.stringify(copy));
          const held=JSON.parse(await tools.teamagent_run.execute({},ctx));
          assert.equal(held.state,"blocked");assert.equal(held.tasks[0].state,"passed");
          assert.equal(creates,2);assert.equal(sends,2);
        }
      }
      assert.equal(creates,switchOn==="consent-create"?1:2);assert.equal(sends,switchOn==="consent-ok"?2:1);
      assert.equal(s.state,switchOn==="consent-ok"?"passed":"blocked");return;
    }
    if(switchOn==="ordinary"){
      const oldAgents=client.app.agents;
      client.app.agents=async()=>{const a=await oldAgents();a.data[2].model=lead;return a};
      await assert.rejects(()=>tools.teamagent_run.execute({},ctx),/复核路由/);
      assert.equal(threads.size,0);assert.equal(readLedger(ledgerFile(root,parent)),null);return;
    }
    if(switchOn.startsWith("changed-")){
      let creates=0,submits=0;
      const get=client.session.get,create=client.session.create,prompt=client.session.prompt,catalog=client.app.agents;
      client.session.create=async options=>{creates++;return create(options)};
      client.session.prompt=async options=>{submits++;return prompt(options)};
      client.session.get=async options=>{
        const r=await get(options);
        if((switchOn==="changed-rule"&&submits)||(switchOn==="changed-late"&&creates===2))
          r.data.permission=[{permission:"task",pattern:"teamagent-review",action:"deny"}];
        return r;
      };
      client.app.agents=async()=>{
        const r=await catalog();if(switchOn==="changed-route"&&submits)r.data[2].model=lead;return r;
      };
      const blocked=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(blocked.state,"blocked");assert.equal(blocked.tasks[0].state,"passed");
      assert.equal(creates,switchOn==="changed-late"?2:1);assert.equal(submits,1);return;
    }
    if(switchOn==="cancel"){
      let replies=0,release;
      let creates=0,aborts=0,firstID;
      client.session.abort=async()=>{aborts++;return {data:true}};
      const start=client.session.create;
      client.session.create=async x=>{const r=await start(x);creates++;firstID||=r.data.id;return r};
      client.session.get=async({path:{id}})=>({data:{id,directory:root,...(id!==parent?{parentID:parent}:{})}});
      const controller=new AbortController();ctx.abort=controller.signal;
      client.sandbox.status=async()=>{
        if(++replies===3)await new Promise(done=>{release=done;setImmediate(()=>controller.abort())});
        return {data:{enabled:false}};
      };
      const cancelled=JSON.parse(await tools.teamagent_run.execute({},ctx));
      release();await pause(25);assert.equal(threads.size,0);assert.equal(aborts,0);
      assert.equal(cancelled.state,"blocked");assert.match(cancelled.tasks[0].reason,/取消.*未发送/);
      threads.set(firstID,[]);ctx.abort=new AbortController().signal;
      const replay=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(replay.state,"passed");assert.equal(replay.tasks[0].childId,firstID);assert.equal(creates,3);
      assert.equal(threads.size,3);assert.equal(replay.tasks[2].state,"passed");return;
    }
    if(switchOn==="lead"){
      await assert.rejects(()=>tools.teamagent_run.execute({},ctx),/主控.*路由/);
      assert.equal(threads.size,0);assert.equal(readLedger(ledgerFile(root,parent)),null);return;
    }
    if(switchOn==="inherit")lead.variant="ultra";
    const flow=JSON.parse(await tools.teamagent_run.execute({},ctx));
    if(switchOn==="orphan-reply"){
      assert.equal(flow.state,"blocked");assert.notEqual(flow.auditStatus,"复核通过");
      assert.equal(flow.tasks[1].state,"failed");return;
    }
    if(switchOn==="historical-alias"){
      const file=ledgerFile(root,parent),rec=readLedger(file);
      rec.state="running";rec.dispatches=1;rec.rows[1]={id:"verify",state:"queued"};fs.writeFileSync(file,JSON.stringify(rec));
      const catalog=client.app.agents;
      client.app.agents=async()=>{const r=await catalog();delete r.data[1].model;return r};
      client.config.get=async()=>({data:{subagent_model:"alias"}});
      const resumed=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(resumed.state,"passed");assert.equal(resumed.tasks[0].childId,rec.rows[0].childId);return;
    }
    if(["inherit","new-lead"].includes(switchOn)){
      assert.equal(flow.state,"passed");const file=ledgerFile(root,parent),rec=readLedger(file);
      rec.state="running";rec.rows[1]={id:"verify",state:"queued"};rec.dispatches=1;
      const original=rec.rows[0].childId;
      if(switchOn==="inherit"){
        threads.set(original,[]);lead.variant="low";assert.equal(rec.rows[0].expectedVariant,"ultra");
        notSubmitted(rec.rows[0]);
      }else{
        lead.modelID="new";const list=client.app.agents;
        client.app.agents=async()=>{const r=await list();r.data[2].model=model("lead");return r};
      }
      fs.writeFileSync(file,JSON.stringify(rec));
      client.session.get=async({path:{id}})=>({data:{id,directory:root,...(id===original?{parentID:parent}:{})}});
      let sent=0;client.session.create=client.session.prompt=async()=>{sent++;throw Error("no new requests")};
      const restored=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(sent,0);assert.equal(restored.state,"blocked");
      if(switchOn==="new-lead")assert.equal(restored.tasks[0].state,"passed");return;
    }
    if(switchOn==="permissions"){
      const file=ledgerFile(root,parent),rec=readLedger(file),orig=rec.rows[1].childId;
      rec.state="running";notSubmitted(rec.rows[1]);
      fs.writeFileSync(file,JSON.stringify(rec));threads.set(orig,[]);
      client.session.get=async({path:{id}})=>({data:{id,directory:root,...(id===orig?{parentID:parent}:{permission:[{permission:"edit",pattern:"*",action:"deny"}]})}});
      let calls=0;client.session.prompt=client.session.create=async()=>{calls++;throw Error("no send")};
      const result=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(calls,0);assert.equal(result.state,"blocked");return;
    }
    if(["reconfigure","cleared","same-as-lead","queued-review","sandbox"].includes(switchOn)){
      const file=ledgerFile(root,parent),rec=readLedger(file),originalChild=rec.rows[1].childId;
      rec.state="running";rec.rows[1].state="running";rec.rows[1].phase="prompting";
      delete rec.rows[1].acceptedHash;
      delete rec.rows[1].route;delete rec.rows[1].audit;delete rec.rows[1].turnRouteVerified;
      if(switchOn==="queued-review"){rec.rows[2]={id:"later",state:"queued"};rec.dispatches=2}
      fs.writeFileSync(file,JSON.stringify(rec));
      const originalAgents=client.app.agents;
      client.app.agents=async()=>{const list=await originalAgents();list.data[2].model=switchOn==="cleared"?undefined:switchOn==="reconfigure"?model("new-route"):lead;return list};
      if(switchOn==="sandbox")client.sandbox.status=async()=>({data:{enabled:true}});
      client.session.get=async({path:{id}})=>({data:{id,directory:root,...(id===originalChild?{parentID:parent}:{})}});
      let sent=0;client.session.create=client.session.prompt=async()=>{sent++;throw Error("no new requests")};
      const restored=JSON.parse(await tools.teamagent_run.execute({},ctx));
      assert.equal(sent,0);assert.equal(restored.tasks[1].state,"passed");assert.equal(restored.tasks[1].route,"demo/auditor");
      if(switchOn==="queued-review"){
        assert.equal(restored.state,"blocked");assert.equal(readLedger(file).rows[1].state,"passed");
        const status=JSON.parse(await tools.teamagent_status.execute({},ctx)).workflow;
        assert.equal(status.state,"blocked");assert.equal(status.auditStatus,restored.auditStatus);
        rec.rows[2]={id:"later",state:"queued"};fs.writeFileSync(file,JSON.stringify(rec));
        client.app.agents=async()=>{const list=await originalAgents();list.data.pop();return list};
        const revoked=JSON.parse(await tools.teamagent_run.execute({},ctx));
        assert.equal(revoked.tasks[1].state,"passed");assert.equal(revoked.state,"blocked");assert.equal(sent,0);
        fs.writeFileSync(file,JSON.stringify(rec));client.app.agents=originalAgents;client.sandbox.status=async()=>({data:{enabled:true}});
        const held=JSON.parse(await tools.teamagent_run.execute({},ctx));
        assert.equal(held.tasks[1].state,"passed");assert.equal(held.state,"blocked");assert.equal(sent,0);
        assert.match(held.auditStatus,/启用.*沙箱/);
        for(const response of [{error:true,response:{status:503}},{data:{}}]){
          client.sandbox.status=async()=>response;
          const retry=JSON.parse(await tools.teamagent_run.execute({},ctx));
          assert.match(retry.auditStatus,/沙箱.*重试/);assert.equal(retry.dispatches,2);
          assert.equal(retry.tasks[1].childId,originalChild);assert.equal(sent,0);
        }
      }
      else assert.equal(restored.auditStatus,"复核通过");
    }
    if(switchOn==="replace"){
      assert.equal(flow.state,"passed");const file=ledgerFile(root,parent),rec=readLedger(file);
      rec.state="running";notSubmitted(rec.rows[1]);
      fs.writeFileSync(file,JSON.stringify(rec));fs.writeFileSync(path.join(root,"proof.txt"),"changed");
      let calls=0;
      const adapter={leadRoute:"demo/lead",leadTurnVerified:true,expectedRoute:t=>t.kind==="review"?"demo/auditor":"demo/writer",
        lookup:async()=>({state:"empty"}),create:async()=>{calls++;return id()},prompt:async()=>{calls++}};
      const retry=await runWorkflow({root,session:parent,plan:testPlan,adapter});
      assert.equal(retry.state,"blocked");assert.equal(calls,0);assert.match(retry.tasks[1].reason,/前置|证据|上游/);
    }
    return flow;
  }
  assert.equal((await runTurn("none")).auditStatus,"复核通过");
  await runTurn("lead");await runTurn("replace");await runTurn("cancel");await runTurn("reconfigure");
  await runTurn("cleared");await runTurn("same-as-lead");await runTurn("queued-review");
  await runTurn("sandbox");await runTurn("inherit");await runTurn("new-lead");
  await runTurn("transient-create");await runTurn("transient-prompt");await runTurn("transient-save");await runTurn("capability");
  await runTurn("unrelated");await runTurn("related");await runTurn("budget");await runTurn("capability-live");
  await runTurn("capability-retry");await runTurn("historical-alias");
  await runTurn("reorder");await runTurn("capability-deny");await runTurn("capability-sandbox");
  await runTurn("late-sandbox-create");await runTurn("late-sandbox-prompt");
  await runTurn("late-role-create");await runTurn("late-role-prompt");
  for(const age of ["fresh","restore"])for(const mode of ["parent","project","permission","missing","omit"])await runTurn("child-"+age+"-"+mode);
  for(const age of ["create","send","recovery","recovery-late","send-late"])await runTurn("archive-"+age);
  await runTurn("ordinary-ok");
  await runTurn("late-503-create");await runTurn("late-503-prompt");
  await runTurn("probe-hang-create");await runTurn("probe-hang-prompt");
  await runTurn("orphan-reply");
  await runTurn("drift-create");await runTurn("drift-prompt");
  await runTurn("conflicting-direct");await runTurn("conflicting-log");await runTurn("empty-roster");
  await runTurn("conflicting-read");
  await runTurn("conflicting-restart");
  await runTurn("conflicting-tool");await runTurn("conflicting-tool-restart");
  {
    const fresh={...template({id:"A",agent:"teamagent-plan",prompt:"inspect",timeoutMs:200}),timeoutMs:2400};
    const first=stub(()=>{},{preflight:()=>new Promise(()=>{})});
    const test={root,session:id(),plan:fresh,adapter:first},start=Date.now();
    const hold=await runWorkflow(test);
    assert.equal(hold.state,"blocked");assert.equal(hold.dispatches,0);assert.equal(first.calls.length,0);
    assert(Date.now()-start<1800);
    const next=stub(()=>{},{preflight:async()=>"",prompt:async()=>({state:"finished",text:"ok",completedAt:Date.now()})});
    assert.equal((await runWorkflow({...test,adapter:next})).state,"passed");assert.equal(next.calls.length,1);
  }
  {
    let sent=0,again=false;
    const adapter=stub(()=>{},{
      prepare:async()=>{if(again)await pause(500)},lookup:async()=>({state:"empty"}),
      prompt:async()=>again?(sent++,{state:"finished",text:"ok",completedAt:Date.now()}):{state:"probe-unavailable"}
    });
    const run={root,session:id(),plan:template({id:"slow",agent:"teamagent-plan",prompt:"review",timeoutMs:250}),adapter};
    const hold=await runWorkflow(run);assert.equal(hold.state,"blocked");again=true;
    const result=await runWorkflow(run);assert.equal(result.state,"passed");assert.equal(sent,1);
    assert.equal(result.tasks[0].childId,hold.tasks[0].childId);assert.equal(result.dispatches,1);assert.equal(adapter.calls.length,1);
  }
  {
    const split={id:"split",requireDifferentReview:true,tasks:[
      {id:"permanent",kind:"planning",prompt:"A"},{id:"transient",kind:"planning",prompt:"B"},
      {id:"oldReview",kind:"review",prompt:"A review",dependsOn:["permanent"]},
      {id:"newReview",kind:"review",prompt:"B review",dependsOn:["transient"]}]};
    let retry=false;
    const resumed=stub(()=>{},{
      expectedRoute:t=>{if(retry&&["permanent","oldReview"].includes(t.id))throw Error("retired");
        return t.agent==="teamagent-review"?"three/audit":"two/plan"},
      preflight:async t=>t.id==="permanent"?"unsupported":!retry?{retryImage:true}:"",
      prompt:async(c,t)=>({state:"finished",turnRouteVerified:true,completedAt:Date.now(),route:resumed.expectedRoute(t),
        text:t.id==="newReview"?'TEAMAGENT_AUDIT {"taskId":"newReview","decision":"PASS","reason":"ok","evidence":["task:transient"]}':"sample"})
    });
    const entry={root,session:id(),plan:split,adapter:resumed};await runWorkflow(entry);
    retry=true;const live=await runWorkflow(entry);
    assert.deepEqual(live.tasks.map(t=>t.state),["failed","passed","blocked","passed"]);
  }
  await runTurn("ordinary");await runTurn("permissions");
  await runTurn("dup-serial");await runTurn("dup-parallel");
  for(const mode of ["consent-create","consent-prompt","consent-ok"])await runTurn(mode);
  const oldSession=id(),oldPlan=template(task("legacyProof")),oldAdapter=stub(t=>save(t.id+".json",{n:42}));
  await runWorkflow({root,session:oldSession,plan:oldPlan,adapter:oldAdapter});
  const oldPath=ledgerFile(root,oldSession),prior=readLedger(oldPath);prior.protocol=2;prior.version=1;delete prior.leadTurnVerified;
  const archived=JSON.stringify(prior);fs.writeFileSync(oldPath,archived);save("legacyProof.json",{n:9});
  await runWorkflow({root,session:oldSession,plan:oldPlan,adapter:oldAdapter});assert.equal(fs.readFileSync(oldPath,"utf8"),archived);
  for(const change of ["changed-route","changed-rule","changed-late"])await runTurn(change);
  for(const r of ["teamagent-review","teamagent-plan"]){
    const shifted=await runTurn(r);assert.equal(shifted.state,"blocked");assert(shifted.tasks.some(t=>t.reason?.includes("路由")));
  }
  cases.push("teamagent_run checks earlier assistant messages on both reviewer and producer turns");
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
  let linked, pulse,latePrompts=0,lateCreates=0;
  adapter=stub(()=>{},{
    create:async (t,key)=>{lateCreates++;linked={key,id:id()};await pause(140);return linked.id},
    findChild:async(t,key)=>key===linked.key?linked.id:null,
    lookup:async()=>({state:"empty"}),prompt:async(child,t)=>{
      latePrompts++;assert.equal(child,linked.id);save(t.id+".json",{n:42});return {state:"finished",completedAt:Date.now()};
    }
  });
  const held=id(),latePlan=template({...task("latecreate"),timeoutMs:100});
  assert.equal((await runWorkflow({root,session:held,plan:latePlan,adapter})).state,"uncertain");
  await pause(80);
  const late=await runWorkflow({root,session:held,plan:latePlan,adapter});
  assert.equal(late.tasks[0].childId,linked.id);assert.equal(late.tasks[0].state,"passed");assert.equal(late.dispatches,1);
  await runWorkflow({root,session:held,plan:latePlan,adapter});assert.equal(latePrompts,1);assert.equal(lateCreates,1);
  const overdue=id();const lateResponse=template({...task("overdue"),timeoutMs:100});
  const delayed=stub(()=>{}, {prompt:async()=>{await pause(140);pulse=Date.now();save("overdue.json",{n:42});return {state:"finished",completedAt:pulse}},
    lookup:async()=>({state:"finished",completedAt:pulse})});
  await runWorkflow({root,session:overdue,plan:lateResponse,adapter:delayed});await pause(80);
  assert.equal((await runWorkflow({root,session:overdue,plan:lateResponse,adapter:delayed})).tasks[0].state,"failed");
  cases.push("late creation correlated to original child; late completion cannot pass across restart");
  console.log(JSON.stringify({status:"PASS",cases},null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
