"""A real Kilo server, a byte-preserved 1.3.1 workspace, two teams and an actual permission pause."""
import testlab
testlab.start(__file__)
from materials import local_input
import concurrent.futures, hashlib, json, os, secrets, socket, subprocess, sys, time, zipfile
from pathlib import Path
import fixture
from lab import make_env, configure

root = Path(__file__).resolve().parents[1]
exe, old_vsix = map(local_input, sys.argv[1:3])
box = testlab.scratch("teamagent-desk-roots-")
print("Synthetic roots test", box, flush=True)
project = box/"demo"; project.mkdir()
env = make_env(box)
fx = fixture.Fixture(project, 2); fx.start(); configure(project, fx)
rolefile=project/".kilo/agents/teamagent-web.md"
config=project/"kilo.json"
cfg=json.loads(config.read_bytes()); cfg["$schema"]="https://app.kilo.ai/config.json"
config.write_text(json.dumps(cfg),encoding="utf8")
original_config=config.read_bytes()
subprocess.run(["node","-e","require(process.argv[1]).createTeam(process.argv[2],process.argv[3],'lab-a/text-demo','lab-b/vision-demo').then(x=>{if(x!=='added')process.exitCode=1})",str(root/"extension/team.cjs"),str(project),str(root/"extension/starter")],env=env,check=True)
rolefile.write_bytes(rolefile.read_bytes().replace(b"  edit: allow", b"  edit: ask"))
legacy=project/".kilo/teamagent-studio"; legacy.mkdir()
with zipfile.ZipFile(old_vsix) as z:
    assert json.loads(z.read("extension/package.json"))["version"]=="1.3.1"
    for name,source in (("view.js","bridge.js"),("personal.cjs","personal.cjs"),("effort.cjs","effort.cjs")):
        (legacy/name).write_bytes(z.read("extension/"+source))
older_files={p:p.read_bytes() for p in legacy.iterdir()}
prior_reg=project/"kilo.jsonc"
prior_reg.write_text(json.dumps({"$schema":"https://app.kilo.ai/config.json","plugin":["./.kilo/teamagent-studio/"+f.name for f in older_files]},indent=2),encoding="utf8")
older_files[prior_reg]=prior_reg.read_bytes()
def model(route,body):
    messages=body["messages"]
    prompts=" ".join(str(m["content"]) for m in messages if m["role"]=="user")
    calls=[c for m in messages if m["role"]=="assistant" for c in m.get("tool_calls",[]) or []]
    tools={t["function"]["name"] for t in body.get("tools",[])}
    if "JOB-B-WORKER" in prompts and "write" in tools and not calls:
        return "",[fixture.tool("write",filePath=str(project/"report-b.txt"),content="Checked B")]
    if "JOB-A-WORKER" in prompts or "JOB-B-WORKER" in prompts:
        return "Fixture child completed",[]
    for tag,role in (("A","review"),("B","web")):
        if "JOB-"+tag+"-ROOT" in prompts and "task" in tools and not calls:
            return "",[fixture.tool("task",description="Worker "+tag,prompt="JOB-"+tag+"-WORKER. Do the scoped task.",subagent_type="teamagent-"+role)]
    return "Fixture turn done",[]
fx.reply=model
server=probe=None; pool=concurrent.futures.ThreadPoolExecutor(1)
def wait(fn, seconds=35):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        try:
            result=fn()
            if result:return result
        except (OSError,ValueError,KeyError,TypeError):pass
        time.sleep(.16)
    raise TimeoutError(getattr(fn,"__name__","condition"))
def snap():return json.loads((box/"observed.json").read_bytes())
def pin(value): (box/"pin.json").write_text(json.dumps(value),encoding="utf8")
def at(id, selection):
    s=snap()
    return s if s.get("root",{} ) and s["root"]["id"]==id and s["watch"]==selection else None
