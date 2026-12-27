# Muse Creative Campus 桌面端迁移与改版说明

> 范围：`app/`（Tauri 2 桌面端 + React/Vite 前端）。`desktop/` 目录当前为空。
> 本文记录 2026-12-27 里程碑：在**不复制旧「叠号」账号数据**的前提下，让新的
> Muse Creative Campus 桌面端拥有独立身份/数据目录，保留 Muse 多账号登录/切换与任务调度能力，
> 并完成第一批用户可见的品牌改版。
> 旧「叠号」/MCC 运行实例、VPS 与旧数据目录均未改动。

## 1. 身份与数据隔离现状

| 项目 | 旧值 | 新值 | 状态 |
| --- | --- | --- | --- |
| Tauri identifier | `com.ldjx.accountmanager` | `com.ldjx.musecampus` | 已改（`src-tauri/tauri.conf.json`；`lib.rs` / `platform.rs` 的显式路径已由 Lead 替换） |
| Windows `app_data_dir` | `%APPDATA%\com.ldjx.accountmanager` | `%APPDATA%\com.ldjx.musecampus` | 由 identifier 派生 + `resolve_default_app_data_dir()` 显式同名 |
| Windows `app_local_data_dir` | `%LOCALAPPDATA%\com.ldjx.accountmanager` | `%LOCALAPPDATA%\com.ldjx.musecampus` | 由 identifier 派生（`manager-webview2-safe`、WebView2 默认用户目录） |
| 账号 WebView2 profile | 旧数据目录下 `profiles\<uuid>` | 新数据目录下 `profiles\<uuid>` | `platform.rs:5430` 等由 `app_data_dir` 拼接，自动隔离 |
| 账号/群聊/设置存储 | 旧 `accounts.json` / SQLite | `%APPDATA%\com.ldjx.musecampus\accounts.json` 等 | 无跨目录迁移逻辑；`load_or_migrate_store` 只读传入的新路径（旧格式**字段**迁移保留，不读取旧目录） |
| 单实例锁 | 旧 identifier | 新 identifier | `tauri-plugin-single-instance` 按 app identifier 区分，新应用不会唤醒/复用旧「叠号」进程 |
| Windows WebView2 策略校验 | 旧 app_id | `app.config().identifier` = 新值 | `platform.rs` `with_windows_account_proxy*` 调用处传入 identifier |
| Cargo 包名 / 产物 exe | `multi-agent-account-manager` v0.9.18 | `muse-creative-campus` v0.1.0 | exe 名变为 `muse-creative-campus.exe`，不再与旧应用同名；`[lib] name = multi_agent_account_manager_lib` 保留（内部符号） |
| NSIS 安装目录 | `Diehao` | `Muse Creative Campus` | `src-tauri/nsis/installer.nsi` `INSTALLDIRNAME`；卸载注册表项按 `${PRODUCTNAME}` = `Muse Creative Campus` |
| Android identifier 覆盖 | `com.mcc.diehao` | `com.ldjx.musecampus` | `src-tauri/tauri.android.conf.json`（仅配置，未构建 Android） |
| 更新源 | `666su/Multi-Agent-Command-Center` | `666su/Muse-Creative-Campus` | `updater.rs` 三个常量；UA 改为 `muse-creative-campus/<ver>` |
| 其他 HTTP UA | `multi-agent-account-manager/<ver>` | `muse-creative-campus/<ver>` | `updater.rs`、`hot_update.rs`、`welfare.rs`、`telegram_notify.rs` |
| 自建同步事件域 | `diehao-self-hosted-v1` | `muse-campus-self-hosted-v1` | `self_hosted_sync.rs`；避免与旧应用共用同一 E2EE 事件命名空间 |
| 设备指纹种子 | `diehao-dev-v1:` | `muse-campus-dev-v1:` | `self_hosted_sync.rs` `format_stable_device_id`；新应用在同一台机器上不会得到旧应用的设备 ID |
| 社区/致谢远程配置 | `ldjx7/multi-agent-account-manager` | `666su/Muse-Creative-Campus/main/app/...` | `updater.rs`、`community.json`、`thanks.json`；仓库未推送时自动回退本地文案 |
| 诊断包文件名/标题 | `diehao-diag-*.txt` / `Diehao Diagnostic Bundle` | `muse-campus-diag-*.txt` / `Muse Creative Campus Diagnostic Bundle` | `session_manager/mod.rs` |
| 移动端插件包名 | `com.ldjx.accountmanager`（Android Java 包、iOS keychain service） | 未改 | 仅移动端；未在本次 Windows 里程碑构建范围内，见 §6 |

