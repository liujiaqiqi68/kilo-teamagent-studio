// Offline test only. A normal prompt is sent once, to the test-only Kilo project.
import { promises as fs } from "node:fs";
import path from "node:path";
export default {id:"synthetic-teamagent-qa-driver",server:async({client,directory})=>{
 let fired=false;const box=path.dirname(directory);
 await fs.writeFile(path.join(box,"driver.ready"),"1");
 const timer=setInterval(async()=>{
  if(fired||!await fs.stat(path.join(box,"start.job")).catch(()=>false))return;
  fired=true;clearInterval(timer);
  try{
   if(await fs.stat(path.join(box,"desk.mode")).catch(()=>false)){
     const second=await client.session.create({body:{title:"归档 · 示例交接"}});
     const reply=await client.session.prompt({path:{id:second.data.id},body:{agent:"teamagent",parts:[{type:"text",text:"DESK-SECOND, text reply only."}]}});
     if(!reply.data||reply.data.info.error)throw Error("second root");
   }
   const s=await client.session.create({body:{title:"示例站点 · 页面与接口联调"}});
   if(!s.data?.id)throw Error("create");
   const a=await client.session.prompt({path:{id:s.data.id},body:{agent:"teamagent",parts:[{type:"text",text:"TEAM-ROOT. Dispatch synthetic jobs and collect evidence."}]}});
   const ok=a.data?.parts?.some(p=>p.type==="text"&&p.text.includes("TEAM-FINISHED AUDIT-OK"));
   await fs.writeFile(path.join(box,"driver.done"),ok?"ok":"failed");
  }catch{await fs.writeFile(path.join(box,"driver.done"),"failed")}
 },400);timer.unref?.();return {};
}};
