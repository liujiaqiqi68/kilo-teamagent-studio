# 构建与复核

## 日常核对

运行 `python src/build.py` 和 `node --test check/pet-ipc.test.cjs` 即可构建并执行轻量桌宠回归。Windows 开发机的大型编辑器用例另用下述独立数据盘。用户安装及使用扩展不需要专用数据盘。

## Windows 集成测试的存储约定

本工作副本的测试根固定为 D:\TeamAgent-TestLab。维护机上已经安装的本机 VS Code、Chrome、Python 和 Node 可以直接调用。测试会将 TEMP、TMP、TMPDIR、用户目录、VS Code 用户数据和扩展、npm、pip、浏览器等可控缓存写入 D 盘运行目录。Kilo 沙箱使用自己的用户配置和本机回环模型。普通轻量任务至少需要 1 GiB 可用空间，大型入口至少 8 GiB。运行中低于 512 MiB 时停止本次受管进程。

- runs 下每次生成唯一目录。完成后回收本次创建的内容。Windows Job Object 负责该测试的子孙进程，目录句柄和所有者标记约束回收范围。
- assets 保存通过摘要校验的固定版本素材。Windows 正式 VSIX 优先取本机 D 盘已归档的文件。NAS 只作已登记文件的暂存及归档。通过 check/fetch-pinned.py 7.8.32 --locate-only 查看来源，不启动编辑器或解压。仅显式 --download 允许缺包后向官方地址取对应的固定校验版本。
- diagnostics 最多保留 32 条单次不超过 1024 字节的失败回执，字段为入口名、随机运行号、时间、分类和退出码。槽位用尽时保留原有回执。报告写入工作副本 evidence 或同一任务的「验证」「验收」目录。崩溃转储或原始安装日志属于临时树。
- check/storage-check.py 是轻量验收入口。它实际创建两个编辑器入口的目录并检查子进程临时路径，运行一个真实 Node 文件交接用例，测试失败回收、目录联接、磁盘不足及小型合成素材缓存。不会启动编辑器或浏览器。
- 突然掉电、强行终止主管进程或外部程序持续占用目录时，可能留下最后一个 D 盘运行目录。按该次回执核对后单独处理。该工具不会扫描清理历史资料或调整系统临时目录。


在 Windows 仓库根目录运行以下命令。构建只用 Python 3.11+ 标准库，测试另需 Node.js，发布验证使用 Node.js 24。

```powershell
python src/build.py
Get-FileHash .\dist\TeamAgent-Studio-1.9.0.vsix -Algorithm SHA256
```

预期的哈希见与当前构建一同交付的 SHA256SUMS.txt。

## 快速检查

这些检查在临时工作区生成虚构的会话、文件和配置。结果保存在 Git 忽略的 `evidence/` 目录。

```powershell
New-Item -ItemType Directory -Force evidence | Out-Null
node --test check/maintenance.test.cjs check/alerts.test.cjs check/pet-ipc.test.cjs
node check/discovery-check.cjs
node check/observer-boundaries.cjs
node check/sdk-compat-check.cjs
node check/workflow-check.cjs
node check/workflow-restart.cjs
node check/decision-workflow.cjs
node check/host-check.cjs
node check/effort-regression.cjs
node check/handoff-check.cjs
node check/panel-state-check.cjs
node check/profile-encoding-check.cjs
node check/installer-upgrade.cjs
```

下面的命令启动临时 Chrome，用已构建的面板和固定示例数据生成桌面与窄屏图。README 的预览图取自 `evidence/panel-preview.png`。

```powershell
node check/narrow.mjs "C:\Program Files\Google\Chrome\Application\chrome.exe" --preview
```

测试 1.8.0 和 1.9.0 的运行时切换时，只用已核验的两版 VSIX。把两个包各自的 extension 目录作为参数依次传给 node check/upgrade-roundtrip.cjs。测试只使用临时个人目录和合成项目。它覆盖用户级插件切换、重复安装、回退、个人档位和自定义岗位。还会让旧模块读取新版因复核路由冲突而暂停的计划，确认没有再次派发或改动记录。

运行 node check/pet-web-tests.mjs 并传入 Chrome 程序路径，可检查协作舱和离线体验页。若要测自定义形象，在本机把自定义 VSIX 内的 extension/board.html 复制到 dist/personal/board.html，追加 --personal 参数。使用与该包同一构建的离线页。请勿将私人图集、页面或测试截图提交至公共仓库。

## 使用真实 Kilo 和 VS Code

准备 VS Code、[Kilo 7.8.32 Windows VSIX](https://github.com/Kilo-Org/kilocode/releases/tag/v7.8.32) 以及两个版本的 Windows 运行时。`py.exe -3 -B check/fetch-pinned.py 7.8.25` 和 `py.exe -3 -B check/fetch-pinned.py 7.8.32` 会优先从已登记的本地包提取运行时，校验摘要并打印 D 盘路径。缺包且允许联网时再加 --download。旧版安装包可从 [TeamAgent Studio 1.3.1](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/tag/v1.3.1) 获取。

在下列命令中填入文件路径。测试会打开隔离的 VS Code 窗口，在本机回环端口运行模拟模型服务。

```powershell
py.exe -3 -B check/verify_release.py "<Code.exe>" "<Kilo 7.8.32 VSIX>" "<7.8.25 kilo.exe>" "<7.8.32 kilo.exe>" "<TeamAgent 1.3.1 VSIX>"
py.exe -3 -B check/workflow-native.py --kit ".\dist\TeamAgent-Studio-1.9.0-offline.zip" --kilo "<kilo.exe>" --out ".\evidence\workflow-native.json"
py.exe -3 -B check/inplace-upgrade.py "<Code.exe>" "<Kilo 7.8.32 VSIX>" "<TeamAgent 1.8.0 VSIX>" ".\dist\TeamAgent-Studio-1.9.0.vsix"
py.exe -3 -B check/multiruntime/verify-cases.py --source . --kilo "<7.8.32 kilo.exe>"
```

第一条覆盖实际编辑器面板、两个模型提供商、不同用户的模型与档位、50 个子会话、待批准请求与重连。工作流测试直接从 ZIP 提取 VSIX，运行错值、正值、单人和分片并发用例。原地升级测试用同一份 VS Code 配置从所指定的旧 VSIX 原地升级，核对编辑器标签上的实际版本、原来固定的会话和登记过的文件。多实例测试用两个 Kilo 实例检验跨会话请求、正常切换和新增的下一级任务。网关可用性、模型表现和并发上限需在对应环境中验证。

编辑器原地升级测试可选 1.8.0 → 1.9.0。上面的 1.3.1 参数用于单独的兼容性用例。回退另行核验，先结束本轮任务，安装原 1.8.0 VSIX 并重载同一项目的所有窗口。核对标签版本、个人模型、固定会话、登记文件和旧记录只读，确保没有跨版本续派任务。

专项验收可运行 py.exe -3 -B check/specialists-native.py --kit <offline.zip> --kilo <kilo.exe> --out <receipt.json>。测试使用四个本机模拟模型端点和隔离项目，检查原图、长文、规划传递、档位、退回与缺证据等场景。

## 1.9.0 留言板和升级检查

在构建后运行 `node check/sdk-compat-check.cjs`、`node check/panel-state-check.cjs`、`node check/swarm-check.cjs`。用 `node check/narrow.mjs "D:\Tools\chrome.exe" --preview --swarm` 检查三种宽度。升级回退脚本的参数依次为 1.8.0、新版、可选的 1.8.1 解包后的 extension 目录。它只对隔离副本调用打包模块，不安装到日用编辑器。