### 已确认不会读写旧「叠号」数据的依据

- `app/src-tauri/src` 与 `app/src` 中已无 `com.ldjx.accountmanager`、`multi-agent-account-manager` 运行时引用
  （仅剩移动端插件包名、测试夹具字符串，以及文档/website/sync-server 等非运行时内容）。
- 桌面端所有持久化均通过 `app.path().app_data_dir()` / `app_local_data_dir()`（或
  `resolve_default_app_data_dir()` 显式新目录）获得根路径：
  `accounts.json`、`profiles/<uuid>`（每账号独立 WebView2 profile、Cookie、时区、代理）、
  `desktop-window-state.json`、`dropped_attachments/`、`browser-extension/`、`hot_dist/`、
  `cue-relay/`、`cue-callback-*`、诊断日志、observability 日志。
- 新仓库/新应用目录中**不存在**旧 `accounts.json`、SQLite 库、WebView2 profile 或凭据；也没有
  从旧目录复制/导入的逻辑。旧账号如需迁移，必须由用户显式导出 `.maam` 加密备份后在新应用导入
  （或重新登录），这是有意设计。
- 本机没有 `app/.env.local` 或 `src-tauri/src/extensions_local/pro.env`，因此
  `DIEHAO_SERVER_URL` / `DIEHAO_PRO_PUBLIC_KEY_B64` / `MAAM_RELAY_URL` 均未编译进二进制，
  不会默认连接旧「叠号」官方服务；`self_hosted_sync.rs` / `updater.rs` 的旧官方域名仅在测试断言中出现。

### 有意保留的内部标识（不随品牌改名，避免破坏兼容）

- 深链/回调 scheme：`musespace://`、`hark-desktop://`、`cue://`、`cuedev://` 属于 Muse/Hark/Cue 平台回调；
  `diehao-desktop://` 是桌面控制注入脚本与 WebView 内部导航用的自定义 scheme（`desktop_tools.rs`、
  `webview_lifecycle.rs`），不是系统级文件关联，保留可避免破坏既有注入/回调逻辑。
- MCP 工具名/服务名：`diehao_*`、`diehao-desktop`（`mcp_bridge.rs`）——已接入 Claude Code / Codex 的
  工具名保持稳定；仅工具描述与错误文案改为 Muse Creative Campus。
- 浏览器扩展：`browser-extension/` 的显示名仍为「叠号浏览器伴侣」，`chrome.storage` key 仍为
  `diehao_*`（独立扩展，未在本次改版范围）。
- 内部提示词/代码块标记：```diehao-desktop、```diehao-workflow、`diehao_studio_*`、`[MCC-OFFICE:...]`、
  笔记本/桌面控制系统提示词中的「叠号」字样（`desktop_tools.rs`、`notes_desktop_tools.rs`、
  `group_transport.rs`、`browser_bridge.rs`、`mcp_bridge.rs` 工具名）。这些是 AI 协议/兼容文本，
  改掉会带来行为风险。
- 同步包魔数 `MAAM_SYNC`、`.maam` 备份扩展名、`maam_*` localStorage key、`multi_agent_account_manager_lib`
  crate 名：格式/内部兼容标识，保留。
- 媒体缓存文件名前缀 `diehao-muse-media-`、诊断/临时目录前缀：仅内部文件名，保留。

## 2. 本次品牌改版清单（用户可见）

