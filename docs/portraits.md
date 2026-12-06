# 公开版桌宠外观

公开默认图是 TeamAgent Studio 自有 MIT 像素队员的模型配色。每位主模型对应一个固定槽位。原始透明 PNG 与排列清单在 `assets/portraits/`，已构建的图集在 `extension/desktop/portraits.png`。模型名称仅用于标识。

## 换成本地授权的图片

1. 新建一个文件夹，放入你有权使用的透明 PNG，按 `assets/portraits/slots.json` 中的名称命名，例如 `GLM.png`、`Kimi.png`。可只替换几位；其余使用公开默认图。可选的 `neutral.png` 用于等待主模型回执。
2. 在已有 Python 3.11+ 和 Pillow 的开发环境，从仓库根目录运行下方两条命令。自定义图集写入 `dist/custom-portraits.png`，自用安装包和体验页写入 `dist/personal/`。
3. 安装新的 VSIX 或打开离线 ZIP 里的 HTML 体验。若只想给已有模型换一位现成的角色，在协作舱里用「选择角色」即可。

```powershell
py -3 src/portraits.py --images "D:\MyPortraits"
py -3 src/build.py --custom-portraits
```

`src/portraits.py` 无参数从仓库的公开 PNG 重建默认图集。普通的 `python src/build.py` 始终读取公开默认图集，个人换装产物放在 Git 忽略的目录。源 PNG 最多 2400 万像素，构建器保留纵横比和透明通道。图集规格为 4704 × 256 像素，每格 224 × 256，从中性角色开始，后面是 20 个模型家族。Webview、Windows 窗体与离线页使用同一份图集。用户自带素材按各自授权使用。

## Windows 原生程序

标准发布包包含预编译的 `TeamAgent-Pet.exe`，SHA-256 为 `63527ae2133911d42ec454b6505512f9968bed50476340d101907176adaeac54`。源码在 `desktop/FishPet.cs`。它由 .NET Framework C# 编译器以 WinExe 构建，不需要桌宠服务或网络端口。维护者可在仓库根目录重新编译。不同编译器产生的 PE 标识可能不同。

```powershell
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /noconfig /target:winexe /optimize+ /platform:anycpu /codepage:65001 /utf8output /out:extension\desktop\TeamAgent-Pet.exe /reference:System.dll /reference:System.Core.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll desktop\FishPet.cs
```
