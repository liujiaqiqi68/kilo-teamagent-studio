"use strict";
const {strict:assert}=require("node:assert"),fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const {saveProfile,readProfile,applyEfforts}=require("../extension/effort.cjs");
const {savePair}=require("../extension/personal.cjs");
const {chooseEffort}=require("../extension/effort-picker.cjs");
const {readRows}=require("../extension/kilo-catalog.cjs");
const work=async()=>{
 process.env.LOCALAPPDATA=await fs.mkdtemp(path.join(os.tmpdir(),"teamagent-effort-regression-"));
 const a="shared/text",b="shared/image",base={version:1,lead:a,vision:b};
 const catalog=[{route:a,live:true,variants:["low","custom-fast","high"]},{route:b,live:true,variants:["low","deep"]}];
 await savePair(a,b);assert.deepEqual(await readProfile(),base);
 const picked=async(options,labels,seen=[],modelPair=base,old=base,creating=true)=>{
   let n=0;return chooseEffort(options,modelPair,old,creating,items=>{
     seen.push(items.map(i=>i.label));const label=labels[n++];if(label===null)return;
     const pick=items.find(i=>i.label===label);assert(pick,label);return pick;
   });
 };
 const shown=[];
 assert.deepEqual(await picked(catalog,["low"],shown),{lead:"low",vision:"low",review:"low"});
 assert(shown[0].includes("low")&&!shown[0].includes("high")&&!shown[0].includes("deep")&&!shown[0].includes("max"));
 assert.deepEqual(await picked(catalog,["三组分别选","custom-fast","deep","low"]),{lead:"custom-fast",vision:"deep",review:"low"});
 assert.deepEqual(await picked(catalog,["沿用岗位设置"]),{lead:null,vision:null,review:null});
 assert.deepEqual(await picked(catalog,["全队用模型默认"]),{lead:null,vision:null,review:null});
 assert.deepEqual(await picked(catalog,["三组分别选","custom-fast",null]),undefined);
 assert.deepEqual(await readProfile(),base);
 const common={...base,effort:{lead:"low",vision:"deep"}};await saveProfile(common,base);
 await assert.rejects(saveProfile({...base,effort:{}},base),e=>e.code==="PROFILE_CHANGED");
 const race=await Promise.allSettled([saveProfile({...base,effort:{lead:"high"}},common),saveProfile({...base,effort:{vision:null}},common)]);
 assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
 await saveProfile({...base,effort:{}});assert.deepEqual((await readProfile()).effort,{});
 const single={version:1,lead:a,vision:a,effort:{lead:"low",vision:"high"}};
 const cfg={agent:{teamagent:{model:a,variant:"max"},"teamagent-web":{model:a,variant:"max"},"teamagent-api":{model:a,variant:"max"},explore:{model:a,variant:"max"}}};
 applyEfforts(cfg,single);
 assert.deepEqual(Object.fromEntries(Object.entries(cfg.agent).map(([n,v])=>[n,v.variant])),{teamagent:"low","teamagent-web":"high","teamagent-api":"low",explore:"max"});
 const verbose="shared/text\r\n"+JSON.stringify({name:"本地显示名",headers:{authorization:"secret_not_for_ui"},api:{url:"https://private.invalid"},capabilities:{input:{image:false}},variants:{"low":{},hidden:{disabled:true},"custom-fast":{reasoningEffort:"low"}}},null,2)+"\r\n";
 const rows=readRows(verbose);assert.deepEqual(rows[0].variants,["low","custom-fast"]);
 assert(!JSON.stringify(rows).includes("secret_not_for_ui")&&!JSON.stringify(rows).includes("private.invalid"));
 const result={status:"PASS",previous_1_2_profile_readable:true,one_model_two_efforts:true,common_variants_intersection:true,unsupported_max_falls_back_to_model_default_for_new_team:true,cancel_at_last_step_unchanged:true,stale_window_write_rejected:true,no_network_or_secret_fields_in_picker_data:true};
 await fs.mkdir(path.join(__dirname,"../evidence"),{recursive:true});
 await fs.writeFile(path.join(__dirname,"../evidence/effort-regression.json"),JSON.stringify(result,null,2));console.log("Personal effort regression PASS");
};work().catch(e=>{console.error(e);process.exitCode=1});

