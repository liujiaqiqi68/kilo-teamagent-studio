"""Exercise a single synthetic read-only recovery in a real Kilo task tree with controlled model replies."""
import testlab
testlab.start(__file__)
from materials import local_input
import json,secrets,socket,subprocess,sys,time
from pathlib import Path
import fixture
from lab import configure,make_env
root=Path(__file__).resolve().parents[1]
box=testlab.scratch("teamagent-recovery-");project=box/"project";project.mkdir()
env=make_env(box);fx=fixture.Fixture(project,2);fx.start();configure(project,fx)
proof="ok-"+secrets.token_hex(12);unchanged="prior-"+secrets.token_hex(10)
(project/"readonly-proof.txt").write_text(proof)
counts={"first":0,"repair_reads":0,"independent":0}
def model(route,body):
    msgs=body["messages"]
    users="\n".join(str(m["content"]) for m in msgs if m["role"]=="user")
    outputs="\n".join(str(m.get("content","")) for m in msgs if m["role"]=="tool")
    calls=[c.get("function",{}) for m in msgs if m["role"]=="assistant" for c in m.get("tool_calls",[])]
    if "SAFE-TRY-1" in users:
        counts["first"]+=1
        raise ValueError("injected failure before any write")
    if "INDEPENDENT-CHECK" in users:
        counts["independent"]+=1;return "T2 "+unchanged,[]
    if "SAFE-TRY-2" in users:
        if not any(c.get("name")=="read" for c in calls):
            counts["repair_reads"]+=1
            return "",[fixture.tool("read",filePath=str(project/"readonly-proof.txt"))]
        assert proof in outputs;return "T1 VERIFIED "+proof,[]
    if "REPAIR-ROOT" in users:
        if not any(c.get("name")=="task" for c in calls):
            return "",[fixture.tool("task",description="T1 只读核对",prompt="SAFE-TRY-1. Verify the read-only test.",subagent_type="teamagent-api"),fixture.tool("task",description="T2 独立已完成项",prompt="INDEPENDENT-CHECK. Return the test receipt once.",subagent_type="teamagent-review")]
        if not any("SAFE-TRY-2" in str(c) for c in calls):
            assert unchanged in outputs
            return "",[fixture.tool("task",description="T1 补验原只读项",prompt="SAFE-TRY-2. The first attempt failed before writing. Read readonly-proof.txt and return its receipt.",subagent_type="teamagent-api")]
        assert proof in outputs and unchanged in outputs;return "FINAL "+proof+" "+unchanged,[]
    return "Test session",[]
fx.reply=model
def node(src,*args):
    subprocess.run(["node","-e",src,*map(str,args)],env=env,check=True,capture_output=True)
def wait(f,seconds=30):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        try:
            if result:=f():return result
        except (OSError,ValueError,KeyError):pass
        time.sleep(.15)
    raise TimeoutError("fixture timed out")
server=probe=None
try:
    ext=root/"extension"
    node("const t=require(process.argv[1]);const m=require(process.argv[2]);(async()=>{await m.savePair('lab-a/text-demo','lab-b/vision-demo');await t.createTeam(process.argv[3],process.argv[4],m.SLOTS.lead,m.SLOTS.vision)})()",ext/"team.cjs",ext/"personal.cjs",project,ext/"starter")
    with (box/"panel.log").open("wb") as log:probe=subprocess.Popen(["node",str(root/"check/panel-probe.cjs"),str(project),str(box)],env=env,stdout=log,stderr=log)
    wait(lambda:(box/"panel.ready").exists())
    with socket.socket() as s:s.bind(("127.0.0.1",0));port=s.getsockname()[1]
    with (box/"core.log").open("wb") as log:server=subprocess.Popen([local_input(sys.argv[1]),"serve","--hostname","127.0.0.1","--port",str(port)],env=env,cwd=project,stdout=log,stderr=log)
    base=f"http://127.0.0.1:{port}"
    wait(lambda:fixture.json_call(base,"/global/health",timeout=2))
    agents=fixture.json_call(base,"/agent");lead=next(a for a in agents if a["name"]=="teamagent")
    assert "可读的原始错误" in lead["prompt"] and "已成功的操作不重复执行" in lead["prompt"]
    sess=fixture.json_call(base,"/session",{"title":"只读失败项补验演练"})
    answer=fixture.json_call(base,"/session/"+sess["id"]+"/message",{"agent":"teamagent","parts":[{"type":"text","text":"REPAIR-ROOT. Offline fixture."}]},95)
    assert any(proof in s.get("text","") and unchanged in s.get("text","") for s in answer["parts"])
    def finished():
        snap=json.loads((box/"observed.json").read_bytes())
        return snap if snap.get("root") and snap["root"]["state"]=="finished" and len(snap["children"])==3 else None
    final=wait(finished);states={s["title"]:s["state"] for s in final["children"]}
    assert states=={"T1 只读核对":"failed","T2 独立已完成项":"finished","T1 补验原只读项":"finished"},states
    assert counts=={"first":1,"repair_reads":1,"independent":1},counts
    result={"status":"PASS","model_replies":"scripted local fixture","native_Kilo_sessions":True,"original_failed_attempt_remains_in_history":True,"corrected_read_only_attempts":1,"already_successful_task_executions":1,"final_receipt_matches_real_fixture_file":True,"external_upload_or_message_sent":False,"production_model_self_repair_tested":False}
    (testlab.evidence_dir()/"recovery.json").write_text(json.dumps(result,indent=2),encoding="utf-8");print("Read-only recovery PASS",states,flush=True)
finally:
    for p in (probe,server):
        if p and p.poll() is None:p.terminate();p.wait(10)
    fx.close()

