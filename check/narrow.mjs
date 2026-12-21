/* Render the shipped panel with local synthetic data. Pass --preview for the README image. */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath,pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import lab from "./testlab.cjs";
lab.start(fileURLToPath(import.meta.url));
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp=lab.scratch("desk-narrow-"), profile=path.join(tmp,"browser");
const idA="ses_sample_demo_AA0001", idB="ses_sample_demo_BB0002";
const sampled=Date.UTC(2026,0,2,9,15);
const title="组件库 · 发布检查";
const checkWorkflow=process.argv.includes("--workflow");
const state={mode:"live",connection:"ready",watch:idA,routes:{},at:sampled,fileCount:1,
  root:{id:idA,title,role:"lead",state:"busy",model:"demo/planner",variant:"standard"},
  roots:[{id:idA,title,state:"busy",attention:0},{id:idB,title:"网页 · 布局调整",state:"busy",attention:1}],
  children:[
    {id:"ses_sampleChild01",parent:idA,title:"核对组件清单",role:"api",state:"busy",model:"demo/text",variant:"standard",started:sampled-40000},
    {id:"ses_sampleChild02",parent:idA,title:"构建示例页面",role:"web",state:"finished",model:"demo/web",variant:"standard",started:sampled-39000,ended:sampled-4000},
    {id:"ses_sampleChild03",parent:idA,title:"检查窄屏预览",role:"vision",state:"busy",model:"demo/vision",variant:"high",started:sampled-23000},
    {id:"ses_sampleChild04",parent:idA,title:"复核变更列表",role:"review",state:"finished",model:"demo/text",variant:"standard",started:sampled-26000,ended:sampled-9000}
  ]};
