# AGENTS.md — Muse Creative Campus

> 本文件给参与本项目的 coding agent 与协作者使用。项目正在参加 **GeeksforGeeks × OpenAI Build with Codex** 比赛，截止约 2027-01-20。

## 项目目标

Muse Creative Campus 是独立于旧「叠号 / MCC」的新一代本地优先应用，把以下能力整合到一个产品里：

- **多 Muse 账号中心**：登录 / 切换 / 独立浏览器 / 任务调度（桌面端，沿用并改造自研 MCC 能力）。
- **3D 创意园区**：集团总景、品牌子公司 / 集团直属部门近景、每位 Muse 稳定的专属 3D 办公室、两间可进入的 3D 共享会议室。
- **组织与协作**：一个集团 + 三家品牌子公司 + 集团直属部门（如短视频切片、社交平台运营）；公司经理 / 部门负责人；共享人才市场；按权限雇佣 / 换岗 / 借调 / 退回；点人对话 / 派活 / 进入专属办公室；跨组织会议。
- **共享账号站**：1 账号 ↔ 1 号机 ↔ 1 固定出口 IP，FIFO 排队 / 租约 / 加密凭据库 / 固定 IP 校验。
- **内容大厅与账号站状态面板**：接真实后端，写入需要管理员或成员令牌。

原则与边界：

- 真实状态优先；读不到就明确标注「演示数据（合成）」或「未知」，禁止用随机数 / 模拟回复伪装真实在线、执行或发送成功。
- 首批执行厂商为 Muse，目标约 100 个真实 Muse（当前演示用合成数据）；Hark / Cue 以后接入，按 `providerId + accountUuid` 映射，首批不路由到 Muse 执行器。
- 旧项目 `MCC-company-office-preview`、旧「叠号」数据目录、旧生产 / 账号 / 浏览器 profile / vault / 更新流保持原状，只读参考，不修改。
- 不提交任何真实账号、密码、Cookie、Token、vault key；演示库与临时数据放 `.campus-runtime/`（已 gitignore）。
- 未获用户明确授权，不推送 GitHub、不发布 Release、不改旧仓库 `main` / Releases / tags。

## 参赛工作规则

1. 每完成一项功能或修复，就在 [`docs/codex-evidence.md`](docs/codex-evidence.md) 末尾追加记录。用一句话说明用户能感知的变化，写上实际日期、改动文件和验证命令或手动验收步骤及结果。记录 Codex、DSH 和项目作者各自的贡献。
2. 只记真实发生的工作。没跑的验证标为「未验证」，保留失败、跳过和未覆盖的范围。记录实际使用的模型和推理档位，查不到就写未记录。
3. 小步交付。按 README 的测试指引运行与变更相关的套件，并把结果写进证据日志。提交信息要说明具体的变化及影响。
4. 不提交密钥、令牌、Cookie 或真实账号信息。发现疑似密钥时暂停当前提交或发布并提醒项目作者。在记录中使用合成账号和脱敏后的运行结果。
5. 介绍项目时写清来源。`app/` 的旧账号中心和桌面壳源自「叠号」，沿用 Apache License 2.0。`desktop/` 的 Electron 账号中心移植了上游时区注入，沿用上游语言和浏览器环境预设。3D 园区、组织指挥中心、会议、任务调度对接及共享账号站由本项目新增。署名和涉及的文件见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。

## 技术栈

- **Node.js 24**（ESM，零第三方依赖，`node:sqlite`、`node:test`）：`campus/backend`、`campus/host`、`account-station`、根 `src/` 控制面、`scripts/`。
- **3D 园区前端**：原生 JS + 离线 Three.js（`public/vendor/`、`public/assets/`），无构建步骤；位于 `campus/frontend/`。
- **桌面端（主）**：Electron 45（Chromium 156，`desktop/`，`npm run desktop`）——主窗口直接加载本地 3D 园区，账号管理窗口 + 每个 Muse 账号独立 Chromium 会话（`persist:muse-<uuid>`）的 muse.ai 云端窗口；已去掉叠号旧界面（通讯录 / 代理池 / 笔记本 / 特别感谢 / 命令 / 登录 / 更新 / 团队分组等）。
- **桌面端（历史遗留）**：Tauri 2（Rust `app/src-tauri/`）+ React / Vite / TS（`app/src/`），仅保留作参考，不再是主入口。
- **测试**：`node --test`；部分测试在受限 Windows 沙箱需 `--import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none`。

