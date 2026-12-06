"""Obtain approved test inputs. All writable staging, extraction and execution are local."""
from pathlib import Path
from urllib.request import Request, urlopen
from zipfile import ZipFile
import hashlib
import json
import os
import shutil
import stat
import testlab

# Local workstation policy; this file is excluded from the repository and VSIX.
settings=Path(__file__).parent/"asset-sources.local.json"
LOCAL=json.loads(settings.read_bytes()) if settings.is_file() else {}
FORMAL=Path(LOCAL["formal"]) if LOCAL.get("formal") else None
SHARE=Path(LOCAL["approvedNas"]) if LOCAL.get("approvedNas") else None
PINS = {
    "7.8.25": {
        "vsix":"6fc18583179e652755b2c59d46320972cc21964aeef60711cc95d3b7986ee05d",
        "zip":"3d166a1f819f2783ae5bd97231f592d356a8c4b6ea478eb738c4cc3164d84033"},
    "7.8.32": {
        "vsix":"edc7640c095799666bd2fb0b6790818ea460f49ae3f8db8b9cf6f50297ef24ff",
        "zip":"5efa1066b4667d43aeb6a6719ff9310ada03b793ad9bc20c6bcbdff6affebf72"},
}
CACHE = testlab.ROOT/"assets"
MAX_ARCHIVE = 600 * testlab.MIB
MAX_EXE = 512 * testlab.MIB

def digest(stream):
    h=hashlib.sha256()
    while chunk:=stream.read(1024*1024):
        h.update(chunk)
    return h.hexdigest()

def file_digest(path):
    with path.open("rb") as f:
        return digest(f)

def approved_input(value):
    p=Path(os.path.abspath(value))
    if p.drive.upper()=="D:":
        return testlab.on_d(p)
    # Reject other shares before issuing any network filesystem call.
    if SHARE is None or not p.is_relative_to(SHARE) or p==SHARE:
        raise testlab.LabError("Asset must be on D: or within the registered NAS staging directory.")
    parts=p.relative_to(SHARE).parts
    for i in range(len(parts)+1):
        item=SHARE.joinpath(*parts[:i])
        if item.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise testlab.LabError("Redirected NAS asset refused.")
    return p

def local_input(value):
    p=approved_input(value)
    if not p.is_file():
        raise testlab.LabError("Required asset file is missing.")
    if p.drive.upper()=="D:":
        return p
    target=testlab.scratch("asset-")/p.name
    with p.open("rb") as src, target.open("xb") as dst:
        shutil.copyfileobj(src,dst,1024*1024)
    if file_digest(target)!=file_digest(p):
        raise testlab.LabError("NAS asset changed during staging.")
    return target

def sources(version):
    named=f"kilo-vscode-{version}-win32-x64.vsix"
    inbox=CACHE/"inbox"/version
    local=[(FORMAL/named,"vsix")] if FORMAL else []
    for kind in ("vsix","zip"):
        local.append((archive_cache(version,kind),"vsix" if kind=="vsix" else "zip"))
    local.extend([(inbox/named,"vsix"),(inbox/"kilo-windows-x64.zip","zip")])
    if SHARE:
        local.extend([(SHARE/named,"vsix"),(SHARE/version/named,"vsix"),(SHARE/version/"kilo-windows-x64.zip","zip")])
    return local

def locate(version):
    for item,kind in sources(version):
        try:
            if approved_input(item).is_file():
                return item,kind
        except (FileNotFoundError,NotADirectoryError):
            continue
        except OSError as error:
            if getattr(error,"winerror",None) in (53,67,1231):
                continue
            raise
    return None

def archive_cache(version,kind):
    return CACHE/"runtimes"/version/PINS[version][kind]/("official."+kind)

def extract_runtime(archive,version,kind,expected,*,keep_source=False):
    if archive.stat().st_size>MAX_ARCHIVE:
        raise testlab.LabError("Package exceeds the runtime cache size limit.")
    folder=testlab.on_d(CACHE/"runtimes"/version/expected)
    dest=testlab.on_d(folder/"kilo.exe")
    cached_archive=testlab.on_d(folder/("official."+kind))
    def existing(exe_sha):
        if not dest.is_file() or file_digest(dest)!=exe_sha:
            raise testlab.LabError("Existing runtime cache failed verification; nothing was overwritten.")
        if cached_archive.exists() and file_digest(cached_archive)!=expected:
            raise testlab.LabError("Existing source archive checksum mismatch.")
        return dest
    with archive.open("rb") as stream:
        if digest(stream)!=expected:
            raise testlab.LabError("Runtime source SHA-256 differs from the pinned release.")
        with ZipFile(stream) as z:
            if kind=="vsix":
                entries=[m for m in z.infolist() if m.filename=="extension/bin/kilo.exe"]
            else:
                entries=[m for m in z.infolist() if m.filename.rsplit("/",1)[-1].lower()=="kilo.exe" and not m.is_dir()]
            if len(entries)!=1 or not 0<entries[0].file_size<=MAX_EXE:
                raise testlab.LabError("Expected a single bounded Kilo executable.")
            with z.open(entries[0]) as member:
                exe_sha=digest(member)
            if folder.exists():
                return existing(exe_sha)
            stage=testlab.scratch("verified-bundle-")
            exe=stage/"kilo.exe"
            with z.open(entries[0]) as member,exe.open("xb") as output:
                shutil.copyfileobj(member,output,1024*1024)
        stream.seek(0)
        if keep_source:
            copy=stage/("official."+kind)
            with copy.open("xb") as output:
                shutil.copyfileobj(stream,output,1024*1024)
            if file_digest(copy)!=expected:
                raise testlab.LabError("Source changed during staging.")
        else:
            if digest(stream)!=expected:
                raise testlab.LabError("Source changed during extraction.")
        if file_digest(exe)!=exe_sha:
            raise testlab.LabError("Extracted runtime checksum mismatch.")
    testlab.on_d(folder.parent,create=True)
    try:
        stage.rename(folder)  # One same-volume no-overwrite commit for runtime and optional original.
    except OSError:
        if not folder.exists():
            raise
        return existing(exe_sha)
    return dest

def obtain(version,allow_download):
    found=locate(version)
    if found:
        path,kind=found
        staged=local_input(path)
        return extract_runtime(staged,version,kind,PINS[version][kind],keep_source=path.drive.upper()!="D:")
    if not allow_download:
        raise testlab.LabError("Pinned package absent from D: and approved NAS. Supply it or explicitly use --download.")
    archive=testlab.scratch("download-")/"kilo-windows-x64.zip"
    url=f"https://github.com/Kilo-Org/kilocode/releases/download/v{version}/kilo-windows-x64.zip"
    total=0
    with urlopen(Request(url,headers={"User-Agent":"TeamAgent-TestLab"}),timeout=45) as src,archive.open("xb") as dst:
        while block:=src.read(1024*1024):
            total+=len(block)
            if total>MAX_ARCHIVE:
                raise testlab.LabError("Download exceeded the runtime cache size limit.")
            dst.write(block)
    return extract_runtime(archive,version,"zip",PINS[version]["zip"],keep_source=True)
