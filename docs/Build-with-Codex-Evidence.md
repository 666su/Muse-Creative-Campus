# Muse Creative Campus · Build with Codex

Updated December 29, 2026. Muse Creative Campus is a local-first workspace for creators who work across many Muse accounts. It brings account-specific Chromium sessions, team organization, private 3D offices, shared meeting rooms, and task dispatch into one workspace. The public demo has 100 synthetic members: 24 employed and 76 in the talent pool.

## Submission materials

| Item | Status |
| --- | --- |
| Public GitHub repository | [Source and commit history](https://github.com/666su/Muse-Creative-Campus), [AGENTS.md](../AGENTS.md), [English README](../README.md) |
| Codex evidence pack | This document, [dated evidence](codex-evidence.md), and the [independent acceptance review](审查报告-Muse在线状态与审批验收-2026-12-29.md) |
| Runnable entry | The source demo below was started and checked from a clean checkout of the public baseline. A judge-facing hosted URL and a dedicated Windows competition release are pending. |

The organizer describes a one-month solo Codex project following the workshop. January 20, 2027 is a planning estimate from the author. The exact deadline and the organizer’s treatment of contributions from other assistants remain unverified. [GeeksforGeeks official guide](https://media.geeksforgeeks.org/auth-dashboard-uploads/main.pdf#page=5)

## Run the public demo

Use Node.js 24 and PowerShell from the repository root.

```powershell
$env:CAMPUS_DATA_ROOT = "$PWD\.campus-runtime\contest-demo"
$env:CAMPUS_ORG_SOURCE = "demo"
node scripts/seed-campus-org-demo.mjs --db "$env:CAMPUS_DATA_ROOT\campus\office.sqlite3" --total 100
npm run campus:start
```

Open [the 3D overview](http://127.0.0.1:47962/campus-overview.html), enter a brand floor, select a synthetic member, enter their office, and return to the overview. The organization directory and meeting rooms are available from the campus. The public source smoke test returned HTTP 200 for the overview, organization directory and both meeting rooms, and confirmed the synthetic roster. This walkthrough needs no real Muse account. The separate Electron setup is described in the [README](../README.md).

## Lifecycle evidence

| Stage | What happened | Evidence |
| --- | --- | --- |
| Understand | The author described account switching and fragmented team coordination. Codex inspected the existing project, handoff and screenshots to identify the missing navigation and account boundaries. | [Project handoff](交接文档-Muse-Creative-Campus-2026-12-27.md) |
| Plan | Codex separated floor navigation, member actions, account settings and shared account access into independently testable pieces. The author approved the organization structure. | [Dated evidence](codex-evidence.md) |
| Design | The design gives each account an isolated browser session and each member a stable office. The local host connects the browser UI to the organization and shared account services. | [Architecture](ARCHITECTURE.md), [agent guide](../AGENTS.md) |
| Implement | Codex edited project documentation and review fixes and exercised the synthetic organization setup. DSH implemented substantial parts of the Electron migration, floor navigation and account settings. The author provided product decisions and walkthrough feedback. The legacy account-center code has separate attribution. | [Dated evidence](codex-evidence.md), [third-party notices](../THIRD_PARTY_NOTICES.md) |
| Test | Codex ran 46 desktop, overview, office-entry and meeting-room checks on the public baseline. Separately, Codex ran 53 desktop checks and 45 real Electron checks with mock pages on the local approval candidate. | [Independent acceptance review](审查报告-Muse在线状态与审批验收-2026-12-29.md) |
| Review | Codex found that approval UI disappearance can be logged as success and independently reproduced the difference between a prior all-online snapshot and current backend presence. The author reported clipping and incorrect hand motion in a separate 3D prototype made with Muse. | [Independent acceptance review](审查报告-Muse在线状态与审批验收-2026-12-29.md) |
| Deploy | Earlier local desktop installation was verified and documented. For this publication, Codex started the public source from an isolated clone-equivalent worktree and confirmed four HTTP entry points and the synthetic roster. | [Dated evidence](codex-evidence.md) |
| Automate | The demo seeder and launcher automate local setup. Codex used DSH MCP to steer existing work and collect results, and reran checks independently. | [Launcher](../scripts/start-campus.mjs), [seeder](../scripts/seed-campus-org-demo.mjs), [dated evidence](codex-evidence.md) |

## Tools, models and attribution

Codex inspected the repository, compared revisions, edited multiple documents, ran Node and Electron verification, examined the 3D preview in a browser, and used the DSH MCP tools. Codex reported GPT-6 for the December 29 review; the reasoning setting was unavailable. Earlier DSH floor and browser-environment sessions record DeepSeek with `max`. The approval sessions record `deepseek-v4-1-flash-261214` with `high`. Missing historical model settings are marked unrecorded. DSH and Muse contributions are credited separately from Codex.

## Acceptance limits

The real-account operations and approval candidate are separate from the public synthetic demo. The isolated candidate kept multiple Chromium account windows running for recurring approvals. Hiding them affected visibility, while the user’s Task Manager capture showed roughly 1.66 GB of memory for its Electron group. Continuous online operation with the desktop closed remains unverified. The local Muse prototype also needs animation work on sit-to-stand clearance, wrist orientation during book pickup and placement, and fingertip contact during page turns. The prototype and real account data are outside this public demo.

The author supplied the scoring weights: lifecycle 30, Codex usage 25, model discipline 20, product quality 15, and problem value 10. The evidence above separates reproducible results, local experiments and pending acceptance.
