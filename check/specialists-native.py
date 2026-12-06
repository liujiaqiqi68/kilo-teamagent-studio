"""Exercise specialist model routes and evidence gates with real Kilo + local deterministic providers."""
import testlab
testlab.start(__file__)
from materials import local_input
import argparse
import base64
import json
import re
import secrets
import socket
import subprocess
import threading
import time
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile
import fixture
from lab import configure, make_env

ap=argparse.ArgumentParser()
ap.add_argument("--kit",required=True,type=Path)
ap.add_argument("--kilo",required=True,type=Path)
ap.add_argument("--out",required=True,type=Path)
o=ap.parse_args()
o.kilo,o.kit=map(local_input,(o.kilo,o.kit))
o.out=testlab.export_to(o.out)
box=testlab.scratch("team-specialists-")
project=box/"work";project.mkdir()
env=make_env(box)
with ZipFile(o.kit) as kit:
    assert kit.testzip() is None
    name,=[n for n in kit.namelist() if n.endswith(".vsix")]
    vsix=kit.read(name)
    assert sha256(vsix).hexdigest()+"  "+name in kit.read("SHA256SUMS.txt").decode().splitlines()
    with ZipFile(BytesIO(vsix)) as archive:
        assert archive.testzip() is None
        archive.extractall(box/"delivered")
ext=box/"delivered/extension"
version=json.loads((ext/"package.json").read_bytes())["version"]
fixture.ROUTES.update({"C":("test-review","reader"),"D":("test-strategy","planner")})
route=lambda r:"/".join(fixture.ROUTES[r])
rgb=tuple(secrets.randbelow(256) for _ in range(3))
photo=fixture.png(rgb);(project/"figure.png").write_bytes(photo)
policy_token=secrets.token_hex(13)
policy=("PIN-BEGIN\n"+("X quality requirement\n"*90)+policy_token+"\n"+("Y quality requirement\n"*48)+"PIN-END\n")
(project/"criteria.txt").write_text(policy,encoding="utf8")
after="SHARED-END-"+secrets.token_hex(9)
background="Shared constraints. "+("约束甲乙丙。" * 1800)+after
context={}
cases=("pass","revise","missing","partial","attachOK","attachMismatch","noimage")
case_pattern="("+"|".join(cases)+")"
for case in cases:
    context[case]="SPECIAL-RUN "+case+" | "+secrets.token_hex(10)+"\n"+("保留派工上下文 · QA\n"*800)+secrets.token_hex(11)
    (project/(case+"-oracle.json")).write_text(json.dumps({"rgb":bytes(rgb).hex()}),encoding="utf8")
(project/"unrelated.txt").write_text("OUT-OF-SCOPE-"+secrets.token_hex(9),encoding="utf8")
notes={}
def plan(case):
    return {"id":"special-"+case,"timeoutMs":150000,"requireDifferentReview":True,"sharedContext":background,
            "tasks":[{"id":"strategy","kind":"planning","inputs":["criteria.txt"],"prompt":"JOB-STRATEGY "+case},
                     {"id":"look","kind":"vision","inputs":["figure.png"],"prompt":"JOB-LOOK "+case},
                     {"id":"apply","kind":"implementation","dependsOn":["strategy","look"],"prompt":"JOB-APPLY "+case,
                      "checks":[{"path":case+"-result.json","pointer":"/rgb","equalsFrom":{"path":case+"-oracle.json","pointer":"/rgb"},"fresh":True}]},
                     {"id":"audit","kind":"review","dependsOn":["apply"],"prompt":"JOB-AUDIT "+case,
                      "inputs":["criteria.txt"]}]}
def write_call(tools,relative,content):
    if "write" in tools:return fixture.tool("write",filePath=str(project/relative),content=content)
    return fixture.tool("apply_patch",patchText="*** Begin Patch\n*** Add File: "+relative+"\n"+"".join("+"+line+"\n" for line in content.splitlines())+"*** End Patch")
def read(name,**extra):
    return fixture.tool("read",filePath=str(project/name),**extra)
