// Only enabled inside the isolated upgrade fixture. Seed a single harmless, real Kilo session.
import fs from "node:fs/promises";
import path from "node:path";
export default {id:"upgrade-session-fixture",server:async({directory,client})=>{
  const marker=path.join(path.dirname(directory),"retained-session.json");
  let busy=false;
  const timer=setInterval(async()=>{
    if(busy)return;busy=true;
    try{
      if(await fs.stat(marker).catch(()=>null)){clearInterval(timer);return}
      const session=await client.session.create({body:{title:"升级前保留的示例任务"}});
      const id=session.data?.id;if(!id)return;
      const result=await client.session.prompt({path:{id},body:{agent:"teamagent",parts:[{type:"text",text:"UPGRADE-PROBE. Text reply only."}]}});
      if(result.data?.info&&!result.data.info.error)await fs.writeFile(marker,JSON.stringify({id}),{flag:"wx"});
    }finally{busy=false}
  },500);
  timer.unref?.();return {};
}};
