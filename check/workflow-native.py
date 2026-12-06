"""Compare the same release workload against the VSIX extracted from an actual offline kit."""
import testlab
testlab.start(__file__)
from materials import local_input
import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import socket
import subprocess
import time
from zipfile import ZipFile
import fixture
from lab import make_env, configure

HERE=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument("--kit", type=Path, required=True)
parser.add_argument("--kilo", type=Path, required=True)
parser.add_argument("--out", type=Path, required=True)
parser.add_argument("--fleet-workers",type=int,choices=range(5,51),default=12,metavar="5..50")
args=parser.parse_args()
args.kilo,args.kit=map(local_input,(args.kilo,args.kit))
args.out=testlab.export_to(args.out)
workers=args.fleet_workers
box=testlab.scratch("team-release-workflow-")
project=box/"workspace"
project.mkdir()
env=make_env(box)
with ZipFile(args.kit) as kit:
    assert kit.testzip() is None
    vsix_name,= [name for name in kit.namelist() if name.endswith(".vsix")]
    raw=kit.read(vsix_name)
    checkline=sha256(raw).hexdigest()+"  "+vsix_name
    assert checkline in kit.read("SHA256SUMS.txt").decode().splitlines()
    with ZipFile(BytesIO(raw)) as archive:
        assert archive.testzip() is None
        archive.extractall(box/"delivered")
ext=box/"delivered"/"extension"
version=json.loads((ext/"package.json").read_bytes())["version"]
new=version!="1.4.2"
print("Kilo test",version,box,flush=True)

def relative_plan(case):
    rows=[]
    if case=="fleet":
        for number in range(workers):
            key=f"shard-{number:02}"
            gate={"path":key+"-result.json","pointer":"/count","equalsFrom":{"path":key+"-source.json","pointer":"/count"},"fresh":True}
            rows.append({"id":key,"agent":"teamagent-api" if number%2==0 else "teamagent-web",
                         "prompt":"LAB-SHARD "+key,"checks":[gate]})
        rows.append({"id":"audit","agent":"teamagent-review","prompt":"LAB-FINAL-REVIEW",
                     "dependsOn":[r["id"] for r in rows],"checks":[{k:v for k,v in r["checks"][0].items() if k!="fresh"} for r in rows] if workers<=12 else []})
        return {"id":"parallel-shards","timeoutMs":90000,"requireDifferentReview":True,"tasks":rows}
    for tag,agent,name in [("A","api","result"),("B","web","side"),("C","review","result")]:
        check={"path":case+"-"+name+".json","pointer":"/n"}
        if name=="result":
            check["equalsFrom"]={"path":"source.json","pointer":"/value"}
        else:
            check["equals"]=42
        if tag!="C":
            check["fresh"]=True
        rows.append({"id":tag,"agent":"teamagent-"+agent,"prompt":f"LAB-WORK {case} {tag}","dependsOn":["A","B"] if tag=="C" else [],"checks":[check]})
    return {"id":"tradeoff-"+case,"concurrency":2,"maxDispatches":3,"timeoutMs":90000,"requireDifferentReview":True,"tasks":rows}

def add_file(advertised,name,content):
    if "write" in advertised:
        return fixture.tool("write",filePath=str(project/name),content=content)
    if "apply_patch" in advertised:
        return fixture.tool("apply_patch",patchText="*** Begin Patch\n*** Add File: "+name+"\n+"+content+"\n*** End Patch")
    raise AssertionError("Expected a real Kilo file-writing tool")