## 目录速览

| 路径 | 说明 |
| --- | --- |
| `campus/frontend/` | 3D 园区前端：`campus-overview.*`（总景 / 分区近景 / 成员操作面板）、`org-preview.*`（集团组织 / 人才市场 / 会议面板）、`campus-meeting-room.*`（两间 3D 共享会议室）、`office3d.html` + `src/office-identity.js`（成员专属办公室）、`index.html` + `src/main.js`（Muse 10/13 样板工作室）、`serve.mjs`（静态预览） |
| `campus/backend/` | 园区后端（Node 24，零依赖）：花名册 / 状态 / 内容大厅 / 组织办公室 / 会议 / 成员动作 / 对话队列 |
| `campus/host/` | 本机同源集成 Host：静态前端 + `/api/campus/*` 代理 + 账号站只读状态代理 |
| `src/` | 组织与调度核心：`office-scheduler.js`、`office-directory.js`、`office-meetings.js`、`office-collaboration.js`、`server.js` 等 |
| `public/` | 3D 资产：离线 Three.js、GLB 家具 / 人物、`office-scene.js`、`office-geometry.js`、`office-org-view.js` |
| `account-station/` | 共享账号站控制面 + 固定 IP 号机 runner |
| `desktop/` | **Electron 桌面端（新）**：`main.mjs`（主进程：内置启动园区后端+Host、窗口与 IPC）、`accounts-store.mjs`（账号 UUID 存储）、`accounts.html/js`（账号管理窗口）、`settings.html/js`（基础设置窗口）、`preload-*.cjs`、`tests/` |
| `app/` | 旧 Tauri 2 桌面端（历史遗留，不再作为主入口） |
| `scripts/` | `start-campus.mjs` 一键启动、`seed-campus-org-demo.mjs` 合成演示数据、`office-worker.mjs` 等 |
| `tests/`、`campus/backend/test/`、`campus/frontend/test/`、`app/tests/` | 测试 |
| `docs/` | 交接、架构、交付说明与 `codex-evidence.md` 证据日志 |

## 运行方式

### 1) 一键启动园区

默认端口：Host `47962`、园区后端 `47961`、账号站 `47820`。

```powershell
# 可选：指定隔离数据目录（不设则用 %LOCALAPPDATA%\Muse-Creative-Campus\dev）
$env:CAMPUS_DATA_ROOT = "$PWD\.campus-runtime\demo"
$env:CAMPUS_ORG_SOURCE = "demo"
node scripts/seed-campus-org-demo.mjs --db "$env:CAMPUS_DATA_ROOT\campus\office.sqlite3" --total 100
node scripts/start-campus.mjs
```

- `npm run campus:start -- --open` 等价于 `node scripts/start-campus.mjs --open`。
- 入口：
  - `/campus-overview.html` — 3D 员工总景 / 分区近景 / 成员操作面板（支持 `?zone=...`、`?member=...` 深链）
  - `/org-preview.html` — 集团组织 / 人才市场 / 会议面板
  - `/campus-meeting-room.html?room=shared-a`（或 `shared-b`）— 两间 3D 共享会议室
  - `/office3d.html?officeKey=<officeKey>` — 成员专属 3D 办公室（目录页 `/office/<officeKey>` 可进入）
  - `/` — Muse 10/13 样板工作室
- 当前本机演示实例（2026-12-27 交接时）：`CAMPUS_DATA_ROOT=.campus-runtime/demo`、`CAMPUS_ORG_SOURCE=demo`，Host `http://127.0.0.1:49623`、后端 `49621`、账号站 `49620`。
- 演示令牌写入数据目录 `tokens.json`（`campusAdmin` / `stationAdmin`）；**不要打印或提交**。
- 只读样板工作室：`node campus/frontend/serve.mjs` → `http://127.0.0.1:47960/`。

### 2) 桌面端（Electron / Chromium 内核，主入口）

```powershell
npm install
npm run desktop        # electron . 运行（DSH shell 内需先 env -u ELECTRON_RUN_AS_NODE）
npm run test:desktop   # 账号存储单测
npm run build:desktop  # electron-builder → dist-desktop/（portable + NSIS 安装包 + win-unpacked）
```

