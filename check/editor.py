"""Install the two VSIXs in a disposable editor, drive a real editor-owned Kilo session and inspect its panel."""
import testlab
testlab.start(__file__)
from pet_diagnostic import enable as enable_pet_diagnostic
enable_pet_diagnostic()
from materials import local_input
from windows_lab import JobProcess
from pathlib import Path
import json,os,shutil,socket,subprocess,sys,time
import fixture
from lab import configure,make_env,editor_layout,storage_probe
root=Path(__file__).resolve().parents[1]
box,profile,exts,dataflags=editor_layout("tstudio-editor-","code-data")
env=make_env(box)
storage_probe(box,profile,exts,dataflags,env)
code=testlab.editor_program(sys.argv[1]); official=local_input(sys.argv[2]); fresh="--fresh" in sys.argv;fleet="--fleet" in sys.argv;rebinding="--rebind" in sys.argv
desk="--desk" in sys.argv
print("Isolated editor",box,flush=True)
project=box/"team-demo";project.mkdir()
env["TEAM_TEST_BOX"]=str(box);env.pop("ELECTRON_RUN_AS_NODE",None)
env.update({"KILO_DISABLE_TELEMETRY":"1","KILOCODE_TELEMETRY_OPTOUT":"1"})
if fleet:fixture.ROUNDS=8
if fresh or rebinding:fixture.ROUTES["C"]=("lab-c","judge-demo")
f=fixture.Fixture(project,49 if fleet else 6);f.release_workers.clear();f.start();p=inspect=None
def run(args,timeout=90):
    child_env={**env,"ELECTRON_RUN_AS_NODE":"1"} if args[:2]==cli else env
    return subprocess.run(args,env=child_env,cwd=project,timeout=timeout,check=True,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
def prep_shim():
    dev=box/"qa-activator";dev.mkdir()
    (dev/"package.json").write_text(json.dumps({"name":"editor-lab","version":"0.0.1","publisher":"synthetic-lab","engines":{"vscode":"^1.85.0"},"activationEvents":[],"main":"./noop.cjs"}))
    (dev/"noop.cjs").write_text("exports.activate=()=>{};")
    return dev
try:
    if desk:
        (box/"desk.mode").touch()
        (project/"review.csv").write_text("v1,data",encoding="utf8")
    configure(project,f)
    config=project/"kilo.json";cfg=json.loads(config.read_text());cfg["$schema"]="https://app.kilo.ai/config.json";cfg["plugin"]=["./fixture-driver.js"]
    for key,provider in cfg["provider"].items():
        provider["name"]="文本服务" if key=="lab-a" else "图文服务"
        for model in provider["models"].values():model["name"]="我的助手"
    config.write_text(json.dumps(cfg),encoding="utf-8");shutil.copyfile(root/"check"/"editor-driver.js",project/"fixture-driver.js")
    initial=config.read_bytes()
    cli=testlab.editor_cli(code)
    version=json.loads((root/"extension/package.json").read_bytes())["version"]
    vsix=root/"dist"/("TeamAgent-Studio-"+version+".vsix");output=run([*cli,*dataflags,"--install-extension",str(vsix),"--install-extension",str(official)],150).stdout
    (box/"install.log").write_bytes(output)
    listing=run([*cli,*dataflags,"--list-extensions","--show-versions"]).stdout.decode(errors="replace")
    assert ("teamagent-local.teamagent-studio@"+version) in listing and "kilocode.kilo-code@" in listing,listing
    installed=next(exts.glob("teamagent-local.teamagent-studio-*"))
    # A previously registered workspace, as after the optional first reload. New-workspace registration is tested by protected.py.
    if not fresh:
        run(["node","-e","require(process.argv[1]).createTeam(process.argv[2],process.argv[3],'lab-a/text-demo','lab-b/vision-demo').then(s=>{if(s!=='added')process.exitCode=1})",str(installed/"team.cjs"),str(project),str(installed/"starter")])
        if rebinding:
            for rolefile in (project/".kilo/agents").glob("*.md"):
                rolefile.write_text(rolefile.read_text(encoding="utf-8").replace("lab-a/text-demo","former/main").replace("lab-b/vision-demo","former/vision"),encoding="utf-8")
        run(["node","-e","const h=require(process.argv[1]);h.prepareBridge(process.argv[2],process.argv[3]).then(s=>{if(s!=='added')process.exitCode=1})",str(installed/"host.cjs"),str(project),str(installed/"bridge.js")])
    regular={p.name:p.read_bytes() for p in (project/".kilo"/"agents").glob("*.md")}
    prefs=profile/"User";prefs.mkdir(exist_ok=True,parents=True)
    (prefs/"settings.json").write_text(json.dumps({"files.simpleDialog.enable":True,"window.dialogStyle":"custom","workbench.startupEditor":"none","workbench.tips.enabled":False,"telemetry.telemetryLevel":"off","extensions.autoUpdate":False,"update.mode":"none","window.restoreWindows":"none","workbench.sideBar.location":"left"}))
    dev=prep_shim()
    with socket.socket() as s:s.bind(("127.0.0.1",0));port=s.getsockname()[1]
    args=[str(code),*dataflags,"--new-window","--disable-updates","--skip-welcome","--skip-release-notes","--disable-workspace-trust","--locale=zh-cn","--remote-debugging-address=127.0.0.1","--remote-debugging-port="+str(port),"--extensionDevelopmentPath="+str(dev),"--extensionTestsPath="+str(root/"check"/"vscode-run.cjs"),str(project)]
    with (box/"code.log").open("wb") as log:p=JobProcess(args,env=env,cwd=project,stdout=log,stderr=log)
    with (box/"inspect.log").open("wb") as log:inspect=subprocess.Popen(["node",str(root/"check"/"inspect-editor.mjs"),str(box),str(port),str(testlab.evidence_dir()),"desk" if desk else "fresh" if fresh else "rebind" if rebinding else "fleet" if fleet else "live"],env=env,stdout=log,stderr=log)
    deadline=time.monotonic()+185
    while time.monotonic()<deadline and inspect.poll() is None:
        if (box/"release").is_file():f.release_workers.set()
        time.sleep(.2)
    if inspect.poll()!=0:
        raise RuntimeError((box/"inspect.log").read_text(errors="replace")[-1700:]+" "+str(inspect.poll()))
    assert config.read_bytes()==initial
    if fresh:
        for role in ("teamagent","teamagent-api","teamagent-review","teamagent-vision","teamagent-web","teamagent-plan"):
            doc=(project/".kilo"/"agents"/(role+".md")).read_text(encoding="utf-8")
            route="teamagent-profile/review" if role=="teamagent-review" else "teamagent-profile/visual" if role in ("teamagent-vision","teamagent-web") else "teamagent-profile/main"
            assert 'model: "'+route+'"' in doc and 'variant: "max"' in doc and "@@" not in doc and ("teamagent-template: "+version) in doc
        assert (project/".kilo/commands/teamagent.md").exists()
        (testlab.evidence_dir()/"editor-first-run.json").write_text(json.dumps({"status":"PASS","real_VS_Code_first_run":True,"native_model_picker":True,"custom_provider_names_verified":True,"team_roles":6,"project_default":"max","initial_personal_effort_both":"low","previous_config_bytes_preserved":True},indent=2),encoding="utf-8")
    elif rebinding:
        assert {p.name:p.read_bytes() for p in (project/".kilo"/"agents").glob("*.md")}==regular
        (testlab.evidence_dir()/"editor-rebind.json").write_text(json.dumps({"status":"PASS","real_VS_Code":True,"identical_display_names_disambiguated":True,"model_picker_in_existing_team":True,"cancel_step_two_keeps_preferences":True,"independent_personal_efforts_tested":True,"shared_roles_hashes_preserved":True},indent=2),encoding="utf-8")
    else:
        assert (box/"driver.done").read_text()=="ok"
        assert {p.name:p.read_bytes() for p in (project/".kilo"/"agents").glob("*.md")}==regular
    if fresh or rebinding:
        private=Path(env["LOCALAPPDATA"])/"TeamAgentStudio/personal-models-v1.json"
        wanted={"version":1,"lead":"lab-a/text-demo","vision":"lab-b/vision-demo","review":"lab-c/judge-demo" if fresh else "lab-a/text-demo","effort":{"lead":"low","vision":"low" if fresh else "high","review":"low" if fresh else "high"}}
        if rebinding:wanted["reviewSameAsLead"]=True
        assert json.loads(private.read_bytes())==wanted
        proof={"status":"PASS","actual_VS_Code_picker":True,"three_model_groups":True,"same_route_requires_second_dialog_and_cancel_creates_no_file":rebinding,"main_route_absent_from_independent_picker":fresh,"stored_private_choices":wanted}
        (testlab.evidence_dir()/("editor-review-"+("three-routes" if fresh else "confirmed-same")+".json")).write_text(json.dumps(proof,indent=2),encoding="utf8")
    print("Packaged editor test PASS",("first-run" if fresh else "rebind" if rebinding else "live sessions"),flush=True)
finally:
    f.release_workers.set()
    if inspect and inspect.poll() is None:
        inspect.terminate();inspect.wait(10)
    if p:
        p.stop()
    f.close()

