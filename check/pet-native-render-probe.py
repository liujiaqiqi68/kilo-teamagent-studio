"""Verify the actual shipped desktop program on an unshown, owned Windows window."""
from pathlib import Path
import hashlib
import json
import os
import shutil
import subprocess
import testlab

testlab.start(__file__)
base = Path(__file__).resolve().parents[1]
work = testlab.scratch("pet-render-")
cc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
product = base / "extension/desktop/TeamAgent-Pet.exe"
assets = base / "extension/desktop"
for name in ("portraits.png", "pet-fx.png", "pet-motion.png", "pet-balloon.png"):
    # Test only release file layout; omitted bundle assets must fail.
    if not (assets / name).is_file():
        raise RuntimeError("Missing release render asset: " + name)

probe = work / "render-probe.exe"
subprocess.run([str(cc), "/nologo", "/noconfig", "/target:exe", "/optimize+",
                "/codepage:65001", "/utf8output", "/out:"+str(probe), "/r:System.dll",
                "/r:System.Core.dll", "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll",
                "/r:System.Web.Extensions.dll", str(Path(__file__).with_name("pet-native-render-probe.cs"))],
               check=True, cwd=work)
sheet = work / "pet-render-contact.png"
result = subprocess.run([str(probe), str(product), str(assets), str(sheet)],
                        cwd=work, capture_output=True, timeout=20)
if result.returncode:
    # On failure the supervisor discards raw child output.
    print(result.stderr.decode(errors="replace")[-2500:],flush=True)
    raise RuntimeError("Native render probe failed.")
report = json.loads(result.stdout)
report["exe_sha256"] = hashlib.sha256(product.read_bytes()).hexdigest()
report["cs_sha256"] = hashlib.sha256((base/"desktop/FishPet.cs").read_bytes()).hexdigest()
report["asset_sha256"] = {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(assets.glob("*.png"))}
report["sheet_sha256"] = hashlib.sha256(sheet.read_bytes()).hexdigest()
reports = testlab.evidence_dir()
(reports/"native-interaction-render.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
shutil.copyfile(sheet, reports/"native-interaction-contact.png")
print(json.dumps(report,ensure_ascii=False))

