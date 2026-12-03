"""Fetch the historical Windows runtime for compatibility testing, verify release digest, extract to temp."""
import hashlib,json,sys,tempfile,urllib.request,shutil
from pathlib import Path
from zipfile import ZipFile
version=sys.argv[1]; target=Path(tempfile.gettempdir()).resolve()/("teamagent-studio-kilo-"+version);target.mkdir(exist_ok=True)
data=json.load(urllib.request.urlopen("https://api.github.com/repos/Kilo-Org/kilocode/releases/tags/v"+version,timeout=25))
asset=next(a for a in data["assets"] if a["name"]=="kilo-windows-x64.zip")
archive=target/asset["name"]
def correct():
    return archive.is_file() and archive.stat().st_size==asset["size"] and "sha256:"+hashlib.file_digest(archive.open("rb"),"sha256").hexdigest()==asset["digest"]
if not correct():
    with urllib.request.urlopen(asset["browser_download_url"],timeout=60) as source, archive.with_suffix(".part").open("wb") as dest:
        shutil.copyfileobj(source,dest)
    archive.with_suffix(".part").replace(archive)
assert correct()
with ZipFile(archive) as z:
    entry=next(x for x in z.namelist() if x.rsplit("/",1)[-1].lower()=="kilo.exe")
    with z.open(entry) as src, (target/"kilo.exe").open("wb") as dst:shutil.copyfileobj(src,dst)
print(str(target/"kilo.exe"),asset["digest"],flush=True)

