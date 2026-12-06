"""Install VSIX versions successively in ONE disposable VS Code profile, with real Kilo and retained local data."""
import testlab
testlab.start(__file__)
from pet_diagnostic import enable as enable_pet_diagnostic
enable_pet_diagnostic()
from materials import local_input
from windows_lab import JobProcess
from hashlib import sha256
import json, os, shutil, socket, subprocess, sys, time, zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
import fixture
from lab import make_env,configure,editor_layout,storage_probe

root=Path(__file__).resolve().parents[1]
box,profile,exts,flags=editor_layout("teamagent-inplace-","code-user")
env=make_env(box)
storage_probe(box,profile,exts,flags,env)
code=testlab.editor_program(sys.argv[1]); kilo,*packages=map(local_input,sys.argv[2:])
assert len(packages)>=2
print("Isolated in-place upgrade",box,flush=True)
proj=box/"示例 项目";proj.mkdir()
env.pop("ELECTRON_RUN_AS_NODE",None)
env.update({"TEAM_UPGRADE_BOX":str(box),"KILO_DISABLE_TELEMETRY":"1","KILOCODE_TELEMETRY_OPTOUT":"1"})
fx=fixture.Fixture(proj,2);fx.start()
cli=testlab.editor_cli(code)
def execute(args,seconds=120):
    child_env={**env,"ELECTRON_RUN_AS_NODE":"1"} if args[:2]==cli else env
    result=subprocess.run(list(map(str,args)),cwd=proj,env=child_env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=seconds)
    if result.returncode:raise RuntimeError("Isolated command failed. "+result.stdout.decode("utf8","replace")[-1200:])
    return result.stdout.decode("utf8","replace")
def hashfile(p):return sha256(p.read_bytes()).hexdigest()
def manifest(p):
    with zipfile.ZipFile(p) as z:
        assert z.testzip() is None
        return json.loads(z.read("extension/package.json"))
def seed_fixture_record(profile_dir,project,session_id):
    # Use the real pin saved by the old UI. Only add this synthetic file record
    # after the test editor stopped; no workstation or non-test database is eligible.
    import sqlite3
    profile_dir=testlab.inside_run(profile_dir)
    sample=testlab.inside_run(project/"upgraded.csv")
    assert sample.read_bytes()==b"revision-1" and session_id.startswith("ses_")
    namespace="teamagent.v2."+sha256(str(project).lower().encode()).hexdigest()+"."
    pin=namespace+"pin"
    slot=namespace+session_id+".file."+sha256(b"upgraded.csv").hexdigest()
    matches=0
    for dbfile in (profile_dir/"User/workspaceStorage").glob("*/state.vscdb"):
        testlab.inside_run(dbfile)
        with sqlite3.connect(dbfile,timeout=3) as db:
            for name,raw in db.execute("SELECT key,value FROM ItemTable WHERE instr(CAST(value AS TEXT),?)>0",(pin,)).fetchall():
                state=json.loads(raw)
                if not isinstance(state,dict) or state.get(pin)!=session_id:continue
                assert slot not in state and matches==0
                state[slot]={"path":"upgraded.csv","bytes":sample.stat().st_size,"sha256":hashfile(sample),"registered":int(time.time()*1000)}
                updated=json.dumps(state,ensure_ascii=False,separators=(",",":"))
                db.execute("UPDATE ItemTable SET value=? WHERE key=?",(updated.encode() if isinstance(raw,bytes) else updated,name));matches+=1
    assert matches==1,"isolated old persisted pin missing"
