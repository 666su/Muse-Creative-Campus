# Muse Creative Campus

独立的新一代软件项目：**多 Muse 账号登录/切换/任务调度 + 3D 创意园区 + 共享账号池 + 内容协作**。

> GitHub 仓库已从 `666su/Multi-Agent-Command-Center` 重命名为 `666su/Muse-Creative-Campus`。
> 本项目独立于旧的「叠号 / MCC」运行实例：应用标识 `com.ldjx.musecampus`，独立数据目录；不自动复用旧账号数据库、浏览器配置或凭据。
> Muse Spaces 版本已按决定停止，不再作为交付目标。

## 当前可运行成果（第一里程碑）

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

### 4. 桌面端（Muse 多账号登录/切换/任务调度）

- 位置：`app/`
- 已从自研 MCC 代码迁入并改版为 **Muse Creative Campus**：新应用标识/新数据目录/新窗口标题与主要品牌文案；Muse 多账号登录、切换、群聊、派单与任务调度核心保留。
- 构建验证：`npm run build` 通过；`cargo +stable-x86_64-pc-windows-msvc check` 通过；`cargo +stable-x86_64-pc-windows-msvc build --release` 通过。
- 可运行 exe：`app/src-tauri/target/release/muse-creative-campus.exe`（约 15.9 MB；未打包 sing-box sidecar）。
- 身份隔离：数据写入 `%APPDATA%\com.ldjx.musecampus` / `%LOCALAPPDATA%\com.ldjx.musecampus`；未读取旧 `%APPDATA%\com.ldjx.accountmanager`。
- 旧账号不会自动导入；需重新登录或使用旧应用 `.maam` 备份手动导入。
- 注意：桌面端内嵌账号网页容器仍为 Tauri WebView2（Edge 内核）；浏览器任务/号机/园区预览已优先使用真实 Chrome。若要把桌面端内嵌网页也完全换成 Chrome，需要另行改为 Electron 或外接 Chrome。

## 立即查看

- **3D 园区（本机预览）**：`http://127.0.0.1:47962/`
  - 若服务未启动，在项目根目录运行：
    ```powershell
    npm run campus:start -- --open
    ```
    或 `node scripts/start-campus.mjs --open`（默认用真实 Chrome 应用窗口打开；本地数据在 `%LOCALAPPDATA%\Muse-Creative-Campus\dev`）。
  - 内容大厅写入令牌保存在本地 `%LOCALAPPDATA%\Muse-Creative-Campus\dev\tokens.json`（`campusAdmin`），不要发到聊天/日志。
- **桌面端账号中心**：运行 `app/src-tauri/target/release/muse-creative-campus.exe`（全新空账号库）。
- 静态只读样板间单独运行：`node campus/frontend/serve.mjs` → `http://127.0.0.1:47960/`（无后端，面板显示离线说明）。

## 目录

- `app/`：Tauri 桌面端（React/Vite + Rust）。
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

1. 两间高级会议室 3D 场景与切换；
2. 每个 Muse 专属工作室（现有 20 位花名册、Muse 10/13 完整样板，扩展到约 100 位按需加载）；
3. 真实任务状态桥接（Muse 原生优先，否则本软件任务引擎/外部桥）；
4. 桌面端加入“园区”标签/窗口，统一启动体验；
5. 4 个 Google 固定 IP 号机 + Microsoft/GitHub 的安全录入与实机验证；
6. 账号站管理界面、旧账号受控迁移、完整打包（sing-box sidecar）与发布。

## 安全说明

- 不提交任何账号密码、Cookie、Token、vault key 或真实用户数据。
- 新应用使用独立标识与数据目录，不读写旧「叠号」数据。
- 旧 MCC / 叠号、旧云办公服务与长稳验证保持原状。
