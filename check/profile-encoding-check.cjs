"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
const assert=require("node:assert/strict"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {spawn}=require("node:child_process");
const wrapper=require("../extension/profile-encoding.cjs");
const legacy=require("../extension/effort.cjs"),router=require("../extension/personal.cjs");
async function main(){
  const box=lab.scratch("profile-encoding-audit-");
  process.env.LOCALAPPDATA=box;
  const root=path.join(box,"TeamAgentStudio"),file=path.join(root,"personal-models-v1.json");
  await fs.mkdir(root);
  const profile={version:1,lead:"lab-a/custom-name",vision:"lab-b/another-name",effort:{lead:"low",vision:null}};
  const plain=Buffer.from(JSON.stringify(profile,null,2)+"\r\n");
  const original=Buffer.concat([Buffer.from([239,187,191]),plain]);
  await fs.writeFile(file,original);
  await assert.rejects(legacy.readProfile(),SyntaxError);
  function anotherWriter(){
    const code="require(process.argv[1]).prepareUserProfile().catch(e=>{console.error(e.message);process.exitCode=1})";
    const p=spawn(process.execPath,["-e",code,path.resolve(__dirname,"../extension/profile-encoding.cjs")],{env:{...process.env},stdio:"ignore",windowsHide:true});
    return new Promise((resolve,reject)=>{p.on("error",reject);p.on("exit",n=>n===0?resolve():reject(Error("Concurrent repair exited "+n)))});
  }
  await Promise.all([anotherWriter(),anotherWriter()]);
  assert.deepEqual(await fs.readFile(file),plain);
  const backups=await fs.readdir(path.join(root,"encoding-backups"));
  assert.equal(backups.length,1);
  assert.deepEqual(await fs.readFile(path.join(root,"encoding-backups",backups[0])),original);
  assert.deepEqual(await wrapper.readUserProfile(),profile);
  assert.deepEqual(await legacy.readProfile(),profile);
  assert.equal((await router.readPair()).lead,profile.lead);
  const prior=(await fs.stat(file,{bigint:true})).mtimeNs;
  await wrapper.prepareUserProfile();assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,prior);
  const invalid=Buffer.from("\ufeff{ unfinished JSON", "utf8");
  await fs.writeFile(file,invalid);await assert.rejects(wrapper.readUserProfile());assert.deepEqual(await fs.readFile(file),invalid);
  await fs.writeFile(file,Buffer.from("{}"));assert.deepEqual(await fs.readFile(file),Buffer.from("{}"));
  await fs.writeFile(path.join(lab.evidence(),"profile-encoding.json"),JSON.stringify({status:"PASS",v140_read_failed_utf8_bom:true,two_repair_processes:true,bom_only_removed:true,original_backed_up_once:true,legacy_project_plugins_read_normalized_profile:true,clean_profile_unchanged:true,invalid_file_not_overwritten:true},null,2));
  console.log("UTF-8 profile compatibility PASS");
}
main().catch(e=>{console.error(e);process.exitCode=1});
