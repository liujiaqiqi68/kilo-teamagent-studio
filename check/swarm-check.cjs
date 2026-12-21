"use strict";
const lab=require("./testlab.cjs");lab.start(__filename);
const assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
const {readBoard}=require("../extension/sdk-compat.cjs");
const {openFeed}=require("../extension/host.cjs");
const wait=ms=>new Promise(done=>setTimeout(done,ms));
async function until(fn){for(let n=0;n<120;n++){if(fn())return;await wait(80)}throw Error("fixture timed out")}
(async()=>{
 const root=await fs.realpath(lab.scratch("swarm-")),id="ses_swarmFixture01";
 process.env.LOCALAPPDATA=path.join(root,"local");
 const post={id:"alpha",timestamp:1234,from:"main",to:"ALL",type:"ASK",body:"handoff",metadata:"do-not-forward"};
 const page={ownerSessionID:id,revision:1,hasMore:false,messages:[post,
   {...post,id:"bravo",type:"RESULT",timestamp:2000,body:"Bearer example-test-value",reply_to:"alpha"}]};
 const api=async(data,owned=async()=>true)=>readBoard({kilocode:{sessionBoard:async opt=>{
   assert.equal(opt.sessionID,id);assert.equal(opt.directory,root);return {data}
 }}},root,id,fn=>fn(),owned);
 const clean=await api(page);
 const untrusted=await api({...page,messages:[{...post,from:"ses_example\u202e123",to:"ses_example\u2066123"}]});
 assert(!/[\u202e\u2066]/.test(JSON.stringify(untrusted)));
 assert.equal(clean.rows[1].from,"主控");assert.equal(clean.rows[1].to,"全体");
 assert(clean.rows[0].reply);assert(!/metadata|do-not-forward|example-test/.test(JSON.stringify(clean)));
 for(const wrong of [{ownerSessionID:"ses_otherTeam123"},{revision:-1},{messages:[post,post]},{messages:[{...post,type:"NEW"}]}])
   assert.equal((await api({...page,...wrong})).state,"unavailable");
 let check=0;assert.equal((await api(page,async()=>++check===1)).state,"unavailable");
 assert.equal((await readBoard({},root,id)).state,"unsupported");
 for(const msg of ["sdk-timeout","sdk-408","sdk-429","sdk-503","ECONNRESET","fetch failed","sdk-unavailable"]){
 const slowOwner=async()=>{throw Error(msg)};
 let checked=false;
 assert.equal((await api(page,async()=>checked?slowOwner():(checked=true))).state,"unavailable");
 assert.equal((await readBoard({kilocode:{sessionBoard:async()=>assert.fail()}},root,id,fn=>fn(),slowOwner)).state,"temporary");
 }
 const delayClient={_client:{get:async()=>{throw Error("sdk-timeout")}}};
 assert.equal((await readBoard(delayClient,root,id,fn=>fn(),async()=>true)).state,"temporary");
 const legacy={_client:{get:async()=>({response:{status:404}})}};
 assert.equal((await readBoard(legacy,root,id,fn=>fn(),async()=>true)).state,"unsupported");
 assert.equal((await readBoard(legacy,root,id,fn=>fn(),async()=>false)).state,"unavailable");
 const s={id,directory:root,title:"demo",agent:"teamagent",time:{created:1,updated:2}};
 let reads=0,events=[],last,foreign=false,pinned,other=[];
 const client={session:{list:async()=>({data:[s]}),get:async()=>({data:{...s,directory:foreign?".":root}}),
   status:async()=>({data:{}}),children:async()=>({data:[]}),messages:async()=>({data:[]})},
   _client:{get:async({url,query})=>{
     assert.equal(url,"/kilocode/session/"+id+"/board");assert.equal(query.directory,root);assert.equal(query.limit,40);
     reads++;return {data:reads===1?page:{...page,revision:2,messages:[]}}
   }}};
 const feed=await openFeed(root,{onState:s=>{last=s},onWaiting(){},onBoard:(owner,b)=>events.push([owner,b])});
 const pin=await openFeed(root,{selection:id,onState:s=>{pinned=s},onWaiting(){},onBoard:(owner,b)=>other.push([owner,b])});
 const plugin=(await import("../extension/bridge.js")).default;
 let hooks=await plugin.server({client,directory:root});
 try{
   await until(()=>last?.root?.id===id&&pinned?.root?.id===id);assert.equal(reads,0);
   // Start the deduplication check only after both independent leases are visible.
   await hooks.event({event:{type:"server.instance.disposed",properties:{directory:root}}});
   feed.observeBoard("ses_another_12345");feed.observeBoard(id);pin.observeBoard(id);
   const folder=path.join(process.env.LOCALAPPDATA,"TeamAgentStudio","panels-v1");
   const dir=path.join(folder,(await fs.readdir(folder))[0]);
   for(let attempt=0;attempt<100;attempt++){
     const leases=await Promise.all((await fs.readdir(dir)).filter(f=>f.endsWith(".json")).map(async f=>
       JSON.parse(await fs.readFile(path.join(dir,f),"utf8"))));
     if(leases.length===2&&leases.every(l=>l.board===id))break;
     if(attempt===99)throw Error("leases not synchronized");
     await wait(20);
   }
   hooks=await plugin.server({client,directory:root});
   await until(()=>events.length>0&&other.length>0);assert.deepEqual(other[0],[id,clean]);assert.equal(reads,1);assert.deepEqual(events[0],[id,clean]);
   assert(!JSON.stringify(last).includes("handoff"));
   await until(()=>events.length>=2&&other.length>=2);assert.equal(reads,2);assert.deepEqual(other.at(-1)[1].rows,[]);pin.observeBoard("");await pin.close();assert.deepEqual(events.at(-1)[1].rows,[]);
   // Replayed packets from another live observer must not undo a reset.
   const panels=path.join(process.env.LOCALAPPDATA,"TeamAgentStudio","panels-v1");
   const base=path.join(panels,(await fs.readdir(panels))[0]);
   const file=path.join(base,(await fs.readdir(base)).find(f=>f.endsWith(".json")));
   const lease=JSON.parse(await fs.readFile(file,"utf8"));
   const row={id,state:"waiting",updated:2,title:"demo"};
   for(const board of [{state:"absent",id},clean,{...clean,revision:2},{state:"unsupported"},{state:"temporary"},{state:"unavailable"}]){
     const response=await fetch("http://127.0.0.1:"+lease.port+"/teamagent/status",{
       method:"POST",headers:{authorization:"Bearer "+lease.key},
       body:JSON.stringify({protocol:lease.protocol,project:lease.project,revision:lease.revision,instance:"second",board,
         snapshot:{mode:"live",connection:"ready",watch:"",at:Date.now(),root:row,roots:[row],children:[]}})});
     assert.equal(response.status,204);
     if(board.state==="unavailable")assert.equal(events.at(-1)[1].state,"unavailable");
     else assert.deepEqual(events.at(-1)[1].rows,[]);
   }
   feed.observeBoard(id);
   const previous=events.length;foreign=true;
   await until(()=>events.length>previous&&events.at(-1)[1].state==="unavailable");
   feed.observeBoard("");const count=reads;
   await hooks.event({event:{type:"session.updated",properties:{info:s}}});
   await wait(1900);assert.equal(reads,count);
   console.log("Swarm auto/pinned windows, v1 transport, v2, consent, privacy, owner changes, reset and close PASS");
 }finally{await hooks.event({event:{type:"server.instance.disposed",properties:{directory:root}}});await feed.close();await pin.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
