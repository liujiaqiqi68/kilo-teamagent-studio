"use strict";
const stageNodes=new Map(),rosterNodes=new Map();
const issueStates=new Set(["approval","question","failed","retry","incomplete"]);
const severity={approval:-2,question:-1,failed:0,retry:1,incomplete:2,busy:3,offline:3.5,scheduled:3.6,waiting:4,idle:5,finished:6,pastFailed:7,pastIncomplete:7,unknown:8};
function fleetBucket(row){
 const state=screenState(row);
 if(issueStates.has(state))return "risk";
 if(state==="pastFailed"||state==="pastIncomplete")return "history";
 return state==="busy"?"active":state==="finished"?"done":"waiting";
}
let unitNumbers=new Map(),positions=[],forceIndividuals=false;
function placeUnits(units,width){
 const count=units.length,small=width<450;
 if(count===1){units[0].x=.5;units[0].y=.47;return 0}
 if(count<=9){
   units[0].x=.5;units[0].y=.46;
   const classic=units.slice(1).every(u=>baseRoles.includes(u.role)&&u.role!=="lead")&&new Set(units.slice(1).map(u=>u.role)).size===count-1;
   if(classic){for(const u of units.slice(1)){u.x=ROLE[u.role].x;u.y=ROLE[u.role].y}}
   else for(let i=1;i<count;i++){
      const a=-Math.PI*.84+(i-1)*Math.PI*2/(count-1);
      units[i].x=.5+(small?.335:.355)*Math.cos(a);units[i].y=.49+.315*Math.sin(a);
   }
   return 0
 }
 const cols=small?4:Math.min(8,Math.max(5,Math.ceil(Math.sqrt((count-1)*1.45))));
 const lines=Math.ceil((count-1)/cols),height=Math.max(small?340:350,75+lines*(small?68:66));
 units[0].x=.5;units[0].y=34/height;
 for(const unit of units)unit.gridWidth=94/cols+"%";
 for(let i=1;i<count;i++){const row=Math.floor((i-1)/cols),col=(i-1)%cols,items=Math.min(cols,count-1-row*cols);
    units[i].x=(col+.5+(cols-items)/2)/cols;units[i].y=(85+(row+.30)*(height-87)/lines)/height}
 return height
}
function tagFor(x){return String(unitNumbers.get(x.id)||"").padStart(2,"0")}
function setText(el,value){if(el.textContent!==value)el.textContent=value}
function rerenderOrder(container,els){
 for(let i=0;i<els.length;i++)if(container.children[i]!==els[i])container.insertBefore(els[i],container.children[i]||null);
 while(container.children.length>els.length)container.lastElementChild.remove();
}
function displayFleet(s){
 const kids=s.children.slice().sort((a,b)=>(a.started||0)-(b.started||0)||a.id.localeCompare(b.id));
 unitNumbers=new Map(kids.map((u,i)=>[u.id,i+1]));
 const cfg=s.routes||{},roleKeys=[...new Set(["lead",...Object.keys(cfg),...kids.map(x=>x.role)])];
 roleKeys.forEach(k=>styleFor(k,cfg));
 crewState=Object.fromEntries(roleKeys.map(k=>[k,roleView(k,s)]));
 const rootId=s.root?.id||"standby:lead";
 const from=(id,key,state,name,seed,parent=rootId)=>({id,role:key,state,name,seed,parent,t:styleFor(key).t});
 const lead=from(rootId,"lead",crewState.lead.state,"主控 · "+ROLE.lead.pet,"",null);lead.lead=true;
 const large=kids.length>8;const showAll=large&&forceIndividuals;
 const roleSet=[...new Set(kids.map(x=>x.role))];
 let units=[lead],mode="逐人显示";
 const cohort=(key,arr,name,paintRole,groupState)=>{
    const u=from("group:"+key,paintRole,groupState,name,"group:"+key);
    u.title=arr.length+" 个子会话 · 执行 "+arr.filter(x=>x.state==="busy").length+" · 完成 "+arr.filter(x=>x.state==="finished").length+" · 需关注 "+arr.filter(x=>issueStates.has(screenState(x))).length;
    return u
 };
 if(large&&!showAll&&roleSet.length<=8){
    mode="按岗位分队";
    for(const k of roleSet){const v=crewState[k];units.push(cohort(k,v.group,ROLE[k].name+" ×"+v.group.length,k,v.state))}
 }else if(large&&!showAll){
    mode="按状态分队";
    const families=[["risk","需关注","review"],["active","执行中","web"],["waiting","等待中","vision"],["done","已完成","api"],["history","历史记录","review"]];
    for(const [key,label,art] of families){const subset=kids.filter(row=>fleetBucket(row)===key);
       if(!subset.length)continue;
       const representative=subset.slice().sort((a,b)=>(severity[screenState(a)]??9)-(severity[screenState(b)]??9))[0];
       const u=cohort(key,subset,label+" ×"+subset.length,art,screenState(representative));u.type="group";units.push(u)}
 }else{
    if(large)mode="全员点名";
    for(const x of kids){const d=ROLE[x.role],multi=crewState[x.role].group.length>1;
      const name=(large||multi)?"#"+tagFor(x)+" "+d.name:d.name+" · "+d.pet;
      const u=from(x.id,x.role,screenState(x),name,x.id,x.parent||rootId);u.title="#"+tagFor(x)+" "+d.name+" · "+childLabel(x);units.push(u)}
    if(!large&&roleKeys.length<=8)for(const k of roleKeys){if(k!=="lead"&&!crewState[k].group.length)
      units.push(from("standby:"+k,k,crewState[k].state,ROLE[k].name+" · "+ROLE[k].pet,""))}
 }
 positions=units;
 const scene=byId("scene"),w=scene.clientWidth;
 const height=placeUnits(units,w),dense=units.length>9;scene.classList.toggle("dense",dense);
 scene.classList.toggle("medium",!dense&&units.length>6);
 scene.closest(".board").classList.toggle("show-fleet",dense);
 scene.style.setProperty("--fleet-height",height?height+"px":"0px");
 byId("formation").hidden=!large;setText(byId("formation"),showAll?"返回分队":"看全员 "+kids.length);
 byId("formation").setAttribute("aria-pressed",String(showAll));
 setText(byId("bayStatus"),large?mode:(s.root?(captions[s.root.state]||"状态待确认"):"等待信号"));
 setText(byId("deckMark"),large?mode+" / "+kids.length:"TEAMAGENT");
 const needed=new Set(units.map(u=>u.id));for(const [key,v] of stageNodes){if(!needed.has(key)){v.stage.remove();stageNodes.delete(key)}}
 for(const u of units){
   let n=stageNodes.get(u.id);
   if(!n){const stage=element("div","node"),pad=element("span","pod"),art=element("canvas","sprite"),label=element("span","nodeLabel");
      stage.tabIndex=0;stage.setAttribute("role","button");art.setAttribute("aria-hidden","true");stage.append(pad,art,label);byId("crew").append(stage);n={stage,art,label,design:""};stageNodes.set(u.id,n)}
   const design=u.role+"|"+u.seed;
   if(n.design!==design){portrait(n.art,u.role,u.seed);n.design=design}
   n.stage.classList.toggle("lead",!!u.lead);n.stage.dataset.state=u.state;n.stage.dataset.unit=u.id;n.stage.style.setProperty("--t",u.t);
   n.stage.style.width=dense?u.gridWidth:"";n.stage.style.left=(u.x*100)+"%";n.stage.style.top=(u.y*100)+"%";setText(n.label,u.name);
   n.stage.title=(u.title||u.name)+" · "+(captions[u.state]||u.state);n.stage.setAttribute("aria-label","查看 "+n.stage.title);
 }
 const rowOrder=roleKeys.slice().sort((a,b)=>{
    if(!large){if(a==="lead")return -1;if(b==="lead")return 1;return (baseRoles.includes(a)?baseRoles.indexOf(a):8)-(baseRoles.includes(b)?baseRoles.indexOf(b):8)}
    return (severity[crewState[a].state]??9)-(severity[crewState[b].state]??9)||Number(b==="lead")-Number(a==="lead")||a.localeCompare(b)
 });
 for(const [k,r] of rosterNodes)if(!roleKeys.includes(k)){r.row.remove();rosterNodes.delete(k)}
 for(const k of rowOrder){
   const d=ROLE[k],v=crewState[k],item=v.item;let ui=rosterNodes.get(k);
   if(!ui){const row=element("div","roleRow");row.dataset.rosterRole=k;row.setAttribute("role","button");row.tabIndex=0;row.style.setProperty("--t",d.t);const icon=element("div","iconBox"),mini=element("canvas");portrait(mini,k);mini.setAttribute("aria-hidden","true");icon.append(mini);const name=element("b","roleName"),tag=element("span","stateTag"),job=element("div","job"),route=element("div","route");row.append(icon,name,tag,job,route);ui={row,name,tag,job,route};rosterNodes.set(k,ui)}
   setText(ui.name,d.name+" · "+d.pet);
   ui.tag.dataset.s=v.state;setText(ui.tag,(captions[v.state]||"待核对")+(v.active>1&&v.state==="busy"?" ×"+v.active:""));
   let job=item?childLabel(item):s.connection==="offline"?"等待本地连接恢复":"等待主控派单";
   if(k==="lead"&&s.root&&s.mode==="demo")job=v.state==="finished"?"已汇总本轮验收结果":"分派工作并收集子任务回执";
   if(v.group.length>1)job+=" · 执行 "+v.group.filter(x=>x.state==="busy").length+" / 完成 "+v.done+" / 总数 "+v.group.length;
   setText(ui.job,job);ui.job.title=job;const rt=routeText(item,cfg[k]);setText(ui.route,rt);ui.route.title=rt;
 }
 rerenderOrder(byId("roster"),rowOrder.map(k=>rosterNodes.get(k).row));
 setText(byId("rosterCount"),roleKeys.length+" 个岗位");sceneDirty=true
}

