# Muse Creative Campus 交接文档（供 GPT 审查）

- 交接时间：2026-12-27 18:02（北京时间）
- 项目目录：`D:\save_files\aDrive\DeepSeek Harness\Muse-Creative-Campus`
- 当前状态：**第一里程碑已可运行，但尚未成为单一整合安装包，也未推送 GitHub**
- 目的：让 GPT 先审查需求、现状、安全边界和风险，之后再派下一批任务。

---

## 0. 一句话概括

我们从旧「叠号 / MCC」自研代码复制出一个**独立新项目**，已做出：

1. 新的 Tauri 桌面端（新应用标识、新数据目录、新品牌），保留 Muse 多账号登录/切换/任务调度核心，MSVC release 构建通过；
2. 可交互的 3D 温馨工作室样板间（Three.js，58/58 项前端 E2E 通过，桌面/手机截图已有）；
3. 园区后端（花名册、状态 source、内容大厅、账号站只读代理，12/12 测试通过）；
4. 共享账号站控制面 + 固定 IP 浏览器号机 runner 原型（合计 85/85 测试通过）；
5. 本机同源 Host 与一键启动脚本，已把 3D 内容大厅和账号站状态接入真实后端。

尚未完成：两间高级会议室、20/100 个独立 Muse 工作室、真实任务状态桥、桌面端嵌入园区、账号站安全录入 UI 与 4 个 Google 固定 IP 号机实机接入、GitHub 新代码推送。

---

## 1. 用户确认的需求与决定

1. **新软件独立立项**：不再把新功能塞进旧「叠号 / MCC」；新软件要接管 Muse 多账号登录/切换/任务调度。
2. **3D 园区**：一个总园区；每个 Muse 专属工作室；Muse 10/13 先做完整样板；现有 20 位 Muse 进花名册，结构支持约 100 位；至少两间高级会议室；内容分享大厅。
3. **内容分享大厅**：先做内部 Muse/团队协作版，不做公开分享；支持发布、阅读、点赞、评论、作者/时间、删除/隐藏、持久化；审核很重要。
4. **共享账号借用站**：
   - 支持 Google / Microsoft / GitHub 等共享账号；
   - 同一账号同一时间只能一个 Muse 用，其余按 FIFO 排队，用完释放；
   - 用户计划提供 4 个 Google 小号，每个号机必须**固定出口 IP**，用户可提供静态住宅/落地代理；
   - **1 账号 ↔ 1 号机 ↔ 1 固定 IP**；不轮换、不自动切备用出口；
   - 真实凭据只走独立安全服务，不放进 3D 页面、聊天或日志。
5. **任务状态**：优先读 Muse 原生真实任务状态；读不到时使用新软件自己的任务引擎或外部桥（可接 MCC 云端任务状态）；无真实来源时用模拟状态，必须显著标注“模拟”，禁止随机数伪装真实。
6. **Muse Spaces 不保留**：用户选择只做独立新软件；Muse Spaces 版本已停止（Muse 10 账号里可能留下未完成的“Muse 创意园区”Space，不再依赖）。
7. **浏览器内核偏好**：用户认为 Chrome 内核优于 Edge。已把 Chrome 作为浏览器任务、号机 runner、园区预览的默认选择；但 Tauri 桌面端内嵌账号网页仍是 WebView2（Edge 内核），尚未改成 Electron/外接 Chrome。
8. 用户没有提供参考视频；3D 采用默认“温馨治愈微缩公寓”风格。
9. 用户之前确认：旧「叠号」保持原状，不关闭、不破坏；旧账号数据不自动导入新软件。

---

## 2. 项目与 GitHub 状态

- GitHub 仓库已从 `666su/Multi-Agent-Command-Center` 重命名为 `666su/Muse-Creative-Campus`（管理员权限已验证；旧 URL 仍会重定向）。
- 仓库描述已更新为 Muse Creative Campus 定位。
- **重要**：新项目目录目前**没有 `.git`**；新代码未提交、未推送。GitHub 的 `main` 仍是改名前的旧 MCC 代码；旧 MCC 的 Releases / tags 也还在同一个仓库下。旧版更新器可能误读这些 Releases。
- 旧 MCC 工作目录（`D:\save_files\aDrive\DeepSeek Harness\MCC-company-office-preview`）、旧叠号运行实例、旧 VPS 服务与长稳验证均未被本项目的开发操作改动（GitHub 仓库改名除外）。
- 新项目里**没有**旧账号数据库、Cookie、Token、vault key、浏览器 profile 或真实账号凭据。

---

