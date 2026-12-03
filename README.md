# TeamAgent Studio · 协作舱

给 Kilo 一个目标，把任务分给不同岗位的子代理，然后在 VS Code 里看到谁在执行、谁已完成、哪一步需要你处理。TeamAgent Studio 是面向 Windows 的 Kilo Code 社区扩展，提供团队模式、个人模型选择和本地实时看板。

A local multi-agent dashboard for Kilo Code in VS Code, with per-user model choices and reasoning effort.

**[下载 VSIX 或离线安装包](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/latest)** · [第一次使用](docs/quickstart.md) · [English](README.en.md) · [MIT 许可证](LICENSE)

![协作舱中的示例团队任务](assets/crew.png)

*本地合成任务演示。每个队员的状态来自 Kilo 子会话。*

## 开始使用

1. 在同一台 Windows 电脑上安装 VS Code 和 Kilo Code，并在 Kilo 里配好要用的模型。
2. 从 Releases 下载 `.vsix`，拖到 VS Code 左侧「扩展」列表，或点「… → 从 VSIX 安装…」并选择文件。
3. 打开项目文件夹，点左下角 **协作舱**。新项目点 **配置团队**，已有团队点 **首次设置**。选择自己的模型和档位，重载后新开 Kilo 会话，切换到 **Teamagent** 并发送任务。

下载 ZIP 后可以带入离线环境安装。模型调用沿用 Kilo 已配置并可访问的网关。

## 协作时能看到什么

- 主控、前端、后端、看图和复核队员的任务、实际使用的模型及结束状态。新增岗位会自动获得头像。
- 子任务多时按岗位或状态分组。点「看全员」可以逐个查看，遇到权限请求时能看到是哪位队员在等待。
- 同一项目的每位使用者都可以保存自己的模型组合和思考档位。也支持两组共用同一个模型。

## 本机配置

在已信任的本地项目启用时，扩展在 `.kilo/` 内登记团队角色和本地插件，并在项目根配置中注册插件。遇到同名自定义文件时会提示核对。模型标识和档位保存在 Windows 用户自己的 `%LOCALAPPDATA%\TeamAgentStudio\personal-models-v1.json` 中，接口密钥继续由 Kilo 管理。看板与 Kilo 插件在本机通信。

## 从源码构建

Python 3.11+ 可使用标准库完成打包。在仓库根目录运行：

```shell
python src/build.py
```

在 `dist/` 获取 VSIX、离线 ZIP 和 `SHA256SUMS.txt`。完整验收使用官方 Windows Kilo 7.8.25、7.8.32 和两个本机模拟模型服务，覆盖多用户路由、实际请求档位、50 个子会话、重连及只读失败项补验。[复现测试](docs/testing.md)

Licensed under the [MIT License](LICENSE).