| 区域 | 文件 | 改动 |
| --- | --- | --- |
| HTML 标题与启动文案 | `index.html` | `<title>Muse Creative Campus</title>`；启动文案「正在加载 Muse Creative Campus…」 |
| 文档标题 | `src/i18n.ts`、`src/main.ts` | 中英文 `document.title` 均为 `Muse Creative Campus` |
| 主窗口标题/任务栏 | `src-tauri/src/session_manager/mod.rs` | `APP_TITLE = "Muse Creative Campus"`（`lib.rs` 创建窗口与 `set_title` 使用） |
| 托盘菜单与提示 | `src-tauri/src/lib.rs` | 「退出 Muse Creative Campus」/「Quit Muse Creative Campus」，tooltip `Muse Creative Campus`；中英文切换同步 |
| 顶部品牌名/Logo aria-label/移动端标题 | `src/main.ts` | `Muse Creative Campus` |
| 云账号相关文案（旧「叠号账号」→「园区账号」） | `src/main.ts`、`src/locales/en.ts` | 登录/注册/管理账号按钮、弹窗标题、抽奖提示、命令面板等；英文 `Campus account` |
| 设置/控制电脑/MCP/大脑文案 | `src/main.ts`、`src/locales/en.ts` | 「允许 Muse Creative Campus 中的 AI 助手…」「开放 Muse Creative Campus 能力给…」「为 Muse Creative Campus 配置…」 |
| 浏览器授权回调提示 | `src/main.ts`、`session_manager/auth_providers.rs`、`webview_lifecycle.rs`、`platform.rs`（Hark OAuth 回跳页） | 「返回『Muse Creative Campus』」、Hark 回跳页 title/文案 |
| 通知/测试通知/Telegram 默认标题 | `session_manager/mod.rs`、`telegram_notify.rs` | `Muse Creative Campus · 通知测试`、`Muse Creative Campus 通知` 等 |
| 诊断包标题/文件名 | `session_manager/mod.rs` | `Muse Creative Campus Diagnostic Bundle`、`muse-campus-diag-*.txt` |
| 外部消息通道（微信/QQ/Telegram）文案 | `im_channel.rs` | 帮助、未授权、群聊/账号列表、绑定提示改为 Muse Creative Campus（命令语法 `/m`、`/group` 等保持不变） |
| 错误/权限提示 | `lib.rs`、`storage/database.rs`、`sync_bundle.rs`、`cloud_sync.rs`、`bridges_im.rs`、`desktop_tools.rs`、`mcp_bridge.rs`、`direct_chat.rs` | 「园区账号」/`Muse Creative Campus` 替换可见提示；WebDAV 示例目录改为 `/dav/muse-campus/` |
| Muse 内新建会话标题 | `protocol_muse.rs`、`session_manager/direct_chat.rs`、`group_execution.rs` | `Muse Creative Campus 内置大脑旁聊` / `翻译旁聊` / `网关旁聊` / `群聊 · <群名>`（首次使用会新建会话，旧旁聊记录仍保留在 Muse 侧） |
| GitHub 链接 | `src/main.ts`、`src-tauri/Cargo.toml` | `https://github.com/666su/Muse-Creative-Campus` |
| 感谢/社区配置 | `src/main.ts`、`updater.rs`、`community.json`、`thanks.json` | 标题/副标题改为 Muse Creative Campus，QR 图片与 GitHub 链接指向新仓库 `app/public/`、`app/community.json` |
| 本地办公室/执行端文案 | `src/office.ts`、`src/office-native-panel.ts` | 「请先在 Muse Creative Campus 中添加并同步账号」「Muse Creative Campus 必须持续运行」 |
| 版本号一致性 | `src-tauri/Cargo.toml`、`Cargo.lock` | 0.9.18 → 0.1.0，与 `tauri.conf.json`、`app/package.json` 一致（`app_version` 快照与 UA 不再报旧版本号） |
| 包锁文件 | `package-lock.json` | 根 name 改为 `muse-creative-campus-app` |
| 其他小项 | `platform.rs` | Linux `systemd-inhibit --who`、macOS Cue 回调组件 `CFBundleName/DisplayName`、线程名、Cue relay `.app` 名改为新品牌 |

未改（有意保留或后续处理）：

- `browser-extension/`（扩展名称/图标/`diehao_*` 存储 key）、`website/`、`README*.md`、`MCC_INTEGRATION.md`、
  `sync-server*/` 文档与站点中的旧品牌。