## 3. 当前可运行成果与验证结果

| 模块 | 位置 | 结果 |
| --- | --- | --- |
| 3D 工作室前端 | `campus/frontend/` | E2E **58/58** 通过（基线；之后 Lead 又接了内容大厅/账号站面板，未重跑完整 E2E）；截图 15 张；零外网运行时依赖 |
| 园区后端 | `campus/backend/` | `node --test` **12/12** 通过 |
| 账号站控制面 | `account-station/src/` | 10 项测试通过（包含在下面 85 项中） |
| 固定 IP 号机 runner | `account-station/runner/` | 75 项测试通过；`account-station` 根运行 `node --test` 共 **85/85** 通过 |
| 桌面端 | `app/` | `npm run build` 通过；`cargo +stable-x86_64-pc-windows-msvc check` 通过；`build --release` 通过；exe 约 15.9 MB |
| 集成 Host + 启动 | `campus/host/`、`scripts/start-campus.mjs` | 已实际启动并验证：内容大厅发布、点赞、账号站状态读取成功（测试帖已清理） |

### 桌面端可运行 exe

`D:\save_files\aDrive\DeepSeek Harness\Muse-Creative-Campus\app\src-tauri\target\release\muse-creative-campus.exe`

- 新标识 `com.ldjx.musecampus`；新数据目录 `%APPDATA%\com.ldjx.musecampus`、`%LOCALAPPDATA%\com.ldjx.musecampus`。
- 旧数据目录 `%APPDATA%\com.ldjx.accountmanager` 未读取、未改动。
- 已用空账号库冒烟启动，账号数=0；**未做真实 Muse 登录/切换/任务调度端到端验证**（需要用户在新应用里重新登录）。
- 完整改版与隔离说明：`app/MUSE_CAMPUS_MIGRATION.md`。
- 当前 exe 未打包 sing-box sidecar；完整 Tauri 打包需要补 `app/src-tauri/binaries/sing-box-*.exe`。

### 3D 工作室前端

- 运行：`node campus/frontend/serve.mjs` → `http://127.0.0.1:47960/`（无后端时内容/账号面板显示离线说明）。
- 经集成 Host 运行：`http://127.0.0.1:47962/`（见下）。
- 已实现：微缩公寓视觉、GLB 家具 + 程序化床/茶几/地毯/窗帘/黑胶/显示器/挂画/绿植、原创 micro-Muse、工作/思考/等待/空闲/听音乐/夜间睡眠/庆祝/挥手问候动画、旋转/缩放/平移/复位/全景、点击角色/灯/窗帘/家具、昼夜/模拟天气、六个状态按钮、工作计时、桌面/手机适配、WebGL 降级、`prefers-reduced-motion`。
- 仍是模拟：角色状态、天气、光照、专注时长、工作室身份均不来自真实 API；内容/账号面板已接入真实后端（见下）。
- 仅验证 Chrome（无头 SwiftShader + 桌面 Chrome 内核）；Safari/Firefox/真机未实测；无音频；程序化关键姿态动画，非骨骼/动捕。
- 只有 Muse 10/13 在同一模板房间中切换；**20 位独立工作室、100 位扩展、两间高级会议室尚未实现**。

### 园区后端

- Node 24 + 内置 `node:sqlite`，零 npm 依赖；默认 `127.0.0.1:47961`。
- 数据：花名册（seed 仅 Muse 10 / TechCypress / manager 与 Muse 13 / TechCypress2 / employee，无真实 UUID）、状态（`state` + 必须显式提供的 `source`）、内容帖子/评论/点赞/审核/审计。
- API 摘要：
  - 公开：`/api/campus/health`、`/api/campus/overview`、`/api/campus/account-station`、`/api/campus/content/posts`、`/api/campus/content/posts/:id`；
  - 写入（管理员令牌或每 Muse 令牌）：`POST /api/campus/muses/:id/status`、`POST /api/campus/content/posts`、`POST /api/campus/content/posts/:id/comments`、`POST /api/campus/content/posts/:id/like`；
  - 管理（仅管理员令牌）：Muse CRUD、每 Muse 令牌、帖子/评论隐藏/删除、审计等。
- 默认数据目录 `%LOCALAPPDATA%\Muse-Creative-Campus\campus-data`；`CAMPUS_ADMIN_TOKEN` 必填，否则拒绝启动。
- 没有外部桥轮询；真实状态需外部用带 `source` 的 API 推送。种子欢迎帖是系统内容，不是成员发布。
- 没有真实用户账号系统；人类作者通过管理员令牌；内容审核 API 已有，但管理 UI 未做。

