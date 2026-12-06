"use strict";
const {reviewRoute}=require("./personal.cjs");
const groups=["lead","vision","review","planning"];
const label={lead:"主控和后端",vision:"前端和看图",review:"独立复核",planning:"专职规划"};
const own=(o,k)=>o!=null&&Object.hasOwn(o,k);
const describe=v=>v===null?"模型默认":v===undefined?"岗位设置":v;
function priorChoices(pair,old,info){
  const keep={};for(const g of groups){
    const previousRoute=g==="review"?reviewRoute(old):old?.[g];
    if(pair[g]!==previousRoute||!own(old?.effort,g))continue;
    const v=old.effort[g],m=info[g];
    if(v===null||!(m?.live||m?.variants?.length)||m.variants.includes(v))keep[g]=v;
  }
  return keep;
}
function highest(variants=[],levels={}){
  const rank=["max","maximum","ultra","xhigh","extra-high","extra_high","high","medium","standard","low","minimal"];
  const scored=variants.map(key=>({key,score:rank.indexOf(String(Object.hasOwn(levels,key)?levels[key]:key).toLowerCase())}));
  const sorted=scored.filter(v=>v.score>=0).sort((a,b)=>a.score-b.score);
  if(!sorted.length)return variants.length===1?variants[0]:null;
  // With an arbitrary alias in the list, a lone 'low' cannot establish the actual highest level.
  return scored.every(v=>v.score>=0)||sorted[0].score<=2?sorted[0].key:null;
}
function defaults(info,creating){
  const out={};for(const g of groups){
    const m=info[g];if(creating&&m&&(m.live||m.variants?.length)&&!m.variants?.includes("max"))out[g]=null;
  }
  return out;
}
async function chooseEffort(available,pair,old,creating,pick,reviewModel=reviewRoute(pair)){
  const models=new Map(available.map(m=>[m.route,m]));
  const routes={...pair,review:reviewModel},enabled=groups.filter(g=>routes[g]);
  const info=Object.fromEntries(groups.map(g=>[g,models.get(routes[g])]));
  const keep=priorChoices(routes,old,info),preset=defaults(info,creating);
  const didKeep=Object.keys(keep).length>0;
  const common=(info.lead?.variants||[]).filter(v=>enabled.every(g=>info[g]?.variants?.includes(v)));
  const options=[];
  if(didKeep)options.push({label:"保留当前个人档位",description:enabled.map(g=>label[g]+" "+describe(keep[g])).join(" · "),value:keep});
  const strongest=Object.fromEntries(enabled.map(g=>[g,highest(info[g]?.variants,info[g]?.variantLevels)]));
  options.push({label:"各岗位用最高已知档位",description:enabled.map(g=>label[g]+" "+describe(strongest[g])).join(" · "),value:strongest});
  options.push({label:"沿用岗位设置",description:creating?"新团队沿用岗位 Max，没有 Max 时跟随模型默认":"保留各岗位原有的默认档位",value:preset},
    {label:"全队用模型默认",description:"各岗位由所用模型处理思考强度",value:Object.fromEntries(enabled.map(g=>[g,null]))});
  for(const variant of common)options.push({label:variant,description:"所有已启用岗位组均已列出此档位",value:Object.fromEntries(enabled.map(g=>[g,variant]))});
  options.push({label:enabled.length===4?"四组分别选":reviewModel?"三组分别选":"两组分别选",description:reviewModel?"主控、看图和复核可设置独立档位":"本项目复核未启用，分别设置主控和看图档位",split:true});
  const selected=await pick(options,{title:"团队思考档位",placeHolder:"选一种即可保存，也可以分别设置"});
  if(!selected)return;
  if(!selected.split)return selected.value;
  const pending={};
  for(const [idx,g] of enabled.entries()){
    const model=info[g],items=[{label:"模型默认",description:"由模型处理",value:null},
      ...(model?.variants||[]).map(v=>({label:v,description:"该模型可选",value:v})),
      {label:g==="review"?"跟随所用路由":"沿用岗位设置",description:g==="review"?"共用路由时跟随该组档位，其他模型沿用岗位设置":"采用岗位的默认值",inherit:true}];
    const chosen=await pick(items,{title:(idx+1)+"/"+enabled.length+"  "+label[g]+"的档位",placeHolder:routes[g]});
    if(!chosen)return;
    if(chosen.inherit){if(g!=="review"&&own(preset,g))pending[g]=preset[g]}else pending[g]=chosen.value;
  }
  return pending;
}
module.exports={chooseEffort,describe,highest};

