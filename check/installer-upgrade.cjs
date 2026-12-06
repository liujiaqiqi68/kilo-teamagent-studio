"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
const assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const {execFile}=require("node:child_process"),{promisify}=require("node:util"),{pathToFileURL}=require("node:url");
const {hash,parseConfig}=require("../extension/legacy-registration.cjs");
const {prepareBridge,unregisterProject,modules}=require("../extension/trusted-runtime.cjs");
const run=promisify(execFile),ext=path.resolve(__dirname,"../extension");
const bridge=path.join(ext,"bridge.js"),prepare=root=>prepareBridge(root,bridge);
async function scaffold(box,name){
  const root=path.join(box,name);
  await fs.mkdir(path.join(root,".kilo","agents"),{recursive:true});await fs.writeFile(path.join(root,".kilo","agents","teamagent.md"),"synthetic role");
  return root;
}
async function tree(dir,prefix=""){
  const result={};
  for(const ent of await fs.readdir(path.join(dir,prefix),{withFileTypes:true})){
    const sub=prefix+ent.name,file=path.join(dir,sub);
    if(ent.isSymbolicLink())result[sub]="link";
    else if(ent.isDirectory())Object.assign(result,await tree(dir,sub+"/"));
    else result[sub]=hash(await fs.readFile(file));
  }
  return result;
}
async function main(){
 const box=lab.scratch("teamagent-trusted-install-");
 process.env.XDG_CONFIG_HOME=path.join(box,"private config");process.env.LOCALAPPDATA=path.join(box,"private data");
 const global=path.join(process.env.XDG_CONFIG_HOME,"kilo"),safe=path.join(global,"teamagent-studio"),entry=path.join(global,"teamagent-studio","entry.mjs");
 const a=await scaffold(box,"项目 A"),b=await scaffold(box,"项目 B");
 const reports={};
 await fs.writeFile(path.join(a,"kilo.jsonc"),'{"instructions":[]}\n');
 await fs.mkdir(global,{recursive:true});
 const ownConfig=path.join(global,"kilo.jsonc"),existingUser='\uFEFF{\n // preserve global plugin\n "plugin":["./personal-addon.js"],\n "model":"synthetic/model",\n}\n';
 await fs.writeFile(ownConfig,existingUser);
 const pristine=await tree(a);
 const script="require(process.argv[1]).prepareBridge(process.argv[2],process.argv[3]).then(console.log).catch(e=>{console.error(e);process.exitCode=1})";
 const states=await Promise.all(Array.from({length:6},()=>run(process.execPath,["-e",script,path.join(ext,"host.cjs"),a,bridge])));
 assert.deepEqual(states.map(x=>x.stdout.trim()).sort(),["added",...Array(5).fill("installed")].sort());
 assert.deepEqual(await tree(a),pristine);
 const ownUpdated=await fs.readFile(ownConfig,"utf8");assert(ownUpdated.includes("// preserve global plugin"));
 assert.deepEqual(parseConfig(ownUpdated).plugin,["./teamagent-studio/entry.mjs","./personal-addon.js"]);
 assert.equal(await prepare(a),"installed");
 assert.equal(await prepareBridge(a,path.join(a,".kilo","bridge.js")),"runtime-conflict");
 const runtime=(await fs.readdir(path.join(safe,"runtimes")))[0],pkg=path.join(safe,"runtimes",runtime);
 assert.deepEqual((await fs.readdir(pkg)).sort(),[...modules].sort());
 for(const name of modules)assert.deepEqual(await fs.readFile(path.join(pkg,name)),await fs.readFile(path.join(ext,name)));
 const loader=(await import(pathToFileURL(entry).href)).default;
 assert.deepEqual(await loader.server({directory:b,client:{}}),{});
 reports.fresh={projectFileChanges:0,concurrentWindows:6,protectedModules:modules,otherProjectsDormant:true};
 await fs.appendFile(path.join(pkg,"workflow.cjs"),"\n// synthetic integrity fixture\n");
 await assert.rejects(()=>loader.server({directory:a,client:{}}),/integrity/);
 assert.equal(await prepare(a),"runtime-conflict");
 await fs.copyFile(path.join(ext,"workflow.cjs"),path.join(pkg,"workflow.cjs"));
 reports.changedModule={detectedBeforeImport:true,customBytesPreserved:true};
 const legacy=await scaffold(box,"旧版"),assets=path.join(legacy,".kilo/teamagent-studio"),plugins=path.join(legacy,".kilo/plugins");await fs.mkdir(assets);await fs.mkdir(plugins);
 const supplied=process.argv.slice(2);
 let historical=false;
 const previous=supplied[0]&&lab.source(supplied[0]);
 if(previous){
   const meta=JSON.parse(await fs.readFile(path.join(previous,"package.json")));
   assert(meta.name==="teamagent-studio"&&meta.publisher==="teamagent-local");
   const name=["1.1.0","1.3.1"].includes(meta.version)?"view.js":meta.version==="1.4.0"?"view-v2.js":"view-v3.js";
   await fs.copyFile(path.join(previous,"bridge.js"),path.join(assets,name));historical=name;
 }else{
   try{const old=await run("git",["show","v1.3.1:extension/bridge.js"],{cwd:path.join(ext,".."),encoding:"buffer"});await fs.writeFile(path.join(assets,"view.js"),old.stdout);historical="view.js"}catch{}
 }
 const old=historical||"view.js",ref="./.kilo/teamagent-studio/"+old;
 const oldConfig='\uFEFF{\n // keep comments\n "plugin": ["./custom.js", '+JSON.stringify(ref)+',],\n "instructions":["keep"],\n}\n';
 await fs.writeFile(path.join(legacy,"kilo.jsonc"),oldConfig);
 const forward="teamagent-studio-"+path.parse(old).name+".js",forwardBytes='export { default } from "../teamagent-studio/'+old+'";\n';
 await fs.writeFile(path.join(plugins,forward),forwardBytes);
 assert.equal(await prepare(legacy),"added");
 const updated=await fs.readFile(path.join(legacy,"kilo.jsonc"),"utf8");
 assert(updated.includes("// keep comments"));assert.deepEqual(parseConfig(updated),{plugin:["./custom.js"],instructions:["keep"]});
 assert.equal(await fs.readFile(path.join(plugins,forward+".disabled-by-teamagent"),"utf8"),forwardBytes);
 assert.equal(await prepare(legacy),"installed");
 reports.legacy={authenticAsset:historical||null,rewroteOnlyKnownReferences:true,commentsAndCustomEntriesPreserved:true,disabledForwarder:true};
 const custom=await scaffold(box,"自定义残留");const cur=path.join(custom,".kilo/teamagent-studio");await fs.mkdir(cur);
 await fs.writeFile(path.join(cur,"view.js"),"// maintainer-owned inert fixture\n");
 await fs.writeFile(path.join(custom,"kilo.json"),JSON.stringify({plugin:["./.kilo/teamagent-studio/view.js"]}));
 const before=await tree(custom);assert.equal(await prepare(custom),"conflict");assert.deepEqual(await tree(custom),before);assert.deepEqual(await loader.server({directory:custom,client:{}}),{});
 reports.unknownLegacy={result:"conflict",projectUntouched:true,noEnrollment:true};
 const link=await scaffold(box,"链接");await fs.symlink(assets,path.join(link,".kilo","teamagent-studio"),process.platform==="win32"?"junction":"dir");
 assert.equal(await prepare(link),"conflict");reports.linkProtection=true;
 assert.equal(await prepare(b),"added");
 let nativeCalls=0;
 const active=await loader.server({directory:a,client:{session:{get(){nativeCalls++;throw Error("Unexpected SDK lookup")}}}});
 assert.equal(typeof active["tool.execute.before"],"function");
 const actor=path.join(a,".kilo","agents","teamagent.md"),held=actor+".fixture-hold";
 await fs.rename(actor,held);
 assert.deepEqual(await loader.server({directory:a,client:{}}),{});
 await active["tool.execute.before"]({tool:"task",sessionID:"ses_1234567890"},{});assert.equal(nativeCalls,0);
 await assert.rejects(()=>active.tool.teamagent_status.execute({},{}),/停用/);
 await fs.rename(held,actor);await active.event?.({event:{type:"server.instance.disposed",properties:{directory:a}}});
 reports.removedRole={coldLoaderDormant:true,liveTaskHookBypassed:true,liveWorkflowDeclined:true};
 const first=await unregisterProject(a);
 assert.equal(first.removed,true);assert.equal(first.otherProjects,2);assert.equal(first.entryRemoved,false);
 await unregisterProject(legacy);const final=await unregisterProject(b);assert.deepEqual(final,{removed:true,otherProjects:0,entryRemoved:true});
 assert.equal(await fs.stat(entry).catch(()=>null),null);assert.deepEqual(await tree(a),pristine);assert.equal(await fs.readFile(ownConfig,"utf8"),existingUser);reports.scopedCleanup={otherProjectsRemainActive:true,onlyVerifiedEntryRemovedWhenLast:true};
 const out=process.env.TEAMAGENT_INSTALLER_EVIDENCE?lab.exportTo(process.env.TEAMAGENT_INSTALLER_EVIDENCE):path.join(lab.evidence(),"installer-upgrade.json");
 await fs.mkdir(path.dirname(out),{recursive:true});await fs.writeFile(out,JSON.stringify({status:"PASS",...reports},null,2)+"\n");console.log("Installer upgrade PASS",out);
}
main().catch(e=>{console.error(e);process.exitCode=1});