### 共享账号站控制面

- 位置：`account-station/src/`；默认 `127.0.0.1:47820`；`MAS_ADMIN_TOKEN` 必填。
- 已实现：成员/号机/令牌、FIFO 队列、幂等键、租约/续租（最多 60 分钟）/释放/超时、站级与成员级互斥、审计、AES-256-GCM 凭据库、固定 IP 校验（必须 active + 期望 IP 已设置 + 最近 5 分钟心跳匹配 + 无活动租约才可分配；不匹配会 block、撤销活动租约、不自动换 IP）。
- 管理 API、成员 API、号机会话 API 均有；凭据/代理/令牌/哈希不返回；租约令牌只交付一次。
- 默认数据目录 `%LOCALAPPDATA%\Muse-Creative-Campus\account-station`；真实号机尚未录入，四个 Google 账号和静态代理均未提供。

### 固定 IP 号机 runner

- 位置：`account-station/runner/`；Node 24、零依赖。
- 已实现：本地 relay 只监听 127.0.0.1，HTTP 绝对 URI + CONNECT 全部转发到上游静态 HTTP 代理，无直连代码路径；注入 Proxy-Authorization；浏览器强制走 relay（禁用 QUIC、禁 WebRTC 非代理 UDP、隔离 `--user-data-dir`、CDP 只绑定 127.0.0.1）；每次心跳前经 relay 请求 `ipCheckUrl`，仅 `observedIp === expectedIp` 才心跳；不匹配退出/停机，不伪造心跳；租约时启动/暴露 CDP，释放/超时关闭浏览器；profile 默认保留以维持 Google 登录态。
- 测试：75/75 通过；不依赖真实网络/Chrome/账号。
- 限制：上游只支持静态 `http://` 代理，`https://` 与 SOCKS4/5 明确未支持；无登录/2FA/验证码自动化；无远程隧道；CDP 本地无认证；控制面信任 runner 上报的 IP（runner 自己通过 relay 探测）；`always` 模式不清理站点数据；IPv6/OS 后台流量需配合主机防火墙。
- 真实 Google 首次登录仍需人工在号机浏览器完成；不得绕过 2FA/captcha。

### 桌面端（Muse 多账号登录/切换/任务调度）

- 基于自研 MCC 代码改版，新 identifier、新 app data 目录、新 exe 名、新 NSIS 安装目录、新更新源/UA、新同步事件域/设备指纹；主要可见文案已改为 Muse Creative Campus。
- Muse 多账号登录/切换/群聊/派单/任务调度核心保留；关键实现见 `app/MUSE_CAMPUS_MIGRATION.md`。
- 仍保留内部兼容标识：深链 scheme（`musespace://` 等）、MCP 工具名 `diehao_*`、`MAAM_SYNC`/`.maam`、浏览器扩展旧名/旧存储 key、部分 AI 提示词中的旧名称、旧应用图标/Logo、website/README/sync-server 文档。
- 未接入新园区标签/窗口；桌面端目前还是旧账号管理界面 + 指挥中心骨架。
- 未验证真实 Muse 登录/切换/任务调度；未验证旧账号 `.maam` 备份导入新应用。

### 集成 Host 与启动

- `campus/host/server.mjs`：127.0.0.1:47962；服务 `campus/frontend/`；`/vendor`、`/assets` 映射到 `public/`；同源代理 `/api/campus/*` 到 47961；代理 `/api/account-station/status` 到 47820。
- 已修复并验证 Host 转发 `X-Campus-Actor` 头（内容点赞需要）。
- `scripts/start-campus.mjs`：启动 account-station(47820) + campus-backend(47961) + host(47962)；在 `%LOCALAPPDATA%\Muse-Creative-Campus\dev` 生成本地 `tokens.json`（campusAdmin / stationAdmin，不打印）；`--open` 优先用真实 Chrome 应用窗口打开（用户 Chrome 偏好）。
- 当前会话中该脚本可能仍在后台运行；如已停止，在项目根运行 `npm run campus:start -- --open`。

---

## 4. 现在如何打开 / 验证

```powershell
cd "D:\save_files\aDrive\DeepSeek Harness\Muse-Creative-Campus"

# 3D 园区 + 内容大厅 + 账号站状态（真实同源后端）
npm run campus:start -- --open
# 或 node scripts/start-campus.mjs --open

# 仅静态 3D 工作室（无后端，面板离线）
node campus/frontend/serve.mjs

# 测试
cd campus/backend; node --test                 # 12/12
cd ../../account-station; node --test          # 85/85（控制面 + runner）
cd ../app; npm run build                       # 前端构建
```