class Scenario(fixture.Fixture):
    def reply(self,which,body):
        messages=body["messages"]
        tools={t["function"]["name"] for t in body.get("tools",[])}
        if not tools:return "Synthetic local test",[]
        # Inspect textual parts without Python repr escaping newlines.
        def text_of(content):
            if isinstance(content,str):return content
            return "\n".join(p.get("text","") for p in content or [] if isinstance(p,dict))
        users="\n".join(text_of(m["content"]) for m in messages if m["role"]=="user")
        results="\n".join(text_of(m["content"]) for m in messages if m["role"]=="tool")
        earlier=[t["function"] for m in messages for t in (m.get("tool_calls") or [])]
        names=[x["name"] for x in earlier]
        child=re.search(r"本岗工作指令\s+JOB-(STRATEGY|LOOK|APPLY|AUDIT) "+case_pattern,users)
        if not child:
            tag=re.search(r"SPECIAL-RUN "+case_pattern,users)
            if not tag or which!="A":return "Synthetic context test",[]
            case=tag[1]
            if "teamagent_status" not in names:return "",[fixture.tool("teamagent_status")]
            if not set(names)&{"write","apply_patch"}:
                loc=re.search(r"teamagent-plans/ses_[A-Za-z0-9_-]+\.json",results)
                assert loc,results[:300]
                return "",[write_call(tools,loc[0],json.dumps(plan(case),ensure_ascii=False))]
            if "teamagent_run" not in names:return "",[fixture.tool("teamagent_run")]
            return "Workflow finished.",[]
        job,case=child.groups()
        target={"STRATEGY":"D","LOOK":"B","APPLY":"A","AUDIT":"C"}[job]
        assert which==target,(which,job)
        assert context[case] in users and background in users,(job,"original or shared context incomplete")
        assert "OUT-OF-SCOPE-" not in users
        (project_name,reasoning)=fixture.ROUTES[which][1],body.get("reasoning_effort")
        assert reasoning=={"A":"max","B":"high","C":"high","D":"max"}[which],(which,reasoning)
        imgs=fixture.image_bytes(messages)
        assert not imgs or which in ("B","C")
        with self.lock:
            row=notes.setdefault(case,{}).setdefault(job,{"route":which,"model":project_name,"wire_effort":reasoning,"whole_user_and_shared":True,"original_png_on_wire":False})
            if photo in imgs:row["original_png_on_wire"]=True
        if job=="STRATEGY":
            if not names:return "",[read("criteria.txt",offset=1,limit=50)]
            if case=="partial":return "Partial outline without full source.",[]
            if len(names)==1:return "",[read("criteria.txt",offset=51,limit=300)]
            assert policy_token in results and "PIN-END" in results
            return "Verified planning constraint "+policy_token, []
        if job=="LOOK":
            if not names:return "",[read("figure.png")]
            assert photo in imgs
            import zlib
            raw=next(i for i in imgs if i==photo)
            start=raw.index(b"IDAT");size=int.from_bytes(raw[start-4:start],"big")
            rgba=zlib.decompress(raw[start+4:start+4+size])[1:4]
            return "Visual observation RGB="+rgba.hex(),[]
        if job=="APPLY":
            observed=re.search(r"Visual observation RGB=([a-f0-9]{6})",users)
            assert observed and policy_token in users
            if not names:return "",[write_call(tools,case+"-result.json",json.dumps({"rgb":observed[1],"source":"native image read"}))]
            return "Prepared result for independent review.",[]
        paths=["criteria.txt","figure.png",case+"-result.json",case+"-oracle.json"]
        if not names:return "",[read(n) for n in paths]
        assert photo in imgs, "reviewer must re-read the original image independently"
        if case=="missing":return "PASS without a structured verdict.",[]
        decision="REVISE" if case=="revise" else "PASS"
        return "TEAMAGENT_AUDIT "+json.dumps({"taskId":"audit","decision":decision,"reason":"Synthetic audit checks visual receipt and original sources.","evidence":paths+["task:apply"]}),[]
f=Scenario(project,3)
# The generic HTTP fixture creates its own seed PNG. The specialist case uses figure.png above.
f.start();configure(project,f)
cfg=json.loads((project/"kilo.json").read_bytes());cfg["snapshot"]=False
b=cfg["provider"][fixture.ROUTES["B"][0]]["models"][fixture.ROUTES["B"][1]]
c=cfg["provider"][fixture.ROUTES["C"][0]]["models"][fixture.ROUTES["C"][1]]
c["modalities"]={"input":["text","image"],"output":["text"]};c["attachment"]=True
b["variants"]={"high":{"reasoningEffort":"high"},"low":{"reasoningEffort":"low"}}
(project/"kilo.json").write_text(json.dumps(cfg),encoding="utf8")
setup=r"""const p=require('node:path');const [ext,project,lead,picture,review,planning]=process.argv.slice(1);
(async()=>{const t=require(p.join(ext,'team.cjs')),h=require(p.join(ext,'host.cjs')),e=require(p.join(ext,'effort.cjs')),picker=require(p.join(ext,'effort-picker.cjs'));
await e.saveProfile({version:1,lead,vision:picture,review,planning,effort:{lead:picker.highest(['high','max']),vision:picker.highest(['low','high']),review:'high',planning:'max'}});
const pair=require(p.join(ext,'personal.cjs')).SLOTS;
if(await t.createTeam(project,p.join(ext,'starter'),pair.lead,pair.vision,'max',pair.review)!=='added')throw Error('setup');
const state=await h.prepareBridge(project,p.join(ext,'bridge.js'));if(!['added','installed'].includes(state))throw Error(state)})().catch(e=>{console.error(e);process.exitCode=1});"""
subprocess.run(["node","-e",setup,str(ext),str(project),route("A"),route("B"),route("C"),route("D")],env=env,check=True)
def wait(fn):
    until=time.monotonic()+40
    while time.monotonic()<until:
        try:
            if value:=fn():return value
        except (OSError,ValueError):pass
        time.sleep(.1)
    raise TimeoutError("Kilo startup")
