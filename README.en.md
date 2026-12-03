# TeamAgent Studio

TeamAgent Studio is a Windows VS Code extension for Kilo Code. Give the Teamagent mode a goal and watch Kilo delegate work to role-specific agents. The live dashboard shows each agent's task, model, progress, and requests for your input.

[中文说明](README.md) · **[Download the latest release](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/latest)** · [MIT license](LICENSE)

![A live team working on a synthetic demo project](assets/crew.png)

## Quick start

1. Set up the models you want to use in Kilo Code. Download the VSIX from Releases and drop it into the VS Code **Extensions** view. You can also select **… → Install from VSIX…**.
2. Open a local project folder and click **协作舱** in the status bar. Use **配置团队** for a new project or **首次设置** for a team that already exists.
3. Select the model for the lead, backend and review roles, then the model for the frontend and vision roles. The groups can use the same model. Choose a shared reasoning effort, use each model's default, or pick a different effort for each group.
4. Once current work finishes, reload the window and start a new Kilo session in **Teamagent** mode. Describe the goal in ordinary language. Click an avatar in the dashboard to inspect its work.

Team definitions and local plugins live in the project. Model references and reasoning defaults are saved per Windows user, so the same project can use different model combinations for different people. Credentials remain managed by Kilo. The dashboard runs locally. Model inference still needs access to the provider configured in Kilo.

## Development

Build with Python 3.11 or later:

```shell
python src/build.py
```

The VSIX, portable ZIP, and SHA-256 manifest appear in `dist/`. The Windows integration tests use the official Kilo 7.8.25 and 7.8.32 runtimes and loopback model fixtures. They exercise role routing, per-user reasoning effort, the real VS Code webview, and a 50-child task tree. See the [test commands](docs/testing.md).

