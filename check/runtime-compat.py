"""Exercise the published Kilo SDK surface, real completion event and poll fallback in a disposable profile."""
import testlab
testlab.start(__file__)
from materials import local_input
import argparse,json,os,socket,subprocess,sys,time,threading
from urllib.request import build_opener,ProxyHandler,Request
from pathlib import Path
import fixture
from lab import configure,make_env
arg=argparse.ArgumentParser()
arg.add_argument("kilo",type=Path)
arg.add_argument("--source",type=Path,default=Path(__file__).resolve().parents[1])
arg.add_argument("--evidence",type=Path)
o=arg.parse_args()
if o.evidence: o.evidence=testlab.export_to(o.evidence)
source=testlab.on_d(o.source);kilo=local_input(o.kilo);box=testlab.scratch("teamagent-native-compat-")
project=box/"project";project.mkdir();effects=fixture.Fixture(project,2);effects.start()
def answer_model(route,body):
    messages=body["messages"]
    tools={t["function"]["name"] for t in body.get("tools",[])}
    prompt=" ".join(str(m.get("content","")) for m in messages if m["role"]=="user")
    calls=[c for m in messages if m["role"]=="assistant" for c in (m.get("tool_calls") or [])]
    if "streamed-tool-check" in prompt and "read" in tools and not calls:
        return "",[fixture.tool("read",filePath=str(project/"input-01.txt"))]
    return "synthetic simple completion",[]
effects.reply=answer_model
env=make_env(box)
out=box/"panel";out.mkdir()
def wait(fn,limit=30):
    end=time.monotonic()+limit
    while time.monotonic()<end:
        try:
            result=fn()
            if result:return result
        except (OSError,ValueError,KeyError,TypeError,IndexError): pass
        time.sleep(.07)
    raise TimeoutError(fn.__name__)
def events():
    src=out/"feed.ndjson"
    return [json.loads(l) for l in src.read_bytes().decode().splitlines() if l] if src.exists() else []
