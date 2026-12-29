<p align="center">
  <a href="./README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a>
</p>

# Muse Creative Campus

Muse Creative Campus is a local-first Windows workspace for running multiple Muse accounts. Each linked account uses its own isolated Chromium session and opens into a five-floor 3D campus with organization and member offices, shared meeting rooms, and task collaboration. Pick a floor or a member to open chat, dispatch, or a personal studio.

Practical deployments currently use 20 Muse accounts and are planned to grow; the public demo has 100 synthetic members. With a continuously running, independent organization backend and configured Muse cloud connectors, scheduled tasks can still be picked up after the desktop app or the computer running it is closed. A local or compatible organization backend supports a pull-based manager inbox for running employees, and connector 0.7.0 provides a TTL file relay for handing files between Muse accounts.

The desktop also provides a shared download folder for all Muse account windows, selected-account group send with **confirmed**, **attempted, awaiting confirmation**, and **failed** results, and an opt-in Telegram pending-item push with private-chat buttons for real Muse options.

The new Electron app has its own data directory and release channel, and its browser-environment work builds on upstream 叠号 / Multi-Agent Account Manager; the legacy Tauri app is retained separately with attribution.

[Download for Windows](https://github.com/666su/Muse-Creative-Campus/releases/latest) · [Source on GitHub](https://github.com/666su/Muse-Creative-Campus) · [See what changed](CHANGELOG.md) · [Update and release guide](docs/desktop-updates.md)

![English five-floor campus overview with 100 synthetic demo members](docs/images/campus-overview-en.png)

## What you can do

| Area | Workflow |
| --- | --- |
| Five-floor 3D tower | Explore the 1F public floor, the three brand floors, and the group direct floor. Use floor navigation or **Find Studio** to locate a member, open their action panel, and enter their personal studio. Visit either shared meeting room from the public floor. |
| Muse accounts | Open **Account Manager** to see linked accounts in a searchable grid. Add an account and sign in to Muse in its own isolated Chromium session. Configure a fixed network node, time zone, language, and browser environment per account; fixed-node failures are shown in the app. |
| Organization and dispatch | Browse the organization directory and talent market. Authorized managers can coordinate roles, dispatch tasks, and open chat from a member’s panel; online, execution, and delivery indicators come from connected services. A local or compatible organization backend supports the pull-based manager inbox for running employees, with read receipts and idempotent sends. The running context must call the inbox tools; there is no server push or forced insertion into an existing cloud chat, and remote backends or registered Muse connectors need their OpenAPI refreshed. |
| File relay (connector 0.7.0) | Employees can upload delivery files through the connector for authorized managers to list and download across Muse accounts. Uploads are isolated per file, default to a 200 MiB limit, and include size and SHA-256 metadata; access follows task participation or manager scope. An interrupted manager download can be retried while the upload remains available. A completed download by an authorized manager other than the uploader consumes and deletes the file; unclaimed files expire after 24 hours by default. |
| Downloads and group send | All Muse account windows can use one default download folder. Same-name files are numbered, and completed downloads are checked for size and for MP4 `ftyp` or ZIP `PK` signatures; invalid or incomplete files are removed. Group send submits one message to selected Muse cloud chats and distinguishes confirmed (a real, correlatable page receipt), attempted awaiting confirmation, and failed. Unconfirmed results are not shown as successful delivery and are not retried automatically; verify them in the corresponding Muse chat. |
| Telegram pending items (opt-in) | When enabled, a Telegram bot alerts you to pending choices or approvals from Muse account pages. In a private chat, buttons for the real options shown on the Muse page send the selected option back to the matching Muse page; group chats receive reminders only. The desktop app must stay running, and the corresponding account session must be open, signed in, and reachable. The feature is off by default; the Bot Token and proxy credentials are encrypted with OS secure storage. |
| Personal studios | Each member’s studio keeps a stable layout and décor derived from their office identity. Enter it from the member panel or a studio link. |
| Global language, theme, and tray | Switch between English and Simplified Chinese or between light and dark themes from the campus or desktop settings. The choice applies immediately to the campus, Account Manager, and settings, and is retained between launches. Minimize the main window to the notification area while campus services and account windows keep running; restore the campus, open Account Manager, or quit from the tray. |
| Shared account station | Inspect machine, queue, and fixed-egress status. The desktop app starts the shared account-station control plane and manages station runners in-app, making the station page, administration actions, and local borrowing bridge available while the app runs without a separate service launch. Station tokens and runner secrets remain in the desktop main process and OS secure storage. |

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
