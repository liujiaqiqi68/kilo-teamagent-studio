"use strict";
require("./testlab.cjs").start(__filename);
const assert = require("node:assert/strict");
const { test } = require("node:test");
const Fish = require("../extension/fish-state.cjs");
const now = 1800000000000;
const root = {id:"ses_team_root", role:"lead", state:"busy"};
const kid = {id:"ses_upload_child", role:"api", state:"failed", ended:now-2000};
function frame(child, overrides={}) {
  return {connection:"ready", root, children:[child], at:now, ...overrides};
}
function reading(s) {return Fish.read(s, Fish.dedup(s));}

test("a completed image error stays in the ledger without holding an active pet hostage", () => {
  const s = frame({...kid, ended:now-3600000, updated:now});
  assert.equal(reading(s).kind, "work");
  assert.equal(s.children[0].state, "failed");
  assert.equal(reading({...s,root:{...root,state:"finished"}}).kind, "ended");
});
test("fresh failures are individually identifiable; acknowledgement is scoped to one project, session and event", () => {
  const s = frame(kid), first = reading(s);
  assert.equal(first.kind, "issue");
  assert.ok(first.notice);
  const ack = [first.notice];
  assert.equal(reading({...s,petSeen:ack}).kind,"work");
  assert.notEqual(reading(frame({...kid,ended:now-1}, {petSeen:ack})).notice,first.notice);
  assert.equal(reading(frame(kid,{root:{...root,id:"ses_other_root"},petSeen:ack})).kind,"issue");
  assert.equal(reading(frame({...kid,state:"approval"},{petSeen:ack})).kind,"ask");
  assert.equal(reading(frame({...kid,state:"question"},{petSeen:ack})).kind,"ask");
  assert.equal(reading({...s,at:now+2*60000}).kind,"work");
});
test("old or undated workflow receipts remain reviewable; a new verified block is displayed", () => {
  const failed={id:"check",state:"blocked",issueAt:now-500};
  const workflow={id:"flow_1",state:"blocked",tasks:[failed]};
  const s=frame({...kid,state:"finished"},{workflow});
  const first=reading(s);
  assert.equal(first.kind,"issue");assert.equal(first.target.type,"workflow");
  assert.equal(reading({...s,petSeen:[first.notice]}).kind,"work");
  assert.equal(reading({...s,workflow:{...workflow,tasks:[{...failed,issueAt:0}]}}).kind,"work");
  assert.equal(reading({...s,at:now+120000}).kind,"work");
});

test("late completion preserves a real turn acknowledgement and never mutes the following turn",()=>{
  const first=frame({...kid,issueTurn:"msg_same",issueAt:now-20,ended:null});
  const ack=reading(first).notice;
  const later=frame({...kid,issueTurn:"msg_same",issueAt:now+300000,ended:now+300000},{at:now+300001,petSeen:[ack]});
  assert.equal(reading(later).kind,"work");
  assert.equal(reading({...later,children:[{...later.children[0],issueTurn:"msg_next"}]}).kind,"issue");
  // Older 1.7 record: only the actual failure timestamp is available, never silence a subsequent time.
  const oldAck=reading(frame(kid)).notice;
  assert.equal(reading(frame({...kid,updated:now+600},{petSeen:[oldAck]})).kind,"work");
  assert.equal(reading(frame({...kid,ended:now-1},{petSeen:[oldAck]})).kind,"issue");
});

test("SDK events require the same session and an actual overlapping assistant turn before adoption",()=>{
  const probe=require("../extension/sdk-compat.cjs").probe({}),at=Date.now()-5000,id="ses_test_guard123";
  const notify=(stamp)=>probe.event({type:"session.error",properties:{sessionID:id,timestamp:stamp}});
  const ass=(mid,parent,created,completed)=>({role:"assistant",id:mid,parentID:parent,error:true,time:{created,completed}});
  notify(at);
  assert(probe.errorEvidence(id,{role:"user",id:"msg_u",time:{created:at-2000}}).pending);
  assert.equal(probe.errorEvidence(id,ass("msg_new","msg_u",at+1,at+50)).at,0);
  assert.equal(probe.errorEvidence(id,ass("msg_new","msg_other",at-500,at+50)).at,0);
  assert.equal(probe.errorEvidence("ses_other12345",ass("msg_new","msg_u",at-500,at+50)).at,0);
  assert(probe.errorEvidence(id,ass("msg_linked","msg_u",at-500,at+50)).linked);
  assert.equal(probe.errorEvidence(id,ass("msg_second","msg_u",at-501,at+51)).at,0);
  notify(at-20);assert.equal(probe.errorEvidence(id,ass("msg_linked","msg_u",at-500,at+50)).at,at);
  notify(at+60);assert.equal(probe.errorEvidence(id,ass("msg_linked","msg_u",at-500,undefined)).at,at+60);
});