- 主窗口 = 3D 园区：`desktop/main.mjs` 在 Electron 主进程里启动 `campus/backend`（`createServer`）和 `campus/host`（`createCampusHost`，端口从 47961 / 47962 起找空闲），首次自动在用户数据目录 seed 100 位合成演示成员；主窗口加载 `http://127.0.0.1:<host>/campus-overview.html`，`preload-campus.cjs` 暴露 `window.campusDesktop`（`openCloudChat` / `openAccountManager` / `openSettings` / `operatorToken`）；本地桌面端自动以 owner 验证操作者，无需粘贴令牌。
- 顶栏「账号管理」→ `desktop/accounts.html`：新增 Muse 账号（生成账号 UUID，独立分区 `persist:muse-<uuid>` 并打开 muse.ai 登录窗口）、打开云端对话页、重命名、删除（确认后清本机分区数据）；UUID 可用于园区组织页「登记待聘 Muse」的 `accountUuid` 绑定。园区点成员「对话」→「打开云端 Muse 对话页」→ `window.campusDesktop.openCloudChat({ providerId, accountUuid })` → 打开/聚焦该账号的 muse.ai 窗口；本机没有该账号时提示去账号管理添加。
- 顶栏「设置」→ `desktop/settings.html`：显示应用版本 / Electron·Chromium·Node 内核版本 / 账号数 / 园区地址（复制、在浏览器打开）/ 数据目录（打开目录）；菜单 `Ctrl+,` 也可打开。
- 账号云端窗口剥离 UA 里的 `Electron/…` 与 `muse-creative-campus/…`，呈现普通 Chrome UA；分区 Cookie / 存储互相隔离（见 `desktop/tests/electron-walkthrough.mjs` 的隔离断言）。
- 数据目录：`%APPDATA%\muse-creative-campus`（`accounts.json`、`campus-admin-token.txt`、`campus-data/`）；可用 `MUSE_CAMPUS_DESKTOP_USERDATA` 指定隔离目录。旧「叠号」目录不读取。
- **本机两个坑**：① DSH shell 默认带 `ELECTRON_RUN_AS_NODE=1`，直接跑 `electron .` 会变成 Node 模式（`require('electron')` 返回路径字符串），需 `env -u ELECTRON_RUN_AS_NODE`；② 从 `D:\save_files\aDrive\...`（aDrive 虚拟盘）直接运行 Electron 会 0xc0000005 崩溃，开发测试请复制 app 文件 + electron dist 到本机盘运行，或使用 `dist-desktop/` 的 electron-builder 产物（安装/解压到本地盘运行）。
- 历史 Tauri 端（`app/`，不再作为主入口）：构建必须启用 `tauri/custom-protocol`（`RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-msvc npx tauri build --no-bundle`）；直接 `cargo build --release` 会以 dev 模式加载 `devUrl`（`http://localhost:1420`）导致「localhost 拒绝连接」。

## 测试与验证

```bash
# 3D 总景 / 分区近景 / 成员面板（直接运行）
node campus/frontend/test/campus-overview.test.mjs          # 8/8
node campus/frontend/test/campus-overview-boot.test.mjs     # 1/1
node campus/frontend/test/campus-meeting-room.test.mjs      # 5/5
node campus/frontend/test/campus-meeting-room-boot.test.mjs # 5/5
node campus/frontend/test/office-entry.test.mjs             # 2/2
node campus/frontend/test/office-entry-boot.test.mjs        # 3/3
node campus/frontend/test/muse-model.test.mjs               # 4/4

# 园区后端（5 个文件，共 21 项）
node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none \
  campus/backend/test/campus.test.js campus/backend/test/office-org.test.js \
  campus/backend/test/office-meetings.test.js campus/backend/test/office-member-actions.test.js \
  campus/backend/test/office-cloud-chat.test.js

# 根控制面 / 组织 / 目录 / 会议 / 启动器 / seed（共 41 项）
node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none \
  tests/office-scheduler.test.js tests/office-organization.test.js tests/office-directory.test.js \
  tests/office-cross-org-meeting.test.js tests/start-campus-env.test.js tests/seed-campus-demo.test.js

# 桌面端 office 模型 / 渲染 / 原生 worker / 园区对话桥（22 项）
node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none \
app/tests/office-model.test.mjs app/tests/office-render.test.mjs \
  app/tests/office-native-worker.test.mjs app/tests/office-campus-chat-bridge.test.mjs

# Electron 桌面端账号存储（2 项）与真实 Chromium 走查（需先运行 Electron 并开 --remote-debugging-port=9336）
npm run test:desktop
ELECTRON_CDP_PORT=9336 node desktop/tests/electron-walkthrough.mjs   # 21/21（含设置窗口 4 项）

cd app && npx tsc --noEmit

# 真实无头 Chrome 走查（需隔离演示链 + 9334 端口无头 Chrome；详见脚本头注释）
CAMPUS_E2E_HOST=http://127.0.0.1:49633 CAMPUS_E2E_TOKENS=.campus-runtime/e2e/tokens.json \
  node campus/frontend/test/campus-walkthrough.mjs all
```

