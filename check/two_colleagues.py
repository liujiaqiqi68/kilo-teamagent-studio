"""Open one legacy project concurrently in two official Kilo runtimes, using different OS profiles, URLs, keys and aliases."""
import testlab
testlab.start(__file__)
from materials import local_input
import base64,concurrent.futures,hashlib,json,secrets,socket,subprocess,sys,time
from pathlib import Path
from urllib.request import Request,build_opener,ProxyHandler
from zipfile import ZipFile
import fixture
from lab import make_env, isolate_project

root=Path(__file__).resolve().parents[1];work=testlab.scratch("tstudio-colleagues-")
project=work/"shared project";project.mkdir();isolate_project(project)
extdir=work/"offline-vsix";package=root/"dist"/("TeamAgent-Studio-"+json.loads((root/"extension/package.json").read_bytes())["version"]+".vsix")
with ZipFile(package) as z:z.extractall(extdir)
ext=extdir/"extension";opener=build_opener(ProxyHandler({}))
def node(code,*args,env=None):
    subprocess.run(["node","-e",code,*map(str,args)],env=env,check=True,capture_output=True)
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def call(url,secret,route,body=None,timeout=40):
    headers={"Content-Type":"application/json","Authorization":"Basic "+base64.b64encode(("kilo:"+secret).encode()).decode()}
    payload=json.dumps(body).encode() if body is not None else None
    with opener.open(Request(url+route,data=payload,headers=headers),timeout=timeout) as resp:return json.load(resp)
def wait(fn,timeout=30):
    end=time.monotonic()+timeout
    while time.monotonic()<end:
        try:
            result=fn()
            if result:return result
        except OSError:pass
        time.sleep(.15)
    raise TimeoutError("Synthetic fixture timed out")
def project_hashes():
    return {str(p.relative_to(project)):digest(p) for d in (project/".kilo/agents",project/".kilo/commands") for p in d.glob("*.md")}

node("require(process.argv[1]).createTeam(process.argv[2],process.argv[3],'former/main','former/vision').then(x=>{if(x!=='added')process.exitCode=1})",ext/"team.cjs",project,ext/"starter")
# Use previously shipped bytes to exercise registration migration in a shared checkout.
def oldfile(name):
    return subprocess.check_output(["git","show","v1.4.2:extension/"+name],cwd=root)