- 应用图标 `src-tauri/icons/*`、`public/logos/app-logo.svg` 仍是旧「叠号」图形（仅改了 aria-label）。
- 内部 AI 提示词/工具名（见 §1 末）。
- `src/extensions/local/index.ts` 的「指挥中心」本地扩展仍保留（含本地办公室/云端 3D 办公室/Muse 执行端入口），
  是任务调度 UI 的一部分；后续由新园区前端替代。

## 3. Muse 多账号登录 / 切换 / 任务调度实现（关键文件）

### 3.1 多账号与登录

- `src-tauri/src/providers.rs`：`ProviderId::muse()`（`"muse"`）等平台标识。
- `src-tauri/src/site_adapters.rs`：Muse 站点适配器（`muse.ai`、`*.muse.ai` 宿主匹配、选择器覆盖）。
- `src-tauri/src/session_manager/accounts_proxy.rs`：`select_provider`、`add_account` /
  `add_account_inner_with_relay`（备注名、独立代理、时区、导入 Cookie、代理池节点）；
  `remove_account`、`reorder_accounts` 等。
- `src-tauri/src/session_manager/webview_lifecycle.rs`：每账号独立 WebView2 窗口/配置创建与保活；
  `switch_account` / `switch_account_by_index` / `switch_account_internal`（切换活跃账号）；
  `open_muse_network_url` 等。
- `src-tauri/src/platform.rs`：Windows 每账号 WebView2 数据目录（`profiles/<uuid>`）、独立代理/语言/时区、
  指纹注入、WebView2 实际数据目录核对（防串号）、Cookie 读写、`check_windows_proxy_overrides`；
  macOS/Linux 分支同文件。
- `src-tauri/src/protocol_muse.rs`：Muse 原生协议（`https://muse.ai`，NATS/Noise 连接、历史、发送、审批、
  上传、额度、旁聊）；`protocol_client.rs` 按平台分发。
- `src-tauri/src/session_manager/auth_providers.rs`：各平台授权/登录与浏览器回调（Muse 走内嵌 WebView 登录 +
  Cookie 捕获；`webview_scripts.rs` 注入脚本）。
- `src-tauri/src/storage.rs`：`AccountsStoreFile`（`accounts.json`：providers/accounts/groupChats/proxyPools/
  settings 等）；`src-tauri/src/storage/database.rs`：SQLite 快照/版本兼容。
- 前端：`src/main.ts`（平台栏、账号列表、新增账号弹窗、账号设置、智能切号、额度看板、切换命令
  `switch_account`）、`src/types.ts`（`ManagerSnapshot` 等类型）。

### 3.2 任务调度 / 办公室执行端

桌面端提供「Muse 执行端」：把本机已登录的 Muse 账号作为 worker 注册到办公室调度服务，认领并执行任务。

- 前端执行端：`src/office-native-worker.ts`（`nativeOfficeClient` / `nativeOfficeRpcClient`、
  `accountPresence`、`findOfficeReply`、心跳/认领/开始/续租/进度/完成/不确定等状态机，仅允许 `muse` 账号执行）。
- 执行端面板：`src/office-native-panel.ts`（渲染与交互）、`src/office.ts` / `src/office-model.ts`
  （本地办公室视图：员工状态、任务卡、部门群聊、私聊发送）。
- 本地办公室入口：`src/extensions/local/index.ts`（「指挥中心」标签页内的本地办公室 / 云端 3D 办公室 / Muse 执行端切换）。
- 原生 RPC：`src-tauri/src/lib.rs` `office_worker_request`（仅 `manager` webview 可调用；强制 HTTPS 或回环 HTTP；
  仅允许白名单路由：`/api/office/worker/self|manager|heartbeat|claim|jobs/<id>/start|renew|progress|complete|uncertain`）。
- 调度与任务引擎（Node 服务，位于仓库根 `src/`，**不在本次 `app/` 写范围**）：
  `src/office-scheduler.js`（office_* 表、成员/部门/租约/任务队列/转岗/经理消息/招聘/会议）、
  `src/task-engine.js`（通用任务状态机 `draft→queued→assigned→running→…`）、`src/server.js` 路由注册
  （`/api/office/worker/*` 等）。本里程碑只验证桌面端编译与执行端接口未受影响，Node 服务由 Lead/其他任务处理。
