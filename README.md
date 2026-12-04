# TeamAgent Studio · 协作舱

在 Windows 的 VS Code 里查看 Kilo 主控和子代理的工作。可以固定一个会话，找到正在等你答复的队员，再把进度和交付文件的版本整理成一份可编辑的交接单。

**[下载 1.4.2 VSIX](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.4.2/TeamAgent-Studio-1.4.2.vsix)** · [离线 ZIP](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.4.2/TeamAgent-Studio-1.4.2-offline.zip) · [SHA-256](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.4.2/SHA256SUMS.txt) · [English](README.en.md)

![协作舱显示一个固定会话、另一项任务的待处理提示和队员进度](assets/crew.png)

*界面使用虚构任务演示。*

## 安装和升级

1. 在 Windows 上打开 VS Code，在 Kilo Code 中配好可用的模型。按 `Ctrl+Shift+X`，在扩展面板右上角选 **… → 从 VSIX 安装…**。下载的是 ZIP 时先解压，再选择里面的 VSIX。
2. 等手头任务结束，重载窗口并打开项目文件夹。点左下角 **协作舱**。新项目点 **配置团队**，从自己的 Kilo 配置中选择主控模型、看图模型和思考档位。
3. 在新的 Kilo 会话选择 **Teamagent** 并发任务。多项工作并行时，在 **查看会话** 选定一项；选回 **自动跟随活跃任务** 即可恢复自动切换。

1.3.1 和 1.4.1 用户都可直接安装 1.4.2。重载后，编辑器标签显示 **协作舱 · v1.4.2 · 项目名**。已有岗位、个人模型和档位可继续使用。[详细使用说明](docs/quickstart.md)

## 交接工作

- 另一项团队任务出现待批准或待答复的请求时，面板会显示定位按钮。点队员头像查看任务、模型和进度，回到对应的 Kilo 会话处理请求。
- 点 **登记文件** 选择本项目的交付物。以后点 **生成交接单**，会重新计算 SHA-256，标出哪些文件维持登记版本、哪些已变化或缺失。文件内容的业务正确性需要相应的测试或人工复核。
- 交接单在 VS Code 中打开，可直接编辑、保存。子任务附有岗位和会话 ID，便于区分同名任务。

## 本机运行与开发

协作舱在已信任的本机工作区登记项目插件，通过本机回环连接取得会话状态。模型请求和 API 凭据由 Kilo 管理。已登记文件在本机计算摘要。安装可离线完成，执行模型任务仍需能够访问所选模型服务。

用 Python 3.11 或更新版本在仓库根目录运行 `python src/build.py`，即可在 `dist/` 得到 VSIX、离线 ZIP 和校验清单。Windows 上已验证 Kilo 7.8.25 和 7.8.32。[构建与测试](docs/testing.md) · [MIT 许可证](LICENSE)
