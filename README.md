# Muse Creative Campus

独立的新一代软件项目：**多 Muse 账号登录/切换/任务调度 + 3D 创意园区 + 共享账号池 + 内容协作**。

> GitHub 仓库已从 `666su/Multi-Agent-Command-Center` 重命名为 `666su/Muse-Creative-Campus`。
> 本项目独立于旧的「叠号 / MCC」运行实例：应用标识 `com.ldjx.musecampus`，独立数据目录；不自动复用旧账号数据库、浏览器配置或凭据。
> Muse Spaces 版本已按决定停止，不再作为交付目标。

## 当前可运行成果

- **园区组织与协作**：集团总景可加载 100 位合成 Muse，按公司或部门查看工位与成员状态，从成员卡片进入个人 3D 工作室。组织页提供人才市场和两间共享会议室。五层导航和窄屏门牌已在本机源码预览中验收。
- **可复现演示**：先按下方步骤启动园区，再打开员工总景。演示数据用固定种子生成，真实任务状态、个人 Muse 账号和共享号机分别接入。
- **参赛与验收**：[八阶段证据包](docs/Build-with-Codex-参赛证据包.md)、[实际改动与验证日志](docs/codex-evidence.md)、[项目运行与协作说明](AGENTS.md)。

### 1. 3D 样板工作室

- 位置：`campus/frontend/`
- 内容：温馨治愈微缩公寓工作室（原木/暖光/柔和阴影），含工作区、休息区、睡眠区、落地窗、绿植、书架、挂画、窗帘、黑胶唱片机、咖啡等；
- 原创迷你 Muse 角色：眨眼、呼吸、转头、走路、书桌打字、托腮思考、窗边等待、沙发持书阅读与翻页、听音乐、上床睡觉、庆祝挥手；
- 交互：鼠标/触屏 360° 旋转、缩放、平移、复位、看全景；点击角色、台灯、窗帘、书桌、沙发、床、唱片机互动；右侧「与 Muse 10/13 对话」入口与键盘 `C`/`G`；
- 环境：本地时间昼夜、模拟天气（晴/多云/雨/雪，明确标注模拟）、六个模拟状态、工作计时；
- 验证：历史基线 `campus/frontend/test/e2e.mjs` **58/58**（接入内容/账号面板前）；本轮新增非浏览器模型测试 `campus/frontend/test/muse-model.test.mjs` **4/4 通过**，更新后的浏览器 E2E 尚未在受限沙箱内复跑；历史截图在 `campus/frontend/screenshots/`。
- 仍是本地模拟状态，真实任务状态联动/真实天气待接入。

### 2. 园区后端（已接入 3D 面板）

- 位置：`campus/backend/`
- 内容：Muse 花名册/状态（带 source 标记）、内容大厅帖子/评论/点赞/隐藏/删除/审计、账号站只读状态代理；
- 安全：管理员令牌 + 每 Muse 令牌，令牌哈希存储；模拟/真实状态用 `source` 明确区分；**12 项测试通过**。
- 3D 内容大厅已接入真实后端：可阅读、发布、评论、点赞（写入需要管理员或 Muse 令牌，令牌仅保存在当前标签页 sessionStorage）；账号借用站面板显示真实号机/排队状态，不显示任何凭据。
- 集成冒烟：通过 `scripts/start-campus.mjs` + `campus/host/server.mjs` 实际发布/点赞/切换账号站面板验证。

### 3. 共享账号站（控制面 + 号机 Runner 原型）

- 位置：`account-station/`
- 控制面：FIFO 排队、幂等、租约/续租/释放/超时回收、站级与成员级互斥、审计、固定 IP 校验（IP 不匹配即阻断，不自动换 IP）、AES-256-GCM 凭据库；**10 项测试通过**。
- Runner：本地固定出口 relay（HTTP + CONNECT，无直连回退）、经 relay 校验出口 IP、仅匹配时心跳、隔离 Chrome profile/CDP、租约生命周期；**75 项测试通过**（含真实控制面集成测试）。
- 固定 IP 规则：1 账号 ↔ 1 号机 ↔ 1 固定静态出口 IP；四个 Google 账号的静态住宅/落地代理与真实凭据尚未录入（等待用户通过安全入口提供）。
- 登录/2FA/验证码自动化、远程隧道未包含；Runner 不保存账号密码。

### 4. 桌面端（Electron / Chromium 内核，2026-12-27 大改造）

