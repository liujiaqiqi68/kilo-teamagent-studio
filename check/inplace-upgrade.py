"""Install VSIX versions successively in ONE disposable VS Code profile, with real Kilo and retained local data."""
from hashlib import sha256
import json, os, shutil, socket, subprocess, sys, tempfile, time, zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
import fixture
from lab import make_env,configure

root=Path(__file__).resolve().parents[1]
code, kilo, *packages=map(lambda p: Path(p).resolve(),sys.argv[1:])
assert len(packages)>=2
box=Path(tempfile.mkdtemp(prefix="teamagent-inplace-")).resolve()
print("Isolated in-place upgrade",box,flush=True)
proj=box/"示例 项目";proj.mkdir()
env=make_env(box)
env.pop("ELECTRON_RUN_AS_NODE",None)
env.update({"TEAM_UPGRADE_BOX":str(box),"KILO_DISABLE_TELEMETRY":"1","KILOCODE_TELEMETRY_OPTOUT":"1"})
fx=fixture.Fixture(proj,2);fx.start()
profile=box/"code-user";exts=box/"extensions"
flags=["--user-data-dir",str(profile),"--extensions-dir",str(exts)]
cli=code.parent/"bin"/"code.cmd"
def execute(args,seconds=120):
    result=subprocess.run(list(map(str,args)),cwd=proj,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=seconds)
    if result.returncode:raise RuntimeError("Isolated command failed. "+result.stdout.decode("utf8","replace")[-1200:])
    return result.stdout.decode("utf8","replace")
def hashfile(p):return sha256(p.read_bytes()).hexdigest()
def manifest(p):
    with zipfile.ZipFile(p) as z:
        assert z.testzip() is None
        return json.loads(z.read("extension/package.json"))
