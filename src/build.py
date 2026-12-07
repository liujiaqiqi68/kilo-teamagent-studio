"""Build the Windows VSIX and its portable offline ZIP using only the Python standard library."""
from hashlib import sha256
from pathlib import Path
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
import argparse
import json
import struct
import base64

ROOT = Path(__file__).resolve().parents[1]
EXT = ROOT / "extension"
DIST = ROOT / "dist"
QUICKSTART = ROOT / "docs" / "quickstart.md"
def archive(path, contents):
    with ZipFile(path, "w") as packed:
        for name in sorted(contents):
            info = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            packed.writestr(info, contents[name], compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(path) as packed:
        assert packed.testzip() is None
        assert all(packed.read(name) == data for name, data in contents.items())

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--custom-portraits", action="store_true", help="Use dist/custom-portraits.png and write only into dist/personal")
    args = parser.parse_args()
    dest = DIST/"personal" if args.custom_portraits else DIST
    dest.mkdir(parents=True, exist_ok=True)
    portrait_file = DIST/"custom-portraits.png" if args.custom_portraits else EXT/"desktop/portraits.png"
    with portrait_file.open("rb") as stream:
        portraits = stream.read(32 * 1024 * 1024 + 1)
    if len(portraits) > 32 * 1024 * 1024 or portraits[:8] != bytes.fromhex("89504e470d0a1a0a") or len(portraits) < 24 or portraits[12:16] != b"IHDR" or struct.unpack(">II",portraits[16:24]) != (4704,256):
        raise ValueError("Expected a 4704 by 256 PNG atlas under 32 MiB")
    encoded_atlas = base64.b64encode(portraits).decode("ascii")
    effects = {name:(ROOT/"assets"/("pet-"+name+".png")).read_bytes() for name in ("fx","motion","balloon")}
    def embed_effects(page):
        marker = "/*__PET_GESTURES__*/"
        if page.count(marker) != 1:
            raise ValueError("Expected one shared pet gesture script per page")
        page = page.replace(marker, (ROOT/"src/ui/pet-gesture.js").read_text(encoding="utf-8"))
        for name, data in effects.items():
            marker = "/*__PET_" + name.upper() + "__*/"
            if marker in page:
                page = page.replace(marker, base64.b64encode(data).decode("ascii"))
        return page
    src = ROOT / "src" / "ui"
    html = (src / "layout.html").read_text(encoding="utf-8")
    for marker, name in (("FISH_MARKUP", "fish.html"), ("FISH_STYLE", "fish.css"), ("FISH_SCRIPT", "fish.js")):
        token = "/*__" + marker + "__*/"
        assert html.count(token) == 1
        html = html.replace(token, (src / name).read_text(encoding="utf-8"))
    assert html.count("/*__PET_ATLAS__*/")==1 and html.count("/*__PET_STATE__*/")==1
    html=html.replace("/*__PET_ATLAS__*/",encoded_atlas)
    html=html.replace("/*__PET_STATE__*/",(EXT/"fish-state.cjs").read_text(encoding="utf-8"))
    for marker, name in (("STYLE","style.css"), ("ART","art.js"), ("FLEET","fleet.js"), ("APP","room.js")):
        html = html.replace("/*__" + marker + "__*/", (src / name).read_text(encoding="utf-8"))
    assert "acquireVsCodeApi()" in html and "fetch(" not in html
    board = embed_effects(html).encode("utf-8")
    if not args.custom_portraits:
        (EXT / "board.html").write_bytes(board)
    demo = (src/"companion-demo.html").read_text(encoding="utf-8")
    for token, value in (("/*__PET_ATLAS__*/", encoded_atlas), ("/*__PET_STATE__*/", (EXT/"fish-state.cjs").read_text(encoding="utf-8"))):
        if demo.count(token) != 1:
            raise ValueError(f"Missing or duplicate demo placeholder: {token}")
        demo = demo.replace(token, value)
    demo = embed_effects(demo)
    (dest/"TeamAgent-Companion.html").write_bytes(demo.encode("utf-8"))
    pkg = json.loads((EXT / "package.json").read_bytes())
    version = pkg["version"]
    manifest = f'''<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
<Metadata><Identity Language="zh-CN" Id="{pkg['name']}" Version="{version}" Publisher="{pkg['publisher']}"/>
<DisplayName>{escape(pkg['displayName'])}</DisplayName><Description xml:space="preserve">{escape(pkg['description'])}</Description>
<Categories>Visualization,Other</Categories><Tags>kilo,teamagent,agents</Tags>
<Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="{pkg['engines']['vscode']}"/>
<Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>
<Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="{pkg['homepage']}"/></Properties></Metadata>
<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets>
<Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
<Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/>
<Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
</Assets></PackageManifest>'''
    types = '''<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="json" ContentType="application/json"/><Default Extension="vsixmanifest" ContentType="text/xml"/>
<Default Extension="js" ContentType="application/javascript"/><Default Extension="cjs" ContentType="application/javascript"/>
<Default Extension="mjs" ContentType="application/javascript"/><Default Extension="html" ContentType="text/html"/><Default Extension="md" ContentType="text/markdown"/>
<Default Extension="png" ContentType="image/png"/><Default Extension="exe" ContentType="application/octet-stream"/>
<Default Extension="txt" ContentType="text/plain"/></Types>'''
    license_bytes = (ROOT / "LICENSE").read_bytes()
    guide = QUICKSTART.read_bytes()
    files = {"extension.vsixmanifest":manifest.encode(), "[Content_Types].xml":types.encode(),
             "extension/LICENSE.txt":license_bytes, "extension/README.md":guide}
    for name in ("package.json", "board.html", "extension.cjs", "host.cjs", "team.cjs", "bridge.js",
                 "personal.cjs", "effort.cjs", "kilo-catalog.cjs", "effort-picker.cjs", "session-desk.cjs", "handoff.cjs", "panel-state.cjs", "profile-encoding.cjs",
                 "workflow.cjs", "workflow-tools.cjs", "template-upgrade.cjs", "legacy-registration.cjs",
                 "trusted-runtime.cjs", "trusted-loader.mjs", "sdk-compat.cjs"):
        files["extension/" + name] = board if name == "board.html" else (EXT / name).read_bytes()
    for f in sorted((EXT/"starter").glob("*.md")):
        files["extension/starter/" + f.name] = f.read_bytes()
    for extra in ("desktop-pet.cjs","fish-state.cjs","desktop/TeamAgent-Pet.exe","desktop/portraits.png"):
        files["extension/"+extra]=portraits if extra=="desktop/portraits.png" else (EXT/extra).read_bytes()
    for name, data in effects.items():
        files["extension/desktop/pet-"+name+".png"] = data
    vsix = dest / f"TeamAgent-Studio-{version}.vsix"
    archive(vsix, files)
    vsix_bytes = vsix.read_bytes()
    kit = dest / f"TeamAgent-Studio-{version}-offline.zip"
    entries = {vsix.name:vsix_bytes, "QUICKSTART.md":guide, "LICENSE.txt":license_bytes,
               "visual-check.png":(ROOT/"assets/visual-check.png").read_bytes(), "TeamAgent-Companion.html":demo.encode("utf-8")}
    checks = lambda items: "".join(f"{sha256(data).hexdigest()}  {name}\n" for name,data in sorted(items.items())).encode("utf-8")
    entries["SHA256SUMS.txt"] = checks(entries)
    archive(kit, entries)
    (dest / "SHA256SUMS.txt").write_bytes(checks({vsix.name:vsix_bytes,kit.name:kit.read_bytes()}))
    print((dest / "SHA256SUMS.txt").read_text(encoding="utf-8"), end="")

if __name__ == "__main__":
    main()

