"""One Windows D-drive test lifecycle for Python, Node, Chrome and VS Code."""
from contextlib import ExitStack, contextmanager
from pathlib import Path
import datetime
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import time
import uuid

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
POLICY = json.loads((HERE / "storage-policy.json").read_bytes())
ROOT = Path(POLICY["root"])
LARGE = {"editor.py", "inplace-upgrade.py", "verify_release.py", "fetch-pinned.py",
         "verify-cases.py", "specialists-native.py", "workflow-native.py", "runtime-compat.py",
         "two_colleagues.py", "session-roots.py", "protected.py", "recovery.py", "reviewer-live.py",
         "late-pending.py", "narrow.mjs", "baseline-1.5.py", "audit-workflow.py", "release-privacy.py"}
MIB = 1024 * 1024
RUN_NAME = re.compile(r"run-[0-9a-f]{32}\Z")

class LabError(RuntimeError):
    """Fixed diagnostic messages only; do not include the contents of child output."""

def on_d(path, *, create=False):
    path = Path(os.path.abspath(path))
    if os.name != "nt" or path.drive.upper() != "D:" or path.anchor.upper() != "D:\\":
        raise LabError("A local D: path is required; operation stopped.")
    if path.is_reserved() or any(":" in part or part.endswith((".", " ")) for part in path.parts[1:]):
        raise LabError("Unsupported Windows path; operation stopped.")
    for item in (*reversed(path.parents), path):
        try:
            info = item.lstat()
        except FileNotFoundError:
            if create:
                try:
                    item.mkdir()
                except FileExistsError:
                    pass
                info = item.lstat()
            else:
                continue
        if info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise LabError("A managed path contains a link or mount point; operation stopped.")
        if create and not stat.S_ISDIR(info.st_mode):
            raise LabError("A managed directory is not a directory.")
    return path

def ordinary_local(path):
    p=Path(os.path.abspath(path))
    if p.drive.upper() not in ("C:","D:"):
        raise LabError("Use an installed program on a local volume.")
    for item in (*reversed(p.parents),p):
        if item.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise LabError("Installed program location is redirected.")
    return p

def editor_program(value):
    p=ordinary_local(value)
    if p.name.lower()!="code.exe" or not p.is_file():
        raise LabError("Use a locally installed VS Code executable.")
    if p.drive.upper()=="C:":
        ok=any(x.lower() in {"program files","program files (x86)","programs"} for x in p.parts)
        if not ok or any(x.lower()=="temp" for x in p.parts):
            raise LabError("The editor must be installed locally, outside temporary storage.")
    if (p.parent/"data").is_dir():
        raise LabError("Portable editor data can override the disposable profile; use an installed editor.")
    return p

def editor_cli(code):
    # Recent VS Code stores cli.js under a build-ID. Read the installed launcher as data.
    # Execute Code.exe with an argument array; never interpolate an asset path into cmd.exe.
    code=editor_program(code)
    launcher=ordinary_local(code.parent/"bin"/"code.cmd")
    if launcher.stat().st_size>16384:
        raise LabError("Unsupported installed VS Code CLI layout.")
    command=launcher.read_text(encoding="utf-8-sig")
    match=re.search(r'"%~dp0\.\.\\((?:[0-9a-f]{5,64}\\)?resources\\app\\out\\cli\.js)"',command,re.I)
    if not match:
        raise LabError("Installed VS Code CLI module could not be identified.")
    module=ordinary_local(code.parent/match.group(1))
    if not module.is_file():
        raise LabError("Installed VS Code CLI module is missing.")
    return [str(code),str(module)]

def public_relative(value, *, file_only=False):
    if not isinstance(value,str) or not value or len(value)>600:
        raise LabError("Invalid public manifest path.")
    parts=value.split("/")
    if file_only and len(parts)!=1:
        raise LabError("Release asset name must be a basename.")
    for part in parts:
        if not part or part in {".",".."} or part.endswith((" ",".")) or re.search(r'[\\:<>"?*|\x00-\x1f]',part) or Path(part).is_reserved():
            raise LabError("Invalid public manifest path.")
        if part.casefold().endswith(".local.json") or part.casefold()==".git":
            raise LabError("Private metadata cannot be a public input.")
    return value

