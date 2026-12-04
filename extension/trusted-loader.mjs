// Kilo loads this module through the current user's explicitly registered local file.
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const names = ["bridge.js","effort.cjs","personal.cjs","sdk-compat.cjs","workflow-tools.cjs","workflow.cjs"];
const hash = value => createHash("sha256").update(value).digest("hex");
const canonical = p => process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);

async function plain(file,directory=false) {
  const stat=await fs.lstat(file);
  if(stat.isSymbolicLink()||!(directory?stat.isDirectory():stat.isFile()&&stat.nlink===1))return false;
  if(canonical(await fs.realpath(file))!==canonical(file)){
    for(let parent=path.dirname(file);parent!==path.dirname(parent);parent=path.dirname(parent))
      if((await fs.lstat(parent)).isSymbolicLink())return false;
  }
  return true;
}
async function server(ctx) {
  if(typeof ctx?.directory!=="string")return {};
  const root=await fs.realpath(ctx.directory);
  const kilo=path.join(root,".kilo"),agents=path.join(kilo,"agents"),role=path.join(agents,"teamagent.md");
  async function teamPresent(){
    try{return await plain(kilo,true)&&await plain(agents,true)&&await plain(role)}
    catch(error){if(error.code==="ENOENT"||error.code==="ENOTDIR")return false;throw error}
  }
  if(!await teamPresent())return {};
  const base=path.join(process.env.XDG_CONFIG_HOME||path.join(os.homedir(),".config"),"kilo","teamagent-studio");
  const marker=path.join(base,"projects",hash(canonical(root))+".json");
  let entry;
  try {
    if(!await plain(marker))throw Error("TeamAgent: invalid enrollment file");
    entry=JSON.parse(await fs.readFile(marker,"utf8"));
  } catch(error) { if(error.code==="ENOENT")return {}; throw error }
  async function stillActive(){
    if(!await teamPresent())return false;
    try{
      if(!await plain(marker))return false;
      const current=JSON.parse(await fs.readFile(marker,"utf8"));
      return current.version===entry.version&&current.project===entry.project&&current.bundle===entry.bundle;
    }catch(error){if(error.code==="ENOENT"||error.code==="ENOTDIR"||error instanceof SyntaxError)return false;throw error}
  }
  if(entry.project!==hash(canonical(root))||entry.version!==1||!/^[a-f0-9]{64}$/.test(entry.bundle))
    throw Error("TeamAgent: invalid project enrollment");
  const pkg=path.join(base,"runtimes",entry.bundle), manifest=[];
  if(!await plain(pkg,true))throw Error("TeamAgent: invalid personal runtime directory");
  for(const name of names) {
    const asset=path.join(pkg,name);
    if(!await plain(asset))throw Error("TeamAgent: invalid personal runtime asset");
    manifest.push([name,hash(await fs.readFile(asset))]);
  }
  if(hash(JSON.stringify(manifest))!==entry.bundle)throw Error("TeamAgent: personal runtime integrity check failed. Reopen the team panel.");
  const load=async name=>(await import(pathToFileURL(path.join(pkg,name)).href)).default;
  const [bridge,personal,effort]=await Promise.all(["bridge.js","personal.cjs","effort.cjs"].map(load));
  const [observer,model,power]=await Promise.all([bridge.server({...ctx,teamAgentActive:stillActive}),personal.server(ctx),effort.server(ctx)]);
  const tool={};
  for(const [name,spec] of Object.entries(observer.tool||{})){
    tool[name]={...spec,execute:async(...args)=>{
      if(!await stillActive())throw Error("此项目的 TeamAgent 接入已停用。");
      return spec.execute(...args);
    }};
  }
  return {...observer,tool,"tool.execute.after":async(input,output)=>{
    if(input?.tool==="task"&&await stillActive())await observer["tool.execute.after"]?.(input,output);
  },"tool.execute.before":async(input,output)=>{
    if(input?.tool==="task"&&await stillActive())await observer["tool.execute.before"]?.(input,output);
  },config:async cfg=>{
    if(!await stillActive())return;
    await model.config?.(cfg);await power.config?.(cfg);await observer.config?.(cfg);
  }};
}
export default {id:"teamagent-studio-user-runtime",server};
