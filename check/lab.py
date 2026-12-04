"""Isolated Windows Kilo test profiles with loopback-only model providers."""
from pathlib import Path
import json, os, subprocess, tempfile
import fixture

def make_env(work):
    env={k:v for k,v in os.environ.items() if not k.upper().startswith(("KILO_","OPENCODE_","ANTHROPIC_","OPENAI_","AZURE_OPENAI_","DEEPSEEK_"))}
    for k,sub in {"USERPROFILE":"home","HOME":"home","APPDATA":"roaming","LOCALAPPDATA":"local","XDG_CONFIG_HOME":"config","XDG_STATE_HOME":"state","XDG_DATA_HOME":"data","XDG_CACHE_HOME":"cache"}.items():
        path=work/sub;path.mkdir(exist_ok=True);env[k]=str(path)
    env.update({"KILO_TEST_HOME":str(work/"home"),"OPENCODE_TEST_HOME":str(work/"home"),"KILO_DISABLE_TELEMETRY":"1","KILOCODE_TELEMETRY_OPTOUT":"1"})
    for f in ("DISABLE_MODELS_FETCH","DISABLE_AUTOUPDATE","DISABLE_DEFAULT_PLUGINS","DISABLE_CLAUDE_CODE","DISABLE_EXTERNAL_SKILLS","DISABLE_LSP_DOWNLOAD","DISABLE_CHANNEL_DB","EXPERIMENTAL_DISABLE_FILEWATCHER"):
        env["KILO_"+f]="1"
    env.update({"HTTP_PROXY":"http://127.0.0.1:1","HTTPS_PROXY":"http://127.0.0.1:1","ALL_PROXY":"http://127.0.0.1:1",
                "NO_PROXY":"127.0.0.1,localhost","DO_NOT_TRACK":"1"})
    return env

def isolate_project(project):
    # A fixture inside Windows %TEMP% otherwise inherits .kilo/.kilocode in the real user's ancestor folders.
    if not project.resolve().is_relative_to(Path(tempfile.gettempdir()).resolve()):
        raise ValueError("Isolated Kilo tests require a temporary project")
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
