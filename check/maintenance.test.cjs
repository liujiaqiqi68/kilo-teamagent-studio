"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {probe,requestTracker}=require("../extension/sdk-compat.cjs");
const {highest,chooseEffort}=require("../extension/effort-picker.cjs");
const {summary}=require("../extension/workflow.cjs");
const {handoff}=require("../extension/handoff.cjs");
const sessionID="ses_maintenanceRoot",local="mock-project";
const session=Object.fromEntries(["status","list","get","messages","children"].map(k=>[k,async()=>{}]));
const make=api=>requestTracker(api,local,fn=>fn(new AbortController().signal));
const event=(type,p,field="properties")=>({id:"evt_opaque",type,[field]:{sessionID,...p}});
const asked={id:"req_1",metadata:{text:"PRIVATE_SENTINEL"}},reply={requestID:"req_1"};
test("a verified tree resolves its own previously unassigned wait before automatic selection",()=>{
  const {combine}=require("../extension/panel-state.cjs");
  const root={id:sessionID,state:"finished",ended:20,updated:20},other={id:"ses_otherWindow",state:"busy",updated:50};
  const k="b".repeat(32);
  const a={owner:2,instance:"old",snapshot:{at:70,connection:"ready",root,roots:[root],partialTree:true,
    children:[{id:"ses_waiting123",parent:root.id,state:"approval",pendingRefs:[{key:k,kind:"approval"}]}],
    unassignedKeys:[k],treeWaitKeys:[k],treeActivity:false}};
  const b={owner:1,instance:"busy",snapshot:{at:90,connection:"ready",root:other,roots:[other],children:[]}};
  const selected=combine([b,a],1);assert.equal(selected.root.id,root.id);assert(!selected.partialTree);
  assert.equal(selected.roots.find(x=>x.id===root.id).attention,1);
  b.snapshot.watch=other.id;assert.equal(combine([a,b],1).root.id,other.id);
});
test("a completed root newer than an observer sample releases local follow to other live work",()=>{
  const {combine}=require("../extension/panel-state.cjs");
  const a={id:"ses_staleLocal",state:"busy",working:true,rootActive:true,updated:15};
  const b={id:"ses_liveOther",state:"busy",working:true,rootActive:true,updated:17};
  const done={id:a.id,state:"finished",ended:50,updated:50,working:false};
  const p={instance:"old",owner:1,snapshot:{at:20,connection:"ready",root:a,roots:[a],children:[]}};
  const q={instance:"now",owner:2,snapshot:{at:65,connection:"ready",root:b,roots:[done,b],children:[]}};
  const s=combine([p,q],1);assert.equal(s.root.id,b.id);assert(!s.roots.find(r=>r.id===a.id).working);
  q.snapshot.at=40;assert.equal(combine([q,p],1).root.id,b.id);
  p.snapshot.at=60;assert.equal(combine([q,p],1).root.id,a.id);
  p.snapshot.at=50;assert.equal(combine([q,p],1).root.id,a.id);
  const concurrent={...q,snapshot:{...q.snapshot,root:done,roots:[done]}};
  for(const pair of [[p,concurrent],[concurrent,p]])assert.equal(combine(pair,1).root.state,"busy");
});
test("arrival time for an unclocked event cannot erase a later numbered event with a source timestamp",t=>{
  t.mock.timers.enable({apis:["Date"],now:200});
  const p=probe({session}),a=event("session.error",{}),b={...event("session.error",{timestamp:150}),id:"evt_next_clock"};
  p.event(a);const row={time:{created:50}},seen=p.errorEvidence(sessionID,row);
  t.mock.timers.tick(10);p.event(b);const second=p.errorEvidence(sessionID,row);
  assert.notEqual(second.signature,seen.signature);assert.equal(second.localTime,false);
  p.event(a);p.event(b);assert.deepEqual(p.errorEvidence(sessionID,row),second);
});
test("first scoped close seen by a peer invalidates the waiting snapshot exactly once",()=>{
  const q=make({}),rev=q.revision();q.event(event("permission.v2.replied",reply));
  assert.equal(q.revision(),rev+1);assert.equal(q.closed().length,1);
  q.event(event("permission.replied",reply));assert.equal(q.revision(),rev+1);
});
test("a session deletion before discovery also suppresses replayed requests and stale list rows",async()=>{
  const other="ses_otherRoot0001";
  const q=make({permission:{list:async()=>({data:[{sessionID,...asked}]})}});
  q.event(event("session.deleted",{info:{id:sessionID}}));
  q.event(event("question.v2.asked",asked));q.event(event("question.asked",{sessionID:other,...asked}));await q.refresh();
  assert.equal(q.requests.size,1);assert.equal(q.bySession().get(other),"question");
});
test("unrelated replies cannot starve an authoritative list",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  let done;
  const q=make({permission:{list:async()=>({data:[{sessionID,...asked}]})},v2:{permission:{request:{
    list:({location})=>new Promise(resolve=>{done=()=>resolve({data:{location,data:[]}})})
  }}}});
  for(let i=0;i<3;i++){
    const scan=q.refresh();q.event(event("permission.v2.replied",{requestID:"other"+i}));done();await scan;
    assert.equal(q.bySession().get(sessionID),"approval");assert.equal(q.requests.size,1);t.mock.timers.tick(5000);
  }
});
test("an unavailable sole source cannot be replaced by an empty list from the other protocol",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  for(const version of [1,2]){
    let status;
    const data=[{sessionID,...asked}],down=()=>({error:true,response:{status}});
    const q=make({permission:{list:async()=>version===1&&status?down():{data:version===1?data:[]}},
      v2:{permission:{request:{list:async({location})=>version===2&&status?down():{data:{location,data:version===2?data:[]}}}}}});
    await q.refresh();
    for(status of [503,404,405]){
      t.mock.timers.tick(6000);await q.refresh();assert.equal(q.bySession().get(sessionID),"approval");
    }
    status=0;data.pop();t.mock.timers.tick(6000);await q.refresh();assert.equal(q.requests.size,0);
  }
});
test("the only confirming list survives alternating outage and unsupported responses",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  for(const confirming of [1,2]){
    let phase=0;
    const result=(v,location)=>{
      const origin=v===confirming;
      if((phase===1&&!origin)||(phase===2&&origin))return {error:true,response:{status:phase===1?503:404}};
      const rows=!phase&&origin?[{sessionID,...asked}]:[];
      return {data:v===1?rows:{location,data:rows}};
    };
    const q=make({question:{list:async()=>result(1)},v2:{question:{request:{list:async({location})=>result(2,location)}}}});
    await q.refresh();q.event(event(confirming===1?"question.v2.asked":"question.asked",asked));
    for(phase of [1,2]){t.mock.timers.tick(6000);await q.refresh();assert(q.bySession().has(sessionID))}
    q.event(event("question.replied",reply));assert.equal(q.requests.size,0);
  }
});
test("unsupported versus failed lists do not depend on the HTTP error body",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  for(const status of [404,405,503])for(const error of [undefined,"",{}]){
    let rows=[{...asked,sessionID}];
    const q=make({question:{list:async()=>({data:rows})},
      v2:{question:{request:{list:async()=>({error,response:{status}})}}}});
    await q.refresh();q.event(event("question.v2.asked",asked));rows=[];t.mock.timers.tick(6000);await q.refresh();
    assert.equal(q.requests.size,status===503?1:0);
  }
});
test("an unavailable peer list preserves a newer mirrored event and scoped reply wins",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  let rows=[{sessionID,...asked}];
  const q=make({permission:{list:async()=>({data:rows})},
    v2:{permission:{request:{list:async()=>({error:true,response:{status:503}})}}}});
  await q.refresh();q.event(event("permission.v2.asked",asked));rows=[];t.mock.timers.tick(6000);await q.refresh();
  assert(q.bySession().has(sessionID));assert.equal(q.coverage().approval,"list-unavailable");
  q.event(event("permission.v2.replied",reply));assert.equal(q.requests.size,0);
});
test("a mirrored source time is applied before merging success across observers",()=>{
  const {combine}=require("../extension/panel-state.cjs");
  const host=(i,t,sig)=>({instance:i,owner:1,snapshot:{at:1100,roots:[],children:[],connection:"ready",
    root:{id:sessionID,state:sig?"incomplete":"finished",ended:sig?null:t,issueEventAt:sig?t:0,
      issueLocalTime:i==="local",issueSignature:sig?.repeat(32)}}});
  const a=host("local",1000,"a"),b=host("source",500,"a"),c=host("done",800),d=host("new",900,"b");
  const anonymous=structuredClone(a);delete anonymous.snapshot.root.issueSignature;
  const pair=probe({session}),userClock=probe({session});
  const e=event("session.error",{}),info={role:"assistant",finish:"stop",time:{created:10,completed:800}};
  pair.event(e);userClock.event({...e,properties:{...e.properties,timestamp:500}});
  const raw=pair.errorEvidence(sessionID,info);assert(!userClock.errorEvidence(sessionID,info).pending);
  const local=structuredClone(a),verified=structuredClone(c);
  Object.assign(local.snapshot.root,{issueSignature:raw.signature,issueEventAt:raw.at});
  verified.snapshot.eventClocks=userClock.eventClocks();
  for(const order of [[verified,local],[local,verified]])assert.equal(combine(order,1).root.state,"finished");
  assert.equal(combine([anonymous,c],1).root.state,"finished");
  assert.equal(combine([c,anonymous],1).root.state,"finished");
  const after=structuredClone(anonymous);
  Object.assign(after.snapshot.root,{issueStart:100,stopAt:800,issueAt:1000});
  for(const pair of [[after,c],[c,after]]){
    const pending=combine(pair,1);
    assert.equal(pending.root.state,"incomplete");
    assert.equal(require("../extension/fish-state.cjs").read(pending,[]).kind,"issue");
    assert.equal(combine([...pair,host("later",1050)],1).root.state,"finished");
  }
  for(const p of [[a,b,c],[b,c,a],[c,a,b],[b,a,c],[c,b,a],[a,c,b]]){
    assert.equal(combine(p,1).root.state,"finished");
    const newest=combine([...p,d],1).root;assert.equal(newest.issueEventAt,900);
    assert(!newest.tiedIssues?.some(r=>r.issueEventAt===500));
  }
});
test("unclocked replay first seen by one observer before recovery cannot reopen it at another",t=>{
  t.mock.timers.enable({apis:["Date"],now:1500});
  const {combine}=require("../extension/panel-state.cjs");
  const e=event("session.error",{}),x=probe({session}),y=probe({session});
  x.event(e);t.mock.timers.tick(500);y.event(e);
  const success={role:"assistant",finish:"stop",time:{created:100,completed:1750}};
  function packet(instance,p){
    const f=p.errorEvidence(sessionID,success);
    const outcome=f.pending?{state:"incomplete",stopAt:1750,issueSignature:f.signature,issueEventAt:f.at,issueAt:f.at,issueLocalTime:f.localTime}:
      {state:"finished",ended:1750};
    return {instance,owner:1,snapshot:{connection:"ready",at:2000,root:{id:sessionID,...outcome},children:[],roots:[],eventClocks:p.eventClocks()}};
  }
  const a=packet("a",x),b=packet("b",y);
  const tied=probe({session});
  tied.event(e);assert(!tied.errorEvidence(sessionID,{...success,time:{created:10,completed:2000}}).pending);
  const exact=structuredClone(a);exact.snapshot.eventClocks=[[b.snapshot.root.issueSignature,-1750]];
  assert.equal(combine([exact,b],1).root.state,"finished");
  const cache=new Set();combine([a],1,cache);
  const replay=combine([b],1,cache);
  assert.equal(replay.root.state,"finished");assert.equal(replay.root.ended,1750);
  assert.notEqual(require("../extension/fish-state.cjs").read(replay,[]).kind,"issue");
  const z=probe({session});z.event(e);
  t.mock.timers.tick(150);
  z.event({...e,id:undefined,properties:{...e.properties,timestamp:2100}});
  const mixed=packet("c",z),fresh=z.errorEvidence(sessionID,success);
  mixed.snapshot.root.issuePeers=fresh.peers;
  for(const order of [[a,mixed],[mixed,a],[mixed]])assert.equal(combine(order,1,cache).root.issueEventAt,2100);
  for(const list of [[a,b],[b,a]])assert.equal(combine(list,1).root.state,"finished");
  const evicted=structuredClone(b);
  evicted.snapshot.eventClocks=[];Object.assign(evicted.snapshot.root,{issueAt:1500,issueEventAt:1500});
  a.snapshot.eventClocks=[];
  for(const list of [[evicted,b,a],[b,a,evicted],[a,b,evicted]])assert.equal(combine(list,1).root.state,"finished");
  const clear=structuredClone(a);
  clear.snapshot.eventClocks=[[b.snapshot.root.issueSignature,1850]];
  assert.equal(combine([b,evicted,clear],1).root.state,"incomplete");
  const full=structuredClone(b);
  full.snapshot.eventClocks=Array.from({length:4096},(_,i)=>[i.toString(16).padStart(32,"0"),-1999]);
  for(const order of [[evicted,a,full],[full,a,evicted]]){
    assert.equal(combine(order,1).root.state,"finished");
    assert.equal(combine([clear,...order],1).root.state,"incomplete");
  }
  y.event({...e,id:"evt_distinct"});assert.equal(combine([a,packet("b",y)],1).root.state,"incomplete");
  assert.equal(combine([packet("b",y)],1,cache).root.state,"incomplete");
});
test("a later sample of an old fault does not erase the new event on the same turn",()=>{
  const {combine}=require("../extension/panel-state.cjs"),fish=require("../extension/fish-state.cjs");
  const row={id:sessionID,state:"failed",updated:5,issueTurn:"msg_F"};
  const report=(instance,at,eventAt)=>({instance,owner:1,snapshot:{at,connection:"ready",children:[],roots:[],
    root:{...row,issueAt:eventAt,issueEventAt:eventAt,issueSignature:instance.repeat(32)}}});
  const a=report("a",80,11),b=report("b",75,12),first=fish.read(a.snapshot,[]).notice;
  const both=combine([a,b],1);assert.equal(both.root.issueEventAt,12);
  const second=fish.read({...both,petSeen:[first]},[]).notice;assert(second&&second!==first);
  assert.notEqual(fish.read({...both,petSeen:[first,second]},[]).kind,"issue");
  b.snapshot.root.issueTurn="";
  a.snapshot.root.updated=6;
  for(const pair of [[a,b],[b,a]]){
    const pending=combine(pair,1);assert.equal(pending.root.issueEventAt,12);
    const latest=fish.read({...pending,petSeen:[first]},[]).notice;assert(latest);
    assert.notEqual(fish.read({...pending,petSeen:[first,latest]},[]).kind,"issue");
  }
  const success=report("c",90,0);success.snapshot.root={...row,state:"finished",updated:88,ended:88};
  assert.equal(combine([a,b,success],1).root.state,"finished");
  const journal=report("d",100,0);journal.snapshot.root={...row,updated:40,issueAt:10,ended:10};
  for(const pair of [[journal,b],[b,journal]])assert.equal(combine(pair,1).root.issueEventAt,12);
  assert.equal(combine([journal,b,success],1).root.state,"finished");
  const overlay=report("b",90,12);
  const older=report("f",95,90);Object.assign(older.snapshot.root,{issueStart:2,issueLocalTime:true,ended:8});
  const newer=report("d",91,0);newer.snapshot.root={...row,issueTurn:"msg_next",issueStart:50,ended:80,issueAt:80,updated:80};
  for(const pair of [[older,newer],[newer,older]])assert.equal(combine(pair,1).root.issueTurn,"msg_next");
  for(const pair of [[older,success],[success,older]])assert.equal(combine(pair,1).root.state,"finished");
  older.snapshot.root.issueLocalTime=false;older.snapshot.root.issueTurn="";older.snapshot.root.ended=null;
  assert.equal(combine([older,success],1).root.state,"failed");
  overlay.snapshot.root.pendingRefs=[{kind:"approval",key:"a".repeat(32)}];
  assert.equal(combine([a,overlay,b],1).root.state,"approval");
});
test("mirrored asks retain concurrent list evidence and respect local legacy answers",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  let resolve;
  const q=make({permission:{list:async()=>({data:[]})},
    v2:{permission:{request:{list:()=>new Promise(ok=>{resolve=ok})}}}});
  let round=q.refresh();q.event(event("permission.asked",asked));
  resolve({data:{location:{directory:local},data:[{...asked,sessionID}]}});await round;
  t.mock.timers.tick(6000);round=q.refresh();resolve({error:true,response:{status:503}});await round;
  assert(q.bySession().has(sessionID));
  const only=make({});only.event(event("permission.asked",asked));
  only.event({type:"permission.replied",properties:reply});only.event(event("permission.v2.asked",asked));
  assert.equal(only.requests.size,0);assert.equal(only.closed().length,0);
});
test("a new protocol can restore a provisionally missing request, never a confirmed close",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  const q=make({permission:{list:async()=>({data:[]})}});
  q.event(event("permission.asked",asked));t.mock.timers.tick(6000);await q.refresh();assert.equal(q.requests.size,0);
  q.event(event("permission.v2.asked",asked));q.event(event("permission.v2.asked",asked));
  assert.equal(q.requests.size,1);q.event(event("permission.replied",reply));q.event(event("permission.v2.asked",asked));
  assert.equal(q.requests.size,0);
  const p=probe({session}),a=event("session.error",{error:{}}),b={...a,id:"evt_new"};
  const failed={role:"assistant",id:"msg_old",time:{created:100,completed:106000},finish:"error"};
  p.event(a);assert(p.errorEvidence(sessionID,failed).linked);assert(p.errorEvidence(sessionID,failed).localTime);
  p.event(b);p.event(a);assert(p.errorEvidence(sessionID,{time:{created:106000}}).pending);
  assert(!p.errorEvidence(sessionID,{time:{created:107000}}).pending);
});
test("a late reply without session identity cannot guess after the ownership cache wraps",()=>{
  const q=make({});
  q.event(event("question.asked",asked));
  q.event(event("question.asked",{...asked,sessionID:"ses_otherRoot0001"}));
  for(let i=0;i<8192;i++)q.event(event("question.asked",{id:"other"+i}));
  q.event(event("question.v2.asked",asked));
  q.event(event("question.replied",{...reply,sessionID:undefined}));
  assert.equal(q.requests.size,8194);assert.equal(q.closed().length,0);
});
test("approved v2 envelopes, mirrored requests, denial, malformed and unknown events",()=>{
  const observer=probe({session}),q=make({});
  const accept=e=>{assert.equal(observer.event(e),true,e.type);q.event(e)};
  accept(event("permission.v2.asked",asked));accept(event("permission.asked",asked));
  assert.equal(q.requests.size,1);
  accept(event("question.v2.asked",asked,"data"));assert.equal(q.bySession().get(sessionID),"approval");
  accept(event("permission.v2.replied",reply));assert.equal(q.bySession().get(sessionID),"question");
  accept(event("question.v2.rejected",reply,"data"));assert.equal(q.requests.size,0);
  accept(event("question.v2.asked",{id:"req_2"}));accept(event("question.v2.replied",{requestID:"req_2"}));
  accept(event("permission.updated",{id:"legacy"}));assert.equal(q.requests.size,1);
  accept(event("permission.replied",{permissionID:"legacy"}));assert.equal(q.requests.size,0);
  accept(event("permission.v2.asked",{...asked,id:"req_3",blocking:false}));assert.equal(q.requests.size,0);
  assert.equal(observer.snapshot().status,"available");
  assert.equal(observer.event(event("permission.v2.asked",{})),false);
  assert.equal(observer.event(event("question.v3.asked",asked)),false);
  assert.equal(observer.snapshot().status,"limited");
  assert(!JSON.stringify([observer.snapshot(),...q.requests.values()]).includes("PRIVATE_SENTINEL"));
});
test("v2 typed list, reply race, v1 empty vs v2 waiting, missing list and deletion",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  let rows=[{sessionID,...asked}],queries=0,finish;
  const list=async({location},{signal})=>{
    assert.equal(location.directory,local);assert(signal);queries++;
    return {data:{location,data:rows}};
  };
  const q=make({permission:{list:async()=>({data:[]})},v2:{permission:{request:{list}}}});
  await q.refresh();assert.equal(queries,1);assert.equal(q.bySession().get(sessionID),"approval");
  assert(!JSON.stringify([...q.requests]).includes("PRIVATE_SENTINEL"));
  t.mock.timers.tick(5000);await q.refresh();assert.equal(q.requests.size,1);
  rows=[];t.mock.timers.tick(5000);await q.refresh();assert.equal(q.requests.size,0);
  const live=make({permission:{list:async()=>({data:[]})}});
  live.event(event("permission.v2.asked",asked));t.mock.timers.tick(6000);await live.refresh();
  assert.equal(live.requests.size,1);live.event(event("session.deleted",{info:{id:sessionID}}));assert.equal(live.requests.size,0);
  const race=make({v2:{question:{request:{list:()=>new Promise(ok=>{finish=ok})}}}});
  const flight=race.refresh();race.event(event("question.v2.replied",reply));
  finish({data:{location:{directory:local},data:[{sessionID,...asked}]}});await flight;assert.equal(race.requests.size,0);
  const wrong=make({v2:{question:{request:{list:async()=>({data:{location:{directory:"wrong"},data:[{sessionID,...asked}]}})}}}});
  await wrong.refresh();assert.equal(wrong.requests.size,0);assert.equal(wrong.coverage().question,"list-unavailable");
});
test("a replayed event without a timestamp cannot revive a resolved error or mask a new one",t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  const p=probe({session}),e=event("session.error",{error:{text:"PRIVATE_SENTINEL"}});
  const fixed={id:"msg_fixed",role:"assistant",time:{created:101000,completed:102000},finish:"stop"};
  p.event(e);assert.equal(p.errorEvidence(sessionID,{time:{created:100}}).pending,true);
  t.mock.timers.tick(5000);assert.equal(p.errorEvidence(sessionID,fixed).pending,false);
  p.event(e);assert.equal(p.errorEvidence(sessionID,fixed).pending,false);
  p.event({...e,id:"evt_second"});assert.equal(p.errorEvidence(sessionID,fixed).pending,true);
  t.mock.timers.tick(2000);p.event(e);assert.equal(p.errorEvidence(sessionID,fixed).at,105000);
});
test("unscoped legacy replies resolve only unique requests of the right kind",()=>{
  const p=probe({session}),other="ses_anotherProject";
  for(const type of ["permission.replied","question.replied","question.rejected"]){
    const q=make({}),answer={type,properties:reply},ask=type.split(".")[0]+".asked";
    q.event(event(ask,asked));assert(p.event(answer));q.event(answer);assert.equal(q.requests.size,0);
    for(let n=0;n<8192;n++)q.event(event(ask,{...asked,id:"rotate_"+n,sessionID:"ses_forPressure"}));
    q.event(event(ask,{...asked,sessionID:other}));
    q.event(event(ask.replace(".asked",".v2.asked"),asked));
    assert(q.bySession().has(sessionID)&&q.bySession().has(other));assert.equal(q.closed().length,0);
    assert(p.knownTurn("idle","stop",other,10));
    const w=make({});
    w.event(event(ask,asked));w.event(event(ask,{...asked,sessionID:other}));w.event(answer);
    assert.equal(w.requests.size,2);
    w.event(event(type,reply));w.event(answer);assert(w.bySession().has(other));
    const v2=make({});
    v2.event(event(ask.replace(".asked",".v2.asked"),asked));v2.event(answer);
    assert(v2.bySession().has(sessionID));
    v2.event(event(ask,asked));v2.event(answer);assert.equal(v2.requests.size,0);
  }
});
test("lost event observers cannot prove closure, and foreign rows stay out of every surface",()=>{
  const {combine}=require("../extension/panel-state.cjs"),fish=require("../extension/fish-state.cjs");
  const token=id=>require("node:crypto").createHash("sha256").update("work|"+id).digest("hex").slice(0,32);
  const root={id:sessionID,state:"finished",ended:1},key="e".repeat(32);
  const make=(instance,more)=>({instance,owner:1,snapshot:{at:3,connection:"ready",root,roots:[root],children:[],noDispatch:true,...more}});
  const b=make("b",{compatibility:{pendingCoverage:{approval:"events-only"}}}),feed=new Set();
  const a=make("a",{roots:[{...root,requestKeys:[key]}],waitSources:[[key,token(root.id)]]});
  const turnover=new Set();
  for(let i=0;i<129;i++){
    const open=Array.from({length:256},(_,n)=>(i*256+n).toString(16).padStart(32,"0"));
    assert.equal(combine([make("b",{roots:[{...root,requestKeys:open}]})],1,turnover).roots[0]?.attention,256);
    assert(combine([b],1,turnover).noDispatch);
  }
  for(const [category,restored] of [["archivedSources",true],["excludedSources",false]]){
    const history=new Set();
    const veto=make("v",{roots:[],root:null,connection:"waiting",[category]:[token(root.id)]});
    assert(!combine([a,veto],1,history).root);
    const resumed=combine([make("a",{...a.snapshot,at:6})],1,history);
    assert.equal(!!resumed.root,restored);
    if(restored)assert.equal(resumed.roots[0].attention,1);
  }
  assert.equal(combine([a,b],1,feed).roots[0].attention,1);
  const lost=combine([b],1,feed);
  assert(lost.partialTree&&!lost.noDispatch);assert.match(lost.hint,/待办/);
  const offline=combine([],1,feed);
  assert(offline?.lostWait&&!offline.noDispatch&&!fish.read(offline,[]).target);
  const conflict=new Set();
  const overlap=new Set(),claim=make("z",{roots:[{...root,requestKeys:[key]}]});
  combine([make("a",{conflictedKeys:[key],unassignedKeys:[key],waitSources:[[key,token(root.id)]]})],1,overlap);
  const uncertain=combine([claim],1,overlap);
  assert(uncertain.unassignedWait&&!uncertain.roots[0].attention);
  assert.equal(combine([a,claim],1,overlap).roots[0].attention,0);
  assert.equal(combine([make("a",{...a.snapshot,at:4}),claim],1,overlap).roots[0].attention,1);
  combine([make("a",{conflictedKeys:[key]}),b],1,conflict);
  assert(combine([b],1,conflict).lostWait);
  assert(combine([make("b",{closedRequestKeys:[key]})],1,conflict).noDispatch);
  const other={...root,id:"ses_secondRoot"};
  for(const watch of ["",other.id]){
    const gap=combine([make("b",{root:other,roots:[other],watch})],1,feed);
    assert(gap.partialTree&&!gap.noDispatch&&!gap.roots[0].attention);
    assert.match(gap.hint,/待办/);assert(!fish.read(gap,[]).target);
  }
  assert(combine([make("b",{closedRequestKeys:[key]})],1,feed).noDispatch);
  for(const watch of ["",other.id]){
    const store=new Set(),peer=make("b",{root:other,roots:[other],watch});
    combine([make("a",{unassignedKeys:[key]}),peer],1,store);
    const pending=combine([peer],1,store);
    assert(!pending.noDispatch&&!fish.read(pending,[]).target);assert.match(pending.hint,/待办/);
    peer.snapshot.closedRequestKeys=[key];assert(combine([peer],1,store).noDispatch);
  }
  const child={id:"ses_otherProject",parent:root.id,state:"approval",title:"DO_NOT_SHOW",model:"DO_NOT_SHOW",
    pendingRefs:[{key,kind:"approval"}],beforePending:{state:"busy"}};
  const sid=token(child.id),negative=make("n",{excludedSources:[sid],unassignedKeys:[key],waitSources:[[key,sid]]});
  const stale=make("s",{children:[child],waitSources:[[key,sid]],roots:[{...root,activeChildren:[child.id],working:true}]});
  const grand={...child,id:"ses_grandChild",parent:child.id};
  const deep=make("deep",{children:[{...child,state:"finished",pendingRefs:[]},grand],waitSources:[[key,token(grand.id)]],
    roots:[{...root,activeChildren:[grand.id],working:true,requestKeys:[key]}]});
  const veto=make("deny",{excludedSources:[sid]});
  const clash=make("clash",{ancestry:[[token(other.id),sid]]});
  const moving={...child,state:"finished",pendingRefs:[]},empty=new Set();
  combine([make("one",{children:[moving,{...moving,id:grand.id,parent:moving.id}]})],1,empty);
  const moved={at:8,root:other,roots:[other],ancestry:clash.snapshot.ancestry,confirmedParentKeys:[sid]};
  combine([make("two",{...moved,children:[{...moving,parent:other.id}]})],1,empty);
  const oldPath=combine([b],1,empty);
  const conflictCache=new Set(),wait={waitSources:[[key,sid]]};
  combine([make("old",{...wait,conflictedKeys:[key],ambiguousSources:[sid]})],1,conflictCache);
  const proof={...moved,...wait,children:[{...child,parent:other.id}]};
  const latest=make("next",proof);
  for(const at of [1,9]){
    const memory=new Set();
    combine([make("prior",{excludedSources:[token(other.id)]})],1,memory);
    const p=make("new",{watch:root.id,at:12,roots:[root,{...other,requestKeys:[key]}],ownerTimes:{[token(other.id)]:at}});
    const view=combine([p],1,memory);
    assert.equal(view.root.id,root.id);
    assert.equal(view.roots.find(r=>r.id===other.id)?.attention,at===9?1:undefined);
  }
  const isolated=new Set(),live=make("checked",{...proof,ownerTimes:{[sid]:8}});
  combine([negative],1,isolated);
  const cleared=combine([live],1,isolated);
  assert.equal(cleared.children.length,1);assert.equal(cleared.roots[0].attention,1);
  assert(!combine([negative,live],1,isolated).children.length);
  const recheck=make("checked",{...live.snapshot,at:12,ownerTimes:{[sid]:11}});
  assert.equal(combine([recheck],1,isolated).roots[0].attention,1);
  const early=make("early",{...stale.snapshot,at:120,confirmedParentKeys:[sid],ownerTimes:{[sid]:121}});
  const delayed=make("delayed",{...proof,at:100,ownerTimes:{[sid]:140}});
  for(const pair of [[early,delayed],[delayed,early]]){
    const h=new Set();combine([early],1,h);
    const cached=make("early",{...wait,connection:"offline",at:180,root:null,roots:[{...root,requestKeys:[key]}]});
    for(const view of [combine(pair,1,h),combine([delayed,cached],1,h)]){
      assert.equal(view.root.id,other.id,"use lookup time");assert.equal(view.roots.find(r=>r.id===other.id).attention,1);
      assert.equal(fish.read(view,view.children).kind,"ask");
    }
  }
  const pinned=make("pin",{...stale.snapshot,watch:root.id});
  const newer=make("parent",{watch:root.id,root:null,roots:[],connection:"waiting",at:20,
    ancestry:[[token(other.id),token(root.id)]],confirmedParentKeys:[token(root.id)]});
  for(const order of [[pinned,newer],[newer,pinned]]){
    const h=new Set();combine([pinned],1,h);
    for(const v of [combine(order,1,h),combine([pinned],1,h)])
      assert(!v.root&&!v.children.length&&!v.roots.length&&!v.workflow,"former root suppressed");
    assert(combine([make("pin",{...pinned.snapshot,at:21})],1,h).root);
  }
  for(const close of [false,true]){
    const history=new Set(),a1=make("a1",{...wait,roots:[{...root,requestKeys:[key]}]});
    const a2=make("a2",{...wait,root:other,roots:[{...other,requestKeys:[key]}]});
    for(const [x,y] of [[a1,a2],[a2,a1]]){
      const record=new Set();combine([x],1,record);
      const v=combine([y],1,record);
      assert(v.unassignedWait&&!v.roots[0].attention&&!fish.read(v,[]).target,"different frames");
      assert.equal(combine([latest],1,record).roots[0].attention,1);
    }
    const held=new Set();
    assert(combine([a1,latest],1,held).unassignedWait);
    assert(combine([latest],1,held).unassignedWait,"unchanged confirmation");
    assert.equal(combine([make("next",{...proof,at:11})],1,held).roots[0].attention,1);
    const heartbeat=make("a1",{...a1.snapshot,connection:"offline",root:null,at:14});
    const lag=new Set();
    combine([make("a1",{...stale.snapshot,confirmedParentKeys:[sid]})],1,lag);
    combine([heartbeat],1,lag);
    for(const v of [combine([latest],1,lag),combine([heartbeat,latest],1,lag)])
      assert.equal(v.roots.find(r=>r.id===other.id).attention,1,"heartbeat is not proof");
    for(const view of [[heartbeat,latest],[latest,heartbeat]]){
      const memo=new Set();combine([a1],1,memo);
      for(const row of [combine(view,1,memo),combine(view,1,memo)]){
        assert.equal(row.roots.find(r=>r.id===other.id).attention,1);assert(!row.roots.find(r=>r.id===root.id).attention);
      }
      assert(!combine([heartbeat],1,memo).roots[0].attention);
    }
    const offline=make("a2",{...wait,at:4,connection:"offline",root:null,roots:[],unassignedKeys:[key]});
    for(const v of [combine([a1,a2],1,history),combine([a1,offline],1,history)])
      assert(v.unassignedWait&&!v.roots.some(r=>r.attention),"offline observer is not a resolution");
    const v=combine(close?[make("z",{closedRequestKeys:[key]})]:[latest],1,history);
    assert(!v.unassignedWait&&v.roots[0].attention===Number(!close));
  }
  for(const pair of [[stale,latest],[latest,stale]]){
    const history=new Set();
    combine([stale],1,history);combine([latest],1,history);
    for(const v of [combine(pair,1,history),combine([latest],1,history)]){
      assert.equal(v.root.id,other.id);assert.equal(v.roots.find(r=>r.id===other.id).attention,1);
      assert(!v.roots.find(r=>r.id===root.id)?.working);
    }
    const later=make("s",{...stale.snapshot,at:10});
    assert(!combine([later,latest],1,history).children.length);
  }
  assert(!combine([make("first",{...proof,at:5,confirmedParentKeys:[]})],1,conflictCache).roots[0].attention);
  for(const at of [8,9])assert.equal(combine([make("new",{...proof,at})],1,conflictCache).roots[0].attention,1,"renewed wait");
  assert(oldPath.noDispatch,"old path retired");
  for(const exclude of [true,false]){
    const history=new Set();
    combine([stale],1,history);
    if(exclude)combine([make("v",{excludedSources:[token(root.id)]})],1,history);
    else{
      combine([clash],1,history);
      const v=combine([stale],1,history);
      assert(!v.children.length&&!v.roots[0].attention&&!v.roots[0].working&&!fish.read(v,[]).target,"sequential parents");
    }
    const current=make("q",{at:8,root:other,roots:[other],children:[{...child,parent:other.id}],
      waitSources:[[key,sid]],ancestry:clash.snapshot.ancestry,confirmedParentKeys:[sid]});
    const restored=combine([current],1,history);
    assert(restored.children.length===1&&restored.roots[0].attention===1,"verified replacement "+exclude);
  }
  for(const pair of [[clash,stale],[stale,clash]]){
    const memory=new Set();
    for(const view of [combine(pair,1,memory),combine([stale],1,memory)])
      assert(!view.children.length&&!view.roots[0].working&&!view.roots[0].attention);
    const resolved=make("s",{...stale.snapshot,at:9,confirmedParentKeys:[sid]});
    assert.equal(combine([resolved],1,memory).children.length,1);
  }
  const down=make("down",{root:null,connection:"offline",incompleteTree:{root:token(root.id),children:[sid,token(grand.id)]},
    ancestry:[[token(root.id),sid],[sid,token(grand.id)]]});
  assert(!combine([down,veto],1).partialTree);
  const peer={id:"ses_localSibling",parent:root.id,state:"finished"};
  const sparse=make("deep",{...deep.snapshot,children:[peer]});
  const remoteRoot={id:"ses_anotherView",state:"finished"};
  const remote=make("r",{...deep.snapshot,children:[],root:remoteRoot,watch:remoteRoot.id,
    ancestry:[[token(root.id),sid],[sid,token(grand.id)]]});
  for(const group of [[veto,remote],[remote,veto]]){
    const cache=new Set();
    for(const s of [combine(group,1,cache),combine([remote],1,cache)]){
      assert(!s.roots[0].attention&&!s.roots[0].working);
      assert(!fish.read(s,[]).target);
    }
  }
  const ok=make("newstatus",{at:500,workflowAt:600,workflow:{auditStatus:"复核通过"}});
  for(const workflow of [null,{auditStatus:"回执不完整"}])for(const workflowAt of [600,700]){
    const newer=make("fresh",{at:300,workflowAt,workflow});
    for(const pair of [[ok,newer],[newer,ok]])assert.equal(combine(pair,1).workflow,workflow);
  }
  for(const pair of [[veto,sparse],[sparse,veto]]){
    const seen=new Set();combine([deep],1,seen);
    for(const view of [combine(pair,1,seen),combine([sparse],1,seen)]){
      assert(!view.roots[0].attention&&!view.roots[0].working&&!fish.read(view,view.children).target);
      assert.deepEqual(view.children.map(r=>r.id),[peer.id]);
    }
  }
  for(const order of [[veto,deep],[deep,veto]]){
    const memo=new Set();
    for(const view of [combine(order,1,memo),combine([deep],1,memo)]){
      assert(!view.roots[0].attention&&!view.roots[0].working&&!view.children.length);
      assert(!fish.read(view,[]).target);
    }
  }
  assert(combine([negative,b],1).noDispatch);
  const overflow=new Set(),full=combine([make("n",{scopeFull:true}),stale],1,overflow);
  assert(!full.root&&!full.children.length&&!full.noDispatch);assert.match(full.hint,/上限/);
  assert(!combine([stale],1,overflow).root);
  const scopeCache=new Set(),keys=Array.from({length:16384},(_,i)=>i.toString(16).padStart(32,"0"));
  combine([make("x",{excludedSources:[sid,...keys.slice(0,8192)]}),make("y",{excludedSources:keys.slice(8192)}),stale],1,scopeCache);
  assert(!combine([stale],1,scopeCache).children.length);
  for(const pair of [[negative,stale],[stale,negative]]){
    const scope=new Set(),s=combine(pair,1,scope);
    assert(s.unassignedWait&&!s.noDispatch&&!s.children.length&&!s.roots[0].working);
    assert(!fish.read(s,s.children).target);
    assert(!JSON.stringify([s,require("../extension/handoff.cjs").handoff(s,s.children)]).includes("DO_NOT_SHOW"));
    assert(!combine([stale],1,scope).children.length);
    assert.equal(combine([make("n",{excludedSources:[]}),stale],1,scope).children.length,1);
  }
});
test("positive close evidence wins against a continuously reporting stale observer",()=>{
  const {combine}=require("../extension/panel-state.cjs");
  const row={id:sessionID,state:"finished",updated:1,ended:1};
  const ref="1".repeat(32),second="2".repeat(32);
  const packet=(instance,refs,closed,at)=>{
    const root=refs.length?{...row,state:"approval",ended:null,pendingRefs:refs,beforePending:{state:"finished",ended:1}}:row;
    return {instance,owner:1,snapshot:{connection:"ready",at,root,children:[],roots:[{...root,requestKeys:refs.map(x=>x.key)}],closedRequestKeys:closed}};
  };
  const req={key:ref,kind:"approval"},more={key:second,kind:"question"};
  const open=packet("watch",[req,more],[],21),drop=packet("delete",[],[],22),closedPeer=new Set();
  open.snapshot.waitSources=[[ref,"a".repeat(32)],[second,"b".repeat(32)]];
  drop.snapshot.deletedSources=["a".repeat(32)];
  for(const group of [[drop,open],[open]]){
    const s=combine(group,1,closedPeer);assert.equal(s.roots[0].attention,1);assert.equal(s.root.state,"question");
  }
  const lost=packet("lost",[],[],100);
  Object.assign(lost.snapshot,{root:null,connection:"offline",roots:[],unassignedKeys:[second]});
  const gap=combine([lost],1);assert(gap.partialTree&&gap.unassignedWait);assert(!JSON.stringify(gap).includes(second));
  const isolated={...lost,snapshot:{...lost.snapshot,unassignedKeys:[],unlocatedKeys:["c".repeat(32)]}};
  assert(combine([isolated],1).partialTree);
  const zero=packet("zero",[],[],120),fish=require("../extension/fish-state.cjs");
  zero.snapshot.noDispatch=true;
  const unknown=combine([lost,zero],1);
  assert(unknown.unassignedWait&&unknown.partialTree&&!unknown.noDispatch);
  assert.equal(fish.read(unknown,[]).target,null);assert.match(unknown.hint,/归属/);
  const live=combine([lost,packet("known",[more],[],110)],1);
  assert(!live.unassignedWait);assert.equal(fish.read(live,[]).kind,"ask");
  lost.snapshot.closedRequestKeys=[second];assert(!combine([lost,zero],1).unassignedWait);
  const digest=id=>require("node:crypto").createHash("sha256").update("work|"+id).digest("hex").slice(0,32);
  const child={id:"ses_partialTree",parent:sessionID,state:"finished",ended:110};
  lost.snapshot.incompleteTree={root:digest(sessionID),children:[digest(child.id)]};
  const partial=combine([zero,lost],1);
  assert(partial.partialTree&&!partial.noDispatch);assert.equal(fish.read(partial,[]).kind,"unknown");
  assert(!require("../extension/handoff.cjs").handoff(partial,[]).includes("实派 0"));
  zero.snapshot.children=[child];assert(!combine([zero,lost],1).partialTree);
  const cache=new Set(),empty=packet("empty",[],[],122),failure=packet("failure",[],[],125);
  empty.snapshot.noDispatch=true;Object.assign(failure.snapshot,{connection:"offline",root:null,roots:[]});
  assert.equal(combine([zero,empty],1,cache).children.length,1);
  const held=combine([empty,failure],1,cache);assert(held.partialTree&&!held.noDispatch);
  assert(combine([empty,failure],1,new Set()).noDispatch);
  assert(combine([empty,{...empty,instance:zero.instance}],1,cache).noDispatch);
  combine([zero,empty],1,cache);
  failure.snapshot.deletedSources=[digest(child.id)];assert(combine([empty,failure],1,cache).noDispatch);
  for(const order of [[failure,lost],[lost,failure],[lost]]){
    const gone=combine(order,1,cache);assert(!gone.partialTree);assert(!gone.incompleteTree);
  }
  const stale={...zero,snapshot:{...zero.snapshot,children:[{...child,state:"busy",ended:null}],
    roots:[{...row,activeChildren:[child.id],working:true}]}};
  assert(combine([stale,empty,failure],1,cache).noDispatch);
  failure.snapshot.unlocatedKeys=[digest(child.id)];
  assert(combine([empty,failure],1,cache).noDispatch);
  failure.snapshot.unlocatedKeys.push(digest("ses_aliveChild"));
  assert(combine([empty,failure],1,cache).partialTree);
  const old=packet("old",[req],[],99),fresh=packet("fresh",[],[ref],20);
  const negative=packet("negative",[],[],44);negative.snapshot.connection="offline";
  negative.snapshot.root=null;negative.snapshot.roots=[];negative.snapshot.excludedSources=["d".repeat(32)];
  const claimed=structuredClone(old);claimed.snapshot.waitSources=[[ref,"d".repeat(32)]];
  const disputed=combine([negative,claimed],1);
  assert(disputed.unassignedWait);assert(!disputed.roots[0].attention);
  const opposite=structuredClone(old);
  opposite.snapshot.root.id="ses_secondRoot";opposite.snapshot.roots[0].id="ses_secondRoot";
  for(const pair of [[opposite,old],[old,opposite]]){
    const pending=combine(pair,1);assert(pending.unassignedWait&&pending.partialTree);
    assert(pending.roots.every(r=>!r.attention));assert.notEqual(pending.root.state,"approval");
  }
  assert.equal(combine([old,packet("absent",[],[],40)],1).root.state,"approval");
  const resolved=combine([old,fresh],1);assert.equal(resolved.root.state,"finished");assert.equal(resolved.roots[0].attention,0);
  const remain=combine([packet("old",[req,more],[],99),fresh],1);
  assert.equal(remain.root.state,"question");assert.equal(remain.roots[0].attention,1);
  const waiting=packet("pending",[],[],12),recent=packet("recent",[],[],30),remember=new Set();
  Object.assign(waiting.snapshot,{partialTree:true,treeWaitKeys:[ref],treeActivity:false});
  waiting.snapshot.roots[0].requestKeys=[ref];
  recent.snapshot.root={...row,id:"ses_recent000",updated:10};recent.snapshot.roots=[];
  assert.equal(combine([recent,waiting],1,remember).root.id,sessionID);
  combine([waiting,fresh],1,remember);
  assert(!combine([waiting],1,remember).partialTree);
  assert.equal(combine([recent,waiting],1,remember).root.id,"ses_recent000");
  waiting.snapshot.treeActivity=true;assert.equal(combine([waiting],1,remember).partialTree,true);
  const x=packet("x",[],[],5),y=packet("y",[],[ref],15);
  x.owner=3;x.snapshot.root={...row,state:"busy"};
  y.snapshot.root={...row,id:"ses_olderTask"};
  x.snapshot.roots=[{...x.snapshot.root,requestKeys:[ref]},{...y.snapshot.root,requestKeys:[second]}];
  y.snapshot.roots=[{...y.snapshot.root,requestKeys:[]}];
  assert.equal(combine([x,y],3).root.id,y.snapshot.root.id);
  assert.equal(combine([x,y],3).partialTree,true);
  const first=packet("one",[req],[],30);first.snapshot.roots[0].requestKeys.push(second);
  assert.equal(combine([first],1).partialTree,true);
  const another=packet("another",[more],[],29);
  assert.equal(combine([first,another],1).partialTree,false);
  const newer=packet("newer",[],[],99);newer.snapshot.root={...row,ended:97,updated:97};
  assert.equal(combine([newer,first,another],1).root.state,"approval");
  const missing=packet("missing",[],[],65);
  Object.assign(missing.snapshot,{partialTree:true,treeActivity:false,treeWaitKeys:[second]});
  missing.snapshot.roots[0].requestKeys=[second];
  assert.equal(combine([missing,another],1).partialTree,false);
  missing.snapshot.hint="子会话列表尚未同步，请回 Kilo 核对待办。";
  missing.snapshot.compatibility={status:"limited",invalidResponses:["session.ancestry","session.children.pending"]};
  const synced=combine([missing,another],1);assert.equal(synced.hint,"");assert.equal(synced.compatibility.status,"available");
  missing.snapshot.compatibility.invalidResponses.push("session.list");
  assert.deepEqual(combine([missing,another],1).compatibility.invalidResponses,["session.list"]);
  first.snapshot.closedRequestKeys=[second];assert.equal(combine([first],1).partialTree,false);
  const a=packet("own",[],[],60);a.snapshot.noDispatch=true;
  const b=packet("unresolved",[],[],20);b.snapshot.root={...row,id:"ses_otherroot"};b.snapshot.unassignedKeys=[ref];
  assert.equal(combine([a,b],1).noDispatch,false);
  b.snapshot.closedRequestKeys=[ref];assert.equal(combine([a,b],1).noDispatch,true);
});
test("an unscoped reply cannot invalidate authoritative results in flight or propagate a cross-window close",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  let release;
  const a={sessionID,...asked},api={permission:{list:()=>new Promise(ok=>{release=ok})}};
  const q=make(api);q.event(event("permission.asked",asked));const pending=q.refresh();
  q.event({type:"permission.replied",properties:reply});
  assert(q.bySession().has(sessionID));
  release({data:[a,{...a,sessionID:"ses_siblingRoot000"}]});await pending;
  api.permission.list=async()=>({data:[a]});t.mock.timers.tick(6000);await q.refresh();
  assert(q.bySession().has(sessionID));assert.equal(q.closed().length,0);
  const api2={v2:{question:{request:{list:async({location})=>({data:{location,data:[]}})}}}};
  const other=make(api2);other.event(event("question.asked",asked));other.event(event("question.replied",reply));
  await other.refresh();assert.equal(other.coverage().question,"events-only");
  api2.question={list:async()=>({data:[]})};t.mock.timers.tick(5000);await other.refresh();
  assert.equal(other.coverage().question,"list+events");
});
test("working children and scoped closes agree with the displayed root",()=>{
  const {combine}=require("../extension/panel-state.cjs");
  const a={id:sessionID,state:"finished",updated:1},b={id:"ses_remotebusy01",state:"busy",updated:2};
  const packet=(owner,root,opts)=>({instance:String(owner),owner,snapshot:{at:1,connection:"ready",root,children:[],roots:[root],...opts}});
  const local=packet(1,a,{roots:[{...a,working:true}],partialTree:true,treeActivity:true,noDispatch:false});
  const remote=packet(2,b,{});const work=combine([local,remote],1);
  assert.equal(work.root.id,a.id);assert(work.partialTree);assert(!work.noDispatch);
  const key="d".repeat(32);
  remote.snapshot.roots=[{...b,requestKeys:[key]}];assert.equal(combine([local,remote],1).root.id,b.id);
  const old=packet(1,{...a,state:"approval",pendingRefs:[{key,kind:"approval"}],beforePending:a},{roots:[{...a,requestKeys:[key]}],noDispatch:false});
  const done=packet(2,a,{closedRequestKeys:[key],noDispatch:true});
  for(let i=0;i<2;i++)assert.equal(combine([old,done],1).noDispatch,true);
});
test("list evidence restores an inferred close immediately and legacy replies survive v2 reads",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  const row={...asked,sessionID};let v1=[row],v2=[];
  const tracker=make({permission:{list:async()=>({data:v1})},v2:{permission:{request:{list:async({location})=>({data:{location,data:v2}})}}}});
  await tracker.refresh();v1=[];t.mock.timers.tick(5000);await tracker.refresh();assert.equal(tracker.requests.size,0);
  v2=[row];t.mock.timers.tick(5000);await tracker.refresh();assert.equal(tracker.requests.size,1);
  tracker.event(event("permission.asked",asked));assert.equal(tracker.requests.size,1);
  for(const siblings of [false,true]){
    let finish;const q=make({v2:{question:{request:{list:()=>new Promise(ok=>{finish=ok})}}}});
    q.event(event("question.asked",asked));const pending=q.refresh();q.event({type:"question.replied",properties:reply});
    finish({data:{location:{directory:local},data:siblings?[{...row,sessionID:"ses_otherRoot0001"}]:[]}});
    await pending;assert.equal(q.requests.size,siblings?2:0);assert.equal(q.closed().length,0);
  }
});
test("catalogue-only child activity keeps the visible child count pending until corroborated",()=>{
  const {combine}=require("../extension/panel-state.cjs"),r={id:sessionID,state:"finished",updated:50};
  const child={id:"ses_blindChild01",parent:sessionID,state:"busy"};
  const a={owner:1,instance:"a",snapshot:{connection:"offline",at:50,root:null,children:[],roots:[{...r,working:true,activeChildren:[child.id]}]}};
  const b={owner:2,instance:"b",snapshot:{connection:"ready",at:50,root:r,children:[],roots:[r],noDispatch:true}};
  assert.equal(combine([a,b],1).partialTree,true);
  b.snapshot.children.push(child);assert.equal(combine([a,b],1).partialTree,false);
  const past={...child,state:"finished",ended:5};
  b.snapshot.children=[past];const stale=combine([a,b],1);
  assert(stale.partialTree||stale.children[0].state==="busy");
  a.snapshot.roots=[{...r,unreadable:true,working:true,rootActive:true}];b.snapshot.children=[];
  const rootActivity=combine([a,b],1);assert(!rootActivity.noDispatch);
  assert(rootActivity.partialTree||rootActivity.root.state==="busy");
  const key=id=>require("node:crypto").createHash("sha256").update("work|"+id).digest("hex").slice(0,32);
  b.snapshot.children=[child];a.snapshot={...b.snapshot,at:50,children:[],partialTree:true,treeActivity:true,unlocatedActivity:true,unlocatedKeys:[key(child.id)]};
  assert.equal(combine([a,b],1).partialTree,false);
  a.snapshot.unlocatedKeys.push(key("ses_absent00000"));assert.equal(combine([a,b],1).partialTree,true);
  const other={id:"ses_foreignRoot00",state:"finished",updated:5};
  a.snapshot.unlocatedKeys=[key(child.id)];
  for(const ended of [49,50,51]){
    b.snapshot.at=50;b.snapshot.children=[{...past,ended}];
    for(const packets of [[a,b],[b,a]])assert.equal(combine(packets,1).partialTree,ended<=50);
  }
  b.snapshot.at=50;
  b.snapshot.root=other;b.snapshot.roots=[other];b.snapshot.children=[{...past,parent:other.id}];
  assert.equal(combine([a,b],1).partialTree,false);
  b.snapshot.children[0].parent="ses_noParent001";assert.equal(combine([a,b],1).partialTree,true);
});
test("a late unscoped reply cannot create an explicit cross-window close",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  let rows=[{...asked,sessionID}];const q=make({permission:{list:async()=>({data:rows})}});
  await q.refresh();rows=[];t.mock.timers.tick(5500);await q.refresh();assert.equal(q.requests.size,0);
  assert.equal(q.closed().length,0);
  q.event({type:"permission.replied",properties:reply});assert.equal(q.closed().length,0);
  q.event(event("permission.replied",reply));assert.equal(q.closed().length,1);
});
test("host timestamp corrects a previously delivered undated duplicate",t=>{
  t.mock.timers.enable({apis:["Date"],now:1000});
  const p=probe({session}),e=event("session.error",{}),dated={...e,properties:{...e.properties,timestamp:500}};
  const message={id:"msg_ok",role:"assistant",finish:"stop",time:{created:10,completed:800}};
  const localOnly=probe({session});localOnly.event(e);
  const shown=localOnly.errorEvidence(sessionID,message);
  localOnly.event({...dated,id:"evt_earlier"});
  assert.equal(localOnly.errorEvidence(sessionID,message).signature,shown.signature);
  localOnly.event(dated);assert(!localOnly.errorEvidence(sessionID,message).pending);
  for(const info of [message,{...message,finish:"error",time:{created:10,completed:980}}]){
    const m=probe({session}),at=(id,timestamp)=>m.event({...e,id,properties:{...e.properties,timestamp}});
    at("A");at("B",900);at("A",950);
    const latest=m.errorEvidence(sessionID,info);assert.equal(latest.at,950);
    at("C",925);assert.equal(m.errorEvidence(sessionID,info).signature,latest.signature);
  }
  p.event(e);assert(p.errorEvidence(sessionID,message).pending);
  for(const copy of [dated,e,dated]){p.event(copy);assert(!p.errorEvidence(sessionID,message).pending)}
  const q=probe({session});message.time.completed=920;
  q.event(e);const original=q.errorEvidence(sessionID,message);
  q.event({...dated,id:"evt_y",properties:{...dated.properties,timestamp:900}});q.errorEvidence(sessionID,message);
  for(const copy of [{...dated,properties:{...dated.properties,timestamp:950}},e]){
    q.event(copy);const found=q.errorEvidence(sessionID,message);assert.equal(found.at,950);assert.equal(found.signature,original.signature);
  }
});
test("a retained per-session observation survives eviction of its global replay key",t=>{
  t.mock.timers.enable({apis:["Date"],now:1000});
  const p=probe({session}),e=event("session.error",{});
  p.event(e);const later={role:"assistant",finish:"stop",time:{created:500,completed:1100}};
  t.mock.timers.tick(500);assert(!p.errorEvidence(sessionID,later).pending);
  for(let i=0;i<4096;i++)p.event({type:"session.error",id:"other"+i,properties:{sessionID:"ses_anotherProject"}});
  p.event(e);assert(!p.errorEvidence(sessionID,later).pending);
  p.event({...e,id:"evt_new"});assert(p.errorEvidence(sessionID,later).pending);
});
test("only a unique v1-only outage reply can quiet the local window until the next confirming list",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  for(const n of [1,2]){
    const rows=[{...asked,sessionID},{...asked,sessionID:"ses_otherTeam"}].slice(0,n);
    let down=false;
    const q=make({question:{list:async()=>down?{error:true,response:{status:503}}:{data:rows}}});
    await q.refresh();down=true;t.mock.timers.tick(5100);await q.refresh();
    q.event({type:"question.replied",properties:reply});
    assert.equal(q.requests.size,n===1?0:2);assert.equal(q.closed().length,0);
    down=false;t.mock.timers.tick(5100);await q.refresh();assert.equal(q.requests.size,n);
  }
});
test("an unsigned mirror cannot erase a sampled signature for the same failed turn",()=>{
  const p=probe({session});
  const fail={id:"msg_fail",role:"assistant",finish:"error",time:{created:10,completed:90}};
  const fault=(id,timestamp)=>{p.event({id,type:"session.error",properties:{sessionID,timestamp}});return p.errorEvidence(sessionID,fail)};
  const sig=fault("evt_1",30).signature;
  assert.equal(fault(undefined,60).signature,sig);assert.notEqual(fault("evt_2",62).signature,sig);
});
test("an unreadable pending team remains actionable when a different team finishes",()=>{
  const fish=require("../extension/fish-state.cjs");
  const r={id:sessionID,state:"finished"},pending={id:"ses_hidden001",attention:1,unreadable:true};
  for(const connection of ["ready","waiting","offline"])
    assert.equal(fish.read({connection,root:connection==="ready"?r:null,roots:[r,pending]},[]).kind,"ask");
});
test("legacy evidence survives a lost list mirror while the v2 side is still open",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  const tracker=make({permission:{list:async()=>({data:[]})}});
  tracker.event(event("permission.asked",asked));tracker.event(event("permission.v2.asked",asked));
  t.mock.timers.tick(6000);await tracker.refresh();assert.equal(tracker.requests.size,1);
  tracker.event({type:"permission.replied",properties:reply});
  assert.equal(tracker.requests.size,0);assert.equal(tracker.closed().length,0);
});
test("previously confirmed mirrors both need a successful refresh to infer close",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  for(const origin of [1,2])for(const status of [404,405]){
    let current=1;
    const reply=(v,location)=>{
      const rows=current===1?[{...asked,sessionID}]:[];
      return current===2&&v===origin?{response:{status}}:{data:v===1?rows:{location,data:rows}};
    };
    const q=make({permission:{list:async()=>reply(1)},v2:{permission:{request:{list:async({location})=>reply(2,location)}}}});
    await q.refresh();current=2;t.mock.timers.tick(6000);await q.refresh();
    assert.equal(q.requests.size,1);assert.notEqual(q.coverage().approval,"list+events");
    current=3;t.mock.timers.tick(6000);await q.refresh();assert.equal(q.requests.size,0);
  }
});
test("a first ask during an older list read survives even after a prior listing",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  for(const v of [1,2])for(const kind of ["permission","question"])for(const retired of [false,true]){
    let release,first=true;
    const list=async({location})=>{
      const rows=first?[{...asked,sessionID}]:await new Promise(r=>{release=r});
      return {data:v===1?rows:{data:rows,location}};
    };
    const q=make(v===1?{[kind]:{list}}:{v2:{[kind]:{request:{list}}}});
    await q.refresh();first=false;t.mock.timers.tick(6000);
    if(retired){const empty=q.refresh();release([]);await empty;assert(!q.requests.size);t.mock.timers.tick(6000)}
    const pending=q.refresh(),prefix=kind+(v===1?".":".v2.");
    q.event(event(prefix+"asked",asked));release([]);await pending;assert.equal(q.requests.size,1);
    q.event(event(prefix+"replied",reply));q.event(event(prefix+"asked",asked));assert.equal(q.requests.size,0);
  }
});
test("two legal protocol lists fit simultaneously and ignore identical mirrors",async()=>{
  const rows=Array.from({length:2200},(_,i)=>({id:"m"+i,sessionID}));
  const q=make({permission:{list:async()=>({data:rows.slice(0,1100)})},
    v2:{permission:{request:{list:async()=>({data:{location:{directory:local},data:rows.slice(1099)}})}}}});
  await q.refresh();assert.equal(q.requests.size,2200);
});
test("a confirmed mirror can close while v2 list is unavailable, v2-only events survive",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  let rows=[{...asked,sessionID}];
  const q=make({permission:{list:async()=>({data:rows})},
    v2:{permission:{request:{list:async()=>({error:true,response:{status:404}})}}}});
  await q.refresh();assert.notEqual(q.coverage().approval,"list+events");
  q.event(event("permission.v2.asked",asked));q.event(event("permission.asked",asked));
  q.event(event("permission.v2.asked",{id:"v2_only"}));
  rows=[];t.mock.timers.tick(6000);await q.refresh();
  assert.deepEqual([...q.requests.values()].map(x=>x.id),["v2_only"]);
  q.event(event("permission.v2.asked",asked));t.mock.timers.tick(60000);await q.refresh();
  assert.deepEqual([...q.requests.values()].map(x=>x.id),["v2_only"]);
});
test("late unscoped replies and duplicated requests never suppress a live sibling",async t=>{
  t.mock.timers.enable({apis:["Date"],now:100000});
  const other="ses_anotherSession";
  let rows=[{sessionID,...asked},{sessionID:other,...asked}];
  const q=make({question:{list:async()=>({data:rows})}});
  await q.refresh();rows=rows.slice(1);t.mock.timers.tick(5000);await q.refresh();
  q.event({type:"question.replied",properties:reply});
  assert(q.bySession().has(other));
  const a=event("question.v2.asked",{id:"echo"});
  q.event(a);const rev=q.revision();q.event(a);assert.equal(q.revision(),rev);
  q.event(event("question.v2.replied",{requestID:"echo"}));t.mock.timers.tick(5000);await q.refresh();
  assert.notEqual(q.coverage().question,"list+events");assert(q.bySession().has(other));
});
test("explicit strongest uses Ultra above Max and honors provider mappings and manual choices",async()=>{
  assert.equal(highest(["low","max","ultra"]),"ultra");
  assert.equal(highest(["ultra","max"],{ultra:"low",max:"high"}),"max");
  assert.equal(highest(["常规","深度"],{"常规":"max","深度":"ultra"}),"深度");
  const pair={lead:"local/lead",vision:"local/visual",review:"local/check"};
  const old={...pair,effort:{lead:"max",review:"high"}};
  const catalog=[{route:pair.lead,live:true,variants:["max","ultra"]},{route:pair.review,live:true}];
  const result=await chooseEffort(catalog,pair,old,false,async options=>options[0]);
  assert.equal(result.lead,"max");assert.equal(result.review,"high");
});
test("review receipt covers indirect producers and distinguishes missing routes from unrelated work",()=>{
  const roles=[["vision","teamagent-vision",[]],["build","teamagent-api",["vision"]],["other","teamagent-web",[]],["audit","teamagent-review",["build"]]];
  const record={protocol:2,version:1,leadTurnVerified:true,leadRoute:"local/lead",state:"passed",dispatches:4,plan:{id:"check",tasks:roles.map(([id,agent,dependsOn])=>({id,agent,dependsOn}))},
    rows:roles.map(([id],i)=>({id,turnRouteVerified:true,childId:"ses_example000"+i,state:"passed",route:i===1?"local/lead":"local/image",...(i===3?{audit:{decision:"PASS",reason:"ok"}}:{})}))};
  let flow=summary(record);assert.notEqual(flow.auditStatus,"复核通过");
  assert.deepEqual(flow.tasks[3].reviewRoutes.shared,["vision"]);
  const output=handoff({at:Date.now(),connection:"ready",root:{id:sessionID,state:"finished"},children:[],workflow:flow},[]);
  assert(output.includes("共用路由")&&output.includes("vision")&&output.includes("待独立复核"));
  assert.equal(flow.reviewPending,true);assert.equal(flow.tasks[3].reviewPending,true);
  record.rows[0].route="";flow=summary(record);
  assert.deepEqual(flow.tasks[3].reviewRoutes.missing,["vision"]);assert.notEqual(flow.auditStatus,"复核通过");
  record.rows[0].route="other/vision";assert.equal(summary(record).auditStatus,"普通复核已返回");
  record.rows[1].evidence=[{path:"demo.json",sha256:"a".repeat(64)}];
  const snapshot=()=>({root:{id:sessionID,state:"finished"},connection:"ready",compatibility:{status:"available"},
    at:Date.now(),workflow:summary(record),children:record.rows.map(r=>({id:r.childId,state:"finished"}))});
  const pet=()=>{const s=snapshot();return require("../extension/fish-state.cjs").read(s,s.children).kind};
  assert.notEqual(pet(),"verified");assert(handoff(snapshot(),[]).includes("普通复核已返回"));
  Object.assign(record,{protocol:3,version:2,deadline:Date.now()+1000,sources:{},context:null,confirmation:null});
  record.plan.maxDispatches=4;
  record.rows.forEach((r,i)=>Object.assign(r,{phase:"prompting",deadline:record.deadline,requiresReceipt:true,receiptDigest:"f".repeat(64),
    dispatchKey:require("node:crypto").randomUUID(),messageID:"msg_"+String(i).padStart(36,"0")}));
  record.plan.requireDifferentReview=true;record.session=sessionID;record.strictReview=true;
  const digest=x=>require("node:crypto").createHash("sha256").update(JSON.stringify(x)).digest("hex");
  record.digest=digest(record.plan);
  for(const row of record.rows){
    row.expectedRoute=row.route;
    row.dispatchHash=digest([sessionID,record.digest,row.id,row.messageID,row.dispatchKey,row.childId,
      row.expectedRoute,row.expectedVariant,row.policyDigest,row.inputHashes]);
    row.acceptedHash=digest([sessionID,record.digest,record.leadRoute,true,true,row]);
  }
  assert.equal(summary(record).auditStatus,"复核通过");assert.equal(pet(),"verified");
  for(const k of ["childId","messageID","dispatchKey","dispatchHash","receiptDigest"]){
    const row=record.rows[3],v=row[k];delete row[k];
    assert.notEqual(pet(),"verified");assert(handoff(snapshot(),[]).includes("待独立复核"));row[k]=v;
  }
  delete record.rows[0].turnRouteVerified;
  assert.equal(summary(record).state,"blocked");assert.notEqual(pet(),"verified");
  record.rows[0].turnRouteVerified=true;
  record.state="running";record.rows[0].route="local/image";assert.equal(summary(record).state,"blocked");
  record.state="uncertain";assert.equal(summary(record).state,"blocked");
  record.rows[0].route="other/vision";record.state="passed";
  record.rows[3].route=record.leadRoute;assert.notEqual(summary(record).auditStatus,"复核通过");
});
