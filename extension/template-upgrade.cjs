"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto"),net=require("node:net"),os=require("node:os");
const {routeOK,SLOTS}=require("./personal.cjs");
// The six source templates are identical in the published 1.3.1, 1.4.1 and 1.4.2 tags.
const releasedByHash=new Map([
  ["0808b76e36aa06cd3397a82dc3a9a20747703abb1785bf4addeaedf74be2dbe1","teamagent.md"],
  ["233424183957f94b71decf73a4a3ad630931ea36d6d3fcd690fc641909ba6e64","teamagent-review.md"],
  ["5f0bbc6660f47fb5543c9d28d55ecad29e1fbd5832421559ebade6959b9e00e6","teamagent-api.md"],
  ["447dcc7bcb644cf9c40bbac1ca89e4806ec834d7975c85d80e475b2c7198b72e","teamagent-web.md"],
  ["a0e060ee74fa5f613a291c9503e745b91407a9dbeda863680a761dbe02087fed","teamagent-vision.md"],
  ["87078f3784ec4afb9c685768c9057299c4a6ff2dc51672294263a2c4aafedf06","command.md"]
]);
const hash=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
const normalize=s=>s.replace(/^\uFEFF/,"").replace(/\r\n/g,"\n");
async function entry(f){try{return await fs.lstat(f)}catch(e){if(e.code==="ENOENT")return null;throw e}}
async function checkedDir(dir,create=false){
  if(create)await fs.mkdir(dir).catch(e=>{if(e.code!=="EEXIST")throw e});
  const s=await entry(dir);return !!s&&s.isDirectory()&&!s.isSymbolicLink()&&path.relative(dir,await fs.realpath(dir))==="";
}
async function realLocation(dir){
  try{return await fs.realpath(dir)}catch(e){if(e.code!=="ENOENT")throw e}
  return path.join(await realLocation(path.dirname(dir)),path.basename(dir));
}
function renderUpgrade(name,source,target,bindings={}){
  if(name==="command.md"){
    if(source===target)return {status:"current"};
    return {status:releasedByHash.get(hash(source))===name?"updated":"custom",text:target};
  }
  const head=/^---\n([\s\S]+?)\n---\n/.exec(source);
  const model=head&&/^model: "([^"\n]+)"$/m.exec(head[1]);
  const variant=head&&/^variant: "([^"\n]+)"\n/m.exec(head[1]+"\n");
  const isVisual=name==="teamagent-web.md"||name==="teamagent-vision.md";
  const legacySlot=isVisual?"@@FLASH@@":"@@GLM@@";
  const fallback=isVisual?SLOTS.vision:name==="teamagent-review.md"?SLOTS.review:SLOTS.lead;
  // Accept the installed model and variant as variables; every other byte of the original
  // permissions, description and prompt must match a released template before replacement.
  const insert=variant?variant[0]:"";
  const existing=model&&routeOK(model[1])?model[1]:fallback;
  const render=(route=existing)=>target.replace(/@@(?:GLM|FLASH|REVIEW)@@/,()=>route).replace("@@VARIANT@@",()=>insert);
  const desired=name==="teamagent-review.md"&&existing===bindings.lead
    ?(routeOK(bindings.vision)&&bindings.vision!==bindings.lead&&!Object.values(SLOTS).includes(bindings.vision)?bindings.vision:SLOTS.review):existing;
  if(!model||!routeOK(model[1]))return {status:"custom",text:render(desired)};
  if(source===render())return {status:"current"};
  const oldHeader=head[0].replace(model[0],'model: "'+legacySlot+'"');
  const signature=(insert?oldHeader.replace(insert,"@@VARIANT@@"):oldHeader.replace("\npermission:","\n@@VARIANT@@permission:"))+source.slice(head[0].length);
  return {status:releasedByHash.get(hash(signature))===name?"updated":"custom",text:render(desired)};
}
async function originalModel(dir,name){
  const f=path.join(dir,name+".md"),st=await entry(f);
  if(!st?.isFile()||st.isSymbolicLink()||st.size>256*1024)return;
  const head=/^---\n([\s\S]+?)\n---\n/.exec(normalize(await fs.readFile(f,"utf8")));
  return head&&/^model: "([^"\n]+)"$/m.exec(head[1])?.[1];
}
async function readTeamModels(project){
  const root=await fs.realpath(project),kilo=path.join(root,".kilo"),agents=path.join(kilo,"agents");
  if(!await checkedDir(kilo)||!await checkedDir(agents))return {};
  const [lead,vision,review]=await Promise.all(["teamagent","teamagent-vision","teamagent-review"].map(n=>originalModel(agents,n)));
  return {lead,vision,review};
}
async function offerComparison(dest,bytes){
  // Kilo loads Markdown under agents/ and commands/. This suffix keeps the comparison inactive.
  for(const f of [dest+".teamagent-new",dest+".1.5.0.teamagent-new"]){
    try{await fs.writeFile(f,bytes,{flag:"wx"});return {file:f,created:true}}
    catch(e){
      if(e.code!=="EEXIST")throw e;
      const s=await entry(f);
      if(s?.isFile()&&!s.isSymbolicLink()&&s.size===bytes.length&&(await fs.readFile(f)).equals(bytes))return {file:f,created:false};
    }
  }
}
async function upgradeTeamTemplates(project,starter){
  const root=await fs.realpath(project),kilo=path.join(root,".kilo"),records=[];
  if(!await checkedDir(kilo))return records;
  const lock=net.createServer(s=>s.destroy()),key=hash(root.toLowerCase()).slice(0,28);
  const endpoint=process.platform==="win32"?"\\\\.\\pipe\\teamagent-templates-"+key:path.join(os.tmpdir(),"ta-upgrade-"+key+".sock");
  try{await new Promise((ok,fail)=>{lock.once("error",fail);lock.listen(endpoint,ok)})}
  catch(e){if(e.code==="EADDRINUSE")return [{status:"busy"}];throw e}
  try{
    const bindings=await readTeamModels(root);
    const local=await realLocation(process.env.LOCALAPPDATA||path.join(os.homedir(),".local","share"));
    const store=path.join(local,"TeamAgentStudio"),backups=path.join(store,"template-backups",key);
    const rel=path.relative(root,backups),privateStore=path.isAbsolute(rel)||rel===".."||rel.startsWith(".."+path.sep);
    for(const name of releasedByHash.values()){
      const relative=name==="command.md"?".kilo/commands/teamagent.md":".kilo/agents/"+name;
      const dest=path.join(root,relative),parent=path.dirname(dest);
      const record={file:relative,status:"missing"};records.push(record);
      if(!await checkedDir(parent))continue;
      const st=await entry(dest);if(!st)continue;
      if(!st.isFile()||st.isSymbolicLink()){record.status="conflict";continue}
      const target=normalize(await fs.readFile(path.join(starter,name),"utf8"));
      if(st.size>256*1024){
        record.status="custom";
        const comparison=await offerComparison(dest,Buffer.from(renderUpgrade(name,"",target,bindings).text));
        if(comparison){record.comparison=path.relative(root,comparison.file).split(path.sep).join("/");record.newComparison=comparison.created}
        continue;
      }
      const raw=await fs.readFile(dest),text=raw.toString("utf8");
      const valid=Buffer.from(text,"utf8").equals(raw);
      const result=renderUpgrade(name,valid?normalize(text):"",target,bindings);record.status=result.status;
      if(result.status==="custom"){
        const comparison=await offerComparison(dest,Buffer.from(result.text));
        if(comparison){record.comparison=path.relative(root,comparison.file).split(path.sep).join("/");record.newComparison=comparison.created}
        continue;
      }
      if(result.status!=="updated")continue;
      if(!privateStore){record.status="conflict";continue}
      await fs.mkdir(local,{recursive:true});
      if(!await checkedDir(store,true)||!await checkedDir(path.dirname(backups),true)||!await checkedDir(backups,true)){record.status="conflict";continue}
      const orig=path.join(backups,name+"."+hash(raw)+".bak");
      try{await fs.writeFile(orig,raw,{flag:"wx"})}
      catch(e){const bs=await entry(orig);if(e.code!=="EEXIST"||!bs?.isFile()||bs.isSymbolicLink()||!(await fs.readFile(orig)).equals(raw)){record.status="conflict";continue}}
      const output=(text.startsWith("\uFEFF")?"\uFEFF":"")+(text.includes("\r\n")?result.text.replace(/\n/g,"\r\n"):result.text);
      const temp=path.join(parent,".teamagent-template-"+crypto.randomUUID()+".tmp");
      try{
        await fs.writeFile(temp,output,{flag:"wx",mode:st.mode});
        const current=await entry(dest);
        if(!current?.isFile()||current.isSymbolicLink()||!(await fs.readFile(dest)).equals(raw)){record.status="changed";continue}
        await fs.rename(temp,dest);
        record.backup=orig;
      }finally{await fs.rm(temp,{force:true})}
    }
    return records;
  }finally{await new Promise(resolve=>lock.close(resolve))}
}
module.exports={upgradeTeamTemplates,renderUpgrade,readTeamModels};

