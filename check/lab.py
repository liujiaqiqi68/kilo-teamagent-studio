"""Isolated Windows Kilo test profiles with loopback-only model providers."""
from pathlib import Path
import json, os, subprocess, sys
import testlab
import fixture

def make_env(work):
    testlab.inside_run(work)
    env={k:v for k,v in os.environ.items() if not k.upper().startswith(("KILO_","OPENCODE_","ANTHROPIC_","OPENAI_","AZURE_OPENAI_","DEEPSEEK_"))}
    for k,sub in {"USERPROFILE":"home","HOME":"home","APPDATA":"roaming","LOCALAPPDATA":"local","XDG_CONFIG_HOME":"config","XDG_STATE_HOME":"state","XDG_DATA_HOME":"data","XDG_CACHE_HOME":"cache"}.items():
        path=work/sub;path.mkdir(exist_ok=True);env[k]=str(path)
    env.update({"HOMEDRIVE":"D:", "HOMEPATH":str(work/"home")[2:]})
    env.update({"KILO_TEST_HOME":str(work/"home"),"OPENCODE_TEST_HOME":str(work/"home"),"KILO_DISABLE_TELEMETRY":"1","KILOCODE_TELEMETRY_OPTOUT":"1"})
    for f in ("DISABLE_MODELS_FETCH","DISABLE_AUTOUPDATE","DISABLE_DEFAULT_PLUGINS","DISABLE_CLAUDE_CODE","DISABLE_EXTERNAL_SKILLS","DISABLE_LSP_DOWNLOAD","DISABLE_CHANNEL_DB","EXPERIMENTAL_DISABLE_FILEWATCHER"):
        env["KILO_"+f]="1"
    env.update({"HTTP_PROXY":"http://127.0.0.1:1","HTTPS_PROXY":"http://127.0.0.1:1","ALL_PROXY":"http://127.0.0.1:1",
                "NO_PROXY":"127.0.0.1,localhost","DO_NOT_TRACK":"1"})
    return env

def isolate_project(project):
    testlab.inside_run(project)
    if not (project/".git").exists():
        subprocess.run(["git","-c","init.defaultBranch=fixture","init","--quiet",str(project)],check=True,stdout=subprocess.DEVNULL)

def configure(project,f):
    isolate_project(project)
    lead="/".join(fixture.ROUTES["A"])
    cfg={"model":lead,"small_model":lead,"shared_agent_board":True,"enabled_providers":[],"provider":{}}
    for (route,(provider,model)),srv in zip(fixture.ROUTES.items(),f.servers):
        cfg["enabled_providers"].append(provider)
        cfg["provider"][provider]={"npm":"@ai-sdk/openai-compatible","name":provider,"options":{"baseURL":f"http://127.0.0.1:{srv.server_port}/v1","apiKey":f.secrets[route]},
           "models":{model:{"name":model,"reasoning":True,"attachment":route=="B","tool_call":True,
               "modalities":{"input":["text","image"] if route=="B" else ["text"],"output":["text"]},"limit":{"context":128000,"output":8192},
               "variants":{v:{"reasoningEffort":v} for v in ("max","high","low")}}}}
    (project/"kilo.json").write_text(json.dumps(cfg),encoding="utf-8")

def editor_layout(prefix,profile_name):
    box=testlab.scratch(prefix)
    profile,extensions=box/profile_name,box/"extensions"
    profile.mkdir();extensions.mkdir()
    return box, profile, extensions, ["--user-data-dir",str(profile),"--extensions-dir",str(extensions)]

def storage_probe(box,profile,extensions,flags,env):
    if sys.argv[1:]!=["--storage-probe"]:
        return
    # Use the same flags, environment and paths as an installation without invoking an editor.
    code = """
import json, os, tempfile
from pathlib import Path
leaf = Path(tempfile.mkdtemp(prefix="child-", dir=tempfile.gettempdir()))
keys = ("TEMP", "TMP", "TMPDIR", "NPM_CONFIG_CACHE", "XDG_CACHE_HOME", "PLAYWRIGHT_BROWSERS_PATH")
print(json.dumps([str(leaf)] + [os.environ[key] for key in keys]))
"""
    paths=json.loads(subprocess.check_output([sys.executable,"-B","-c",code],env=env))
    for path in [box,profile,extensions,*paths]:
        assert testlab.inside_run(path).is_dir()
    assert flags==["--user-data-dir",str(profile),"--extensions-dir",str(extensions)]
    print(json.dumps({"case":"storage-probe","run":str(testlab.current()),"scratch":str(box),
                      "profile":str(profile),"extensions":str(extensions),"child_tmp":paths[0],
                      "temp":paths[1],"tmp":paths[2],"tmpdir":paths[3],"npm":paths[4],"xdg_cache":paths[5],
                      "browser_cache":paths[6],"editor_launched":False}),flush=True)
    raise SystemExit(0)
