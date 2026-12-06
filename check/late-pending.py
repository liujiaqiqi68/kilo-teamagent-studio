"""Attach the real observer after native questions/permissions exist, using one authenticated disposable Kilo instance."""
import testlab
testlab.start(__file__)
from materials import local_input
import argparse,base64,concurrent.futures,json,os,secrets,socket,subprocess,sys,time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import build_opener,ProxyHandler,Request
import fixture
from lab import make_env,configure
ap=argparse.ArgumentParser();ap.add_argument("kilo",type=Path);ap.add_argument("--source",type=Path,default=Path(__file__).resolve().parents[1]);ap.add_argument("--evidence",type=Path)
o=ap.parse_args()
if o.evidence: o.evidence=testlab.export_to(o.evidence)
source=testlab.on_d(o.source);exe=local_input(o.kilo);box=testlab.scratch("teamagent-late-pending-")
print("Isolated late observer",box,flush=True)
project=box/"project";project.mkdir();panel=box/"panel";panel.mkdir()
fixture_model=fixture.Fixture(project,2);fixture_model.start();env=make_env(box)
env.update({"KILO_SERVER_PASSWORD":secrets.token_hex(24)})
base=None;native=None;pool=concurrent.futures.ThreadPoolExecutor(max_workers=2);opener=build_opener(ProxyHandler({}))
def call(route,obj=None,t=12,auth=True):
    headers={"Content-Type":"application/json"}
    if auth:headers["Authorization"]="Basic "+base64.b64encode(("kilo:"+env["KILO_SERVER_PASSWORD"]).encode()).decode()
    req=Request(base+route,data=json.dumps(obj).encode() if obj is not None else None,headers=headers)
    with opener.open(req,timeout=t) as response:return json.load(response)
def wait(fun,sec=25):
    end=time.monotonic()+sec
    while time.monotonic()<end:
        try:
            val=fun()
            if val:return val
        except (OSError,ValueError,TypeError,KeyError,IndexError):pass
        time.sleep(.08)
    raise TimeoutError(getattr(fun,"__name__","waiting"))
def observation():
    f=panel/"feed.ndjson"
    if not f.exists():return {}
    for line in reversed(f.read_bytes().decode().splitlines()):
        r=json.loads(line)
        if "state" in r:return r["state"]
    return {}
def model(route,body):
    msgs=body["messages"];users=" ".join(str(x["content"]) for x in msgs if x["role"]=="user")
    tools={x["function"]["name"] for x in body.get("tools",[])}
    calls=[c for x in msgs if x["role"]=="assistant" for c in (x.get("tool_calls") or [])]
    if not calls and "fixture-permit" in users and "write" in tools:
        return "",[fixture.tool("write",filePath=str(project/"synthetic-output.txt"),content="fixture")]
    if not calls and "fixture-question" in users and "question" in tools:
        return "",[fixture.tool("question",questions=[{"question":"Choose a synthetic answer","header":"Fixture","options":[{"label":"Proceed","description":"Continue the fixture"},{"label":"Wait","description":"Leave it pending"}],"multiple":False}])]
    return "fixture complete",[]
