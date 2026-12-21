"use strict";
const {version: studioVersion}=require("./package.json");
const vscode=require("vscode"),path=require("node:path"),fs=require("node:fs/promises"),crypto=require("node:crypto");
const {hasTeam,prepareBridge,openFeed}=require("./host.cjs");
const {catalogFor,createTeam}=require("./team.cjs");
const {routeOK,groupOf,SLOTS,reviewRoute,planningRoute,effortFor}=require("./personal.cjs");
const {saveProfile}=require("./effort.cjs");
const {prepareUserProfile,readUserProfile}=require("./profile-encoding.cjs");
const {chooseEffort,describe,highest}=require("./effort-picker.cjs");
const {sessionDesk}=require("./session-desk.cjs");
const {desktopPet}=require("./desktop-pet.cjs");
const {identity:petIdentity,familyNames,read:readPet,dedup,recentIssues,alertWindowMs}=require("./fish-state.cjs");
const {upgradeTeamTemplates,readTeamModels}=require("./template-upgrade.cjs");
const {unregisterProject}=require("./trusted-runtime.cjs");
const disabledKey=root=>"teamagent.disabled."+crypto.createHash("sha256").update(path.resolve(root).toLowerCase()).digest("hex");
const panels=new Map(),installing=new Map();let status;
const guid=()=>crypto.randomBytes(18).toString("base64url");
function prepare(root,base){
  if(!installing.has(root)){
    const pending=prepareBridge(root,path.join(base,"bridge.js")).then(async status=>{
      if(status==="added"||status==="installed"){
        try{
          const rows=await upgradeTeamTemplates(root,path.join(base,"starter"));
          const changed=rows.filter(r=>r.status==="updated").length,custom=rows.filter(r=>r.newComparison).length;
          if(changed||custom)void vscode.window.showInformationMessage("团队模板已更新 "+changed+" 项。自定义文件旁新增 "+custom+" 份 .teamagent-new 对照稿。");
        }catch{void vscode.window.showWarningMessage("岗位模板升级未完成。请检查项目岗位、命令和当前用户模板备份目录的写入权限，再打开协作舱。")}
      }
      return status;
    });
    installing.set(root,pending.finally(()=>installing.delete(root)));
  }
  return installing.get(root);
}
const setupHints={
  starting:["连接本项目","正在等 Kilo 提供团队进度。首次启用时，请先打开 Kilo 侧栏。"],
  startup:["等 Kilo 接入","先打开 Kilo 侧栏。如果它已在运行，等当前任务结束后，点下面的按钮重载一次。"],
  "switch-wait":["正在切换会话","等待本机 Kilo 返回所选会话的最新进度。"],
  lost:["等待 Kilo 恢复","Kilo 的状态更新暂时中断，恢复后会自动继续显示。"],
  conflict:["需要核对项目旧插件","检测到自定义或无法核实的 TeamAgent 项目注册。扩展已暂停接入。请项目维护者核对旧配置和 .kilo/plugins，再重新打开协作舱。"],
  "runtime-conflict":["需要核对本机插件","用户级 TeamAgent 安装目录存在不同内容、链接或与工作区重叠。请核对 Kilo 用户配置的 plugin 项及 teamagent-studio 目录，恢复已安装 VSIX 的内容后再打开协作舱。"],
  "config-full":["需要核对用户插件目录","请检查 Kilo 用户配置目录的写入权限。"],
  denied:["无法登记状态插件","当前项目或本机临时目录无法写入，请检查该项目的文件权限。"],
  trust:["等待工作区信任","请在 VS Code 中核对当前工作区的信任状态。"],
  missing:["这份项目还没有团队","点「配置团队」，从自己的 Kilo 选择模型和思考档位。下次打开就能直接派单。"],
  remote:["请在本机工作区打开","此版本适用于本机 Windows 上的 VS Code 和 Kilo。"],
  "local-error":["等待本机看板连接","本地连接暂时遇到问题，打开当前项目后可重新点击协作舱。"]
};
function localFolders(){return (vscode.workspace.workspaceFolders||[]).filter(x=>x.uri.scheme==="file")}
async function pick(){
  const all=localFolders(), active=vscode.window.activeTextEditor?.document.uri;
  const from=active&&vscode.workspace.getWorkspaceFolder(active);
  if(from?.uri.scheme==="file"&&await hasTeam(from.uri.fsPath))return from;
  if(all.length===1)return all[0];
  const teams=(await Promise.all(all.map(async f=>await hasTeam(f.uri.fsPath)?f:null))).filter(Boolean);
  if(teams.length===1)return teams[0];
  const choice=await vscode.window.showQuickPick((teams.length?teams:all).map(f=>({label:f.name,description:f.uri.fsPath,folder:f})),{placeHolder:"选择要查看的项目"});return choice?.folder
}
async function availableModels(root){
  const kilo=vscode.extensions.getExtension("kilocode.kilo-code");
  const exe=kilo&&path.join(kilo.extensionPath,"bin","kilo.exe");
  return vscode.window.withProgress({location:vscode.ProgressLocation.Window,title:"读取本机 Kilo 的模型和档位…"},()=>catalogFor(root,exe));
}
async function chooseRoute(options,title,group,prior,showAll=false,lead=null){
  const sorted=options.slice().sort((a,b)=>Number(b.route===prior)-Number(a.route===prior)||
    (group==="vision"?Number(b.image===true)-Number(a.image===true):0));
  const configured=sorted.filter(m=>m.source!=="Kilo 可用模型"||m.route===prior);
  const more=!showAll&&configured.length>0&&configured.length<sorted.length;
  const picks=(more?configured:sorted).map(m=>({label:m.name,description:m.provider+" · "+m.route,
    detail:m.source+(group==="vision"?(m.image===true?" · 配置已标注图像输入":" · 图像能力请以实测为准"):"")+(m.context?" · 上下文 "+m.context:"")+(m.output?" · 输出上限 "+m.output:"")+(m.route===prior?" · 当前选择":""),route:m.route}));
  const showRest={label:"查看 Kilo 列出的其他可用模型"};
  const manual={label:"手动填写已有的模型标识",description:"提供商ID/模型ID"};
  const same=group==="vision"&&lead?{label:"和主控用同一个模型",description:lead,route:lead}:null;
  const selected=await vscode.window.showQuickPick([...picks,...(same?[same]:[]),...(more?[showRest]:[]),manual],{title,placeHolder:"从自己已经在 Kilo 配好的模型中选择",matchOnDescription:true,matchOnDetail:true});
  if(!selected)return;
  if(selected===showRest)return chooseRoute(options,title,group,prior,true,lead);
  if(selected.route)return selected.route;
  const raw=await vscode.window.showInputBox({title,prompt:"粘贴当前 Kilo 使用的提供商ID/模型ID。接口网址和密钥只在 Kilo 提供商里填写。",
    placeHolder:"例如 office-ai/model-name",validateInput:v=>group==="review"&&v.trim()===lead?"该路由与主控相同，请返回选择「复核明确使用主控模型」并确认":routeOK(v.trim())&&!Object.values(SLOTS).includes(v.trim())?null:"请填写本机有效的提供商ID/模型ID"});
  return raw?.trim();
}
async function choosePair(root,old,available){
  const models=(available||await catalogFor(root)).slice();
  for(const route of new Set([old?.lead,old?.vision,old?.review].filter(Boolean))){
    if(!models.some(m=>m.route===route))models.push({route,name:route.slice(route.indexOf("/")+1),provider:route.split("/")[0],source:"上次个人选择 · 本次配置清单未列出",image:null});
  }
  const lead=await chooseRoute(models,"1/3  我的主控和后端模型","lead",old?.lead);if(!lead)return;
  const vision=await chooseRoute(models,"2/3  我的前端和看图模型","vision",old?.vision,false,lead);if(!vision)return;
  const pair={version:1,lead,vision,...(old?.planning?{planning:old.planning}:{})},choices=[];
  if(old?.review&&old.review!==lead)choices.push({label:"保留当前复核模型",description:old.review,route:old.review});
  choices.push({label:vision===lead?"仅使用项目已有的独立复核模型":"自动选择独立复核模型",description:vision===lead?"项目也没有独立路由时停用复核，可在下一项选择其他模型":"优先项目独立复核路由，否则使用看图模型 "+vision,automatic:true},
    {label:"为复核另选模型",description:"从本机 Kilo 选择第三个提供商或模型",pick:true},
    {label:"复核明确使用主控模型",description:lead+" · 同模型独立复核",route:lead});
  const review=await vscode.window.showQuickPick(choices,{title:"3/3  我的复核模型",placeHolder:"为验收岗位选择模型，再选择各组档位"});
  if(!review)return;
  if(!review.automatic){
    pair.review=review.pick?await chooseRoute(models.filter(m=>m.route!==lead),"选择独立复核模型","review",old?.review,false,lead):review.route;
    if(!pair.review)return;
    if(pair.review===lead){
      const confirm={label:"确认同模型复核",description:lead+" · 独立会话，共用同一模型"};
      const accepted=await vscode.window.showQuickPick([{label:"取消，本次不修改"},confirm],{title:"再次确认复核使用主控模型",placeHolder:"结果将标记为同模型复核。确认后才可保存。"});
      if(accepted!==confirm)return;
      pair.reviewSameAsLead=true;
    }
  }
  return pair;
}
function displayRoutes(snapshot,pair){
  if(!pair)return snapshot;
  const original=snapshot.routes||{},routes={};
  const agent={lead:"teamagent",api:"teamagent-api",review:"teamagent-review",web:"teamagent-web",vision:"teamagent-vision"};
  for(const [k,r] of Object.entries(original)){
    const group=groupOf(agent[k]||k.replace(/^role:/,""),r.model,original.lead?.model,original.vision?.model);
    const model=group==="review"?reviewRoute(pair,r.model,original.lead?.model,original.vision?.model):group==="planning"?planningRoute(pair,r.model,original.lead?.model):pair[group];
    const effort=effortFor(group,pair,model,r.variant,original.lead?.variant);
    routes[k]=group?{...r,personal:model,personalEffort:effort===undefined?undefined:describe(effort),...(group==="review"?{reviewSameModel:model===pair.lead,reviewDisabled:!model}:{})}:r;
  }
  return {...snapshot,routes};
}
async function openPanel(context,choose=""){
  const folder=await pick();if(!folder){if(!localFolders().length)vscode.window.showInformationMessage("请先在 VS Code 打开一个本机项目文件夹。");return}
  const root=folder.uri.fsPath;
  if(context.workspaceState.get(disabledKey(root))){
    const choice=await vscode.window.showInformationMessage("本项目已停用协作舱集成。","在本项目重新启用");
    if(choice!=="在本项目重新启用"||!vscode.workspace.isTrusted||vscode.env.remoteName)return;
    await context.workspaceState.update(disabledKey(root),undefined);
  }
  if(panels.has(root)){const previous=panels.get(root);previous.panel.reveal(undefined,false);if(choose)await previous.editSettings?.(choose);return}
  const panel=vscode.window.createWebviewPanel("teamagentStudio.room",`协作舱 · v${studioVersion} · ${folder.name}`,vscode.ViewColumn.Beside,{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[]});
  const entry={panel,feed:null,closed:false,last:null,pair:null,settingUp:false};panels.set(root,entry);
  const allowed=()=>vscode.workspace.isTrusted&&!vscode.env.remoteName&&process.platform==="win32";
  const desk=sessionDesk(root,context.workspaceState,entry,allowed);
  const fishKey=disabledKey(root)+".deskPet";
  const seenPrefix=fishKey+".seen.";
  function originalKey(notice){return seenPrefix+crypto.createHash("sha256").update(notice).digest("hex");}
  function acknowledgedKey(notice,binding=false){
    // SDK events and assistant turns belong to the reporting session within
    // this workspace. Keep display/click tokens scoped to the visible root.
    if(notice?.startsWith("[")){
      const fields=JSON.parse(notice);
      if(fields.length===5&&fields[1]==="member"&&
         (binding&&fields[3]==="turn"||fields[3]==="sdk"&&/^[a-f0-9]{32}$/.test(fields[4])))
        return originalKey(JSON.stringify(fields.slice(1)));
    }
    return originalKey(notice);
  }
  // Different observations use separate immutable keys. Concurrent acknowledgements
  // can arrive in either order. Only the opaque event hash and its time are stored.
  const observations=new Map(),clockPrefix=seenPrefix+"clock.";
  const turnTimes=new Map(),turnPrefix=seenPrefix+"turn.";
  function clockOf(key,through=0,sourceThrough=0){
    const current=context.workspaceState.get(key),memo=turnTimes.get(key);
    return {through:Math.max(current?.through||0,memo?.through||0,through),
      sourceThrough:Math.max(current?.sourceThrough||0,memo?.sourceThrough||0,sourceThrough)};
  }
  async function recordTurn(key,at,source){
    const value=clockOf(key,at,source);
    await context.workspaceState.update(turnPrefix+key.slice(seenPrefix.length)+"."+at+"."+source,true);
    turnTimes.set(key,clockOf(key,value.through,value.sourceThrough));
    await context.workspaceState.update(key,turnTimes.get(key));
  }
  async function rememberArrival(key,at){
    if(!Number.isSafeInteger(at)||at<=0||at>=(observations.get(key)||Infinity))return;
    await context.workspaceState.update(clockPrefix+key.slice(seenPrefix.length)+"."+at,true);
    observations.set(key,Math.min(observations.get(key)||Infinity,at));
  }
  function removeExpiredAcks(clocksOnly=false){
    if(typeof context.workspaceState.keys!=="function")return;
    for(const key of context.workspaceState.keys())
      if(key.startsWith(clockPrefix)){
        const [id,t]=key.slice(clockPrefix.length).split("."),at=Number(t),event=seenPrefix+id;
        if(Number.isSafeInteger(at)&&at>0&&at<(observations.get(event)||Infinity))observations.set(event,at);
      }else if(key.startsWith(turnPrefix)){
        const [id,at,source]=key.slice(turnPrefix.length).split("."),turn=seenPrefix+id;
        if(Number.isSafeInteger(+at)&&Number.isSafeInteger(+source))turnTimes.set(turn,clockOf(turn,+at,+source));
      }else if(!clocksOnly&&key.startsWith(seenPrefix)){
        const until=context.workspaceState.get(key,0);
        if(typeof until==="number"&&until<Date.now())savePet(key,undefined);
      }
  }
  removeExpiredAcks();
  let fishEnabled=false,fishStarting=false,fishQuiet=context.workspaceState.get(fishKey+".quiet",false)===true,restorePet=true;
  function fishNotice(){if(!entry.closed)void panel.webview.postMessage({type:"fish-desktop",enabled:fishEnabled,busy:fishStarting,allowed:allowed(),quiet:fishQuiet});}
  function savePet(k,v){void Promise.resolve(context.workspaceState.update(k,v)).catch(()=>{});}
  function applyQuiet(v){fishQuiet=v===true;pet.setQuiet(fishQuiet);savePet(fishKey+".quiet",fishQuiet);fishNotice();}
  const pet=desktopPet(context.extensionPath,{
    position(){return context.globalState.get("teamagent.petPosition",null);},
    savePosition(point){void Promise.resolve(context.globalState.update("teamagent.petPosition",point)).catch(()=>{});},
    state(enabled,starting){fishEnabled=enabled;fishStarting=starting;fishNotice();if(enabled)savePet(fishKey,true);},
    command(verb,navigation){if(entry.closed||!allowed())return;
      if(verb==="hide"){savePet(fishKey,false);pet.close();return;}
      if(verb==="quiet"||verb==="normal"){applyQuiet(verb==="quiet");return;}
      if(verb==="open"||verb==="show"){panel.reveal(undefined,false);if(navigation)void panel.webview.postMessage({type:"fish-show-record",navigation});}
    },
    failure(reason){savePet(fishKey,false);if(entry.closed||reason==="closed")return;
      void vscode.window.showInformationMessage(reason==="busy"?"另一窗口的主代理桌宠已在桌面。先在那一只的右键菜单收起，再从这里显示。":"桌宠启动未完成。你可以继续在协作舱查看主代理；内网电脑可请 IT 核对本地程序运行策略。");}
  });
  entry.pet=pet;pet.setQuiet(fishQuiet);
  const sendPrefs=()=>{
    const pair=entry.pair,routes=entry.last?.snapshot?.routes;
    const model=pair&&reviewRoute(pair,routes?.review?.model,routes?.lead?.model,routes?.vision?.model);
    const planner=pair&&planningRoute(pair,routes?.["role:teamagent-plan"]?.model,routes?.lead?.model);
    const preference=pair&&effortFor("planning",pair,planner,routes?.["role:teamagent-plan"]?.variant,routes?.lead?.variant);
    const planEffort=preference===undefined?routes?.["role:teamagent-plan"]?.variant||undefined:preference;
    if(!entry.closed){
      if(entry.last?.type==="status"){
        entry.last={...entry.last,snapshot:displayRoutes(entry.last.snapshot,pair)};
        void panel.webview.postMessage(entry.last);
      }
      void panel.webview.postMessage({type:"profile",available:allowed(),pair:pair?{...pair,planningEffective:planner,planningEffortEffective:planEffort,reviewEffective:model,reviewSameRoute:model===pair.lead,reviewEffortEffective:effortFor("review",pair,model)}:null});
    }
  };
  entry.editSettings=kind=>changeSettings(kind);
  let lastPetReceipt=0,pickingCharacter=false,pinTurn=0;
  function portraitKey(route){return crypto.createHash("sha256").update(route).digest("hex");}
  function selectedModel(snapshot){
    const selection=desk.selection(),root=snapshot?.root,route=root?.model;
    if(snapshot?.mode!=="live"||snapshot.connection!=="ready"||snapshot.watch!==selection||
       !root?.id||(selection&&root.id!==selection)||!petIdentity(route).canBind)return null;
    const token=portraitKey(route);
    return {root:root.id,route,token,key:"teamagent.portrait.v1."+token};
  }
  // Keep merged signatures through brief switches to a different session or
  // approval state, within the same bounded window as a visible notification.
  const mergedByNotice=new Map();
  // A 1.8.0 acknowledgement identified an exact assistant turn and timestamp.
  // Adopt it for only one signature. Never mute a second ID by timestamp alone.
  const legacyBindings=new Map();
  function adoptLegacy(root,row){
    if(!root||!row?.issueTurn||!row.issueEventAt||!/^[a-f0-9]{32}$/.test(row.issueSignature||""))return;
    const old=JSON.stringify([root,"member",row.id,"turn",row.issueTurn,row.issueEventAt]);
    if(context.workspaceState.get(acknowledgedKey(old))!==true)return;
    const binding=acknowledgedKey("legacy-180/"+old);
    const claimed=context.workspaceState.get(binding)||legacyBindings.get(binding);
    if(claimed&&claimed!==row.issueSignature)return;
    if(!claimed){
      // With multiple previously unseen candidates there is no unique owner.
      const multiple=row.tiedIssues?.some(r=>r.issueSignature!==row.issueSignature&&
        r.issueTurn===row.issueTurn&&r.issueEventAt===row.issueEventAt);
      const value=multiple?"ambiguous":row.issueSignature;
      if(legacyBindings.size>=1024)legacyBindings.delete(legacyBindings.keys().next().value);
      legacyBindings.set(binding,value);savePet(binding,value);
      if(value==="ambiguous")return false;
    }
    const event=acknowledgedKey(JSON.stringify([root,"member",row.id,"sdk",row.issueSignature]));
    // Two windows can provisionally claim the same legacy slot. A pointer
    // back to the surviving choice cannot turn both into permanent reads.
    if(!context.workspaceState.get(event))savePet(event,{legacy:binding,turn:acknowledgedKey(JSON.stringify([root,"member",row.id,"turn",row.issueTurn]),true)});
    return true;
  }
  function addReadReceipts(s){
    const now=Date.now();
    for(const [key,memo] of mergedByNotice)if(memo.until<=now)mergedByNotice.delete(key);
    // A second observer can correct an arrival even without a new notification.
    let scanned=false;
    function correct(key,receipt,at){
      if(receipt&&typeof receipt==="object"&&!receipt.legacy){
        if(!scanned){removeExpiredAcks(true);scanned=true}
        at=Math.min(observations.get(key)||Infinity,receipt.at||Infinity,at||Infinity);
        const write=rememberArrival(key,at);if(write)void Promise.resolve(write).catch(()=>{});
      }
      if(receipt&&typeof receipt==="object"&&!receipt.legacy&&Number.isSafeInteger(at)&&at>0&&
          (!receipt.at||at<receipt.at)){
        const corrected={...receipt,at};
        savePet(key,corrected);return corrected;
      }
      return receipt;
    }
    function isRead(e,member){
      const key=acknowledgedKey(e.key),value=context.workspaceState.get(key,0);
      if(e.stableTurn&&e.signature&&adoptLegacy(s.root?.id,member))return true;
      if(e.signature){
        const event=acknowledgedKey(e.eventKey);
        const eventReceipt=correct(event,context.workspaceState.get(event),e.eventAt);
        if(eventReceipt?.merged||eventReceipt?.bound)return true;
        if(eventReceipt?.legacy&&context.workspaceState.get(eventReceipt.legacy)===e.signature)return true;
      }
      if(value===true||typeof value==="number"&&value>Date.now())return true;
      if(!e.stableTurn)return !!e.eventAt&&(e.signature?!!value?.at:value?.at===e.eventAt);
      if(!scanned){removeExpiredAcks(true);scanned=true}
      const turnKey=acknowledgedKey(e.turnKey),prior=clockOf(turnKey);
      if(e.signature&&e.eventAt&&member?.issueLocalTime===false&&prior?.sourceThrough>e.eventAt)return true;
      if(prior?.through>0&&(!e.eventAt||(!e.signature&&e.eventAt<=prior.through)))return true;
      // A session.error can be observed before an assistant message exists. Adopt its read
      // receipt once, using the bridge's correlated event or (after an observer restart) the
      // same parent/user + an error timestamp contained in this assistant's actual interval.
      const slot=e.eventKey?acknowledgedKey(e.eventKey):e.owner&&context.workspaceState.get(acknowledgedKey(e.owner));
      if(typeof slot!=="string"||!slot.startsWith(seenPrefix))return false;
      const receipt=context.workspaceState.get(slot);
      if(!receipt?.at||(receipt.bound&&receipt.bound!==turnKey))return false;
      if(e.eventKey?(!e.signature&&receipt.at!==e.eventAt):!(e.started>0&&e.started<=receipt.at&&e.ended>=receipt.at))return false;
      if(!receipt.bound)savePet(slot,{at:receipt.at,bound:e.signature?acknowledgedKey(e.turnKey,true):turnKey});
      void recordTurn(turnKey,receipt.at,receipt.sourceAt||0).catch(()=>{});
      if(e.eventKey)savePet(key,true);
      return true;
    }
    function preferUnread(row){
      if(!s.root||!row||!["failed","incomplete"].includes(row.state))return row;
      const frame={connection:s.connection,at:s.at,root:{id:s.root.id,state:"waiting"}};
      let independent;
      for(const fields of [row,...(row.tiedIssues||[])]){
        const candidate={...row,...fields};
        const issue=recentIssues(frame,[candidate],true)[0];
        if(candidate.state==="failed"&&candidate.issueLocalTime&&issue?.signature&&(issue.stableTurn||candidate.failureTurn)){
          const event=acknowledgedKey(issue.eventKey);
          const prior=correct(event,context.workspaceState.get(event),issue.eventAt);
          const bound=prior?.bound||prior?.turn;
          const turn=issue.stableTurn?candidate.issueTurn:candidate.failureTurn;
          const slot=issue.turnKey||JSON.stringify([s.root.id,"member",candidate.id,"turn",turn]);
          // A replay may land inside the next assistant's failure interval.
          // Its acknowledgement belongs to the original turn only.
          if(bound?bound!==acknowledgedKey(slot,true):
             prior&&(!prior.at||(issue.started&&prior.at<issue.started)||(issue.stableTurn&&issue.ended&&prior.at>issue.ended))){
            independent={...candidate,issueTurn:turn,issueSignature:"",issueEventAt:0,issueAt:candidate.ended||candidate.issueStart,
              issueLocalTime:false,tiedIssues:[],mergedIssues:[]};
            continue;
          }
        }
        if(issue&&!isRead(issue,candidate))return candidate;
      }
      if(independent)return independent;
      const fallback=row.assistantFailure;
      if(fallback){
        const issue=recentIssues(frame,[fallback],true)[0];
        if(issue&&!isRead(issue,fallback))return fallback;
      }
      if(row.state==="incomplete"&&row.stopAt&&row.issueLocalTime&&row.issueSignature){
        const key=acknowledgedKey(JSON.stringify([s.root.id,"member",row.id,"sdk",row.issueSignature]));
        const ack=correct(key,context.workspaceState.get(key),row.issueEventAt);
        if(ack?.at&&ack.at<=row.stopAt)return {...row,state:"finished",ended:row.stopAt,
          issueAt:0,issueEventAt:0,issueSignature:"",issuePeers:null,tiedIssues:[],mergedIssues:[]};
      }
      return row;
    }
    s={...s,root:preferUnread(s.root),children:(s.children||[]).map(preferUnread)};
    const members=dedup(s),issues=recentIssues(s,members,true);
    const notices={};
    const byID=new Map([s.root,...members].filter(Boolean).map(r=>[r.id,r]));
    for(const e of issues)if(e.signature&&e.type==="member"){
      const previous=mergedByNotice.get(e.eventKey);
      const grouped=new Set(previous?.grouped),through=new Map(previous?.through);
      const turns=new Map(previous?.turns),arrivals=new Map(previous?.arrivals);
      const source=byID.get(e.id);
      for(const sig of source?.mergedIssues||[])if((grouped.size<256||grouped.has(sig))&&sig!==e.signature&&/^[a-f0-9]{32}$/.test(sig)){
        grouped.add(sig);
        const at=source.mergedTimes?.[sig];
        if(Number.isSafeInteger(at)&&at>0)arrivals.set(sig,Math.min(arrivals.get(sig)||Infinity,at));
      }
      for(const r of source?.tiedIssues||[])if((grouped.has(r.issueSignature)||r.issueSignature===e.signature)&&
         Number.isSafeInteger(r.issueEventAt)){
        arrivals.set(r.issueSignature,Math.min(arrivals.get(r.issueSignature)||Infinity,r.issueEventAt));
        if(!/^msg_[\w-]{1,120}$/.test(r.issueTurn||""))continue;
        const key=acknowledgedKey(JSON.stringify([s.root.id,e.type,e.id,"turn",r.issueTurn]));
        turns.set(r.issueSignature,acknowledgedKey(JSON.stringify([s.root.id,e.type,e.id,"turn",r.issueTurn]),true));
        if(r.issueLocalTime!==false)continue;
        if(through.size<256||through.has(key))through.set(key,Math.max(through.get(key)||0,r.issueEventAt));
      }
      if(grouped.size){
        if(mergedByNotice.size>=1024&&!mergedByNotice.has(e.eventKey))mergedByNotice.delete(mergedByNotice.keys().next().value);
        mergedByNotice.set(e.eventKey,{grouped,through,turns,arrivals,until:e.stamp+alertWindowMs});
        // Presentation identity is separate from the persistent per-error key.
        notices[e.key]=portraitKey(JSON.stringify([e.key,[...grouped].sort(),[...through].sort(),[...turns].sort()]));
      }
    }
    const petSeen=issues.filter(e=>isRead(e,byID.get(e.id))).map(e=>e.key);
    for(const e of issues)if(e.signature&&petSeen.includes(e.key)){
      // A stale observer can arrive after the visible alert was acknowledged.
      // Only fold strictly older siblings. Unseen ties remain independent.
      const source=byID.get(e.id),ties=new Set((source?.tiedIssues||[]).map(r=>r.issueSignature));
      for(const sig of source?.mergedIssues||[])if(sig!==e.signature&&!ties.has(sig)&&/^[a-f0-9]{32}$/.test(sig)){
        const key=acknowledgedKey(JSON.stringify([s.root.id,e.type,e.id,"sdk",sig]));
        const at=source.mergedTimes?.[sig]||0;
        if(!correct(key,context.workspaceState.get(key),at))savePet(key,{merged:true,at,turn:e.stableTurn?acknowledgedKey(e.turnKey,true):""});
      }
      mergedByNotice.delete(e.eventKey);
    }
    return {...s,petSeen,notices};
  }
  async function acknowledge(request){
    const s=entry.last?.snapshot,selection=desk.selection();
    if(!allowed()||s?.mode!=="live"||s.connection!=="ready"||s.watch!==selection||!s.root?.id||
       s.root.id!==request.root||(selection&&s.root.id!==selection)||Date.now()-lastPetReceipt>=18000)return;
    const visible=readPet(s,dedup(s));
    if(visible.kind!=="issue"||!visible.notice||request.notice!==visible.notice)return;
    removeExpiredAcks();
    // Separate keys also let simultaneous editor windows acknowledge different records safely.
    // A late journal completion may arrive long past the transient notification window.
    // Persist a content-free receipt for an acknowledged real turn. Legacy time-only receipts expire.
    const item=recentIssues(s,dedup(s)).find(x=>(s.notices?.[x.key]||x.key)===visible.notice);
    if(!item)return;
    const key=acknowledgedKey(item.key);
    const acknowledgedRow=item.type==="member"&&[s.root,...dedup(s)].find(r=>r.id===item.id);
    const sourceAt=acknowledgedRow?.issueLocalTime===false?item.eventAt:0;
    // Acknowledge only siblings actually merged into this notification. A new
    // signature with the same timestamp must still be able to notify the user.
    if(item.signature&&item.type==="member"){
      const memo=mergedByNotice.get(item.eventKey);
      for(const [turn,at] of memo?.through||[]){
        await recordTurn(turn,at,at);
      }
      for(const sig of [...(memo?.grouped||[])]){
        const other=acknowledgedKey(JSON.stringify([s.root.id,item.type,item.id,"sdk",sig]));
        const existing=context.workspaceState.get(other);
        const at=memo.arrivals.get(sig)||0;
        await rememberArrival(other,at);
        if(!existing||existing.legacy)await context.workspaceState.update(other,{merged:true,at,turn:memo.turns.get(sig)||""});
        else if(at&&typeof existing==="object"&&(!existing.at||at<existing.at))
          await context.workspaceState.update(other,{...existing,at});
      }
      mergedByNotice.delete(item.eventKey);
    }
    if(item.signature)await rememberArrival(acknowledgedKey(item.eventKey),item.eventAt);
    if(item.stableTurn){
      const turnKey=acknowledgedKey(item.turnKey);
      await recordTurn(turnKey,item.eventAt||item.stamp,sourceAt);
      if(item.eventKey)await context.workspaceState.update(key,true);
      if(item.signature)await context.workspaceState.update(acknowledgedKey(item.eventKey),{at:item.eventAt,bound:acknowledgedKey(item.turnKey,true),sourceAt});
    }else if(item.eventKey){
      await context.workspaceState.update(key,{at:item.eventAt,bound:"",sourceAt});
      if(item.owner)await context.workspaceState.update(acknowledgedKey(item.owner),key);
    }else await context.workspaceState.update(key,Date.now()+alertWindowMs+5000);
    const latest=entry.last?.snapshot;
    if(entry.closed||!allowed()||latest?.mode!=="live"||latest.connection!=="ready"||latest.root?.id!==s.root.id||
       latest.watch!==desk.selection()||Date.now()-lastPetReceipt>=18000)return;
    entry.last={...entry.last,snapshot:addReadReceipts(latest)};
    pet.accept(entry.last,desk.selection(),lastPetReceipt);
    void panel.webview.postMessage(entry.last);
  }
  function deliver(msg){
    if(entry.closed)return;
    if(msg.type==="status"){
      const owner=selectedModel(msg.snapshot);
      msg={...msg,snapshot:{...addReadReceipts(msg.snapshot),petOwner:owner?.token,petCharacter:owner?context.globalState.get(owner.key):undefined}};
    }
    lastPetReceipt=Date.now();entry.last=msg;pet.accept(msg,desk.selection());void panel.webview.postMessage(msg);
  }
  async function chooseCharacter(request){
    const owner=selectedModel(entry.last?.snapshot);
    if(!allowed()||pickingCharacter||!owner||Date.now()-lastPetReceipt>=18000||request.root!==owner.root||request.owner!==owner.token)return;
    pickingCharacter=true;
    try{
      const choices=[{label:"自动匹配",index:0},...familyNames.slice(1).map((label,i)=>({label,index:i+1}))];
      const selected=await vscode.window.showQuickPick(choices,{title:"为 "+petIdentity(owner.route).name+" 选择桌宠角色",placeHolder:"只改变本机显示的角色"});
      const latest=selectedModel(entry.last?.snapshot);
      if(!selected||entry.closed||!allowed()||latest?.root!==owner.root||latest.route!==owner.route||Date.now()-lastPetReceipt>=18000)return;
      const override=selected.index||undefined;
      await context.globalState.update(owner.key,override);
      const active=selectedModel(entry.last?.snapshot);
      if(entry.closed||!allowed()||active?.root!==owner.root||active.route!==owner.route||Date.now()-lastPetReceipt>=18000)return;
      entry.last={...entry.last,snapshot:{...entry.last.snapshot,petCharacter:override}};
      const character=petIdentity(owner.route,override);
      pet.remap(owner.root,owner.route,override);
      void panel.webview.postMessage({type:"fish-character",root:owner.root,owner:owner.token,index:character.index});
    }finally{pickingCharacter=false;}
  }
  function hint(reason,reload=false){const [title,detail]=setupHints[reason]||setupHints["local-error"];deliver({type:"notice",reason,title,detail,reload,setup:reason==="missing"})}
  let clearBoardOnReveal=false;
  panel.onDidChangeViewState?.(()=>{
    if(entry.closed)return;
    if(!panel.visible){
      clearBoardOnReveal=true;
      entry.feed?.observeBoard?.("");
    }else if(clearBoardOnReveal){
      clearBoardOnReveal=false;
      void panel.webview.postMessage({type:"swarm-dismiss"});
    }
  });
  panel.onDidDispose(()=>{entry.closed=true;pet.dispose();panels.delete(root);if(entry.feed)void entry.feed.close()});
  panel.webview.onDidReceiveMessage(msg=>{
    if(entry.closed||!msg||typeof msg!=="object")return;
    if(msg.type==="swarm-watch"){
      if(msg.id==="")entry.feed?.observeBoard?.("");
      else if(allowed()&&panel.visible&&msg.id===entry.last?.snapshot?.root?.id&&typeof msg.ticket==="string"&&/^[a-f0-9-]{36}$/.test(msg.ticket))
        entry.feed?.observeBoard?.(msg.id,msg.ticket);
      return;
    }
    if(msg.type==="fish-perform"&&allowed()&&["jump","wave","dance"].includes(msg.action)){pet.perform(msg.action);return;}
    if(msg.type==="fish-acknowledge"){
      void acknowledge(msg).catch(()=>{if(!entry.closed)vscode.window.showWarningMessage("这条提醒未能收起，请重试。");});
      return;
    }
    if(msg.type==="fish-character-pick"){
      void chooseCharacter(msg).catch(()=>{if(!entry.closed)vscode.window.showWarningMessage("这次角色选择未能保存，可以再选一次。");});
      return;
    }
    if(msg.type==="fish-toggle"&&allowed()){
      if(pet.isOn()){savePet(fishKey,false);pet.close();}else pet.start();
      return;
    }
    if(msg.type==="fish-quiet"&&allowed()&&typeof msg.value==="boolean"){applyQuiet(msg.value);return;}
    if(["pin","files","handoff","decision"].includes(msg.type)){
      const switching=msg.type==="pin"&&allowed()&&entry.feed&&typeof msg.id==="string"&&
        (msg.id===""||/^ses_[A-Za-z0-9_-]{8,120}$/.test(msg.id))&&msg.id!==desk.selection();
      const attempt=switching?++pinTurn:0;
      if(switching)pet.switching();
      void desk.action(msg).catch(()=>{
        if(entry.closed)return;
        if(attempt&&attempt===pinTurn){
          const selection=desk.selection(),last=entry.last,s=last?.snapshot;
          const fresh=allowed()&&last?.type==="status"&&s?.mode==="live"&&s.watch===selection&&
            (!selection||!s.root||s.root.id===selection)&&["ready","waiting"].includes(s.connection)&&Date.now()-lastPetReceipt<18000;
          pet.accept(fresh?last:{type:"notice",reason:"lost"},selection,lastPetReceipt);
          void panel.webview.postMessage({type:"fish-pin-resolved",requested:msg.id,selection,snapshot:fresh?s:null});
        }
        vscode.window.showErrorMessage("本次会话操作未完成。请核对项目路径与当前会话后重试。");
      });
      return;
    }
    if(msg.type==="ready"){sendPrefs();fishNotice();if(restorePet){restorePet=false;if(allowed()&&context.workspaceState.get(fishKey,false)===true)pet.start();}if(entry.last)void panel.webview.postMessage(entry.last);return}
    if(msg.type==="setup"&&entry.last?.reason==="missing"){void changeSettings("setup");return}
    if(["models","effort","planning"].includes(msg.type)){void changeSettings(msg.type);return}
    if(msg.type==="reload"&&entry.last?.type==="notice"&&entry.last.reload===true)void vscode.commands.executeCommand("workbench.action.reloadWindow");
  });
  try{
    const templ=await fs.readFile(path.join(context.extensionPath,"board.html"),"utf8");
    if(entry.closed)return;
    panel.webview.html=templ.replaceAll("__SCRIPT_NONCE__",guid());
    if(allowed()){
      try{entry.pair=await readUserProfile()}
      catch{void vscode.window.showWarningMessage("个人模型配置暂不可读。请检查本机 TeamAgentStudio 下的 personal-models-v1.json 的格式与文件权限。")}
    }
    sendPrefs();
    await connect();if(choose)await changeSettings(choose);
  }catch{if(!entry.closed)hint("denied")}
  async function changeSettings(kind){
    const build=kind==="setup";
    if(entry.closed||entry.settingUp||!allowed())return;
    entry.settingUp=true;
    try{
      const existing=await hasTeam(root);
      const previous=await readUserProfile();
      const available=await availableModels(root);
      if(entry.closed)return;
      if(kind==="planning"&&previous){
        const defaults={label:"沿用项目规划设置",description:"项目指定的规划模型与档位优先，其余沿用主控"},choose={label:"给规划单独选模型",description:previous.planning||"从本人 Kilo 配置中选择"};
        const choice=await vscode.window.showQuickPick([defaults,choose],{title:"规划岗位模型"});
        if(!choice)return;
        const next={...previous,effort:{...previous.effort}};
        if(choice===defaults){delete next.planning;delete next.effort.planning}
        else{
          const route=await chooseRoute(available,"选择擅长规划的模型","planning",previous.planning);if(!route)return;
          next.planning=route;
          if(previous.planning!==route || !Object.hasOwn(next.effort,"planning")){const m=available.find(m=>m.route===route);next.effort.planning=highest(m?.variants,m?.variantLevels)}
        }
        if(entry.closed)return;
        await saveProfile(next,previous);entry.pair=next;sendPrefs();
        void vscode.window.showInformationMessage("已保存规划岗位。待当前任务结束后重载窗口，新会话生效。");return;
      }
      const listed=new Set(available.map(m=>m.route));
      const knownPair=build&&previous&&listed.has(previous.lead)&&listed.has(previous.vision)&&(!previous.review||listed.has(previous.review));
      const reusable=knownPair&&previous.effort!==undefined;
      const keepRoutes=knownPair||(kind==="effort"&&previous);
      const pair=keepRoutes?{...previous}:await choosePair(root,previous,available);
      if(!pair||entry.closed)return;
      const projectModels=existing?await readTeamModels(root):{};
      const reviewModel=reviewRoute(pair,projectModels.review,projectModels.lead,projectModels.vision);
      if(!reusable){
        const chosen=await chooseEffort(available,pair,previous,build&&!existing,(items,options)=>vscode.window.showQuickPick(items,options),reviewModel);
        if(!chosen||entry.closed)return;
        pair.effort=chosen;
      }
      if(build&&!existing){
        const result=await createTeam(root,path.join(context.extensionPath,"starter"),SLOTS.lead,SLOTS.vision,"max",SLOTS.review);
        if(result==="conflict"){deliver({type:"notice",title:"项目中已有不同的岗位定义",detail:"请项目维护者核对 .kilo/agents 和 .kilo/commands 里的 teamagent 文件。"});return}
      }
      if(JSON.stringify(previous)!==JSON.stringify(pair))await saveProfile(pair,previous);
      entry.pair=pair;sendPrefs();
      if(!entry.feed&&(build||existing))await connect();
      const conflicts=new Set();
      for(const group of ["lead","vision","review"]){
        const route=group==="review"?reviewModel:pair[group],effort=effortFor(group,pair,route);
        const model=available.find(m=>m.route===route);
        if(model?.taskOverride&&effort!==undefined&&effort!==model.taskOverride)conflicts.add(model.route+" → "+model.taskOverride);
      }
      const notice=conflicts.size?"Kilo 已为这些模型另设子代理档位（"+[...conflicts].join("，")+"）。子代理可优先使用该覆盖值，请核对 Kilo 的子代理档位设置。":"";
      const reviewNotice=!reviewModel?"尚未配置独立复核模型，复核已停用。":reviewModel===pair.lead?"已确认复核与主控使用同一模型。":"";
      const pending=vscode.window.showInformationMessage("已保存个人模型和档位。"+reviewNotice+notice+"等正在执行的任务结束后重载窗口，再开 Teamagent 新会话。","重载窗口");
      void pending.then(v=>{if(v==="重载窗口")void vscode.commands.executeCommand("workbench.action.reloadWindow")});
    }catch(e){if(!entry.closed)vscode.window.showErrorMessage(e.code==="PROFILE_CHANGED"?"另一窗口刚更新了个人选择，请重新打开设置核对最新值。":"本机模型或档位设置未能完成。请检查项目和当前 Windows 用户目录的写入权限。")}
    finally{entry.settingUp=false}
  }
  async function connect(){
    if(entry.closed)return;
    if(!vscode.workspace.isTrusted){hint("trust");return}
    if(vscode.env.remoteName||process.platform!=="win32"){hint("remote");return}
    const setup=await prepare(root,context.extensionPath);
    if(entry.closed)return;
    if(["conflict","runtime-conflict","config-full","no-team"].includes(setup)){hint(setup==="no-team"?"missing":setup);return}
    hint("starting");
    const feed=await openFeed(root,{
      selection:desk.selection(),
      onBoard:(id,page,ticket)=>{
        if(!entry.closed&&allowed()&&panel.visible&&entry.last?.snapshot?.root?.id===id)
          void panel.webview.postMessage({type:"swarm-page",id,page,ticket});
      },
      onState:s=>{desk.observe(s);deliver({type:"status",snapshot:{...displayRoutes(s,entry.pair),fileCount:s.root?desk.count(s.root.id):0}})},
      onWaiting:r=>{desk.observe(null);hint(r,r==="startup")}
    });
    if(entry.closed)await feed.close();else entry.feed=feed;
  }
}
function activate(context){
  if(vscode.workspace.isTrusted&&!vscode.env.remoteName&&process.platform==="win32")void prepareUserProfile().catch(()=>{});
  status=vscode.window.createStatusBarItem("teamagentStudio.open",vscode.StatusBarAlignment.Left,110);
  status.text="$(organization) 协作舱";status.name="TeamAgent 协作舱";status.tooltip="打开本项目的 TeamAgent 协作舱";status.command="teamagentStudio.open";
  status.show();context.subscriptions.push(status,vscode.commands.registerCommand("teamagentStudio.planning",()=>openPanel(context,"planning")),vscode.commands.registerCommand("teamagentStudio.open",()=>openPanel(context)),vscode.commands.registerCommand("teamagentStudio.models",()=>openPanel(context,"models")),vscode.commands.registerCommand("teamagentStudio.effort",()=>openPanel(context,"effort")));
  context.subscriptions.push(vscode.commands.registerCommand("teamagentStudio.disableProject",async()=>{
    if(!vscode.workspace.isTrusted||vscode.env.remoteName)return;
    const folder=await pick();if(!folder)return;
    const root=folder.uri.fsPath;
    if(await vscode.window.showWarningMessage("停止本项目的 TeamAgent 集成。当前运行的 Kilo 任务可先结束，再重载窗口。",{modal:true},"停用本项目")!=="停用本项目")return;
    await context.workspaceState.update(disabledKey(root),true);
    if(installing.has(root))await installing.get(root).catch(()=>{});
    try {
      await unregisterProject(root);
      panels.get(root)?.panel.dispose();
      void vscode.window.showInformationMessage("已撤销本项目登记。等当前任务结束后重载 VS Code。");
    }catch{
      void vscode.window.showErrorMessage("项目已停用自动登记，撤销旧入口未完成。请核对当前用户的 Kilo 配置。");
    }
  }));
  const prepSingle=async()=>{const all=localFolders();if(vscode.workspace.isTrusted&&!vscode.env.remoteName&&process.platform==="win32"&&all.length===1&&!context.workspaceState.get(disabledKey(all[0].uri.fsPath))&&await hasTeam(all[0].uri.fsPath))await prepare(all[0].uri.fsPath,context.extensionPath)};
  const prep=()=>{void prepSingle().catch(()=>{})};prep();
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(prep),vscode.workspace.onDidChangeWorkspaceFolders(prep));
}
async function deactivate(){await Promise.all([...panels.values()].map(async e=>{e.closed=true;e.pet?.dispose();if(e.feed)await e.feed.close()}));panels.clear()}
module.exports={activate,deactivate};

