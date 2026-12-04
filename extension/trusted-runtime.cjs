"use strict";
const fs=require("node:fs/promises"),native=require("node:fs"),net=require("node:net"),os=require("node:os"),path=require("node:path"),crypto=require("node:crypto");
const {canonical,conflict,stat,plain,hash,migration,userChanges}=require("./legacy-registration.cjs");
const modules=["bridge.js","effort.cjs","personal.cjs","sdk-compat.cjs","workflow-tools.cjs","workflow.cjs"];
const installed=__dirname;
const within=(root,target)=>{const rel=path.relative(canonical(root),canonical(target));return !rel||(!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep))};
const configHome=()=>path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),".config"),"kilo");
async function directory(dir){
  if(await plain(dir,true))return;
  await directory(path.dirname(dir));
  try{await fs.mkdir(dir,{mode:0o700})}catch(e){if(e.code!=="EEXIST")throw e}
  if(!await plain(dir,true))throw conflict("Cannot create trusted directory");
}
async function publish(file,bytes,{prior}={}){
  if(await plain(file,false,Math.max(bytes.length,prior?.length||0,8192))){
    const current=await fs.readFile(file);
    if(current.equals(bytes))return false;
    if(!prior||!prior.equals(current))throw conflict("File changed: "+path.basename(file));
  }else if(prior)throw conflict("File disappeared: "+path.basename(file));
  const temp=path.join(path.dirname(file),".teamagent-"+crypto.randomUUID()+".tmp");
  try{
    await fs.writeFile(temp,bytes,{flag:"wx",mode:0o600});
    if(prior){
      if(!await plain(file,false)||!(await fs.readFile(file)).equals(prior))throw conflict("File changed before migration");
      await fs.rename(temp,file);
    }else{
      try{await fs.link(temp,file)}catch(e){
        if(!["EPERM","ENOTSUP","EOPNOTSUPP","ENOSYS","EXDEV","EINVAL"].includes(e.code))throw e;
        await fs.copyFile(temp,file,native.constants.COPYFILE_EXCL);
      }
    }
    return true;
  }finally{await fs.unlink(temp).catch(e=>{if(e.code!=="ENOENT")throw e})}
}
async function acquire(key){
  const id=hash(key).slice(0,28),endpoint=process.platform==="win32"?"\\\\.\\pipe\\teamagent-runtime-"+id:path.join(os.tmpdir(),"teamagent-runtime-"+id+".sock");
  for(let i=0;i<160;i++){
    const server=net.createServer(socket=>socket.destroy());
    try{await new Promise((ok,fail)=>{server.once("error",fail);server.listen(endpoint,ok)});return ()=>new Promise(done=>server.close(done))}
    catch(e){if(e.code!=="EADDRINUSE")throw e;await new Promise(done=>setTimeout(done,50))}
  }
  throw Error("TeamAgent installer busy");
}
async function prepareBridge(project,source){
  const root=await fs.realpath(project),kilo=path.join(root,".kilo"),user=configHome();
  if(canonical(source)!==canonical(path.join(installed,"bridge.js")))return "runtime-conflict";
  if(within(root,user)||within(user,root)||within(root,installed))return "runtime-conflict";
  try{
    if(!await plain(kilo,true)||!await plain(path.join(kilo,"agents"),true)||!await plain(path.join(kilo,"agents","teamagent.md"),false))return "no-team";
  }catch(e){if(e.code==="TEAM_CONFLICT")return "conflict";throw e}
  const key=hash(canonical(root)),base=path.join(user,"teamagent-studio"),projects=path.join(base,"projects"),marker=path.join(projects,key+".json");
  const unlockRoot=await acquire("project:"+canonical(root));
  let unlockUser;
  try{
    unlockUser=await acquire("user:"+canonical(user));
    let previous=null;
    if(await plain(marker,false,2048)){
      previous=await fs.readFile(marker);
      let record;try{record=JSON.parse(previous)}catch{return "runtime-conflict"}
      if(record?.version!==1||record.project!==key||!/^[a-f0-9]{64}$/.test(record.bundle))return "runtime-conflict";
    }
    let changes;
    try{changes=await migration(root)}
    catch(e){
      if(e.code!=="TEAM_CONFLICT")throw e;
      // A former enrollment cannot authorize this checkout after a conflict is discovered.
      if(previous)await fs.rename(marker,marker+".suspended-"+crypto.randomUUID());
      return "conflict";
    }
    const manifest=[],assets=new Map();
    for(const name of modules){
      const sourceFile=path.join(installed,name);
      if(!await plain(sourceFile,false,4*1024*1024))return "runtime-conflict";
      const bytes=await fs.readFile(sourceFile);assets.set(name,bytes);manifest.push([name,hash(bytes)]);
    }
    const binding=hash(JSON.stringify(manifest)),runtime=path.join(base,"runtimes",binding);
    for(const dir of [runtime,projects])await directory(dir);
    let changed=false;
    for(const [name,bytes] of assets)if(await publish(path.join(runtime,name),bytes))changed=true;
    const entry=path.join(base,"entry.mjs"),loader=path.join(installed,"trusted-loader.mjs");
    if(!await plain(loader,false,256*1024))return "runtime-conflict";
    if(await publish(entry,await fs.readFile(loader)))changed=true;
    for(const edit of await userChanges(user,true))if(await publish(edit.file,edit.next,{prior:edit.body}))changed=true;
    for(const {file,body,next} of changes.edits){
      const backups=path.join(base,"migration-backups",key);
      await directory(backups);
      // User-config bytes can contain private provider settings; backups remain in this user's store.
      await publish(path.join(backups,hash(canonical(file))+"-"+hash(body)+".bak"),body);
      if(await publish(file,next,{prior:body}))changed=true;
    }
    for(const {file,body,disabled} of changes.forwarders){
      if(!await plain(file,false,1024)||!(await fs.readFile(file)).equals(body)||await stat(disabled))throw conflict("Project forwarder changed during migration");
      await fs.rename(file,disabled);changed=true;
    }
    const record=Buffer.from(JSON.stringify({version:1,project:key,bundle:binding})+"\n");
    if(await publish(marker,record,{prior:previous}))changed=true;
    return changed?"added":"installed";
  }catch(e){if(e.code==="TEAM_CONFLICT")return "runtime-conflict";throw e}
  finally{try{if(unlockUser)await unlockUser()}finally{await unlockRoot()}}
}
async function unregisterProject(project){
  const root=await fs.realpath(project),key=hash(canonical(root)),user=configHome(),base=path.join(user,"teamagent-studio"),projects=path.join(base,"projects");
  if(within(root,user)||within(user,root))throw conflict("User settings overlap the project");
  const unlock=await acquire("user:"+canonical(user));
  try{
    if(!await plain(projects,true))return {removed:false,otherProjects:0};
    const marker=path.join(projects,key+".json");let removed=false;
    if(await plain(marker,false,2048)){
      const record=JSON.parse(await fs.readFile(marker,"utf8"));
      if(record.version!==1||record.project!==key||!/^[0-9a-f]{64}$/.test(record.bundle))throw conflict("Unrecognized project enrollment");
      await fs.unlink(marker);removed=true;
    }
    const remaining=(await fs.readdir(projects)).filter(n=>/^[0-9a-f]{64}\.json$/.test(n));
    let entryRemoved=false;
    if(!remaining.length){
      const loader=path.join(base,"entry.mjs");
      if(await plain(loader,false,256*1024)&&(await fs.readFile(loader)).equals(await fs.readFile(path.join(installed,"trusted-loader.mjs")))){
        for(const edit of await userChanges(user,false))await publish(edit.file,edit.next,{prior:edit.body});
        await fs.unlink(loader);entryRemoved=true;
      }
    }
    return {removed,otherProjects:remaining.length,entryRemoved};
  }finally{await unlock()}
}
module.exports={prepareBridge,modules,configHome,unregisterProject};