- 3D 园区：`http://127.0.0.1:47962/`
- 内容大厅写入令牌：`%LOCALAPPDATA%\Muse-Creative-Campus\dev\tokens.json` 中的 `campusAdmin`；仅在本地，不发聊天/日志。
- 桌面端：运行上面的 `muse-creative-campus.exe`。
- 当前本机环境：Windows；Node `D:\app\nodejs\node.exe` v24.15.0；Chrome 已安装；Rust 使用 `cargo +stable-x86_64-pc-windows-msvc`；GNU `cargo check` 会因 PATH 缺 `dlltool.exe` 失败（环境问题，非代码）。
- `app/node_modules` 当前是指向旧本地测试目录的 junction，仅用于开发构建；新机器需要正常 `npm install`；不应提交该 junction。

---

## 5. 安全与凭据边界

- 新项目没有真实账号密码、Cookie、Token、vault key 或真实账号数据；测试全部 dummy。
- 开发用 `tokens.json`、`vault.key`、`config.json`、profile、SQLite 等都在受保护/忽略目录；不得提交或打印。
- 共享账号站真实凭据只应进加密凭据库/号机本地配置；不进 3D 前端、不进聊天、不进日志。
- 固定 IP 必须 1 账号 ↔ 1 号机 ↔ 1 静态出口 IP；不能轮换/自动切备用；IP 校验失败即下线；runner 不直接保存账号密码。
- 用户要求“Chrome 内核优先”；已把 `src/browser.js` 的 Chrome 探测顺序放到 Edge 前、runner 配置示例用 Chrome、园区启动用 Chrome 应用窗口；桌面端账号内嵌网页仍是 WebView2（Edge），这是一个待用户决定的架构点。
- 旧「叠号」的账号数据、Cookie、浏览器 profile、vault.key 不复制到新项目；旧账号迁移需显式 `.maam` 导入或重新登录。
- 不得绕过 Google/Microsoft/GitHub 的 2FA/验证码；固定 IP 只能降低风险，不能保证平台不二次验证。
- 旧 MCC 生产、旧云服务、旧长稳不在新项目改动范围；处理旧系统前应先读旧交接文档并确认当前状态。

---

## 6. 已知风险 / 待修项（审查重点）

### 高优先级

1. **GitHub 新代码未提交/未推送**：仓库 main 仍是旧 MCC 代码；旧 Releases/tags 还在；发布前需决定覆盖/分支策略并清理旧 Release，避免更新器误读。
2. **桌面端 `src/` 根服务仍带旧标识/路径**：`src/server.js` 仍使用 `MCC_DATA_DIR`、`MCC_TOKEN`、`MCC_PORT`、`/api/health` 返回 `multi-agent-command-center`；`src/vault.js` 默认 vault 路径仍是 `~/.config/multi-agent-command-center/vault.key`，临时目录也是旧名。`app/` 桌面端数据隔离已审计，但根 `src/` 尚未完成品牌/路径迁移；需确认新应用启动本地服务时不会读到旧 vault/旧数据目录。
3. **真实账号未做端到端登录/切换/调度验证**：只做了编译、空数据冒烟；新应用接管 Muse 账号仍需用户重新登录测试。
4. **4 个 Google 固定 IP 号机未接入**：真实静态代理/账号未提供；账号站管理 UI 未做（task-10）；runner 仅支持静态 HTTP 代理；无登录/2FA 自动化；无远程隧道。
5. **内容大厅/账号站面板集成后完整 E2E 未重跑**：58/58 是面板改造前基线；Lead 做了独立 UI 冒烟（真实发布/点赞/账号站状态）；应更新/重跑 `campus/frontend/test/e2e.mjs`。
6. **桌面端内嵌账号仍是 WebView2（Edge）**：与用户 Chrome 偏好不一致；要完全改 Chrome 需改 Electron 或外接 Chrome，需要产品决定。
7. **未整合为单一软件**：园区与桌面端目前是两套运行入口；桌面端园区标签/自动启停 Host 未做（task-9）；exe 未包含 sing-box sidecar。

### 中/低优先级

