"""Bounded, synthetic-only failure markers for the private acceptance run."""
from pathlib import Path
import json, os, sys, traceback

def enable():
    if os.environ.get("TEAMAGENT_PET_QA") != "1":
        return
    original=sys.excepthook
    def failure(kind,error,tb):
        frames=[Path(f.filename).name+":"+str(f.lineno) for f in traceback.extract_tb(tb)[-5:]]
        root=Path(os.environ["TEAMAGENT_LAB_RUN"])
        file={"error":kind.__name__,"frames":frames}
        msg=str(error)
        words=["personal-models-v1.json","User preferences or unrelated config changed","No upgrade receipt","before deadline","pin","timed out","ENOENT","activation","did not report","fish","column","marker","not found","failed","config","BOM"]
        file["category"]=[w for w in words if w.lower() in msg.lower()][:6]
        import re
        file["js_lines"]=re.findall(r"(?:inspect-editor\.mjs|check\.cjs|upgrade-vscode\.cjs):(\d+)",msg)[:4]
        for box in (root/"work").glob("*"):
            if box.is_dir():
                marker=box/"picker-diagnostic.json"
                if marker.is_file():file["picker"]=json.loads(marker.read_text("utf8"))
                file["milestones"]=[p.name for p in box.iterdir() if re.fullmatch(r"(?:driver|view)-[0-9.]+\.(?:ready|done|error)|old-baseline-confirmed|driver.done|editor.open|start.job|release|inspected",p.name)][:14]
                for log in list(box.glob("inspect-*.log"))+list(box.glob("driver-*.error")):
                    val=log.read_bytes()[-3200:].decode("utf-8","replace")
                    crumbs=re.findall(r"(?:inspect-editor\.mjs|check\.cjs|upgrade-vscode\.cjs):(\d+)",val)[:3]
                    if crumbs:file[log.name]=crumbs
        (root/"pet-failure.json").write_bytes(json.dumps(file,ensure_ascii=True).encode("ascii")[:1000])
        original(kind,error,tb)
    sys.excepthook=failure
