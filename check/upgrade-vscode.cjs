"use strict";
const vscode=require("vscode"),fs=require("node:fs/promises"),path=require("node:path");
const assert=require("node:assert/strict");
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(read,ms=65000){
  const end=Date.now()+ms;let cause;
  while(Date.now()<end){try{const v=await read();if(v)return v}catch(e){cause=e}await delay(200)}
  throw Error("No upgrade receipt before deadline: "+(cause?.message||"state unavailable"));
}
exports.run=async()=>{
  const box=process.env.TEAM_UPGRADE_BOX,version=process.env.TEAM_UPGRADE_VERSION;
  const root=vscode.workspace.workspaceFolders[0].uri.fsPath;
  const ext=vscode.extensions.getExtension("teamagent-local.teamagent-studio");
  assert.equal(ext.packageJSON.version,version);await ext.activate();
  await vscode.commands.executeCommand("teamagentStudio.open");
  const panelTab=await until(()=>vscode.window.tabGroups.all.flatMap(g=>g.tabs).find(t=>t.label.startsWith("协作舱 ·")),10000);
  const verifyVersion=process.env.TEAM_UPGRADE_CHECK_TAB==="1";
  if(verifyVersion)assert.equal(panelTab.label,"协作舱 · v"+version+" · "+vscode.workspace.workspaceFolders[0].name);
  await vscode.commands.executeCommand("workbench.view.extension.kilo-code-ActivityBar");
  await vscode.commands.executeCommand("kilo-code.SidebarProvider.focus");
  const host=require(path.join(ext.extensionPath,"host.cjs"));
  const file=path.join(box,"retained-session.json");
  let state;
  const feed=await host.openFeed(root,{onState:s=>{state=s},onWaiting(){}});
  try{
    const {id}=await until(async()=>JSON.parse(await fs.readFile(file,"utf8")));
    await until(()=>state?.connection==="ready"&&state.root?.id===id);
    assert.equal(state.root.title,"升级前保留的示例任务");
    if(typeof feed.select==="function"){feed.select(id);await until(()=>state?.watch===id&&state.root?.id===id)}
    assert.equal(await host.prepareBridge(root,path.join(ext.extensionPath,"bridge.js")),"installed");
    if(process.env.TEAM_UPGRADE_UI){
      let hook;
      if(process.env.TEAM_UPGRADE_UI==="upgrade-read"){
        hook=vscode.workspace.onDidOpenTextDocument(doc=>{
          if(!doc.isUntitled||doc.languageId!=="markdown")return;
          const md=doc.getText();
          if(md.includes("## 文件复核")&&md.includes("upgraded.csv")&&md.includes("已变更")&&md.includes(id))
            void fs.writeFile(path.join(box,"old-baseline-confirmed"),"yes");
        });
      }
      try{
        await fs.writeFile(path.join(box,"view-"+version+".ready"),"yes");
        await until(()=>fs.stat(path.join(box,"view-"+version+".done")),65000);
      }finally{hook?.dispose()}
    }
    await fs.writeFile(path.join(box,"version-"+version+".json"),JSON.stringify({version,editor:vscode.version,activated:ext.isActive,same_retained_session:id,real_view_open:true,visible_tab_version:verifyVersion?version:null,pin_protocol_supported:!!feed.select,real_kilo_feed:true}));
  }finally{await feed.close()}
};
