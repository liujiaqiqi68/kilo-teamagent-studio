"""Dual real Kilo runtimes and two real v1.4 host feeds in one temporary profile/project."""
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import testlab
testlab.current()
import json, os, signal, socket, subprocess, sys, time, concurrent.futures
from urllib.error import HTTPError
base_dir, src, exe = map(Path,sys.argv[1:4])
testlab.inside_run(base_dir)
testlab.on_d(src)
testlab.on_d(exe)
import fixture
from lab import make_env, configure
proj = base_dir/"project"; proj.mkdir()
f=fixture.Fixture(proj,2); f.start()
env=make_env(base_dir)
env["PYTHONDONTWRITEBYTECODE"]="1"
a_dir=base_dir/"A"; b_dir=base_dir/"B"; a_dir.mkdir();b_dir.mkdir()
pool=concurrent.futures.ThreadPoolExecutor(2)
processes=[]; answers={}; job=None
def reply(side,body):
    msgs=body["messages"]
    tools={t["function"]["name"] for t in body.get("tools",[])}
    users=" ".join(str(m["content"]) for m in msgs if m["role"]=="user")
    calls=[t for m in msgs if m["role"]=="assistant" for t in m.get("tool_calls",[]) or []]
    if "worker-b" in users and "write" in tools and not calls:
        return "",[fixture.tool("write",filePath=str(proj/"output-fixture.txt"),content="synthetic B")]
    if "root-b" in users and "task" in tools and not calls:
        return "",[fixture.tool("task",description="Synthetic B worker",prompt="worker-b writes the synthetic file",subagent_type="teamagent-web")]
    return "fixture completed",[]
f.reply=reply
def wait(fn,seconds=35):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        try:
            x=fn()
            if x:return x
        except (OSError,ValueError,KeyError,TypeError,IndexError): pass
        time.sleep(.18)
    raise TimeoutError(fn.__name__)
def call(side,route,obj=None,t=20):
    return fixture.json_call(side,route,obj,t)
def new_panel(out):
    with socket.socket() as s:
        s.bind(("127.0.0.1",0)); port=s.getsockname()[1]
    with (out/"host.log").open("wb") as target:
        p=subprocess.Popen(["node",str(Path(__file__).with_name("live-probe.cjs")),str(src),str(proj),str(out),str(exe),str(port)],cwd=proj,env=env,stdout=target,stderr=target)
    processes.append((p,out)); addr=f"http://127.0.0.1:{port}"
    wait(lambda:call(addr,"/global/health",t=3),55)
    assert any(a["name"]=="teamagent" for a in call(addr,"/agent",t=90))
    return addr
def pin(out,id):
    target=out/"pin.json";tmp=out/"pin.new";tmp.write_text(json.dumps(id));tmp.replace(target)
def events(out):
    if not(out/"feed.ndjson").exists():return []
    return [json.loads(l) for l in (out/"feed.ndjson").read_bytes().decode().splitlines() if l]
def last(out):
    rows=[r["state"] for r in events(out) if "state" in r];return rows[-1] if rows else {}
def summ(out,root,after=0,selection=None):
    watch=root if selection is None else selection
    rows=[r for r in events(out) if r["at"]>after and r.get("state",{}).get("root",{} ) and (root is None or r["state"]["root"]["id"]==root) and r["state"]["watch"]==watch]
    if not rows:return {}
    s=rows[-1]["state"]
    return {"samples":len(rows),"rootId":s["root"]["id"],"root":s["root"]["state"],"children":[c["state"] for c in s["children"]],"rootAttention":{r["id"]:r["attention"] for r in s["roots"]}}
def safe_write():
    (base_dir/"result.json").write_text(json.dumps(answers,indent=2),encoding="utf8")
def request(side,id,text):
    return call(side,"/session/"+id+"/message",{"agent":"teamagent","parts":[{"type":"text","text":text}]},85)
