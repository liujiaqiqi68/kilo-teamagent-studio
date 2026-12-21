"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
// Exercise the OS lock and durable ledger across an actual process death. Kilo is replaced
// only for this crash-window test; workflow-native.py exercises the live session API.
const assert=require("node:assert/strict");
const fs=require("node:fs"), os=require("node:os"), path=require("node:path");
const {spawn}=require("node:child_process"), {randomUUID}=require("node:crypto");
const wait=ms=>new Promise(ok=>setTimeout(ok,ms));

async function child(ext,box,session,mode){
  lab.source(ext);lab.owned(box);
  const root=path.join(box,"project");process.env.LOCALAPPDATA=path.join(box,"profile");
  const {runWorkflow}=require(path.join(ext,"workflow.cjs"));
  const ref={A:"ses_a0000001",B:"ses_b0000002"};
  const plan={id:"after-restart",timeoutMs:60000,tasks:["A","B"].map(name=>({
    id:name,agent:"teamagent-api",prompt:name,dependsOn:name==="B"?["A"]:[],
    checks:[{path:name+".json",pointer:"/count",equals:7,fresh:true}]
  }))};
  const marker=path.join(box,"pause");
  if(mode.startsWith("solo"))plan.tasks.pop();
  let ready=false;
  const strict=["check-routing","change-routing"].includes(mode);
  if(strict){
    plan.requireDifferentReview=true;
    plan.tasks[1]={id:"B",agent:"teamagent-review",prompt:"check",dependsOn:["A"]};
  }
  const adapter={
    prepare:async()=>{if(mode.endsWith("-deny"))throw Error("policy unavailable");ready=true},
    tracksSubmission:true,
    leadTurnVerified:true,leadRoute:"demo/lead",
    expectedRoute:t=>strict&&(mode==="change-routing"||t.id==="B")?"demo/audit":"test/worker",
    async create(t,key,active,begin){
      assert(ready);
      if((mode==="solo"||mode==="last"&&t.id==="B")){fs.writeFileSync(marker,"pre-create");await new Promise(()=>{})}
      if((mode==="pre-create"||mode==="check-routing")&&t.id==="A"){fs.writeFileSync(marker,"pre-create");await new Promise(()=>{})}
      begin();
      fs.appendFileSync(path.join(box,"sent"),t.id+"\n");
      if(mode==="before-id" && t.id==="A"){
        fs.writeFileSync(marker,"before-id");await new Promise(()=>{});
      }
      return ref[t.id];
    },
    async prompt(id,t,message,ticket,active,begin){
      if(mode==="checking"&&t.id==="A"){fs.writeFileSync(marker,message);await new Promise(()=>{})}
      if(mode==="empty"&&t.id==="A")assert.equal(message,fs.readFileSync(marker,"utf8"));
      begin();
      fs.writeFileSync(path.join(root,t.id+".json"),'{"count":7}');
      if(mode==="after-send" && t.id==="A"){
        fs.writeFileSync(marker,id);await new Promise(()=>{});
      }
      return {state:"finished",route:"test/worker",completedAt:Date.now()};
    },
    async lookup(id){
      assert.equal(id,ref.A);
      if(mode==="empty")return {state:"empty"};
      return mode==="confirm"?{state:"finished",route:"test/worker",completedAt:Date.now()}:{state:"unknown"};
    },
    async abort(){}
  };
  const state=await runWorkflow({root,session,plan,adapter});
  process.stdout.write(JSON.stringify(state));
}
async function run(){
  if(process.argv[2]==="child")return child(...process.argv.slice(3));
  const ext=lab.source(process.argv[2]||path.join(__dirname,"../extension"));
  for(const mode of ["pre-create","before-id","checking","after-send","check-routing","solo","last"]){
    const box=lab.scratch("team-crash-");fs.mkdirSync(path.join(box,"project"));
    const session="ses_"+randomUUID();
    function start(mode){
      const p=spawn(process.execPath,[__filename,"child",ext,box,session,mode],{windowsHide:true});
      let out="",err="";
      p.stdout.on("data",bytes=>out+=bytes);p.stderr.on("data",bytes=>err+=bytes);
      const done=new Promise((ok,fail)=>{p.once("error",fail);p.once("exit",(code,signal)=>ok({code,signal,out,err}))});
      return {p,done};
    }
    const first=start(mode);
    try{
      for(let i=0;i<220&&!fs.existsSync(path.join(box,"pause"));i++)await wait(25);
      assert(fs.existsSync(path.join(box,"pause")),"fixture did not reach intended crash window");
    }finally{first.p.kill("SIGKILL");await first.done}
    const read=async kind=>{
      const result=await start(kind).done;assert.equal(result.code,0,result.err);
      return JSON.parse(result.out);
    };
    if(mode==="solo"||mode==="last"){
      assert.equal((await read(mode+"-deny")).state,"blocked");
      const log=path.join(box,"sent");
      assert.equal(fs.existsSync(log)?fs.readFileSync(log,"utf8"):"",mode==="solo"?"":"A\n");
      assert.equal((await read(mode+"-ok")).state,"passed");
      assert.equal(fs.readFileSync(log,"utf8"),mode==="solo"?"A\n":"A\nB\n");continue;
    }
    if(mode==="check-routing"){
      const result=await read("change-routing");
      assert.equal(result.state,"blocked");assert.equal(result.dispatches,0);
      assert(!fs.existsSync(path.join(box,"sent")));assert(!fs.existsSync(path.join(box,"project","A.json")));continue;
    }
    if(mode==="checking"||mode==="pre-create"){
      const resumed=await read(mode==="checking"?"empty":"fresh");assert.equal(resumed.state,"passed");assert.equal(resumed.dispatches,2);
      assert.equal(fs.readFileSync(path.join(box,"sent"),"utf8"),"A\nB\n");continue;
    }
    const observed=await read("unconfirmed");
    assert.equal(observed.state,"uncertain");
    assert.equal(fs.readFileSync(path.join(box,"sent"),"utf8"),"A\n");
    const resolved=await read("confirm");
    if(mode==="after-send"){
      assert.equal(resolved.state,"passed");assert.equal(resolved.dispatches,2);
      assert.equal(fs.readFileSync(path.join(box,"sent"),"utf8"),"A\nB\n");
    }else{
      assert.equal(resolved.state,"uncertain");assert.equal(resolved.dispatches,1);
      assert.equal(fs.readFileSync(path.join(box,"sent"),"utf8"),"A\n");
    }
  }
  console.log(JSON.stringify({status:"PASS",processes_killed_at_four_durable_boundaries:true,
    missing_child_id_no_replay:true,original_child_receipt_resumed_downstream:true,adapter:"synthetic"}));
}
run().catch(e=>{console.error(e);process.exitCode=1});
