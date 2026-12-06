"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
const assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const {probe}=require("../extension/sdk-compat.cjs");
const {openFeed}=require("../extension/host.cjs");
const {pathToFileURL}=require("node:url");
const delay=n=>new Promise(r=>setTimeout(r,n));
(async()=>{
 const box=lab.scratch("teamagent-sdk-");process.env.LOCALAPPDATA=path.join(box,"local");
 const root=await fs.realpath(box),sid="ses_123456789abcdef";let snapshot=null;
 const feed=await openFeed(root,{onState:s=>snapshot=s,onWaiting(){}});
 const bridge=(await import(pathToFileURL(path.resolve(__dirname,"../extension/bridge.js")).href)).default;
 let hooks;
 async function wait(pred){for(let i=0;i<85;i++){if(pred())return;await delay(80)}throw Error("snapshot timeout")}
 const stop=()=>hooks?.event({event:{type:"server.instance.disposed",properties:{directory:root}}});
 const s={id:sid,directory:root,title:"fixture",agent:"teamagent",time:{created:1,updated:2}};
 const message={info:{role:"assistant",agent:"teamagent",time:{created:1,completed:2},finish:"stop"},parts:[]};
 const states={[sid]:{type:"future_state"}};
 const api={status:async()=>({data:states}),list:async()=>({data:[s]}),get:async()=>({data:s}),messages:async()=>({data:[message]}),children:async()=>({data:[]})};
 try{
   hooks=await bridge.server({directory:root,client:{session:{}}});await wait(()=>snapshot?.compatibility?.status==="unavailable");
   assert.equal(snapshot.connection,"offline");assert.equal(snapshot.compatibility.missingMethods.length,5);assert.notEqual(snapshot.noDispatch,true);
   await stop();snapshot=null;hooks=await bridge.server({directory:root,client:{session:api}});
   await wait(()=>snapshot?.root?.id===sid);assert.equal(snapshot.root.state,"unknown");assert.equal(snapshot.noDispatch,false);assert.equal(snapshot.compatibility.status,"limited");
   await hooks.event({event:{type:"question.future_state",properties:{}}});
   await wait(()=>snapshot?.compatibility?.unknownEvents.includes("question.future_state"));assert.equal(snapshot.root.state,"unknown");
   const parsed=probe({session:api});
   for(const type of ["session.next.tool.input.started","session.next.tool.input.delta","session.next.tool.input.ended","session.next.tool.called","session.next.tool.success","session.next.text.delta"]){
     assert(parsed.event({type,properties:{sessionID:sid,delta:"private-stream-fragment"}}));
   }
   assert.equal(parsed.snapshot().status,"available");assert(!JSON.stringify(parsed.snapshot()).includes("private-stream-fragment"));
   assert.equal(parsed.event({type:"session.future_state",properties:{sessionID:sid}}),false);
   assert.equal(parsed.knownTurn("idle","stop",sid,1),false);
   assert.throws(()=>parsed.response("messages",{}));assert.deepEqual(parsed.snapshot().invalidResponses,["session.messages"]);
   assert(!parsed.knownTurn("busy","unexpected-finish"));
   await stop();feed.select(sid);snapshot=null;
   let interrupted=true;const recovered={...api,status:async()=>interrupted?new Promise(()=>{}):{data:{}}};
   hooks=await bridge.server({directory:root,client:{session:recovered}});
   await wait(()=>snapshot?.connection==="offline"&&snapshot.hint.includes("sdk-timeout"));
   interrupted=false;await wait(()=>snapshot?.connection==="ready");
   assert.equal(snapshot.root.state,"finished");assert.equal(snapshot.noDispatch,true);
   const output={status:"PASS",stalledRequestTimesOutAndRecoversWithoutEvents:true,missingMethodsOffline:true,unknownStateNeverFinishes:true,unrecognizedEventLimited:true,publicToolInputStreamDoesNotDegrade:true,malformedSdkResponseReported:true};
   const dest=path.join(lab.evidence(),"sdk-compat.json");await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,JSON.stringify(output,null,2)+"\n");console.log("SDK compatibility PASS");
 }finally{await stop();await feed.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
