"use strict";
const lab=require("./testlab.cjs");
lab.start(__filename);
const assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto");
const ext=path.resolve(__dirname,"../extension"),legacy=process.argv[2]&&lab.source(process.argv[2]),evidence=process.argv[3]&&lab.exportTo(process.argv[3]);
const {upgradeTeamTemplates}=require("../extension/template-upgrade.cjs");
const {reviewRoute,applyPair,savePair}=require("../extension/personal.cjs");
const {applyEfforts,saveProfile,readProfile}=require("../extension/effort.cjs");
const {chooseEffort}=require("../extension/effort-picker.cjs");
const sha=b=>crypto.createHash("sha256").update(b).digest("hex");
const files=async(dir)=>{
  const result={};
  for(const item of await fs.readdir(dir,{withFileTypes:true})){
    const p=path.join(dir,item.name);
    if(item.isDirectory()){for(const [n,s] of Object.entries(await files(p)))result[item.name+"/"+n]=s}
    else result[item.name]=sha(await fs.readFile(p));
  }
  return result;
};
async function main(){
  assert(legacy,"Provide the extension directory from a historical 1.3.1–1.5.0 VSIX");
  const box=lab.scratch("ta-rev-"),old=require(path.join(legacy,"team.cjs"));
  process.env.LOCALAPPDATA=path.join(box,"user");
  const projects=["stock","custom"].map(n=>path.join(box,n));
  for(const p of projects){await fs.mkdir(p);assert.equal(await old.createTeam(p,path.join(legacy,"starter"),"local/core","local/vision","high"),"added")}
  const [stock,custom]=projects;
  const rules=path.join(stock,".kilo/agents/teamagent.md");
  await fs.writeFile(rules,"\uFEFF"+(await fs.readFile(rules,"utf8")).replace(/\r?\n/g,"\r\n"));
  const initial=await files(stock),upgrade=await upgradeTeamTemplates(stock,path.join(ext,"starter"));
  assert.equal(upgrade.length,7);assert.equal(upgrade.filter(r=>r.status==="updated").length,6,JSON.stringify(upgrade));assert(upgrade.some(r=>r.status==="added"&&r.file.endsWith("teamagent-plan.md")));
  for(const row of upgrade){
    if(row.status==="updated"){
      assert.equal(sha(await fs.readFile(row.backup)),initial[row.file]);
      assert(row.backup.startsWith(path.join(await fs.realpath(process.env.LOCALAPPDATA),"TeamAgentStudio","template-backups")));
    }
    assert((await fs.readFile(path.join(stock,row.file),"utf8")).includes("teamagent-template: 1.6.0"));
  }
  for(const tool of ["teamagent_run","teamagent_status","teamagent_plan"])assert((await fs.readFile(rules,"utf8")).includes("  "+tool+": allow\r\n"));
  assert((await fs.readFile(path.join(stock,".kilo/agents/teamagent-review.md"),"utf8")).includes('model: "local/vision"'));
  assert.equal(await fs.stat(path.join(stock,".kilo/teamagent-studio")).catch(()=>null),null);
  const after=await files(stock);assert((await upgradeTeamTemplates(stock,path.join(ext,"starter"))).every(r=>r.status==="current"));assert.deepEqual(await files(stock),after);
  const sameOld=path.join(box,"same-old");await fs.mkdir(sameOld);
  assert.equal(await old.createTeam(sameOld,path.join(legacy,"starter"),"local/only","local/only"),"added");
  await upgradeTeamTemplates(sameOld,path.join(ext,"starter"));
  assert((await fs.readFile(path.join(sameOld,".kilo/agents/teamagent-review.md"),"utf8")).includes('model: "teamagent-profile/review"'));
  assert((await fs.readFile(path.join(sameOld,".kilo/agents/teamagent.md"),"utf8")).includes('model: "local/only"'));
  const mainFile=path.join(custom,".kilo/agents/teamagent.md"),command=path.join(custom,".kilo/commands/teamagent.md");
  await fs.writeFile(mainFile,(await fs.readFile(mainFile,"utf8")).replace("  edit: allow","  edit: ask\n  teamagent_run: deny"));
  await fs.appendFile(command,"\nMaintain our release procedure.\n");
  const customRole=path.join(custom,".kilo/agents/teamagent-local.md");await fs.writeFile(customRole,"# User role");
  const customBefore=await files(custom),report=await upgradeTeamTemplates(custom,path.join(ext,"starter"));
  assert.equal(report.filter(r=>r.status==="updated").length,4);
  assert.equal(report.filter(r=>r.status==="custom"&&r.comparison?.endsWith(".teamagent-new")&&r.newComparison).length,2);
  for(const row of report.filter(r=>r.status==="custom")){
    assert.equal(sha(await fs.readFile(path.join(custom,row.file))),customBefore[row.file]);
    assert((await fs.readFile(path.join(custom,row.comparison),"utf8")).includes("teamagent-template: 1.6.0"));
  }
  assert.equal(await fs.readFile(customRole,"utf8"),"# User role");
  const customAfter=await files(custom);assert(!(await upgradeTeamTemplates(custom,path.join(ext,"starter"))).some(r=>r.newComparison));assert.deepEqual(await files(custom),customAfter);
  const a="local/core",b="local/image",c="review/third",base={version:1,lead:a,vision:b,effort:{lead:"low",vision:"high"}};
  function cfg(){return {agent:{teamagent:{model:a},"teamagent-vision":{model:b},"teamagent-review":{model:a,variant:"max"},"teamagent-custom":{model:"other/custom",variant:"deep"}}}}
  const route=(pair,input=cfg())=>{applyPair(input,pair);if(pair)applyEfforts(input,pair);return input};
  const legacyResult=route(base).agent;assert.equal(legacyResult["teamagent-review"].model,b);assert.equal(legacyResult["teamagent-review"].variant,"high");
  const same={...base,vision:a};assert.equal(reviewRoute(same),null);assert.equal(route(same).agent["teamagent-review"].disable,true);
  assert.equal(reviewRoute({...same,review:a}),null);
  const explicit={...base,review:c,effort:{lead:"low",vision:"high",review:"deep"}};
  const reviewed=route(explicit).agent;assert.deepEqual(reviewed["teamagent-review"],{model:c,variant:"deep"});
  assert.deepEqual(reviewed["teamagent-custom"],{model:"other/custom",variant:"deep"});
  const approved={...base,review:a,reviewSameAsLead:true,effort:{lead:"low",vision:"high",review:"deep"}};
  assert.equal(route(approved).agent["teamagent-review"].model,a);assert.equal(route(approved).agent["teamagent-review"].variant,"deep");
  const cp=cfg();cp.agent["teamagent-review"].model="custom/project-review";assert.equal(route(base,cp).agent["teamagent-review"].model,"custom/project-review");
  await saveProfile(explicit);await savePair(a,b);assert.deepEqual(await readProfile(),explicit);
  await saveProfile(approved,explicit);assert.deepEqual(await readProfile(),approved);
  const catalog=[{route:a,variants:["low","high"]},{route:b,variants:["high","medium"]},{route:c,variants:["deep","high"]}];
  const picks=["三组分别选","low","medium","deep"];
  const selected=await chooseEffort(catalog,explicit,null,true,async items=>{const label=picks.shift();return items.find(x=>x.label===label)});
  assert.deepEqual(selected,{lead:"low",vision:"medium",review:"deep"});
  const result={status:"PASS",old_package:require(path.join(legacy,"package.json")).version,stock_agents_upgraded:5,stock_commands_upgraded:1,known_templates_backed_up_byte_exactly:true,second_migration_changes_zero_files:true,project_permission_and_custom_command_preserved:true,inactive_comparisons:2,explicit_same_route_needs_consent:true,legacy_distinct_vision_used:true,unconsented_same_route_disabled:true,third_review_route_and_effort:true};
  if(evidence){await fs.mkdir(path.dirname(evidence),{recursive:true});await fs.writeFile(evidence,JSON.stringify(result,null,2)+"\n")}
  console.log(JSON.stringify(result));
}
main().catch(e=>{console.error(e);process.exitCode=1});

