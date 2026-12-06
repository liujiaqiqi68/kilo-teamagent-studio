const fs=require("node:fs/promises"),path=require("node:path"),host=require("../extension/host.cjs");
(async()=>{const [project,box]=process.argv.slice(2);require("./testlab.cjs").owned(project);require("./testlab.cjs").owned(box);const result=await host.prepareBridge(project,path.join(__dirname,"../extension/bridge.js"));if(!["added","installed"].includes(result))throw Error(result);
 const save=async(obj)=>{const to=path.join(box,"observed.json");try{await fs.writeFile(to+".new",JSON.stringify(obj));await fs.rename(to+".new",to)}catch{}};
 const feed=await host.openFeed(project,{onState:v=>void save(v),onWaiting:s=>void fs.writeFile(path.join(box,"waiting.txt"),s)});await fs.writeFile(path.join(box,"panel.ready"),"yes");let done=false;
 const timer=setInterval(async()=>{if(done)return;if(await fs.stat(path.join(box,"close.flag")).catch(()=>null)){done=true;clearInterval(timer);await feed.close()}},150);
})().catch(e=>{console.error(e.message);process.exitCode=1});