fixture_model.reply=model
try:
    configure(project,fixture_model)
    create="(async()=>{const s=process.argv[1],p=process.argv[2],j=require('node:path').join;await require(j(s,'extension/team.cjs')).createTeam(p,j(s,'extension/starter'),'lab-a/text-demo','lab-b/vision-demo');const r=await require(j(s,'extension/host.cjs')).prepareBridge(p,j(s,'extension/bridge.js'));if(r!=='added')throw Error(r)})().catch(e=>{console.error(e);process.exitCode=1})"
    subprocess.run(["node","-e",create,str(source),str(project)],env=env,check=True)
    role=project/".kilo/agents/teamagent.md";old=role.read_text(encoding="utf8");assert "  edit: allow" in old
    role.write_text(old.replace("  edit: allow","  edit: ask\n  question: allow"),encoding="utf8")
    user_config=Path(env["XDG_CONFIG_HOME"])/"kilo";cfg=user_config/"kilo.jsonc";x=json.loads(cfg.read_bytes());assert x["plugin"]==["./teamagent-studio/entry.mjs"]
    x["plugin"]=["./qa-delay.mjs"];cfg.write_text(json.dumps(x),encoding="utf8")
    # This fixture only delays registration of the byte-verified real observer. It never replays an earlier Kilo event.
    trigger=box/"attach.signal";seen=box/"prior-events.ndjson";started=box/"attached.signal"
    js='''import fs from "node:fs";
import {pathToFileURL} from "node:url";
const run=async ctx=>{
 let hooks=null,starting=false;
 const timer=setInterval(async()=>{
   if(hooks||starting||!fs.existsSync(TRIGGER))return;
   starting=true;try{hooks=await (await import(pathToFileURL(ENTRY).href)).default.server(ctx);fs.writeFileSync(STARTED,"yes")}catch(e){fs.writeFileSync(STARTED,String(e.message))}clearInterval(timer);
 },50);timer.unref?.();
 return {event:async m=>{
   if(hooks)return hooks.event?.(m);
   if(["permission.asked","question.asked"].includes(m.event?.type))fs.appendFileSync(SEEN,JSON.stringify(m.event.type)+"\\n");
 }};
};export default {id:"qa-delayed-teamagent-observer",server:run};'''
    for key,val in {"TRIGGER":trigger,"ENTRY":user_config/"teamagent-studio/entry.mjs","STARTED":started,"SEEN":seen}.items():js=js.replace(key,json.dumps(str(val)))
    (user_config/"qa-delay.mjs").write_text(js,encoding="utf8")
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
    base=f"http://127.0.0.1:{port}"
    with (panel/"host.log").open("wb") as log:native=subprocess.Popen(["node",str(Path(__file__).with_name("multiruntime")/"live-probe.cjs"),str(source),str(project),str(panel),str(exe),str(port)],cwd=project,env=env,stdout=log,stderr=log)
    version=wait(lambda:call("/global/health",t=2))["version"]
    try:call("/permission",auth=False);raise AssertionError("Fixture requires Kilo basic authentication")
    except HTTPError as e:assert e.code==401
    call("/agent",t=100);roots={}
    jobs={}
    for role_key,prompt in [("approval","fixture-permit"),("question","fixture-question")]:
        rid=call("/session",{"title":"Late "+role_key})["id"];roots[role_key]=rid
        jobs[role_key]=pool.submit(call,"/session/"+rid+"/message",{"agent":"teamagent","parts":[{"type":"text","text":prompt}]},70)
    permission=wait(lambda:next((r for r in call("/permission") if r["sessionID"]==roots["approval"]),None))
    question=wait(lambda:next((r for r in call("/question") if r["sessionID"]==roots["question"]),None))
    prior=wait(lambda:set(json.loads(line) for line in seen.read_text().splitlines()) if seen.exists() and len(seen.read_text().splitlines())>=2 else None)
    assert prior=={"permission.asked","question.asked"} and not observation()
    trigger.touch();wait(lambda:started.exists());assert started.read_text()=="yes",started.read_text()
    def pin(role_key):
        target=panel/"pin.json";tmp=target.with_suffix(".new");tmp.write_text(json.dumps(roots[role_key]));tmp.replace(target)
        def selected():
            snapshot=observation()
            if snapshot.get("watch")==roots[role_key] and (snapshot.get("root") or {}).get("state")==role_key:return snapshot
        return wait(selected,18)
    q=pin("question");a=pin("approval")
    for s in (q,a):
        assert {r["id"]:r["attention"] for r in s["roots"]}=={rid:1 for rid in roots.values()}
        assert s["compatibility"]["pendingCoverage"]=={"approval":"list+events","question":"list+events"}
    call("/permission/"+permission["id"]+"/reply",{"reply":"once"})
    assert not jobs["approval"].result(18)["info"].get("error")
    remain=wait(lambda:observation() if {r["id"]:r["attention"] for r in observation().get("roots",[])}=={roots["approval"]:0,roots["question"]:1} else None)
    assert len(call("/question"))==1 and not call("/permission")
    call("/question/"+question["id"]+"/reply",{"answers":[["Proceed"]]})
    assert not jobs["question"].result(18)["info"].get("error")
    wait(lambda:len(observation().get("roots",[]))==2 and all(r["attention"]==0 for r in observation()["roots"]))
    assert not call("/question") and not call("/permission")
    snapshot=observation();assert env["KILO_SERVER_PASSWORD"] not in json.dumps(snapshot)
    result={"status":"PASS","realKilo":version,"nativeUnauthenticatedStatus":401,"nativeAskedEventsBeforeObserver":sorted(prior),
      "replayedEvents":0,"restored":{"permission":1,"question":1},"afterPermissionReply":{"permission":0,"question":1},
      "afterBothReplies":{"permission":0,"question":0},"injectedTransport":snapshot["compatibility"]["pendingTransport"],"noPasswordInSnapshot":True,
      "scope":"Official Windows Kilo, real permission and question APIs, real observer deliberately attached late; only model replies and the loading delay were scripted."}
    if o.evidence:o.evidence.parent.mkdir(parents=True,exist_ok=True);o.evidence.write_text(json.dumps(result,indent=2)+"\n",encoding="utf8")
    print(json.dumps(result),flush=True)
finally:
    (panel/"stop").touch()
    if native:
        try:native.wait(12)
        except subprocess.TimeoutExpired:native.terminate();native.wait(8)
    pool.shutdown(wait=False,cancel_futures=True);fixture_model.close()
