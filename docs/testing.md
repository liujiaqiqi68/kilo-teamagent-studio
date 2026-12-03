# 构建与验收

在 Windows 仓库根目录运行 `python src/build.py`，安装包生成在 `dist/`。构建使用 Python 3.11+ 标准库。运行时使用 VS Code 和 Kilo 自带的组件。

## 轻量回归

开发测试需要 Node.js 22+。运行下面两个命令可以核对项目配置冲突处理、个人模型档位的保存和恢复、共同档位的交集及界面清单的数据范围。

```shell
node check/host-check.cjs
node check/effort-regression.cjs
```

## 真实编辑器与双用户回归

准备 VS Code、官方 Kilo 7.8.32 Windows 扩展，以及 7.8.25、7.8.32 两个版本的 Windows 运行时。运行时可以用 `python check/fetch-pinned.py 7.8.25` 和 `python check/fetch-pinned.py 7.8.32` 从上游 Releases 获取并校验。官方扩展见 [Kilo 7.8.32 Release](https://github.com/Kilo-Org/kilocode/releases/tag/v7.8.32)。

将示例里的四个路径替换成本机对应文件：

```powershell
python check/verify_release.py "C:\path\to\Code.exe" "C:\path\to\kilo-7.8.32.vsix" "C:\path\to\7.8.25\kilo.exe" "C:\path\to\7.8.32\kilo.exe"
```

测试在临时用户目录里安装 VSIX、打开单独的 VS Code 窗口，并启动两个回环地址上的模拟模型服务。模型回复由测试夹具产生。Kilo 运行时、工具调用、会话、权限事件和编辑器面板均为真实组件。输出记录与截图保存在 `evidence/`。这些测试验证任务分派和显示链路，模型能力、生产网关支持的档位及并发表现需要在对应环境实测。