- 群聊协同/派单：`src-tauri/src/session_manager/group_chat.rs`、`group_execution.rs`、`group_transport.rs`
  （并行/评审/接力/指挥官模式、`[MCC-OFFICE:<jobId>]` 标记关联任务回复）、`direct_chat.rs`（单聊）。

## 4. 构建与启动

### 4.1 前端

```bash
cd app
npm run build          # tsc && vite build，产物在 app/dist
npm run dev            # Vite 开发服务器 http://localhost:1420
```

> 注：本工作区 `app/node_modules` 是指向旧本地测试目录的 junction（由 Lead 创建），仅用于本地构建；
> 新机器请先 `npm ci` / `npm install`。

### 4.2 桌面端 Rust（Windows）

工具链现状（本机）：

- 默认 Rust 工具链为 `stable-x86_64-pc-windows-gnu`，但 PATH 上没有 MinGW `dlltool.exe`，
  直接 `cargo check` 会在 `parking_lot_core` 报 `error calling dlltool 'dlltool.exe': program not found`。
  WinLibs MinGW 位于 `D:/mcc-tc/mingw64/bin`（旧构建记录），使用 GNU 工具链前需把它加入 PATH：
  `export PATH="/d/mcc-tc/mingw64/bin:$PATH"`。
- 本机同时装有 MSVC 工具链，Tauri 官方推荐 MSVC，已验证：

```bash
cd app/src-tauri
cargo +stable-x86_64-pc-windows-msvc check     # 已通过（Finished dev profile）
cargo +stable-x86_64-pc-windows-msvc build --release
# 产物：app/src-tauri/target/release/muse-creative-campus.exe
```

完整 Tauri 打包（需要 `tauri.desktop.conf.json` 里的 `binaries/sing-box` sidecar，当前仓库未放入）：

```bash
cd app
npm run tauri -- build --config src-tauri/tauri.desktop.conf.json
```

开发运行（新身份 + 空数据目录）：

```bash
cd app
npm run tauri -- dev        # 或：npm run dev + cargo run
# 首次启动会创建 %APPDATA%\com.ldjx.musecampus 与 %LOCALAPPDATA%\com.ldjx.musecampus
```

### 4.3 验证结果（2026-12-27）

- `cd app && npm run build`：**通过**（tsc 无错误；vite 22 modules，dist/assets/index-*.js 已重新生成）。
- `cd app/src-tauri && cargo +stable-x86_64-pc-windows-msvc check`：**通过**，耗时约 2m13s；
  仅 9 个 `dead_code` 警告（旧项目既有）+ 1 个未使用依赖警告（`tauri-plugin-account-session`）。
- 默认 `cargo check`（GNU）：因本机 PATH 缺 `dlltool.exe` 失败（环境问题，非代码错误），见 §4.2。
- `cargo +stable-x86_64-pc-windows-msvc build --release`：**通过**（Finished release profile，约 9m10s），
  产物见 §7。
- 冒烟启动（发布版 exe，未登录任何真实账号）：进程正常启动；首次启动自动创建
  `%APPDATA%\com.ldjx.musecampus`（`accounts.db`、`diagnostics.log`、`install_id`、`cue-callback-*`）
  与 `%LOCALAPPDATA%\com.ldjx.musecampus\EBWebView`；`diagnostics.log` 记录
  `startup version=0.1.0 platform=windows arch=x86_64`、账号数=0；
  旧目录 `%APPDATA%\com.ldjx.accountmanager` 的修改时间保持 `2026-12-25 13:09:10` 未变。
  验证后已结束进程（无残留进程）。

## 5. 后续待办

1. **仓库 Releases 清理**：GitHub 仓库 `666su/Muse-Creative-Campus` 由旧 `666su/Multi-Agent-Command-Center` 改名而来；
   旧 MCC 的 Releases 资产仍在同一仓库下。新应用更新源已指向新仓库名，但 `updater.rs` 仍会读取
   `releases/latest`；请在首次发版前删除/归档旧 MCC 的 Releases 与 tag，或把更新源改为独立仓库，
   避免新应用把旧 MCC 安装包当作「新版本」提示升级。
