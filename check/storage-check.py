"""Small storage acceptance test. No editor, browser, business files or remote services are used."""
from pathlib import Path
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import time
from unittest.mock import patch
from zipfile import ZipFile

import materials
import testlab
testlab.start(__file__)

def must_refuse(operation):
    try:
        operation()
    except testlab.LabError:
        return
    raise AssertionError("Unsafe operation accepted.")

def failed_worker():
    root=testlab.current()
    outer=root.parent.parent
    assert root.parent.name=="nested" and outer.is_relative_to(testlab.ROOT/"runs")
    sentinel=testlab.on_d(outer/"work"/"sibling-marker")
    assert (sentinel/"marker").is_file()
    box=testlab.scratch("failure-")
    (box/"private.log").write_text("fixture-private-canary\n"*2000)
    env={**os.environ,"TA_LINK":str(box/"link"),"TA_MARKER":str(sentinel)}
    subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-Command",
                    "New-Item -ItemType Junction -Path $env:TA_LINK -Target $env:TA_MARKER -ErrorAction Stop | Out-Null"],
                   env=env,check=True)
    holder=subprocess.Popen([sys.executable,"-B","-c",
        "from pathlib import Path;import sys,time;p=Path(sys.argv[1]);f=(p/'hold').open('wb');(p/'ready').touch();time.sleep(60)",str(box)])
    until=time.monotonic()+5
    while not (box/"ready").exists() and holder.poll() is None and time.monotonic()<until:
        time.sleep(.025)
    assert (box/"ready").exists()
    # Minimal synthetic witness in the supervisor's own disposable directory.
    (sentinel/"witness.json").write_text(json.dumps([str(root),holder.pid]),"utf8")
    (testlab.evidence_dir()/"partial.json").write_text('{"private":"fixture-private-canary"}',"utf8")
    print("fixture-private-canary",flush=True)
    raise SystemExit(23)

if "--nested-export" in sys.argv:
    output=testlab.export_to(sys.argv[-1])
    output.write_text('{"ok":true}',"utf8")
    raise SystemExit(0)
if "--outer-failure" in sys.argv:
    code=testlab.supervise(__file__,[sys.executable,"-B","-X","utf8",str(Path(__file__).resolve()),"--nested-export",sys.argv[-1]])
    assert code==0 and not Path(sys.argv[-1]).exists()
    raise SystemExit(28)
if "--failure-worker" in sys.argv:
    failed_worker()

base=testlab.current()
rows={}
for name in ("editor.py","inplace-upgrade.py"):
    proc=subprocess.run([sys.executable,"-B","-X","utf8",str(testlab.HERE/name),"--storage-probe"],
                        check=True,capture_output=True,encoding="utf8")
    row=json.loads(proc.stdout)
    assert row["case"]=="storage-probe" and not row["editor_launched"]
    run=Path(row["run"])
    assert run.is_relative_to(base/"nested")
    for k in ("scratch","profile","extensions","child_tmp","temp","tmp","tmpdir","npm","xdg_cache","browser_cache"):
        assert Path(row[k]).is_relative_to(run) and not Path(row[k]).exists()
    assert row["temp"]==row["tmp"]==row["tmpdir"] and not run.exists()
    row["recycled"]=True
    rows[name]=row

node=subprocess.run(["node",str(testlab.HERE/"handoff-check.cjs")],capture_output=True,encoding="utf8",check=True)
node_runs=[line.split(": ",1)[1] for line in node.stderr.splitlines() if line.startswith("TeamAgent test ")]
assert len(node_runs)==1 and not Path(node_runs[0]).exists()
assert "PASS" in node.stdout and (testlab.evidence_dir()/"handoff-check.json").is_file()
rows["actual_node_handoff"]={"run":node_runs[0],"passed":True,"recycled":True}

before=set((base/"nested").iterdir())
with patch("testlab.shutil.disk_usage",return_value=shutil._ntuple_diskusage(1024,1024,0)):
    must_refuse(lambda:testlab.supervise(__file__,[sys.executable,"-B","-c","raise SystemExit(1)"]))
