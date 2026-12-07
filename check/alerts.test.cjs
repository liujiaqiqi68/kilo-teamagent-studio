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
  async function open(){
    const events=[],commands=new Map(),performed=[];
    let receive,feed,callbacks;
    const vx={window:{createStatusBarItem:()=>({show(){}}),createWebviewPanel:()=>({webview:{postMessage:e=>events.push(e),onDidReceiveMessage:f=>receive=f},onDidDispose(){}})},
      workspace:{isTrusted:true,workspaceFolders:[folder],onDidGrantWorkspaceTrust(){},onDidChangeWorkspaceFolders(){}},env:{},
      ViewColumn:{Beside:2},StatusBarAlignment:{Left:1},commands:{registerCommand:(id,fn)=>commands.set(id,fn)}};
    const stubs={vscode:vx,"./host.cjs":{hasTeam:async()=>false,prepareBridge:async()=>"present",openFeed:async(_,f)=>{feed=f;return{close:async()=>{}}}},
      "./profile-encoding.cjs":{prepareUserProfile:async()=>{},readUserProfile:async()=>null},
      "./desktop-pet.cjs":{desktopPet:(_,cb)=>{callbacks=cb;return{accept(){},setQuiet(){},perform:a=>performed.push(a),dispose(){}}}},
      "./session-desk.cjs":{sessionDesk:()=>({selection:()=>"",observe(){},count:()=>0})}};
    const mod={exports:{}};
    vm.runInNewContext(fs.readFileSync(filename,"utf8"),{require:n=>stubs[n]||lookup(n),module:mod,process});
    mod.exports.activate({workspaceState:shared,globalState:user,subscriptions:[],extensionPath:path.dirname(filename)});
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
  pane.push({},{...root,id:"ses_other_root"});assert.equal(reading(pane.snapshot()).kind,"issue");
  pane.push({issueTurn:"msg_known",issueAt:t-2000,ended:null});
  const known=reading(pane.snapshot());pane.receive({type:"fish-acknowledge",root:root.id,notice:known.notice});await next();
  assert(shared.keys().some(k=>shared.get(k)?.through===t-2000));
  await pane.close();pane=await open();pane.push({issueTurn:"msg_known",issueAt:t,ended:t});
  assert.equal(reading(pane.snapshot()).kind,"work");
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
