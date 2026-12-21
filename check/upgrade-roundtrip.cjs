"use strict";
// Exercise actual packaged runtime modules in a disposable profile. No editor or model is launched.
const lab=require("./testlab.cjs");
lab.start(__filename);
const assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
(async()=>{
  const root=await fs.realpath(lab.scratch("teamagent-roundtrip-"));
  process.env.LOCALAPPDATA=path.join(root,"profile");
  process.env.XDG_CONFIG_HOME=path.join(root,"config");
  const old=lab.source(process.argv[2]),next=lab.source(process.argv[3]);
  const project=path.join(root,"示例"),user=path.join(process.env.XDG_CONFIG_HOME,"kilo");
  const studio=path.join(user,"teamagent-studio"),markers=path.join(studio,"projects");
  const role=path.join(project,".kilo","agents","teamagent.md");
  await fs.mkdir(path.dirname(role),{recursive:true});await fs.writeFile(role,"custom role");
  const prefs={version:1,lead:"a/custom",vision:"b/image",planning:"d/plan",review:"c/review",
    effort:{lead:"max",vision:null,planning:"ultra",review:"high"}};
  await require(path.join(old,"effort.cjs")).saveProfile(prefs);
  async function install(ext,version,expected){
    assert.equal(JSON.parse(await fs.readFile(path.join(ext,"package.json"))).version,version);
    const {prepareBridge,modules}=require(path.join(ext,"trusted-runtime.cjs"));
    assert.equal(await prepareBridge(project,path.join(ext,"bridge.js")),expected);
    assert.deepEqual(await require(path.join(ext,"effort.cjs")).readProfile(),prefs);
    assert.equal(await fs.readFile(role,"utf8"),"custom role");
    const names=await fs.readdir(markers);assert.equal(names.length,1);
    const {bundle}=JSON.parse(await fs.readFile(path.join(markers,names[0])));
    assert.match(bundle,/^[a-f0-9]{64}$/);
    for(const mod of modules)assert.deepEqual(await fs.readFile(path.join(studio,"runtimes",bundle,mod)),await fs.readFile(path.join(ext,mod)));
    return bundle;
  }
  const before=await install(old,"1.8.0","added");
  const previous=require(path.join(old,"workflow.cjs")),sessionID="ses_pending_180";
  const legacy=await previous.runWorkflow({root:project,session:sessionID,
    plan:{id:"paused",tasks:[{id:"read",kind:"planning",prompt:"read"}]},
    adapter:{create:async()=>"ses_unknown_job",prompt:async()=>({state:"unknown"})}});
  assert.equal(legacy.state,"uncertain");
  const priorFile=previous.ledgerFile(project,sessionID),original=await fs.readFile(priorFile);
  assert.equal(JSON.parse(original).protocol,2);
  const middle=process.argv[4]?lab.source(process.argv[4]):null;
  const interim=middle?await install(middle,"1.8.1","added"):null;
  const after=await install(next,"1.9.0","added");assert.notEqual(after,interim);assert.notEqual(before,after);
  let sends=0;
  const never=async()=>{sends++;throw Error("no dispatch")};
  const messageID="msg_checkHistory",parentID="msg_original";
  const client={session:{get:async()=>({data:{id:sessionID,directory:project}}),
    messages:async()=>({data:[{info:{id:parentID,sessionID,role:"user"},parts:[{type:"text",text:"check"}]},
      {info:{id:messageID,sessionID,parentID,role:"assistant",agent:"teamagent",providerID:"one",modelID:"lead"}}]}),
    create:never,prompt:never}};
  const tools=require(path.join(next,"workflow-tools.cjs")).createWorkflowTools(client,project).tool;
  const history=JSON.parse(await tools.teamagent_run.execute({},{sessionID,messageID,agent:"teamagent"}));
  assert.match(history.auditStatus,/旧版记录只读/);assert.equal(sends,0);assert.deepEqual(await fs.readFile(priorFile),original);
  assert.equal(await install(next,"1.9.0","installed"),after);
  const wf=require(path.join(next,"workflow.cjs")),ses="ses_rollBackAgent01";
  const plan={id:"audit",requireDifferentReview:true,tasks:[{id:"scope",kind:"planning",prompt:"scope"},
    {id:"inspect",kind:"review",dependsOn:["scope"],prompt:"check scope"}]};
  const adapter={leadRoute:"one/lead",leadTurnVerified:true,expectedRoute:t=>t.id==="scope"?"two/author":"three/audit",
    create:async t=>"ses_checkRole_"+t.id,prompt:async(id,t,m,ticket,active,start,capture)=>{
      const receiptDigest=require("node:crypto").createHash("sha256").update(m).digest("hex");capture(receiptDigest);
      return {state:"finished",route:adapter.expectedRoute(t),receiptDigest,
        turnRouteVerified:true,completedAt:Date.now(),text:t.id==="scope"?"report":'TEAMAGENT_AUDIT {"taskId":"inspect","decision":"PASS","reason":"ok","evidence":["task:scope"]}'};
    }};
  const args={root:project,session:ses,plan,adapter};
  assert.equal((await wf.runWorkflow(args)).state,"passed");
  const file=wf.ledgerFile(project,ses),rec=wf.readLedger(file);
  rec.state="running";rec.dispatches=1;rec.rows[1]={id:"inspect",state:"queued"};await fs.writeFile(file,JSON.stringify(rec));
  let calls=0;adapter.expectedRoute=()=>"two/author";adapter.create=adapter.prompt=async()=>{calls++;throw Error("no dispatch")};
  assert.equal((await wf.runWorkflow(args)).state,"blocked");assert.equal(calls,0);
  const frozen=await fs.readFile(file);assert(wf.readLedger(file).dispatchHold);
  assert.equal(await install(old,"1.8.0","added"),before);
  await require(path.join(old,"workflow.cjs")).runWorkflow(args);
  assert.equal(calls,0);assert.deepEqual(await fs.readFile(file),frozen);
  if(middle){
    assert.equal(await install(middle,"1.8.1","added"),interim);
    assert.equal(await install(next,"1.9.0","added"),after);
    assert.deepEqual(await fs.readFile(file),frozen);assert.equal(calls,0);
  }
  const report={status:"PASS",interim,scope:"isolated Node modules only",before,after,oldQueueReadOnly:true,sends,repeatInstallStable:true,rollback:true,customRolePreserved:true,manualSettingsPreserved:true};
  await fs.writeFile(path.join(lab.evidence(),"upgrade-roundtrip.json"),JSON.stringify(report,null,2));
  console.log("Runtime upgrade, repeat and rollback PASS");
})().catch(e=>{console.error(e);process.exitCode=1});
