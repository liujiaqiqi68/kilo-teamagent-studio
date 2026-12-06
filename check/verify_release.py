"""Validate the delivered bytes and run native compatibility and desktop checks on disconnected synthetic fixtures."""
import testlab
testlab.start(__file__)
from materials import local_input
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from zipfile import ZipFile
import hashlib,json,os,subprocess,sys
root=Path(__file__).resolve().parents[1];check=root/"check";ev=testlab.evidence_dir()
code=testlab.editor_program(sys.argv[1]); kilo_vsix,kilo25,kilo32=map(local_input,sys.argv[2:5])
python=[sys.executable,"-B","-X","utf8"]
def run(args):
    subprocess.run(list(map(str,args)),check=True,timeout=380,cwd=root)
def desktop():
    for flag in (["--desk"],["--fresh"],["--rebind"],[],["--fleet"]):
        run(python+[check/"editor.py",code,kilo_vsix]+flag)
def native():
    if len(sys.argv)>5:
        for version in (kilo25,kilo32):run(python+[check/"session-roots.py",version,local_input(sys.argv[5])])
    run(python+[check/"two_colleagues.py",kilo25,kilo32])
    run(python+[check/"recovery.py",kilo32])
    run(python+[check/"protected.py",kilo25,49])
    run(python+[check/"protected.py",kilo32,6,"--approval","--restart"])
ev.mkdir(exist_ok=True)
version=json.loads((root/"extension/package.json").read_bytes())["version"]
dist=root/"dist"
vsix=dist/("TeamAgent-Studio-"+version+".vsix")
zip_path=dist/("TeamAgent-Studio-"+version+"-offline.zip")
def digest(data):return hashlib.sha256(data).hexdigest()
def sums(raw):return {name:sha for sha,name in (line.split("  ",1) for line in raw.splitlines())}
vhash=digest(vsix.read_bytes());zhash=digest(zip_path.read_bytes())
assert sums((dist/"SHA256SUMS.txt").read_text())=={vsix.name:vhash,zip_path.name:zhash}
with ZipFile(zip_path) as z:
    assert z.testzip() is None and len(z.namelist())==6
    assert z.read("TeamAgent-Companion.html")==(dist/"TeamAgent-Companion.html").read_bytes()
    assert z.read("visual-check.png")== (root/"assets/visual-check.png").read_bytes()
    assert z.read("LICENSE.txt")== (root/"LICENSE").read_bytes()
    assert z.read("QUICKSTART.md")== (root/"docs/quickstart.md").read_bytes()
    assert digest(z.read(vsix.name))==vhash
    assert sums(z.read("SHA256SUMS.txt").decode())=={n:digest(z.read(n)) for n in z.namelist() if n!="SHA256SUMS.txt"}
with ZipFile(vsix) as z:
    assert z.testzip() is None
    mapping={"extension/LICENSE.txt":root/"LICENSE","extension/README.md":root/"docs/quickstart.md"}
    for name in z.namelist():
        if name.startswith("extension/"):assert z.read(name)==mapping.get(name,root/name).read_bytes()
run(["node",check/"handoff-check.cjs"])
run(["node",check/"host-check.cjs"])
run(["node",check/"effort-regression.cjs"])
with ThreadPoolExecutor(2) as pool:
    pending=[pool.submit(native),pool.submit(desktop)]
    for f in pending:f.result()
results=[json.loads((ev/n).read_text(encoding="utf-8")) for n in ("protected-7.8.25-50children.json","protected-7.8.32-approval-restart.json","editor-smoke.json","editor-fleet.json","editor-first-run.json","host-regression.json","two-colleagues.json","editor-rebind.json","recovery.json")]
assert all(r["status"]=="PASS" for r in results)
result={"status":"PASS","vsix_bytes":vsix.stat().st_size,"vsix_sha256":vhash,"zip_bytes":zip_path.stat().st_size,"zip_sha256":zhash,"real_kilo_versions":["7.8.25","7.8.32"],"editor":"VS Code / Windows, official Kilo 7.8.32","editor_finished_children":results[3]["finished_children"],"editor_observed_peak":results[3]["observed_peak"],"network":"synthetic providers on loopback, external traffic through deliberately unavailable proxy","company_gateway_verified":False}
assert json.loads((ev/"effort-regression.json").read_text())["status"]=="PASS"
assert results[6]["native_variants_verified_on_wire"] and results[6]["catalog_read_from_installed_Kilo"]
result.update({"same_project_two_private_alias_sets":True,"editor_personal_rebind":True,"read_only_failure_drill":True,"native_variants_verified_on_wire":True,"per_user_effort":True})
result["editor_session_desk"]=json.loads((ev/"editor-session-desk.json").read_bytes())["status"]
result["file_evidence"]=json.loads((ev/"handoff-check.json").read_bytes())["status"]
if len(sys.argv)>5:
    result["two_roots_and_real_1_3_1_upgrade"]={v:json.loads((ev/("sessions-"+v+".json")).read_bytes())["status"] for v in ("7.8.25","7.8.32")}
(ev/"release.json").write_text(json.dumps(result,indent=2),encoding="utf-8");print("Release PASS",result,flush=True)