def check_space(min_mib):
    if os.name != "nt" or ROOT.drive.upper() != "D:" or not Path("D:/").is_dir():
        raise LabError("D: is unavailable; no test or fallback was started.")
    from windows_lab import distinct_local_drive
    if not distinct_local_drive():
        raise LabError("D: must be a local volume distinct from C:, without drive substitution.")
    try:
        available = shutil.disk_usage("D:/").free // MIB
    except OSError:
        raise LabError("D: space could not be checked; operation stopped.") from None
    if available < min_mib:
        raise LabError(f"D: needs {min_mib} MiB free; available {available} MiB. Stopped.")

def current(required=True):
    raw = os.environ.get("TEAMAGENT_LAB_RUN")
    if not raw and not required:
        return None
    if not raw:
        raise LabError("Start this helper through its managed test entry.")
    run = on_d(raw)
    try:
        parts=run.relative_to(ROOT/"runs").parts
    except ValueError:
        parts=()
    if not parts or len(parts)%2!=1 or any(not RUN_NAME.fullmatch(v) for v in parts[::2]) or any(v!="nested" for v in parts[1::2]):
        raise LabError("Unrecognised test run directory.")
    marker = on_d(run/"owner.json")
    if not marker.is_file() or marker.stat().st_size > 1024:
        raise LabError("Test run owner marker is missing.")
    owner = json.loads(marker.read_bytes())
    key=os.environ.get("TEAMAGENT_LAB_KEY","")
    if not re.fullmatch("[0-9a-f]{32}",key) or owner.get("key")!=key or owner.get("id")!=run.name:
        raise LabError("Test run ownership could not be verified.")
    return run

def inside_run(path):
    run = current()
    target = on_d(path)
    if target == run or not target.is_relative_to(run):
        raise LabError("Fixture is outside this run; operation stopped.")
    return target

def scratch(prefix):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", prefix):
        raise LabError("Invalid scratch label.")
    import tempfile
    return Path(tempfile.mkdtemp(prefix=prefix, dir=inside_run(current()/"work")))

def evidence_dir():
    return inside_run(current()/"reports")

def report_target(value):
    dest=on_d(value)
    allowed=(REPO/"evidence", REPO.parent/"验证", REPO.parent/"验收")
    if not any(dest==p or dest.is_relative_to(p) for p in allowed):
        raise LabError("Write test reports to this working copy's evidence or acceptance directory.")
    return dest

def export_to(target, directory=False):
    """Stage explicit receipts so a failing test cannot leave logs/screenshots at its destination."""
    dest = report_target(target)
    if not directory and dest.suffix.lower() not in {".json", ".md", ".png"}:
        raise LabError("Unsupported test evidence format.")
    run = current()
    key = uuid.uuid4().hex
    asset = run/"exports"/(key if directory else key+dest.suffix)
    if directory:
        asset.mkdir()
    (run/"requests"/(key+".json")).write_text(json.dumps([asset.name, str(dest), directory]),"utf8")
    return asset

def identity(path):
    s = on_d(path).stat()
    return s.st_dev, s.st_ino

