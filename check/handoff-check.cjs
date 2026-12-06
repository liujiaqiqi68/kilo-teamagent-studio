"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
const assert=require("node:assert/strict");
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const Module=require("node:module");
const execFile=require("node:util").promisify(require("node:child_process").execFile);
const {fingerprint,verify,handoff}=require("../extension/handoff.cjs");
(async()=>{
 const tmp=lab.scratch("handoff-case-"),root=path.join(tmp,"中文 项目"),out=path.join(tmp,"outside");await fs.mkdir(root);await fs.mkdir(out);
 const name="验收 表.csv",file=path.join(root,name);
 await fs.writeFile(file,"abc");
 const hash="ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
 assert.deepEqual(await fingerprint(root,name),{state:"read",sha256:hash,bytes:3});
 const record={path:name,sha256:hash,registered:0};
 assert.equal((await verify(root,[record]))[0].state,"same");
 await fs.writeFile(file,"abd");assert.equal((await verify(root,[record]))[0].state,"changed");
 assert.equal((await fingerprint(root,"../outside/x")).state,"outside");
 await fs.writeFile(path.join(out,"remote.txt"),"private");
 await fs.symlink(out,path.join(root,"alias"),"junction");
 assert.equal((await fingerprint(root,"alias/remote.txt")).state,"outside");
 const A="ses_abcdefgh12345678",B="ses_abcdefgh87654321",memory=new Map();
 const state={keys:()=>[...memory.keys()],get:(k,v)=>memory.has(k)?memory.get(k):v,update:async(k,v)=>{if(v===undefined)memory.delete(k);else memory.set(k,v)}};
 let id=A,online=true,watch="",choose="add",confirm=false,docs=[];
 const snapshot=()=>online?{root:{id,title:id===A?"任务 A":"任务 B",state:"busy"},children:[{id:"child",title:"素材 ![x](https://example.invalid/) <img>",state:"failed"}],routes:{},roots:[{id:A},{id:B}],watch,connection:"ready",at:Date.now()}:null;
 const api={ProgressLocation:{Window:1},ViewColumn:{Active:1},Uri:{file:fsPath=>({scheme:"file",fsPath})},
   workspace:{openTextDocument:async v=>(docs.push(v.content),v)},
   window:{showQuickPick:async items=>choose==="remove"?items[0].action?items[1]:[items[0]]:items[0],
     showOpenDialog:async()=>[api.Uri.file(file)],withProgress:async(_opt,fn)=>fn(),showInformationMessage(){},showWarningMessage:async()=>confirm?"更新基准":undefined,async showTextDocument(){}}};
 const old=Module._load;Module._load=function(p,...args){return p==="vscode"?api:old.call(this,p,...args)};
 let sessionDesk;try{({sessionDesk}=require("../extension/session-desk.cjs"))}finally{Module._load=old}
 const e={feed:{current:snapshot,select:x=>{watch=x}},panel:{webview:{postMessage:async()=>true}}};
 let desk=sessionDesk(root,state,e,()=>true);
 await desk.action({type:"pin",id:A});
 desk=sessionDesk(root,state,e,()=>true);assert.equal(desk.selection(),A);
 await fs.writeFile(file,"abc");await desk.action({type:"files",id:A});assert.equal(desk.count(A),1);assert.equal(desk.count(B),0);
 await desk.action({type:"handoff",id:A});assert(docs.at(-1).includes("与登记版本一致")&&docs.at(-1).includes(hash)&&docs.at(-1).includes("查看报错"));
 await fs.writeFile(file,"abd");await desk.action({type:"files",id:A});await desk.action({type:"handoff",id:A});assert(docs.at(-1).includes("已变更")&&docs.at(-1).includes(hash));
 confirm=true;await desk.action({type:"files",id:A});await desk.action({type:"handoff",id:A});assert(docs.at(-1).includes("与登记版本一致")&&!docs.at(-1).includes(hash));
 await fs.unlink(file);await desk.action({type:"handoff",id:A});assert(docs.at(-1).includes("文件缺失")&&docs.at(-1).includes("&lt;img&gt;")&&!docs.at(-1).includes("![x]"));
 const n=docs.length;online=false;await desk.action({type:"handoff",id:A});assert.equal(docs.length,n);
 online=true;await desk.action({type:"pin",id:B});id=B;await desk.action({type:"handoff",id:A});assert.equal(docs.length,n);await desk.action({type:"handoff",id:B});assert(docs.at(-1).includes("尚未登记")&&!docs.at(-1).includes(name));
 await desk.action({type:"pin",id:A});id=A;choose="remove";await fs.writeFile(file,"kept on disk");
 await desk.action({type:"files",id:A});assert.equal(desk.count(A),0);assert.equal(await fs.readFile(file,"utf8"),"kept on disk");
 await execFile(process.execPath,[path.join(__dirname,"desk-races.cjs")]);
 const results={status:"PASS",subject:"session desk and real filesystem with a simulated editor API",unicode_and_spaces:true,known_sha256:true,file_states:["unchanged","changed","missing","path traversal","junction escape"],explicit_rebaseline:true,cancel_preserves_baseline:true,independent_session_records:true,pin_restored:true,stale_handoff_rejected:true,markdown_escaped:true,remove_registration_keeps_files:true,concurrent_handoff_checks:"desk-races.json"};
 await fs.writeFile(path.join(lab.evidence(),"handoff-check.json"),JSON.stringify(results,null,2));
 console.log("File evidence and handoff PASS");
})().catch(err=>{console.error(err);process.exitCode=1});
