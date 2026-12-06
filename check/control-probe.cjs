"use strict";
const path=require("node:path"),fs=require("node:fs/promises");
const host=require("../extension/host.cjs");
(async()=>{
  const [project,box]=process.argv.slice(2);
  require("./testlab.cjs").owned(project);require("./testlab.cjs").owned(box);
  const setup=await host.prepareBridge(project,path.join(__dirname,"../extension/bridge.js"));
  if(!["installed","added"].includes(setup))throw Error(setup);
  let serial=Promise.resolve();
  const write=s=>{serial=serial.then(async()=>{const dst=path.join(box,"observed.json");await fs.writeFile(dst+".new",JSON.stringify(s));await fs.rename(dst+".new",dst)});};
  const feed=await host.openFeed(project,{onState:write,onWaiting(){}});
  await fs.writeFile(path.join(box,"panel.ready"),"1");
  let prior="",running=false;
  const timer=setInterval(async()=>{
    if(running)return;running=true;
    try {
      if(await fs.stat(path.join(box,"close.flag")).catch(()=>null)){clearInterval(timer);await feed.close();await serial;return}
      const sel=await fs.readFile(path.join(box,"pin.json"),"utf8").catch(()=>"");
      if(sel&&sel!==prior){feed.select(JSON.parse(sel));prior=sel}
    }finally{running=false}
  },120);
})().catch(e=>{console.error(e.message);process.exitCode=1});
