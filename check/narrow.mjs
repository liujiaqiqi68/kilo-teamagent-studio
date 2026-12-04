/* Render the shipped panel with local synthetic data. Pass --preview for the README image. */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath,pathToFileURL} from "node:url";
import assert from "node:assert/strict";
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"desk-narrow-")), profile=path.join(tmp,"browser");
const idA="ses_sample_demo_AA0001", idB="ses_sample_demo_BB0002";
const sampled=Date.UTC(2026,0,2,9,15);
const title="组件库 · 发布检查";
const state={mode:"live",connection:"ready",watch:idA,routes:{},at:sampled,fileCount:1,
  root:{id:idA,title,role:"lead",state:"busy",model:"demo/planner",variant:"standard"},
  roots:[{id:idA,title,state:"busy",attention:0},{id:idB,title:"网页 · 布局调整",state:"busy",attention:1}],
  children:[
    {id:"ses_sampleChild01",parent:idA,title:"核对组件清单",role:"api",state:"busy",model:"demo/text",variant:"standard",started:sampled-40000},
    {id:"ses_sampleChild02",parent:idA,title:"构建示例页面",role:"web",state:"finished",model:"demo/web",variant:"standard",started:sampled-39000,ended:sampled-4000},
    {id:"ses_sampleChild03",parent:idA,title:"检查窄屏预览",role:"vision",state:"busy",model:"demo/vision",variant:"high",started:sampled-23000},
    {id:"ses_sampleChild04",parent:idA,title:"复核变更列表",role:"review",state:"finished",model:"demo/text",variant:"standard",started:sampled-26000,ended:sampled-9000}
  ]};
const evidence=path.join(root,"evidence");
await fs.mkdir(evidence,{recursive:true});
const nonce="layoutCheck42";
const setup='<script nonce="'+nonce+'">window.testEvents=[];window.acquireVsCodeApi=()=>({postMessage:m=>window.testEvents.push(m)});</script>';
const live='<script nonce="'+nonce+'">window.postMessage('+JSON.stringify({type:"status",snapshot:state})+', "*");</script>';
const source=(await fs.readFile(path.join(root,"extension/board.html"),"utf8")).replaceAll("__SCRIPT_NONCE__",nonce);
const file=path.join(tmp,"panel.html");await fs.writeFile(file,source.replace("</head>",setup+"</head>").replace("</body>",live+"</body>"));
const chrome=process.argv[2];assert(chrome,"Pass the path to Chrome");
const child=spawn(chrome,["--headless","--disable-gpu","--disable-background-networking","--disable-extensions","--no-first-run","--no-default-browser-check","--remote-debugging-address=127.0.0.1","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{windowsHide:true,stdio:"ignore"});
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
 for(const width of (process.argv.includes("--preview")?[1200,440,360]:[440,360])){
  await send("Emulation.setDeviceMetricsOverride",{width,height:width===1200?880:840,deviceScaleFactor:1,mobile:false});
  await send("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:"reduce"}]});
  await send("Page.navigate",{url:pathToFileURL(file).href+"?w="+width});
  await until(()=>evaluate("document.querySelector('#project')?.textContent==="+JSON.stringify(title)+" && !document.querySelector('#attentionRoot').hidden"));
  await wait(350);
  const metrics=await evaluate("({viewport:innerWidth,doc:document.documentElement.scrollWidth,fields:[...document.querySelectorAll('#sessionTools button,#sessionTools select')].filter(x=>!x.hidden).map(n=>{const r=n.getBoundingClientRect();return [n.id,Math.round(r.left),Math.round(r.right),Math.round(r.top)]})})");
  assert.equal(metrics.viewport,width);assert(metrics.doc<=width,JSON.stringify(metrics));
  assert(metrics.fields.every(x=>x[1]>=0&&x[2]<=width&&x[3]<840),JSON.stringify(metrics));
  const shot=await send("Page.captureScreenshot",{format:"png",fromSurface:true});
  await fs.writeFile(path.join(evidence,width===1200?"panel-preview.png":"layout-"+width+".png"),Buffer.from(shot.data,"base64"));
  await evaluate("document.querySelector('#attentionRoot').click()");
  const action=await evaluate("window.testEvents.at(-1)");
  assert.deepEqual(action,{type:"pin",id:idB});
  dimensions.push(metrics);
 }
 await fs.writeFile(path.join(root,"evidence/layout.json"),JSON.stringify({status:"PASS",surface:"shipped panel rendered in real headless Chrome with synthetic state",dimensions,cross_team_attention_button_targets_correct_root:true},null,2));
 console.log("Panel widths and attention button PASS",dimensions.map(d=>d.viewport));
}finally{if(ws?.readyState===WebSocket.OPEN)ws.close();child.kill();}