def call(route,obj=None):return fixture.json_call(base,route,obj,70)
def ask(id,tag):return call("/session/"+id+"/message",{"agent":"teamagent","parts":[{"type":"text","text":"JOB-"+tag+"-ROOT. Use the delegated worker."}]})
try:
    with (box/"probe.log").open("wb") as log: probe=subprocess.Popen(["node",str(root/"check/control-probe.cjs"),str(project),str(box)],env=env,stdout=log,stderr=log)
    wait(lambda:(box/"panel.ready").exists())
    with socket.socket() as s:s.bind(("127.0.0.1",0));port=s.getsockname()[1]
    base=f"http://127.0.0.1:{port}"
    with (box/"runtime.log").open("wb") as log: server=subprocess.Popen([str(exe),"serve","--hostname","127.0.0.1","--port",str(port)],cwd=project,env=env,stdout=log,stderr=log)
    wait(lambda:fixture.json_call(base,"/global/health",timeout=2))
    assert any(a["name"]=="teamagent" for a in call("/agent"))
    a=call("/session",{"title":"A · 样例复核"})["id"];ask(a,"A")
    wait(lambda:at(a,"") and snap()["root"]["state"]=="finished")
    b=call("/session",{"title":"B · 网页改动"})["id"]; job=pool.submit(ask,b,"B")
    perm=wait(lambda:next(iter(call("/permission")),None))
    focused_b=wait(lambda:at(b,"") if any(c["state"]=="approval" for c in snap()["children"]) else None)
    pin(a)
    focused_a=wait(lambda:at(a,a) if any(r["id"]==b and r["attention"]>0 for r in snap()["roots"]) else None)
    assert focused_a["root"]["title"]=="A · 样例复核" and {r["id"] for r in focused_a["roots"]}=={a,b}
    assert [c["title"] for c in focused_a["children"]]==["Worker A"]
    assert [c["title"] for c in focused_b["children"]]==["Worker B"]
    assert focused_a["children"][0]["id"]!=focused_b["children"][0]["id"]
    assert call("/permission")[0]["id"]==perm["id"]
    pin(b);wait(lambda:at(b,b))
    assert perm["permission"]=="edit",perm["permission"]
    call("/permission/"+perm["id"]+"/reply",{"reply":"once"})
    assert not job.result(40)["info"].get("error")
    wait(lambda:at(b,b) and all(r["attention"]==0 for r in snap()["roots"]) and snap()["root"]["state"]=="finished")
    none="ses_12345678notarealsession"
    pin(none);wait(lambda:snap()["watch"]==none and snap()["connection"]=="waiting" and snap()["root"] is None)
    pin("");wait(lambda:at(b,""))
    pin(a);wait(lambda:at(a,a))
    for i in range(61):call("/session",{"title":f"recent empty session {i:02}"})
    # This root is now older than the discovery window and is retrieved by its ID.
    horizon=call("/session?roots=true&limit=60")
    assert a not in {s["id"] for s in horizon}
    mark=time.time()*1000
    stayed=wait(lambda:at(a,a) if snap()["at"]>mark and len(snap()["roots"])==1 else None)
    assert all(p.read_bytes()==data for p,data in older_files.items() if p!=prior_reg) and (project/"kilo.json").read_bytes()==original_config
    assert json.loads(prior_reg.read_bytes())["plugin"]==[]
    assert all(secret not in json.dumps(stayed) for secret in fx.secrets.values())
    result={"status":"PASS","official_kilo":call("/global/health")["version"],"real_team_roots":2,"child_trees_disjoint":True,"busy_auto_and_finished_pin":True,"cross_root_real_child_approval":True,"only_explicit_approval_releases":True,"return_to_auto":True,"missing_pin_did_not_jump":True,"pinned_beyond_60":True,"official_old_module_bytes_preserved_and_project_registrations_removed":True,"provider":"scripted loopback; company gateway untested"}
    (testlab.evidence_dir()/("sessions-"+result["official_kilo"]+".json")).write_text(json.dumps(result,indent=2),encoding="utf8"); print(result,flush=True)
finally:
    (box/"close.flag").touch()
    for process in (probe,server):
        if process and process.poll() is None:
            process.terminate();process.wait(10)
    pool.shutdown(wait=False,cancel_futures=True);fx.close()
