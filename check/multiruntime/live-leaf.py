"""Exercise completed-leaf discovery on an official runtime with one synthetic project/profile."""
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import testlab
testlab.current()
import json, os, socket, subprocess, sys, time, signal
base_dir,src,exe=map(Path,sys.argv[1:4])
observe_seconds=int(sys.argv[4]) if len(sys.argv)>4 else 18
testlab.inside_run(base_dir)
testlab.on_d(src)
testlab.on_d(exe)
import fixture
from lab import make_env, configure
project=base_dir/"project"; project.mkdir()
f=fixture.Fixture(project,2); f.start()
env=make_env(base_dir)
env["PYTHONDONTWRITEBYTECODE"]="1"
def model(_,body):
    msgs=body["messages"]
    users=" ".join(str(m["content"]) for m in msgs if m["role"]=="user")
    tools={t["function"]["name"] for t in body.get("tools",[])}
    calls=[t for m in msgs if m["role"]=="assistant" for t in (m.get("tool_calls") or [])]
    if "root-audit" in users and not calls and "task" in tools:
        return "",[fixture.tool("task",description="Leaf first",prompt="first-worker",subagent_type="teamagent-review")]
    return "fixture complete",[]
f.reply=model
def wait(fn,secs=28):
    end=time.monotonic()+secs
    while time.monotonic()<end:
        try:
            val=fn()
            if val:return val
        except (OSError,TypeError,ValueError,KeyError,IndexError,AttributeError):pass
        time.sleep(.16)
    raise TimeoutError(fn.__name__)
panels=[]
def start(label):
    out=base_dir/label;out.mkdir()
    with socket.socket() as s:s.bind(("127.0.0.1",0));port=s.getsockname()[1]
    with (out/"host.log").open("wb") as log:
        process=subprocess.Popen(["node",str(Path(__file__).with_name("live-probe.cjs")),str(src),str(project),str(out),str(exe),str(port)],cwd=project,env=env,stdout=log,stderr=log)
    panel=(process,out);panels.append(panel)
    url=f"http://127.0.0.1:{port}"
    call=lambda route,obj=None,t=20:fixture.json_call(url,route,obj,t)
    wait(lambda:call("/global/health",t=2),40)
    assert any(a["name"]=="teamagent" for a in call("/agent",t=90))
    return panel,call
def stop(panel):
    proc,out=panel;(out/"stop").touch()
    try:proc.wait(14)
    except subprocess.TimeoutExpired:
        proc.terminate();proc.wait(5)
        info=out/"process.json"
        if info.exists():
            try:os.kill(json.loads(info.read_bytes())["pid"],signal.SIGTERM)
            except OSError:pass
def samples(panel,root,t0=0):
    log=panel[1]/"feed.ndjson"
    if not log.exists():return []
    rows=[json.loads(line) for line in log.read_bytes().decode().splitlines() if line]
    return [r["state"] for r in rows if r["at"]>t0 and (r.get("state",{}).get("root") or {}).get("id")==root and r["state"]["connection"]=="ready"]
def ask(call,id,agent,text):
    return call("/session/"+id+"/message",{"agent":agent,"parts":[{"type":"text","text":text}]},80)
def tree(s):
    return [{"id":c["id"],"parent":c["parent"],"state":c["state"]} for c in s["children"]]
ans={}
try:
    configure(project,f)
    node_code="(async()=>{const p=process.argv[1], s=process.argv[2], j=require('node:path').join; await require(j(s,'extension/team.cjs')).createTeam(p,j(s,'extension/starter'),'lab-a/text-demo','lab-b/vision-demo'); const v=await require(j(s,'extension/host.cjs')).prepareBridge(p,j(s,'extension/bridge.js')); if(!['added','installed'].includes(v))throw Error(v)})().catch(e=>{console.error(e);process.exitCode=1})"
    subprocess.run(["node","-e",node_code,str(project),str(src)],env=env,check=True)
    p,c=start("before");ans["kilo"]=c("/global/health")["version"]
    a=c("/session",{"title":"Synthetic tree"})["id"]
    assert not ask(c,a,"teamagent","root-audit")["info"].get("error")
    def initial():
        xs=samples(p,a);return len([s for s in xs if s["root"]["state"]=="finished" and len(s["children"])==1 and s["children"][0]["state"]=="finished"])>=3
    wait(initial)
    leaf=samples(p,a)[-1]["children"][0]["id"]
    ans["root"],ans["leaf"]=a,leaf
    before=c("/session/"+leaf)
    assert not c("/session/"+leaf+"/children")
    grand=c("/session",{"parentID":leaf,"title":"Added nested task"})
    assert grand["parentID"]==leaf
    assert not ask(c,grand["id"],"teamagent-web","nested-worker")["info"].get("error")
    after=c("/session/"+leaf)
    apiChildren=c("/session/"+leaf+"/children")
    ans.update(grandchild=grand["id"],leafUpdatedBefore=before["time"]["updated"],leafUpdatedAfter=after["time"]["updated"],kiloChildren=[{"id":r["id"],"parent":r["parentID"]} for r in apiChildren])
    after_at=int(time.time()*1000)
    wait(lambda:len(samples(p,a,after_at))>=4,18)
    cutoff=time.monotonic()+max(0,observe_seconds-5)
    while time.monotonic()<cutoff and not any(d["id"]==grand["id"] for s in samples(p,a,after_at) for d in s["children"]):
        time.sleep(.2)
    live=samples(p,a,after_at)
    ans["observationBudgetSeconds"]=observe_seconds
    ans["firstLiveVisibilityMs"]=next((s["at"]-after_at for s in live if any(d["id"]==grand["id"] for d in s["children"])),None)
    ans["liveSampleCount"]=len(live);ans["liveChildCount"]=[len(s["children"]) for s in live];ans["liveLastTree"]=tree(live[-1])
    print("Before reconnect",json.dumps(ans),flush=True)
    stop(p);panels.remove(p)
    p2,c2=start("cold")
    wait(lambda:any(s for s in samples(p2,a) if any(r["id"]==grand["id"] for r in s["children"])),26)
    ans["afterColdStartTree"]=tree(samples(p2,a)[-1]);ans["sources"]="real Kilo create/children/message and real bridge/host; synthetic loopback model"
    (base_dir/"result.json").write_text(json.dumps(ans,indent=2),encoding="utf8")
    print(json.dumps(ans,indent=2),flush=True)
finally:
    for p in panels:stop(p)
    f.close()
