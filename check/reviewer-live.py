"""Exercise reviewer selection in the official Kilo binary, including the actual subagent HTTP route and variant."""
import testlab
testlab.start(__file__)
from materials import local_input
import json, os, secrets, socket, subprocess, sys, time
from pathlib import Path
import fixture
from lab import make_env, configure

root=Path(__file__).resolve().parents[1]
exe=local_input(sys.argv[1]); out=testlab.export_to(Path(sys.argv[2])); ext=testlab.on_d(sys.argv[3]) if len(sys.argv)>3 else root/"extension"
box=testlab.scratch("ta-review-live-"); project=box/"work"; project.mkdir()
env=make_env(box)
env.update({"NPM_CONFIG_REGISTRY":"http://127.0.0.1:1","NPM_CONFIG_FETCH_RETRIES":"0","KILO_DISABLE_TELEMETRY":"1"})
subprocess.run(["git","init","--quiet",str(project)],env=env,check=True,capture_output=True)
fixture.ROUTES["C"]=("lab-c","judge-demo")
fx=fixture.Fixture(project,2);fx.start();configure(project,fx)
seen=[]
def reply(route,body):
    msgs=body["messages"]
    user=" ".join(str(m.get("content","")) for m in msgs if m["role"]=="user")
    already=any(m.get("tool_calls") for m in msgs)
    tools={x["function"]["name"] for x in body.get("tools",[])}
    if "REVIEW-CHILD-ON-WIRE" in user and "task" not in tools:
        seen.append((route,body["model"],body.get("reasoning_effort")))
        return "verified child response",[]
    if "RUN-THE-REVIEW" in user and "task" in tools:
        if not already:
            return "",[fixture.tool("task",description="Independent review",prompt="REVIEW-CHILD-ON-WIRE. Check the fixture.",subagent_type="teamagent-review")]
        return "verified main response",[]
    return "Fixture title",[]
fx.reply=reply
def node(code,*argv):
    return subprocess.run(["node","-e",code,*map(str,argv)],env=env,cwd=project,capture_output=True,text=True,check=True).stdout.strip()
node("require(process.argv[1]).createTeam(process.argv[2],process.argv[3],'lab-a/text-demo','lab-b/vision-demo').then(s=>{if(s!=='added')process.exitCode=1})",ext/"team.cjs",project,ext/"starter")
result=node("require(process.argv[1]).prepareBridge(process.argv[2],process.argv[3]).then(console.log)",ext/"host.cjs",project,ext/"bridge.js");assert result in ("added","installed"),result
def wait(fn):
    until=time.monotonic()+18
    while time.monotonic()<until:
        try:return fn()
        except OSError:time.sleep(.15)
    raise RuntimeError("Kilo startup did not complete")
a,b,c=["/".join(route) for route in fixture.ROUTES.values()]
profiles=[("third",{"version":1,"lead":a,"vision":b,"review":c,"effort":{"lead":"low","vision":"low","review":"high"}},c,"high"),
          ("legacy_distinct",{"version":1,"lead":a,"vision":b,"effort":{"lead":"low","vision":"high"}},b,"high"),
          ("no_consent",{"version":1,"lead":a,"vision":a,"effort":{"lead":"low","vision":"high"}},None,None),
          ("confirmed_same",{"version":1,"lead":a,"vision":b,"review":a,"reviewSameAsLead":True,"effort":{"lead":"low","vision":"low","review":"high"}},a,"high")]
rows=[];version=None
try:
    for tag,profile,expect,effort in profiles:
        node("require(process.argv[1]).saveProfile(JSON.parse(process.argv[2]))",ext/"effort.cjs",json.dumps(profile))
        with socket.socket() as sock:sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
        base="http://127.0.0.1:"+str(port)
        with (box/(tag+".log")).open("wb") as log:
            core=subprocess.Popen([str(exe),"serve","--hostname","127.0.0.1","--port",str(port)],env=env,cwd=project,stdout=log,stderr=subprocess.STDOUT)
        try:
            version=wait(lambda:fixture.json_call(base,"/global/health",timeout=2))["version"]
            agent={x["name"]:x for x in fixture.json_call(base,"/agent")}.get("teamagent-review")
            if not expect:
                assert agent is None or agent.get("disable") is True,agent
                rows.append({"case":tag,"native_reviewer_available":False});continue
            assert agent["model"]==dict(zip(("providerID","modelID"),expect.split("/",1))) and agent.get("variant")==effort,agent
            session=fixture.json_call(base,"/session",{"title":"Review routing "+tag})
            seen.clear()
            answer=fixture.json_call(base,"/session/"+session["id"]+"/message",{"agent":"teamagent","parts":[{"type":"text","text":"RUN-THE-REVIEW. Dispatch a reviewer."}]},45)
            children=fixture.json_call(base,"/session/"+session["id"]+"/children");assert len(children)==1,(tag,answer)
            messages=fixture.json_call(base,"/session/"+children[0]["id"]+"/message")
            actual=next(m["info"] for m in reversed(messages) if m["info"].get("role")=="assistant")
            assert actual["agent"]=="teamagent-review" and actual["providerID"]+"/"+actual["modelID"]==expect and actual.get("variant")==effort
            wire=next(label for label,(provider,model) in fixture.ROUTES.items() if provider+"/"+model==expect)
            assert seen==[(wire,expect.split("/",1)[1],effort)],(tag,seen)
            rows.append({"case":tag,"native_model":expect,"native_variant":effort,"wire_model_and_effort":list(seen[0]),"native_child_receipt":True})
        finally:
            core.terminate();core.wait(timeout=12)
    assert not fx.errors,fx.errors
    report={"status":"PASS","official_kilo":version,"provider":"three synthetic loopback HTTP providers","cases":rows}
    out.parent.mkdir(parents=True,exist_ok=True);out.write_text(json.dumps(report,indent=2)+"\n",encoding="utf8")
    print("reviewer routing PASS",version,flush=True)
finally:fx.close()