- 受限 Windows 沙箱里 `node --test` 派生子进程会被拒绝：后端 / app 测试用上面的 `--test-isolation=none` 加 preload；前端测试直接 `node <file>`。
- 浏览器 E2E（`campus/frontend/test/e2e.mjs`，需 9334 端口无头 Chrome）是历史 58/58 基线；改动 3D 样板工作室时再跑。Chrome / DPAPI 调试权限需用户明确授权。
- 提交前至少跑受影响测试；改了 `app/` 再跑 `tsc --noEmit`。

## 协作约定（必须遵守）

1. **证据日志**：每完成一个功能，在 [`docs/codex-evidence.md`](docs/codex-evidence.md) 追加一条，写清 **日期 / 实现者 / 改动与文件 / 验证环境、命令或实际操作及结果 / 尚未验收的事项**。分别标注 DSH 的实现、自测和 Codex 的独立审查或验收。由 Codex 完成的文档和现场操作按实际归属记录。只记录真实发生的工作与结果。
2. **提交信息**：写清楚改了什么、为什么，禁止 `update` / `fix` / `changes` 这类空话。
3. **改动前先读**：相关交接 / 交付文档（`docs/交接文档-*.md`、`docs/*交付-*.md`、`docs/PHASE*.md`）与目标文件；不重复实现已有能力。
4. **演示与真实分开**：演示数据必须显示「演示数据（合成）」；真实账号绑定、真实外发、浏览器 / DPAPI 权限等需用户明确授权后再做。
5. **安全**：不把令牌、密码、Cookie、vault key 写进代码、日志、聊天或提交；不触碰旧 MCC 目录与旧数据目录。
6. **发布**：不推送 GitHub、不发布、不改旧仓库历史，除非用户明确确认。

### Codex 与 DSH 的工作流

1. Codex 阅读现有实现和交接，明确任务目标、允许改动范围、验收条件及测试环境；DSH 实现功能并自测，Codex 独立验收。
2. 新任务先调用 `dsh_projects` 查找已有的 **Muse-Creative-Campus** 项目，再用 `dsh_chat` 传入 `project_id`、`title`、`prompt` 和 `reasoning_effort: "high"`。按项目作者最新指定，新建 DSH 任务明确选择 `high`，记录工具实际返回的模型和档位；若所选模型不支持该档位，先检查 `dsh_info`，不默默换档。`project_id` 控制 DSH 侧栏归属。单独传 `cwd` 只指定执行目录，会话会留在未分组。桥接没有权限参数，新会话采用 DSH 当前设置的默认权限。
3. 保存返回的 `session_id` 和 `after_seq`，用 `dsh_result` 查询进度和交付。需要追问或补充现场发现时，使用同一 `session_id` 调用 `dsh_chat`，运行中及时反馈用 `mode: "steer"`，排在当前回复之后用 `mode: "queue"`。对已在处理的事项复用原会话。
4. 在证据日志中说明实际调用方式、任务交接和复验结果。将合成数据、真实账号、浏览器视觉、单测和安装版验收分别标注。日志中不写入令牌、密码、Cookie 等机密。
5. 比赛提交材料入口为 [`docs/Build-with-Codex-参赛证据包.md`](docs/Build-with-Codex-参赛证据包.md)，按八个阶段组织，引用原始记录。Codex 和 DSH 的模型信息分别记录，无法核实的历史档位标为未记录。
