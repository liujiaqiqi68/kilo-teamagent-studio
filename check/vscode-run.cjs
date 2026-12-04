const vscode=require("vscode"),fs=require("node:fs/promises"),path=require("node:path");
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const boardTabs=()=>vscode.window.tabGroups.all.flatMap(g=>g.tabs).filter(t=>t.label.startsWith("协作舱 · "));
async function expectBoardCount(count){
 for(let i=0;i<80;i++){
   if(boardTabs().length===count)return;
   await delay(100);
 }
 throw Error("Expected "+count+" board tabs, got "+boardTabs().length);
}
exports.run=async function(){
 const box=process.env.TEAM_TEST_BOX;
 const note=msg=>fs.appendFile(path.join(box,"editor.events"),msg+"\n");
 const ext=vscode.extensions.getExtension("teamagent-local.teamagent-studio");
 if(!ext)throw Error("Packaged extension missing");
 await ext.activate();await note("VSIX activated");
 const kilo=vscode.extensions.getExtension("kilocode.kilo-code");
 if(!kilo)throw Error("Kilo extension missing");
 await vscode.commands.executeCommand("workbench.view.extension.kilo-code-ActivityBar");
 await vscode.commands.executeCommand("kilo-code.SidebarProvider.focus");await note("Kilo sidebar focused");
 await vscode.commands.executeCommand("teamagentStudio.open");
 await vscode.commands.executeCommand("teamagentStudio.open");
 await expectBoardCount(1);
 await note("Single native panel after two command invocations");
 await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
 await expectBoardCount(0);
 await fs.writeFile(path.join(box,"editor.open"),"1");
 if(await fs.stat(path.join(box,"desk.mode")).catch(()=>false)){
   const hook=vscode.workspace.onDidOpenTextDocument(doc=>{
     const md=doc.getText();
     if(doc.isUntitled&&doc.languageId==="markdown"&&md.includes("示例交接")&&md.includes("## 文件复核"))
       void fs.writeFile(path.join(box,"actual-handoff.md"),md);
   });
   for(let i=0;i<390;i++){
     if(await fs.stat(path.join(box,"reopen-board")).catch(()=>false)){
       await fs.unlink(path.join(box,"reopen-board"));const open=boardTabs()[0];
       if(open)await vscode.window.tabGroups.close(open);
       await expectBoardCount(0);await vscode.commands.executeCommand("teamagentStudio.open");await fs.writeFile(path.join(box,"reopen-done"),"ready");
     }
     if(await fs.stat(path.join(box,"inspected")).catch(()=>false)){hook.dispose();return}
     await delay(400);
   }
   hook.dispose();throw Error("No desk inspection receipt");
 }
 for(let i=0;i<320;i++){if(await fs.stat(path.join(box,"inspected")).catch(()=>false))return;await delay(500)}
 throw Error("No visual inspection receipt");
};