def environment(run, key, entry):
    env = os.environ.copy()
    # Ignore interactive editor sockets, portable overrides and externally supplied write/cache paths.
    for name in list(env):
        if name.upper().startswith(("GIT_", "VSCODE_", "ELECTRON_", "KILO_", "OPENCODE_")) or name.upper() in {
            "NODE_OPTIONS","NODE_PATH","NPM_CONFIG_PREFIX","PYTHONPATH","PYTHONHOME","PYTHONUSERBASE",
            "TEAMAGENT_LAB_BOOT","PYLAUNCHER_ALLOW_INSTALL","PYLAUNCHER_ALWAYS_INSTALL","PIP_TARGET","PIP_PREFIX","PIP_CONFIG_FILE"}:
            env.pop(name)
    classes = {
        "tmp": "TEMP TMP TMPDIR TEMPDIR",
        "home": "HOME USERPROFILE",
        "roaming": "APPDATA VSCODE_APPDATA",
        "local": "LOCALAPPDATA",
        "config": "XDG_CONFIG_HOME",
        "state": "XDG_STATE_HOME",
        "data": "XDG_DATA_HOME",
        "cache": "XDG_CACHE_HOME",
        "cache/npm": "NPM_CONFIG_CACHE",
        "cache/pip": "PIP_CACHE_DIR",
        "cache/uv": "UV_CACHE_DIR",
        "cache/playwright": "PLAYWRIGHT_BROWSERS_PATH",
        "cache/electron": "ELECTRON_CACHE ELECTRON_BUILDER_CACHE",
        "cache/node": "NODE_COMPILE_CACHE",
        "cache/python": "PYTHONPYCACHEPREFIX",
        "cache/chromium": "PUPPETEER_CACHE_DIR",
        "cache/bun": "BUN_INSTALL_CACHE_DIR",
        "cache/nuget": "NUGET_PACKAGES",
    }
    for relative, variables in classes.items():
        path = run/relative
        path.mkdir(exist_ok=True,parents=True)
        env.update({name:str(path) for name in variables.split()})
    env.update(TEAMAGENT_LAB_RUN=str(run), TEAMAGENT_LAB_KEY=key, TEAMAGENT_LAB_ENTRY=str(entry),
               TEAMAGENT_LAB_PYTHON=sys.executable, TEAMAGENT_EVIDENCE=str(run/"reports"),
               PYTHONDONTWRITEBYTECODE="1", PYTHONNOUSERSITE="1", HOMEDRIVE="D:",
               HOMEPATH=str(run/"home")[2:], VSCODE_CRASH_REPORTER_DIRECTORY=str(run/"tmp"),
               PYTHON_MANAGER_AUTOMATIC_INSTALL="0", NPM_CONFIG_USERCONFIG=str(run/"home"/".npmrc"), GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
    return env

def clear_owned(run, expected, key, handle):
    from windows_lab import pin_directory,dispose_directory,dispose_owned_file
    # The supervisor has continuously held this non-share-delete handle since exclusive creation.
    if not RUN_NAME.fullmatch(run.name) or not run.is_relative_to(ROOT/"runs") or identity(run)!=expected:
        raise LabError("Cleanup refused: run identity changed.")
    marker = on_d(run/"owner.json")
    if not marker.is_file() or marker.stat().st_size>1024 or marker.stat().st_nlink!=1 or json.loads(marker.read_bytes())!={"id":run.name,"key":key}:
        raise LabError("Cleanup refused: owner marker changed.")

    def empty(directory):
        # The verified run and each ancestor stay pinned while we enumerate. Long backup
        # filenames need extended Win32 paths even when the directory itself is short.
        physical = Path("\\\\?\\" + str(directory))
        for child in physical.iterdir():
            member = directory / child.name
            if member==marker:
                continue
            info=child.lstat()
            if info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                if info.st_file_attributes & stat.FILE_ATTRIBUTE_DIRECTORY:
                    child.rmdir()
                else:
                    child.unlink()
            elif stat.S_ISDIR(info.st_mode):
                with pin_directory(child,owner=True) as sub_handle:
                    current = child.lstat()
                    if (current.st_dev,current.st_ino)!=(info.st_dev,info.st_ino) or not stat.S_ISDIR(current.st_mode) or current.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                        raise LabError("Cleanup refused: directory entry changed.")
                    empty(member)
                    dispose_directory(sub_handle)
            else:
                try:
                    child.unlink()
                except PermissionError:
                    if info.st_nlink!=1 or not (info.st_file_attributes & stat.FILE_ATTRIBUTE_READONLY):
                        raise
                    dispose_owned_file(child,info)
    for attempt in range(6):
        try:
            empty(run)
            break
        except OSError:
            if attempt==5:
                raise
            time.sleep(.15*(attempt+1))
    if identity(run)!=expected:
        raise LabError("Cleanup refused: final identity changed.")
    marker.unlink()
    dispose_directory(handle)

def diagnostic(entry, run_id, result, reason):
    folder = on_d(ROOT/"diagnostics", create=True)
    data = json.dumps({"entry":entry.name, "run":run_id, "exit":result, "reason":reason,
                       "utc":datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")}).encode()
    if len(data)>POLICY["maxDiagnosticBytes"]:
        raise LabError("Failure receipt exceeded the fixed ceiling.")
    for index in range(POLICY["maxDiagnosticRecords"]):
        try:
            with (folder/f"failure-{index:02}.json").open("xb") as stream:
                stream.write(data)
            return
        except FileExistsError:
            continue
    print("Diagnostic slots are full; earlier records were retained.",file=sys.stderr)

def prepare_reports(run,parent):
    """Validate the complete output set before committing; roll back this run's writes on failure."""
    work_reports = REPO/"evidence"
    stage = parent/"reports" if parent else work_reports
    targets = [(run/"reports",stage,True)]
    for request in (run/"requests").glob("*.json"):
        on_d(request)
        if not request.is_file() or request.stat().st_size>4096:
            raise LabError("Invalid staged report request.")
        name,dest,directory = json.loads(request.read_bytes())
        if Path(name).name!=name:
            raise LabError("Invalid staged report.")
        targets.append((run/"exports"/name,report_target(dest),directory))
    pending={}
    for group,(source,dest,is_directory) in enumerate(targets):
        on_d(source)
        if not source.exists():
            continue
        files = list(source.iterdir()) if is_directory else [source]
        for item in files:
            on_d(item)
            if not item.is_file() or item.suffix.lower() not in {".json",".png",".md"} or item.stat().st_nlink!=1:
                raise LabError("Only ordinary, declared report files can be published.")
            target=on_d(dest/item.name if is_directory else dest)
            if target.is_relative_to(ROOT) and not (parent and target.is_relative_to(stage)):
                raise LabError("Evidence cannot overwrite managed scratch, diagnostics or assets.")
            if parent and group>0:
                # An inner success is not permission to publish if the enclosing test later fails.
                token=uuid.uuid4().hex
                forwarded=parent/"exports"/(token+item.suffix)
                descriptor=run/"work"/("forward-"+token+".json")
                descriptor.write_text(json.dumps([forwarded.name,str(target),False]),"utf8")
                pending[forwarded]=item
                pending[parent/"requests"/(token+".json")]=descriptor
                continue
            if target in pending:
                raise LabError("Two generated reports have the same destination.")
            if target.exists():
                if not target.is_relative_to(stage) or not target.is_file() or target.stat().st_nlink!=1:
                    raise LabError("An explicit or unrelated report already exists. Choose a fresh report name.")
            pending[target]=item
    return pending

def commit_reports(pending, stage, transaction):
    # All temporary report bytes live in a fresh, pinned transaction directory.
    # The workload has already exited and its much larger run tree has been successfully removed.
    # Only this short commit is serialised. The tests and their temporary copies are independent.
    from windows_lab import report_lock
    with report_lock():
        applied=[]
        try:
            for target,item in pending.items():
                on_d(target.parent,create=True)
                on_d(target)
                backup=None
                if target.exists():
                    if not target.is_relative_to(stage) or not target.is_file() or target.stat().st_nlink!=1:
                        raise LabError("Report destination changed during publication.")
                    backup=transaction/("prior-"+uuid.uuid4().hex)
                    shutil.copyfile(target,backup)
                source_id=identity(item)
                if backup:
                    os.replace(item,target)
                else:
                    os.rename(item,target)
                applied.append((target,item,source_id,backup))
        except BaseException:
            for target,item,source_id,backup in reversed(applied):
                if identity(target)!=source_id:
                    raise LabError("Output identity changed during rollback; unrelated files were retained.") from None
                if backup:
                    os.replace(backup,target)
                else:
                    os.rename(target,item)
            raise

@contextmanager
def owned_tree(location, requested=None):
    from windows_lab import pin_directory,dispose_directory
    key=uuid.uuid4().hex
    name=requested or "run-"+uuid.uuid4().hex
    if not RUN_NAME.fullmatch(name):
        raise LabError("Invalid reserved run identifier.")
    run=location/name
    run.mkdir()
    original=identity(run)
    with pin_directory(run,owner=True) as handle:
        if identity(run)!=original:
            raise LabError("New run identity changed before initialization.")
        marker=run/"owner.json"
        try:
            marker.write_text(json.dumps({"id":run.name,"key":key}),"utf8")
        except BaseException:
            if marker.is_file() and not marker.is_symlink():
                marker.unlink()
            dispose_directory(handle)
            raise
        try:
            yield run,key
        finally:
            try:
                clear_owned(run,original,key,handle)
            except (OSError,ValueError,LabError):
                raise LabError(f"Cleanup did not complete for the owned run {run.name}; check its identity and locks.") from None

def required_space(entry,argv):
    light=False
    if entry.name in {"editor.py","inplace-upgrade.py"}:
        light=argv[5:]==["--storage-probe"]
    elif entry.name=="fetch-pinned.py":
        tail=argv[5:]
        light=len(tail)==2 and "--locate-only" in tail and bool(set(tail)&{"7.8.25","7.8.32"})
    return POLICY["startMiB"]["large" if entry.name in LARGE and not light else "light"]

def supervise(entry, argv):
    entry=Path(entry).resolve()
    if not entry.is_relative_to(HERE) or not entry.is_file():
        raise LabError("Only this working copy's test entries can be supervised.")
    check_space(required_space(entry,argv))
    parent=current(False)
    boot=os.environ.get("TEAMAGENT_LAB_BOOT") if not parent else None
    if boot:
        anticipated=ROOT/"runs"/boot/"tmp"
        if not RUN_NAME.fullmatch(boot) or any(Path(os.environ.get(k,""))!=anticipated for k in ("TEMP","TMP","TMPDIR")):
            raise LabError("Controller temporary paths differ from the reserved D-drive run.")
    result,reason,run_id=125,"setup",None
    output=b""
    truncated=False
    with ExitStack() as guards:
        from windows_lab import pin_directory,run_owned,pin_marker
        location=parent/"nested" if parent else ROOT/"runs"
        on_d(location,create=True)
        for p in reversed([location,*location.parents]):
            if p!=Path("D:/"):
                guards.enter_context(pin_directory(p,parent_owner=bool(RUN_NAME.fullmatch(p.name))))
                on_d(p)
        try:
            with ExitStack() as deliveries:
                with owned_tree(location,boot) as (run,key):
                    run_id=run.name
                    for child in ("work","reports","requests","exports","nested"):
                        (run/child).mkdir()
                    env=environment(run,key,entry)
                    print(f"TeamAgent test {entry.name}: {run}",file=sys.stderr,flush=True)
                    reason="run"
                    with pin_marker(run/"owner.json"):
                        result,output,truncated=run_owned(argv,env,lambda:check_space(POLICY["stopMiB"]))
                    pending={}
                    if result==0:
                        reason="stage_reports"
                        pending=prepare_reports(run,parent)
                        if pending:
                            transaction,_=deliveries.enter_context(owned_tree(location))
                            for dest,source in pending.items():
                                staged=transaction/(uuid.uuid4().hex+source.suffix)
                                source.rename(staged)
                                pending[dest]=staged
                    reason="cleanup"
                print(f"TeamAgent recycled {run}",file=sys.stderr,flush=True)
                if pending:
                    reason="publish"
                    commit_reports(pending,parent/"reports" if parent else REPO/"evidence",transaction)
            if result:
                reason="child_exit"
        except BaseException:
            result=125
            raise
        finally:
            if result and run_id:
                diagnostic(entry,run_id,result,reason)
                print(f"Test {entry.name} stopped ({reason}, exit {result}); raw output discarded.",file=sys.stderr)
    if result==0 and output:
        if truncated:
            print("Earlier successful test output omitted.",flush=True)
        sys.stdout.buffer.write(output)
        sys.stdout.buffer.flush()
    return result

def start(entry):
    entry=Path(entry).resolve()
    if os.environ.get("TEAMAGENT_LAB_ENTRY")==str(entry):
        import tempfile
        tempfile.tempdir=str(inside_run(current()/"tmp"))
        return
    try:
        raise SystemExit(supervise(entry,[sys.executable,"-B","-X","utf8",str(entry),*sys.argv[1:]]))
    except (OSError,LabError) as error:
        print(str(error) if isinstance(error,LabError) else f"D-drive lab unavailable ({type(error).__name__}).",file=sys.stderr)
        raise SystemExit(125)

if __name__ == "__main__":
    try:
        if len(sys.argv)<4 or sys.argv[1]!="node":
            raise LabError("Expected node <node.exe> <test entry>.")
        engine,entry,*args=sys.argv[2:]
        if Path(engine).name.lower()!="node.exe" or not Path(engine).is_file():
            raise LabError("Expected an installed local Node runtime.")
        raise SystemExit(supervise(entry,[engine,str(Path(entry).resolve()),*args]))
    except (OSError,LabError) as error:
        print(str(error) if isinstance(error,LabError) else f"D-drive lab unavailable ({type(error).__name__}).",file=sys.stderr)
        raise SystemExit(125)