const pair={lead:"demo/planner",vision:"demo/web",reviewEffective:"demo/auditor",reviewSameRoute:false,reviewEffortEffective:"high",effort:{lead:"standard",vision:"high"}};
if(checkWorkflow){
 state.children[3].state="failed";
 state.workflow={id:"weekly-release",state:"blocked",concurrency:2,maxDispatches:6,dispatches:4,tasks:[
  {id:"组件清单",state:"running",childId:state.children[0].id,reason:"正在核对输入清单"},
  {id:"示例页面",state:"passed",childId:state.children[1].id,reason:"示例文件已生成",evidence:[{path:"示例页.html",sha256:"a".repeat(64)}]},
  {id:"跨端预览",state:"running",childId:state.children[2].id,reason:"等待预览结果"},
  {id:"签收核对",state:"failed",childId:state.children[3].id,reason:"缺少窄屏验收截图"},
  {id:"发布登记",state:"blocked",reason:"等待签收核对通过"}]};
 state.compatibility={status:"limited",kiloVersion:"7.8.32",protocol:3,missingMethods:["session.status"],unknownEvents:[],unknownStates:[],invalidResponses:[]};
}
const evidence=lab.evidence();
await fs.mkdir(evidence,{recursive:true});
const nonce="layoutCheck42";
const setup='<script nonce="'+nonce+'">window.testEvents=[];window.acquireVsCodeApi=()=>({postMessage:m=>window.testEvents.push(m)});</script>';
const initial=[{type:"status",snapshot:state}];
if(checkWorkflow)initial.push({type:"profile",available:true,pair});
const live='<script nonce="'+nonce+'">'+initial.map(m=>"window.postMessage("+JSON.stringify(m)+',"*");').join("")+"</script>";
let source;
if(process.argv.includes("--source")){
 source=await fs.readFile(path.join(root,"src/ui/layout.html"),"utf8");
 for(const [marker,name] of Object.entries({STYLE:"style.css",ART:"art.js",FLEET:"fleet.js",APP:"room.js"})){
  const data=await fs.readFile(path.join(root,"src/ui",name),"utf8");
  source=source.replace("/*__"+marker+"__*/",()=>data);
 }
}else source=await fs.readFile(path.join(root,process.argv.includes("--personal")?"dist/personal/board.html":"extension/board.html"),"utf8");
source=source.replaceAll("__SCRIPT_NONCE__",nonce);
const file=path.join(tmp,"panel.html");await fs.writeFile(file,source.replace("</head>",setup+"</head>").replace("</body>",live+"</body>"));
const chrome=lab.program(process.argv[2],"chrome.exe");
const child=spawn(chrome,["--headless","--disable-gpu","--disable-background-networking","--disable-extensions","--disk-cache-dir="+path.join(tmp,"disk-cache"),"--crash-dumps-dir="+path.join(tmp,"crash-dumps"),"--no-first-run","--no-default-browser-check","--remote-debugging-address=127.0.0.1","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{windowsHide:true,stdio:"ignore"});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,timeout=12000){const end=Date.now()+timeout;while(Date.now()<end){try{const value=await fn();if(value)return value}catch{}await wait(75)}throw Error("layout check timed out")}
let ws;
try{
 const port=await until(async()=>Number((await fs.readFile(path.join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0]));
 const tabs=await (await fetch("http://127.0.0.1:"+port+"/json/list")).json();
 ws=new WebSocket(tabs.find(t=>t.type==="page").webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});
 let sequence=0;const pending=new Map();
 ws.onmessage=e=>{const m=JSON.parse(e.data);if(pending.has(m.id)){const [ok,fail]=pending.get(m.id);pending.delete(m.id);if(m.error)fail(Error(m.error.message));else ok(m.result)}};
 const send=(method,params={})=>new Promise((ok,fail)=>{const id=++sequence;pending.set(id,[ok,fail]);ws.send(JSON.stringify({id,method,params}))});
 const evaluate=async expression=>(await send("Runtime.evaluate",{expression,returnByValue:true})).result?.value;
 await send("Page.enable");
 const dimensions=[];
 await send("Emulation.setTimezoneOverride",{timezoneId:"UTC"});
 const post=async packet=>evaluate("window.postMessage("+JSON.stringify(packet)+", '*')");
 const screenshot=async name=>{
  const shot=await send("Page.captureScreenshot",{format:"png",fromSurface:true});
  await fs.writeFile(path.join(evidence,name),Buffer.from(shot.data,"base64"));
 };
 for(const width of (checkWorkflow||process.argv.includes("--preview")?[1200,440,360]:[440,360])){
  await send("Emulation.setDeviceMetricsOverride",{width,height:width===1200?880:840,deviceScaleFactor:1,mobile:false});
  await send("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:"reduce"}]});
  await send("Page.navigate",{url:pathToFileURL(file).href+"?w="+width});
  await until(()=>evaluate("document.querySelector('#project')?.textContent==="+JSON.stringify(title)+" && !document.querySelector('#attentionRoot').hidden"));
  await wait(350);
  const metrics=await evaluate("({viewport:innerWidth,doc:document.documentElement.scrollWidth,fields:[...document.querySelectorAll('#sessionTools button,#sessionTools select')].filter(x=>!x.hidden).map(n=>{const r=n.getBoundingClientRect();return [n.id,Math.round(r.left),Math.round(r.right),Math.round(r.top)]})})");
  assert.equal(metrics.viewport,width);assert(metrics.doc<=width,JSON.stringify(metrics));
  assert(metrics.fields.every(x=>x[1]>=0&&x[2]<=width&&x[3]<840),JSON.stringify(metrics));
  if(checkWorkflow){
   const values=()=>evaluate("['planned','observed','done','failed'].map(id=>document.getElementById(id).textContent)");
   assert.deepEqual(await values(),["5","4","2","1"]);
   assert(await evaluate("document.querySelector('#adapterWarning').textContent.includes('7.8.32')&&document.querySelector('#adapterWarning').textContent.includes('session.status')"));
   assert(await evaluate("document.querySelector('#profileReview').textContent.includes('demo/auditor')&&!document.querySelector('#profileRoutes').hidden"));
   await evaluate("document.querySelector('#exportHandoff').click()");
   assert.deepEqual(await evaluate("window.testEvents.at(-1)"),{type:"handoff",id:idA,export:true});
   await evaluate("document.querySelector('#workflow').open=true");
   assert(await evaluate("document.querySelector('#workflowTasks').children.length===5&&document.querySelector('#workflowTasks').textContent.includes('缺少窄屏验收截图')"));
   await screenshot("workflow-"+width+".png");
   await evaluate("document.querySelector('#decision').click();document.querySelector('#decisionText').value='按签收版本交付';document.querySelector('#decisionReason').value='双方已确认范围';document.querySelector('#decisionEvidence').value='周五签收单';document.querySelector('#decisionNext').value='收到复核回执后归档'");
   assert(await evaluate("document.querySelector('#decisionDialog').open"));
   if(width===440)await screenshot("decision-form-440.png");
   await evaluate("document.querySelector('#decisionForm').requestSubmit()");
   const event=await evaluate("window.testEvents.at(-1)");
   assert.equal(event.type,"decision");assert.equal(event.id,idA);assert.equal(event.record.source,"user");assert.equal(event.record.reason,"双方已确认范围");
   await post({type:"decision-result",id:idA,saved:false});
   await until(()=>evaluate("document.querySelector('#decisionDialog').open&&!document.querySelector('#decisionSave').disabled"));
   await evaluate("document.querySelector('#decisionSource').value='model';document.querySelector('#decisionForm').requestSubmit()");
   assert.equal((await evaluate("window.testEvents.at(-1)")).record.source,"model");
   await post({type:"decision-result",id:idA,saved:true});await until(()=>evaluate("!document.querySelector('#decisionDialog').open"));
   const duplicate={...state,children:[...state.children,state.children[0]]};await post({type:"status",snapshot:duplicate});
   await until(()=>evaluate("document.querySelector('#observed').textContent==='4'"));
   const soloId="ses_sample_demo_SOLO003",soloTitle="单人周报草稿";
   const solo={...state,compatibility:{kiloVersion:"7.8.32",protocol:3,status:"available"},watch:soloId,roots:[{id:soloId,title:soloTitle,state:"finished",attention:0}],fileCount:0,children:[],workflow:undefined,noDispatch:true,root:{...state.root,id:soloId,title:soloTitle,state:"finished"}};
   await post({type:"status",snapshot:solo});
   await until(()=>evaluate("!document.querySelector('#noDispatch').hidden&&document.querySelector('#planned').textContent==='未登记'"));
   assert.deepEqual(await values(),["未登记","0","0","0"]);
   if(width===360)await screenshot("no-dispatch-360.png");
   const rolling={...solo,plan:{id:"p",source:"dispatch-intent",count:1,tasks:[]},noDispatch:false};
   await post({type:"status",snapshot:rolling});await until(()=>evaluate("document.querySelector('#noDispatch').hidden&&document.querySelector('#planSource').textContent.includes('逐笔登记')"));
   const planned={...rolling,plan:{id:"p",source:"declared",count:3,tasks:[]},root:{...solo.root,state:"busy"},noDispatch:true};
   await post({type:"status",snapshot:planned});await until(()=>evaluate("document.querySelector('#planned').textContent==='3'&&document.querySelector('#noDispatch').hidden"));
   await post({type:"status",snapshot:{...state,noDispatch:true}});await until(()=>evaluate("document.querySelector('#observed').textContent==='4'&&document.querySelector('#noDispatch').hidden"));
   if(width===440){
    await evaluate("document.querySelector('#profileRoutes').open=true;document.querySelector('#profileRoutes').scrollIntoView({block:'center'})");
    await screenshot("personal-routes-440.png");await evaluate("window.scrollTo(0,0)");
   }
   await post({type:"profile",available:true,pair:{...pair,reviewEffective:pair.lead,reviewSameRoute:true}});
   await until(()=>evaluate("document.querySelector('#profileReview').textContent.includes('已确认与主控同模型')"));
   await post({type:"profile",available:true,pair:{...pair,reviewEffective:null,reviewSameRoute:false}});
   await until(()=>evaluate("document.querySelector('#profileReview').textContent.includes('未启用')"));
   await evaluate("document.querySelector('#decision').click()");
   await post({type:"status",snapshot:{...state,connection:"offline",root:null,children:[],compatibility:{...state.compatibility,status:"unavailable"}}});
   await until(()=>evaluate("!document.querySelector('#decisionDialog').open&&document.querySelector('#decision').disabled&&document.querySelector('#adapterWarning').textContent.includes('不可用')"));
   await post({type:"status",snapshot:state});await until(()=>evaluate("!document.querySelector('#decision').disabled"));
  }else await screenshot(width===1200?"panel-preview.png":"layout-"+width+".png");
  if(process.argv.includes("--swarm")){
    const model=structuredClone(state);model.root.state="scheduled";model.roots[0].state="scheduled";model.roots[1].attention=0;
    model.children[0].state="offline";model.children[0].tool="board_post";model.children[0].updated=sampled;
    model.compatibility={status:"available",protocol:4,kiloVersion:"7.8.32"};
    await post({type:"status",snapshot:model});await until(()=>evaluate("document.querySelector('#bayStatus').textContent==='已定时'"));
    assert.deepEqual(await evaluate("['observed','working','done','failed'].map(k=>document.getElementById(k).textContent)"),["4","1","2","0"]);
    assert(await evaluate("document.querySelector('#adapterWarning').textContent.includes('SDK 观测可用')&&document.querySelector('#signal').textContent.includes('会话离线')"));
    await evaluate("document.querySelector('#swarmTitle').click()");
    const ticket=await evaluate("window.testEvents.at(-1).ticket");
    assert.match(ticket,/^[a-f0-9-]{36}$/);
    assert.deepEqual(await evaluate("window.testEvents.at(-1)"),{type:"swarm-watch",id:idA,ticket});
    const packet={type:"swarm-page",id:idA,ticket,page:{state:"ready",revision:4,more:false,rows:[
      {from:"独立复核",to:"主控",at:sampled,kind:"RESULT",reply:true,body:"已核对 12 个组件，窄屏下的工具栏还有一处换行。"},
      {from:"网页实现",to:"视觉核对",at:sampled-81000,kind:"ASK",body:"请确认 360 像素宽度下，导出按钮是否仍然可见。"},
      {from:"主控",to:"全体",at:sampled-185000,kind:"INFO",body:"本轮先核对布局，再检查交互。请附上复现步骤。"}
    ]}};
    await post(packet);await until(()=>evaluate("document.querySelectorAll('#swarmList li').length===3"));
    assert(await evaluate("document.documentElement.scrollWidth<=innerWidth"));
    await evaluate("document.querySelector('#swarm').scrollIntoView({block:'center'})");await wait(280);
    await screenshot((process.argv.includes("--personal")?"personal-":"")+"swarm-"+width+".png");
    const clickTab=k=>evaluate("document.querySelector('[data-view="+k+"]').click()");
    await clickTab("focus");assert(await evaluate("document.querySelectorAll('#swarmList li').length===1&&document.querySelector('#swarmList').innerText.includes('导出按钮')"));
    await clickTab("tools");assert(await evaluate("document.querySelector('#swarmList').innerText.includes('board_post')"));
    await clickTab("all");
    await post({...packet,id:idB,page:{state:"ready",rows:[]}});await wait(100);
    assert.equal(await evaluate("document.querySelectorAll('#swarmList li').length"),3);
    await post({...packet,page:{state:"ready",rows:[{...packet.page.rows[0],body:"<img src=x onerror=alert(1)>"}]}});
    await until(()=>evaluate("document.querySelector('#swarmList').innerText.includes('<img')&&!document.querySelector('#swarmList img')"));
    await post({...packet,page:{state:"unavailable"}});
    await until(()=>evaluate("document.querySelector('#swarmFeed').hidden&&!document.querySelector('#swarmList').childElementCount"));
    assert.deepEqual(await evaluate("window.testEvents.at(-1)"),{type:"swarm-watch",id:""});
    await post(packet);await wait(80);assert(await evaluate("!document.querySelector('#swarmList').childElementCount"));
    await evaluate("document.querySelector('#swarmTitle').click()");
    await post(packet);await post({...packet,page:{state:"unavailable"}});await wait(80);
    assert(await evaluate("!document.querySelector('#swarmFeed').hidden&&!document.querySelector('#swarmList').childElementCount"));
    packet.ticket=await evaluate("window.testEvents.at(-1).ticket");assert.notEqual(packet.ticket,ticket);
    await post({...packet,page:{state:"unsupported"}});await until(()=>evaluate("!document.querySelector('#swarmList').childElementCount&&document.querySelector('#swarmInfo').textContent.includes('接口')"));
    await post(packet);await until(()=>evaluate("document.querySelectorAll('#swarmList li').length===3"));
    await post({type:"swarm-dismiss"});
    await until(()=>evaluate("document.querySelector('#swarmFeed').hidden&&!document.querySelector('#swarmList').childElementCount"));
    await evaluate("document.querySelector('#swarmTitle').click()");
    packet.ticket=await evaluate("window.testEvents.at(-1).ticket");
    await post(packet);await until(()=>evaluate("document.querySelectorAll('#swarmList li').length===3"));
    await post({type:"status",snapshot:{...model,root:{...model.root,id:idB},watch:idB}});
    await until(()=>evaluate("document.querySelector('#swarmFeed').hidden&&!document.querySelector('#swarmList').childElementCount"));
    await post({type:"status",snapshot:state});await until(()=>evaluate("!document.querySelector('#attentionRoot').hidden"));
    await evaluate("window.scrollTo(0,0)");
  }
  await evaluate("document.querySelector('#attentionRoot').click()");
  const action=await evaluate("window.testEvents.at(-1)");
  assert.deepEqual(action,{type:"pin",id:idB});
  dimensions.push(metrics);
 }
 await fs.writeFile(path.join(evidence,checkWorkflow?"workflow-layout.json":"layout.json"),JSON.stringify({status:"PASS",surface:(process.argv.includes("--source")?"source-assembled panel":"shipped panel")+" rendered in real headless Chrome with synthetic state",dimensions,cross_team_attention_button_targets_correct_root:true,decision_workflow_models_and_no_dispatch:checkWorkflow},null,2));
 console.log("Panel widths and attention button PASS",dimensions.map(d=>d.viewport));
}finally{if(ws?.readyState===WebSocket.OPEN)ws.close();child.kill();}