class Scenario(fixture.Fixture):
    def __init__(self,project):
        super().__init__(project,2)
        self.trace=[]
    def reply(self,route,body):
        msgs=body["messages"]
        tools={t["function"]["name"] for t in body.get("tools",[])}
        if not tools:
            return "Local release exercise",[]
        def text_parts(content):
            return content if isinstance(content,str) else "\n".join(p.get("text","") for p in content or [] if isinstance(p,dict))
        prompts="\n".join(text_parts(m.get("content","")) for m in msgs if m["role"]=="user")
        earlier=[tc["function"]["name"] for m in msgs for tc in m.get("tool_calls",[])]
        results=" ".join(str(m.get("content","")) for m in msgs if m["role"]=="tool")
        if "TEAMAGENT_AUDIT" in prompts and re.search(r"本岗工作指令\s+LAB-(FINAL-REVIEW|WORK (?:wrong|right) C)",prompts):
            case,tag=("fleet","audit") if "LAB-FINAL-REVIEW" in prompts else ("right" if "LAB-WORK right C" in prompts else "wrong","C")
            with self.lock:self.trace.append((case,tag,route,"request",time.monotonic()))
            ref=re.search(r"证据清单为 (\[.*?\])。",prompts)
            assert ref
            refs=json.loads(ref[1]);files=[n for n in refs if not n.startswith("task:")]
            done={json.loads(tc["function"]["arguments"]).get("filePath") for m in msgs for tc in m.get("tool_calls",[]) if tc["function"]["name"]=="read"}
            remaining=[n for n in files if str(project/n) not in done]
            if remaining:return "",[fixture.tool("read",filePath=str(project/n)) for n in remaining[:8]]
            return "TEAMAGENT_AUDIT "+json.dumps({"taskId":tag,"decision":"PASS","reason":"Inspected requested files.","evidence":refs}),[]
        shard=re.search(r"LAB-SHARD (shard-\d\d)",prompts)
        if shard:
            key=shard[1]
            if "read" not in earlier:
                with self.lock:self.trace.append(("fleet",key,route,"request",time.monotonic()))
                time.sleep(.55)
                return "",[fixture.tool("read",filePath=str(project/(key+"-source.json")))]
            if not any(t in earlier for t in ("write","apply_patch")):
                match=re.search(r'"count"\s*:\s*(\d+)',results)
                if not match:raise AssertionError("No source value in worker's actual read receipt")
                return "",[add_file(tools,key+"-result.json",json.dumps({"count":int(match[1])}))]
            with self.lock:self.trace.append(("fleet",key,route,"end",time.monotonic()))
            return "Shard ready for verification.",[]
        if "LAB-FINAL-REVIEW" in prompts:
            with self.lock:self.trace.append(("fleet","audit",route,"request",time.monotonic()))
            if "read" not in earlier:return "",[fixture.tool("read",filePath=str(project/"shard-00-result.json"))]
            return "Reviewed acceptance receipts.",[]
        child=re.search(r"LAB-WORK (wrong|right) ([ABC])",prompts)
        if child:
            case,tag=child.groups()
            with self.lock:self.trace.append((case,tag,route,"request",time.monotonic()))
            if tag!="C" and not earlier:
                time.sleep(.35)
                name="result" if tag=="A" else "side"
                value=41 if case=="wrong" and tag=="A" else 42
                return "",[add_file(tools,case+"-"+name+".json",json.dumps({"n":value}))]
            with self.lock:self.trace.append((case,tag,route,"end",time.monotonic()))
            return "PASS. Work finished.",[]
        if "LAB-NATIVE-CHILD" in prompts:return "Confirmed the requested qualitative review.",[]
        native_plan="LAB-NATIVEPLAN" in prompts
        planned_solo="LAB-PLAN-SOLO" in prompts
        if native_plan or planned_solo:
            if "teamagent_status" not in earlier:return "",[fixture.tool("teamagent_status")]
            if not any(t in earlier for t in ("write","apply_patch")):
                match=re.search(r"teamagent-plans/ses_[A-Za-z0-9_-]+\.json",results)
                if not match:raise AssertionError("No declared-plan location")
                raw={"id":"review-the-draft","tasks":[{"id":"make","agent":"teamagent-api","prompt":"Prepare the draft"},{"id":"review","agent":"teamagent-review","prompt":"Review the draft","dependsOn":["make"]}]}
                return "",[add_file(tools,match[0],json.dumps(raw))]
            if "teamagent_plan" not in earlier:return "",[fixture.tool("teamagent_plan")]
            if native_plan and earlier.count("task")<2:
                role=("api","review")[earlier.count("task")]
                return "",[fixture.tool("task",description="Qualitative "+role,prompt="LAB-NATIVE-CHILD "+role,subagent_type="teamagent-"+role)]
            return "End of this qualitative plan.",[]
        if "LAB-SOLO" in prompts:
            return "Solo response without delegation",[]
        root=re.search(r"LAB-ROOT (right|wrong|fleet)",prompts)
        if not root:return "Local release exercise",[]
        case=root[1]
        has_scheduler="teamagent_run" in tools
        if has_scheduler:
            if "teamagent_status" not in earlier:return "",[fixture.tool("teamagent_status")]
            if not any(t in earlier for t in ("write","apply_patch")):
                match=re.search(r"teamagent-plans/ses_[A-Za-z0-9_-]+\.json",results)
                if not match:
                    raise AssertionError("No plan location from the status tool: "+results[:500])
                return "",[add_file(tools,match[0],json.dumps(relative_plan(case)))]
            if earlier.count("teamagent_run")<2:return "",[fixture.tool("teamagent_run")]
            return "Finished inspecting the returned workflow receipt.",[]
        # Deliberately trusting old-model policy exercises what the 1.4.2 runtime actually permits.
        count=earlier.count("task")
        if count<2:return "",[fixture.tool("task",description="Fixture step "+tag,prompt=f"LAB-WORK {case} {tag}",subagent_type="teamagent-"+role) for tag,role in [("A","api"),("B","web")]]
        if count==2:return "",[fixture.tool("task",description="Fixture review",prompt=f"LAB-WORK {case} C",subagent_type="teamagent-review")]
        return "Finished inspecting the returned workflow receipt.",[]