8. **功能缺口**：两间高级会议室、20/100 独立工作室、真实任务状态桥（task-6/7/8）未完成。
9. **3D 前端仍是模拟状态/天气**；后端状态 API 已具备，但前端还没消费真实 status。
10. **品牌清理不彻底**：应用图标/Logo、browser-extension、website、README、sync-server 文档、部分内部提示词仍为旧品牌；移动端插件包名/Keychain 未改（本次未构建移动端）。
11. **旧账号迁移**：不会自动导入；需文档/工具。
12. **应用更新器**：新仓库 URL 已改，但旧 Releases 仍在；未发版。
13. **依赖自包含**：`app/node_modules` 是旧目录 junction；新环境需 npm install。
14. **浏览器 E2E 仅 Chrome/SwiftShader**；Safari/Firefox/真机未测。
15. **Host/后端/账号站均无 TLS，仅回环**；若未来远程暴露需加认证与 TLS，不可直接公网暴露。
16. **Muse Spaces** 已停止；Muse 10 中可能有未完成草稿，不要继续投入或误当成品。

---

## 7. 团队任务板（共享任务）

已完成：
- `task-1` 3D 样板工作室前端（campus-3d）
- `task-2` 园区花名册/状态/内容后端（campus-api）
- `task-3` Muse 账号管理器迁移/改版/构建（account-core）
- `task-4` 固定 IP 号机 runner（station-runner）
- `task-5` 集成 Host、启动、文档、验证（lead）

待办（未分配，可按需派给队友）：
- `task-6` 两间高级会议室 3D 场景（建议 scope `campus/frontend/meeting/`）
- `task-7` 20/100 Muse 工作室花名册与按需加载
- `task-8` 真实任务状态桥（原生优先 / 新软件任务引擎）
- `task-9` 桌面端嵌入园区标签/自动启停 Host/统一打包
- `task-10` 账号站安全录入管理 UI + 4 个 Google 固定 IP 号机接入

---

## 8. 建议 GPT 审查重点

1. 新软件的数据隔离是否真的完整：除 `app/` 外，根 `src/` 的旧 env/vault/路径是否会被新应用误用；旧数据是否完全隔离。
2. 固定 IP 号机链路：控制面 IP 校验 + runner 上报可信度 + 代理无回退/防泄漏是否足以支撑“固定 IP”承诺；是否需要在 runner/控制面增加独立出口探测、主机防火墙或强制 TLS 隧道。
3. 账号站安全模型：租约令牌一次性交付、凭据加密、管理员令牌、CDP 本地无认证、profile 持久化与借用人之间的数据清理/隐私边界。
4. 桌面端接管 Muse 登录/切换/任务调度的可验证性：需要怎样的真实登录/切换/调度验收清单。
5. GitHub 替换策略：新项目无 git 历史，是否覆盖 `main` / 新分支 / 清理旧 Releases；如何避免旧安装包被新更新器误判。
6. Chrome 偏好：接受“园区/号机/浏览器任务用 Chrome，账号内嵌窗口保留 WebView2”，还是要求全量 Chrome（Electron/外接 Chrome）。
7. 内容大厅的协作与审核：当前仅内部令牌写入；是否需要用户账号体系、公开链接、举报/审核工作流。
8. 下一阶段任务拆分与优先级（task-6 至 task-10）。

---

## 9. 关键文件索引

- 新项目总说明：`README.md`
- 架构与路线：`docs/ARCHITECTURE.md`、`docs/ROADMAP.md`
- 3D 前端：`campus/frontend/README.md`、`campus/frontend/screenshots/desktop-day.png` 等
- 园区后端：`campus/backend/README.md`
- 账号站控制面：`account-station/README.md`
- 账号站号机 runner：`account-station/runner/README.md`
- 集成 Host：`campus/host/README.md`、`campus/host/server.mjs`
- 启动脚本：`scripts/start-campus.mjs`
- 桌面端迁移说明：`app/MUSE_CAMPUS_MIGRATION.md`
- 旧项目（只读参考，不要混用）：`D:\save_files\aDrive\DeepSeek Harness\MCC-company-office-preview`
- 旧项目任务交接：`D:\save_files\aDrive\DeepSeek Harness\MCC-company-office-preview\docs\MCC集团公司与人才市场-任务交接-2026-12-27.md`

---

## 10. 审查后下一步建议

1. 先修/确认根 `src/` 的旧标识与数据路径隔离、更新器/Releases、Chrome 决策；
2. 补跑并更新 3D 前端 E2E，加入内容大厅/账号站真实后端测试；
3. 推进 task-6（会议室）、task-7（20/100 工作室）、task-8（真实状态桥）；
4. 做 task-10 的账号站安全录入 UI，等待用户通过安全入口提供 4 个静态住宅/落地代理与账号；
5. 做 task-9 桌面端嵌入园区与统一打包；
6. 新软件首版验收后再决定提交/推送 GitHub 与发布。
