"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm"),{EventEmitter}=require("node:events");
const sourceRoot=path.join(__dirname,"..","extension");
function fixture(options={}){
 const children=[],events=[];let tail="",time=1000;
 function spawn(){
  const c=new EventEmitter();c.stdin=new EventEmitter();c.stdout=new EventEmitter();c.stdin.writable=true;c.stdin.destroyed=false;
  c.stdin.write=s=>{tail=s;return true};c.stdin.end=()=>{};c.stdout.setEncoding=()=>{};c.kill=()=>{};c.exitCode=null;c.signalCode=null;children.push(c);return c;
 }
 const shell={exports:{}},actual=require(path.join(sourceRoot,"fish-state.cjs"));
 vm.runInNewContext(fs.readFileSync(path.join(sourceRoot,"desktop-pet.cjs"),"utf8"),{module:shell,require:n=>n==="node:child_process"?{spawn}:n==="./fish-state.cjs"?actual:require(n),process,Date:{now:()=>time},setTimeout,clearTimeout,setInterval,clearInterval});
 const pet=shell.exports.desktopPet(".",{state:(...x)=>events.push(["state",...x]),failure:v=>events.push(["failure",v]),command:(...x)=>events.push(["command",...x]),...options});
 return {pet,children,events,packet:()=>JSON.parse(tail),advance:n=>{time+=n;}};
}
function live(root,id){
 return {type:"status",snapshot:{mode:"live",connection:"ready",watch:"",root:{id:root,role:"lead",model:"demo/GLM",state:"busy"},children:[{id,role:"api",state:"approval"}]}};
}
test("only the painted/current target may be opened",()=>{
 const f=fixture();f.pet.start();const c=f.children[0];c.stdout.emit("data","ready\n");
 f.pet.accept(live("ses_root_a","ses_child_a"),"");const a=f.packet();
 f.pet.accept(live("ses_root_b","ses_child_b"),"");const b=f.packet();assert.notEqual(a.rev,b.rev);
 c.stdout.emit("data","open:"+a.rev+"\n");assert.deepEqual(f.events.at(-1),["command","open",null]);
 c.stdout.emit("data","open:"+b.rev+"\n");assert.equal(JSON.parse(f.events.at(-1)[2])[0],"ses_root_b");
 f.pet.dispose();c.exitCode=0;c.emit("exit",0);
});
test("a quick re-open cannot race the old Windows mutex",()=>{
 const f=fixture();f.pet.start();const old=f.children[0];old.stdout.emit("data","ready\n");
 f.pet.close();assert.deepEqual(f.events.at(-1),["state",false,true]);f.pet.start();assert.equal(f.children.length,1);
 old.exitCode=0;old.emit("exit",0);f.pet.start();assert.equal(f.children.length,2);
 f.pet.dispose();f.children[1].exitCode=0;f.children[1].emit("exit",0);
 assert(!f.events.some(e=>e[0]==="failure"));
});
test("a cancelled selection accepts the host choice and a click checks freshness immediately",()=>{
 const f=fixture();f.pet.start();const c=f.children[0];c.stdout.emit("data","ready\n");
 f.pet.accept(live("ses_root_a","ses_child_a"),"");f.pet.switching();
 assert.equal(f.packet().kind,"switch");
 f.pet.accept(live("ses_root_a","ses_child_a"),"");assert.equal(f.packet().kind,"ask");
 const rev=f.packet().rev;f.advance(18001);c.stdout.emit("data","open:"+rev+"\n");
 assert.equal(f.packet().kind,"stale");assert.deepEqual(f.events.at(-1),["command","open",null]);
 f.pet.dispose();c.exitCode=0;c.emit("exit",0);
});
test("unexpected pipe loss reports once and an intentional close stays quiet",()=>{
 const f=fixture();f.pet.start();const c=f.children[0];c.stdout.emit("data","ready\n");
 c.stdin.emit("error",new Error("fixture pipe closed"));c.exitCode=4;c.emit("exit",4);
 assert.deepEqual(f.events.filter(x=>x[0]==="failure"),[["failure","pipe"]]);
});

test("only model aliases appear in the primary portrait label",()=>{
 const {identity}=require(path.join(sourceRoot,"fish-state.cjs"));
 for(const route of ["https://example.invalid/private","file:///private/place","demo/http://example.invalid/name","/opt/private/name","C:/private/name","C:private/model","team/D:private/anything","demo/../name","demo/sk-example","demo/name?token=x"]){
  assert.equal(identity(route).name,"自定义主模型",route);
 }
 const rare="\u{20000}";
 for(const alias of [rare.repeat(26),"A"+rare.repeat(26)]){
  const caption=identity("unit/"+alias).name;
  assert(caption.length<=42 && !/[\uD800-\uDBFF]$/.test(caption));
 }
 assert.equal(identity("unit/model-hub/Kimi 7").name,"Kimi 7");
 assert.equal(identity("unit/model-hub/Kimi 7").index,3);
 assert.equal(identity("甲组/写作搭档").name,"写作搭档");
});

