<p align="center">
  <a href="./README.md"><img src="https://img.shields.io/badge/English-0052CC?style=for-the-badge" alt="English"></a>
  <a href="./README.zh-CN.md"><img src="https://img.shields.io/badge/%E4%B8%AD%E6%96%87-495057?style=for-the-badge" alt="中文"></a>
</p>

# 🏢 Muse Creative Campus —— 一个园区，管好所有 Muse 账号

一个**本地优先的桌面工作台**：把多个 Muse 账号放在同一台电脑上管理——可漫游的 3D 创意园区、每账号独立的浏览器环境
（固定代理节点、时区、语言、稳定的屏幕/CPU/内存）、带固定出口 IP 规则的共享账号站，以及公司 / 部门 / 办公室 / 会议的
组织协作层。

本项目参加 **GeeksforGeeks × OpenAI「Build with Codex」** 比赛。仓库中的演示数据全部明确标注为合成数据——不含任何真实账号、
密码、Cookie 或 Token。

![含合成演示数据的 3D 园区总景](docs/evidence/floor-fix-2026-12-28/overview-all-desktop-1280x800.png)

*五层 3D 园区总景——100 位合成演示成员，界面明确标注演示数据（合成）。*

| 组件 | 说明 |
| --- | --- |
| 桌面端 | Electron 45 · Chromium 156 · Node.js 24+（主入口：`desktop/`） |
| 3D 前端 | 原生 JS + 离线 Three.js，无需构建（`campus/frontend/`） |
| 后端 / Host | Node 24 零第三方依赖，内置 `node:sqlite`（`campus/backend/`、`campus/host/`） |
| 每账号浏览器 | 每个 Muse 账号独立 Chromium 会话分区 `persist:muse-<uuid>` |
| 每账号网络 | 默认 / 直连 / 固定节点——HTTP、HTTPS、SOCKS5（可选 Basic 认证），失败不静默回落直连 |
| 共享账号站 | 1 账号 ↔ 1 号机 ↔ 1 固定出口 IP；FIFO 排队、租约、AES-256-GCM 凭据库 |
| 平台 | Windows 10/11（桌面端）；Web 预览可在任何有 Node 24 的系统运行 |

> 👤 **作者：Jason** ｜ 📝 博客：https://blog.20240606.xyz/ ｜ 🐙 GitHub：https://github.com/666su

---

## 为什么做这个

在一台电脑上跑多个 Muse 账号，通常要在多套浏览器配置、代理和登录之间来回切换，还容易搞不清哪个账号在哪。
Muse Creative Campus 把它们收进一个地方：

- **一个桌面应用**：打开就是 3D 园区，每个 Muse 账号拥有独立的浏览器会话。
- **每账号一个固定节点**：账号 ↔ 号机 ↔ 出口 IP 对齐，凭据不进入日志与界面回显。
- **一张组织视图**：账号映射到公司、部门、办公室和会议室，100 位成员以楼层平面呈现，而不是一张表格。

---

## 功能

### 1. 3D 创意园区（`campus/frontend/`）

- **五层园区**由实时组织目录推导：1F 公共层（人才市场、共享会议区、共享账号站入口）→ 品牌公司层（演示为
  TechCircuit、TechCypress、TechBalsam）→ 集团直属层。
- **纯悬停姓名浮签**：仅在鼠标悬停成员/工位时显示一个，移开立即隐藏；点击成员打开操作面板（详情 / 对话 / 派活 / 进入 3D 工作室）。
- **成员专属 3D 工作室**：`/office3d.html?officeKey=…`；集团组织页：`/org-preview.html`；两间共享 3D 会议室：
  `/campus-meeting-room.html?room=shared-a|shared-b`。
- **共享账号站只读状态页**：`/campus-account-station.html`，只显示号机、排队和可用状态，绝不显示凭据。
- **3D 样板工作室**：`/` 的温馨微缩公寓工作室，含原创迷你 Muse 角色、昼夜变化、模拟天气与状态（明确标注模拟）、
  可互动家具与对话入口。
- 无 WebGL 时提供明确的降级提示，楼层导航和成员列表仍然可用。

### 2. Electron 桌面端（`desktop/`）

- **主窗口直接是 3D 园区**：主进程内置启动园区后端 + 同源 Host，首次运行自动 seed 100 位合成演示成员，并自动以
  owner 身份验证操作者，无需粘贴令牌。
