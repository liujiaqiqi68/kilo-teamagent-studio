"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
const assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const {pathToFileURL}=require("node:url"),{openFeed}=require("../extension/host.cjs");
const {requestTracker}=require("../extension/sdk-compat.cjs");
const delay=ms=>new Promise(ok=>setTimeout(ok,ms));
(async()=>{
 const box=await fs.realpath(lab.scratch("teamagent-observation-"));
 process.env.LOCALAPPDATA=path.join(box,"private");
 const root=path.join(box,"project"),other=path.join(box,"other");await fs.mkdir(root);await fs.mkdir(other);
 const id="ses_rootSynthetic123",kid="ses_childSynthetic123",foreign="ses_foreignSynthetic123";
 let now=Date.now()-45000;
 const rootSession={id,agent:"teamagent",directory:root,time:{created:now-10,updated:now}};
 const child={id:kid,parentID:id,agent:"teamagent-api",directory:root,time:{created:now-2,updated:now}};
 const outside={id:foreign,agent:"teamagent",directory:other,time:{created:now,updated:now}};
 const assistant=(agent,finish,t,error=false)=>({info:{id:"msg_a"+t,role:"assistant",agent,time:{created:t-1,completed:t},finish,...(error?{error:{name:"fixture"}}:{})},parts:[]});
 let children=[],messages=[assistant("teamagent","stop",now)],state="idle",asks=[],questions=[];
 const api={session:{
   status:async()=>({data:{[id]:{type:state}}}),list:async()=>({data:[rootSession]}),
   get:async({path:p})=>({data:p.id===id?rootSession:p.id===kid?child:outside}),
   messages:async({path:p})=>({data:p.id===id?messages:[assistant("teamagent-api","stop",now)]}),
   children:async({path:p})=>({data:p.id===id?children:[]})
 },permission:{list:async()=>({data:asks})},question:{list:async()=>({data:questions})}};
 const bridge=(await import(pathToFileURL(path.resolve(__dirname,"../extension/bridge.js")).href)).default;
 let seq=0,last,hooks;const feed=await openFeed(root,{onState:s=>{seq++;last=s},onWaiting(){}});
 async function wait(pred){for(let i=0;i<150;i++){if(last&&pred(last))return last;await delay(65)}throw Error("Expected observation missing: "+JSON.stringify({state:last?.root?.state,connection:last?.connection,compat:last?.compatibility,noDispatch:last?.noDispatch}))}
 async function change(fn,event){const n=seq;fn();await hooks.event({event:event||{type:"message.updated",properties:{info:{sessionID:id}}}});return wait(()=>seq>n)}
 async function stop(){if(hooks)await hooks.event({event:{type:"server.instance.disposed",properties:{directory:root}}})}
 try{
  hooks=await bridge.server({directory:root,client:api});
  assert((await wait(s=>s.root?.state==="finished")).noDispatch);
  const invalid=[[{...child,parentID:"ses_wrongParent123"}],[{...child,parentID:undefined}],[{...child,directory:other}],[{id:kid,parentID:id}],[{...child,id:"bad"}]];
  for(const rows of invalid){
    const s=await change(()=>{children=rows});
    assert.equal(s.connection,"offline");assert.notEqual(s.noDispatch,true);assert(s.compatibility.invalidResponses.includes("session.children"));
    assert(!JSON.stringify(s).includes(other));
  }
  let s=await change(()=>{children=[child]});assert.equal(s.connection,"ready");assert.equal(s.noDispatch,false);assert.equal(s.children.length,1);assert(!s.compatibility.invalidResponses.includes("session.children"));
  children=[];
  const errorAt=Date.now();
  s=await change(()=>{}, {type:"session.error",properties:{sessionID:id,timestamp:errorAt,error:{name:"fixture"}}});
  assert.equal(s.root.state,"incomplete");assert.equal(s.noDispatch,false);assert.equal(s.root.ended,null);
  now=errorAt+50;s=await change(()=>{rootSession.time.updated=now;messages=[assistant("teamagent","stop",now)]});assert.equal(s.root.state,"finished");assert(s.noDispatch);
  now+=100;
  s=await change(()=>{rootSession.time.updated=now;messages=[assistant("teamagent","error",now,true)]});
  assert.equal(s.root.state,"failed");
  s=await change(()=>{state="busy";rootSession.time.updated=now+2;messages.push({info:{id:"msg_newUser",role:"user",agent:"teamagent",time:{created:now+2}},parts:[]})});
  assert.equal(s.root.state,"busy");assert.equal(s.root.ended,null);assert.equal(s.noDispatch,false);
  now+=300;s=await change(()=>{state="idle";rootSession.time.updated=now;messages=[assistant("teamagent","error",now)]});
  assert.equal(s.root.state,"failed");assert.equal(s.root.ended,now);assert.equal(s.noDispatch,false);
  // The time a model fails can be minutes after it started, while time.completed is still absent.
  const eventAt=Date.now();const startedAt=eventAt-180000;
  const fault=stamp=>({type:"session.error",properties:{sessionID:id,timestamp:stamp,error:{name:"fixture"}}});
  s=await change(()=>{
    rootSession.time.updated=eventAt;messages=[{info:{id:"msg_slow",role:"assistant",agent:"teamagent",time:{created:startedAt},error:{name:"fixture"}},parts:[]}];
  },fault(eventAt));
  assert.equal(s.root.state,"failed");assert.equal(s.root.issueAt,eventAt);assert.equal(s.root.issueTurn,"msg_slow");
  assert.equal(require("../extension/fish-state.cjs").read(s,[]).kind,"issue");
  s=await change(()=>{},fault(startedAt+1000));assert.equal(s.root.issueAt,eventAt);
  s=await change(()=>{rootSession.time.updated=eventAt+5;messages=[{info:{id:"msg_next",role:"assistant",agent:"teamagent",time:{created:eventAt+5}},parts:[]}];});
  assert.equal(s.root.state,"waiting");assert(!s.root.issueAt);
  s=await change(()=>{},fault(startedAt+1000));assert.equal(s.root.state,"waiting");
  const late=Date.now(),owner="msg_user_fixture",event=stamp=>({type:"session.error",properties:{sessionID:id,timestamp:stamp}});
  s=await change(()=>{rootSession.time.updated=late;messages=[{info:{id:owner,role:"user",agent:"teamagent",time:{created:late-4000}},parts:[]}];},event(late));
  assert.equal(s.root.state,"incomplete");assert.equal(s.root.issueEventAt,late);assert.equal(s.root.issueUser,owner);assert.equal(s.root.issueTurn,"");
  s=await change(()=>{messages=[{info:{id:"msg_failed_fixture",parentID:owner,role:"assistant",agent:"teamagent",error:true,finish:"error",time:{created:late-3800,completed:late+10}},parts:[]}];});
  assert.equal(s.root.state,"failed");assert.equal(s.root.issueEventAt,late);assert.equal(s.root.issueTurn,"msg_failed_fixture");assert.equal(s.root.issueUser,owner);
  s=await change(()=>{messages=[{info:{id:"msg_follow_fixture",parentID:owner,role:"assistant",agent:"teamagent",error:true,finish:"error",time:{created:late+15,completed:late+30}},parts:[]}];});
  assert.equal(s.root.issueTurn,"msg_follow_fixture");assert.equal(s.root.issueEventAt,0);
  now=Date.now();
  // A new observer attaches after requests already exist. Reset selection as a real operator can.
  await stop();feed.select(id);last=null;
  now+=100;rootSession.time.updated=now;messages=[assistant("teamagent","stop",now)];children=[child];
  asks=[{id:"one",sessionID:kid},{id:"one",sessionID:kid},{id:"outside",sessionID:foreign}];
  questions=[{id:"two",sessionID:kid},{id:"no-wait",sessionID:id,blocking:false}];
  hooks=await bridge.server({directory:root,client:api});
  s=await wait(v=>v.watch===id&&v.root?.id===id);assert.equal(s.roots.find(r=>r.id===id).attention,2);assert.equal(s.children[0].state,"approval");
  assert.deepEqual(s.compatibility.pendingCoverage,{approval:"list+events",question:"list+events"});
  assert(!JSON.stringify(s).includes(foreign));
  s=await change(()=>{asks=[]},{type:"permission.replied",properties:{sessionID:kid,requestID:"one"}});
  assert.equal(s.roots[0].attention,1);assert.equal(s.children[0].state,"question");
  s=await change(()=>{questions=[]},{type:"question.replied",properties:{sessionID:kid,requestID:"two"}});
  assert.equal(s.roots[0].attention,0);assert.equal(s.children[0].state,"finished");
  // A stale response completing after an explicit reply must never recreate the question.
  let finish;const racing=requestTracker({question:{list:()=>new Promise(ok=>{finish=ok})}},root,f=>f(undefined));
  const scan=racing.refresh();racing.event({type:"question.replied",properties:{sessionID:kid,requestID:"race"}});
  finish({data:[{id:"race",sessionID:kid}]});await scan;assert.equal(racing.requests.size,0);
  const limited=requestTracker({},root,f=>f(undefined));await limited.refresh();assert.deepEqual(limited.coverage(),{approval:"events-only",question:"events-only"});
  const result={status:"PASS",invalidOrForeignChildNeverMeansZero:true,malformedTreeShapes:invalid.length,subsequentValidTreeRecovers:true,
   errorAfterSuccessBlocksOldCompletion:true,newNativeStopRecovers:true,newUserTurnDoesNotInheritOldFailure:true,terminalFinishErrorWithoutErrorObjectFails:true,longTurnUsesActualErrorTime:true,outOfOrderErrorsDoNotRegressOrRevive:true,provisionalUserEventAttachedOnceToRealAssistant:true,
   startupPendingQuestionAndPermissionRebuilt:true,repliedOneRetainsOther:true,crossProjectRequestsIgnored:true,stalePendingResponseDoesNotResurrectReply:true,missingOptionalListReportsEventOnly:true};
  const out=path.join(lab.evidence(),"observer-boundaries.json");await fs.mkdir(path.dirname(out),{recursive:true});await fs.writeFile(out,JSON.stringify(result,null,2)+"\n");
  console.log("Observer boundaries PASS",out);
 }finally{await stop();await feed.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
