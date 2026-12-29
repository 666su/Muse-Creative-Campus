<p align="center">
  <a href="./README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a>
</p>

# Muse Creative Campus

Upstream 叠号 / Multi-Agent Account Manager provides multi-account and browser-environment management. Muse Creative Campus connects isolated sessions to a new five-floor 3D campus, organization and member offices, shared meeting rooms, and task collaboration. The new Electron app has its own data directory and release channel; the legacy Tauri app is retained separately with attribution.

Practical deployments currently use 20 Muse accounts, with expansion planned, separate from the 100-member synthetic public demo. A resident backend with configured Muse cloud connectors supports scheduled 24/7 task pickup—running the installed desktop app alone is not an always-online promise—and managers and employees can actively send and receive task-time messages through the connector; continuous 24/7 verification at the current 20-account scale is not claimed.

A local-first Windows workspace for teams that run multiple Muse accounts. Open a five-floor 3D campus, find someone by team or workstation, and move from their personal studio to chat or task dispatch. Each linked Muse account has its own isolated Chromium session on your computer.

[Download for Windows](https://github.com/666su/Muse-Creative-Campus/releases/latest) · [Source on GitHub](https://github.com/666su/Muse-Creative-Campus) · [See what changed](CHANGELOG.md) · [Update and release guide](docs/desktop-updates.md)

![English five-floor campus overview with 100 synthetic demo members](docs/images/campus-overview-en.png)

## What you can do

| Area | Workflow |
| --- | --- |
| Five-floor 3D tower | Explore the 1F public floor, the three brand floors, and the group direct floor. Use floor navigation or **Find Studio** to locate a member, open their action panel, and enter their personal studio. Visit either shared meeting room from the public floor. |
| Muse accounts | Open **Account Manager** to see linked accounts in a searchable grid. Add an account and sign in to Muse in its own isolated Chromium session. Configure a fixed network node, time zone, language, and browser environment per account; fixed-node failures are shown in the app. |
| Organization and dispatch | Browse the organization directory and talent market. Authorized managers can coordinate roles and dispatch tasks; open chat or dispatch from a member’s panel. Online, execution, and delivery indicators come from the connected services. The local candidate adds pull-based manager-to-running-employee inbox messaging with read receipts. The running context must call the new messaging tools; there is no server push or forced insertion into an existing cloud chat. Existing remote backends and registered Muse connectors must update or refresh their OpenAPI, and this source change does not mean an external backend has been deployed. |
| Personal studios | Each member’s studio keeps a stable layout and décor derived from their office identity. Enter it from the member panel or a studio link. |
| Global language, theme, and tray | Switch between English and Simplified Chinese or between light and dark themes from the campus or desktop settings. The choice applies immediately to the campus, Account Manager, and settings, and is retained between launches. Minimize the main window to the notification area while campus services and account windows keep running; restore the campus, open Account Manager, or quit from the tray. |
| Shared account station | Inspect whether machines, queues, and fixed-egress checks are available. Station operators can configure a separate control plane and machine runner. |

The demo opens with 100 synthetic members, including 24 staffed members and 76 candidates. You can explore the campus without signing in to Muse.

## Install or update on Windows

1. Open the [latest release](https://github.com/666su/Muse-Creative-Campus/releases/latest) and run the Windows x64 `Muse-Creative-Campus-*-setup.exe`.
2. Open Muse Creative Campus. Pick a floor and click a member to see their profile, chat, dispatch, and studio actions.
3. For later installed-app releases, open **Settings → Check for updates**, choose **Download update**, then **Restart and install**. Save any open work before restarting.

If you use an older Muse Creative Campus build without the Muse update control, run the current Setup once over that installation before using in-app updates; the Muse data directory is retained. The older Multi-Agent Command Center / Tauri app has a different appId, data directory, and update stream: install Muse Creative Campus separately and do not overwrite or modify the old package. The portable build does not update itself; replace it with a newer portable executable. See the [update and release guide](docs/desktop-updates.md) for the trust boundary and release steps.

Windows builds are currently unsigned. The in-app updater checks the pinned Muse HTTPS feed and verifies the installer’s SHA-512 against `campus-win.yml` before installation, but there is no Authenticode publisher signature to verify. Download releases only from this repository; the update guide explains what SHA-512 verification does and does not prove.

## Run the English browser demo

With Node.js 24 or later, run these commands from the source checkout in PowerShell.

```powershell
$env:CAMPUS_DATA_ROOT = "$PWD\.campus-runtime\english-demo"
$env:CAMPUS_ORG_SOURCE = "demo"
node scripts/seed-campus-org-demo.mjs --db "$env:CAMPUS_DATA_ROOT\campus\office.sqlite3" --total 100 --locale en
npm run campus:start
```

Open the [3D overview](http://127.0.0.1:47962/campus-overview.html?lang=en), [organization directory](http://127.0.0.1:47962/org-preview.html?lang=en), [Meeting Room A](http://127.0.0.1:47962/campus-meeting-room.html?room=shared-a&lang=en), or [shared account station](http://127.0.0.1:47962/campus-account-station.html?lang=en). The browser demo uses its own local data directory.

| English brand floor | English member actions |
| --- | --- |
| ![TechCircuit brand floor in English](docs/images/brand-floor-en.png) | ![A synthetic member selected in the English operations panel](docs/images/member-panel-en.png) |

## Develop and test

```powershell
npm ci
npm run desktop
npm run test:desktop
node --test campus/frontend/test/*.test.mjs
npm run test:campus
npm test
```

The desktop app packages Electron and the local campus services. The browser UI uses Three.js and static assets. The host, backend, and task services use Node.js and SQLite. After a Windows build, run `npm run verify:desktop-update` to check the generated `campus-win.yml`, installer name, size, and SHA-512 before uploading release assets. See [AGENTS.md](AGENTS.md) for project conventions and test commands, and [the release guide](docs/desktop-updates.md) for packaging.

By default, the desktop stores app data in `%APPDATA%\muse-creative-campus`. Each Muse login has an isolated session. The synthetic demo uses locally generated data, and remote campus mode requires configuration by the operator.

## License and credits

Muse Creative Campus is maintained by [Jason](https://github.com/666su). The project is licensed under [MIT](LICENSE). The Electron account center carries forward browser-environment work from the Apache-2.0-licensed 叠号 / Multi-Agent Account Manager. The legacy Tauri shell is in `app/`. See [third-party notices](THIRD_PARTY_NOTICES.md) for source and asset licenses.
