"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto"),net=require("node:net");
const {cleanProfile,readProfile}=require("./effort.cjs");
const bom=Buffer.from([0xef,0xbb,0xbf]);
const dir=()=>path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),".local","share"),"TeamAgentStudio");
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function readSmall(file){
  const stat=await fs.stat(file);
  if(!stat.isFile()||stat.size>32768)throw Error("profile type or size");
  return fs.readFile(file);
}
// Use the same per-user lock as the immutable personal-settings plugin shipped in versions 1.3/1.4.
async function acquireWriter(file){
  const key=crypto.createHash("sha256").update(file.toLowerCase()).digest("hex").slice(0,32);
  const endpoint=process.platform==="win32"?"\\\\.\\pipe\\teamagent-preferences-"+key:path.join(os.tmpdir(),"teamagent-pref-"+key+".sock");
  for(let i=0;i<30;i++){
    const lock=net.createServer(socket=>socket.destroy());
    try{await new Promise((ok,fail)=>{lock.once("error",fail);lock.listen(endpoint,ok)});return lock}
    catch(err){if(err.code!=="EADDRINUSE")throw err;await wait(40)}
  }
  throw Error("preferences busy");
}
async function normalizeIfNeeded(){
  const file=path.join(dir(),"personal-models-v1.json");
  let raw;
  try{raw=await readSmall(file)}catch(err){if(err.code==="ENOENT")return;throw err}
  if(!raw.subarray(0,3).equals(bom))return;
  const lock=await acquireWriter(file),tmp=file+"."+crypto.randomUUID()+".tmp";
  try{
    raw=await readSmall(file);if(!raw.subarray(0,3).equals(bom))return;
    if((await fs.lstat(file)).isSymbolicLink())throw Error("BOM in linked profile; update the actual file");
    const content=raw.subarray(3);
    if(!cleanProfile(JSON.parse(content.toString("utf8"))))throw Error("invalid personal profile");
    // Older Kilo plugins share this file. Keep a byte-exact original and remove only the BOM.
    const backup=path.join(dir(),"encoding-backups");
    await fs.mkdir(backup,{recursive:true,mode:0o700});
    const original=path.join(backup,crypto.createHash("sha256").update(raw).digest("hex")+".json");
    try{await fs.writeFile(original,raw,{flag:"wx",mode:0o600})}
    catch(err){if(err.code!=="EEXIST"||!(await fs.readFile(original)).equals(raw))throw err}
    await fs.writeFile(tmp,content,{flag:"wx",mode:0o600});
    if(!(await readSmall(file)).equals(raw))throw Error("preferences changed while reading");
    await fs.rename(tmp,file);
  }finally{
    await fs.rm(tmp,{force:true}).catch(()=>{});
    await new Promise(resolve=>lock.close(resolve));
  }
}
let inFlight;
function prepareUserProfile(){
  if(!inFlight)inFlight=normalizeIfNeeded().finally(()=>{inFlight=null});
  return inFlight;
}
async function readUserProfile(){await prepareUserProfile();return readProfile()}
module.exports={prepareUserProfile,readUserProfile};
