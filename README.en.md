# TeamAgent Studio

**1.9.0** adds a read-only Swarm feed under the session picker. Expand it to read up to 40 recent posts from the current team, filter questions and blockers, or check each session’s latest visible tool. Close or switch teams to clear the display. Scheduled and offline sessions are now distinct from monitor outages. Finish active work before upgrading and reload all project windows.

**1.8.1** checks strict reviews against the lead and upstream producers, tracks v2 prompts, recovers active sessions outside the most recent 60 roots, and suppresses duplicate error events by ID. The strongest-effort picker honors provider mappings.

**Companion controls.** Drag the character to move it. Its position is remembered. Click to greet, use the board or the context menu to jump, wave or dance, or return to the bottom-right corner. Quiet mode still responds to explicit gestures. Dismiss an individual recent failure without rewriting history. Pending approvals and questions stay visible.

A Windows VS Code extension for following Kilo's multi-agent work. Pin a team session, find the teammate waiting for input, and generate an editable handoff with task status and local file checksums.

**[1.9.0 VSIX](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.9.0/TeamAgent-Studio-1.9.0.vsix)** · [1.9.0 offline ZIP](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.9.0/TeamAgent-Studio-1.9.0-offline.zip) · [1.9.0 SHA-256 checksums](https://github.com/liujiaqiqi68/kilo-teamagent-studio/releases/download/v1.9.0/SHA256SUMS.txt) · [中文说明](README.md)

![A pinned team session, a pending request in another session, and a roster of subagents](assets/crew.png)

*The preview uses fictional tasks.*

## Install or upgrade

1. Configure a working model provider in Kilo Code on Windows. In VS Code, press `Ctrl+Shift+X` and choose **… → Install from VSIX…**. If you downloaded the offline ZIP, unzip it first.
2. When current jobs finish, reload the window and open your project folder. Select **协作舱** in the status bar. For a new project, select **配置团队** to choose lead, visual and reviewer routes and their reasoning settings.
3. Select **Teamagent** in a new Kilo session and describe your task. Use **查看会话** to pin a particular task or return to automatic following.

After reloading, the editor tab shows **协作舱 · v1.9.0 · project name**. Stock templates migrate automatically; customized files get a comparison copy. [Quick start](docs/quickstart.md)

## Desktop companion

Open the board and select **显示桌宠** to show one always-on-top lead companion on Windows. Hover for the current status, click the bubble to return to its record, or right-click for quiet mode, a short gesture, and hide.

Within a Kilo instance, auto-follow prioritizes pending human decisions, then running or retrying work, then recent updates. Discovery checks up to 60 recent roots and follows activity and pending requests to older sessions. Among equally active instances the board prefers its own. Pin a session in **查看会话** to keep following it. Reload all windows for the project after upgrading. Observers from 1.8.1 can still send basic status. Reload for the new status handling and Swarm feed. To transfer the companion, hide it in the first window before showing it in another.

The public edition provides MIT-licensed pixel crew portraits for 20 model families. Choose a portrait once for an unrecognized model alias. You can also build a skin from PNGs you have permission to use. The offline ZIP includes a self-contained browser demo using fictional data. [Portrait guide](docs/portraits.md)


## Managed execution

A team lead can freeze a plan and schedule native child sessions with dependency checks, concurrency, a dispatch budget and deadlines. JSON field comparisons and file digests decide whether downstream work is released. An uncertain submission is reconciled against its original child. Select separate lead, visual and reviewer routes in the local model picker. The board reports actual child sessions and highlights completed roots which delegated no work.

## Hand off a task

Open the relevant session when a teammate needs approval or an answer. Select **登记文件** to register a local deliverable. Then select **生成交接单** to open a Markdown draft with pending work and files that are unchanged, modified or missing. Each child task includes its role and session ID. Checksums establish whether the bytes changed. Use your project's acceptance criteria to check the content.

## Local integration

The extension registers a verified per-user Kilo plugin for explicitly enrolled local workspaces and reads session status over loopback. Kilo manages credentials and model requests. File hashing runs locally. The VSIX installs offline, while running model-backed tasks requires access to your configured provider.

Run `python src/build.py` with Python 3.11 or later to produce the VSIX, offline ZIP and checksums in `dist/`. Local checks cover synthetic sessions, workflows, packaged modules and browser pages. Verify the editor and gateway in your deployment. [Test instructions](docs/testing.md) · [MIT license](LICENSE)
