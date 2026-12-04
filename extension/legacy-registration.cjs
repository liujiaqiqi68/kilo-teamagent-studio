"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto");
const {fileURLToPath}=require("node:url");

// Text hashes from the shipped 1.1.0/1.3.1, 1.4.0 and 1.4.1/1.4.2 modules, in that order.
const released={
  "view.js":"540f010cc3a711a28310a449e241d7b2df34f1605af66ffa41d06a4ad1de1775",
  "view-v2.js":"0d7a48d8239bde690a8b150326fe007c98cbccfeccb490bb1c7032a1a24bf7c1",
  "view-v3.js":"f0a45e5373d846562e4eb8bdfc5a963bca276b7e1a9c0b5db513d9fdd357f727",
  "personal.cjs":"dc7826bd351d85f12212543bdc12ab124794ea116ae6192b0a9dd3fd44d59dd9",
  "effort.cjs":"405d06381da126ee1fd1f4e717f5b5c7010687ea1e9439869942075fab19f32a"
};
const configs=["kilo.jsonc","kilo.json","opencode.jsonc","opencode.json"];
const canonical=p=>process.platform==="win32"?path.resolve(p).toLowerCase():path.resolve(p);
const text=b=>b.toString("utf8").replace(/^\uFEFF/,"").replace(/\r\n/g,"\n");
const hash=b=>crypto.createHash("sha256").update(b).digest("hex");
function conflict(message) {const e=new Error(message);e.code="TEAM_CONFLICT";return e}
async function stat(file){try{return await fs.lstat(file)}catch(e){if(e.code==="ENOENT")return null;throw e}}
async function plain(file,isDir,limit=0) {
  const s=await stat(file);
  if(!s)return false;
  if(s.isSymbolicLink()||(isDir?!s.isDirectory():!s.isFile()||s.nlink!==1||(limit&&s.size>limit)))throw conflict("Unexpected file or directory: "+path.basename(file));
  if(canonical(await fs.realpath(file))!==canonical(file)){
    for(let parent=path.dirname(file);parent!==path.dirname(parent);parent=path.dirname(parent)){
      if((await fs.lstat(parent)).isSymbolicLink())throw conflict("Linked path in "+path.basename(file));
    }
  }
  return true;
}
function parseConfig(raw){
  const stripped=raw.replace(/^\uFEFF/,"").replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,s=>s[0]==='"'?s:" ")
    .replace(/"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g,s=>s[0]==='"'?s:"");
  try{return JSON.parse(stripped)}catch{return null}
}
function jsonTokens(raw){
  const lex=/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|[\[\]{},:]|[^\s\[\]{},:/"\uFEFF]+/g;
  return Array.from(raw.matchAll(lex),m=>({v:m[0],at:m.index})).filter(t=>!t.v.startsWith("//")&&!t.v.startsWith("/*"));
}
function stripEntries(raw,keep) {
  // Token offsets let us retain original fields, whitespace and comments (including inside the array).
  const tokens=jsonTokens(raw);
  let depth=0,begin=-1;
  for(let i=0;i<tokens.length;i++){
    const s=tokens[i].v;
    if(depth===1&&s[0]==='"'&&JSON.parse(s)==="plugin"&&tokens[i+1]?.v===":"){
      if(begin!==-1||tokens[i+2]?.v!=="[")throw conflict("Ambiguous plugin list");
      begin=i+3;
    }
    if(s==="{"||s==="[")depth++;
    if(s==="}"||s==="]")depth--;
  }
  if(begin<0)throw conflict("Plugin list not found");
  const remove=[];let element=0;depth=0;
  const lastKept=keep.lastIndexOf(true);
  for(let i=begin;i<tokens.length;i++){
    const t=tokens[i],s=t.v;
    if(!depth&&s==="]")break;
    if(!depth&&s===",") {if(!keep[element]||element>=lastKept)remove.push(t);element++;continue}
    if(!keep[element])remove.push(t);
    if(s==="{"||s==="[")depth++;
    if(s==="}"||s==="]")depth--;
  }
  for(const t of remove.reverse())raw=raw.slice(0,t.at)+raw.slice(t.at+t.v.length);
  return raw;
}
const userEntry="./teamagent-studio/entry.mjs";
function addUserEntry(raw){
  const cfg=parseConfig(raw);
  if(!cfg||Array.isArray(cfg)||typeof cfg!=="object")throw conflict("Invalid user plugin config");
  if(cfg.plugin!==undefined&&!Array.isArray(cfg.plugin))throw conflict("Invalid user plugin array");
  if(cfg.plugin?.some(v=>(Array.isArray(v)?v[0]:v)===userEntry))return raw;
  const quoted=JSON.stringify(userEntry);
  const tokens=jsonTokens(raw);
  let next,depth=0;
  if(cfg.plugin){
    for(let i=0;i<tokens.length;i++){
      const s=tokens[i].v;
      if(depth===1&&s[0]==='"'&&JSON.parse(s)==="plugin"&&tokens[i+1]?.v===":"&&tokens[i+2]?.v==="["){
        if(next!==undefined)throw conflict("Ambiguous user plugin arrays");
        const offset=tokens[i+2].at+1;
        next=raw.slice(0,offset)+quoted+(cfg.plugin.length?",":"")+raw.slice(offset);
      }
      if(s==="["||s==="{")depth++;if(s==="]"||s==="}")depth--;
    }
  }else{
    if(tokens[0]?.v!=="{")throw conflict("Invalid user config");
    const offset=tokens[0].at+1;
    next=raw.slice(0,offset)+'"plugin":['+quoted+']'+(Object.keys(cfg).length?",":"")+raw.slice(offset);
  }
  const verified=parseConfig(next||"");
  if(!verified||JSON.stringify(verified.plugin)!==JSON.stringify([userEntry,...(cfg.plugin||[])]))throw conflict("Cannot safely update user config");
  return next;
}
async function userChanges(home,add){
  const docs=[];
  for(const name of ["opencode.jsonc","opencode.json","kilo.jsonc","kilo.json","config.json"]){
    const file=path.join(home,name);if(!await plain(file,false,8*1024*1024))continue;
    const body=await fs.readFile(file),raw=body.toString("utf8"),cfg=parseConfig(raw);
    if(!cfg||typeof cfg!=="object"||Array.isArray(cfg))throw conflict("Invalid Kilo user config "+name);
    if(Array.isArray(cfg.plugin)&&cfg.plugin.some(v=>Array.isArray(v)&&v[0]===userEntry))throw conflict("Custom settings on the user loader");
    docs.push({file,body,raw,cfg});
  }
  if(add){
    const chosen=docs.find(d=>d.cfg.plugin!==undefined)||docs.find(d=>path.basename(d.file)==="kilo.jsonc")||docs[0];
    if(!chosen)return [{file:path.join(home,"kilo.jsonc"),next:Buffer.from(JSON.stringify({$schema:"https://app.kilo.ai/config.json",plugin:[userEntry]},null,2)+"\n")}];
    const next=addUserEntry(chosen.raw);return next===chosen.raw?[]:[{...chosen,next:Buffer.from(next)}];
  }
  const edits=[];
  for(const doc of docs){
    if(!Array.isArray(doc.cfg.plugin))continue;
    const keep=doc.cfg.plugin.map(v=>v!==userEntry);
    if(keep.every(Boolean))continue;
    const next=stripEntries(doc.raw,keep),parsed=parseConfig(next);
    if(JSON.stringify(parsed)!==JSON.stringify({...doc.cfg,plugin:doc.cfg.plugin.filter((_,i)=>keep[i])}))throw conflict("Cannot preserve user config");
    edits.push({...doc,next:Buffer.from(next)});
  }
  return edits;
}
function localTarget(base,spec) {
  if(typeof spec!=="string")return null;
  if(/^file:/i.test(spec)){try{return canonical(fileURLToPath(spec))}catch{return null}}
  if(!path.isAbsolute(spec)&&!/^\.{1,2}[/\\]/.test(spec))return null;
  return canonical(path.resolve(base,spec));
}
async function migration(root) {
  const cfgDirs=[root],targets=new Map(),forwarders=[],edits=[];
  for(const dirname of [".kilo",".kilocode"]){
    const k=path.join(root,dirname);if(!await plain(k,true))continue;cfgDirs.push(k);
    const assets=path.join(k,"teamagent-studio");await plain(assets,true);
    for(const [name,digest] of Object.entries(released)){
      const file=path.join(assets,name),exists=await plain(file,false,256*1024);
      if(exists&&hash(text(await fs.readFile(file)))!==digest)throw conflict("Unrecognized previous project module "+name);
      targets.set(canonical(file),true);
    }
    for(const plugins of ["plugins","plugin"]){
      const dir=path.join(k,plugins);if(!await plain(dir,true))continue;
      for(const name of await fs.readdir(dir)){
        if(!/^teamagent-studio(?:[-.]|$)/i.test(name)||!/\.(?:js|ts|mjs|cjs)$/i.test(name))continue;
        const file=path.join(dir,name);
        if(!await plain(file,false,1024))throw conflict("Missing project forwarder");
        const body=await fs.readFile(file);
        const official=Object.keys(released).find(asset=>
          name==="teamagent-studio-"+path.parse(asset).name+".js" &&
          text(body)==='export { default } from "../teamagent-studio/'+asset+'";\n');
        if(!official)throw conflict("Unrecognized project forwarder "+name);
        const disabled=file+".disabled-by-teamagent";
        if(await stat(disabled))throw conflict("Forwarder backup already exists");
        targets.set(canonical(file),true);forwarders.push({file,body,disabled});
      }
    }
  }
  for(const dir of cfgDirs)for(const name of configs){
    const file=path.join(dir,name);if(!await plain(file,false,8*1024*1024))continue;
    const body=await fs.readFile(file),raw=body.toString("utf8"),cfg=parseConfig(raw);
    if(!cfg){if(/teamagent-studio/i.test(raw))throw conflict("Unreadable legacy registration");continue}
    if(!Array.isArray(cfg.plugin))continue;
    const keep=cfg.plugin.map(entry=>{
      const target=localTarget(dir,Array.isArray(entry)?entry[0]:entry);
      if(!target)return true;
      if(!targets.has(target)){
        if(target.includes(path.sep+"teamagent-studio"+path.sep))throw conflict("Unrecognized TeamAgent registration");
        return true;
      }
      if(Array.isArray(entry)&&(entry.length!==2||!entry[1]||Object.keys(entry[1]).length))throw conflict("Customized legacy plugin options");
      return false;
    });
    if(keep.every(Boolean))continue;
    const next=stripEntries(raw,keep),parsed=parseConfig(next);
    if(JSON.stringify(parsed)!==JSON.stringify({...cfg,plugin:cfg.plugin.filter((_,i)=>keep[i])}))throw conflict("Cannot preserve config formatting");
    edits.push({file,body,next:Buffer.from(next)});
  }
  return {edits,forwarders};
}
module.exports={canonical,conflict,stat,plain,parseConfig,migration,hash,userChanges};