test("normal activation opens a panel, persists only selected notices and forwards gestures and position", async () => {
  const fs=require("node:fs"), path=require("node:path"), vm=require("node:vm");
  const filename=require.resolve("../extension/extension.cjs"), lookup=require("node:module").createRequire(filename);
  const folder={name:"fixture",uri:{scheme:"file",fsPath:path.join(__dirname,"fixture")}};
  function storage(){const map=new Map();return {get:(k,d)=>map.has(k)?map.get(k):d,keys:()=>[...map.keys()],update:async(k,v)=>{v===undefined?map.delete(k):map.set(k,v);}}}
  const shared=storage(),user=storage(),t=Date.now();
  async function open(store=shared){
    const events=[],commands=new Map(),performed=[];
    let receive,feed,callbacks;
    const vx={window:{showWarningMessage(){},createStatusBarItem:()=>({show(){}}),createWebviewPanel:()=>({webview:{postMessage:e=>events.push(e),onDidReceiveMessage:f=>receive=f},onDidDispose(){}})},
      workspace:{isTrusted:true,workspaceFolders:[folder],onDidGrantWorkspaceTrust(){},onDidChangeWorkspaceFolders(){}},env:{},
      ViewColumn:{Beside:2},StatusBarAlignment:{Left:1},commands:{registerCommand:(id,fn)=>commands.set(id,fn)}};
    const stubs={vscode:vx,"./host.cjs":{hasTeam:async()=>false,prepareBridge:async()=>"present",openFeed:async(_,f)=>{feed=f;return{close:async()=>{}}}},
      "./profile-encoding.cjs":{prepareUserProfile:async()=>{},readUserProfile:async()=>null},
      "./desktop-pet.cjs":{desktopPet:(_,cb)=>{callbacks=cb;return{accept(){},setQuiet(){},perform:a=>performed.push(a),dispose(){}}}},
      "./session-desk.cjs":{sessionDesk:()=>({selection:()=>"",observe(){},count:()=>0})}};
    const mod={exports:{}};
    vm.runInNewContext(fs.readFileSync(filename,"utf8"),{require:n=>stubs[n]||lookup(n),module:mod,process});
    mod.exports.activate({workspaceState:store,globalState:user,subscriptions:[],extensionPath:path.dirname(filename)});
    await commands.get("teamagentStudio.open")();
    assert.ok(feed&&receive);
    const snapshot=()=>events.filter(m=>m.type==="status").at(-1).snapshot;
    const push=(record={},r=root)=>feed.onState(frame({...kid,ended:t-1000,...record},{mode:"live",watch:"",root:r,at:t,roots:[]}));
    return {push,snapshot,receive,events,performed,callbacks,close:()=>mod.exports.deactivate()};
  }
  const next=()=>new Promise(resolve=>setImmediate(resolve));
  let pane=await open();pane.push();
  const alert=reading(pane.snapshot());
  pane.receive({type:"fish-acknowledge",root:"wrong",notice:alert.notice});await next();
  assert.equal(shared.keys().length,0);
  pane.receive({type:"fish-acknowledge",root:root.id,notice:alert.notice});await next();
  assert.equal(shared.keys().length,1);assert.equal(reading(pane.snapshot()).kind,"work");
  pane.receive({type:"fish-perform",action:"jump"});pane.receive({type:"fish-perform",action:"dance"});
  pane.receive({type:"fish-perform",action:"wave"});pane.receive({type:"fish-perform",action:"unrecognised"});
  assert.deepEqual(pane.performed,["jump","dance","wave"]);
  pane.callbacks.savePosition({left:120,top:90});await next();await pane.close();
  pane=await open();pane.push();assert.equal(reading(pane.snapshot()).kind,"work");
  assert.deepEqual(pane.callbacks.position(),{left:120,top:90});
  pane.push({state:"approval",ended:null});assert.equal(reading(pane.snapshot()).kind,"ask");
  pane.push({ended:t});assert.equal(reading(pane.snapshot()).kind,"issue");
  pane.receive({type:"fish-acknowledge",root:root.id,notice:alert.notice});await next();assert.equal(shared.keys().length,1);
  for(const issueTurn of ["","msg_bound2"]){
    const row={state:"failed",issueAt:t-100,ended:null,issueEventAt:t-100,issueTurn};
    const one={...row,issueSignature:(issueTurn?"c":"a").repeat(32)},two={...row,issueSignature:(issueTurn?"d":"b").repeat(32)};
    pane.push(one);const n=reading(pane.snapshot()).notice;assert(n);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:n});await next();
    pane.push(two);const m=reading(pane.snapshot()).notice;assert(m&&n!==m);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:m});await next();
    for(const r of [one,two]){pane.push(r);assert.equal(reading(pane.snapshot()).kind,"work")}
  }
  pane.push({},{...root,id:"ses_other_root"});assert.equal(reading(pane.snapshot()).kind,"issue");
  // 1.8.0 stored a timestamp and assistant id, with no SDK event signature.
  const legacy={issueTurn:"msg_oldVersion",issueAt:t-4000,issueEventAt:t-4000,ended:t-4000};
  pane.push(legacy);const priorAlert=reading(pane.snapshot()).notice;assert(priorAlert);
  pane.receive({type:"fish-acknowledge",root:root.id,notice:priorAlert});await next();
  await pane.close();pane=await open();
  pane.push({...legacy,issueSignature:"5".repeat(32)});assert.equal(reading(pane.snapshot()).kind,"work");await next();
  pane.push({...legacy,issueSignature:"6".repeat(32)});assert.equal(reading(pane.snapshot()).kind,"issue");
  pane.push({...legacy,issueSignature:"5".repeat(32)});assert.equal(reading(pane.snapshot()).kind,"work");
  const ambiguous={...legacy,issueTurn:"msg_ambiguous"};
  pane.push(ambiguous);const oldMark=reading(pane.snapshot()).notice;
  pane.receive({type:"fish-acknowledge",root:root.id,notice:oldMark});await next();
  const tie=["1","2"].map(n=>({...ambiguous,state:"failed",issueSignature:n.repeat(32)}));
  pane.push({...tie[0],mergedIssues:tie.map(r=>r.issueSignature),tiedIssues:tie});
  const merged=reading(pane.snapshot()).notice;assert(merged);
  pane.receive({type:"fish-acknowledge",root:root.id,notice:merged});await next();
  await pane.close();pane=await open();
  pane.push({...ambiguous,issueSignature:"3".repeat(32)});assert.equal(reading(pane.snapshot()).kind,"issue");
  {
    const {combine}=require("../extension/panel-state.cjs");
    const unique={...legacy,issueTurn:"msg_oneOwner"};
    pane.push(unique);pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
    const oldEvent={...unique,issueSignature:"07".repeat(16),state:"failed"};
    const sibling={...oldEvent,issueTurn:"msg_otherOwner",issueSignature:"08".repeat(16)};
    pane.push({...oldEvent,tiedIssues:[oldEvent,sibling]});assert.equal(pane.snapshot().children[0].issueTurn,sibling.issueTurn);
    pane.push(oldEvent);assert.equal(reading(pane.snapshot()).kind,"work");
    const race={...legacy,issueTurn:"msg_race"};
    pane.push(race);pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
    const queue=[],isolatedView={...shared,update:async(k,v)=>queue.push([k,v])};
    const candidates=["71","72"].map(n=>({...race,issueSignature:n.repeat(16)}));
    for(const c of candidates){const w=await open(isolatedView);w.push(c);await w.close()}
    for(const kv of queue)await shared.update(...kv);
    const adopted=candidates.map(c=>{pane.push(c);return reading(pane.snapshot()).kind});
    assert.equal(adopted.filter(k=>k==="work").length,1);
    const report=(sig,at)=>({instance:sig,owner:1,snapshot:frame({...kid,parent:root.id,updated:t-2000,issueTurn:"msg_batch",
      issueAt:at,ended:null,issueEventAt:at,issueSignature:sig.repeat(32)},{at:t,roots:[]})});
    const a=report("e",t-200),b=report("f",t-150);
    const group=(id)=>{const p=report("0",t-300);Object.assign(p.snapshot.children[0],{
      issueSignature:id.repeat(16),issueTurn:"msg_preview",issueLocalTime:true});return p};
    const A=group("51"),B=group("52"),AB=combine([A,B],1).children[0];
    pane.push(A.snapshot.children[0]);const originalNotice=reading(pane.snapshot()).notice;
    pane.push(AB);const combined=reading(pane.snapshot()).notice;assert.notEqual(combined,originalNotice);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:originalNotice});await next();
    pane.push(B.snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"issue");
    pane.push(AB);pane.receive({type:"fish-acknowledge",root:root.id,notice:combined});await next();
    for(const p of [A,B]){pane.push(p.snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"work")}
    pane.push(combine([a,b],1).children[0]);const issue=reading(pane.snapshot());assert(issue.notice);
    pane.push({state:"approval"});assert.equal(reading(pane.snapshot()).kind,"ask");
    pane.push(b.snapshot.children[0]);assert.equal(reading(pane.snapshot()).notice,issue.notice);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:issue.notice});await next();
    pane.push(a.snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"work");
    pane.push(report("9",t-150).snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"issue");
    const stale=report("f",t-150),fresh=report("8",t-150);
    stale.snapshot.children[0].updated=t-100;
    stale.snapshot.at+=20;
    pane.push(combine([stale,fresh],1).children[0]);
    const visible=reading(pane.snapshot());assert.equal(visible.kind,"issue");assert.notEqual(visible.notice,issue.notice);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:visible.notice});await next();
    pane.push(combine([fresh,stale],1).children[0]);assert.equal(reading(pane.snapshot()).kind,"work");
    pane.push(fresh.snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"work");
    const rebound={...fresh.snapshot.children[0],issueTurn:"msg_changed"};
    pane.push(rebound);assert.equal(reading(pane.snapshot()).kind,"work");
    const newest=report("7",t-150),older=report("4",t-160);
    pane.push(newest.snapshot.children[0]);const n=reading(pane.snapshot()).notice;assert(n);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:n});await next();
    pane.push(combine([newest,older],1).children[0]);await next();
    pane.push(older.snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"work");
    pane.push(report("3",t-150).snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"issue");
    const local=(sig,at)=>{
      const r=report(sig,at);r.snapshot.children[0].issueLocalTime=true;return r;
    };
    const original=local("a1",t-300);original.snapshot.children[0].issueSignature="a1".repeat(16);
    pane.push(original.snapshot.children[0]);const m=reading(pane.snapshot()).notice;
    pane.receive({type:"fish-acknowledge",root:root.id,notice:m});await next();
    const another=local("2",t-200),replayed=local("1",t-100);
    another.snapshot.children[0].issueSignature="a2".repeat(16);replayed.snapshot.children[0].issueSignature="a1".repeat(16);
    pane.push(combine([replayed,another],1).children[0]);
    const seen=reading(pane.snapshot());assert.equal(seen.kind,"issue");assert.notEqual(seen.notice,m);
    pane.push(another.snapshot.children[0]);assert.equal(reading(pane.snapshot()).notice,seen.notice);
    pane.push(replayed.snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"work");
    const hostEvent=(id,at)=>({...report(id,at).snapshot.children[0],issueTurn:"msg_clock",issueSignature:id.repeat(16),issueLocalTime:false});
    for(const order of [0,1]){
      const f=(id,time,turn="")=>{const p=report(id,time);p.snapshot.children=[{...hostEvent(id+order,time),issueSignature:(id+order+"bc").repeat(8),issueTurn:turn}];return p};
      const ack=async r=>{pane.push(r);const notice=reading(pane.snapshot()).notice;assert(notice);
        pane.receive({type:"fish-acknowledge",root:root.id,notice});await next()};
      const mix=(a,b)=>combine(order?[b,a]:[a,b],1).children[0];
      const old=f("0",t-430),member=f("1",t-440,"msg_seen"+order);
      await ack(old.snapshot.children[0]);pane.push(mix(old,member));assert.equal(reading(pane.snapshot()).kind,"issue");
      pane.push(member.snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"issue");
      const turn="msg_dual"+order,h=f("a",t-350,turn),localCopy=f("a",t-320,turn);
      localCopy.snapshot.children[0].issueLocalTime=true;
      await ack(mix(localCopy,h));pane.push(f("b",t-360,turn).snapshot.children[0]);
      assert.equal(reading(pane.snapshot()).kind,"work");
      const mixed="msg_mixed"+order,remote=f("c",t-300,mixed),local=f("d",t-210,mixed);
      local.snapshot.children[0].issueLocalTime=true;
      await ack(mix(local,remote));pane.push(f("e",t-350,mixed).snapshot.children[0]);
      assert.equal(reading(pane.snapshot()).kind,"work");
      pane.push(f("f",t-300,mixed).snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"issue");
    }
    const b1=hostEvent("b1",t-75),b2=hostEvent("b2",t-100),b3=hostEvent("b3",t-75);
    const replay=(sig,time)=>({...hostEvent(sig,time),issueLocalTime:true,issueTurn:"",state:"incomplete",ended:null});
    for(const n of [0,1]){
      const writes=[[],[]],event=(i,time)=>({...hostEvent("e"+i,time),issueSignature:("f"+n+"a"+i).repeat(8),issueTurn:"msg_peak"+n});
      for(const i of [0,1]){
        const side=await open({...shared,update:async(k,v)=>writes[i].push([k,v])});
        side.push(event(i,t-200-i*100));side.receive({type:"fish-acknowledge",root:root.id,notice:reading(side.snapshot()).notice});
        await next();await side.close();
      }
      for(const [k,v] of (n?writes.reverse():writes).flat())await shared.update(k,v);
      await pane.close();pane=await open();pane.push(event(2,t-250));assert.equal(reading(pane.snapshot()).kind,"work");
      for(const at of [t-200,t-100]){pane.push(event(3,at));assert.equal(reading(pane.snapshot()).kind,"issue")}
    }
    for(const [sig,turn] of [["96",""],["97","msg_moved"]]){
      const a={...replay(sig,t-600),state:turn?"failed":"incomplete",issueTurn:turn};
      pane.push(a);
      pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
      await pane.close();pane=await open();
      const nextRoot={...root,id:"ses_nextRoot"};
      pane.push({...a,issueAt:t-20,issueEventAt:t-20},nextRoot);
      assert.equal(reading(pane.snapshot()).kind,"work","same event in moved child");
      pane.push({...a,issueSignature:("d"+sig+"d").repeat(8)},nextRoot);
      assert.equal(reading(pane.snapshot()).kind,"issue");
    }
    let clockAttempts=0;
    const retryPane=await open({...shared,update:async(k,v)=>{
      if(k.includes(".clock.")&&++clockAttempts===1)throw Error("unavailable");return shared.update(k,v);
    }});
    retryPane.push(replay("9b",t-500));
    for(let i=0;i<2;i++){
      retryPane.receive({type:"fish-acknowledge",root:root.id,notice:reading(retryPane.snapshot()).notice});await next();
    }
    assert.equal(clockAttempts,2);await retryPane.close();
    pane.push(replay("7f",t-200));
    pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
    const refreshed=["7e","7f"].map((id,i)=>{const r=report(id,t-10);r.snapshot.children=[{...replay(id,t-100-i*500),parent:root.id}];return r});
    pane.push(combine(refreshed,1).children[0]);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
    await pane.close();pane=await open();pane.push({...replay("7f",t-10),stopAt:t-300});
    assert.equal(pane.snapshot().children[0].state,"finished","earlier clock persisted");
    pane.push(replay("8f",t-200));
    pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
    pane.push(replay("8f",t-600));await next();await pane.close();pane=await open();
    pane.push({...replay("8f",t-10),stopAt:t-300});
    assert.equal(pane.snapshot().children[0].state,"finished","earlier single clock persisted");
    for(const ids of [["81","82"],["83","84"],["85"],["86"]]){
      const a=[],b=[],sides=[];
      for(const [writes,stamp] of [[a,t-600],[b,t-100]]){
        const side=await open({...shared,update:async(k,v)=>writes.push([k,v])});
        const rows=ids.map(sig=>replay(sig,stamp));
        side.push({...rows[0],mergedIssues:rows.map(r=>r.issueSignature),tiedIssues:rows});
        side.receive({type:"fish-acknowledge",root:root.id,notice:reading(side.snapshot()).notice});
        await next();sides.push(side);
      }
      for(const [k,v] of ["81","85"].includes(ids[0])?a.concat(b):b.concat(a))await shared.update(k,v);
      for(const side of sides){
        for(const sig of ids){
          side.push({...replay(sig,t-10),stopAt:t-300});
          assert.equal(side.snapshot().children[0].state,"finished","live window "+sig);
        }
        await side.close();
      }
      await pane.close();pane=await open();
      for(const sig of ids){
        pane.push({...replay(sig,t-10),stopAt:t-300});
        assert.equal(pane.snapshot().children[0].state,"finished","concurrent "+sig);
      }
    }
    const timed=["9e","9f"].map((id,i)=>{
      const p=report(id,t-600+i*100);
      p.snapshot.children=[{...hostEvent(id,t-600+i*100),issueTurn:"msg_timedPair"}];return p;
    });
    pane.push(combine(timed,1).children[0]);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
    await pane.close();pane=await open();
    for(const p of timed){
      pane.push({...p.snapshot.children[0],issueTurn:"",issueLocalTime:true,state:"incomplete",ended:null,stopAt:t-300,issueAt:t-10,issueEventAt:t-10});
      assert.equal(pane.snapshot().children[0].state,"finished","original time for every merged event");
    }
    pane.push(b1);const latest=reading(pane.snapshot()).notice;assert(latest);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:latest});await next();await pane.close();pane=await open();
    pane.push(b2);assert.equal(reading(pane.snapshot()).kind,"work");
    const corrected=report("f",t-30),observed=report("e",t-10);
    const unsignedFailure={...b1,issueTurn:"msg_newFailure",issueStart:t-50,ended:t-5,issueAt:t-5,issueEventAt:0,issueSignature:""};
    observed.snapshot.children=[{...unsignedFailure,issueAt:t-30,issueLocalTime:true,issueEventAt:t-30,issueSignature:b1.issueSignature}];
    corrected.snapshot.children=[unsignedFailure];corrected.snapshot.eventClocks=[[b1.issueSignature,t-75]];
    pane.push(observed.snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"issue");
    for(const pair of [[observed,corrected],[corrected,observed]]){
      pane.push(combine(pair,1).children[0]);assert.equal(reading(pane.snapshot()).kind,"issue");
    }
    const real=reading(pane.snapshot()).notice;
    pane.receive({type:"fish-acknowledge",root:root.id,notice:real});await next();
    pane.push(observed.snapshot.children[0]);assert.equal(reading(pane.snapshot()).kind,"work");
    pane.push(b1);assert.equal(reading(pane.snapshot()).kind,"work");
    const unsigned=report("a",t-75);unsigned.snapshot.children=[{...b1,issueEventAt:0,issueSignature:"",ended:t-75,updated:t-5}];
    const signed=report("b",t-75);signed.snapshot.children=[b3];
    for(const pair of [[signed,unsigned],[unsigned,signed]]){
      pane.push(combine(pair,1).children[0]);assert.equal(reading(pane.snapshot()).kind,"issue");
    }
    const late=report("b",t-10);late.snapshot.children=[{...hostEvent("c1",t-10),issueLocalTime:true}];
    pane.push(late.snapshot.children[0]);const knownLate=reading(pane.snapshot()).notice;assert(knownLate);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:knownLate});await next();
    const historic=report("e",t-100);historic.snapshot.children=[b2];
    for(const order of [[late,historic,signed],[historic,signed,late],[signed,late,historic]]){
      pane.push(combine(order,1).children[0]);
      assert.equal(reading(pane.snapshot()).kind,"issue");assert.equal(pane.snapshot().children[0].issueSignature,b3.issueSignature);
    }
    const bare=report("0",t-20);bare.snapshot.children=[{...b1,ended:t-20,issueAt:t-20,updated:t,issueSignature:"",issueEventAt:0}];
    for(const pair of [[bare,signed],[signed,bare]]){
      pane.push(combine(pair,1).children[0]);assert.equal(reading(pane.snapshot()).kind,"issue","signed before completion");
      const done=report("d",t-1);done.snapshot.children=[{...kid,parent:root.id,state:"finished",ended:t-1}];
      assert.equal(combine([...pair,done],1).children[0].state,"finished");
    }
    const localNew=report("0",t-100);localNew.snapshot.children=[{...b3,issueEventAt:t-100,issueAt:t-100,issueLocalTime:true}];
    for(const pair of [[bare,localNew],[localNew,bare]]){
      pane.push(combine(pair,1).children[0]);assert.equal(reading(pane.snapshot()).kind,"issue");
    }
    const {probe}=require("../extension/sdk-compat.cjs");
    const burst=(turn,items)=>{
      const p=probe({});
      for(const [id,timestamp] of items)p.event({id,type:"session.error",properties:{sessionID:kid.id,timestamp}});
      const f=p.errorEvidence(kid.id,{role:"assistant",id:turn,finish:"error",time:{created:t-1500}});
      const r=report("b",f.at);
      Object.assign(r.snapshot.children[0],{issueTurn:turn,issueSignature:f.signature,issueLocalTime:f.localTime,
        issuePeers:f.peers});
      return combine([r],1).children[0];
    };
    for(const [turn,items] of [["msg_clock",[["unknown"],["late",t-100]]],["msg_pair",[["x",t-220],["y",t-220]]]]){
      if(turn==="msg_pair"){
        pane.push({...legacy,issueTurn:turn,issueEventAt:t-220,issueAt:t-220});
        pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
      }
      pane.push(burst(turn,items));const n=reading(pane.snapshot()).notice;assert(n,turn);
      pane.receive({type:"fish-acknowledge",root:root.id,notice:n});await next();
      for(const event of items){pane.push(burst(turn,[event]));assert.equal(reading(pane.snapshot()).kind,"work")}
    }
    const receive=(ids)=>{
      const p=probe({});
      for(const id of ids)p.event({id,type:"session.error",properties:{sessionID:kid.id}});
      const e=p.errorEvidence(kid.id,{time:{created:t-10}});
      const r=report("0",e.at);
      Object.assign(r.snapshot.children[0],{state:"incomplete",issueSignature:e.signature,issueLocalTime:e.localTime,
        issuePeers:e.peers,ended:null,issueTurn:""});
      return combine([r],1).children[0];
    };
    const batch=receive(["evt_batch_a","evt_batch_b"]);pane.push(batch);
    const top=reading(pane.snapshot()).notice;assert(top);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:top});await next();
    pane.push(receive(["evt_batch_a"]));assert.equal(reading(pane.snapshot()).kind,"work");
    const end=Date.now(),bound=batch.tiedIssues.map(r=>({...r,state:"failed",issueTurn:"msg_batchBound",issueStart:t-50,ended:end}));
    await pane.close();pane=await open();
    for(const r of [bound.find(r=>r.issueSignature!==batch.issueSignature),{...bound[0],tiedIssues:bound},...bound]){
      pane.push(r);assert.equal(reading(pane.snapshot()).kind,"work","original batch turn");
    }
    for(const r of bound){
      pane.push({...r,issueTurn:"msg_newBatch",issueStart:end+1,ended:end+3,issueAt:end+2,issueEventAt:end+2});
      assert.equal(reading(pane.snapshot()).kind,"issue");
    }
    pane.push(receive(["evt_batch_c"]));assert.equal(reading(pane.snapshot()).kind,"issue");
    pane.push(receive(["evt_pre",undefined]));const unbound=reading(pane.snapshot()).notice;assert(unbound);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:unbound});await next();
    pane.push(receive(["evt_pre"]));assert.equal(reading(pane.snapshot()).kind,"work");
    pane.push(receive(["evt_after"]));assert.equal(reading(pane.snapshot()).kind,"issue");
    pane.push(receive(Array.from({length:256},(_,i)=>"burst_"+i)));
    pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
    pane.push(receive(["burst_0"]));assert.equal(reading(pane.snapshot()).kind,"work");
    pane.push(receive(["burst_fresh"]));assert.equal(reading(pane.snapshot()).kind,"issue");
    const echo=receive(["single_echo"]);pane.push(echo);
    pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
    await pane.close();pane=await open();
    const recent=report("a",t-100),oldView=report("b",t-70);
    recent.snapshot.children=[{...kid,parent:root.id,issueTurn:"msg_realFailure",issueAt:t-120,ended:t-120}];
    oldView.snapshot.children=[{...echo,issueAt:t-90,issueEventAt:t-90}];
    for(const pair of [[recent,oldView],[oldView,recent]]){
      pane.push(combine(pair,1).children[0]);assert.equal(reading(pane.snapshot()).kind,"issue");
    }
    pane.push(echo);assert.equal(reading(pane.snapshot()).kind,"work");
    const old={state:"incomplete",issueTurn:"",issueSignature:"13".repeat(16),issueLocalTime:true,issueAt:t-1000,issueEventAt:t-1000,ended:null};
    pane.push(old);pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
    await pane.close();pane=await open();
    pane.push({...old,state:"failed",issueTurn:"msg_afterRestart",issueStart:t-500,issueAt:t-100,issueEventAt:t-100,ended:t});
    assert.equal(reading(pane.snapshot()).kind,"issue");
    pane.push(old);assert.equal(reading(pane.snapshot()).kind,"work");
  }
  pane.push({issueTurn:"msg_known",issueAt:t-2000,ended:null});
  const known=reading(pane.snapshot());pane.receive({type:"fish-acknowledge",root:root.id,notice:known.notice});await next();
  assert(shared.keys().some(k=>shared.get(k)?.through===t-2000));
  await pane.close();pane=await open();pane.push({issueTurn:"msg_known",issueAt:t,ended:t});
  assert.equal(reading(pane.snapshot()).kind,"work");
  for(const lead of [false,true])for(const corrected of [false,true]){
    const post=r=>lead?pane.push({state:"finished"},{...root,...r}):pane.push(r);
    const old={state:"incomplete",ended:null,issueAt:t-3000,issueEventAt:t-3000,issueSignature:(lead?corrected?"36":"34":corrected?"37":"35").repeat(16),issueLocalTime:true,issueTurn:""};
    post(old);pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
    await pane.close();pane=await open();
    post({...old,issueAt:t-20,issueEventAt:t-20,stopAt:t-2000});
    assert.equal((lead?pane.snapshot().root:pane.snapshot().children[0]).state,"finished");
    const failed={...old,state:"failed",issueStart:t-2400,ended:t-1000,issueAt:t-100,issueEventAt:t-100,failureTurn:"msg_newAfterStop"+corrected};
    const app={instance:"a",snapshot:frame({...kid,parent:root.id,...failed},{connection:"ready",at:t})};
    const later={instance:"b",snapshot:{root:null,children:[],connection:"offline",at:t,eventClocks:[[old.issueSignature,t-3000]]}};
    if(corrected)for(const p of [[app,later],[later,app]]){
      post(require("../extension/panel-state.cjs").combine(p,1).children[0]);
      assert.equal(reading(pane.snapshot()).kind,"issue");
    }else post(failed);
    assert.equal(reading(pane.snapshot()).kind,"issue");
    pane.receive({type:"fish-acknowledge",root:root.id,notice:reading(pane.snapshot()).notice});await next();
    post(old);assert.notEqual(reading(pane.snapshot()).kind,"issue");
  }
  for(const restart of [false,true]){
    const n=restart?6000:3000,at=t-n,user="msg_u"+n,turn="msg_a"+n;
    pane.push({state:"incomplete",ended:null,issueTurn:"",issueAt:at,issueEventAt:at,issueStart:at-2000,issueUser:user});
    const provisional=reading(pane.snapshot());assert.equal(provisional.kind,"issue");
    pane.receive({type:"fish-acknowledge",root:root.id,notice:provisional.notice});await next();
    assert.equal(reading(pane.snapshot()).kind,"work");
    if(restart){await pane.close();pane=await open();}
    const final={state:"failed",ended:t,issueTurn:turn,issueAt:restart?t:at,issueEventAt:restart?0:at,issueStart:at-1000,issueUser:user};
    pane.push(final);assert.equal(reading(pane.snapshot()).kind,"work");await next();
    pane.push({...final,issueAt:at+20,issueEventAt:at+20,ended:null});assert.equal(reading(pane.snapshot()).kind,"issue");
    pane.push({...final,issueTurn:turn+"_other",issueAt:t,issueEventAt:0});assert.equal(reading(pane.snapshot()).kind,"issue");
    pane.push({...final,state:"approval",ended:null});assert.equal(reading(pane.snapshot()).kind,"ask");
  }
  await pane.close();
});
