"""Real password-protected Windows Kilo + two loopback-only synthetic model providers."""
import testlab
testlab.start(__file__)
from materials import local_input
from pathlib import Path
import base64, concurrent.futures, json, os, secrets, socket, subprocess, sys, time
from urllib.error import HTTPError
from urllib.request import build_opener, ProxyHandler, Request
import fixture
from lab import make_env,configure
ROOT=Path(__file__).resolve().parents[1];exe=local_input(sys.argv[1])
out=testlab.scratch("tstudio-protected-"); project=out/"project";project.mkdir()
jobs=int(sys.argv[2]) if len(sys.argv)>2 and sys.argv[2].isdigit() else 6
test_approval="--approval" in sys.argv
env=make_env(out);f=fixture.Fixture(project,jobs);f.release_workers.clear();f.start()
passwd=secrets.token_hex(32); header="Basic "+base64.b64encode(("kilo:"+passwd).encode()).decode()
no_proxy=build_opener(ProxyHandler({})); server=probe=None;pool=concurrent.futures.ThreadPoolExecutor(max_workers=1)
def call(route,obj=None,authorized=True,timeout=10):
    body=json.dumps(obj).encode() if obj is not None else None
    heads={"Content-Type":"application/json"}
    if authorized:heads["Authorization"]=header
    with no_proxy.open(Request(base+route,data=body,headers=heads),timeout=timeout) as r:return json.load(r)
def wait(fn,secs=35):
    deadline=time.monotonic()+secs
    while time.monotonic()<deadline:
        try:
            x=fn()
            if x:return x
        except (OSError,ValueError):pass
        time.sleep(.15)
    raise TimeoutError(fn.__name__)
def state():
    return json.loads((out/"observed.json").read_text(encoding="utf-8"))
print("Synthetic test folder",out,flush=True)
try:
    configure(project,f)
    subprocess.run(["node","-e","require(process.argv[1]).createTeam(process.argv[2],process.argv[3],'lab-a/text-demo','lab-b/vision-demo').then(s=>{if(s!=='added')process.exitCode=1})",str(ROOT/"extension/team.cjs"),str(project),str(ROOT/"extension/starter")],env=env,capture_output=True,check=True)
    if test_approval:
        role=project/".kilo/agents/teamagent-web.md"
        before=role.read_text(encoding="utf-8-sig");assert "  edit: allow" in before
        role.write_text(before.replace("  edit: allow","  edit: ask"),encoding="utf-8")
    with (out/"panel.log").open("wb") as log:
        probe=subprocess.Popen(["node",str(ROOT/"check/panel-probe.cjs"),str(project),str(out)],env=env,stdout=log,stderr=log)
    wait(lambda:(out/"panel.ready").exists(),8)
    with socket.socket() as s:s.bind(("127.0.0.1",0));port=s.getsockname()[1]
    base=f"http://127.0.0.1:{port}"
    with (out/"runtime.log").open("wb") as log:
        server=subprocess.Popen([str(exe),"--print-logs","serve","--hostname","127.0.0.1","--port",str(port)],cwd=project,env={**env,"KILO_SERVER_PASSWORD":passwd},stdout=log,stderr=log)
    health=wait(lambda:call("/global/health",timeout=2))
    try:call("/session/status",authorized=False);raise AssertionError("Uncredentialed request succeeded")
    except HTTPError as e:assert e.code==401
    agents=call("/agent",timeout=125);assert any(x["name"]=="teamagent" for x in agents)
    wait(lambda:state()["connection"]=="waiting",22)
    session=call("/session",{"title":"合成团队联调"})
    work=pool.submit(call,"/session/"+session["id"]+"/message",{"agent":"teamagent","parts":[{"type":"text","text":"TEAM-ROOT. Dispatch synthetic jobs and collect evidence."}]},True,150)
    assert f.first_request.wait(22)
    wait(lambda:any(x["state"]=="busy" for x in state()["children"]),16)
    f.release_workers.set()
    if test_approval:
        perm=wait(lambda:next(iter(call("/permission")),None),25)
        wait(lambda:any(c["id"]==perm["sessionID"] and c["state"]=="approval" for c in state()["children"]),20)
        call("/permission/"+perm["id"]+"/reply",{"reply":"once"})
    answer=work.result(120)
    assert "TEAM-FINISHED AUDIT-OK" in " ".join(p.get("text","") for p in answer["parts"] if p["type"]=="text")
    wait(lambda:state()["root"]["state"]=="finished" and len(state()["children"])==jobs+1 and all(c["state"]=="finished" for c in state()["children"]))
    last=state();assert set(c["role"] for c in last["children"])=={"web","api","vision","review"}
    assert not any(s in json.dumps(last) for s in [passwd,header,*f.secrets.values(),*f.tokens])
    restart="--restart" in sys.argv
    if restart:
        server.terminate();server.wait(12);before=last["at"]
        wait(lambda:(out/"waiting.txt").exists() and (out/"waiting.txt").read_text()=="lost",24)
        passwd=secrets.token_hex(32);header="Basic "+base64.b64encode(("kilo:"+passwd).encode()).decode()
        with socket.socket() as s:s.bind(("127.0.0.1",0));port=s.getsockname()[1]
        base=f"http://127.0.0.1:{port}"
        with (out/"restart.log").open("wb") as log:
            server=subprocess.Popen([str(exe),"--print-logs","serve","--hostname","127.0.0.1","--port",str(port)],cwd=project,env={**env,"KILO_SERVER_PASSWORD":passwd},stdout=log,stderr=log)
        wait(lambda:call("/global/health",timeout=2))
        assert any(a["name"]=="teamagent" for a in call("/agent",timeout=30))
        wait(lambda:state()["at"]>before and state()["root"]["id"]==last["root"]["id"] and len(state()["children"])==jobs+1)
    (out/"close.flag").touch();probe.wait(8);assert not list((out/"local/TeamAgentStudio/panels-v1").rglob("panel-*.json"))
    result={"status":"PASS","official_kilo":health["version"],"older_direct_anonymous_HTTP":401,"panel_has_kilo_password":False,"plugin_scope":"authenticated SDK supplied by Kilo","idle_connected":True,"observed_busy":True,"finished_child_sessions":7,"independent_child_roles":4,"all_receipts_verified":True,"lease_removed_on_close":True,"provider_type":"two local synthetic providers","company_gateway_tested":False}
    result["dispatch_input"]="normal chat message with teamagent selected"; result["all_default_variants_max"]=all(c["variant"]=="max" for c in [last["root"],*last["children"]])
    result["finished_child_sessions"]=jobs+1
    assert len({c["id"] for c in last["children"]})==jobs+1
    if test_approval:result["real_permission_wait_and_recovery"]=True
    if restart:result["reattached_after_Kilo_restart_with_new_port_and_password"]=True
    suffix=("-"+str(jobs+1)+"children" if jobs!=6 else "")+("-approval" if test_approval else "")+("-restart" if restart else "")
    (testlab.evidence_dir()/("protected-"+health["version"]+suffix+".json")).write_text(json.dumps(result,indent=2),encoding="utf-8");print(result,flush=True)
finally:
    f.release_workers.set()
    for p in (probe,server):
        if p and p.poll() is None:p.terminate();p.wait(12)
    pool.shutdown(wait=False,cancel_futures=True);f.close()