with patch.object(testlab,"ROOT",Path("Q:/not-the-test-drive")):
    must_refuse(lambda:testlab.check_space(1))
must_refuse(lambda:testlab.export_to("C:/not-allowed/test-result.json"))
must_refuse(lambda:materials.approved_input(r"\\unregistered.invalid\not-authorized\dummy.zip"))
assert set((base/"nested").iterdir())==before
rows["no_fallback"]={"low_space_simulated":True,"unavailable_drive_simulated":True,"C_output_refused":True,"unapproved_NAS_refused_without_IO":True}

source=testlab.scratch("materials-")/"sample.vsix"
with ZipFile(source,"w") as z:
    z.writestr("extension/bin/kilo.exe",b"synthetic fixture bytes, not executable"*100)
original=materials.file_digest(source)
with patch.object(materials,"CACHE",testlab.scratch("cache-")):
    exe=materials.extract_runtime(source,"fixture","vsix",original)
    mtime=exe.stat().st_mtime_ns
    assert materials.extract_runtime(source,"fixture","vsix",original)==exe and exe.stat().st_mtime_ns==mtime
    must_refuse(lambda:materials.extract_runtime(source,"fixture","vsix","0"*64))
    assert len(list(materials.CACHE.rglob("kilo.exe")))==1
rows["materials"]={"synthetic_archive_sha256":original,"cache_reused":True,"wrong_checksum_refused":True,"downloaded_bytes":0}

sentinel=base/"work"/"sibling-marker";sentinel.mkdir()
(sentinel/"marker").write_bytes(b"untouched sibling")
notes=testlab.ROOT/"diagnostics"
existing=set(notes.glob("failure-*.json"))
code=testlab.supervise(__file__,[sys.executable,"-B",str(Path(__file__).resolve()),"--failure-worker"])
assert code==23
from windows_lab import exited
run_name,pid=json.loads((sentinel/"witness.json").read_bytes())
assert exited(pid), "The original owned process is still running"
assert not Path(run_name).exists() and (sentinel/"marker").read_bytes()==b"untouched sibling"
assert not (testlab.evidence_dir()/"partial.json").exists()
new=set(notes.glob("failure-*.json"))-existing
# Inspect only receipts created by this test; other concurrent users' records may exist.
mine=[p for p in new if json.loads(p.read_bytes()).get("run")==Path(run_name).name]
if mine:
    payload=mine[0].read_bytes()
    assert len(payload)<=testlab.POLICY["maxDiagnosticBytes"] and b"canary" not in payload and b"private.log" not in payload
    assert set(json.loads(payload))=={"entry","run","exit","reason","utc"}
else:
    assert all((notes/f"failure-{i:02}.json").exists() for i in range(testlab.POLICY["maxDiagnosticRecords"]))
rows["failure"]={"run":run_name,"child_pid":pid,"child_exit_observed_by_OS":True,"exit":code,"recycled":True,"junction_target_preserved":True,
                 "partial_report_discarded":True,"diagnostic_bytes":mine[0].stat().st_size if mine else 0,
                 "max_diagnostic_bytes":testlab.POLICY["maxDiagnosticBytes"],"raw_logs_retained":False}

receipt=testlab.REPO/"evidence"/(base.name+"-unpublished.json")
assert not receipt.exists()
code=testlab.supervise(__file__,[sys.executable,"-B","-X","utf8",str(Path(__file__).resolve()),"--outer-failure",str(receipt)])
assert code==28 and not receipt.exists()
rows["nested_explicit_report"]={"discarded_after_outer_failure":True}
real_clear=testlab.clear_owned
before_requests=set((base/"requests").iterdir())
def simulated_cleanup_failure(run,identity,key,handle):
    primary=(run/"reports").is_dir()
    real_clear(run,identity,key,handle)
    if primary:
        raise testlab.LabError("Synthetic cleanup acknowledgement failure.")
with patch.object(testlab,"clear_owned",simulated_cleanup_failure):
    must_refuse(lambda:testlab.supervise(__file__,[sys.executable,"-B","-X","utf8",str(Path(__file__).resolve()),"--nested-export",str(receipt)]))
