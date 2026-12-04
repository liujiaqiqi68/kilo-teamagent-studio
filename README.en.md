# TeamAgent Studio

A Windows VS Code extension for following Kilo's multi-agent work. Pin a team session, find the teammate waiting for input, and generate an editable handoff with task status and local file checksums.

**[Download the 1.5.0 VSIX](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.5.0/TeamAgent-Studio-1.5.0.vsix)** · [Offline ZIP](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.5.0/TeamAgent-Studio-1.5.0-offline.zip) · [SHA-256 checksums](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.5.0/SHA256SUMS.txt) · [中文说明](README.md)

![A pinned team session, a pending request in another session, and a roster of subagents](assets/crew.png)

*The preview uses fictional tasks.*

## Install or upgrade

1. Configure a working model provider in Kilo Code on Windows. In VS Code, press `Ctrl+Shift+X` and choose **… → Install from VSIX…**. If you downloaded the offline ZIP, unzip it first.
2. When current jobs finish, reload the window and open your project folder. Select **协作舱** in the status bar. For a new project, select **配置团队** to choose lead, visual and reviewer routes and their reasoning settings.
3. Select **Teamagent** in a new Kilo session and describe your task. Use **查看会话** to pin a particular task or return to automatic following.

Upgrade directly from 1.3.1, 1.4.1 or 1.4.2. After reloading, the editor tab shows **协作舱 · v1.5.0 · project name**. Known stock templates migrate automatically. Modified files receive a separate comparison copy.

## Managed execution

A team lead can freeze a plan and schedule native child sessions with dependency checks, concurrency, a dispatch budget and deadlines. JSON field comparisons and file digests decide whether downstream work is released. An uncertain submission is reconciled against its original child. Select separate lead, visual and reviewer routes in the local model picker. The board reports actual child sessions and highlights completed roots which delegated no work.

## Hand off a task

Open the relevant session when a teammate needs approval or an answer. Select **登记文件** to register a local deliverable. Then select **生成交接单** to open a Markdown draft with pending work and files that are unchanged, modified or missing. Each child task includes its role and session ID. Checksums establish whether the bytes changed. Use your project's acceptance criteria to check the content.

## Local integration

The extension registers a verified per-user Kilo plugin for explicitly enrolled local workspaces and reads session status over loopback. Kilo manages credentials and model requests. File hashing runs locally. The VSIX installs offline, while running model-backed tasks requires access to your configured provider.

Run `python src/build.py` with Python 3.11 or later to produce the VSIX, offline ZIP and checksums in `dist/`. Compatibility has been exercised on Windows with Kilo 7.8.25 and 7.8.32. [Test instructions](docs/testing.md) · [MIT license](LICENSE)
