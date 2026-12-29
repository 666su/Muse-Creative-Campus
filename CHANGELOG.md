# Changelog · 更新日志

## 0.2.0 · Windows desktop and five-floor campus

### Windows desktop

- Installed Windows x64 builds can check for a new release, download it, and restart to install it from Settings. Each step is explicit. Older Muse Creative Campus builds without the Muse update control install the current Setup once and keep the Muse data directory; the separate Multi-Agent Command Center / Tauri app has a different appId, data directory, and update stream, so Muse must be installed separately without overwriting it. Portable builds are replaced manually. Current builds are unsigned and verify the installer SHA-512 from `campus-win.yml`; the manifest itself has no independent signature. See the [update guide](docs/desktop-updates.md) for the trust boundary.
- Account Manager shows linked accounts in a searchable grid. Add, rename, and remove accounts, then sign in to each Muse account in its own isolated Chromium session. Fixed network nodes, time zones, locales, and browser environment settings are configured per account; fixed-node failures are shown in the app.
- Language and theme can be switched globally from the campus or desktop settings. English, Simplified Chinese, light, and dark choices apply to the campus, Account Manager, and settings window, and are retained between launches.
- Minimizing the main window moves it to the system notification area while the campus services and account windows keep running. The tray restores the campus, opens Account Manager, or quits the app.

### 3D campus

- The overview renders a five-floor tower: a public floor, three brand floors, and a group direct floor. Floor navigation and member selection open the corresponding view and action panel.
- Personal studios keep a stable layout and décor derived from the member’s office identity. The two shared meeting rooms, organization directory, talent market, and shared account station retain dedicated entrances.
- The browser demo supports an English interface and an English synthetic roster. The repository README shows the English overview, brand floor, and member panel.

### Organization and collaboration

- Member actions include chat, task dispatch, and personal studio entry. Authorized managers can coordinate roles and dispatch tasks from the organization views; online, execution, and delivery indicators come from connected services.
- The local candidate adds pull-based manager-to-running-employee inbox messages with read receipts and idempotent retries. The running employee’s context must call the new OpenAPI tools; there is no server push or forced insertion into an existing cloud chat. Existing remote backends and registered Muse connectors must update or refresh their OpenAPI; this source change does not mean an external backend has been deployed.
- Linked Muse cloud windows can expose the latest assistant message to eligible local member views. The scheduler keeps connector presence and task delivery receipts distinct.
- An operator can explicitly configure a remote organization backend, with the credential kept in the desktop main process. Optional ZIP delivery approval rules are scoped to the selected account and scheduled task; they apply to matching public links with a verified expiry of up to 48 hours.
- The shared account station provides status for services, machines, and queues. The station control plane and runner are configured separately.

### 中文概览

- Windows 安装版可在设置中显式检查、下载并重启安装更新；旧 Muse Creative Campus 版本需先运行当前 Setup 覆盖安装一次并沿用 Muse 数据目录。旧 Multi-Agent Command Center / Tauri 是不同 appId、不同数据和更新流，Muse 必须单独安装，不能覆盖旧包。便携版通过替换 exe 更新。当前构建未做 Authenticode 签名，应用内更新按 `campus-win.yml` 校验安装包 SHA-512，清单本身没有独立签名；信任边界见[更新指南](docs/desktop-updates.md)。
- 账号管理改为可搜索的账号网格，支持新增、重命名和删除账号；每个 Muse 账号使用独立的 Chromium 会话，可按账号配置固定网络节点、时区、语言和浏览器环境，固定节点连接失败会在应用内显示。
- 界面语言与主题可全局切换：中英文和亮色、深色主题会应用到园区、账号管理和设置窗口，并在下次启动时保留。主窗口最小化后进入系统通知区域，园区服务和账号窗口继续运行，可从托盘恢复园区、打开账号管理或退出。
- 五层塔楼包含公共层、三个品牌楼层和集团直属层；个人工作室按成员身份保留稳定的布局与装饰。组织、人才市场、两间共享会议室和共享账号站保留独立入口。
- 有权限的经理可从组织视图协调成员和派活，成员面板可打开对话、派发任务或进入工作室。园区区分连接器在线状态与任务交付回执；可由操作者配置远程组织后端，按账号及计划任务授权限定范围的 ZIP 交付审批。
- 本地候选新增拉取式的经理与 running 员工收件箱消息、已读回执和幂等重试。运行中的员工上下文必须主动调用新的 OpenAPI 工具；服务端不会推送，也不会强插入既有云对话。旧远程后端及已登记 Muse 连接器需更新或刷新 OpenAPI 后才能使用；本次源码变更不等同于外网后端已部署。

[Download for Windows](https://github.com/666su/Muse-Creative-Campus/releases/latest) · [Source on GitHub](https://github.com/666su/Muse-Creative-Campus) · [Desktop update guide](docs/desktop-updates.md)
