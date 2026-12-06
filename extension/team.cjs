"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto");
const {parseConfig}=require("./host.cjs");
const {routeOK,SLOTS}=require("./personal.cjs");
const {resolvedCatalog,variantLevels,variants,publicText}=require("./kilo-catalog.cjs");
const roles=["teamagent-plan","teamagent-api","teamagent-web","teamagent-vision","teamagent-review","teamagent"];
async function catalogFor(project,executable){
  const global=path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),".config"),"kilo");
  const models=new Map();
  // Prefer explicit provider declarations. A UI nickname and the ID used by an API can be different.
  const dirs=[[global,"我的 Kilo"],[project,"项目配置"],[path.join(project,".kilo"),"项目配置"]];
  const suggested=new Map(),taskEfforts=new Map();
  for(const [dir,source] of dirs){
    for(const name of ["config.json","opencode.json","opencode.jsonc","kilo.json","kilo.jsonc"]){
      let config;
      try{const file=path.join(dir,name),st=await fs.stat(file);if(!st.isFile()||st.size>4*1024*1024)continue;config=parseConfig(await fs.readFile(file,"utf8"))}catch{continue}
      if(!config)continue;
      for(const [route,value] of Object.entries(config.subagent_variant_overrides||{})){
        if(routeOK(route)){if(typeof value==="string"&&value.trim())taskEfforts.set(route,value);else taskEfforts.delete(route)}
      }
      for(const [pid,provider] of Object.entries(config.provider||{})){
        for(const [mid,model] of Object.entries(provider?.models||{})){
          const route=pid+"/"+mid;if(!routeOK(route)||Object.values(SLOTS).includes(route))continue;
          const inputs=model?.modalities?.input;
          models.set(route,{route,name:publicText(model?.name,mid),provider:publicText(provider?.name,pid),source,context:Number.isSafeInteger(model?.limit?.context)?model.limit.context:null,output:Number.isSafeInteger(model?.limit?.output)?model.limit.output:null,variants:variants(model?.variants),variantLevels:variantLevels(model?.variants),live:false,
            image:Array.isArray(inputs)?inputs.includes("image"):model?.attachment===true?true:null});
        }
      }
      for(const route of [config.model,config.small_model])if(routeOK(route)&&!Object.values(SLOTS).includes(route))suggested.set(route,source);
    }
  }
  for(const [route,source] of suggested)if(!models.has(route))models.set(route,{route,name:route.slice(route.indexOf("/")+1),provider:route.split("/")[0],source,image:null,variants:[],live:false});
  const configured=[...models.values()].sort((a,b)=>Number(b.source==="我的 Kilo")-Number(a.source==="我的 Kilo")||a.name.localeCompare(b.name,"zh-CN")||a.route.localeCompare(b.route));
  const resolved=await resolvedCatalog(project,executable,configured);
  return resolved.map(m=>taskEfforts.has(m.route)?{...m,taskOverride:taskEfforts.get(m.route)}:m);
}
async function routesFor(project){return (await catalogFor(project)).map(m=>m.route).sort()}
async function createTeam(project,starter,lead,flash,variant="max",review=lead===flash?SLOTS.review:flash){
  if(!routeOK(lead)||!routeOK(flash)||!routeOK(review)||!/^[A-Za-z0-9_.-]{1,40}$/.test(variant))throw Error("route");
  const root=await fs.realpath(project),kilo=path.join(root,".kilo"),agentDir=path.join(kilo,"agents"),cmdDir=path.join(kilo,"commands");
  for(const d of [kilo,agentDir,cmdDir]){
    await fs.mkdir(d).catch(e=>{if(e.code!=="EEXIST")throw e});
    const s=await fs.lstat(d);if(s.isSymbolicLink()||!s.isDirectory())return "conflict";
  }
  // Publish the primary mode last. The temporary lock coordinates simultaneous setup from two editor windows.
  const token=crypto.createHash("sha256").update(root.toLowerCase()).digest("hex").slice(0,30);
  const lock=require("node:net").createServer(socket=>socket.destroy());
  const endpoint=process.platform==="win32"?"\\\\.\\pipe\\teamagent-studio-setup-"+token:path.join(os.tmpdir(),"teamagent-setup-"+token+".sock");
  try{await new Promise((r,j)=>{lock.once("error",j);lock.listen(endpoint,r)})}catch(e){if(e.code==="EADDRINUSE")return "conflict";throw e}
  const owned=[],staged=[];
  try{
    const command=await fs.readFile(path.join(starter,"command.md"));
    const planned=[{file:path.join(cmdDir,"teamagent.md"),bytes:command}];
    for(const name of roles){
      const tpl=await fs.readFile(path.join(starter,name+".md"),"utf8");
      const source=tpl.replaceAll("@@GLM@@",lead).replaceAll("@@FLASH@@",flash).replaceAll("@@REVIEW@@",review).replaceAll("@@VARIANT@@",'variant: "'+variant+'"\n');
      planned.push({file:path.join(agentDir,name+".md"),bytes:Buffer.from(source)});
    }
    const missing=[];
    for(const f of planned){
      const old=await fs.lstat(f.file).catch(e=>{if(e.code==="ENOENT")return null;throw e});
      if(!old)missing.push(f);
      else if(old.isSymbolicLink()||!old.isFile()||!(await fs.readFile(f.file)).equals(f.bytes))return "conflict";
    }
    // Staging + exclusive copy works on both NTFS and exFAT, without link support or admin rights.
    for(const f of missing){
      const tmp=path.join(path.dirname(f.file),".teamagent-"+crypto.randomUUID()+".tmp");
      await fs.writeFile(tmp,f.bytes,{flag:"wx"});staged.push(tmp);
      await fs.copyFile(tmp,f.file,require("node:fs").constants.COPYFILE_EXCL);owned.push(f);
    }
    return "added";
  }catch(e){
    for(const f of owned.reverse()){try{if((await fs.readFile(f.file)).equals(f.bytes))await fs.unlink(f.file)}catch{}}
    if(e.code==="EEXIST")return "conflict";throw e;
  }finally{
    for(const f of staged)await fs.unlink(f).catch(()=>{});
    await new Promise(resolve=>lock.close(resolve));
  }
}
module.exports={catalogFor,routesFor,routeOK,createTeam};

