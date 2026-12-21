"use strict";
const workKey=id=>require("node:crypto").createHash("sha256").update("work|"+id).digest("hex").slice(0,32);
const evidenceByFeed=new WeakMap();
// Each Kilo process knows its own pending permissions and work in progress. The database also
// contains other processes' sessions. An idle reader must not erase the owning process's evidence.
const active = state => ["approval","question","retry","busy"].includes(state);
const terminal = state => ["failed","finished"].includes(state);
const statePriority = {approval:9,question:8,retry:7,busy:6,failed:5,finished:4,incomplete:3,waiting:2};
const newest = (a,b) => b.snapshot.at-a.snapshot.at || a.instance.localeCompare(b.instance);
const resultTime=r=>r.issueLocalTime&&r.issueTurn&&(r.ended||r.issueStart)?
  r.ended||r.issueStart:r.issueEventAt||r.issueAt||r.ended||0;
// Cached events keep their original evidence clock, not the poll's delivery time.
const evidenceAt=(row,sample)=>Number.isSafeInteger(row?.stateAt)&&row.stateAt>0&&row.stateAt<=Date.now()?row.stateAt:sample;
const phaseAt=(row,at)=>Number.isSafeInteger(row?.phaseSince)&&row.phaseSince>0?
  Math.min(row.phaseSince,evidenceAt(row,at)):evidenceAt(row,at);