assert not receipt.exists() and set((base/"requests").iterdir())==before_requests
assert set((base/"nested").iterdir())==before
rows["cleanup_failure_discards_staged_receipts"]=True
with patch.dict(os.environ,{"GIT_DIR":"C:/synthetic-forbidden","GIT_WORK_TREE":"C:/synthetic-forbidden","GIT_OBJECT_DIRECTORY":"C:/synthetic-forbidden","GIT_CONFIG_COUNT":"1"}):
    env=testlab.environment(base,"0"*32,Path(__file__))
    assert {k for k in env if k.upper().startswith("GIT_")}=={"GIT_CONFIG_NOSYSTEM","GIT_CONFIG_GLOBAL"}
    assert env["GIT_CONFIG_GLOBAL"]==os.devnull
rows["inherited_git_routes_removed"]=True
for bad in ["../x","C:/outside.txt","nested/..","folder/x:data","private.local.json",r"\\other.invalid\dir\x","NUL"]:
    must_refuse(lambda bad=bad:testlab.public_relative(bad))
rows["invalid_public_metadata_paths_rejected"]=True
for fn in ["editor.py","inplace-upgrade.py"]:
    entry=testlab.HERE/fn; prefix=[sys.executable,"-B","-X","utf8",str(entry)]
    assert testlab.required_space(entry,prefix+["--storage-probe"])==1024
    for args in [["Code.exe","case.vsix","--storage-probe"],["--locate-only"]]:
        assert testlab.required_space(entry,prefix+args)==8192
rows["large_threshold_cannot_be_lowered_by_trailing_flag"]=True
fake=testlab.scratch("program-")/"Team Agent & CLI";fake.mkdir()
(fake/"Code.exe").touch();(fake/"bin").mkdir()
cli=fake/"abc1234/resources/app/out/cli.js";cli.parent.mkdir(parents=True);cli.touch()
(fake/"bin/code.cmd").write_text(r'"%~dp0..\Code.exe" "%~dp0..\abc1234\resources\app\out\cli.js" %*',"utf8")
assert testlab.editor_cli(fake/"Code.exe")==[str(fake/"Code.exe"),str(cli)]
rows["cli_no_batch_for_spaces_and_metacharacters"]=True

nested = base / "nested"
nested.mkdir(exist_ok=True)
with testlab.owned_tree(nested) as (long_run, _key):
    logical = long_run / ("directory-" + "a"*88) / ("directory-" + "b"*88)
    extended = Path("\\\\?\\" + str(logical))
    extended.mkdir(parents=True)
    long_file = extended / ("backup-" + "c"*125)
    long_file.write_bytes(b"synthetic")
    assert len(str(logical)) > 260 and long_file.read_bytes() == b"synthetic"
    import windows_lab
    os.chmod(long_file, stat.S_IREAD)
    other = extended / "separate-sentinel"
    other.write_bytes(b"keep")
    try:
        windows_lab.dispose_owned_file(long_file, other.lstat())
    except ValueError:
        pass
    else:
        raise AssertionError("A mismatched leaf identity was accepted.")
    assert long_file.read_bytes() == b"synthetic" and other.read_bytes() == b"keep"
    second_name = extended / "second-sentinel-name"
    os.link(other, second_name)
    try:
        windows_lab.dispose_owned_file(second_name, second_name.lstat())
    except ValueError:
        pass
    else:
        raise AssertionError("A multiply-linked leaf was accepted.")
    assert other.read_bytes() == second_name.read_bytes() == b"keep"

assert not long_run.exists()
rows["long_backup_names_recycled"]=True

result={"status":"PASS","dedicated_root":str(testlab.ROOT),"outer_run":str(base),"heavy_integrations":False,"cases":rows}
(testlab.evidence_dir()/"storage-smoke.json").write_text(json.dumps(result,ensure_ascii=False,indent=2),"utf8")
print("PASS storage probes, real Node handoff, cache, space/drive guard and owned process cleanup.",flush=True)
