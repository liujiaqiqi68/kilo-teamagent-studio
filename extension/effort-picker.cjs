"use strict";
const groups=["lead","vision"];
const label={lead:"主控、后端和复核",vision:"前端和看图"};
const own=(o,k)=>o!=null&&Object.hasOwn(o,k);
const describe=v=>v===null?"模型默认":v===undefined?"岗位设置":v;
function priorChoices(pair,old,info){
  const keep={};for(const g of groups){
    if(pair[g]!==old?.[g]||!own(old?.effort,g))continue;
    const v=old.effort[g],m=info[g];
    if(v===null||!(m?.live||m?.variants?.length)||m.variants.includes(v))keep[g]=v;
  }
  return keep;
}
function defaults(info,creating){
  const out={};for(const g of groups){
    const m=info[g];if(creating&&m&&(m.live||m.variants?.length)&&!m.variants?.includes("max"))out[g]=null;
  }
  return out;
}
async function chooseEffort(available,pair,old,creating,pick){
  const models=new Map(available.map(m=>[m.route,m]));
  const info={lead:models.get(pair.lead),vision:models.get(pair.vision)};
  const keep=priorChoices(pair,old,info),preset=defaults(info,creating);
  const didKeep=Object.keys(keep).length>0;
  const common=(info.lead?.variants||[]).filter(s=>info.vision?.variants?.includes(s));
  const options=[];
  if(didKeep)options.push({label:"保留当前个人档位",description:"主控 "+describe(keep.lead)+" · 看图 "+describe(keep.vision),value:keep});
  options.push({label:"沿用岗位设置",description:creating?"新团队优先 Max，模型没有 Max 时跟随模型默认":"保留各岗位原有的默认档位",value:preset},
    {label:"全队用模型默认",description:"两组都由各自的模型处理思考强度",value:{lead:null,vision:null}});
  for(const variant of common)options.push({label:variant,description:"全队同档 · 两个模型均已列出",value:{lead:variant,vision:variant}});
  options.push({label:"两组分别选",description:"主控和前端／看图可以用不同档位",split:true});
  const selected=await pick(options,{title:"团队思考档位",placeHolder:"选一种即可保存，也可以分别设置"});
  if(!selected)return;
  if(!selected.split)return selected.value;
  const pending={};
  for(const [idx,g] of groups.entries()){
    const model=info[g],items=[{label:"模型默认",description:"由模型处理",value:null},
      ...(model?.variants||[]).map(v=>({label:v,description:"该模型可选",value:v})),
      {label:"沿用岗位设置",description:"采用岗位的默认值",inherit:true}];
    const chosen=await pick(items,{title:(idx+1)+"/2  "+label[g]+"的档位",placeHolder:pair[g]});
    if(!chosen)return;
    if(chosen.inherit){if(own(preset,g))pending[g]=preset[g]}else pending[g]=chosen.value;
  }
  return pending;
}
module.exports={chooseEffort,describe};

