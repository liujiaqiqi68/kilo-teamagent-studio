"use strict";
// Each Kilo process knows its own pending permissions and work in progress. The database also
// contains other processes' sessions. An idle reader must not erase the owning process's evidence.
const active = state => ["approval","question","retry","busy"].includes(state);
const terminal = state => ["failed","finished"].includes(state);
const statePriority = {approval:9,question:8,retry:7,busy:6,failed:5,finished:4,incomplete:3,waiting:2};
const newest = (a,b) => b.snapshot.at-a.snapshot.at || a.instance.localeCompare(b.instance);
function preferRow(old, row, at) {
  if(!old)return true;
  const a=old.row,b=row;
  if(terminal(b.state)&&b.ended&&b.ended>=old.at&&active(a.state))return true;
  if(terminal(a.state)&&a.ended&&a.ended>=at&&active(b.state))return false;
  if(active(a.state)||active(b.state)){
    const diff=(statePriority[b.state]||0)-(statePriority[a.state]||0);
    if(diff)return diff>0;
  }
  return (b.updated||0)>(a.updated||0)||((b.updated||0)===(a.updated||0)&&at>old.at);
}
function chooseRows(packets, key) {
  const rows=new Map();
  for(const packet of packets)for(const row of key(packet.snapshot)){
    if(preferRow(rows.get(row.id),row,packet.snapshot.at))rows.set(row.id,{row,at:packet.snapshot.at});
  }
  return rows;
}
function pickMain(packets,owner) {
  const priority=p=>{
    const s=p.snapshot;
    if(s.connection!=="ready")return s.connection==="waiting"?1:0;
    return active(s.root.state)||s.children.some(r=>active(r.state))?3:2;
  };
  return [...packets].sort((a,b)=>{
    const rank=priority(b)-priority(a);if(rank)return rank;
    if(a.snapshot.root?.id!==b.snapshot.root?.id && priority(a)===2){
      const changed=(b.snapshot.root?.updated||0)-(a.snapshot.root?.updated||0);if(changed)return changed;
    }
    return Number(b.owner===owner)-Number(a.owner===owner)||newest(a,b);
  })[0];
}
function combine(packets,owner) {
  if(!packets.length)return null;
  const main=pickMain(packets,owner).snapshot;
  const catalog=chooseRows(packets,s=>s.roots||[]);
  const requests=new Map();
  for(const {snapshot:s} of packets)for(const r of s.roots||[]){
    let set=requests.get(r.id);
    if(!set){set=new Set();requests.set(r.id,set)}
    for(const key of r.requestKeys||[])set.add(key);
  }
  const roots=[...catalog.values()].map(({row})=>{
    const {requestKeys,...value}=row;
    return {...value,attention:requests.get(row.id)?.size||0};
  }).sort((a,b)=>Number(active(b.state))-Number(active(a.state))||(b.updated||0)-(a.updated||0)||a.id.localeCompare(b.id));
  if(!main.root)return {...main,roots};
  const same=packets.filter(p=>p.snapshot.root?.id===main.root.id&&p.snapshot.connection==="ready");
  const root=chooseRows(same,s=>[s.root]).get(main.root.id).row;
  const children=chooseRows(same,s=>s.children);
  // Keep only rows reachable from this exact root, including arbitrarily nested children.
  const levels=new Map();
  for(const {row} of children.values()){
    if(!levels.has(row.parent))levels.set(row.parent,[]);
    levels.get(row.parent).push(row);
  }
  const seen=new Set([root.id]),tree=[],parents=[root.id];
  for(let i=0;i<parents.length;i++)for(const row of levels.get(parents[i])||[]){
    if(seen.has(row.id))continue;
    seen.add(row.id);tree.push(row);parents.push(row.id);
  }
  const observed=same.some(p=>typeof p.snapshot.noDispatch==="boolean");
  const noDispatch=observed && root.state==="finished" && tree.length===0 &&
    same.some(p=>p.snapshot.noDispatch===true);
  const workflow=same.filter(p=>p.snapshot.workflow).sort(newest)[0]?.snapshot.workflow ?? null;
  const plan=same.filter(p=>p.snapshot.plan).sort(newest)[0]?.snapshot.plan ?? null;
  return {...main,at:Math.max(...same.map(p=>p.snapshot.at)),roots,root,children:tree,noDispatch,workflow,plan};
}
module.exports={combine};
