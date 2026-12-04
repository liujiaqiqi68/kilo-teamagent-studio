"use strict";
const {version: studioVersion}=require("./package.json");
const vscode=require("vscode"),path=require("node:path"),fs=require("node:fs/promises"),crypto=require("node:crypto");
const {hasTeam,prepareBridge,openFeed}=require("./host.cjs");
const {catalogFor,createTeam}=require("./team.cjs");
const {routeOK,groupOf,SLOTS}=require("./personal.cjs");
const {saveProfile}=require("./effort.cjs");
const {prepareUserProfile,readUserProfile}=require("./profile-encoding.cjs");
const {chooseEffort,describe}=require("./effort-picker.cjs");
const {sessionDesk}=require("./session-desk.cjs");
const panels=new Map(),installing=new Map();let status;
const guid=()=>crypto.randomBytes(18).toString("base64url");
function prepare(root,base){
  if(!installing.has(root))installing.set(root,prepareBridge(root,path.join(base,"bridge.js")).finally(()=>installing.delete(root)));
  return installing.get(root);
}
const setupHints={
  starting:["连接本项目","正在等 Kilo 提供团队进度。首次启用时，请先打开 Kilo 侧栏。"],
  startup:["等 Kilo 接入","先打开 Kilo 侧栏。如果它已在运行，等当前任务结束后，点下面的按钮重载一次。"],
  "switch-wait":["正在切换会话","等待本机 Kilo 返回所选会话的最新进度。"],
  lost:["等待 Kilo 恢复","Kilo 的状态更新暂时中断，恢复后会自动继续显示。"],
  conflict:["需要核对本项目插件","项目中已有同名或链接文件。请维护者核对 .kilo/teamagent-studio 下的 view-v3.js、personal.cjs、effort.cjs 及 .kilo/plugins 中同名的转发文件。"],
  "config-full":["项目插件登记需要核对","请项目维护者检查 .kilo/plugins 的可写性和项目 Kilo 配置中的 plugin 列表。"],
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
    detail:m.source+(group==="vision"?(m.image===true?" · 配置已标注图像输入":" · 图像能力请以实测为准"):"")+(m.route===prior?" · 当前选择":""),route:m.route}));
  const showRest={label:"查看 Kilo 列出的其他可用模型"};
  const manual={label:"手动填写已有的模型标识",description:"提供商ID/模型ID"};
  const same=group==="vision"&&lead?{label:"和主控用同一个模型",description:lead,route:lead}:null;
  const selected=await vscode.window.showQuickPick([...picks,...(same?[same]:[]),...(more?[showRest]:[]),manual],{title,placeHolder:"从自己已经在 Kilo 配好的模型中选择",matchOnDescription:true,matchOnDetail:true});
  if(!selected)return;
  if(selected===showRest)return chooseRoute(options,title,group,prior,true,lead);
  if(selected.route)return selected.route;
  const raw=await vscode.window.showInputBox({title,prompt:"粘贴当前 Kilo 使用的提供商ID/模型ID。接口网址和密钥只在 Kilo 提供商里填写。",
    placeHolder:"例如 office-ai/model-name",validateInput:v=>routeOK(v.trim())&&!Object.values(SLOTS).includes(v.trim())?null:"请填写本机有效的提供商ID/模型ID"});
  return raw?.trim();
}
async function choosePair(root,old,available){
  const models=(available||await catalogFor(root)).slice();
  for(const route of new Set([old?.lead,old?.vision].filter(Boolean))){
    if(!models.some(m=>m.route===route))models.push({route,name:route.slice(route.indexOf("/")+1),provider:route.split("/")[0],source:"上次个人选择 · 本次配置清单未列出",image:null});
  }
  const lead=await chooseRoute(models,"1/2  我的主控、后端和复核模型","lead",old?.lead);if(!lead)return;
  const vision=await chooseRoute(models,"2/2  我的前端和看图模型 · 下一步选档位","vision",old?.vision,false,lead);
  if(vision)return {version:1,lead,vision};
}
function displayRoutes(snapshot,pair){
  if(!pair)return snapshot;
  const original=snapshot.routes||{},routes={};
  const agent={lead:"teamagent",api:"teamagent-api",review:"teamagent-review",web:"teamagent-web",vision:"teamagent-vision"};
  for(const [k,r] of Object.entries(original)){
    const group=groupOf(agent[k]||k.replace(/^role:/,""),r.model,original.lead?.model,original.vision?.model);
    routes[k]=group?{...r,personal:pair[group],personalEffort:pair.effort&&Object.hasOwn(pair.effort,group)?describe(pair.effort[group]):undefined}:r;
  }
  return {...snapshot,routes};
}
async function openPanel(context,choose=""){
  const folder=await pick();if(!folder){if(!localFolders().length)vscode.window.showInformationMessage("请先在 VS Code 打开一个本机项目文件夹。");return}
  const root=folder.uri.fsPath;
  if(panels.has(root)){const previous=panels.get(root);previous.panel.reveal(undefined,false);if(choose)await previous.editSettings?.(choose);return}
  const panel=vscode.window.createWebviewPanel("teamagentStudio.room",`协作舱 · v${studioVersion} · ${folder.name}`,vscode.ViewColumn.Beside,{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[]});
  const entry={panel,feed:null,closed:false,last:null,pair:null,settingUp:false};panels.set(root,entry);
  const allowed=()=>vscode.workspace.isTrusted&&!vscode.env.remoteName&&process.platform==="win32";
  const desk=sessionDesk(root,context.workspaceState,entry,allowed);
  const sendPrefs=()=>{if(!entry.closed)void panel.webview.postMessage({type:"profile",available:allowed(),pair:entry.pair})};
  entry.editSettings=kind=>changeSettings(kind);
  function deliver(msg){if(entry.closed)return;entry.last=msg;void panel.webview.postMessage(msg)}
  function hint(reason,reload=false){const [title,detail]=setupHints[reason]||setupHints["local-error"];deliver({type:"notice",reason,title,detail,reload,setup:reason==="missing"})}
  panel.onDidDispose(()=>{entry.closed=true;panels.delete(root);if(entry.feed)void entry.feed.close()});
  panel.webview.onDidReceiveMessage(msg=>{
    if(entry.closed||!msg||typeof msg!=="object")return;
    if(["pin","files","handoff"].includes(msg.type)){
      void desk.action(msg).catch(()=>{if(!entry.closed)vscode.window.showErrorMessage("本次会话操作未完成。请核对项目路径与当前会话后重试。")});
      return;
    }
    if(msg.type==="ready"){sendPrefs();if(entry.last)void panel.webview.postMessage(entry.last);return}
    if(msg.type==="setup"&&entry.last?.reason==="missing"){void changeSettings("setup");return}
    if(msg.type==="models"||msg.type==="effort"){void changeSettings(msg.type);return}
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
      const listed=new Set(available.map(m=>m.route));
      const knownPair=build&&previous&&listed.has(previous.lead)&&listed.has(previous.vision);
      const reusable=knownPair&&previous.effort!==undefined;
      const keepRoutes=knownPair||(kind==="effort"&&previous);
      const pair=keepRoutes?{...previous}:await choosePair(root,previous,available);
      if(!pair||entry.closed)return;
      if(!reusable){
        const chosen=await chooseEffort(available,pair,previous,build&&!existing,(items,options)=>vscode.window.showQuickPick(items,options));
        if(!chosen||entry.closed)return;
        pair.effort=chosen;
      }
      if(build&&!existing){
        const result=await createTeam(root,path.join(context.extensionPath,"starter"),SLOTS.lead,SLOTS.vision);
        if(result==="conflict"){deliver({type:"notice",title:"项目中已有不同的岗位定义",detail:"请项目维护者核对 .kilo/agents 和 .kilo/commands 里的 teamagent 文件。"});return}
      }
      if(JSON.stringify(previous)!==JSON.stringify(pair))await saveProfile(pair,previous);
      entry.pair=pair;sendPrefs();
      if(!entry.feed&&(build||existing))await connect();
      const conflicts=new Set();
      for(const group of ["lead","vision"]){
        const model=available.find(m=>m.route===pair[group]);
        if(model?.taskOverride&&pair.effort&&Object.hasOwn(pair.effort,group)&&pair.effort[group]!==model.taskOverride)conflicts.add(model.route+" → "+model.taskOverride);
      }
      const notice=conflicts.size?"Kilo 已为这些模型另设子代理档位（"+[...conflicts].join("，")+"）。子代理可优先使用该覆盖值，请核对 Kilo 的子代理档位设置。":"";
      const pending=vscode.window.showInformationMessage("已保存个人模型和档位。"+notice+"等正在执行的任务结束后重载窗口，再开 Teamagent 新会话。","重载窗口");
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
    if(["conflict","config-full","no-team"].includes(setup)){hint(setup==="no-team"?"missing":setup);return}
    hint("starting");
    const feed=await openFeed(root,{
      selection:desk.selection(),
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
  status.show();context.subscriptions.push(status,vscode.commands.registerCommand("teamagentStudio.open",()=>openPanel(context)),vscode.commands.registerCommand("teamagentStudio.models",()=>openPanel(context,"models")),vscode.commands.registerCommand("teamagentStudio.effort",()=>openPanel(context,"effort")));
  const prepSingle=async()=>{const all=localFolders();if(vscode.workspace.isTrusted&&!vscode.env.remoteName&&process.platform==="win32"&&all.length===1&&await hasTeam(all[0].uri.fsPath))await prepare(all[0].uri.fsPath,context.extensionPath)};
  const prep=()=>{void prepSingle().catch(()=>{})};prep();
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(prep),vscode.workspace.onDidChangeWorkspaceFolders(prep));
}
async function deactivate(){await Promise.all([...panels.values()].map(async e=>{e.closed=true;if(e.feed)await e.feed.close()}));panels.clear()}
module.exports={activate,deactivate};

