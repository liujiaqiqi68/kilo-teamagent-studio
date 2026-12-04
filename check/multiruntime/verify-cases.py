"""Run read-only release checks using real Kilo. Outputs are local and synthetic."""
from argparse import ArgumentParser
from pathlib import Path
import json,os,subprocess,sys,tempfile
args=ArgumentParser()
args.add_argument("--source",required=True,type=Path,help="Unmodified extension/source checkout with check/fixture.py")
args.add_argument("--kilo",required=True,type=Path,help="Path to the official Kilo Windows executable")
args.add_argument("--out",type=Path,help="Create a new run directory here; must not already exist")
args.add_argument("--case",choices=("all","multi","leaf"),default="all")
args.add_argument("--leaf-observe",type=int,default=18,help="Maximum observation window in seconds for event or TTL repair")
cfg=args.parse_args()
src=cfg.source.resolve(strict=True);exe=cfg.kilo.resolve(strict=True)
if cfg.out is None: out=Path(tempfile.mkdtemp(prefix="teamagent-independent-session-")).resolve()
else:
    out=cfg.out.resolve()
    if out==src or src in out.parents:args.error("Use a new temporary output directory outside the source tree")
    out.mkdir(parents=True,exist_ok=False)
print("Synthetic run:",out,flush=True)
env={**os.environ,"PYTHONDONTWRITEBYTECODE":"1","TEMP":str(out),"TMP":str(out)}
checks={}
versions=set()
def run(case,script,*extra):
    sub=out/case;sub.mkdir()
    cmd=[sys.executable,"-B","-u",str(Path(__file__).resolve().with_name(script)),str(sub),str(src),str(exe),*extra]
    subprocess.run(cmd,env=env,check=True)
    return json.loads((sub/"result.json").read_bytes())
if cfg.case in ("all","multi"):
    m=run("multi","live-multi.py");r=m["rootB"]
    versions.add(m["kilo"])
    assert m["kilo_oracle_before"]=={"A":0,"B":1,"AseesB":True} and m["control"]=={"stillBlocked":1,"completed":False}
    checks["otherRootShowsOnePendingOnBothPanels"]=all(v["rootAttention"].get(r)==1 for v in m["bothPinnedA"])
    checks["currentRootShowsApprovalOnBothPanels"]=all(v["rootAttention"].get(r)==1 and "approval" in v["children"] for v in m["bothPinnedB"])
    checks["autoShowsActiveRootAndApprovalOnBothPanels"]=all(v["rootAttention"].get(r)==1 and "approval" in v["children"] and v["rootId"]==r for v in m["bothAuto"])
    checks["replyClearsBothPanels"]=all(v["rootAttention"].get(r)==0 and v["root"]=="finished" and v["children"]==["finished"] for v in m["bothAfterReply"])
    checks["noSetupNoticeDuringHealthySwitches"]=not any(m["spuriousStartupAfterReady"].values())
if cfg.case in ("all","leaf"):
    l=run("leaf","live-leaf.py",str(cfg.leaf_observe))
    versions.add(l["kilo"])
    assert l["leafUpdatedBefore"]==l["leafUpdatedAfter"] and l["kiloChildren"]==[{"id":l["grandchild"],"parent":l["leaf"]}]
    checks["grandchildVisibleBeforeRestart"]=any(d["id"]==l["grandchild"] for d in l["liveLastTree"])
    checks["coldStartMatchesKiloChildren"]=len(l["afterColdStartTree"])==2
summary={"kilo_versions":sorted(versions),"checks":checks,"pass":all(checks.values())}
(out/"review-summary.json").write_text(json.dumps(summary,indent=2),encoding="utf8")
print(json.dumps(summary,indent=2),flush=True)
raise SystemExit(0 if summary["pass"] else 1)
