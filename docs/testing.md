# 构建与复核

在 Windows 仓库根目录运行以下命令。构建只用 Python 3.11+ 标准库，测试另需 Node.js，发布验证使用 Node.js 24。

```powershell
python src/build.py
Get-FileHash .\dist\TeamAgent-Studio-1.5.0.vsix -Algorithm SHA256
```

预期的哈希见 [Releases 校验清单](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.5.0/SHA256SUMS.txt)。

## 快速检查

这些检查在临时工作区生成虚构的会话、文件和配置。结果保存在 Git 忽略的 `evidence/` 目录。

```powershell
New-Item -ItemType Directory -Force evidence | Out-Null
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

## 使用真实 Kilo 和 VS Code

准备 VS Code、[Kilo 7.8.32 Windows VSIX](https://github.com/Kilo-Org/kilocode/releases/tag/v7.8.32) 以及两个版本的 Windows 运行时。`python check/fetch-pinned.py 7.8.25` 和 `python check/fetch-pinned.py 7.8.32` 可下载测试运行时、校验上游发布摘要并打印路径。旧版安装包可从 [TeamAgent Studio 1.3.1](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/tag/v1.3.1) 获取。

在下列命令中填入文件路径。测试会打开隔离的 VS Code 窗口，在本机回环端口运行模拟模型服务。

```powershell
python check/verify_release.py "<Code.exe>" "<Kilo 7.8.32 VSIX>" "<7.8.25 kilo.exe>" "<7.8.32 kilo.exe>" "<TeamAgent 1.3.1 VSIX>"
python check/workflow-native.py --kit ".\dist\TeamAgent-Studio-1.5.0-offline.zip" --kilo "<kilo.exe>" --out ".\evidence\workflow-native.json"
python check/inplace-upgrade.py "<Code.exe>" "<Kilo 7.8.32 VSIX>" "<TeamAgent 1.4.2 VSIX>" ".\dist\TeamAgent-Studio-1.5.0.vsix"
python check/multiruntime/verify-cases.py --source . --kilo "<7.8.32 kilo.exe>"
```

第一条覆盖实际编辑器面板、两个模型提供商、不同用户的模型与档位、50 个子会话、待批准请求与重连。工作流测试直接从 ZIP 提取 VSIX，运行错值、正值、单人和分片并发用例。原地升级测试用同一份 VS Code 配置从 [1.4.2](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/tag/v1.4.2) 原地升级，核对编辑器标签上的实际版本、原来固定的会话和登记过的文件。多实例测试用两个 Kilo 实例检验跨会话请求、正常切换和新增的下一级任务。网关可用性、模型表现和并发上限需在对应环境中验证。