- **账号管理（Ctrl+2）**：每个账号卡片有 ↑ 上移 / ↓ 下移 按钮调整顺序（持久化）；新增 Muse 账号 → 生成账号 UUID，创建独立 Chromium 会话分区 `persist:muse-<uuid>` 并打开
  muse.ai 登录窗口；也可打开云端对话页、重命名、删除（同时清理该账号分区数据与加密代理凭据）。账号 UUID 用于在
  园区组织页把待聘成员绑定到真实账号。
- **云端对话桥**：在园区点成员「对话」会打开 / 聚焦该账号的 muse.ai 窗口；本机没有该账号时明确提示，不猜测。
- **设置（Ctrl+,）**：应用版本、Electron / Chromium / Node 内核版本、账号数、园区地址（复制 / 在浏览器打开）、
  数据目录（打开目录），以及可选的 **Muse 网页自动授权** 开关。
- **Muse 网页自动授权（默认关闭，按需开启）**：开启后，每个 Muse 账号窗口及其弹窗会监听页面，自动点击可见的
  `Allow once` / `Allow` / `Always allow` / `允许` / `始终允许` / `批准` / `同意` 按钮（不会匹配拒绝/取消），开关对已打开的
  窗口立即生效并持久化到 `desktop-settings.json`。它也会自动同意共享信息、上传文件等请求，请只在信任的任务上开启；
  Muse 下拉里自带的「Always allow for this scheduled task」仍可用于按任务授权。
- **待处理选择与授权提醒**：每个 Muse 窗口会把页面上可见的授权按钮和「选择题/选项」上报给桌面端主进程；3D 员工总景顶部会出现
  黄色提醒条和「待处理 N」角标（列出正在等你的账号），专门页面 `/campus-prompts.html` 按账号列出每个待选问题/授权及其
  选项按钮，点选项就会把选择送回对应 Muse 页面（等同于点击页面里的那个选项），也可一键打开该账号窗口亲自处理。
- **旧 Tauri 端**（`app/`）仅保留作历史参考；当前主入口是 `desktop/`。

### 3. 每账号节点与浏览器环境（`desktop/account-environment.mjs`）

- **每账号网络方式**：默认 / 直连 / 固定节点。
  - 固定节点支持**自动选协议**以及显式 HTTP、HTTPS、SOCKS5，可选 Basic 认证。选择「自动」时，测试连接和每次
    打开账号窗口都会用该账号的凭据探测同一节点上 HTTP / HTTPS / SOCKS5 的隧道建立延迟，并选用延迟最低的可用协议
    （按节点+凭据缓存 10 分钟）；未写协议的粘贴地址默认「自动」，带 scheme 的 URL 保留原协议。
  - 「测试连接」超时为 20 秒，避免慢速住宅网关被误判为超时。
  - 自动模式只考虑 Electron/Chromium 真正能用的协议：HTTP、HTTPS 代理与无认证 SOCKS5；需要用户名密码的 SOCKS5
    会被判为不可用（Chromium 不会为 SOCKS5 触发 `app.on('login')`，无法带认证）。探测瞬断会自动重试一次，探测失败时
    回退到 HTTP；账号管理里每个账号可用 ↑ 上移 / ↓ 下移 调整顺序并持久化。
  - 使用 Chromium `fixed_servers` 路由；固定节点故障**绝不回落到直连**。
  - 代理凭据经 Electron `safeStorage` 加密存入 `account-proxy-secrets.json`；`accounts.json`、IPC、界面和日志
    不保存、不回显明文凭据。
  - 不支持的协议（VMess / VLESS / SS / Trojan / Hysteria2 / TUIC / AnyTLS、订阅、代理池）会给出可操作的拒绝提示。
- **粘贴节点地址**：支持完整 `http(s)://`、`socks5://` URL，以及代理商常见无协议格式
  `主机:端口:用户名:密码` 与 `用户名:密码@主机:端口`；无协议输入不猜协议，需要先显式选择。
- **草稿「测试连接」**：使用独立的内存会话，经当前草稿节点返回实际出口 IP 与延迟，阻止重定向，不写账号文件；
  仅当协议/主机/端口与已保存节点完全一致时才复用已保存认证。
- **浏览器环境**：IANA 时区预设、语言自动（沿用旧映射）或显式、UA 剥离 Electron 标识并带每会话请求头守卫、
  按 Muse UUID 确定性派生（FNV-1a）的稳定屏幕/CPU/内存值。设置在下一次打开该账号窗口时生效。
- 自动化测试只使用本地模拟目标；真实 Muse 登录与真实 muse.ai 未在测试中执行。

### 4. 共享账号站（`account-station/`）

- 控制面原型：**1 账号 ↔ 1 号机 ↔ 1 固定静态出口 IP**；FIFO 排队、幂等请求、租约 / 续租 / 释放 / 超时回收、
  站级与成员级互斥、审计日志、固定 IP 校验（不匹配即阻断，不自动换 IP）、AES-256-GCM 凭据库。