def server():
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
    base="http://127.0.0.1:"+str(port)
    with (box/"kilo.log").open("ab") as log:
        proc=subprocess.Popen([str(o.kilo),"serve","--hostname","127.0.0.1","--port",str(port)],cwd=project,env=env,stdout=log,stderr=log)
    wait(lambda:fixture.json_call(base,"/global/health",timeout=2));fixture.json_call(base,"/agent",timeout=70)
    return proc,base
proc=None;reports=[]
try:
    proc,base=server()
    ver=fixture.json_call(base,"/global/health")["version"]
    for case in cases:
        if case=="attachOK":
            proc.terminate();proc.wait(10)
            a=cfg["provider"][fixture.ROUTES["A"][0]]["models"][fixture.ROUTES["A"][1]]
            a["modalities"]={"input":["text","image"],"output":["text"]};a["attachment"]=True
            (project/"kilo.json").write_text(json.dumps(cfg),encoding="utf8")
            proc,base=server()
        if case=="noimage":
            proc.terminate();proc.wait(10)
            b["modalities"]["input"]=["text"];b["attachment"]=False
            (project/"kilo.json").write_text(json.dumps(cfg),encoding="utf8")
            proc,base=server()
        sid=fixture.json_call(base,"/session",{"title":"Specialists "+case})["id"]
        parts=[{"type":"text","text":context[case]}]
        if case.startswith("attach"):
            attached=photo if case=="attachOK" else fixture.png(tuple(255-c for c in rgb))
            parts.append({"type":"file","mime":"image/png","filename":"input.png","url":"data:image/png;base64,"+base64.b64encode(attached).decode()})
        result=fixture.json_call(base,"/session/"+sid+"/message",{"agent":"teamagent","parts":parts},timeout=170)
        assert not result["info"].get("error") and not f.errors, (result["info"].get("error"),f.errors)
        msgs=fixture.json_call(base,"/session/"+sid+"/message?limit=50")
        call=next(p for m in msgs for p in m.get("parts",[]) if p.get("type")=="tool" and p.get("tool")=="teamagent_run")
        if case=="attachMismatch":
            children=fixture.json_call(base,"/session/"+sid+"/children")
            assert not children and call["state"]["status"]=="error" and "原始附件" in call["state"].get("error",""),(case,call,children)
            reports.append({"case":case,"root_state":"rejected_attachment","actual_children":0})
            print(case,"rejected",0,flush=True);continue
        assert call["state"]["status"]=="completed",call["state"].get("error")
        receipt=json.loads(call["state"]["output"])
        rows={t["id"]:t for t in receipt["tasks"]}
        children=fixture.json_call(base,"/session/"+sid+"/children")
        expected={"pass":4,"revise":4,"missing":4,"partial":2,"noimage":1,"attachOK":4}[case]
        assert len(children)==expected,(case,len(children),receipt)
        assert {c["id"] for c in children}=={r["childId"] for r in rows.values() if r.get("childId")}
        assert receipt["context"]["sha256"]==sha256(context[case].encode()).hexdigest()
        assert (receipt["state"]=="passed")==(case in ("pass","attachOK")),(case,receipt)
        if case in ("pass","revise","missing","attachOK"):
            assert rows["look"]["inputs"][0]["complete"] and notes[case]["LOOK"]["original_png_on_wire"]
            assert notes[case]["AUDIT"]["original_png_on_wire"]
            assert rows["strategy"]["inputs"][0]["complete"]
            assert rows["audit"]["audit"]["decision"]=={"pass":"PASS","attachOK":"PASS","revise":"REVISE","missing":"UNVERIFIED"}[case],rows["audit"]
            assert json.loads((project/(case+"-result.json")).read_bytes())["rgb"]==bytes(rgb).hex()
        elif case=="partial":
            assert rows["strategy"]["state"]=="failed" and rows["apply"]["state"]=="blocked"
        else:
            assert rows["look"]["state"]=="failed" and "LOOK" not in notes[case] and rows["strategy"]["state"]=="passed"
        reports.append({"case":case,"root_state":receipt["state"],"actual_children":len(children),"context_bytes":receipt["context"]["bytes"],
                        "source_counts":rows["strategy"].get("inputs"),"audit":rows["audit"].get("audit"),"wire":notes[case]})
        print(case,receipt["state"],len(children),flush=True)
    doc={"status":"PASS","version":version,"kilo":ver,"kit_sha256":sha256(o.kit.read_bytes()).hexdigest(),"vsix_sha256":sha256(vsix).hexdigest(),
         "network":"four deterministic model endpoints on loopback","company_model_quality_measured":False,"cases":reports}
    o.out.parent.mkdir(parents=True,exist_ok=True);o.out.write_text(json.dumps(doc,ensure_ascii=False,indent=2),encoding="utf8")
    print("PASS specialists",ver,box,flush=True)
finally:
    if proc and proc.poll() is None:proc.terminate();proc.wait(12)
    f.close()
