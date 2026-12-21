"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
const assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs/promises");
const panel=require("../extension/panel-state.cjs"),{combine}=panel;
let sampled;
panel.combine=(packets,...args)=>{sampled=packets[0];return combine(packets,...args)};
const {pathToFileURL}=require("node:url"),{openFeed}=require("../extension/host.cjs");
panel.combine=combine;
(async()=>{
  const root=await fs.realpath(lab.scratch("teamagent-discovery-"));
  process.env.LOCALAPPDATA=path.join(root,"profile");
  const item=(id,t,extra={})=>({id,directory:root,agent:"teamagent",time:{created:t,updated:t},...extra});
  const recent=Array.from({length:60},(_,i)=>item("ses_recent000"+i,200-i));
  const old=item("ses_olderTeam001",30),busy=item("ses_busyTeam0001",20);
  const child=item("ses_childTeam001",40,{agent:"teamagent-api",parentID:old.id});
  const cycle=item("ses_cycleTeam001",20,{parentID:"ses_cycleTeam001"});
  const foreign=item("ses_foreign0001",20,{directory:path.join(root,"elsewhere")});
  const archived=item("ses_archived001",20,{time:{archived:30}});
  const renamed=item("ses_mismatch001",20);
  const stale=item("ses_unreadable0001",25);
  const data=new Map([old,busy,child,cycle,foreign,archived,renamed,stale].map(x=>[x.id,x]));
  const states=Object.fromEntries([busy,cycle,foreign,archived,renamed,stale].map(x=>[x.id,{type:"busy"}]));
  let seq=0,last,reads=0,hooks,listed=true,delayed=0,duringRead,replay=false,unlinked=false,otherFeed,unreadable="";
  const pending={type:"question.v2.asked",properties:{sessionID:child.id,id:"req_hidden",questions:[{question:"PRIVATE_SENTINEL"}]}};
  let source=recent;
  let missingStatus=503;
  const client={session:{
    status:async()=>({data:states}),list:async()=>({data:source}),
    get:async({path:{id}})=>{
      reads++;if(id===child.id&&duringRead){const run=duringRead;duringRead=null;await run()}
      if(id===child.id&&replay)await hooks.event({event:pending});
    if(id===child.id&&unlinked==="foreign")return {data:{...child,directory:foreign.directory}};
      if(id===child.id&&unlinked==="nodir")return {data:{id,parentID:old.id}};
      if(id===child.id&&unlinked)return {error:true,response:{status:503}};
      if(id.startsWith("ses_stalledGet"))return new Promise(()=>{});
      return {data:id===renamed.id?{...renamed,id:"ses_wrongId0001"}:data.get(id)||source.find(x=>x.id===id)};
    },
    messages:async({path:{id},signal})=>{
      if(id==="ses_emptyAgent01")return {data:[]};
      if(id==="ses_nonTeam0001"&&id!==unreadable)return {data:[{info:{role:"assistant",agent:"code",time:{created:11,completed:20},finish:"stop"}}]};
      if(id.startsWith("ses_slow")){
        delayed++;return new Promise(resolve=>signal.addEventListener("abort",()=>resolve({error:true}),{once:true}));
      }
      return (id===stale.id&&missingStatus)||id===unreadable?{error:true,response:{status:id===stale.id?missingStatus:503}}:
        {data:[{info:{role:"assistant",agent:id===child.id?child.agent:"teamagent",time:{created:10,completed:12},finish:"stop"}}]};
    },
    children:async({path:{id}})=>({data:listed&&id===old.id?[child]:[]})
  }};
  const bridge=(await import(pathToFileURL(path.resolve(__dirname,"../extension/bridge.js")).href)).default;
  const feed=await openFeed(root,{onState:s=>{last=s;seq++},onWaiting(){}});
  async function until(test){for(let i=0;i<110;i++){if(last&&test(last))return;await new Promise(r=>setTimeout(r,60))}throw Error("observation timeout")}
  try{
    hooks=await bridge.server({client,directory:root});
    await until(s=>s.connection==="ready");
    if(process.argv.includes("--observe")){
      const seen={recent:last.roots.length,foundActive:last.roots.some(x=>x.id===busy.id),automaticActive:last.root.id===busy.id};
      await fs.writeFile(path.join(lab.evidence(),"discovery-baseline.json"),JSON.stringify(seen));return;
    }
    assert.equal(last.root.id,busy.id,"busy root outside recent 60");
    assert.equal(last.roots.length,62);assert.equal(last.roots.filter(r=>!r.unreadable).length,61);
    assert(last.roots.some(r=>r.id===stale.id&&r.unreadable&&r.working));
    assert(reads<=8);assert.equal(last.compatibility.status,"limited");
    const other=item("ses_nonTeam0001",210);
    data.set(other.id,other);states[other.id]={type:"busy"};
    const otherBefore=seq;await hooks.event({event:{type:"session.updated",properties:{info:other}}});
    await until(()=>seq>otherBefore);assert(!last.roots.some(r=>r.id===other.id));
    const nextSeq=seq;unreadable=other.id;await hooks.event({event:{type:"session.updated",properties:{info:other}}});
    await until(()=>seq>nextSeq);assert(!last.roots.some(r=>r.id===other.id));delete states[other.id];unreadable="";
    const switched=recent[3],priorStamp=switched.time.updated;
    switched.agent="code";switched.time.updated+=1;unreadable=switched.id;states[switched.id]={type:"busy"};
    const changeSeq=seq;await hooks.event({event:{type:"session.updated",properties:{info:switched}}});
    await until(()=>seq>changeSeq);assert(!last.roots.some(r=>r.id===switched.id));
    switched.agent="teamagent";switched.time.updated=priorStamp;delete states[switched.id];unreadable="";
    delete states[cycle.id];delete states[renamed.id];delete states[stale.id];
    const initialList=client.session.list,foreignMark=seq;
    await hooks.event({event:{type:"permission.v2.asked",properties:{sessionID:foreign.id,id:"outside_scope"}}});
    await until(()=>seq>foreignMark);assert(!last.unassignedWait);
    client.session.list=async()=>({error:true,response:{status:503}});
    await hooks.event({event:{type:"session.updated",properties:{info:busy}}});
    await until(s=>s.connection==="offline");assert(!last.unassignedWait);
    client.session.list=initialList;
    await hooks.event({event:{type:"permission.v2.replied",properties:{sessionID:foreign.id,requestID:"outside_scope"}}});
    await until(s=>s.connection==="ready");
    const selected=recent[1],normalGet=client.session.get,normalRead=client.session.messages;
    let denied=0,leaks=0;
    client.session.get=async p=>p.path.id===selected.id&&denied?{error:true,response:{status:denied}}:normalGet(p);
    client.session.messages=async p=>{if(denied&&p.path.id===selected.id)leaks++;return normalRead(p)};
    for(const status of [403,404,503]){
      denied=status;selected.time.updated++;
      states[selected.id]={type:"busy"};feed.select(selected.id);
      const req={id:"guard"+status,sessionID:selected.id};
      await hooks.event({event:{type:"permission.asked",properties:req}});
      await until(s=>s.watch===selected.id&&!s.root&&!s.roots.some(r=>r.id===selected.id));
      assert.equal(leaks,0);
      for(const watch of ["",selected.id]){
        const r={id:selected.id,state:"approval",requestKeys:sampled.snapshot.waitSources.map(x=>x[0])};
        const peer={instance:"live",snapshot:{at:Date.now(),root:r,roots:[r],watch,children:[],connection:"ready"}};
        const gap={...sampled,snapshot:{...sampled.snapshot,watch}};
        for(const both of [[peer,gap],[gap,peer]]){
          const shown=combine(both,1);
          assert.equal(shown.root?.id,selected.id);assert.equal(shown.roots.find(x=>x.id===selected.id).attention,1);
        }
      }
      denied=0;await hooks.event({event:{type:"session.updated",properties:{info:selected}}});
      await until(s=>s.root?.id===selected.id&&s.roots.some(r=>r.id===selected.id&&r.attention===1));
      await hooks.event({event:{type:"permission.replied",properties:{sessionID:selected.id,requestID:req.id}}});
    }
    delete states[selected.id];client.session.get=normalGet;client.session.messages=normalRead;
    listed=false;unlinked=true;feed.select(old.id);
    await hooks.event({event:pending});await until(s=>s.watch===old.id&&s.root?.id===old.id);
    assert(last.partialTree&&!last.noDispatch);
    assert(!require("../extension/handoff.cjs").handoff(last,[]).includes("实派 0"));
    assert(!require("../extension/fish-state.cjs").read(last,[]).count.includes("0 个子会话"));
    unlinked="nodir";const beforeNoDir=seq;
    await hooks.event({event:{type:"session.updated",properties:{info:old}}});await until(()=>seq>beforeNoDir);
    assert(last.partialTree&&last.compatibility.status==="limited"&&!last.noDispatch);
    unlinked=false;replay=true;feed.select("");
    const n=seq;
    await until(s=>seq>n&&s.roots.some(x=>x.id===old.id&&x.attention===1));
    replay=false;
    assert.equal(last.roots.length,62);assert.equal(last.root.id,old.id);assert(!JSON.stringify(last).includes("PRIVATE_SENTINEL"));
    assert(!JSON.stringify(last).includes("req_hidden"));assert.equal(last.partialTree,true);
    assert.equal(last.noDispatch,false);assert.equal(last.compatibility.status,"limited");
    assert.equal(require("../extension/fish-state.cjs").read(last,[]).kind,"ask");
    old.agent="code";unreadable=old.id;
    for(let i=0;i<2;i++){
      const mark=seq;
      await hooks.event({event:{type:"message.updated",properties:{info:{sessionID:old.id}}}});
      await until(s=>seq>mark&&s.roots.some(r=>r.id===old.id&&r.attention&&r.unreadable));
      assert.equal(require("../extension/fish-state.cjs").read(last,last.children).kind,"ask");
    }
    old.agent="teamagent";unreadable="";await hooks.event({event:{type:"session.updated",properties:{info:old}}});
    await until(s=>s.root?.id===old.id&&s.partialTree);
    const handoff=require("../extension/handoff.cjs").handoff(last,[]);
    assert(!handoff.includes("未派单")&&!handoff.includes("实派 0")&&handoff.includes("待办"));
    const initial=seq;states.ses_stalledGet000={type:"busy"};
    await hooks.event({event:{type:"session.updated",properties:{info:old}}});await until(()=>seq>initial);
    assert.equal(last.root.id,old.id);assert(last.roots.some(x=>x.id===old.id&&x.attention===1));
    delete states.ses_stalledGet000;
    listed=true;
    feed.select(old.id);await until(s=>s.watch===old.id&&s.children[0]?.state==="question");
    assert.equal(last.compatibility.status,"available");assert(!last.partialTree);
    const previousChildren=client.session.children;
    const prevList=client.session.list;
    let pendingRoot=true;
    client.session.list=async()=>({data:pendingRoot?[{...child,parentID:undefined,agent:"teamagent"},old]:source});
    const movedMark=seq;
    await hooks.event({event:{type:"session.updated",properties:{info:child}}});
    await until(s=>seq>movedMark&&s.root?.id===old.id&&s.children[0]?.state==="question"&&!s.unassignedWait);
    assert(!last.roots.some(r=>r.id===child.id));
    pendingRoot=false;client.session.list=prevList;
    for(const parent of [busy,old]){
      child.parentID=parent.id;
      client.session.children=async({path:{id}})=>({data:id===parent.id?[child]:[]});
      feed.select(parent.id);
      for(let pass=0;pass<2;pass++){
        const mark=seq;
        await hooks.event({event:{type:"session.updated",properties:{info:child}}});
        await until(s=>seq>mark&&s.watch===parent.id&&s.root?.id===parent.id&&s.children[0]?.state==="question");
        assert(!last.unassignedWait&&last.roots.find(r=>r.id===parent.id).attention===1);
        assert(!last.roots.some(r=>r.id!==parent.id&&r.attention));
        assert.equal(require("../extension/fish-state.cjs").read(last,last.children).kind,"ask");
      }
    }
    delete child.parentID;child.agent="teamagent";feed.select(child.id);
    client.session.children=async()=>({data:[]});
    await until(s=>s.watch===child.id&&s.root?.id===child.id&&s.root.state==="question"&&!s.unassignedWait);
    assert.equal(last.roots.find(r=>r.id===child.id).attention,1);
    child.parentID=old.id;child.agent="teamagent-api";client.session.children=previousChildren;
    feed.select(old.id);await until(s=>s.watch===old.id&&s.children[0]?.state==="question"&&!s.unassignedWait);
    let childReads=0;const getMessages=client.session.messages;
    client.session.messages=async input=>{if(input.path.id===child.id)childReads++;return getMessages(input)};
    const directoryGet=client.session.get;
    const alternate="ses_missingParent";
    client.session.get=async arg=>arg.path.id===child.id?{data:{...child,parentID:alternate}}:
      arg.path.id===alternate?{error:true,response:{status:503}}:directoryGet(arg);
    for(let j=0;j<2;j++){
      const stamp=seq;
      await hooks.event({event:{type:"message.updated",properties:{info:{sessionID:child.id}}}});
      await until(()=>seq>stamp);
      assert(last.unassignedWait&&!last.roots.some(r=>r.attention)&&!last.children.length);
      assert.equal(childReads,0);
    }
    client.session.get=async arg=>arg.path.id===child.id?{data:{...child,parentID:busy.id}}:directoryGet(arg);
    let peerState;
    otherFeed=await openFeed(root,{selection:busy.id,onState:s=>{peerState=s},onWaiting(){}});
    await hooks.event({event:{type:"message.updated",properties:{info:{sessionID:child.id}}}});
    await until(s=>s.unassignedWait&&peerState?.root?.id===busy.id);
    assert(peerState.unassignedWait&&!peerState.roots.some(r=>r.attention));
    feed.select(busy.id);await until(s=>s.watch===busy.id&&s.root?.id===busy.id);
    assert(last.unassignedWait&&!last.roots.some(r=>r.attention));assert.equal(childReads,0);
    await otherFeed.close();otherFeed=null;client.session.get=directoryGet;
    feed.select(old.id);await until(s=>s.watch===old.id&&s.children[0]?.state==="question"&&!s.unassignedWait);
    childReads=0;
    for(unlinked of ["foreign",true,true]){
      const swapped=seq;
      await hooks.event({event:{type:"message.updated",properties:{info:{sessionID:child.id}}}});
      await until(()=>seq>swapped);
      assert(last.unassignedWait&&!last.roots.some(r=>r.attention)&&!last.children.some(c=>c.state==="question"));
      assert(!require("../extension/fish-state.cjs").read(last,last.children).target);
      assert.equal(childReads,0);
    }
    const oldList=client.session.list;
    client.session.list=async()=>({error:true,response:{status:503}});
    await hooks.event({event:{type:"session.updated",properties:{info:old}}});
    await until(s=>s.connection==="offline");assert(last.unassignedWait);
    client.session.list=oldList;client.session.messages=getMessages;
    unlinked=false;await hooks.event({event:{type:"session.updated",properties:{info:old}}});
    await until(s=>s.children[0]?.state==="question");
    unreadable=child.id;
    unlinked=true;
    await hooks.event({event:{type:"message.updated",properties:{info:{sessionID:child.id}}}});
    await until(s=>s.connection==="offline");
    assert(last.incompleteTree&&last.incompleteTree.children.length===1);
    assert.equal(last.compatibility.status,"limited");
    assert.equal(require("../extension/fish-state.cjs").read(last,[]).kind,"ask");
    assert(!JSON.stringify(last).includes("req_hidden"));unlinked=false;
    const restoredTree=client.session.children;
    const below=item("ses_interruptedChild",10,{parentID:child.id});listed=true;
    client.session.children=async arg=>arg.path.id===child.id?{data:[below]}:restoredTree(arg);
    unreadable=below.id;
    await hooks.event({event:{type:"session.created",properties:{info:below}}});
    await until(s=>s.connection==="offline"&&s.incompleteTree?.children.length===2);
    client.session.children=restoredTree;unreadable=child.id;
    unlinked=true;client.session.children=async()=>({error:true,response:{status:503}});
    const disconnected=seq;await hooks.event({event:{type:"session.updated",properties:{info:old}}});
    await until(s=>seq>disconnected&&s.connection==="offline");
    assert(last.roots.some(r=>r.id===old.id&&r.attention===1));
    unlinked=false;client.session.children=restoredTree;
    assert(last.roots.some(r=>r.id===busy.id));assert(last.roots.some(r=>r.id===old.id&&r.attention===1));
    unreadable="";await hooks.event({event:{type:"message.updated",properties:{info:{sessionID:child.id}}}});
    await until(s=>s.children[0]?.state==="question");
    const readableList=client.session.list,fish=require("../extension/fish-state.cjs");
    client.session.list=async()=>({error:true,response:{status:503}});
    await hooks.event({event:{type:"session.updated",properties:{info:old}}});
    await until(s=>s.connection==="offline");assert.equal(fish.read(last,[]).kind,"ask");
    assert(!fish.read(last,[]).target);assert(!JSON.stringify(last).includes("req_hidden"));
    await hooks.event({event:{type:"question.v2.replied",data:{sessionID:child.id,requestID:"req_hidden"}}});
    await until(s=>s.connection==="offline"&&!s.roots.some(r=>r.attention));assert.notEqual(fish.read(last,[]).kind,"ask");
    client.session.list=readableList;await hooks.event({event:{type:"session.updated",properties:{info:old}}});
    await until(s=>s.watch===old.id&&s.children[0]?.state==="finished"&&!s.roots.some(x=>x.attention));
    assert.equal(last.root.id,old.id);
    let otherState;
    unreadable=recent[0].id;states[unreadable]={type:"busy"};
    otherFeed=await openFeed(root,{selection:unreadable,onState:s=>{otherState=s},onWaiting(){}});
    await until(()=>otherState?.connection==="offline");
    assert.equal(last.root?.id,old.id);assert(!last.partialTree);assert.equal(last.connection,"ready");
    delete states[unreadable];unreadable="";otherState=null;
    otherFeed.select("ses_stalledGet999");await until(()=>otherState?.connection==="offline");
    assert.equal(last.root?.id,old.id);assert(!last.partialTree);assert.equal(last.connection,"ready");
    const prevGet=client.session.get,prevChildren=client.session.children;
    client.session.get=async arg=>arg.path.id==="ses_stalledGet999"?{error:true,response:{status:503}}:prevGet(arg);
    await hooks.event({event:{type:"question.asked",properties:{sessionID:"ses_stalledGet999",id:"unplaced"}}});
    let moved=false;
    client.session.children=async arg=>{
      if(arg.path.id===old.id&&!moved){
        moved=true;
        await hooks.event({event:{type:"permission.asked",properties:{sessionID:busy.id,id:"gone"}}});
        await hooks.event({event:{type:"permission.replied",properties:{sessionID:busy.id,requestID:"gone"}}});
      }
      return prevChildren(arg);
    };
    const priorSeq=seq;
    await hooks.event({event:{type:"session.updated",properties:{info:old}}});
    await until(()=>moved&&seq>priorSeq);assert(last.partialTree&&!last.noDispatch);
    client.session.children=prevChildren;client.session.get=prevGet;
    await hooks.event({event:{type:"question.replied",properties:{sessionID:"ses_stalledGet999",requestID:"unplaced"}}});
    await until(s=>!s.partialTree);
    await otherFeed.close();otherFeed=null;
    let slow=false,finish;
    client.session.children=async arg=>arg.path.id===busy.id?new Promise(ok=>{
      slow=true;finish=()=>ok({data:[]});arg.signal.addEventListener("abort",finish,{once:true});
    }):prevChildren(arg);
    otherFeed=await openFeed(root,{selection:busy.id,onState(){},onWaiting(){}});
    await until(()=>slow);
    const clock=Date.now();
    await hooks.event({event:{type:"permission.asked",properties:{id:"fast",sessionID:old.id}}});
    await until(s=>s.root?.state==="approval");assert(Date.now()-clock<2700);
    finish();client.session.children=prevChildren;
    await hooks.event({event:{type:"permission.replied",properties:{requestID:"fast",sessionID:old.id}}});
    await until(s=>s.root?.state==="finished");
    await otherFeed.close();otherFeed=null;
    const error=async id=>hooks.event({event:{type:"session.error",id,properties:{sessionID:old.id}}});
    await error(undefined);await until(s=>s.root?.state==="incomplete");assert.equal(last.root.issueLocalTime,true);
    await error("evt_a");await error("evt_b");await until(s=>s.root?.mergedIssues?.length===2);
    assert(!JSON.stringify(last).includes("evt_a"));assert(!JSON.stringify(last).includes("evt_b"));
    await error("evt_c");await error(undefined);await until(s=>s.root?.mergedIssues?.length===1);assert(last.root.issueSignature);
    const serial=seq;states[stale.id]={type:"busy"};
    await hooks.event({event:{type:"session.updated",properties:{info:old}}});await until(()=>seq>serial);
    assert(last.compatibility.discoveryLimited);assert.equal(last.compatibility.status,"available");assert(!last.partialTree);delete states[stale.id];
    missingStatus=404;
    await hooks.event({event:{type:"question.asked",properties:{sessionID:stale.id,id:"unreadable"}}});
    await until(s=>s.roots.some(r=>r.id===stale.id&&r.attention===1&&r.unreadable));
    assert(!last.partialTree);assert.equal(last.compatibility.status,"available");
    missingStatus=0;
    await hooks.event({event:{type:"session.updated",properties:{info:stale}}});
    await until(s=>s.roots.some(r=>r.id===stale.id&&r.attention===1&&!r.unreadable));
    await hooks.event({event:{type:"question.replied",properties:{sessionID:stale.id,requestID:"unreadable"}}});
    await until(s=>!s.roots.some(r=>r.id===stale.id&&r.attention));
    const nameless=item("ses_noAgentCold",2,{agent:undefined});data.set(nameless.id,nameless);unreadable=nameless.id;
    await hooks.event({event:{type:"permission.v2.asked",properties:{sessionID:nameless.id,id:"raw_hidden_id"}}});
    await until(s=>s.partialTree);assert(!last.noDispatch);assert(!last.roots.some(r=>r.id===nameless.id));
    assert(!JSON.stringify(last).includes("raw_hidden_id"));
    await hooks.event({event:{type:"permission.v2.replied",properties:{sessionID:nameless.id,requestID:"raw_hidden_id"}}});
    await until(s=>!s.partialTree);unreadable="";
    const cold=item("ses_coldTeam0001",2,{agent:"code"}),grand=item("ses_awaitTeam01",4,{parentID:cold.id});
    data.set(cold.id,cold);data.set(grand.id,grand);unreadable=cold.id;
    const mark=seq;
    await hooks.event({event:{type:"permission.v2.asked",properties:{sessionID:grand.id,id:"cold_signal"}}});
    await until(()=>seq>mark);assert(last.unassignedWait&&!last.noDispatch&&!fish.read(last,last.children).target);
    assert(!JSON.stringify(last).includes("cold_signal"));
    unreadable="";await hooks.event({event:{type:"message.updated",properties:{info:{sessionID:cold.id}}}});
    await until(s=>!s.unassignedWait&&s.roots.some(r=>r.id===cold.id&&r.attention===1));
    await hooks.event({event:{type:"permission.v2.replied",properties:{sessionID:grand.id,requestID:"cold_signal"}}});
    await until(s=>!s.roots.some(r=>r.attention));
    const blank=item("ses_emptyAgent01",1,{agent:undefined});data.set(blank.id,blank);
    const blankSeq=seq;await hooks.event({event:{type:"permission.v2.asked",properties:{sessionID:blank.id,id:"raw_empty"}}});
    await until(()=>seq>blankSeq);assert(last.partialTree&&!last.noDispatch);assert(!last.roots.some(r=>r.id===blank.id));
    await hooks.event({event:{type:"permission.v2.replied",properties:{sessionID:blank.id,requestID:"raw_empty"}}});
    await until(s=>!s.partialTree);
    const raceSeq=seq;
    duringRead=()=>hooks.event({event:{type:"permission.v2.replied",properties:{sessionID:child.id,requestID:"race"}}});
    await hooks.event({event:{type:"permission.v2.asked",properties:{sessionID:child.id,id:"race"}}});
    await until(()=>seq>raceSeq&&!duringRead);
    assert(!last.roots.some(x=>x.attention));assert(!last.partialTree);assert.equal(last.children[0].state,"finished");
    for(let i=0;i<240;i++){
      const id="ses_slow000"+i;data.set(id,item(id,180));states[id]={type:"busy"};
    }
    const before=seq,start=Date.now();
    await hooks.event({event:{type:"session.updated",properties:{info:old}}});
    await until(s=>seq>before&&s.compatibility?.discoveryLimited);
    const elapsed=Date.now()-start;
    assert.equal(last.root.id,old.id);assert(delayed>0&&delayed<=10);assert(elapsed<3900);
    for(const id of Object.keys(states))delete states[id];
    const origChildren=client.session.children;
    let turns=0;
    client.session.children=async arg=>{
      if(arg.path.id===old.id){
        const id="churn"+(++turns);
        await hooks.event({event:{type:"question.asked",properties:{id,sessionID:busy.id}}});
        await hooks.event({event:{type:"question.replied",properties:{requestID:id,sessionID:busy.id}}});
      }
      return origChildren(arg);
    };
    for(let i=0;i<4;i++){
      const n=seq;await hooks.event({event:{type:"session.updated",properties:{info:old}}});await until(()=>seq>n);
      assert.equal(last.root.id,old.id);assert.equal(last.connection,"ready");assert(!last.roots.some(r=>r.attention));
    }
    assert(turns>=4);client.session.children=origChildren;
    for(let i=0;i<6;i++)states["ses_stalledGet00"+i]={type:"busy"};
    states[busy.id]={type:"busy"};
    feed.select("");await until(s=>!s.watch);
    for(let i=0;i<2&&last.root?.id!==busy.id;i++){
      const previous=seq;await hooks.event({event:{type:"session.updated",properties:{info:busy}}});
      await until(()=>seq>previous);
    }
    assert.equal(last.root.id,busy.id);
    for(let i=0;i<4;i++){
      const n=seq;await hooks.event({event:{type:"session.updated",properties:{info:busy}}});
      await until(()=>seq>n);assert.equal(last.root?.id,busy.id);
    }
    for(const key of Object.keys(states))delete states[key];
    source=Array.from({length:6},(_,i)=>item(i===5?"ses_sixthReady01":"ses_slowPage00"+i,80-i));
    for(let i=0;i<3&&last.root?.id!==source[5].id;i++){
      const n=seq;await hooks.event({event:{type:"session.updated",properties:{info:source[5]}}});
      await until(()=>seq>n);
    }
    assert.equal(last.root?.id,source[5].id,"recent roots after five stuck reads must be probed");
    // Another observer saw a wait outside this observer's page and could not
    // expand that team. The automatic lease must request the old team by id.
    source=recent.slice(0,1);const wait="d".repeat(32);
    const folder=path.join(process.env.LOCALAPPDATA,"TeamAgentStudio","panels-v1");
    const slot=path.join(folder,(await fs.readdir(folder))[0]);
    const file=(await fs.readdir(slot)).find(n=>n.endsWith(".json"));
    const lease=JSON.parse(await fs.readFile(path.join(slot,file),"utf8"));
    const response=await fetch("http://127.0.0.1:"+lease.port+"/teamagent/status",{method:"POST",headers:{authorization:"Bearer "+lease.key},
      body:JSON.stringify({protocol:lease.protocol,project:lease.project,instance:"remote",revision:lease.revision,
        snapshot:{connection:"offline",watch:"",at:Date.now(),mode:"live",root:null,children:[],roots:[{id:old.id,state:"finished",requestKeys:[wait]}]}})});
    assert.equal(response.status,204);
    await until(s=>s.watch===""&&s.root?.id===old.id&&s.children.some(c=>c.id===child.id));
    // Even when discovery fails, a peer must receive opaque wait/close evidence.
    feed.select(recent[0].id);
    const realList=client.session.list;
    client.session.list=async()=>({error:true,response:{status:503}});
    const self=recent[0].id,rootRow={id:self,updated:9,state:"finished"};
    await hooks.event({event:{type:"permission.v2.asked",properties:{sessionID:child.id,id:"pending_offline"}}});
    await until(s=>s.watch===self&&s.connection==="offline"&&s.unassignedWait);
    const nextLease=JSON.parse(await fs.readFile(path.join(slot,file),"utf8"));
    async function peer(requestKeys){
      const res=await fetch("http://127.0.0.1:"+lease.port+"/teamagent/status",{method:"POST",headers:{authorization:"Bearer "+lease.key},
        body:JSON.stringify({protocol:lease.protocol,project:lease.project,instance:"remote",revision:nextLease.revision,
          snapshot:{connection:"ready",watch:self,at:Date.now(),mode:"live",root:rootRow,children:[],noDispatch:true,roots:[{...rootRow,requestKeys}]}})});
      assert.equal(res.status,204);
    }
    await peer([]);assert(last.partialTree&&!last.noDispatch);assert(!JSON.stringify(last).includes("pending_offline"));
    const ref=require("node:crypto").createHash("sha256").update("approval|"+child.id+"|pending_offline").digest("hex").slice(0,32);
    await peer([ref]);assert.equal(last.roots[0].attention,1);
    await hooks.event({event:{type:"permission.v2.replied",properties:{sessionID:child.id,requestID:"pending_offline"}}});
    await until(s=>s.root?.id===self&&!s.partialTree&&s.noDispatch);
    states[child.id]={type:"busy"};
    const beforeLoss=seq;await hooks.event({event:{type:"session.updated",properties:{info:old}}});
    await until(()=>seq>beforeLoss);await peer([]);
    assert(last.partialTree&&!last.noDispatch);assert(!require("../extension/handoff.cjs").handoff(last,[]).includes("实派 0"));
    delete states[child.id];client.session.list=realList;
    await hooks.event({event:{type:"session.updated",properties:{info:old}}});
    await until(s=>s.root?.id===self&&!s.partialTree&&s.noDispatch);
    source=[busy];data.set(self,item(self,99,{parentID:busy.id}));
    const pinMark=seq;
    await hooks.event({event:{type:"session.updated",properties:{info:busy}}});
    await until(s=>seq>pinMark&&s.watch===self&&!s.root&&!s.roots.some(r=>r.id===self));
    assert(!last.workflow&&!last.children.length);
    data.delete(self);
    await feed.close();
    await hooks.event({event:{type:"server.instance.disposed",properties:{directory:root}}});
    source=recent;
    const firstBatch=new Map(),pins=recent.slice(0,4);
    const views=await Promise.all(pins.map(({id})=>openFeed(root,{selection:id,onWaiting(){},onState:s=>{
      if(!firstBatch.size)for(const r of pins)void hooks.event({event:{type:"permission.v2.asked",properties:{sessionID:r.id,id:"waiting"}}});
      if(!firstBatch.has(id))firstBatch.set(id,s);
    }})));
    try{
      hooks=await bridge.server({client,directory:root});
      await until(()=>firstBatch.size===4);
      assert([...firstBatch.values()].some(s=>!s.noDispatch&&s.root?.state==="approval"));
    }finally{await Promise.all(views.map(v=>v.close()))}
    const slowPins=new Set(),received=new Set(),pinGet=client.session.get;
    const seven=recent.slice(5,12);
    client.session.get=async x=>{
      if(!seven.some(i=>i.id===x.path.id))return pinGet(x);
      if(slowPins.size<6)slowPins.add(x.path.id);
      if(slowPins.has(x.path.id))return new Promise(()=>{});
      return pinGet(x);
    };
    const panels=await Promise.all(seven.map(({id})=>openFeed(root,{selection:id,onWaiting(){},onState:s=>{
      if(s.root?.id===id&&s.watch===id)received.add(id);
    }})));
    try{
      for(let j=0;j<5&&!received.size;j++){
        await hooks.event({event:{type:"session.updated",properties:{info:seven[0]}}});
        await new Promise(done=>setTimeout(done,1550));
      }
      assert(slowPins.size===6&&received.size===1);
    }finally{await Promise.all(panels.map(p=>p.close()))}
    const result={status:"PASS",currentWindow:60,activeOutsideWindow:true,oldChildQuestion:true,privateBodyAbsent:true,
      wrongIdForeignArchivedCycleRejected:true,pinnedRootSurvivesReply:true,delayedChildrenNotSolo:true,replyDuringLookup:true,stalledExtras:240,delayed,elapsed};
    await fs.writeFile(path.join(lab.evidence(),"discovery.json"),JSON.stringify(result,null,2));
    console.log("Discovery PASS");
  }finally{await hooks?.event({event:{type:"server.instance.disposed",properties:{directory:root}}});await otherFeed?.close();await feed.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