- Runner 原型：固定出口本地 relay（HTTP + CONNECT，无直连回退）、经 relay 校验出口 IP、仅校验匹配时心跳、
  隔离 Chrome profile / CDP。
- **尚未包含**：登录 / 2FA / 验证码自动化、真实 Google / Microsoft / GitHub 号机凭据录入；Runner 不保存账号密码。

### 5. 园区后端与组织（`campus/backend/`、`src/`）

- SQLite 持久化：花名册与状态（`source` 区分真实与模拟）、组织（公司、部门、经理室、集团直属部门、人才市场）、
  办公室、跨组织会议、成员动作、内容大厅（帖子 / 评论 / 点赞 / 隐藏删除 / 审计）与云端对话请求队列。
- 管理员令牌 + 每 Muse Worker 令牌；令牌哈希存储；写操作需要对应权限。
- 公共读取只返回最小组织投影——不含账号 UUID、私聊、任务正文或 owner 令牌。

---

## 截图

| 总景 | 品牌层近景 |
| --- | --- |
| ![总景](docs/evidence/floor-fix-2026-12-28/overview-all-desktop-1280x800.png) | ![TechCircuit 层](docs/evidence/floor-fix-2026-12-28/techcircuit-desktop-default-1280x800.png) |

*全部截图为合成演示数据（100 位演示成员，界面标注「演示数据（合成）」）。*

---

## 快速开始

### 桌面端（Windows，从源码运行）

需要 **Node.js 24+**、Windows 10/11；请放在本机磁盘运行（从云同步虚拟盘直接启动 Electron 可能崩溃）。

```powershell
npm install
npm run desktop          # Electron 主窗口 = 3D 园区（Ctrl+2 账号管理，Ctrl+, 设置）
npm run build:desktop    # electron-builder → dist-desktop/（便携版 + NSIS 安装包）
npm run test:desktop     # 桌面端单测
```

> 如果你的 shell 带有 `ELECTRON_RUN_AS_NODE=1`（部分 agent shell 默认会带），运行 `npm run desktop` 前先取消它。

首次运行会在 `%APPDATA%\muse-creative-campus\` 创建数据（`accounts.json`、`campus-admin-token.txt`、`campus-data/`）。
可用 `MUSE_CAMPUS_DESKTOP_USERDATA` 指向隔离数据目录。旧「叠号 / MCC」数据目录不会被读取或修改。

### Web 园区（浏览器预览）

默认端口：Host **47962**、园区后端 **47961**、账号站 **47820**。

```powershell
$env:CAMPUS_DATA_ROOT = "$PWD\.campus-runtime\demo"
$env:CAMPUS_ORG_SOURCE = "demo"
node scripts/seed-campus-org-demo.mjs --db "$env:CAMPUS_DATA_ROOT\campus\office.sqlite3" --total 100
npm run campus:start
```

打开 `http://127.0.0.1:47962/campus-overview.html` 看 3D 总景，`/org-preview.html` 看集团组织页，
`/campus-meeting-room.html?room=shared-a` 看共享会议室，`/` 看样板工作室。写入操作需要的令牌会写入该数据目录的
`tokens.json`，请只保留在本机。

英文演示入口：`http://127.0.0.1:47962/campus-overview.html?lang=en`（中文入口保持默认；本 README 保留现有中文截图）。

只读样板工作室单独运行：`node campus/frontend/serve.mjs` → `http://127.0.0.1:47960/`（无后端）。

---

## 目录结构

```text
desktop/                    Electron 桌面端（主入口）
  main.mjs                  主进程：园区后端 + Host、窗口与 IPC
  accounts.html / .js       账号管理 + 每账号节点/浏览器环境界面
  account-environment.mjs   代理解析、时区/语言/UA/屏幕派生
  proxy-secret-store.mjs    safeStorage 加密的代理凭据存储
  proxy-test.mjs            草稿连接测试（出口 IP + 延迟）
  preload-*.cjs             contextBridge preload
  tests/                    单测与隔离 Electron E2E 脚本
  preview/                  本机隔离预览启动器（合成模拟目标/代理）
campus/
  frontend/                 3D 园区前端（原生 JS + 离线 Three.js）
  backend/                  花名册 / 组织 / 办公室 / 会议 / 内容大厅 / 对话队列
  host/                     同源 Host：静态前端 + API 代理
account-station/            共享账号站控制面 + runner 原型
src/                        旧本地控制面 / 组织核心
public/                     离线 Three.js、人物（Rocketbox）、家具（Kenney）
scripts/                    start-campus.mjs、演示数据 seed、worker
app/                        旧 Tauri 2 壳（历史参考；源自叠号）
docs/                       架构、交接、Codex 证据、截图
tests/                      根目录单测 / 集成测试
```