try:
    configure(proj,f)
    node_code="(async()=>{const p=process.argv[1], s=process.argv[2], j=require('node:path').join; await require(j(s,'extension/team.cjs')).createTeam(p,j(s,'extension/starter'),'lab-a/text-demo','lab-b/vision-demo'); const v=await require(j(s,'extension/host.cjs')).prepareBridge(p,j(s,'extension/bridge.js')); if(!['added','installed'].includes(v))throw Error(v);})().catch(e=>{console.error(e);process.exitCode=1})"
    subprocess.run(["node","-e",node_code,str(proj),str(src)],env=env,check=True)
    web=proj/".kilo/agents/teamagent-web.md";before=web.read_bytes();assert b"  edit: allow" in before;web.write_bytes(before.replace(b"  edit: allow",b"  edit: ask"))
    a=new_panel(a_dir); answers["kilo"]=call(a,"/global/health")["version"]
    root_a=call(a,"/session",{"title":"A complete"})["id"];request(a,root_a,"root-a")
    wait(lambda:last(a_dir).get("root",{}).get("state")=="finished")
    b=new_panel(b_dir)
    root_b=call(b,"/session",{"title":"B pending"})["id"]
    job=pool.submit(request,b,root_b,"root-b")
    perm=wait(lambda:next(iter(call(b,"/permission")),None),50)
    answers["rootA"],answers["rootB"],answers["child"]=root_a,root_b,perm["sessionID"]
    answers["kilo_oracle_before"]={"A":len(call(a,"/permission")),"B":len(call(b,"/permission")),"AseesB":any(x["id"]==root_b for x in call(a,"/session?roots=true&limit=60"))}
    print("Permission pending",answers,flush=True);safe_write()
    t0=time.time()*1000
    wait(lambda:summ(a_dir,None,t0,"").get("samples",0)>=3 and summ(b_dir,None,t0,"").get("samples",0)>=3,18)
    answers["bothAuto"]=[summ(a_dir,None,t0,""),summ(b_dir,None,t0,"")]
    pin(a_dir,root_a);pin(b_dir,root_a);t0=time.time()*1000
    wait(lambda:summ(a_dir,root_a,t0).get("samples",0)>=3 and summ(b_dir,root_a,t0).get("samples",0)>=3,22)
    answers["bothPinnedA"]=[summ(a_dir,root_a,t0),summ(b_dir,root_a,t0)]
    pin(a_dir,root_b);pin(b_dir,root_b);t0=time.time()*1000
    wait(lambda:summ(a_dir,root_b,t0).get("samples",0)>=3 and summ(b_dir,root_b,t0).get("samples",0)>=3,22)
    answers["bothPinnedB"]=[summ(a_dir,root_b,t0),summ(b_dir,root_b,t0)]
    answers["control"]={"stillBlocked":len(call(b,"/permission")),"completed":job.done()}
    print("Both views",json.dumps(answers,ensure_ascii=False),flush=True);safe_write()
    call(b,"/permission/"+perm["id"]+"/reply",{"reply":"once"})
    answer=job.result(35);assert not answer["info"].get("error"),answer["info"].get("error")
    wait(lambda:last(b_dir)["root"]["state"]=="finished" and all(c["state"]=="finished" for c in last(b_dir)["children"]),22)
    answers["afterReply"]={"BOutstanding":len(call(b,"/permission")),"BRoot":last(b_dir)["root"]["state"],"BChildren":[r["state"] for r in last(b_dir)["children"]]}
    settled_at=time.time()*1000
    wait(lambda:summ(a_dir,root_b,settled_at).get("samples",0)>=2 and summ(b_dir,root_b,settled_at).get("samples",0)>=2,16)
    answers["bothAfterReply"]=[summ(a_dir,root_b,settled_at),summ(b_dir,root_b,settled_at)]
    def switches(out):
        seen_ready=False; result=[]; log=events(out)
        for n,row in enumerate(log):
            if row.get("state",{}).get("connection")=="ready":seen_ready=True
            if seen_ready and row.get("reason")=="startup":
                next_live=next((v for v in log[n+1:] if v.get("state",{}).get("connection")=="ready"),None)
                result.append({"time":row["at"],"msUntilReady":next_live["at"]-row["at"] if next_live else None})
        return result
    answers["spuriousStartupAfterReady"]={"A":switches(a_dir),"B":switches(b_dir)}
    answers["case"]="real dual runtime, one temporary shared project/profile, real child permission, synthetic loopback providers"
    safe_write();print(json.dumps(answers,indent=2),flush=True)
finally:
    for _,out in processes:(out/"stop").touch()
    for p,out in processes:
        try:
            p.wait(12)
        except subprocess.TimeoutExpired:
            p.terminate();p.wait(5)
            procfile=out/"process.json"
            if procfile.exists():
                try:os.kill(json.loads(procfile.read_bytes())["pid"],signal.SIGTERM)
                except (OSError,ProcessLookupError):pass
    pool.shutdown(wait=False,cancel_futures=True);f.close()
