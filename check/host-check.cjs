"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
const {strict:assert}=require("node:assert"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),http=require("node:http");
const host=require("../extension/host.cjs"),team=require("../extension/team.cjs");
(async()=>{
 const dir=lab.scratch("studio-host-regression-"),root=path.join(dir,"有空格 的项目");
 const ext=path.resolve(__dirname,"../extension"),bridge=path.join(ext,"bridge.js");await fs.mkdir(root);
 process.env.XDG_CONFIG_HOME=path.join(dir,"isolated-config");process.env.LOCALAPPDATA=path.join(dir,"appdata");
 const schema="https://app.kilo.ai/config.json",spec="./.kilo/teamagent-studio/view-v3.js";
 assert.equal(await host.prepareBridge(root,bridge),"no-team");assert.deepEqual(await fs.readdir(root),[]);
 const orig='{\n// local // comment\n"provider":{"text":{"models":{"main":{}}},"visual":{"models":{"pic":{}}}},\n"model":"text/main",\n}';
 await fs.writeFile(path.join(root,"kilo.json"),orig);
 assert.deepEqual(await team.routesFor(root),["text/main","visual/pic"]);
 assert.equal(await team.createTeam(root,path.join(ext,"starter"),"text/main","visual/pic"),"added");
 assert.equal(await team.createTeam(root,path.join(ext,"starter"),"other/route","visual/pic"),"conflict");
 const rd=n=>fs.readFile(path.join(root,n),"utf8");
 assert((await rd(".kilo/agents/teamagent-web.md")).includes('model: "visual/pic"'));
 assert.equal(await host.prepareBridge(root,bridge),"added");
 assert.equal(await host.prepareBridge(root,bridge),"installed");
 assert.equal(await rd("kilo.json"),orig);
 assert.equal(await fs.stat(path.join(root,"kilo.jsonc")).catch(()=>null),null);
 assert.equal(await fs.stat(path.join(root,".kilo","teamagent-studio")).catch(()=>null),null);
 const own=path.join(process.env.XDG_CONFIG_HOME,"kilo","teamagent-studio","entry.mjs");
 assert((await fs.stat(own)).isFile());
 const feed=await host.openFeed(root,{onState(){},onWaiting(){}});const panels=path.join(process.env.LOCALAPPDATA,"TeamAgentStudio/panels-v1");
 const [d]=await fs.readdir(panels),[file]=await fs.readdir(path.join(panels,d));
 const lease=JSON.parse(await fs.readFile(path.join(panels,d,file),"utf8"));
 const rename=fs.rename;
 let held=2;
 fs.rename=async(src,dest)=>{
   if(dest===path.join(panels,d,file)&&held>0){held--;throw Object.assign(Error("sharing"),{code:"EPERM"})}
   return rename(src,dest);
 };
 try{
 const status=await new Promise((r,j)=>{const q=http.request({hostname:"127.0.0.1",port:lease.port,path:"/teamagent/status",method:"POST"},s=>{s.resume();r(s.statusCode)});q.on("error",j);q.end("{}")});
 assert.equal(status,404);
 async function send(protocol){
   const old=protocol===3,root={id:"ses_mixed0001",state:"finished",updated:11};
   const snapshot={mode:"live",connection:"ready",watch:"",at:Date.now()+(old?1000:0),root,children:[],
     roots:[{...root,requestKeys:[old?"legacy":"scoped"]}],workflow:{auditStatus:old?"复核通过":"复核路由待核"}};
   const body=JSON.stringify({protocol,project:lease.project,instance:"observer-"+protocol,revision:lease.revision,snapshot});
   return new Promise((ok,bad)=>{const q=http.request({hostname:"127.0.0.1",port:lease.port,path:"/teamagent/status",method:"POST",
     headers:{authorization:"Bearer "+lease.key}},s=>{s.resume();ok(s.statusCode)});q.on("error",bad);q.end(body)});
 }
 assert.equal(await send(lease.protocol),204);assert.equal(await send(3),400);
 assert.equal(feed.current().roots[0].attention,1);assert.equal(feed.current().workflow.auditStatus,"复核路由待核");
 const a="ses_crossWork0001",b="ses_crossWait0002",c="ses_otherView0003",x="a".repeat(32),y="b".repeat(32);
 const header=(id,requestKeys=[])=>({id,requestKeys,state:"busy",updated:18});
 async function publish(instance,root,roots,closedRequestKeys=[],owner){
   const snapshot={mode:"live",connection:"ready",watch:"",at:Date.now()+100,root,children:[],roots,closedRequestKeys};
   const body=JSON.stringify({protocol:lease.protocol,project:lease.project,instance,owner,revision:lease.revision,snapshot});
   return new Promise((ok,bad)=>{const q=http.request({hostname:"127.0.0.1",port:lease.port,path:"/teamagent/status",method:"POST",
     headers:{authorization:"Bearer "+lease.key}},s=>{s.resume();ok(s.statusCode)});q.on("error",bad);q.end(body)});
 }
 assert.equal(await publish("observer-4",header(a),[header(a,[x]),header(b,[y])]),204);
 assert.equal(await publish("second",header(c),[header(c)],[x]),204);
 let desired;
 for(let i=0;i<100;i++){
   desired=JSON.parse(await fs.readFile(path.join(panels,d,file),"utf8"));if(desired.follow===b)break;
   await new Promise(done=>setTimeout(done,15));
 }
 assert.equal(held,0);assert.equal(desired.watch,"");assert.equal(desired.follow,b);
 await publish("observer-4",header(b),[header(a,[x]),header(b,[y])]);
 assert.equal(feed.current().root.id,b);assert.equal(feed.current().roots.find(r=>r.id===a).attention,0);
  const quiet={...header(a),state:"finished",updated:40};
  await publish("observer-4",quiet,[{...quiet,requestKeys:[x]},header(b)]);
  await publish("second",quiet,[quiet],[x,y]);
  await follows(b);
  const bg={...quiet,id:b},local={...quiet,id:c};
  async function follows(id){
    for(let i=0;i<150;i++){
      if(JSON.parse(await fs.readFile(path.join(panels,d,file),"utf8")).follow===id)return;
      await new Promise(done=>setTimeout(done,15));
    }
    assert.fail("follow "+id);
  }
  await publish("observer-4",quiet,[quiet,{...bg,working:true}],[],process.pid);
  await publish("second",quiet,[quiet,bg]);await new Promise(done=>setTimeout(done,120));
  assert.equal(feed.current().roots.find(r=>r.id===b).working,true);await follows(b);
  for(let i=0;i<2;i++){
    await publish("observer-4",header(c),[{...header(c),updated:20},bg],[],process.pid);
    await publish("second",header(b),[local,{...header(b),updated:44}]);
    await new Promise(done=>setTimeout(done,80));await follows(c);
  }
  await publish("second",header(b),[local,header(b,["c".repeat(32)])]);await follows(b);
 }finally{fs.rename=rename;await feed.close()}
 assert.deepEqual(await fs.readdir(path.join(panels,d)),[]);
 const result={status:"PASS",custom_model_names:true,existing_routes_preserved:true,duplicate_registration_prevented:true,comments_trailing_commas_supported:true,fresh_project_has_no_executable_registration:true,anonymous_local_panel_post:404,close_cleans_lease:true,previousProtocolCannotOverrideReview:true};
 await fs.mkdir(lab.evidence(),{recursive:true});
 await fs.writeFile(path.join(lab.evidence(),"host-regression.json"),JSON.stringify(result,null,2));console.log("Host regression PASS");
})().catch(e=>{
  // Only the failing assertion number or an I/O category survives lab cleanup.
  const line=Number(/host-check\.cjs:(\d+):/.exec(e.stack||"")?.[1]);
  process.exitCode=({EPERM:121,EBUSY:122,EACCES:123,ENOENT:124})[e.code]||line||1;
});