teamdir=project/".kilo/teamagent-studio";teamdir.mkdir()
viewer=teamdir/"view-v3.js";viewer.write_bytes(oldfile("bridge.js"))
personal=teamdir/"personal.cjs";personal.write_bytes(oldfile("personal.cjs"));old_personal=digest(personal)
oldcfg=project/"kilo.jsonc";oldcfg.write_text(json.dumps({"$schema":"https://app.kilo.ai/config.json","plugin":["./.kilo/teamagent-studio/view-v3.js","./.kilo/teamagent-studio/personal.cjs"]}),encoding="utf-8")
orig=project_hashes();old_view=digest(viewer);old_cfg=digest(oldcfg)
users=[("p-office/worker-A","p-image/相机一号"),("internal-v2/常用主控","local_picture/视觉 02")]
chosen=[{"lead":"节能档","vision":"high"},{"lead":"high","vision":None}]
expected_wire=[{"A":"low","B":"high"},{"A":"high","B":None}]
f1=fixture.Fixture(project,2);separate=work/"independent-seed";separate.mkdir()
f2=fixture.Fixture(separate,2);f2.root=project;f2.colors=f1.colors;f2.image=f1.image;f2.tokens=f1.tokens.copy()
fixtures=[f1,f2];runtimes=[];reports=[];stores=[]
def check_user(n):
    url,pw,version= runtimes[n];routes=users[n]; f=fixtures[n]
    parse=lambda r:dict(zip(("providerID","modelID"),r.split("/",1)))
    agents={a["name"]:a for a in call(url,pw,"/agent")}
    assert agents["teamagent"]["prompt"].count("TeamAgent 子任务失败后的处理")==1
    for name in ("teamagent","teamagent-api","teamagent-review","teamagent-vision","teamagent-web"):
        assert agents[name]["model"]==parse(routes[1 if name in ("teamagent-vision","teamagent-web","teamagent-review") else 0]),(version,name,agents[name]["model"])
        grp="vision" if name in ("teamagent-vision","teamagent-web","teamagent-review") else "lead"
        assert agents[name].get("variant")==chosen[n][grp],(version,name,agents[name].get("variant"),chosen[n][grp])
    session=call(url,pw,"/session",{"title":"同一项目 · 合成用户 "+str(n+1)})
    answer=call(url,pw,"/session/"+session["id"]+"/message",{"agent":"teamagent","parts":[{"type":"text","text":"TEAM-ROOT. Dispatch synthetic jobs and collect evidence."}]},90)
    assert all(t in " ".join(p.get("text","") for p in answer["parts"] if p["type"]=="text") for t in ["TEAM-FINISHED","AUDIT-OK",*f.tokens])
    kids=call(url,pw,"/session/"+session["id"]+"/children");assert len(kids)==3
    calls={}
    for item in [session,*kids]:
        messages=call(url,pw,"/session/"+item["id"]+"/message")
        assistant=[m["info"] for m in messages if m["info"].get("role")=="assistant"][-1]
        role=assistant["agent"]; actual=assistant["providerID"]+"/"+assistant["modelID"]
        assert actual==routes[1 if role in ("teamagent-vision","teamagent-review") else 0],(role,actual)
        assert assistant.get("variant")==chosen[n]["vision" if role in ("teamagent-vision","teamagent-review") else "lead"],(role,assistant.get("variant"))
        calls[role]=actual
    assert set(calls)=={"teamagent","teamagent-api","teamagent-vision","teamagent-review"} and not f.errors
    active=[c for c in f.calls if c["role"] in ("lead","vision","api","review")]
    assert active and {c["route"] for c in active}=={"A","B"}
    for c in active:assert c["effort"]==expected_wire[n][c["route"]],(version,c["role"],c["effort"],expected_wire[n])
    return {"selected_native_variants":chosen[n],"observed_real_HTTP_effort":expected_wire[n],"official_kilo":version,"local_aliases":list(routes),"same_display_name_for_both_models":True,"actual_message_routes":calls,"child_sessions":3,"four_roles_verified":True,"upstream_model_ids_checked_by_HTTP_servers":True,"credential_checked_by_HTTP_servers":True,"image_read_by_vision_fixture":True}