- 位置：`desktop/`（新版 Electron 45 / Chromium 156）；旧 Tauri 端 `app/` 保留为历史参考，不再是主入口。
- 主窗口直接是 **3D 园区**：主进程内置启动园区后端 + Host（`campus/backend/src/app.js`、`campus/host/server.mjs`），首次运行自动 seed 100 位合成演示成员并自动以 owner 身份验证操作者。已去掉叠号旧界面的通讯录 / 代理池 / 笔记本 / 特别感谢 / 命令 / 登录 / 更新 / 团队分组。
- 顶栏「账号管理」窗口：新增 Muse 账号（生成账号 UUID，使用独立 Chromium 会话分区 `persist:muse-<uuid>` 并打开 muse.ai 登录窗口）、打开云端对话页、重命名、删除（清理本机分区数据）。账号 UUID 用于园区组织页「登记待聘 Muse」的 `accountUuid` 绑定；点成员「对话」→「打开云端 Muse 对话页」会打开 / 聚焦该账号的 muse.ai 窗口，本机没有该账号会明确提示。
- 顶栏「设置」：应用版本、Electron / Chromium / Node 内核版本、账号数、园区地址（复制 / 在浏览器打开）、数据目录（打开目录）。
- 运行 / 构建：`npm run desktop` 在开发机运行；`npm run build:desktop` 生成 `dist-desktop/`；`npm run test:desktop` 账号存储单测；`ELECTRON_CDP_PORT=9336 node desktop/tests/electron-walkthrough.mjs` 真实 Chromium 走查 21/21。
- 数据目录：`%APPDATA%\muse-creative-campus`（`accounts.json`、`campus-admin-token.txt`、`campus-data/`）；可用 `MUSE_CAMPUS_DESKTOP_USERDATA` 指定隔离目录。旧「叠号」目录不读取。
- 本机已安装可运行版本，可通过「Muse Creative Campus」快捷方式启动。从本地磁盘运行 Electron 或解压版可避开云盘挂载上的运行问题。NSIS 安装包仍待构建验证。

## 立即查看

- **3D 员工总景**：[默认本机地址](http://127.0.0.1:47962/campus-overview.html)。根路径 `/` 是 3D 样板工作室，`/org-preview.html` 是集团组织页。
  - 需要 Node.js 24 或更新版本。若服务未启动，在项目根目录运行：
    ```powershell
    $env:CAMPUS_DATA_ROOT = "$PWD\.campus-runtime\demo"
    $env:CAMPUS_ORG_SOURCE = 'demo'
    node scripts/seed-campus-org-demo.mjs --db "$env:CAMPUS_DATA_ROOT\campus\office.sqlite3" --total 100
    npm run campus:start
    ```
  - 该数据目录下的 `tokens.json` 含本机写入令牌，应保留在本机。
- **桌面端（Electron/Chromium）**：本机安装版通过「Muse Creative Campus」快捷方式启动。开发机可在本地磁盘执行 `npm install`、`npm run desktop`。顶栏「账号管理」管理各自独立的 Muse 会话。
- 静态只读样板间单独运行：`node campus/frontend/serve.mjs` → `http://127.0.0.1:47960/`（无后端，面板显示离线说明）。

## 目录

- `desktop/`：Electron 桌面端（主入口）：主进程 / 账号管理窗口 / preload / 测试。
- `app/`：旧 Tauri 桌面端（历史参考）。
- `src/`：原有本地 Node 控制面与账号/任务核心（待继续接入新软件）。
- `public/`：3D 资源（离线 Three.js、家具/人物资产与许可证）。
- `campus/frontend/`：3D 样板工作室前端。
- `campus/backend/`：园区花名册/状态/内容大厅后端。
- `campus/host/`：本机同源集成 Host（静态前端 + API 代理）。
- `account-station/`：共享账号站控制面与 runner。
- `scripts/start-campus.mjs`：一键启动园区后端、账号站、Host。
- `docs/ARCHITECTURE.md`、`docs/ROADMAP.md`：架构与路线。
- `app/MUSE_CAMPUS_MIGRATION.md`：桌面端迁移/改版/构建报告。

## 下一步待完成

1. 对最终候选版复跑浏览器和安装验收，解决会议轮次状态测试的时序差异。
2. 验证真实任务状态桥接，以及 Google、Microsoft、GitHub 共享号机的实际接入与固定出口。
3. 打包并验证面向评委的可运行发布版，或提供独立的可公开访问演示。

## 安全说明

- 不提交任何账号密码、Cookie、Token、vault key 或真实用户数据。
- 新应用使用独立标识与数据目录，不读写旧「叠号」数据。
- 旧 MCC / 叠号、旧云办公服务与长稳验证保持原状。