---

## 测试

按改动范围运行相关测试；完整记录与最近一次结果见 [`docs/codex-evidence.md`](docs/codex-evidence.md)。

```bash
# 桌面端单测
npm run test:desktop

# 3D 前端测试（逐个直接运行）
node campus/frontend/test/campus-floors.test.mjs
node campus/frontend/test/campus-account-station.test.mjs
node campus/frontend/test/campus-overview.test.mjs
node campus/frontend/test/campus-overview-boot.test.mjs
node campus/frontend/test/office-entry.test.mjs
node campus/frontend/test/office-entry-boot.test.mjs
node campus/frontend/test/muse-model.test.mjs

# 园区后端（5 个文件）
node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none \
  campus/backend/test/campus.test.js campus/backend/test/office-org.test.js \
  campus/backend/test/office-meetings.test.js campus/backend/test/office-member-actions.test.js \
  campus/backend/test/office-cloud-chat.test.js

# 根控制面 / 组织 / 会议 / seed
node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none \
  tests/office-scheduler.test.js tests/office-organization.test.js tests/office-directory.test.js \
  tests/office-cross-org-meeting.test.js tests/start-campus-env.test.js tests/seed-campus-demo.test.js
```

隔离 Electron 端到端脚本（真实 Electron 45 / Chromium 156、临时应用副本、隔离 `userData`、本地模拟目标/代理——
不使用真实账号或真实 muse.ai）：

```bash
node desktop/tests/account-environment-e2e.mjs
node desktop/tests/proxy-paste-e2e.mjs
```

---

## 演示数据与真实数据

- **合成演示**：100 位演示 Muse 成员、演示品牌、共享会议室、本地预览云端/代理，界面一律标注「演示数据（合成）」。
- **真实数据**：本机 Muse 账号记录（UUID、别名、每账号节点/浏览器环境）只保存在你的本机应用数据目录，不会提交；
  真实 Muse 登录态 / Cookie 留在你本机的各账号 Chromium 分区中。
- **已知边界**：真实 Muse 登录流程、真实共享账号站号机、对真实端点的 HTTPS 代理 E2E、安装包签名未由自动化测试验证，
  具体范围以证据日志为准。

---

## 安全说明

- 不提交任何账号密码、Cookie、Token、vault key 或真实用户数据；`.campus-runtime/` 与本机数据目录已 gitignore。
- 代理凭据经 Electron `safeStorage` 加密；界面、IPC 与日志只暴露非机密元数据。
- 固定节点路径绝不回落直连；连接失败会给出可操作的原因。
- 本地园区 API 的令牌哈希存储；公共园区接口只返回最小组织投影。
- 无遥测、无后台上传；网络访问仅限你配置的端点（云端窗口的 muse.ai、你的代理节点，以及显式触发的连接测试探测）。

---

## 比赛与 Codex 证据

本仓库参加 **GeeksforGeeks × OpenAI「Build with Codex」** 比赛。完整证据包——哪些用 Codex 完成、哪些由 DSH 实现与自测、
Codex 的独立验收——记录在：

- [`docs/Build-with-Codex-参赛证据包.md`](docs/Build-with-Codex-参赛证据包.md) —— 八阶段证据包
- [`docs/codex-evidence.md`](docs/codex-evidence.md) —— 按日期记录改动文件、命令与结果
- [`AGENTS.md`](AGENTS.md) —— 仓库规则与协作约定

只记录真实发生的工作；未验证事项明确标注。

---

## 来源与许可

- **项目许可**：[MIT](./LICENSE)。
- **上游账号中心来源**：`app/` 下的旧桌面壳与账号中心思路源自
  [叠号 / Multi-Agent Account Manager](https://github.com/ldjx7/multi-agent-account-manager)（作者 ldxj7，
  Apache License 2.0，基准提交 `d3a228e`，v0.9.0）。Electron 账号中心移植了其时区注入脚本，并沿用语言和浏览器环境预设。
  本项目新增 Electron 桌面集成、3D 园区、组织与会议协作、任务调度对接、园区后端/Host 和共享账号站。详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- **3D 资源**：Three.js r188（MIT）、rocketbox-threejs（MIT，Microsoft Rocketbox 角色，MIT）、Kenney Furniture Kit 2.0
  （CC0）——许可证与署名文件随资源保存在 `public/` 下。
- 与 Muse 及文中提及的任何服务无关。
