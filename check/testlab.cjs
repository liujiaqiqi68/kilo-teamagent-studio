"use strict";
const fs = require("node:fs");
const path = require("node:path");
const {randomUUID} = require("node:crypto");
const {spawnSync} = require("node:child_process");
const {root} = require("./storage-policy.json");

function inside(base, value) {
  const relative = path.relative(base, value);
  return relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}
function active() {
  const run = process.env.TEAMAGENT_LAB_RUN;
  if (!run || !inside(path.join(root, "runs"), run) || !/^run-[0-9a-f]{32}$/.test(path.basename(run))) {
    throw Error("Start this worker through a managed D-drive test.");
  }
  if (path.relative(run, fs.realpathSync.native(run))) throw Error("Run path is redirected.");
  const owner = JSON.parse(fs.readFileSync(path.join(run, "owner.json"), "utf8"));
  const parts=path.relative(path.join(root,"runs"),run).split(path.sep);
  if(parts.length%2!==1 || parts.some((v,i)=>i%2?v!=="nested":!/^run-[0-9a-f]{32}$/.test(v)))throw Error("Invalid run ancestry.");
  if (owner.id !== path.basename(run) || !/^[0-9a-f]{32}$/.test(process.env.TEAMAGENT_LAB_KEY||"") || owner.key !== process.env.TEAMAGENT_LAB_KEY) throw Error("Invalid run owner.");
  return run;
}
function controllerEnv() {
  const disk=path.parse(root).root;
  if(disk.toUpperCase()!=="D:\\" || path.relative(disk,fs.realpathSync.native(disk)) ||
     fs.statSync(disk,{bigint:true}).dev===fs.statSync("C:\\",{bigint:true}).dev)throw Error("A distinct local D: volume is required.");
  const space=fs.statfsSync(disk,{bigint:true});
  if(space.bavail*space.bsize<1024n*1024n*BigInt(require("./storage-policy.json").startMiB.light))throw Error("Insufficient free space on D: for the supervisor.");
  // Python creates and pins this unique directory after the native volume and free-space checks.
  const boot="run-"+randomUUID().replaceAll("-","");
  const temp=path.join(root,"runs",boot,"tmp");
  const env={...process.env,TEAMAGENT_LAB_BOOT:boot,TEMP:temp,TMP:temp,TMPDIR:temp,TEMPDIR:temp,PYTHONDONTWRITEBYTECODE:"1",
    PYTHONNOUSERSITE:"1",PYTHON_MANAGER_AUTOMATIC_INSTALL:"0"};
  for(const k of Object.keys(env))if(k.toUpperCase().startsWith("GIT_")||["PYLAUNCHER_ALLOW_INSTALL","PYLAUNCHER_ALWAYS_INSTALL","PYTHONHOME","PYTHONPATH"].includes(k.toUpperCase()))delete env[k];
  return env;
}
function start(filename) {
  const file = path.resolve(filename);
  if (process.env.TEAMAGENT_LAB_ENTRY === file) {
    active();
    return;
  }
  const nested=!!process.env.TEAMAGENT_LAB_RUN;
  if(nested)active();
  const python = nested ? process.env.TEAMAGENT_LAB_PYTHON : "py.exe";
  const prefix = nested ? [] : ["-3"];
  const result = spawnSync(python, [...prefix, "-B", "-X", "utf8", path.join(__dirname, "testlab.py"),
    "node", process.execPath, file, ...process.argv.slice(2)], {stdio:"inherit", windowsHide:true,env:nested?process.env:controllerEnv()});
  if (result.error) console.error("Unable to start the D-drive test supervisor.");
  process.exit(result.status ?? 125);
}
function scratch(prefix) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(prefix)) throw Error("Invalid scratch label.");
  return fs.mkdtempSync(path.join(active(), "work", prefix));
}
function evidence() { return path.join(active(), "reports"); }
function exportTo(name, directory=false) {
  const dest = path.resolve(name);
  if (path.parse(dest).root.toUpperCase() !== "D:\\") throw Error("Choose a D-drive report path.");
  const repo=path.dirname(__dirname);
  const allowed=[path.join(repo,"evidence"),path.join(repo,"..","验证"),path.join(repo,"..","验收")];
  if(!allowed.some(dir=>!path.relative(dir,dest)||inside(dir,dest)))throw Error("Select the current working copy's evidence directory.");
  const key = randomUUID(), filename = directory ? key : key + path.extname(dest);
  const run = active(), staged = path.join(run, "exports", filename);
  if (directory) fs.mkdirSync(staged);
  fs.writeFileSync(path.join(run, "requests", key + ".json"), JSON.stringify([filename,dest,directory]), {flag:"wx"});
  return staged;
}
function owned(value) {
  const run = active(), full = path.resolve(value);
  if (!inside(run,full) || path.relative(full,fs.realpathSync.native(full))) throw Error("Outside the managed run.");
  return full;
}
function source(value) {
  const full=path.resolve(value);
  if (path.parse(full).root.toUpperCase()!=="D:\\" || path.relative(full,fs.realpathSync.native(full))) throw Error("Use a local D-drive source.");
  return full;
}
function program(value,name) {
  const full=path.resolve(value||"");
  if(!/^[CD]:\\/i.test(full)||path.basename(full).toLowerCase()!==name||!fs.statSync(full).isFile()||
     path.relative(full,fs.realpathSync.native(full))||full.split(path.sep).some(p=>p.toLowerCase()==="temp"))throw Error("Use an installed local program.");
  return full;
}
module.exports = {start,scratch,evidence,exportTo,owned,active,source,program};