2. **社区/致谢远端配置**：`updater.rs` 已指向新仓库 `app/community.json`、`app/thanks.json`；
   仓库推送后确认 raw 地址可访问，否则会回退到内置文案（已改品牌）。社区二维码图片仍是旧群图（`app/public/`），
   需要产品侧决定是否沿用/更换。
3. **全面品牌与视觉**：应用图标、Logo SVG、浏览器扩展（名称/图标/`diehao_*` 存储 key）、
   `website/`、`README*.md`、`MCC_INTEGRATION.md`、`sync-server*/` 文档仍是旧品牌；
   内部提示词中的「叠号」、MCP 工具名 `diehao_*` 保留兼容。
4. **新园区标签页**：当前桌面端仍以旧「叠号」账号管理界面 + `src/extensions/local` 的「指挥中心」本地扩展为骨架；
   3D 园区、内容大厅、共享账号站由其他任务产出（`campus/`、`account-station/`），尚未接入 `app/`。
5. **移动端**：Android/iOS 未在本次范围；`plugins/account-session` 的 Android 包名 `com.ldjx.accountmanager`
   与 iOS keychain service `com.ldjx.accountmanager.device` 仍是旧标识，若后续启用移动端需同步迁移
   （并注意与旧移动端安装包共存/升级冲突）。
6. **旧账号迁移**：**有意不自动导入**旧「叠号」数据。用户需在新应用重新登录 Muse 账号，
   或用旧应用导出 `.maam` 加密备份后在新应用导入；导入前请确认 `.maam` 口令，且导入不会读取旧目录。
7. **cargo 警告**：`tauri-plugin-account-session` 依赖在桌面端未使用，可后续按平台条件化；
   其余 dead_code 为旧项目既有，可逐步清理。
8. **GNU 工具链**：若团队继续用默认 GNU 工具链构建，请把 WinLibs MinGW 的 `bin` 目录加入 PATH
   （或改用 MSVC 工具链，本机已验证可用）。

## 6. 风险与说明

- **Tauri identifier 变更**：旧「叠号」安装版升级到新 identifier 不是原地升级；新应用会安装到新目录、
  使用新数据目录，不会自动继承旧应用账号/设置（这是本里程碑的预期行为）。
- **`INSTALLDIRNAME` 变更**：NSIS 安装目录由 `Diehao` 改为 `Muse Creative Campus`；若旧安装器仍存在，
  两者可并存，卸载时按新 productName 注册表项区分。
- **更新源依赖仓库改名**：`666su/Muse-Creative-Campus` 若尚未推送或未创建 Release，更新检查会静默失败/提示无更新，
  不影响登录与账号管理。
- **自建同步事件域/设备 ID 变化**：新应用连接自建同步服务器时会作为新设备/新事件域出现，
  不会拉取旧应用在该服务器上的事件；如需共享数据请在 UI 中显式导入备份。
- **Muse 旁聊标题变化**：`Muse Creative Campus ...旁聊` 首次使用会在 Muse 账号内新建旁聊会话；
  旧旁聊历史仍在 Muse 侧，不影响账号登录与切换。

## 7. 构建产物

- 可执行文件：`app/src-tauri/target/release/muse-creative-campus.exe`（约 15.9 MB，MSVC release，内嵌 `app/dist` 前端资源）。
- 说明：该 exe 用默认 `tauri.conf.json` 构建（未合并 `tauri.desktop.conf.json` 的 `binaries/sing-box` sidecar），
  因此不含 sing-box 外置二进制；账号登录/切换、任务执行端 RPC、WebView 账号隔离等主流程不依赖它，
  但代理池中的 sing-box 节点能力需在放入 `src-tauri/binaries/sing-box-x86_64-pc-windows-msvc.exe` 后
  用完整 Tauri 打包命令重建。
- 冒烟启动会在本机留下空的 `%APPDATA%\com.ldjx.musecampus` 与 `%LOCALAPPDATA%\com.ldjx.musecampus`
  （0 个账号，无任何旧数据）；可直接删除后重新启动。
