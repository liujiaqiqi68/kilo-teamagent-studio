# TeamAgent Studio · 协作舱

在 Windows 的 VS Code 里，让 Kilo 按依赖并行派出子代理，用源数据核验交付，并在协作舱看到谁动手、谁复核、哪一步被拦下。

**[下载 1.5.0 VSIX](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.5.0/TeamAgent-Studio-1.5.0.vsix)** · [离线 ZIP](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.5.0/TeamAgent-Studio-1.5.0-offline.zip) · [SHA-256](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.5.0/SHA256SUMS.txt) · [English](README.en.md)

![协作舱显示一个固定会话、另一项任务的待处理提示和队员进度](assets/crew.png)

*界面使用虚构任务演示。*

## 安装和升级

1. 在 Windows 上打开 VS Code，在 Kilo Code 中配好可用的模型。按 `Ctrl+Shift+X`，在扩展面板右上角选 **… → 从 VSIX 安装…**。下载的是 ZIP 时先解压，再选择里面的 VSIX。
2. 等手头任务结束，重载窗口并打开项目文件夹。点左下角 **协作舱**。新项目点 **配置团队**，从自己的 Kilo 配置中选择主控、看图和复核三组模型及各组思考档位。
3. 在新的 Kilo 会话选择 **Teamagent** 并发任务。多项工作并行时，在 **查看会话** 选定一项；选回 **自动跟随活跃任务** 即可恢复自动切换。

1.3.1、1.4.1 和 1.4.2 用户可直接安装 1.5.0。重载后，编辑器标签显示 **协作舱 · v1.5.0 · 项目名**。已知旧版岗位自动迁移。手改的文件保留并生成对照稿。[详细使用说明](docs/quickstart.md)

## 委派与验收

- 用普通话描述目标。可机器验收的任务由主控写计划，并通过 teamagent_run 开始。前置任务通过、预算和时限允许时，调度器才创建对应子会话。可按源 JSON 字段或 SHA-256 检查文件。纯定性工作可先登记计划，再用原生子会话。
- 看板分别显示计划、真实派单、结束和失败；主控已结束且零子会话会提示单人完成。每个项目可以使用不同成员配置，个人可单选复核模型，并为三组分设档位。
- 点“记决定”可保存决定、依据与下一步，交接时区分人工确认、模型建议和机器验收。已有受控流程再次启动时先核对原子会话及交付指纹。

## 交接工作

- 另一项团队任务出现待批准或待答复的请求时，面板会显示定位按钮。点队员头像查看任务、模型和进度，回到对应的 Kilo 会话处理请求。
- 点 **登记文件** 选择本项目的交付物。以后点 **生成交接单**，会重新计算 SHA-256，标出哪些文件维持登记版本、哪些已变化或缺失。文件内容的业务正确性需要相应的测试或人工复核。
- 交接单在 VS Code 中打开，可直接编辑、保存。子任务附有岗位和会话 ID，便于区分同名任务。

## 本机运行与开发

协作舱在个人 Kilo 配置目录登记受管插件，由已启用的项目通过本机回环连接读取会话。模型请求和 API 凭据由 Kilo 管理。已登记文件在本机计算摘要。安装可离线完成，执行模型任务仍需能够访问所选模型服务。

用 Python 3.11 或更新版本在仓库根目录运行 `python src/build.py`，即可在 `dist/` 得到 VSIX、离线 ZIP 和校验清单。Windows 上已验证 Kilo 7.8.25 和 7.8.32。[构建与测试](docs/testing.md) · [MIT 许可证](LICENSE)