proc=None
try:
    configure(project,effects)
    baseline=(project/"kilo.json").read_bytes()
    code="(async()=>{const s=process.argv[1],p=process.argv[2],j=require('node:path').join;await require(j(s,'extension/team.cjs')).createTeam(p,j(s,'extension/starter'),'lab-a/text-demo','lab-b/vision-demo');const r=await require(j(s,'extension/host.cjs')).prepareBridge(p,j(s,'extension/bridge.js'));if(r!=='added')throw Error(r)})().catch(e=>{console.error(e);process.exitCode=1})"
    subprocess.run(["node","-e",code,str(source),str(project)],env=env,check=True)
    assert (project/"kilo.json").read_bytes()==baseline
    assert not list((project/".kilo").rglob("*.js")) and not list((project/".kilo").rglob("*.cjs"))
    with socket.socket() as sock:sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
    addr=f"http://127.0.0.1:{port}"
    with (out/"host.log").open("wb") as target:
        proc=subprocess.Popen(["node",str(Path(__file__).with_name("multiruntime")/"live-probe.cjs"),str(source),str(project),str(out),str(kilo),str(port)],env=env,stdout=target,stderr=target,cwd=project)
    call=lambda path,obj=None,t=12:fixture.json_call(addr,path,obj,t)
    version=wait(lambda:call("/global/health",t=2),25)["version"];startup=time.monotonic()
    assert any(x["name"]=="teamagent" for x in call("/agent",t=115))
    initial=wait(lambda:next((r for r in events() if r.get("state",{}).get("connection")=="waiting"),None),14)
    startup_ms=round((time.monotonic()-startup)*1000)
    assert initial["state"]["compatibility"]["kiloVersion"]==version,initial["state"]["compatibility"]
    clock=time.monotonic()
    session=call("/session",{"title":"No delegated child"})["id"]
    answer=call("/session/"+session+"/message",{"agent":"teamagent","parts":[{"type":"text","text":"Synthetic standalone response."}]},30)
    assert answer["info"]["finish"]=="stop" and not answer["info"].get("error")
    native_end=answer["info"]["time"]["completed"]
    def observed():
        return [r for r in events() if r.get("state",{}).get("root") and r["state"]["root"]["id"]==session and r["state"]["root"]["state"]=="finished"]
    observed_first=wait(lambda:next(iter(observed()),None),12)
    assert observed_first["state"].get("noDispatch") is True
    compat=observed_first["state"]["compatibility"];assert compat["protocol"]==3 and compat["status"]=="available",compat
    lag=observed_first["at"]-native_end
    assert 0<=lag<=2000,(lag,native_end,observed_first["at"])
    # Wait for a later sample after the final burst. The observer has no simulation clock.
    quiet=[r for r in observed() if r["at"]>=observed_first["at"]+3000]
    if not quiet:
        wait(lambda:any(r["at"]>=observed_first["at"]+3000 for r in observed()),9)
    more=observed();interval=min(r["at"]-observed_first["at"] for r in more if r["at"]>=observed_first["at"]+3000)
    result={"status":"PASS","realKilo":version,"reportedVersion":compat["kiloVersion"],"protocol":compat["protocol"],"firstReadyMs":startup_ms,
      "nativeTerminalToHostMs":lag,"laterQuietSampleMs":interval,"pendingCoverage":compat["pendingCoverage"],"finishedWithZeroChildrenMarked":True,"realNativeChildren":len(call("/session/"+session+"/children")),
      "privateProjectJsRegistered":False,"realComponents":"Kilo SDK, session, bridge and host; loopback synthetic provider"}
    assert result["realNativeChildren"]==0
    native_types=set(); stream_up=threading.Event();stream_end=threading.Event()
    reader=build_opener(ProxyHandler({}))
    def observe_events():
        try:
            with reader.open(Request(addr+"/event"),timeout=12) as response:
                stream_up.set()
                for raw in response:
                    if stream_end.is_set():break
                    if not raw.startswith(b"data:"):continue
                    event=json.loads(raw[5:])
                    if event.get("type","").startswith("session.next.tool."):native_types.add(event["type"])
        except (OSError,ValueError):pass
    stream=threading.Thread(target=observe_events,daemon=True);stream.start()
    assert stream_up.wait(6)
    tracking=call("/session",{"title":"Published tool stream"})["id"]
    tool_result=call("/session/"+tracking+"/message",{"agent":"teamagent","parts":[{"type":"text","text":"streamed-tool-check"}]},30)
    assert tool_result["info"]["finish"]=="stop"
    all_messages=call("/session/"+tracking+"/message")
    assert any(x.get("type")=="tool" and x.get("tool")=="read" and x.get("state",{}).get("status")=="completed" for m in all_messages for x in m.get("parts",[]))
    def completed_tool():
        return next((r["state"] for r in reversed(events()) if (r.get("state",{}).get("root") or {}).get("id")==tracking and r["state"]["root"]["state"]=="finished"),None)
    observed_tool=wait(completed_tool,10)
    assert observed_tool["compatibility"]["status"]=="available" and not observed_tool["compatibility"]["unknownEvents"],observed_tool["compatibility"]
    assert "session.next.tool.input.delta" in native_types,sorted(native_types)
    stream_end.set()
    result["nativeToolInputEvents"]=sorted(native_types)
    result["normalToolStreamDidNotDegrade"]=True

    if o.evidence:
        o.evidence.parent.mkdir(parents=True,exist_ok=True);o.evidence.write_text(json.dumps(result,indent=2)+"\n",encoding="utf8")
    print(json.dumps(result),flush=True)
finally:
    (out/"stop").touch()
    if proc:
        try:proc.wait(12)
        except subprocess.TimeoutExpired:proc.terminate();proc.wait(10)
    effects.close()
