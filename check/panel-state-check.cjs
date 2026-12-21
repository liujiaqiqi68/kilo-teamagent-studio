"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path");
const {combine}=require("../extension/panel-state.cjs");
function row(id,state,parent=""){return {id,state,parent,updated:10,ended:state==="finished"?12:null,title:id}}
const a=row("a","finished"),b=row("b","busy");
const make=(instance,owner,root,children,roots,at=20)=>({instance,owner,snapshot:{root,children,roots,at,connection:"ready"}});
const ra={...a,requestKeys:[]},rb={...b,requestKeys:["one","two"]};
const p=make("instance-1",1,a,[],[ra,{...rb,state:"waiting",requestKeys:[]}]);
const q=make("instance-2",2,b,[row("b1","approval","b"),row("b2","waiting","b1")],[ra,rb]);
let merged=combine([p,q],1);
assert.equal(merged.root.id,"b");assert.equal(merged.roots.find(r=>r.id==="b").attention,2);
const common=make("instance-1",1,{...b,state:"waiting"},[row("b1","waiting","b"),row("unrelated","busy","a")],[ra,{...rb,requestKeys:["one","three"]}]);
merged=combine([common,q],1);
assert.equal(merged.root.state,"busy");assert.equal(merged.roots.find(r=>r.id==="b").attention,3);
assert.deepEqual(merged.children.map(r=>[r.id,r.state]),[["b1","approval"],["b2","waiting"]]);
const resolved=make("instance-2",2,{...b,state:"finished",ended:30,updated:30},[{...row("b1","finished","b"),ended:30,updated:30}],[ra,{...rb,state:"finished",ended:30,updated:30,requestKeys:[]}],31);
assert.equal(combine([p,resolved],1).root.state,"finished");
assert.equal(combine([q,resolved],1).children.find(r=>r.id==="b1").state,"finished");
assert.deepEqual(combine([],1),null);
for(const [kind,since,expected] of [["busy",100,"failed"],["retry",150,"retry"]]){
 const peer=(name,fields)=>{
   const r={...row("a",fields.state),...fields};
   return make(name,1,r,[{...r,id:"child",parent:"a"}],[{...r,working:name==="A",rootActive:name==="A"}],170);
 };
 const x=peer("A",{state:kind,stateAt:160,phaseSince:since,turnAt:110});
 const y=peer("B",{state:"failed",issueStart:110,issueEventAt:140,issueAt:140,issueTurn:"msg_same"});
 for(const inputs of [[x,y],[y,x]]){
   const joined=combine(inputs,1);
   for(const r of [joined.root,joined.children[0],joined.roots[0]]){
     assert.equal(r.state,expected);assert.equal(r.ended,null);
   }
   assert.equal(joined.roots[0].working,kind==="retry");
 }
}
for(const [state,when,expected] of [["failed",110,"failed"],["failed",80,"busy"],["unknown",120,"unknown"],["unknown",70,"busy"]]){
 const peer=(name,state,time)=>{
   const r={...row("a",state),stateAt:time,...(state==="failed"?{issueAt:time,issueStart:time}:{})};
   return make(name,1,r,[{...r,id:"child",parent:"a"}],[{...r,working:state==="busy",rootActive:state==="busy"}],130);
 };
 const x=peer("first","busy",100),y=peer("second",state,when);
 for(const inputs of [[x,y],[y,x]]){
   const joined=combine(inputs,1);
   for(const r of [joined.root,joined.children[0],joined.roots[0]]){
     assert.equal(r.state,expected);assert.equal(r.ended,null);
   }
   assert.equal(joined.roots[0].working,expected==="busy");
 }
}
for(const state of ["offline","scheduled"]){
 const paused=row("a",state),sample=make("paused",2,paused,[],[paused],21);
 const old=make("other",1,a,[],[ra],23);
 const fresh={...a,updated:24,ended:24};
 const interrupt={...paused,stateAt:120},slow=make("slow-list",2,interrupt,[],[interrupt],100);
 for(const at of [110,130]){
   const runner={...row("a","busy"),working:true,rootActive:true},other=make("runner",1,runner,[],[runner],at);
   for(const inputs of [[slow,other],[other,slow]]){
     const result=combine(inputs,1);
     assert.equal(result.root.state,at===110?state:"busy");assert.equal(result.roots[0].working,at===130);
   }
 }
 const idle={...a,idleSignal:true,stateAt:17},cached=make("idle-cache",3,idle,[],[idle],24);
 for(const packet of [[sample,cached],[cached,sample]])assert.equal(combine(packet,1).root.state,state);
 const active={...row("a","busy"),working:true},run=make("active-now",4,active,[],[active],23);
 const held={...paused,stateAt:21},replayed=make("hold",2,held,[],[held],25);
 for(const packet of [[run,replayed],[replayed,run]])assert.equal(combine(packet,1).root.state,"busy");
 for(const next of [{...row("a","finished"),idleSignal:true},row("a","idle"),{...row("a","waiting"),idleSignal:true},row("a","waiting")]){
   const peer=make("peer",1,next,[],[next],22);
   for(const input of [[peer,sample],[sample,peer]])
     assert.equal(combine(input,1).root.state,next.idleSignal||next.state==="idle"?next.state:state);
 }
 for(const current of ["busy","retry","finished"]){
   const previous={...row("a",current),updated:35},older=make("previous",1,previous,[],[{...previous,working:current!=="finished",rootActive:current!=="finished"}],19);
   for(const inputs of [[sample,older],[older,sample]]){
     const value=combine(inputs,1);
     assert.equal(value.root.state,state);assert(!value.roots[0].working);assert(!value.partialTree);
   }
   if(current!=="finished"){
     older.snapshot.at=24;
     assert.equal(combine([sample,older],1).root.state,current);
   }
 }
 for(const pair of [[old,sample],[sample,old]]){
   const merged=combine(pair,1);assert.equal(merged.root.state,state);assert.equal(merged.noDispatch,false);
   assert.equal(merged.roots[0].state,state);assert(!merged.roots[0].working);
 }
 assert.equal(combine([sample,make("end",1,fresh,[],[fresh],25)],1).root.state,"finished");
}
for(const [first,second] of [["busy","retry"],["retry","busy"]]){
 const at=(type,at)=>{const r={...row("a",type),stateAt:at};return make(type,1,r,[{...row("c",type,"a"),stateAt:at}],[r],at)};
 const earlier=at(first,15),later=at(second,20);
 for(const pair of [[earlier,later],[later,earlier]]){
   const result=combine(pair,1);assert.equal(result.root.state,second);assert.equal(result.children[0].state,second);
 }
}
{
 const working={...row("a","busy"),working:true,rootActive:true,phaseSince:10,stateAt:40,updated:30};
 const stopped={...a,ended:20,updated:20};
 const x=make("current",1,working,[],[working],40),y=make("old-stop",2,stopped,[],[stopped],21);
 for(const pair of [[x,y],[y,x]]){
   const s=combine(pair,1);assert.equal(s.root.state,"busy");assert(s.roots[0].working);assert(!s.noDispatch);
 }
}
for(const state of ["busy","retry","scheduled","offline"]){
 for(const [since,time] of [[100,100],[100,200],[250,200]]){
   const job={...row("a",state),stateAt:300,phaseSince:since,turnAt:100};
   const fault={...row("a","failed"),issueStart:100,issueAt:time,ended:time===100?null:time};
   const packet=(name,r)=>make(name,1,r,[{...r,id:"child",parent:"a"}],[r],310);
   const x=packet("current",job),y=packet("failure",fault);
   for(const pair of [[x,y],[y,x]]){
     const s=combine(pair,1);
     for(const r of [s.root,s.children[0],s.roots[0]])assert.equal(r.state,since<=time?"failed":state);
     if(since<=time){assert(!s.roots[0].working);assert.equal(s.root.ended,fault.ended)}
   }
 }
}
for(const state of ["scheduled","offline"]){
 const held={...row("a",state),phaseSince:100,turnAt:200,stateAt:300};
 for(const ended of [150,225]){
   const failure={...row("a","failed"),ended};
   const pkt=(name,r)=>make(name,1,r,[{...r,id:"child",parent:"a"}],[r],310);
   const x=pkt("current",held),y=pkt("other",failure);
   for(const pair of [[x,y],[y,x]]){
     const s=combine(pair,1);
     for(const r of [s.root,s.children[0],s.roots[0]])assert.equal(r.state,ended<200?state:"failed");
   }
 }
}
for(const phaseSince of [10,21]){
 const active={...row("a","retry"),phaseSince,stateAt:22,working:true,rootActive:true};
 const failure={...row("a","failed"),updated:20,ended:20};
 const x=make("run",1,active,[],[active],22),y=make("error",2,failure,[],[failure],23);
 for(const pair of [[x,y],[y,x]])assert.equal(combine(pair,1).root.state,phaseSince===10?"failed":"retry");
}
{
 const run={...row("a","busy"),phaseSince:1,stateAt:9,working:true,rootActive:true};
 const stop={...row("a","failed"),ended:3},paused={...row("a","scheduled"),stateAt:8};
 const x=make("x",1,run,[],[run],9),y=make("y",2,stop,[],[stop],3),z=make("z",3,paused,[],[paused],8);
 for(const group of [[x,y,z],[x,z,y],[y,z,x],[y,x,z],[z,x,y],[z,y,x]]){
   const view=combine(group,1);assert.equal(view.root.state,"busy");assert(view.roots[0].working);
 }
 for(const evidence of [{idleSignal:true},{released:true}]){
   const released={...row("a","waiting"),...evidence,stateAt:12},w=make("new",4,released,[],[released],12);
   for(const pair of [[w,x],[x,w],[z,w],[w,z]]){
     const view=combine(pair,1);assert.equal(view.root.state,"waiting");assert(!view.roots[0].working);
   }
 }
}
{
 const as=(id,type,t)=>({...row(id,type,id==="a"?"":"a"),stateAt:t,working:type==="busy",idleSignal:type==="incomplete"});
 const pack=(type,t)=>make(type,1,as("a",type,t),[as("c",type,t)],[as("a",type,t)],t);
 const a=pack("busy",10),b=pack("incomplete",20);
 for(const pair of [[a,b],[b,a]]){
   const state=combine(pair,1);
   assert.equal(state.root.state,"incomplete");assert.equal(state.children[0].state,"incomplete");assert(!state.roots[0].working);
 }
}
const key=require("node:crypto").createHash("sha256").update("work|a").digest("hex").slice(0,32);
const prior=make("older",1,a,[],[ra],10),veto=make("excluded",2,b,[],[rb],5),seen=new Set();
prior.snapshot.ownerTimes={[key]:12};veto.snapshot.excludedSources=[key];veto.snapshot.excludedTimes={[key]:15};
combine([prior,veto],1,seen);
assert(!combine([prior],1,seen)?.root);
const refreshed=make("held",2,b,[],[rb],16),history=new Set();
refreshed.snapshot.excludedSources=[key];refreshed.snapshot.excludedTimes={[key]:5};
combine([prior,refreshed],1,history);assert.equal(combine([prior],1,history).root.id,"a");
prior.snapshot.ownerTimes[key]=18;
assert.equal(combine([prior],1,seen).root.id,"a");
const result={status:"PASS",pending_identity_dedup:true,active_owner_over_passive:true,no_foreign_children:true,terminal_after_observed_work:true,root_tree_depth:2};
fs.writeFileSync(path.join(lab.evidence(),"panel-state.json"),JSON.stringify(result,null,2));console.log("Panel state aggregation PASS");