try:
    configure(proj,fx)
    config=proj/"kilo.json";cfg=json.loads(config.read_bytes());cfg["$schema"]="https://app.kilo.ai/config.json";cfg["plugin"]=["./upgrade-seed.js"]
    config.write_text(json.dumps(cfg),encoding="utf8")
    shutil.copyfile(root/"check/upgrade-seed.js",proj/"upgrade-seed.js")
    prefs=profile/"User";prefs.mkdir(parents=True)
    (prefs/"settings.json").write_text(json.dumps({"files.simpleDialog.enable":True,"telemetry.telemetryLevel":"off","extensions.autoUpdate":False,"update.mode":"none","workbench.startupEditor":"none","window.restoreWindows":"none","workbench.tips.enabled":False}),encoding="utf8")
    # Use a normal editor profile. VS Code's --extensionTestsPath intentionally uses
    # transient storage, which cannot demonstrate persistence between upgrades.
    package=box/"isolated-upgrade-driver.vsix"
    meta={"publisher":"local-qa","name":"teamagent-upgrade-driver","version":"0.0.1","engines":{"vscode":"^1.85.0"},"main":"driver.cjs","activationEvents":["onStartupFinished"]}
    stub="""const vscode=require("vscode"),fs=require("node:fs/promises"),path=require("node:path");
exports.activate=()=>{const box=process.env.TEAM_UPGRADE_BOX,v=process.env.TEAM_UPGRADE_VERSION;
if(!box||vscode.workspace.workspaceFolders?.[0]?.uri.fsPath.toLowerCase()!==path.join(box,"示例 项目").toLowerCase())return;
setTimeout(async()=>{try{await require("./check.cjs").run();await fs.writeFile(path.join(box,"driver-"+v+".done"),"ok");}
catch(e){await fs.writeFile(path.join(box,"driver-"+v+".error"),String(e.stack));}
finally{if(vscode.window.activeTextEditor?.document.isUntitled)await vscode.commands.executeCommand("workbench.action.revertAndCloseActiveEditor");
setTimeout(()=>vscode.commands.executeCommand("workbench.action.closeWindow"),700);}},200);};"""
    with zipfile.ZipFile(packages[0]) as sample, zipfile.ZipFile(package,"w",compression=zipfile.ZIP_DEFLATED) as z:
        manifest_xml=ET.fromstring(sample.read("extension.vsixmanifest"))
        ident=manifest_xml.find(".//{*}Identity");ident.set("Publisher","local-qa");ident.set("Id",meta["name"]);ident.set("Version",meta["version"])
        manifest_xml.find(".//{*}DisplayName").text="Isolated upgrade test driver"
        ET.register_namespace("","http://schemas.microsoft.com/developer/vsx-schema/2011")
        z.writestr("extension.vsixmanifest",ET.tostring(manifest_xml,encoding="utf8"))
        z.writestr("[Content_Types].xml",sample.read("[Content_Types].xml"))
        z.writestr("extension/package.json",json.dumps(meta));z.writestr("extension/driver.cjs",stub)
        z.write(root/"check/upgrade-vscode.cjs","extension/check.cjs")
        z.writestr("extension/README.md","Temporary local QA fixture");z.writestr("extension/LICENSE.txt","Temporary local QA fixture")
    execute([cli,*flags,"--install-extension",package],90)
    execute([cli,*flags,"--install-extension",kilo],150)
    versions=[];retained=None;protected={}
    def ships(vsix, member):
        with zipfile.ZipFile(vsix) as archive:
            return "extension/"+member in archive.namelist()
    seed_index=next((i for i,prior in enumerate(packages[:-1]) if ships(prior,"session-desk.cjs")),None)
    audited_ui=seed_index is not None and ships(packages[-1],"profile-encoding.cjs")
    current_version=json.loads((root/"extension/package.json").read_bytes())["version"]
    for idx,package in enumerate(packages):
        meta=manifest(package);version=meta["version"];assert(meta["publisher"],meta["name"])==("teamagent-local","teamagent-studio")
        execute([cli,*flags,"--install-extension",package],110)
        listing=execute([cli,*flags,"--list-extensions","--show-versions"])
        enabled=[line.strip() for line in listing.splitlines() if line.strip().startswith("teamagent-local.teamagent-studio@")]
        assert enabled==["teamagent-local.teamagent-studio@"+version],enabled
        installed=exts/("teamagent-local.teamagent-studio-"+version)
        if idx==0:
            execute(["node","-e","require(process.argv[1]).createTeam(process.argv[2],process.argv[3],'lab-a/text-demo','lab-b/vision-demo').then(s=>{if(s!=='added')process.exitCode=1})",installed/"team.cjs",proj,installed/"starter"])
            execute(["node","-e","require(process.argv[1]).saveProfile({version:1,lead:'lab-a/text-demo',vision:'lab-b/vision-demo',effort:{lead:'low',vision:'high'}})",installed/"effort.cjs"])
            protected={p:hashfile(p) for p in [config,Path(env["LOCALAPPDATA"])/"TeamAgentStudio/personal-models-v1.json",*sorted((proj/".kilo/agents").glob("*.md")),*sorted((proj/".kilo/commands").glob("*.md"))]}
        env["TEAM_UPGRADE_VERSION"]=version
        env["TEAM_UPGRADE_CHECK_TAB"]="1" if version==current_version else "0"
        extra=[];inspector=None;log=None
        audit_mode="upgrade-seed" if idx==seed_index else "upgrade-read" if idx==len(packages)-1 else ""
        if audited_ui and audit_mode:
            if audit_mode=="upgrade-seed":
                (proj/"upgraded.csv").write_bytes(b"revision-1")
            else:
                (proj/"upgraded.csv").write_bytes(b"revision-2")
                pref=Path(env["LOCALAPPDATA"])/"TeamAgentStudio/personal-models-v1.json"
                pref.write_bytes(bytes.fromhex("efbbbf")+pref.read_bytes())
            env["TEAM_UPGRADE_UI"]=audit_mode
            with socket.socket() as sock:sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
            extra=["--remote-debugging-address=127.0.0.1","--remote-debugging-port="+str(port)]
            log=(box/("inspect-"+version+".log")).open("wb")
            inspector=subprocess.Popen(["node",str(root/"check/inspect-editor.mjs"),str(box),str(port),str(root/"evidence"),audit_mode,version],cwd=proj,env=env,stdout=log,stderr=log)
        else:env.pop("TEAM_UPGRADE_UI",None)
        try:
            error,finished=box/("driver-"+version+".error"),box/("driver-"+version+".done")
            with (box/("code-"+version+".log")).open("wb") as logfile:
                proc=subprocess.Popen([str(code),*flags,*extra,"--new-window","--disable-updates","--skip-welcome","--skip-release-notes","--disable-workspace-trust","--locale=zh-cn",str(proj)],cwd=proj,env=env,stdout=logfile,stderr=logfile)
                try:
                    end=time.monotonic()+135
                    while time.monotonic()<end and not finished.exists() and not error.exists():
                        if inspector and inspector.poll() not in (None,0):raise RuntimeError((box/("inspect-"+version+".log")).read_text(encoding="utf8",errors="replace")[-1300:])
                        time.sleep(.2)
                    if error.exists():raise RuntimeError(error.read_text(encoding="utf8",errors="replace")[-1300:])
                    assert finished.is_file(), "Normal VS Code did not report actual stage "+version
                    if inspector:assert inspector.wait(10)==0
                    proc.wait(20)
                finally:
                    if proc.poll() is None:subprocess.run(["taskkill.exe","/PID",str(proc.pid),"/T","/F"],capture_output=True)
        finally:
            if inspector and inspector.poll() is None:inspector.terminate();inspector.wait(8)
            if log:log.close()
        stage=json.loads((box/("version-"+version+".json")).read_bytes())
        if retained is None:retained=stage["same_retained_session"]
        assert stage.pop("same_retained_session")==retained
        migrated=[]
        for path,expected in protected.items():
            previous_template = path.suffix==".md" and path.parent.name in ("agents","commands")
            if idx and ships(package,"template-upgrade.cjs") and previous_template:
                assert hashfile(path)!=expected and "1.5.0" in path.read_text(encoding="utf-8-sig"),path.name
                migrated.append(path.name)
            else:
                assert hashfile(path)==expected,("User preferences or unrelated config changed",path.name)
        if idx and ships(package,"template-upgrade.cjs"):
            assert len(migrated)==6
            role_dir=proj/".kilo/agents"
            route=lambda n:next(x for x in (role_dir/n).read_text(encoding="utf-8-sig").splitlines() if x.startswith("model:"))
            assert route("teamagent-review.md")!=route("teamagent.md")
        stage.update({"vsix_sha256":hashfile(package),"listed_once":True,"preserved_session":True,"personal_profile_and_unrelated_config_unchanged":True,"templates_migrated":len(migrated)})
        versions.append(stage);print("Verified installed version",version,flush=True)
    result={"status":"PASS","shared_editor_profile":True,"shared_project_and_kilo_db":True,"synthetic_loopback_provider":True,"versions":versions,"company_endpoint_tested":False}
    if audited_ui:
        assert (box/"old-baseline-confirmed").is_file()
        assert list((Path(env["LOCALAPPDATA"])/"TeamAgentStudio/encoding-backups").glob("*.json"))
        result.update({"pin_and_file_baseline_retained_across_real_VSIX_upgrade":True,"previous_file_verified_changed_in_real_handoff":True,"BOM_profile_recovered_and_backed_up":True})
    target=root/"evidence"/("inplace-"+"-to-".join(v["version"] for v in versions)+".json")
    target.write_text(json.dumps(result,indent=2),encoding="utf8");print("PASS",target.name,flush=True)
finally:
    fx.close()
