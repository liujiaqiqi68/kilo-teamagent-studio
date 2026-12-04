"""Build the Windows VSIX and its portable offline ZIP using only the Python standard library."""
from hashlib import sha256
from pathlib import Path
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
import json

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
    DIST.mkdir(exist_ok=True)
    src = ROOT / "src" / "ui"
    html = (src / "layout.html").read_text(encoding="utf-8")
    for marker, name in (("STYLE","style.css"), ("ART","art.js"), ("FLEET","fleet.js"), ("APP","room.js")):
        html = html.replace("/*__" + marker + "__*/", (src / name).read_text(encoding="utf-8"))
    assert "acquireVsCodeApi()" in html and "fetch(" not in html
    (EXT / "board.html").write_bytes(html.encode("utf-8"))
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
<Default Extension="txt" ContentType="text/plain"/></Types>'''
    license_bytes = (ROOT / "LICENSE").read_bytes()
    guide = QUICKSTART.read_bytes()
    files = {"extension.vsixmanifest":manifest.encode(), "[Content_Types].xml":types.encode(),
             "extension/LICENSE.txt":license_bytes, "extension/README.md":guide}
    for name in ("package.json", "board.html", "extension.cjs", "host.cjs", "team.cjs", "bridge.js",
                 "personal.cjs", "effort.cjs", "kilo-catalog.cjs", "effort-picker.cjs", "session-desk.cjs", "handoff.cjs", "panel-state.cjs", "profile-encoding.cjs",
                 "workflow.cjs", "workflow-tools.cjs", "template-upgrade.cjs", "legacy-registration.cjs",
                 "trusted-runtime.cjs", "trusted-loader.mjs", "sdk-compat.cjs"):
        files["extension/" + name] = (EXT / name).read_bytes()
    for f in sorted((EXT/"starter").glob("*.md")):
        files["extension/starter/" + f.name] = f.read_bytes()
    vsix = DIST / f"TeamAgent-Studio-{version}.vsix"
    archive(vsix, files)
    vsix_bytes = vsix.read_bytes()
    kit = DIST / f"TeamAgent-Studio-{version}-offline.zip"
    entries = {vsix.name:vsix_bytes, "QUICKSTART.md":guide, "LICENSE.txt":license_bytes,
               "visual-check.png":(ROOT/"assets/visual-check.png").read_bytes()}
    checks = lambda items: "".join(f"{sha256(data).hexdigest()}  {name}\n" for name,data in sorted(items.items())).encode("utf-8")
    entries["SHA256SUMS.txt"] = checks(entries)
    archive(kit, entries)
    (DIST / "SHA256SUMS.txt").write_bytes(checks({vsix.name:vsix_bytes,kit.name:kit.read_bytes()}))
    print((DIST / "SHA256SUMS.txt").read_text(encoding="utf-8"), end="")

if __name__ == "__main__":
    main()

