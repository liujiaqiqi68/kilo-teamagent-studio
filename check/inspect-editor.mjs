import {execFile} from "node:child_process";
import {fileURLToPath} from "node:url";
// Inspect only the disposable VS Code window launched by check/editor.py on its own loopback port.
import fs from "node:fs/promises";import path from "node:path";
const [box,port,out]=process.argv.slice(2);const pause=ms=>new Promise(r=>setTimeout(r,ms));
import lab from "./testlab.cjs";
lab.owned(box);lab.owned(out);
const assert=(v,s)=>{if(!v)throw Error(s)};
const note=s=>fs.appendFile(path.join(box,"cdp.events"),s+"\n");
const exists=p=>fs.stat(path.join(box,p)).then(()=>true,()=>false);
const links=[];
async function link(target){
 const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej});
 let i=0;const pending=new Map(),contexts=new Map(),errors=[];
 ws.onmessage=e=>{const m=JSON.parse(e.data);
  if(m.method==="Runtime.executionContextCreated")contexts.set(m.params.context.id,m.params.context);
  if(m.method==="Runtime.executionContextDestroyed")contexts.delete(m.params.executionContextId);
  if(m.method==="Runtime.executionContextsCleared")contexts.clear();
  if(m.method==="Runtime.exceptionThrown")errors.push(m.params.exceptionDetails.text);
  if(m.id&&pending.has(m.id)){const [res,rej]=pending.get(m.id);pending.delete(m.id);m.error?rej(Error(m.error.message)):res(m.result)}
 };
 ws.onclose=()=>{contexts.clear();for(const [,reject] of pending.values())reject(Error("closed test view"));pending.clear()};
 const send=(method,params={})=>new Promise((resolve,reject)=>{
   if(ws.readyState!==WebSocket.OPEN){reject(Error("closed test view"));return}
   const id=++i,timeout=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout "+method))},5000);
   pending.set(id,[value=>{clearTimeout(timeout);resolve(value)},err=>{clearTimeout(timeout);reject(err)}]);
   ws.send(JSON.stringify({id,method,params}));
 });
 const evalAt=async(expr,id)=>(await send("Runtime.evaluate",{expression:expr,...(id?{contextId:id}:{}),returnByValue:true})).result?.value;
 await send("Runtime.enable");await send("Page.enable").catch(()=>{});
 return {target,ws,send,contexts,evalAt,errors};
}
const byTarget=new Map();
async function connect(){
 const targets=await (await fetch("http://127.0.0.1:"+port+"/json/list")).json();
 for(const t of targets.filter(t=>t.webSocketDebuggerUrl&&["page","iframe","webview"].includes(t.type))){
  if(byTarget.get(t.id)?.ws.readyState!==WebSocket.OPEN){const l=await link(t).catch(()=>null);if(l){byTarget.set(t.id,l);links.push(l)}}
 }
}
async function wait(f,ms=75000){const end=Date.now()+ms;let e;while(Date.now()<end){try{const a=await f();if(a)return a}catch(err){e=err}await pause(280)}throw Error("Timed out. "+(e?.message||""))}
async function context(expr){
 await connect();for(const l of links){if(l.ws.readyState!==WebSocket.OPEN)continue;for(const [id,v] of l.contexts){
  if(v.auxData?.isDefault===false)continue;
  try{if(await l.evalAt(expr,id))return {l,id,read:e=>l.evalAt(e,id)}}catch{}
 }}return null;
}
async function shot(l,file){
 if(!file.includes("选择模型")&&!file.includes("选择档位")){
   await l.send("Input.dispatchMouseEvent",{type:"mouseMoved",x:88,y:155});
   await l.send("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
   await l.send("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
   await pause(420);
 }
 const s=await l.send("Page.captureScreenshot",{format:"png",fromSurface:true});
 await fs.writeFile(path.join(out,file),Buffer.from(s.data,"base64"));
}
async function inspectUpgrade(mode,version){
  await wait(()=>exists("view-"+version+".ready"),80000);
  const id=JSON.parse(await fs.readFile(path.join(box,"retained-session.json"),"utf8")).id;
  const main=await wait(()=>context("!!document.querySelector('.monaco-workbench')"));
  const board=await wait(()=>context("document.querySelector('#project')?.textContent==='升级前保留的示例任务'"));
  if(mode==="upgrade-observe"){
    assert(await board.read("document.querySelector('#source').dataset.kind==='ready'"),"not a live retained session");
    const observed=await board.read("({root:current?.root?.id,pet:document.querySelector('#fishPanel')?.dataset.kind??null})");
    assert(observed.root===id,"session changed between installed versions");
    if(version==="1.7.0"){
      assert(observed.pet&&!['offline','stale','switch','wait'].includes(observed.pet),"upgraded primary pet offline");
      await shot(main.l,"升级后-主代理桌宠.png");
    }
    await fs.writeFile(path.join(out,"real-upgrade-view-"+version+".json"),JSON.stringify({version,retained:true,ready:true,pet:observed.pet}));
    await fs.writeFile(path.join(box,"view-"+version+".done"),"verified real retained session");return;
  }
  if(mode==="upgrade-seed"){
    await board.read("(()=>{const s=document.querySelector('#rootSelect');s.value="+JSON.stringify(id)+";s.dispatchEvent(new Event('change'))})()");
    await wait(()=>board.read("document.querySelector('#caption').textContent.includes('已固定') && !document.querySelector('#files').disabled && document.querySelector('#source').dataset.kind==='ready'"));
    if(process.env.TEAMAGENT_PIN_FIXTURE==="1"){
      await fs.writeFile(path.join(box,"view-"+version+".done"),"old UI pin verified");return;
    }
    await main.l.send("Page.bringToFront");
    await board.read("document.querySelector('#files').focus();document.querySelector('#files').click()");
    let usedNative=false,picker;
    const native=new Promise(resolve=>execFile(process.env.TEAMAGENT_LAB_PYTHON,["-B",fileURLToPath(new URL("./select-test-file.py",import.meta.url)),box],{windowsHide:true,timeout:15000},error=>resolve(!error)));
    try {
      const quick=wait(()=>context("(()=>{const box=[...document.querySelectorAll('.quick-input-widget')].find(x=>x.getClientRects().length&&getComputedStyle(x).display!=='none');const e=box?.querySelector('input');if(!e)return false;e.focus();return true})()"),15000);
      const first=await Promise.race([quick.then(v=>({picker:v})),native.then(v=>v?{native:true}:quick.then(p=>({picker:p})))]);
      usedNative=first.native;picker=first.picker;
    } catch(err){
      await fs.writeFile(path.join(box,"picker-diagnostic.json"),JSON.stringify({button:await board.read("({locked:document.querySelector('#files').disabled,text:document.querySelector('#files').textContent.slice(0,25),source:document.querySelector('#source').dataset.kind})"),widget:await main.read("Array.from(document.querySelectorAll('.quick-input-widget')).map(e=>({visible:e.offsetHeight>0,inputs:e.querySelectorAll('input').length}))")}));
      throw err;
    }
    if(!usedNative){
    await picker.l.send("Input.dispatchKeyEvent",{type:"keyDown",key:"a",code:"KeyA",modifiers:2,windowsVirtualKeyCode:65});
    await picker.l.send("Input.dispatchKeyEvent",{type:"keyUp",key:"a",code:"KeyA",windowsVirtualKeyCode:65});
    await picker.l.send("Input.insertText",{text:path.join(box,"示例 项目","upgraded.csv")});
    await pause(420);
    await picker.l.send("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
    await picker.l.send("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
    }
    await wait(()=>board.read("document.querySelector('#files').textContent.includes('1')"),15000);
  }else{
    await wait(()=>board.read("document.querySelector('#rootSelect').value==="+JSON.stringify(id)+" && document.querySelector('#files').textContent.includes('1')"));
    if(version==="1.7.0"){
      assert(await board.read("document.querySelectorAll('#fishPanel').length===1 && document.querySelector('#source').dataset.kind==='ready' && !['offline','stale','switch','wait'].includes(document.querySelector('#fishPanel').dataset.kind)"),"new fish panel does not follow retained session");
      await fs.writeFile(path.join(out,"fish-inplace.json"),JSON.stringify({version,real_editor:true,pinned_session:true,registered_file_preserved:true,fish_state:await board.read("document.querySelector('#fishPanel').dataset.kind")},null,2));
    }
    await shot(main.l,"升级后-原会话与文件登记.png");
    await board.read("document.querySelector('#handoff').click()");
    await wait(()=>exists("old-baseline-confirmed"),13000);
  }
  await fs.writeFile(path.join(box,"view-"+version+".done"),"yes");
}
try{
 if(process.argv[5]?.startsWith("upgrade-")){await inspectUpgrade(process.argv[5],process.argv[6])}else{
 await wait(()=>exists("editor.open"));await note("tab opened");
 const main=await wait(()=>context("!!document.querySelector('.monaco-workbench')"));
 const button=await wait(()=>main.read("Array.from(document.querySelectorAll('.statusbar-item')).some(n=>n.textContent.includes('协作舱'))"));
 await main.read("Array.from(document.querySelectorAll('.statusbar-item')).find(n=>n.textContent.includes('协作舱')).querySelector('a')?.click()");
 const b=await wait(()=>context("!!document.getElementById('rosterCount') && !!document.getElementById('space')"));
 await note("found native workbench status button and board webview");
 if(["fresh","rebind"].includes(process.argv[5])){
   const fresh=process.argv[5]==="fresh",sel=fresh?"#setupTeam":"#myModels";
   const startSelect=async()=>{await wait(()=>b.read("document.querySelector("+JSON.stringify(sel)+")?.hidden===false"));await b.read("document.querySelector("+JSON.stringify(sel)+").click()")};
   await startSelect();
   async function pick(route,step){
     const expr="(()=>{const w=[...document.querySelectorAll('.quick-input-widget')].find(n=>n.offsetHeight>0 && n.innerText.includes("+JSON.stringify(step)+"));const r=w&&[...w.querySelectorAll('.monaco-list-row')].find(n=>n.innerText.includes("+JSON.stringify(route)+"));if(!r)return null;const q=r.getBoundingClientRect();return {x:q.x+q.width/2,y:q.y+q.height/2}})()";
     const xy=await wait(()=>main.read(expr),23000);
     await main.l.send("Input.dispatchMouseEvent",{type:"mousePressed",...xy,button:"left",clickCount:1});
     await main.l.send("Input.dispatchMouseEvent",{type:"mouseReleased",...xy,button:"left",clickCount:1});
   }
   await wait(()=>main.read("[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].filter(r=>r.offsetHeight>0 && r.innerText.includes('我的助手')).length>=2"));
   if(!fresh){
     await pick("lab-a/text-demo","1/3");
     await wait(()=>main.read("[...document.querySelectorAll('.quick-input-widget')].some(w=>w.offsetHeight&&w.innerText.includes('2/3'))"));
     await main.l.send("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
     await main.l.send("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
     await wait(()=>main.read("![...document.querySelectorAll('.quick-input-widget')].some(w=>w.offsetHeight)"));
     assert(!await exists("local/TeamAgentStudio/personal-models-v1.json"),"cancel wrote a partial selection");
     await startSelect();await wait(()=>main.read("[...document.querySelectorAll('.quick-input-widget')].some(w=>w.offsetHeight&&w.innerText.includes('1/3'))"));
     await shot(main.l,"同事选择模型-实测.png");
   }
   const firstTwo=async()=>{await pick("lab-a/text-demo","1/3");await pick("lab-b/vision-demo","2/3")};
   await firstTwo();
   if(fresh){
     await pick("为复核另选模型","3/3");
     await wait(()=>main.read("[...document.querySelectorAll('.quick-input-widget')].some(w=>w.offsetHeight&&w.innerText.includes('选择独立复核模型')&&w.innerText.includes('lab-c/judge-demo'))"));
     assert(!await main.read("[...document.querySelectorAll('.quick-input-widget')].some(w=>w.offsetHeight&&w.innerText.includes('lab-a/text-demo'))"),"main appeared as independent reviewer");
     await shot(main.l,"复核选择模型-独立候选.png");
     await pick("lab-c/judge-demo","选择独立复核模型");
   }else{
     const dialog=()=>wait(()=>main.read("[...document.querySelectorAll('.quick-input-widget')].some(e=>e.offsetHeight&&e.innerText.includes('再次确认复核使用主控模型')&&e.innerText.includes('取消，本次不修改'))"));
     await pick("复核明确使用主控模型","3/3");await dialog();
     await main.l.send("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
     await main.l.send("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
     await wait(()=>main.read("![...document.querySelectorAll('.quick-input-widget')].some(e=>e.offsetHeight)"));
     assert(!await exists("local/TeamAgentStudio/personal-models-v1.json"),"refusing consent wrote personal data");
     await startSelect();await firstTwo();await pick("复核明确使用主控模型","3/3");await dialog();
     await shot(main.l,"复核选择模型-同路由再次确认.png");
     await pick("确认同模型复核","再次确认复核使用主控模型");
   }
   await wait(()=>main.read("[...document.querySelectorAll('.quick-input-widget')].some(w=>w.offsetHeight&&w.innerText.includes('团队思考档位'))"));
   assert(!await exists("local/TeamAgentStudio/personal-models-v1.json"),"model choices committed before completing effort");
   if(fresh)await shot(main.l,"首次选择档位-实测.png");
   await pick("low","团队思考档位");
   await wait(()=>exists("local/TeamAgentStudio/personal-models-v1.json"));
   if(!fresh){
     await wait(()=>b.read("document.querySelector('#myEffort')?.hidden===false"));
     await b.read("document.querySelector('#myEffort').click()");
     await pick("三组分别选","团队思考档位");await pick("low","1/3");await pick("high","2/3");await pick("high","3/3");
     await wait(async()=>JSON.parse(await fs.readFile(path.join(box,"local/TeamAgentStudio/personal-models-v1.json"),"utf8")).effort?.vision==="high");
   }
   await wait(()=>exists("team-demo/.kilo/agents/teamagent.md"));await wait(()=>exists("config/kilo/teamagent-studio/entry.mjs"));
   await fs.writeFile(path.join(box,"inspected"),"pass");console.log("First-run model picker PASS");
 }else if(process.argv[5]==="desk"){
   await wait(()=>b.read("document.querySelector('#source')?.textContent==='本机已连接 · 等待派单'"),70000);
   await fs.writeFile(path.join(box,"start.job"),"start");
   await wait(()=>b.read("document.querySelector('#rootSelect').options.length===3 && Number(document.querySelector('#working').textContent)>0"),35000);
   const select=await b.read("(()=>{const s=document.querySelector('#rootSelect');const v=[...s.options].find(o=>o.textContent.includes('示例交接')).value;s.value=v;s.dispatchEvent(new Event('change'));return v})()");
   await wait(()=>b.read("document.querySelector('#project').textContent.includes('示例交接') && document.querySelector('#observed').textContent==='0'"));
   await fs.writeFile(path.join(box,"release"),"yes");
   await wait(()=>exists("driver.done"));
   await shot(main.l,"固定会话-窗口实测.png");
   await b.read("document.querySelector('#files').click()");
   await wait(()=>main.read("!!document.querySelector('.quick-input-widget input:focus')"),15000);
   await main.l.send("Input.dispatchKeyEvent",{type:"keyDown",key:"a",code:"KeyA",modifiers:2,windowsVirtualKeyCode:65});
   await main.l.send("Input.dispatchKeyEvent",{type:"keyUp",key:"a",code:"KeyA",windowsVirtualKeyCode:65});
   await main.l.send("Input.insertText",{text:path.join(box,"team-demo","review.csv")});
   await pause(450);
   await main.l.send("Input.dispatchKeyEvent",{type:"keyDown",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
   await main.l.send("Input.dispatchKeyEvent",{type:"keyUp",key:"Enter",code:"Enter",windowsVirtualKeyCode:13});
   await wait(()=>b.read("document.querySelector('#files').textContent.includes('1')"),14000);
   await fs.writeFile(path.join(box,"team-demo","review.csv"),"v2,updated");
   await b.read("document.querySelector('#handoff').click()");
   await wait(()=>exists("actual-handoff.md"),14000);
   const actual=await fs.readFile(path.join(box,"actual-handoff.md"),"utf8");
   assert(actual.includes("归档 · 示例交接")&&actual.includes("已变更")&&actual.includes("review.csv")&&!actual.includes("示例站点")&&actual.includes("实派 0 · 已结束 0 · 失败 0")&&actual.includes("未派单／单人完成"),"mixed handoff");
   await fs.writeFile(path.join(out,"编辑器导出的合成交接单.md"),actual);
   await fs.writeFile(path.join(box,"reopen-board"),"go");
   await wait(()=>exists("reopen-done"),15000);
   await note("board reopened");
   const renewed=await wait(()=>context("document.querySelector('#rootSelect')?.value==="+JSON.stringify(select)+" && document.querySelector('#files')?.textContent.includes('1')"));
   await note("pinned root persisted");
   await renewed.read("const sw=document.querySelector('#rootSelect');sw.value='';sw.dispatchEvent(new Event('change'))");
   await wait(()=>renewed.read("document.querySelector('#project').textContent.includes('示例站点') && document.querySelector('#observed').textContent==='7'"));
   await fs.writeFile(path.join(out,"editor-session-desk.json"),JSON.stringify({status:"PASS",real_installed_VSIX:true,two_native_roots:true,dropdown_pinned:true,other_team_finished_without_switch:true,real_file_picker:true,one_click_editable_markdown:true,changed_file_reported:true,no_cross_session_records:true,restored_pin_and_receipt_after_panel_reopen:true,auto_follow_restored:true,provider:"loopback fixture"},null,2));
   await fs.writeFile(path.join(box,"inspected"),"pass");console.log("New session desk editor integration PASS");
 }else{
 await wait(()=>b.read("document.querySelector('#source')?.textContent==='本机已连接 · 等待派单'"),70000);
 await fs.writeFile(path.join(box,"start.job"),"start");
 await wait(()=>b.read("Number(document.querySelector('#working').textContent)>0"),35000);
 const fleet=process.argv[5]==="fleet";
 if(!fleet){
   assert(await b.read("document.querySelector('#fishCounts').textContent===document.querySelector('#observed').textContent+' 个子会话 · '+document.querySelector('#working').textContent+' 个执行中'"),"fish counters diverge from selected live feed");
   await wait(()=>b.read("document.querySelector('#fishModel').textContent==='text-demo' && !document.querySelector('#fishDesktop').hidden"),10000);
   await b.read("document.querySelector('#fishCharacter').click()");
   const pickPoint=await wait(()=>main.read("(()=>{const w=[...document.querySelectorAll('.quick-input-widget')].find(x=>x.offsetHeight&&x.innerText.includes('text-demo'));const line=w&&[...w.querySelectorAll('.monaco-list-row')].find(x=>x.innerText.trim()==='GLM');if(!line)return null;const q=line.getBoundingClientRect();return {x:q.x+q.width/2,y:q.y+q.height/2};})()"),10000);
   await main.l.send("Input.dispatchMouseEvent",{type:"mousePressed",...pickPoint,button:"left",clickCount:1});
   await main.l.send("Input.dispatchMouseEvent",{type:"mouseReleased",...pickPoint,button:"left",clickCount:1});
   await wait(()=>b.read("document.querySelector('#fishFace')?.getAttribute('aria-label')?.includes('GLM')"),8000);
   await b.read("document.querySelector('#fishDesktop').click()");
   await wait(()=>b.read("document.querySelector('#fishDesktop').getAttribute('aria-pressed')==='true'"),11000);
   await b.read("document.querySelector('#fishQuiet').click()");
   assert(await b.read("document.querySelector('#fishQuiet').getAttribute('aria-pressed')==='true'"),"quiet toggle");
   await b.read("document.querySelector('#fishQuiet').click();document.querySelector('#fishAction').click()");
   assert(await b.read("document.querySelector('#details').open && document.querySelectorAll('.detailRow').length>0"),"fish task action opens real session details");
   await b.read("document.querySelector('#close').click()");
   await b.read("document.querySelector('#fishDesktop').click()");
   await wait(()=>b.read("document.querySelector('#fishDesktop').getAttribute('aria-pressed')==='false'"),5000);
 }
 if(fleet)await wait(()=>b.read("Number(document.querySelector('#working').textContent)>=8"),6500).catch(()=>{});
 if(!fleet){
   await shot(main.l,"编辑器实测-派单中.png");
   const rect=await main.read("(()=>{const area=document.querySelector('.part.editor')?.getBoundingClientRect();if(!area)return null;const f=[...document.querySelectorAll('iframe')].map(e=>e.getBoundingClientRect()).filter(r=>r.width>160&&r.height>160&&r.x+r.width/2>area.left&&r.x+r.width/2<area.right&&r.y+r.height/2>area.top&&r.y+r.height/2<area.bottom).sort((a,b)=>b.width*b.height-a.width*a.height)[0];return f?{x:f.x,y:f.y,width:f.width,height:f.height}:null})()");
   if(rect){
     const bottom=await b.read("document.querySelector('footer').getBoundingClientRect().bottom+10");
     const clip={x:rect.x,y:rect.y,width:rect.width,height:Math.min(rect.height,bottom||rect.height),scale:1};
     const demo=await main.l.send("Page.captureScreenshot",{format:"png",fromSurface:true,clip});
     await fs.writeFile(path.join(out,"public-demo.png"),Buffer.from(demo.data,"base64"));
   }
 }await note("actual busy frame observed");
 await fs.writeFile(path.join(box,"release"),"1");
 await wait(()=>b.read(fleet?"document.querySelector('#done')?.textContent==='50' && document.querySelector('[data-roster-role=lead] .stateTag')?.textContent==='已完成'":"document.querySelector('#done')?.textContent==='7' && document.querySelector('#bayStatus')?.textContent==='已完成'"),95000);
 if(fleet){
   assert(await b.read("document.querySelector('#bayStatus').innerText==='按岗位分队' && document.querySelectorAll('#crew .node').length===5"),"automatic grouping");
   await shot(main.l,"编辑器实测-50个子任务分队.png");
   await b.read("document.querySelector('#formation').click()");
   assert(await b.read("document.querySelectorAll('#crew .node').length===51"),"all 50 child avatars");
   await shot(main.l,"编辑器实测-50个子任务.png");
 }
 if(!fleet){
   const f=await b.read("({kind:document.querySelector('#fishPanel').dataset.kind,count:document.querySelector('#fishCounts').textContent,source:document.querySelector('#source').dataset.kind})");
   assert(f.source==="ready"&&f.count==="7 个子会话 · 0 个执行中"&&["ended","issue"].includes(f.kind),"a session-end must not imply verified delivery");
   await fs.writeFile(path.join(out,"fish-real-editor.json"),JSON.stringify({real_editor:true,real_kilo:true,provider:"synthetic-loopback",busy_counters_match:true,task_action:true,quiet_toggle:true,native_handshake_from_installed_VSIX:true,primary_model_receipt:"text-demo",actual_alias_pick:"GLM",rendered_character_after_choice:true,final:f},null,2));
 }
 await b.read("document.querySelector('#all').click()");
 assert(await b.read("document.querySelector('dialog').open && document.querySelectorAll('.detailRow').length==="+(fleet?51:8)),"missing rendered children");
 await b.read("document.querySelector('#close').click()");
 await b.read("document.querySelector('[data-roster-role=web]').click()");
 assert(await b.read("document.querySelector('#detailHeading').textContent.includes('前端') && document.querySelectorAll('.detailRow').length"+(fleet?">2":"===2")),"role filter");
 await b.read("document.querySelector('#close').click();document.querySelector('#crew .node[data-unit^=ses_]:not(.lead)').click()");
 assert(await b.read("document.querySelectorAll('.detailRow').length===1"),"avatar detail");
 await b.read("document.querySelector('#close').click()");
 if(!fleet)await shot(main.l,"编辑器实测-完成.png");
 const result={status:"PASS",source:"packaged VSIX in a real isolated VS Code editor with the official Kilo extension, two loopback synthetic providers",one_panel:true,visible_status_button:button,status_click_reopened:true,role_click_filtered:true,avatar_click_filtered:true,connected_idle:true,busy_observed:true,finished_children:7,detail_rows:8,company_API_tested:false};
 if(fleet)Object.assign(result,{finished_children:50,detail_rows:51,auto_grouped:true,all_50_clickable:true,fixture_batch_size:8,observed_peak:await b.read("Number(document.querySelector('#peak').textContent)")});
 await fs.writeFile(path.join(out,fleet?"editor-fleet.json":"editor-smoke.json"),JSON.stringify(result,null,2));
 await fs.writeFile(path.join(box,"inspected"),"pass");console.log("Editor integration PASS");
 }
}}finally{for(const l of links)l.ws.close()}