procs=[]
try:
    for i,(routes,f,ex) in enumerate(zip(users,fixtures,map(local_input,sys.argv[1:3]))):
        f.start();box=work/("private-"+str(i));box.mkdir();env=make_env(box)
        own=Path(env["XDG_CONFIG_HOME"])/"kilo";own.mkdir()
        cfg={"$schema":"https://app.kilo.ai/config.json","model":routes[1],"small_model":routes[0],"shared_agent_board":True,"enabled_providers":[],"provider":{}}
        for j,ref in enumerate(routes):
            pid,mid=ref.split("/",1);label="AB"[j];cfg["enabled_providers"].append(pid)
            cfg["provider"][pid]={"name":"本地模拟服务 "+label,"npm":"@ai-sdk/openai-compatible","options":{"baseURL":"http://127.0.0.1:"+str(f.servers[j].server_port)+"/v1","apiKey":f.secrets[label]},
                "models":{mid:{"id":fixture.ROUTES[label][1],"name":"我的助手","reasoning":True,"attachment":j==1,"tool_call":True,"modalities":{"input":["text","image"] if j else ["text"],"output":["text"]},"limit":{"context":128000,"output":8192},"variants":{v:{"reasoningEffort":w} for v,w in (("max","max"),("节能档","low"),("high","high"))}}}}
        config=own/"kilo.jsonc";config.write_text(json.dumps(cfg,ensure_ascii=False),encoding="utf-8")
        node("require(process.argv[1]).prepareBridge(process.argv[2],process.argv[3]).then(x=>{if(!['installed','added'].includes(x))throw Error(x)})",ext/"host.cjs",project,ext/"bridge.js",env=env)
        command=["node","-e","require(process.argv[1]).catalogFor(process.argv[2],process.argv[3]).then(rows=>process.stdout.write(JSON.stringify(rows)))",str(ext/"team.cjs"),str(project),str(ex)]
        safe_output=subprocess.run(command,env=env,capture_output=True,check=True).stdout
        safe_rows={m["route"]:m for m in json.loads(safe_output)}
        assert all(safe_rows[r]["live"] and "节能档" in safe_rows[r]["variants"] and safe_rows[r]["name"]=="我的助手" for r in routes)
        assert all(key.encode() not in safe_output for key in f.secrets.values()) and b"http://" not in safe_output
        # The official models command can perform its own first-run bash-permission migration.
        # Measure the personal preference write against the file immediately before that write.
        before=digest(config)
        node("require(process.argv[1]).saveProfile(JSON.parse(process.argv[2]))",ext/"effort.cjs",json.dumps({"version":1,"lead":routes[0],"vision":routes[1],"effort":chosen[i]},ensure_ascii=False),env=env)
        private=Path(env["LOCALAPPDATA"])/"TeamAgentStudio/personal-models-v1.json";assert json.loads(private.read_bytes())=={"version":1,"lead":routes[0],"vision":routes[1],"effort":chosen[i]}
        assert digest(config)==before
        stores.append((config,cfg))
        with socket.socket() as s:s.bind(("127.0.0.1",0));port=s.getsockname()[1]
        url=f"http://127.0.0.1:{port}";pw=secrets.token_hex(30)
        with (box/"runtime.log").open("wb") as log:proc=subprocess.Popen([ex,"serve","--hostname","127.0.0.1","--port",str(port)],cwd=project,env={**env,"KILO_SERVER_PASSWORD":pw},stdout=log,stderr=log)
        procs.append(proc)
        version=wait(lambda:call(url,pw,"/global/health",timeout=2))["version"];runtimes.append((url,pw,version))
    with concurrent.futures.ThreadPoolExecutor(2) as pool:reports=list(pool.map(check_user,range(2)))
    assert project_hashes()==orig and old_view==digest(viewer) and json.loads(oldcfg.read_bytes()).get("plugin",[])==[] and old_personal==digest(personal)
    # The official runtime may add its own first-start permission migration. Provider definitions must remain identical.
    for c,original in stores:
        current=json.loads(c.read_bytes())
        assert all(current.get(k)==v for k,v in original.items())
        assert set(current)-set(original)<= {"permission","plugin"}
        assert current.get("plugin")==["./teamagent-studio/entry.mjs"]
    tracked=list((project/".kilo").rglob("*.md"))+list((project/".kilo/teamagent-studio").glob("*"))+list(project.glob("*.json*"))
    for p in tracked:
        raw=p.read_bytes()
        for name in [*(x for pair in users for x in pair),*(k for f in fixtures for k in f.secrets.values())]:
            assert name.encode() not in raw
    report={"status":"PASS","real_Kilo_processes":2,"same_project_directory":True,"separate_user_directories":True,"unique_synthetic_gateway_URLs":4,"unique_synthetic_model_keys":4,"legacy_roles_and_detached_assets_preserved":True,"legacy_plugin_registration_removed":True,"Kilo_config_bytes_preserved_by_profile_selection":True,"provider_definitions_preserved_after_native_Kilo_start":True,"personal_aliases_and_credentials_absent_from_project":True,"catalog_read_from_installed_Kilo":True,"native_variants_verified_on_wire":True,"company_gateway_tested":False,"profiles":reports}
    (testlab.evidence_dir()/"two-colleagues.json").write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding="utf-8");print("Cross-user routing PASS",[(r["official_kilo"],r["child_sessions"]) for r in reports],flush=True)
finally:
    for p in procs:
        if p.poll() is None:p.terminate();p.wait(12)
    for f in fixtures:f.close()

