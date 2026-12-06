"use strict";
const {execFile}=require("node:child_process"),{promisify}=require("node:util");
const {routeOK,SLOTS}=require("./personal.cjs"),{validVariant}=require("./effort.cjs");
const run=promisify(execFile);
function variants(map){
  if(!map||typeof map!=="object"||Array.isArray(map))return [];
  return Object.entries(map).filter(([key,v])=>validVariant(key)&&v&&typeof v==="object"&&!Array.isArray(v)&&v.disabled!==true).map(([key])=>key);
}
function variantLevels(map){
  const pairs=[];
  for(const key of variants(map)){
    const level=map[key].reasoningEffort??map[key].reasoning_effort;
    if(typeof level==="string"&&/^(?:minimal|low|standard|medium|high|xhigh|extra[-_]high|ultra|max|maximum)$/i.test(level))pairs.push([key,level]);
  }
  return Object.fromEntries(pairs);
}
function publicText(s,fallback){return typeof s==="string"&&s.trim()?s.trim().replace(/[\u0000-\u001f\u007f]+/g," ").slice(0,160):fallback}
function readRows(raw){
  const rows=[];let route=null,buffer=[];
  for(const line of raw.split(/\r?\n/)){
    if(!route){
      const candidate=line.trim();
      if(routeOK(candidate)&&!Object.values(SLOTS).includes(candidate))route=candidate;
      continue;
    }
    if(!buffer.length&&line!=="{"&&line!=="{}"){route=null;continue}
    buffer.push(line);if(line!=="}"&&line!=="{}")continue;
    try{
      const model=JSON.parse(buffer.join("\n")),cut=route.indexOf("/");
      rows.push({route,name:publicText(model.name,route.slice(cut+1)),provider:route.slice(0,cut),source:"Kilo 可用模型",
        context:Number.isSafeInteger(model.limit?.context)?model.limit.context:null,output:Number.isSafeInteger(model.limit?.output)?model.limit.output:null,
        image:model.capabilities?.input?.image??null,variants:variants(model.variants),variantLevels:variantLevels(model.variants),live:true});
    }catch{}
    route=null;buffer=[];
  }
  return rows;
}
async function resolvedCatalog(project,executable,configured){
  if(!executable)return configured;
  try{
    const {stdout}=await run(executable,["models","--verbose"],{
      cwd:project,windowsHide:true,encoding:"utf8",timeout:14000,maxBuffer:48*1024*1024,
      env:{...process.env,KILO_PURE:"1",KILO_DISABLE_MODELS_FETCH:"1",KILO_DISABLE_AUTOUPDATE:"1",DO_NOT_TRACK:"1",NO_COLOR:"1"}
    });
    const native=readRows(stdout);
    if(!native.length)return configured;
    const friendly=new Map(configured.map(m=>[m.route,m]));
    const result=native.map(m=>{const known=friendly.get(m.route);return known?{...m,name:known.name,provider:known.provider,source:known.source}:m});
    return result.sort((a,b)=>Number(friendly.has(b.route))-Number(friendly.has(a.route))||a.name.localeCompare(b.name,"zh-CN")||a.route.localeCompare(b.route));
  }catch{return configured}
}
module.exports={resolvedCatalog,variantLevels,variants,publicText,readRows};