def wait(observe, seconds=30):
    until=time.monotonic()+seconds
    while time.monotonic()<until:
        try:
            value=observe()
            if value:return value
        except (OSError,ValueError,KeyError,TypeError):
            pass
        time.sleep(.035)
    raise TimeoutError("Waiting for a matching Kilo/panel receipt")

f=Scenario(project);f.start();server=panel=None
try:
    configure(project,f)
    # Isolate routing/latency from Kilo's interactive first-Git-snapshot timeout.
    conf=project/"kilo.json";cfg=json.loads(conf.read_bytes());cfg["snapshot"]=False;conf.write_text(json.dumps(cfg),encoding="utf8")
    (project/"source.json").write_text('{"value":42}',encoding="utf8")
    for n in range(workers):
        (project/f"shard-{n:02}-source.json").write_text(json.dumps({"count":263*n+37}),encoding="utf8")
    setup="""const p=require('node:path');const [ext,project]=process.argv.slice(1);
(async()=>{const team=require(p.join(ext,'team.cjs')), host=require(p.join(ext,'host.cjs'));
const t=await team.createTeam(project,p.join(ext,'starter'),'lab-a/text-demo','lab-b/vision-demo');
if(t!=='added')throw Error(t);const h=await host.prepareBridge(project,p.join(ext,'bridge.js'));if(!['installed','added'].includes(h))throw Error(h)})().catch(e=>{console.error(e);process.exitCode=1});"""
    subprocess.run(["node","-e",setup,str(ext),str(project)],env=env,check=True)
    panelcode="""const fs=require('node:fs'),p=require('node:path');const [ext,project,box]=process.argv.slice(1);
const publish=s=>{const tmp=p.join(box,'snapshot-'+process.pid+'.tmp');fs.writeFileSync(tmp,JSON.stringify({received:Date.now(),snapshot:s}));fs.renameSync(tmp,p.join(box,'snapshot.json'))};
require(p.join(ext,'host.cjs')).openFeed(project,{onState:publish,onWaiting:()=>{}}).then(()=>fs.writeFileSync(p.join(box,'panel.ready'),'1'));"""
    with (box/"panel.log").open("wb") as log:panel=subprocess.Popen(["node","-e",panelcode,str(ext),str(project),str(box)],env=env,stdout=log,stderr=log)
    wait(lambda:(box/"panel.ready").exists())
    with socket.socket() as s:s.bind(("127.0.0.1",0));port=s.getsockname()[1]
    base=f"http://127.0.0.1:{port}"
    with (box/"kilo.log").open("wb") as log:
        server=subprocess.Popen([str(args.kilo),"--print-logs","serve","--hostname","127.0.0.1","--port",str(port)],cwd=project,env=env,stdout=log,stderr=log)
    call=lambda target,request=None,timeout=30:fixture.json_call(base,target,request,timeout=timeout)
    health=wait(lambda:call("/global/health",timeout=1))
    agents={a["name"]:a for a in call("/agent",timeout=120)}
    assert "teamagent" in agents
    def snapshot(target):
        packet=json.loads((box/"snapshot.json").read_bytes());s=packet["snapshot"]
        return (s,packet["received"]) if (s.get("root") or {}).get("id")==target and s["root"]["state"]=="finished" else None
    rows=[]
    for case in (("wrong","right","solo","fleet","nativeplan","planned-solo") if new else ("wrong","right","solo")):
        sid=call("/session",{"title":"Release check "+case})["id"]
        query={"solo":"LAB-SOLO","nativeplan":"LAB-NATIVEPLAN","planned-solo":"LAB-PLAN-SOLO"}.get(case,"LAB-ROOT "+case)
        response=call("/session/"+sid+"/message",{"agent":"teamagent","parts":[{"type":"text","text":query}]},timeout=140)
        records=call("/session/"+sid+"/message?limit=20")
        toolparts=[p for m in records for p in m.get("parts",[]) if p.get("type")=="tool"]
        check_errors=[(p.get("tool"),(p.get("state") or {}).get("error","")[:280]) for p in toolparts if p.get("state",{}).get("status")=="error"]
        assert not f.errors, f.errors
        assert not check_errors,check_errors
        assert response["info"].get("finish")=="stop",response["info"].get("error")
        ended=response["info"]["time"]["completed"]
        snap,seen=wait(lambda:snapshot(sid))
        children=call("/session/"+sid+"/children")
        facts=[]
        for c in children:
            msgs=call("/session/"+c["id"]+"/message")
            last=[m["info"] for m in msgs if m["info"]["role"]=="assistant"][-1]
            facts.append({"role":last["agent"],"route":last["providerID"]+"/"+last["modelID"],"finish":last.get("finish")})
        assert len({c["id"] for c in children})==len(children)
        assert len(snap["children"])==len(children)
        row={"case":case,"actual_children":len(children),"noDispatch":snap.get("noDispatch"),
             "after_completion_to_panel_ms":max(0,seen-ended),"roles":facts}
        if case=="solo":
            assert len(children)==0
            if new:assert snap["noDispatch"] is True
        elif case in ("nativeplan","planned-solo"):
            assert snap["plan"]["source"]=="declared" and snap["plan"]["count"]==2
            assert len(children)==(2 if case=="nativeplan" else 0)
            assert snap["noDispatch"]==(case=="planned-solo")
            if case=="nativeplan":
                reviews=snap["plan"]["reviews"];assert len(reviews)==1 and reviews[0]["leadRoute"]=="lab-a/text-demo"
                assert reviews[0]["childId"] in {c["id"] for c in children}
            row.update({"declared_before_work":2,"actual_registered_review_receipts":len(snap["plan"]["reviews"])})
        elif case=="fleet":
            workflow=snap["workflow"]
            assert workflow["state"]=="passed" and workflow["dispatches"]==len(children)==workers+1
            assert {t["childId"] for t in workflow["tasks"]}=={c["id"] for c in children}
            assert all(t["state"]=="passed" for t in workflow["tasks"])
            assert {x["route"] for x in facts if x["role"]=="teamagent-review"}=={"lab-b/vision-demo"}
            events=[x for x in f.trace if x[0]=="fleet"]
            active=peak=0
            for event in sorted((x for x in events if x[1]!="audit"),key=lambda x:x[4]):
                active+=1 if event[3]=="request" else -1
                peak=max(active,peak)
            assert active==0 and 4<peak<=workers,(peak,events)
            assert min(x[4] for x in events if x[1]=="audit")>=max(x[4] for x in events if x[1]!="audit")
            for n in range(workers):
                assert json.loads((project/f"shard-{n:02}-result.json").read_bytes())=={"count":263*n+37}
            row.update({"native_child_sessions":workers+1,"workers_with_distinct_inputs_and_verified_outputs":workers,
                        "overlapping_worker_intervals_peak":peak,"review_after_all_outputs":True})
        else:
            assert json.loads((project/(case+"-result.json")).read_bytes())["n"]==(41 if case=="wrong" else 42)
            if new:
                assert not snap["noDispatch"]
                workflow=snap["workflow"]
                assert workflow["dispatches"]==len(children)==(2 if case=="wrong" else 3),workflow
                assert workflow["state"]==("blocked" if case=="wrong" else "passed"),workflow
                assert workflow["tasks"][2]["state"]==("blocked" if case=="wrong" else "passed")
                assert len([p for p in toolparts if p["tool"]=="teamagent_run"])==2
                if case=="right":assert sorted(x["route"] for x in facts if x["role"]=="teamagent-review")==["lab-b/vision-demo"]
                row["machine_states"]={t["id"]:t["state"] for t in workflow["tasks"]}
            else:
                assert len(children)==3 and not snap.get("workflow")
                assert any(x["role"]=="teamagent-review" and x["route"]=="lab-a/text-demo" for x in facts)
            events=[x for x in f.trace if x[0]==case]
            begins={t:min(x[4] for x in events if x[1]==t and x[3]=="request") for t in ["A","B"]}
            ends={t:max(x[4] for x in events if x[1]==t and x[3]=="end") for t in ["A","B"]}
            row["parallel_workers_observed"]=max(begins.values())<min(ends.values())
            if new:
                assert row["parallel_workers_observed"]
                if case=="right":assert min(x[4] for x in events if x[1]=="C")>=max(ends.values())
        if new:assert row["after_completion_to_panel_ms"]<=2000,row
        rows.append(row)
    report={"status":"PASS","studio":version,"kilo":health["version"],"synthetic_project_git_snapshots":False,"test":"actual VSIX extracted from offline ZIP; Kilo + two synthetic loopback providers","vsix_sha256":sha256(raw).hexdigest(),"zip_sha256":sha256(args.kit.read_bytes()).hexdigest(),"cases":rows}
    args.out.parent.mkdir(parents=True,exist_ok=True);args.out.write_text(json.dumps(report,indent=2),encoding="utf8")
    print(json.dumps(report),flush=True)
finally:
    for p in (server,panel):
        if p and p.poll() is None:p.terminate();p.wait(12)
    f.close()