// A previous stop cannot finish a newer busy observation. An error
// within the same phase remains visible unless a later turn has started.
// A failed partial response can be newer than a peer's busy signal even
// without a completion time. Never synthesize an end time for display.
const terminalAt=r=>r?.ended||(r?.state==="failed"&&Math.max(r.issueStart||0,r.issueAt||0,r.issueEventAt||0))||0;
const failureBoundary=(r,at)=>Math.max(phaseAt(r,at),Number.isSafeInteger(r?.turnAt)?r.turnAt:0);
const uncertainState=r=>r?.state==="unknown"&&Number.isSafeInteger(r.stateAt)&&r.stateAt>0;
function supersedes(end,run,at){
  const started=Number.isSafeInteger(run?.turnAt)?run.turnAt:0;
  const boundary=end?.state==="failed"?phaseAt(run,at):evidenceAt(run,at);
  // The assistant creation time may be the only clock on both observations.
  const time=terminalAt(end);
  if(end?.state==="failed")return time>0&&time>=Math.max(boundary,started);
  return time>Math.max(boundary,started);
}
function preferRow(old, row, at) {
  if(!old)return true;
  const a=old.row,b=row;
  if(Boolean(b.visibleKeys?.length)!==Boolean(a.visibleKeys?.length))return !!b.visibleKeys?.length;
  if(terminal(b.state)&&supersedes(b,a,old.at)&&active(a.state))return true;
  if(terminal(a.state)&&supersedes(a,b,at)&&active(b.state))return false;
  if(["busy","retry"].includes(a.state)&&["busy","retry"].includes(b.state)&&
     evidenceAt(a,old.at)!==evidenceAt(b,at))return evidenceAt(b,at)>evidenceAt(a,old.at);
  if(active(a.state)||active(b.state)){
    const diff=(statePriority[b.state]||0)-(statePriority[a.state]||0);
    if(diff)return diff>0;
  }
  // A second observer may only see the previous stop. A pause is not running work.
  const paused=r=>r.state==="scheduled"||r.state==="offline"||uncertainState(r);
  const observedA=evidenceAt(a,old.at),observedB=evidenceAt(b,at);
  if(paused(a)&&paused(b))return observedB>observedA;
  if(paused(a)||paused(b)){
    const other=paused(a)?b:a, sampled=paused(a)?observedA:observedB;
    if(other.state==="failed"&&terminalAt(other)){
      // A repeated confirmation doesn't start a new scheduled/offline epoch.
      const barrier=paused(a)?a:b;
      const since=uncertainState(barrier)?sampled:failureBoundary(barrier,sampled);
      return paused(b)?terminalAt(other)<since:terminalAt(other)>=since;
    }
    if(other.state==="finished"&&!(other.ended>sampled)&&other.idleSignal===true)
      return observedA===observedB?paused(b):observedB>observedA;
    if(other.state==="finished")return paused(b)?!(other.ended>sampled):other.ended>sampled;
    // Only an explicit idle observation can cancel a pause. An idle peer
    // commonly lacks a status entry for a session active in a different process.
    if(other.state==="idle"||other.state==="waiting"&&(other.idleSignal===true||other.released===true))
      return observedA===observedB?paused(b):observedB>observedA;
    if(other.state==="waiting")return paused(b);
  }
  const fault=r=>["failed","incomplete"].includes(r.state);
  if(fault(a)&&fault(b)&&a.issueTurn&&b.issueTurn&&a.issueTurn!==b.issueTurn){
    const start=a.issueStart&&b.issueStart?b.issueStart-a.issueStart:0;
    if(start)return start>0;
    if(a.ended&&b.ended&&b.ended!==a.ended)return b.ended>a.ended;
  }
  if(fault(a)&&fault(b)&&a.issueTurn&&a.issueTurn===b.issueTurn&&
    !!a.issueSignature!==!!b.issueSignature)
    return !!b.issueSignature;
  if(resultTime(a)&&resultTime(b)&&resultTime(a)!==resultTime(b))return resultTime(b)>resultTime(a);
  if(resultTime(a)&&resultTime(a)===resultTime(b)&&["failed","incomplete"].includes(a.state)&&
     ["failed","incomplete"].includes(b.state)&&!!a.issueSignature!==!!b.issueSignature)return !!b.issueSignature;
  if(a.updated===b.updated){
    // A newer fault may not have an assistant message yet. Use the time of
    // the actual outcome, never the sampling order of a stale observer.
    const evidence=r=>Math.max(r.issueEventAt||0,r.issueAt||0,r.ended||0);
    if(evidence(b)!==evidence(a))return evidence(b)>evidence(a);
  }
  return (b.updated||0)>(a.updated||0)||((b.updated||0)===(a.updated||0)&&at>old.at);
}
function chooseRows(packets, key,clocks) {
  const rows=new Map(),signatures=new Map(),success=new Map(),reports=[];
  for(const packet of packets)for(const row of key(packet.snapshot)){
    if(row.state==="finished"&&row.ended)success.set(row.id,Math.max(success.get(row.id)||0,row.ended));
    const peers=row.issuePeers;
    const extra=(peers?.rows||[]).map(([issueSignature,issueEventAt,issueLocalTime,bound,owned])=>({
      ...row,issueSignature,issueEventAt,issueLocalTime,issueAt:issueEventAt,
      issueTurn:bound?peers.turn:"",issueUser:owned?peers.user:""
    }));
    for(let r of [row,...extra]){
      const stamp=clocks?.get(r.issueSignature);
      if(stamp&&r.issueLocalTime)r={...r,issueLocalTime:stamp<0,issueAt:Math.abs(stamp),issueEventAt:Math.abs(stamp)};
      if(r.issueEventAt&&((r.issueTurn||r.failureTurn)&&r.issueStart>r.issueEventAt||
         r.issueTurn&&r.ended&&r.ended<r.issueEventAt)){
        // An arrival time can bind an old event to a new failed assistant.
        // Keep the independent assistant failure, not that stale identity.
        r={...r,issueTurn:r.issueTurn||r.failureTurn,issueEventAt:0,issueSignature:"",issueAt:r.ended||r.issueStart};
      }
      reports.push({row:r,at:packet.snapshot.at});
      if(!r.issueEventAt||!/^[a-f0-9]{32}$/.test(r.issueSignature||""))continue;
      if(!signatures.has(row.id))signatures.set(row.id,new Map());
      const byID=signatures.get(row.id),prior=byID.get(r.issueSignature);
      if(!prior){byID.set(r.issueSignature,r);continue}
      const rank=v=>Number(!!v.issueTurn)*2+Number(v.issueLocalTime===false);
      const best=rank(r)>rank(prior)?r:prior;
      const source=[prior,r].filter(v=>v.issueLocalTime===false).sort((a,b)=>a.issueEventAt-b.issueEventAt)[0];
      byID.set(r.issueSignature,source?{...best,issueLocalTime:false,issueAt:source.issueEventAt,issueEventAt:source.issueEventAt}:best);
    }
    // The current SDK message may be a confirmed stop obscured only by a
    // newly replayed event. Compare it to all corrected clocks in this frame.
    if(row.state==="incomplete"&&row.stopAt&&row.issueSignature&&row.issueEventAt){
      const {issueAt,issueStart,issueSignature,issueTurn,issueEventAt,issueLocalTime,issueUser,issuePeers,stopAt,...base}=row;
      success.set(row.id,Math.max(success.get(row.id)||0,stopAt));
      reports.push({row:{...base,state:"finished",ended:stopAt},at:packet.snapshot.at});
    }
  }
  // Resolve host time per signature before deciding which outcome wins.
  // A later success also retires the old signature as a fallback candidate.
  const superseded=r=>r.issueLocalTime&&!r.issueSignature?
    success.get(r.id)>=(r.state==="incomplete"&&r.issueStart&&r.issueEventAt?r.issueEventAt:r.ended||r.issueStart||0):resultTime(r)>0&&
      (success.get(r.id)>resultTime(r)||(r.issueLocalTime&&r.state==="incomplete"&&success.get(r.id)===r.issueEventAt));
  const failures=new Map();
  for(const report of reports){
    let {row,at}=report;
    if(["failed","incomplete"].includes(row.state)){
      const event=signatures.get(row.id)?.get(row.issueSignature);
      if(event)row={...row,issueEventAt:event.issueEventAt,issueAt:event.issueAt,
        issueLocalTime:event.issueLocalTime,issueTurn:event.issueTurn,issueStart:event.issueStart};
      if(superseded(row))continue;
      if(row.state==="failed"&&row.issueTurn&&!row.issueSignature&&preferRow(failures.get(row.id),row,at))
        failures.set(row.id,{row,at});
    }
    if(preferRow(rows.get(row.id),row,at))rows.set(row.id,{row,at});
  }
  for(const [id,{row}] of failures){
    const best=rows.get(id);
    if(best.row.issueSignature&&["incomplete","failed"].includes(best.row.state))
      best.row={...best.row,assistantFailure:row};
  }
  for(const [id,set] of signatures){
    const target=rows.get(id);
    if(target.row.issueEventAt&&target.row.issueSignature&&["failed","incomplete"].includes(target.row.state)){
      // Receipt times from different processes cannot order two source events.
      const current=target.row;
      const events=[...set.values()].filter(r=>!superseded(r)&&!(current.issueTurn&&r.issueTurn&&
        r.issueTurn!==current.issueTurn&&current.issueStart&&r.issueStart&&r.issueStart<current.issueStart));
      const sourceMax=new Map();
      for(const r of events)if(!r.issueLocalTime&&r.issueTurn)
        sourceMax.set(r.issueTurn,Math.max(sourceMax.get(r.issueTurn)||0,r.issueEventAt));
      const sameTime=events.filter(r=>r.issueLocalTime||!r.issueTurn||r.issueEventAt===sourceMax.get(r.issueTurn));
      const tiedIssues=sameTime.map(({issueSignature,issueUser,issueTurn,issueStart,issueAt,issueEventAt,issueLocalTime})=>
        ({issueSignature,issueUser,issueTurn,issueStart,issueAt,issueEventAt,issueLocalTime}));
      const primary=tiedIssues.find(r=>r.issueSignature===target.row.issueSignature)||
        tiedIssues.find(r=>!r.issueLocalTime)||tiedIssues[0];
      const mergedTimes=Object.fromEntries(events.map(r=>[r.issueSignature,r.issueEventAt]));
      target.row={...target.row,...primary,mergedIssues:events.map(r=>r.issueSignature),mergedTimes,tiedIssues};
    }
  }
  return rows;
}
function pickMain(packets,owner,requests,working) {
  const priority=p=>{
    const s=p.snapshot;
    if(s.connection!=="ready")return s.connection==="waiting"?1:0;
    if(s.watch===s.root.id)return 5;
    if(requests.get(s.root.id)?.size)return 4;
    return working.has(s.root.id)||active(s.root.state)||s.children.some(r=>active(r.state))?3:2;
  };
  return [...packets].sort((a,b)=>{
    const rank=priority(b)-priority(a);if(rank)return rank;
    if(a.snapshot.root?.id!==b.snapshot.root?.id && priority(a)===2){
      const changed=(b.snapshot.root?.updated||0)-(a.snapshot.root?.updated||0);if(changed)return changed;
    }
    return Number(b.owner===owner)-Number(a.owner===owner)||newest(a,b);
  })[0];
}
function combine(packets,owner,closed=new Set(),watch="") {
  // The host gives one stable close set to each project feed. Retain only
  // bounded opaque identities, discarded with that feed, never project text.
  const evidence=evidenceByFeed.get(closed)||{deleted:new Set(),paths:new Map(),clocks:new Map(),waits:new Map(),exclusions:new Map()};
  evidenceByFeed.set(closed,evidence);
  function protect(){
    evidence.full=true;
    return {mode:"live",watch:packets[0]?.snapshot.watch??watch,at:Date.now(),connection:"offline",root:null,children:[],roots:[],
      noDispatch:false,partialTree:true,hint:"项目隔离记录已达上限。请重新加载本项目的所有窗口。"};
  }
  if(evidence.full||packets.some(p=>p.snapshot.scopeFull))return protect();
  if(!packets.length)return evidence.waits.size?{mode:"live",watch,at:Date.now(),connection:"offline",root:null,children:[],roots:[],
    lostWait:true,noDispatch:false,partialTree:true,hint:"上次有待办的窗口已断开，请回 Kilo 核对。"}:null;
  const {deleted,paths:knownPaths}=evidence;
  const clocks=new Map(evidence.clocks),currentClocks=new Set();
  function retain(map,key,value,limit){
    if(map.size>=limit&&!map.has(key))map.delete(map.keys().next().value);
    map.set(key,value);
  }
  function rememberClock(key,t){
    if(/^[a-f0-9]{32}$/.test(key)&&Number.isSafeInteger(t)&&t!==0&&Math.abs(t)<=Date.now()){
      const prior=clocks.get(key)||t;
      // Positive source clocks supersede all provisional arrivals. Among
      // replays of one opaque ID on this machine keep the first arrival.
      clocks.set(key,prior>0&&t>0?Math.min(prior,t):Math.max(prior,t));
    }
  }
  for(const {snapshot:s} of packets){
    for(const [key,t] of s.eventClocks||[])rememberClock(key,t);
    // An error row can still exist after its replay-cache entry was evicted.
    for(const r of [s.root,...s.children])if(r){
      if(r.issueSignature){currentClocks.add(r.issueSignature);rememberClock(r.issueSignature,r.issueLocalTime?-r.issueEventAt:r.issueEventAt)}
      for(const [key,time,local] of r.issuePeers?.rows||[]){currentClocks.add(key);rememberClock(key,local?-time:time)}
    }
  }
  // Reconcile the complete frame before evicting history. Current rows get
  // priority in the bounded cache used on the next frame.
  for(const key of currentClocks)if(clocks.has(key)){
    const value=clocks.get(key);clocks.delete(key);clocks.set(key,value);
  }
  evidence.clocks=new Map([...clocks].slice(-4096));
  function remember(set,key,limit){
    if(typeof key!=="string"||!/^[a-f0-9]{32}$/.test(key))return;
    if(set.size>=limit&&!set.has(key))set.delete(set.values().next().value);
    set.add(key);
  }
  // An observer receiving session.deleted need not have seen the request.
  for(const {snapshot:s} of packets)for(const key of s.deletedSources||[])remember(deleted,key,4096);
  const outside=new Set(packets.flatMap(p=>p.snapshot.excludedSources||[]));
  // Silence is not a positive directory lookup. Each reporter republishes
  // its exclusions until get() explicitly confirms project membership.
  const refreshedScopes=new Set(packets.filter(p=>Array.isArray(p.snapshot.excludedSources)).map(p=>p.instance));
  const localScopes=new Map();
  for(const {snapshot:s} of packets){
    const direct=new Set((s.ancestry||[]).map(([,k])=>k));
    const verified=(s.confirmedParentKeys||[]).filter(k=>direct.has(k));
    if(s.root&&s.connection==="ready")verified.push(workKey(s.root.id));
    for(const r of s.roots||[])if(!r.unreadable&&s.connection!=="offline")verified.push(workKey(r.id));
    for(const k of verified){
      const t=s.ownerTimes?.[k];
      if(Number.isSafeInteger(t)&&t<=Date.now()&&!outside.has(k))localScopes.set(k,Math.max(localScopes.get(k)||0,t));
    }
  }
  for(const [id,x] of evidence.exclusions){
    if(refreshedScopes.has(x.instance)||deleted.has(x.key)||localScopes.get(x.key)>x.at)evidence.exclusions.delete(id);
    else outside.add(x.key);
  }
  for(const {instance,snapshot:s} of packets)for(const key of s.excludedSources||[]){
    const t=s.excludedTimes?.[key],observed=Number.isSafeInteger(t)&&t>0&&t<=Date.now()?t:s.at;
    evidence.exclusions.set(JSON.stringify([instance,key]),{instance,key,at:observed});
    if(evidence.exclusions.size>16384)return protect();
  }
  // Same-project archival is reversible. Do not persist it as a foreign project.
  const archived=new Set(packets.flatMap(p=>p.snapshot.archivedSources||[]));
  for(const k of archived)outside.add(k);
  const hidden=k=>deleted.has(k)||outside.has(k);
  // A catalogue-only update cannot erase an observed intermediate parent.
  // These hashed edges can withhold a row, never establish membership.
  const lineage=evidence.lineage??=new Map(),frame=new Map(),confirmed=new Map(),obsolete=new Map();
  const seenAt=(s,key)=>s.ownerTimes?.[key]??s.at;
  for(const {snapshot:s} of packets){
    const verified=new Set(s.confirmedParentKeys);
    const roots=new Set([s.root,...(s.roots||[])].filter(Boolean).map(r=>workKey(r.id)));
    const freshRoots=new Set(s.connection==="offline"?[]:[s.root,...(s.roots||[])]
      .filter(r=>r&&!r.unreadable).map(r=>workKey(r.id)));
    for(const [parent,key] of [...(s.ancestry||[]),
        ...[...roots].map(k=>["root",k]),
        ...s.children.filter(c=>c.parent).map(c=>[workKey(c.parent),workKey(c.id)]),
        ...(s.ambiguousSources||[]).map(k=>[null,k])]){
      if(!frame.has(key))frame.set(key,[]);
      const isRoot=parent==="root",at=isRoot&&!freshRoots.has(key)?0:seenAt(s,key);
      frame.get(key).push({parent,at,proof:isRoot||verified.has(key)&&parent?at:0,source:s});
    }
  }
  // One child can have only one parent. Withhold contradictory evidence
  // across frames until a later complete lookup replaces the disputed link.
  const moved=new Set();
  for(const [key,claims] of frame){
    const old=lineage.get(key);
    if(old)claims.push(old);
    const best=claims.reduce((a,b)=>a.proof>=b.proof?a:b);
    const row={parent:best.parent,at:best.at,proof:best.proof};
    for(const c of claims){
      row.at=Math.max(row.at,c.at);
      if(c.parent!==best.parent&&c.at>=best.proof){row.parent=null;row.proof=0}
    }
    if(row.parent){
      if(old&&row.parent!==old.parent)moved.add(key);
      if(row.proof)confirmed.set(key,row.proof);
      for(const c of claims)if(c.source&&c.parent!==row.parent){
        if(!obsolete.has(c.source))obsolete.set(c.source,new Set());
        obsolete.get(c.source).add(key);
      }
    }
    lineage.set(key,row);
    if(lineage.size>32768)return protect();
  }
  for(const [k,r] of lineage)if(!r.parent)outside.add(k);
  if(outside.size||deleted.size||moved.size||obsolete.size){
    const edges=new Map();
    for(const [key,{parent}] of lineage)if(parent){
      if(!edges.has(parent))edges.set(parent,[]);
      edges.get(parent).push(key);
    }
    const queue=[...outside,...deleted];
    // Reparenting also invalidates older paths to descendants from offline observers.
    for(const parent of moved)for(const k of edges.get(parent)||[])moved.add(k);
    for(const stale of obsolete.values())for(const parent of stale)for(const k of edges.get(parent)||[])stale.add(k);
    for(const parent of queue)for(const k of edges.get(parent)||[])if(!hidden(k)){
      outside.add(k);queue.push(k);
    }
  }
  // Discard only the superseded branch of a delayed report. Its live, but
  // now unlocated, requests cannot authorize a jump to the former root.
  if(obsolete.size)packets=packets.map(p=>{
    const s=p.snapshot,stale=obsolete.get(s);
    if(!stale)return p;
    const current=id=>!stale.has(workKey(id));
    const detached=new Set((s.waitSources||[]).filter(([,id])=>stale.has(id)).map(([k])=>k));
    for(const c of s.children)if(!current(c.id))for(const ref of c.pendingRefs||[])detached.add(ref.key);
    const keep=key=>!detached.has(key);
    const roots=(s.roots||[]).filter(r=>current(r.id)).map(r=>{
      const live=r.activeChildren?.filter(current);
      return {...r,requestKeys:r.requestKeys?.filter(keep),activeChildren:live,
        working:live?!!r.rootActive||!!live.length:r.working};
    });
    const rest=s.incompleteTree?.children.filter(k=>!stale.has(k));
    const invalid=s.root&&!current(s.root.id)?{connection:"waiting",root:null,noDispatch:false,
      workflow:null,plan:null,hint:"原会话的归属已更改。请重新选择团队会话。"}:null;
    return {...p,snapshot:{...s,...invalid,roots,children:invalid?[]:s.children.filter(r=>current(r.id)),
      incompleteTree:rest?.length&&!stale.has(s.incompleteTree.root)?{...s.incompleteTree,children:rest}:undefined,
      unlocatedKeys:s.unlocatedKeys?.filter(k=>!stale.has(k)),conflictedKeys:s.conflictedKeys?.filter(keep),
      confirmedParentKeys:s.confirmedParentKeys?.filter(k=>!stale.has(k)),
      unassignedKeys:[...(s.unassignedKeys||[]),...detached]}};
  });
  const conflicts=new Set(packets.flatMap(p=>p.snapshot.conflictedKeys||[])),owners=new Map();
  const excluded=new Set(packets.flatMap(p=>p.snapshot.excludedKeys||[]));
  for(const {snapshot:s} of packets)for(const [key,sid] of s.waitSources||[]){
    if(deleted.has(sid))remember(closed,key,8192);
    if(outside.has(sid))excluded.add(key);
  }
  // Preserve only an anonymous conflict when one source claims a foreign row.
  if(excluded.size)for(const {snapshot:s} of packets){
    for(const r of s.roots||[])for(const k of r.requestKeys||[])if(excluded.has(k))conflicts.add(k);
    for(const r of [s.root,...s.children])for(const ref of r?.pendingRefs||[])if(excluded.has(ref.key))conflicts.add(ref.key);
  }
  if(deleted.size||outside.size)packets=packets.map(p=>{
    const s=p.snapshot,live=id=>!hidden(workKey(id));
    const roots=(s.roots||[]).filter(r=>live(r.id)).map(r=>{
      if(!r.activeChildren?.length)return r;
      const activeChildren=r.activeChildren.filter(live);
      return {...r,activeChildren,working:!!r.rootActive||!!activeChildren.length};
    });
    const unlocatedKeys=s.unlocatedKeys?.filter(k=>!hidden(k));
    const owner=s.incompleteTree?.root;
    const children=owner&&!hidden(owner)?s.incompleteTree.children.filter(k=>!hidden(k)):[];
    const incompleteTree=children.length?{root:owner,children}:undefined;
    if(s.root&&!live(s.root.id))return {...p,snapshot:{...s,roots,unlocatedKeys,incompleteTree,connection:"waiting",
      root:null,children:[],noDispatch:false,workflow:null,plan:null,hint:"原会话已删除或不在本项目，请另选会话。"}};
    return {...p,snapshot:{...s,roots,unlocatedKeys,incompleteTree,children:s.children.filter(r=>live(r.id)&&(!r.parent||live(r.parent)))}};
  });
  // A complete refresh replaces this observer's own prior tree, never a
  // different observer's last known positive result during an outage.
  const refreshed=new Set(packets.filter(p=>p.snapshot.connection==="ready"&&p.snapshot.root&&!p.snapshot.partialTree)
    .map(p=>JSON.stringify([p.instance,workKey(p.snapshot.root.id)])));
  for(const [id,r] of knownPaths)if(hidden(r.key)||hidden(r.root)||moved.has(r.key)||refreshed.has(r.source))knownPaths.delete(id);
  function rememberChild(key,root,instance){
    const source=JSON.stringify([instance,root]);
    if(!hidden(key)&&!hidden(root))retain(knownPaths,source+key,{key,root,source},8192);
  }
  for(const {snapshot:s,instance} of packets)if(s.incompleteTree)
    for(const key of s.incompleteTree.children)rememberChild(key,s.incompleteTree.root,instance);
  // Absence is not a reply. Only positively closed opaque request keys can supersede
  // another observer's open row, including when the first observer has since closed.
  for(const {snapshot:s} of packets)if(Array.isArray(s.closedRequestKeys)){
    for(const key of s.closedRequestKeys)remember(closed,key,8192);
  }
  const reconcile=row=>{
    if(!Array.isArray(row?.pendingRefs))return row;
    const {pendingRefs,beforePending,...base}=row;
    const open=pendingRefs.filter(r=>r&&!closed.has(r.key)&&!conflicts.has(r.key));
    if(open.length)return {...base,visibleKeys:open.map(r=>r.key),state:open.some(r=>r.kind==="approval")?"approval":"question"};
    return {...base,state:beforePending?.state||"unknown",ended:beforePending?.ended??null};
  };
  const assigned=new Set(),unassigned=new Set(),unknownWork=new Map();
  // A verified children() path is independent evidence when get(child) was
  // unavailable. Attribute only reachable rows under the reported root.
  packets=packets.map(p=>{
    const s=p.snapshot;
    if(s.connection!=="ready"||!s.root)return p;
    const paths=new Map(),queue=[s.root],seen=new Set(),keys=new Set(),token=workKey(s.root.id);
    for(const c of s.children){
      if(!paths.has(c.parent))paths.set(c.parent,[]);
      paths.get(c.parent).push(c);
    }
    for(const c of queue)if(!seen.has(c.id)){
      seen.add(c.id);
      if(c.id!==s.root.id)rememberChild(workKey(c.id),token,p.instance);
      for(const ref of c.pendingRefs||[])if(ref?.key&&!closed.has(ref.key))keys.add(ref.key);
      for(const child of paths.get(c.id)||[])queue.push(child);
    }
    if(!keys.size)return p;
    const roots=(s.roots||[]).map(r=>r.id===s.root.id?
      {...r,requestKeys:[...new Set([...(r.requestKeys||[]),...keys])]}:r);
    return {...p,snapshot:{...s,roots}};
  });
  // A cached wait is a hint, not a new ownership claim. Resolve the key
  // against the last positive proof across observers, including offline ones.
  const history=evidence.owners??=new Map(),verifiedNow=new Map(),stamps=new Map();
  const stamp=(k,at)=>stamps.set(k,Math.max(stamps.get(k)||0,at));
  for(const {snapshot:s} of packets){
    for(const k of s.unlocatedKeys||[])unknownWork.set(k,Math.max(unknownWork.get(k)||0,s.at));
    for(const k of s.unassignedKeys||[])if(!excluded.has(k))unassigned.add(k);
    for(const k of s.conflictedKeys||[])stamp(k,s.at);
    const src=new Map(s.waitSources||[]),verified=new Set(s.confirmedParentKeys);
    for(const r of s.roots||[])for(const k of r.requestKeys||[]){
      const sid=src.get(k);
      if(sid&&!hidden(sid)&&!excluded.has(k)&&
          (verified.has(sid)&&confirmed.has(sid)||s.connection==="ready"&&s.root?.id===r.id&&sid===workKey(r.id))){
        const old=verifiedNow.get(k);
        if(old&&old.root!==workKey(r.id))conflicts.add(k);
        const at=seenAt(s,sid);
        if(!old||at>old.at)verifiedNow.set(k,{root:workKey(r.id),at});
        stamp(k,at);
      }
    }
  }
  packets=packets.map(p=>{
    const s=p.snapshot,cached=new Set(s.cachedWaitKeys),src=new Map(s.waitSources||[]);
    const roots=(s.roots||[]).map(r=>({...r,requestKeys:(r.requestKeys||[]).filter(k=>{
      if(closed.has(k))return false;
      const prev=history.get(k),fresh=verifiedNow.get(k),id=workKey(r.id);
      const proof=fresh&&fresh.at>(prev?.at||0)?fresh:prev?.verified?prev:fresh;
      if((cached.has(k)||s.connection!=="ready"||r.unreadable)&&proof&&proof.root!==id){
        if(!excluded.has(k))unassigned.add(k);
        return false;
      }
      if(!cached.has(k)&&s.connection==="ready"&&!r.unreadable)stamp(k,seenAt(s,src.get(k)));
      if(owners.has(k)&&owners.get(k)!==id)conflicts.add(k);
      owners.set(k,id);assigned.add(k);
      return true;
    })}));
    return {...p,snapshot:{...s,roots}};
  });
  for(const key of closed)history.delete(key);
  for(const k of new Set([...owners.keys(),...conflicts])){
    if(closed.has(k))continue;
    const root=owners.get(k),prev=history.get(k),fresh=verifiedNow.get(k);
    if(prev&&prev.root!==root&&!(fresh?.root===root&&fresh?.at>prev.at))conflicts.add(k);
    const at=Math.max(prev?.at||0,stamps.get(k)||0);
    if(conflicts.has(k))history.set(k,{root:null,at});
    else history.set(k,{root,at,verified:!!fresh||prev?.verified});
  }
  // A disappearing reporter cannot close a wait. Keep only opaque evidence.
  const present=new Set(packets.map(p=>p.instance)),lostRoots=new Set();
  for(const [id,w] of evidence.waits){
    if(closed.has(w.key)||deleted.has(w.sid)||deleted.has(w.root)||
       (w.disputed?assigned.has(w.key)&&!conflicts.has(w.key):
        present.has(w.instance)||hidden(w.sid)||hidden(w.root)||excluded.has(w.key)||
        assigned.has(w.key)&&!conflicts.has(w.key)&&w.root!==owners.get(w.key)))
      evidence.waits.delete(id);
    else if(w.disputed){conflicts.add(w.key);lostRoots.add(w.root)}
    else if(!assigned.has(w.key))lostRoots.add(w.root);
  }
  for(const {instance,snapshot:s} of packets){
    const src=new Map(s.waitSources||[]);
    for(const key of [...(s.conflictedKeys||[]),...(s.roots||[]).flatMap(r=>r.requestKeys||[]),...src.keys()])
      if(conflicts.has(key)&&!closed.has(key)&&!archived.has(src.get(key)))
        retain(evidence.waits,JSON.stringify([instance,key]),{instance,key,sid:src.get(key),disputed:true},32768);
    for(const key of s.unassignedKeys||[])if(!closed.has(key)&&!conflicts.has(key)&&!excluded.has(key)&&!assigned.has(key))
      retain(evidence.waits,JSON.stringify([instance,key]),{instance,key,sid:src.get(key),root:null},32768);
    for(const r of s.roots||[])for(const key of r.requestKeys||[]){
      if(closed.has(key)||conflicts.has(key)||excluded.has(key))continue;
      retain(evidence.waits,JSON.stringify([instance,key]),{instance,key,sid:src.get(key),root:workKey(r.id)},32768);
    }
  }
  const liveKeys=new Set([...assigned,...unassigned,...conflicts]);
  for(const w of evidence.waits.values())liveKeys.add(w.key);
  for(const k of history.keys())if(!liveKeys.has(k))history.delete(k);
  if(history.size>32768)return protect();
  const unresolved=[...conflicts].some(k=>!closed.has(k))||[...unassigned].some(k=>!closed.has(k)&&!assigned.has(k));
  packets=packets.map(p=>{
    const {closedRequestKeys,treeWaitKeys,treeActivity,unassignedKeys,unlocatedKeys,waitSources,deletedSources,eventClocks,conflictedKeys,excludedKeys,excludedSources,archivedSources,ancestry,ambiguousSources,confirmedParentKeys,cachedWaitKeys,ownerTimes,...s}=p.snapshot;
    const roots=(s.roots||[]).map(row=>{
      const value=reconcile(row);
      return {...value,requestKeys:(row.requestKeys||[]).filter(k=>!closed.has(k)&&!conflicts.has(k))};
    });
    const unknown=new Set(unassignedKeys);
    if(s.partialTree&&Array.isArray(treeWaitKeys)&&treeWaitKeys.length&&!treeActivity&&
      treeWaitKeys.every(k=>excluded.has(k)||closed.has(k)||(unknown.has(k)&&assigned.has(k)))){
      s.partialTree=false;
    }
    return {...p,hasActivityKeys:Array.isArray(unlocatedKeys),waitOnly:!treeActivity&&Array.isArray(treeWaitKeys)&&treeWaitKeys.length?treeWaitKeys:null,
      snapshot:{...s,root:reconcile(s.root),children:s.children.map(reconcile),roots}};
  });
  // Invalidate older activity only for this exact session. A parent's
  // pause or completion says nothing about a child's activity.
  const ended=new Map(),pausedAt=new Map();
  for(const {snapshot:s} of packets)for(const r of [s.root,...s.children,...(s.roots||[])]){
    const barrier=r&&(["scheduled","offline","idle"].includes(r.state)||uncertainState(r)||
      (r.idleSignal&&!active(r.state))||(r.state==="waiting"&&r.released));
    if(barrier&&evidenceAt(r,s.at)>(pausedAt.get(r.id)?.at||0))
      pausedAt.set(r.id,{at:evidenceAt(r,s.at),row:r});
    if(r&&terminal(r.state)&&terminalAt(r)<=Date.now()&&terminalAt(ended.get(r.id))<terminalAt(r))ended.set(r.id,r);
  }
  for(const {snapshot:s} of packets){
    const sampled=new Map([s.root,...s.children,...s.roots].filter(Boolean).map(r=>[r.id,r]));
    // Pause or observed idle separates phases. Test each candidate against
    // the current activity before applying it. A stale failure cannot lend
    // priority to a stale pause.
    const replacement=(id,r=sampled.get(id))=>{
      const barrier=pausedAt.get(id),end=ended.get(id);
      const threshold=end?.state==="failed"&&["scheduled","offline"].includes(barrier?.row.state)?
        failureBoundary(barrier.row,barrier.at):barrier?.at||0;
      if(terminalAt(end)>=threshold&&supersedes(end,r,s.at))return end;
      if(barrier?.at>evidenceAt(r,s.at))return barrier.row;
    };
    const reconcileActivity=r=>{
      if(!r||r.visibleKeys?.length||!(r.rootActive||["busy","retry"].includes(r.state)))return r;
      const barrier=pausedAt.get(r.id),winner=replacement(r.id,r);
      if(!winner)return barrier?{...r,phaseSince:Math.max(phaseAt(r,s.at),barrier.at)}:r;
      return {...r,state:winner.state,stateAt:winner===barrier?.row?barrier.at:winner.stateAt,
        phaseSince:winner.phaseSince,turnAt:winner.turnAt,
        idleSignal:winner.idleSignal,released:winner.released,ended:winner.ended??null,updated:winner.updated,
        issueStart:winner.issueStart,issueAt:winner.issueAt,
        rootActive:false,working:false};
    };
    s.root=reconcileActivity(s.root);
    s.children=s.children.map(reconcileActivity);
    s.roots=s.roots.map(row=>{
      const r=reconcileActivity(row);
      if(!row.activeChildren?.length)return r;
      const live=row.activeChildren.filter(id=>!replacement(id));
      return {...r,activeChildren:live,working:!!r.rootActive||!!live.length};
    });
  }
  const catalog=chooseRows(packets,s=>s.roots||[]);
  const requests=new Map(),working=new Set(),localWork=new Set(),localWait=new Set(),readable=new Map(),activity=new Map(),busyRoots=new Set();
  for(const {snapshot:s,owner:source} of packets)for(const r of s.roots||[]){
    if(Array.isArray(r.activeChildren)&&r.activeChildren.length){
      if(!activity.has(r.id))activity.set(r.id,new Set());
      for(const id of r.activeChildren)activity.get(r.id).add(id);
    }
    if(!r.unreadable)readable.set(r.id,r);
    if(r.rootActive||["busy","retry"].includes(r.state)||
       (r.unreadable&&r.working&&!r.activeChildren?.length))busyRoots.add(r.id);
    if(r.working||busyRoots.has(r.id)){
      working.add(r.id);
      if(source===owner&&(r.working||r.rootActive||["busy","retry"].includes(r.state)))localWork.add(r.id);
    }
    if(source===owner&&r.requestKeys?.length)localWait.add(r.id);
    let set=requests.get(r.id);
    if(!set){set=new Set();requests.set(r.id,set)}
    for(const key of r.requestKeys||[])if(!closed.has(key))set.add(key);
  }
  const main=pickMain(packets,owner,requests,working).snapshot;
  const lost=lostRoots.size>0;
  const roots=[...catalog.values()].map(({row})=>{
    const {requestKeys,activeChildren,...value}=row.unreadable&&readable.has(row.id)?readable.get(row.id):row;
    const attention=requests.get(row.id)?.size||0;
    return {...value,attention,working:working.has(row.id),
      localActivity:(attention?localWait:localWork).has(row.id)};
  }).sort((a,b)=>Number(active(b.state))-Number(active(a.state))||(b.updated||0)-(a.updated||0)||a.id.localeCompare(b.id));
  const incomplete=packets.map(p=>p.snapshot.incompleteTree).filter(Boolean);
  if(!main.root){
    const pending=incomplete.length>0||lost||unresolved||unknownWork.size>0||working.size>0;
    const latest={...main,roots,unassignedWait:unresolved,lostWait:lost,partialTree:pending,noDispatch:false};
    if(incomplete.length)latest.incompleteTree=incomplete[0];
    if(unresolved)latest.hint="有待办归属尚未确认，请回 Kilo 核对。";
    else if(lost)latest.hint="上次有待办的窗口已断开，请回 Kilo 核对。";
    return latest;
  }
  const same=packets.filter(p=>p.snapshot.root?.id===main.root.id&&p.snapshot.connection==="ready");
  const root=chooseRows(same,s=>[s.root],clocks).get(main.root.id).row;
  const entry=roots.find(r=>r.id===root.id);
  if(entry?.state==="incomplete"&&root.state==="finished"&&!entry.working&&!entry.attention)
    Object.assign(entry,{state:root.state,ended:root.ended});
  const children=chooseRows(same,s=>s.children,clocks);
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
  const pending=requests.get(root.id)||new Set(),pendingCount=pending.size;
  const identified=new Set();
  for(const {snapshot:s} of same)for(const row of [s.root,...s.children]){
    if(seen.has(row.id))for(const key of row.visibleKeys||[])identified.add(key);
  }
  // The same project can have an observer with a fresh status signal but an
  // unreadable tree. An idle reader's old terminal message does not refute it.
  const activeRows=new Set([root,...tree].filter(r=>active(r.state)).map(r=>r.id));
  if(unknownWork.size){
    for(const id of seen){
      const key=workKey(id);
      if(terminalAt(ended.get(id))>unknownWork.get(key)||pausedAt.get(id)?.at>unknownWork.get(key))unknownWork.delete(key);
    }
    for(const id of activeRows)unknownWork.delete(workKey(id));
    for(const id of working)if(id!==root.id)unknownWork.delete(workKey(id));
    for(const [id,ids] of activity)if(id!==root.id)for(const child of ids)unknownWork.delete(workKey(child));
    // A peer can establish ownership of a different tree even when its latest
    // child state is inconclusive. Only use connected rows under a verified root.
    for(const {snapshot:s} of packets)if(s.connection==="ready"&&s.root.id!==root.id){
      const further=new Map(),queue=[s.root.id],visited=new Set();
      for(const child of s.children){
        if(!further.has(child.parent))further.set(child.parent,[]);
        further.get(child.parent).push(child.id);
      }
      for(const id of queue)if(!visited.has(id)&&!seen.has(id)){
        visited.add(id);unknownWork.delete(workKey(id));
        for(const child of further.get(id)||[])queue.push(child);
      }
    }
  }
  const missingActivity=unknownWork.size>0||(busyRoots.has(root.id)&&!activeRows.has(root.id))||
    [...(activity.get(root.id)||[])].some(id=>!activeRows.has(id));
  const token=workKey(root.id),knownChildren=new Set(tree.map(c=>workKey(c.id)));
  const unseen=[...knownPaths.values()].some(r=>r.root===token&&!knownChildren.has(r.key));
  const partialTree=lost||unseen||unresolved||missingActivity||same.some(p=>p.snapshot.partialTree&&
    ((p.snapshot.unlocatedActivity===true&&!p.hasActivityKeys)||(p.snapshot.unlocatedActivity===undefined&&
    (!p.waitOnly||p.waitOnly.some(k=>!closed.has(k)&&!identified.has(k))))))||[...pending].some(key=>!identified.has(key));
  // Recompute after removing closed overlays. A raw false can mean the root was
  // waiting at capture time, even when every observer returned an empty child list.
  const noDispatch=observed && !partialTree && !pendingCount && !working.has(root.id) &&
    root.state==="finished" && tree.length===0 &&
    same.every(p=>typeof p.snapshot.noDispatch==="boolean"&&!p.snapshot.children.length);
  if(!partialTree){
    if(/^子会话列表尚未同步|^部分活动会话归属待核/.test(main.hint||""))main.hint="";
    const c=main.compatibility;
    if(c&&Array.isArray(c.invalidResponses)){
      const invalidResponses=c.invalidResponses.filter(x=>x!=="session.children.pending"&&x!=="session.ancestry");
      const clear=c.invalidResponses.length!==invalidResponses.length&&
        ![invalidResponses,c.unknownStates,c.unknownEvents,c.missingMethods].some(x=>x?.length);
      main.compatibility={...c,invalidResponses,status:clear&&c.status==="limited"?"available":c.status};
    }
  }
  const rank=s=>s.workflow?.auditStatus==="复核通过"?2:s.workflow?1:0;
  const ledger=same.map(p=>p.snapshot).sort((a,b)=>(b.workflowAt??b.at)-(a.workflowAt??a.at)||rank(a)-rank(b))[0];
  const workflow=ledger.workflow??null,plan=ledger.plan??null;
  const hint=unresolved?"有待办归属尚未确认，请回 Kilo 核对。":lost?"上次有待办的窗口已断开，请回 Kilo 核对。":unseen?"其他窗口已发现子会话，详情暂不可读。":main.hint;
  return {...main,hint,unassignedWait:unresolved,lostWait:lost,at:Math.max(...same.map(p=>p.snapshot.at)),roots,root,children:tree,noDispatch,partialTree,workflow,plan};
}
module.exports={combine};