try:
    configure(proj,fx)
    config=proj/"kilo.json";cfg=json.loads(config.read_bytes());cfg["$schema"]="https://app.kilo.ai/config.json";cfg["plugin"]=["./upgrade-seed.js"]
    config.write_text(json.dumps(cfg),encoding="utf8")
    shutil.copyfile(root/"check/upgrade-seed.js",proj/"upgrade-seed.js")
    prefs=profile/"User";prefs.mkdir(parents=True)
    (prefs/"settings.json").write_text(json.dumps({"files.simpleDialog.enable":True,"window.dialogStyle":"custom","telemetry.telemetryLevel":"off","extensions.autoUpdate":False,"update.mode":"none","workbench.startupEditor":"none","window.restoreWindows":"none","workbench.tips.enabled":False}),encoding="utf8")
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
    execute([*cli,*flags,"--install-extension",package],90)
    execute([*cli,*flags,"--install-extension",kilo],150)
    versions=[];retained=None;protected={}
    def ships(vsix, member):
        with zipfile.ZipFile(vsix) as archive:
            return "extension/"+member in archive.namelist()
    def templates(vsix):
        with zipfile.ZipFile(vsix) as archive:
            return {n:archive.read(n) for n in archive.namelist() if n.startswith("extension/starter/") and n.endswith(".md")}
    seed_index=next((i for i,prior in enumerate(packages[:-1]) if ships(prior,"session-desk.cjs")),None)
    core=os.environ.get("TEAMAGENT_CORE_UPGRADE")=="1"
    audited_ui=not core and seed_index is not None and ships(packages[-1],"profile-encoding.cjs")
    current_version=json.loads((root/"extension/package.json").read_bytes())["version"]
    portable_seed=not core and manifest(packages[0])["version"]=="1.6.0" and current_version=="1.7.0"
    if portable_seed:env["TEAMAGENT_PIN_FIXTURE"]="1"
    for idx,package in enumerate(packages):
        meta=manifest(package);version=meta["version"];assert(meta["publisher"],meta["name"])==("teamagent-local","teamagent-studio")
        execute([*cli,*flags,"--install-extension",package],110)
        listing=execute([*cli,*flags,"--list-extensions","--show-versions"])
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
        if core:audit_mode="upgrade-observe"
        if (audited_ui or core) and audit_mode:
            if audit_mode=="upgrade-seed":
                (proj/"upgraded.csv").write_bytes(b"revision-1")
            elif audit_mode=="upgrade-read":
                (proj/"upgraded.csv").write_bytes(b"revision-2")
                pref=Path(env["LOCALAPPDATA"])/"TeamAgentStudio/personal-models-v1.json"
                pref.write_bytes(bytes.fromhex("efbbbf")+pref.read_bytes())
            env["TEAM_UPGRADE_UI"]=audit_mode
            with socket.socket() as sock:sock.bind(("127.0.0.1",0));port=sock.getsockname()[1]
            extra=["--remote-debugging-address=127.0.0.1","--remote-debugging-port="+str(port)]
            log=(box/("inspect-"+version+".log")).open("wb")
            inspector=subprocess.Popen(["node",str(root/"check/inspect-editor.mjs"),str(box),str(port),str(testlab.evidence_dir()),audit_mode,version],cwd=proj,env=env,stdout=log,stderr=log)
        else:env.pop("TEAM_UPGRADE_UI",None)
        try:
            error,finished=box/("driver-"+version+".error"),box/("driver-"+version+".done")
            with (box/("code-"+version+".log")).open("wb") as logfile:
                proc=JobProcess([str(code),*flags,*extra,"--new-window","--disable-updates","--skip-welcome","--skip-release-notes","--disable-workspace-trust","--locale=zh-cn",str(proj)],cwd=proj,env=env,stdout=logfile,stderr=logfile)
                (box/"controlled.pid").write_text(str(proc.proc.pid),encoding="ascii")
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
                    proc.stop()
        finally:
            if inspector and inspector.poll() is None:inspector.terminate();inspector.wait(8)
            if log:log.close()
        stage=json.loads((box/("version-"+version+".json")).read_bytes())
        if portable_seed and idx==0:seed_fixture_record(profile,proj,stage["same_retained_session"])
        if retained is None:retained=stage["same_retained_session"]
        assert stage.pop("same_retained_session")==retained
        migrated=[]
        templates_changed = idx and templates(package) != templates(packages[idx-1])
        for path,expected in protected.items():
            previous_template = path.suffix==".md" and path.parent.name in ("agents","commands")
            if templates_changed and ships(package,"template-upgrade.cjs") and previous_template:
                assert hashfile(path)!=expected and version in path.read_text(encoding="utf-8-sig"),path.name
                migrated.append(path.name)
            else:
                assert hashfile(path)==expected,("User preferences or unrelated config changed",path.name)
        if idx and ships(package,"template-upgrade.cjs"):
            assert len(migrated)==(6 if templates_changed else 0)
            role_dir=proj/".kilo/agents"
            route=lambda n:next(x for x in (role_dir/n).read_text(encoding="utf-8-sig").splitlines() if x.startswith("model:"))
            assert route("teamagent-review.md")!=route("teamagent.md")
        stage.update({"vsix_sha256":hashfile(package),"listed_once":True,"preserved_session":True,"personal_profile_and_unrelated_config_unchanged":True,"templates_migrated":len(migrated)})
        versions.append(stage);print("Verified installed version",version,flush=True)
    result={"status":"PASS","shared_editor_profile":True,"shared_project_and_kilo_db":True,"synthetic_loopback_provider":True,"versions":versions,"company_endpoint_tested":False,"file_picker_migration_tested":bool(audited_ui and not portable_seed)}
    if audited_ui:
        assert (box/"old-baseline-confirmed").is_file()
        assert list((Path(env["LOCALAPPDATA"])/"TeamAgentStudio/encoding-backups").glob("*.json"))
        result.update({"pin_and_file_baseline_retained_across_real_VSIX_upgrade":True,"previous_file_verified_changed_in_real_handoff":True,"BOM_profile_recovered_and_backed_up":True})
        result["old_file_baseline_source"]="isolated synthetic file record seeded after the true old editor saved its pin" if portable_seed else "old editor file picker"
    target=testlab.evidence_dir()/("inplace-"+"-to-".join(v["version"] for v in versions)+".json")
    target.write_text(json.dumps(result,indent=2),encoding="utf8");print("PASS",target.name,flush=True)
finally:
    fx.close()
