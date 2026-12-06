"""Run read-only release checks using real Kilo. Outputs are local and synthetic."""
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import testlab
testlab.start(__file__)
from materials import local_input
from argparse import ArgumentParser
import json,os,subprocess
args=ArgumentParser()
args.add_argument("--source",required=True,type=Path,help="Unmodified extension/source checkout with check/fixture.py")
args.add_argument("--kilo",required=True,type=Path,help="Path to the official Kilo Windows executable")
args.add_argument("--out",type=Path,help="Directory for the successful summary only; the fixture stays in the managed lab")
args.add_argument("--case",choices=("all","multi","leaf"),default="all")
args.add_argument("--leaf-observe",type=int,default=18,help="Maximum observation window in seconds for event or TTL repair")
cfg=args.parse_args()
src=testlab.on_d(cfg.source);exe=local_input(cfg.kilo)
out=testlab.scratch("teamagent-independent-session-")
summary_target=(testlab.export_to(cfg.out/"review-summary.json") if cfg.out else testlab.evidence_dir()/"review-summary.json")
print("Synthetic run:",out,flush=True)
env={**os.environ,"PYTHONDONTWRITEBYTECODE":"1"}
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
summary_target.write_text(json.dumps(summary,indent=2),encoding="utf8")
print(json.dumps(summary,indent=2),flush=True)
raise SystemExit(0 if summary["pass"] else 1)
