# TeamAgent Studio

A Windows VS Code extension for following Kilo's multi-agent work. Pin a team session, find the teammate waiting for input, and generate an editable handoff with task status and local file checksums.

**[Download the 1.4.1 VSIX](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.4.1/TeamAgent-Studio-1.4.1.vsix)** · [Offline ZIP](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.4.1/TeamAgent-Studio-1.4.1-offline.zip) · [SHA-256 checksums](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.4.1/SHA256SUMS.txt) · [中文说明](README.md)

![A pinned team session, a pending request in another session, and a roster of subagents](assets/crew.png)

*The preview uses fictional tasks.*

## Install or upgrade

1. Configure a working model provider in Kilo Code on Windows. In VS Code, press `Ctrl+Shift+X` and choose **… → Install from VSIX…**. If you downloaded the offline ZIP, unzip it first.
2. When current jobs finish, reload the window and open your project folder. Select **协作舱** in the status bar. For a new project, select **配置团队** to choose models and reasoning effort.
3. Select **Teamagent** in a new Kilo session and describe your task. Use **查看会话** to pin a particular task or return to automatic following.

Version 1.3.1 can upgrade directly to 1.4.1. Existing team roles, personal model choices and reasoning settings carry over. Search for `@installed TeamAgent` in Extensions to check your installed version.

## Hand off a task

Open the relevant session when a teammate needs approval or an answer. Select **登记文件** to register a local deliverable. Then select **生成交接单** to open a Markdown draft with pending work and files that are unchanged, modified or missing. Each child task includes its role and session ID. Checksums establish whether the bytes changed. Use your project's acceptance criteria to check the content.

## Local integration

The extension registers project plugins in trusted local workspaces and reads session status over loopback. Kilo manages credentials and model requests. File hashing runs locally. The VSIX installs offline, while running model-backed tasks requires access to your configured provider.

Run `python src/build.py` with Python 3.11 or later to produce the VSIX, offline ZIP and checksums in `dist/`. Compatibility has been exercised on Windows with Kilo 7.8.25 and 7.8.32. [Test instructions](docs/testing.md) · [MIT license](LICENSE)