test("twenty approved main model portraits and explicit private aliases",()=>{
  const {identity,familyNames}=require(path.join(sourceRoot,"fish-state.cjs"));
  assert.equal(familyNames.length,21);
  for(let i=1;i<familyNames.length;i++)assert.equal(identity("public/"+familyNames[i]).index,i,familyNames[i]);
  assert.equal(identity("public/GLM-5.3").index,1);
  assert.equal(identity("public/deepseek-v4.1-flash-1017").index,2);
  assert.equal(identity("public/kimi-k2.7-code").index,3);
  assert.equal(identity("public/MiMo-v2").index,4);
  assert.equal(identity("openai-compatible/my-team-02").index,0);
  assert.equal(identity("GLM/opaque").index,0);
  assert.equal(identity("my-provider/我的助手",3).index,3);
  assert.equal(identity("my-provider/我的助手",21).index,0);
  assert.equal(identity("https://example.invalid/a",3).canBind,false);
  assert.equal(identity("public/doubao-seedance-2").index,11);
  assert.equal(identity("public/glm-zcode").index,18);
  assert.equal(identity("public/gptq-4bit").index,0);
  assert.equal(identity("public/Qwen3-GPTQ").index,8);
  assert.equal(identity("demo/opaque@v2",4).index,4);
  assert.equal(identity("demo/@org/model",2).canBind,true);
  assert.equal(identity("demo/opaque@v2").name,"自定义主模型");
  assert.equal(identity("user@example.invalid",3).canBind,false);
});
test("changing art only affects the observed primary",()=>{
  const f=fixture();f.pet.start();const c=f.children[0];c.stdout.emit("data","ready\n");
  const root="ses_root_a",msg=live(root,"ses_child_a");msg.snapshot.root.model="public/opaque";
  f.pet.accept(msg,"");assert.equal(f.packet().index,0);
  f.pet.remap("ses_wrong","public/opaque",3);assert.equal(f.packet().index,0);
  f.pet.remap(root,"public/opaque",3);assert.equal(f.packet().index,3);
  f.advance(18000);f.pet.remap(root,"public/opaque",4);assert.equal(f.packet().kind,"stale");
  f.pet.dispose();c.exitCode=0;c.emit("exit",0);
});

test("replaying a pin snapshot preserves its portrait and original freshness",()=>{
  const f=fixture();f.pet.start();const c=f.children[0];c.stdout.emit("data","ready\n");
  const m=live("ses_root_a","ses_child_a");m.snapshot.root.model="demo/opaque";m.snapshot.petCharacter=4;
  f.pet.accept(m,"");f.advance(17000);f.pet.switching();f.pet.accept(m,"",1000);
  assert.equal(f.packet().index,4);f.advance(1000);c.stdout.emit("data","open:"+f.packet().rev+"\n");
  assert.deepEqual(f.events.at(-1),["command","open",null]);assert.equal(f.packet().kind,"stale");
  f.pet.dispose();c.exitCode=0;c.emit("exit",0);
});
test("the observed route preserves every legal byte up to the Kilo limit",()=>{
  const source=fs.readFileSync(path.join(sourceRoot,"bridge.js"),"utf8");
  const slice=source.slice(source.indexOf("function reportedModelRoute("),source.indexOf("function row("));
  const observed=vm.runInNewContext("("+slice.trim()+")");
  const a="a".repeat(312)+"A", b="a".repeat(312)+"B";
  assert.equal(observed("public",a).length,320);
  assert.notEqual(observed("public",a),observed("public",b));
  assert.equal(observed("public",a+"C"),"");
});
test("explicit gestures survive quiet and approval and heartbeats do not replay them",()=>{
  const f=fixture();assert.equal(f.pet.perform("jump"),false);f.pet.start();
  const c=f.children[0];c.stdout.emit("data","ready\n");assert.equal(f.packet().jump,0);
  f.pet.setQuiet(true);f.pet.accept(live("ses_root_a","ses_child_a"),"");
  for(const [i,action] of ["jump","dance","wave","jump"].entries()){
    assert.equal(f.pet.perform(action),true);assert.equal(f.packet().jump,i+1);
    assert.equal(f.packet().action,action);assert.equal(f.packet().quiet,true);
    assert.equal(f.packet().kind,"ask");
  }
  assert.equal(f.pet.perform("bad"),false);
  f.pet.accept(live("ses_root_a","ses_child_a"),"");assert.equal(f.packet().jump,4);
  f.pet.close();assert.equal(f.pet.perform("wave"),false);c.exitCode=0;c.emit("exit",0);
});
test("drag anchors are validated and restored at the next native startup",()=>{
  let saved={left:-420,top:750};let writes=0;
  const f=fixture({position:()=>saved,savePosition:v=>{saved={...v};writes++}});
  f.pet.start();let c=f.children[0];c.stdout.emit("data","ready\n");
  assert.equal(f.packet().left,-420);
  c.stdout.emit("data","position:20,999999\nposition:NaN,13\nposition:1,");
  c.stdout.emit("data","88\n");assert.equal(writes,1);assert.deepEqual(saved,{left:1,top:88});
  f.pet.close();c.exitCode=0;c.emit("exit",0);f.pet.start();c=f.children[1];c.stdout.emit("data","ready\n");
  assert.equal(f.packet().top,88);assert.equal(f.packet().jump,0);
  f.pet.close();c.exitCode=0;c.emit("exit",0);
});
