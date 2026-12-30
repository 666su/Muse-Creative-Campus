# Changelog · 更新日志

## Unreleased · 未发布

### Windows desktop

- **Waiting choices can be set aside locally.** Each waiting choice card now offers **Cancel (hide local card only)**. It only hides the card from the local pending list; it does not answer, choose, or cancel anything in Muse, which may still be waiting. The hidden card stays available under the local hidden list and can be restored at any time. The local hide belongs to this page/card lifecycle: refreshing or reopening may show a still-waiting card again instead of hiding a new question with the same wording. A choice or approval already sent or in progress cannot be hidden this way.
- **Pending choices are cleared only by explicit page completion evidence.** Clicking an option is treated as sent, not completed. A card stays locked and is removed automatically only after a fresh snapshot from the same account and page shows that it is no longer pending, all of its options are inoperable, and the same card has an independent submitted/completed marker. If the card disappears without that evidence, becomes stale, disconnects, or has only a temporary selected/pressed state while other options remain usable, it stays **unconfirmed**. After 15 seconds without confirmation the message changes to explain that confirmation timed out and asks you to check the original Muse window; it remains locked, is not sent again, and is not hidden automatically. A later reliable confirmation can still clear it. Approval cards have no observable success evidence yet and stay honestly unconfirmed rather than claiming success.
- **Electron test copies include runtime dependencies and check them first.** Test fixtures now copy the production dependency closure into their isolated app copy and resolve the updater dependency before launching Electron. If a dependency is missing, the fixture stops with a clear terminal error instead of opening a native missing-module error dialog. This changes only the isolated test copies, not the installed app.

### 中文概览

- **等待你选择可取消（仅收起本机卡、可恢复，Muse 未被作答）。** 每张“等待你选择”卡片现在都有**取消（仅收起本机卡片）**入口。它只从本机待处理列表隐藏卡片，不会在 Muse 中代替你选择、作答或取消，Muse 页面仍可能在等待；已收起的卡片会留在本机的已收起列表里，可随时恢复显示。本机收起只作用于这次页面/卡片生命周期：刷新或重开时，仍在等待的卡片可能再次出现，不会把同样文案的新问题一并隐藏；已送出或正在处理的选择与授权不能用这种方式掩盖。
- **有明确页面完成才收尾，超时提示未确认并避免重复。** 点击选项只表示已送出，不代表完成。卡片会保持锁定，只有来自同账号、同一页面的新状态同时显示该卡不再待选、所有选项已不可操作，并且同一张卡带有独立的已提交/完成标记时，才会自动移除。如果卡片只是消失、状态过旧、窗口断开，或者仅有临时选中/按下状态而其他选项仍可操作，都会保持**未确认**；15 秒仍未确认时，文案会改为提示超时并请到原 Muse 窗口核对，卡片继续锁定，不自动重发，也不自动隐藏；之后收到可靠确认仍可正常清除。授权卡目前没有可观测的成功证据，只如实保持未确认，不宣称成功。
- **修复测试副本带齐更新依赖并先预检。** 测试夹具现在会把生产依赖完整复制到隔离测试副本，并在启动 Electron 前检查更新依赖是否可解析；缺少依赖时会直接给出清楚的终端错误，不再启动 Electron 弹出缺少模块的原生错误窗。此改动只影响隔离测试副本，不改正式安装版。

## 0.3.3 · Safer remote configuration and data-directory switching

### Windows desktop

- **Remote endpoint and owner token are saved atomically under OS secure storage.** Packaged builds store both together as one `safeStorage` ciphertext in `remote-campus.json` v2 and replace it atomically; a failed save leaves the previous configuration intact and an explicitly configured launch still connects, with a non-secret status warning. Existing userData and 0.3.2 v1 `remote-campus.json` + `remote-owner-token.txt` files are preserved and remain readable without modification. Only a later launch started again with explicit remote configuration migrates the v1 pair to v2; ordinary launches reuse it read-only. The old plaintext token file is left in place but ignored once v2 exists, including when v2 is damaged or cannot be decrypted (then the app falls back to local mode). Development launches can connect from explicit environment variables but do not read or write persisted remote configuration by default. Older v1-only builds treat v2 as invalid and fall back to local mode.
- **Switching back to the standard data directory resets its pointer.** Explicitly choosing the standard `MUSE_CAMPUS_DESKTOP_USERDATA` directory atomically replaces an existing custom `data-directory.json` pointer with a standard-directory pointer; after restarting without an override, the app continues using the standard default directory instead of following the old location. Pointer updates use a same-directory temporary file and atomic rename; a failed write preserves the previous valid pointer and a later retry converges. A valid pointer to an existing custom directory is still retained.

### 中文概览

- **远程地址与 owner token 在系统安全存储下原子保存。** 打包版把两者一起保存为 `remote-campus.json` v2 的单个 `safeStorage` 密文并原子替换；保存失败时旧配置不变，显式配置启动仍可连接，并记录不含私密的状态警告。已有用户数据及 0.3.2 的 v1 `remote-campus.json` 与 `remote-owner-token.txt` 会保留并保持只读兼容；只有在之后再次以显式远端配置启动时才会迁移保存为 v2，普通启动仅只读复用 v1。旧明文令牌文件保留不删，一旦存在 v2 就被忽略，v2 损坏或无法解密时回落到本地模式。开发版可用显式环境变量连接，但默认不读取也不写入持久化远程配置。只理解 v1 的旧版本会把 v2 视为无效并回落本地模式。
- **切回标准数据目录会重置指针。** 显式选择标准 `MUSE_CAMPUS_DESKTOP_USERDATA` 目录时，会以原子替换把已有的自定义 `data-directory.json` 指针改为标准目录指针；之后在无覆盖环境变量下重启，仍继续使用标准默认目录，不再被旧目录导回。指针通过同目录临时文件和原子重命名更新；写入失败时保留原有有效指针，后续重试可收敛；指向有效自定义目录的既有指针继续保留。

## 0.3.2 · Keep real data and remote configuration across updates

### Windows desktop

- **User data survives installer and auto-update restarts.** The standard data directory remains `%APPDATA%\muse-creative-campus`, which installers and updates do not delete. A packaged build started once with a custom `MUSE_CAMPUS_DESKTOP_USERDATA` directory now remembers that directory in the standard `%APPDATA%\muse-creative-campus\data-directory.json` pointer. Later launches from an installer-created shortcut that points directly at the executable reuse the same real data instead of switching to a fresh demo database.
- **Remote backend configuration is persisted.** When the remote authority backend URL and owner token are supplied through `MUSE_CAMPUS_REMOTE_BACKEND_URL` / `MUSE_CAMPUS_REMOTE_OWNER_TOKEN(_FILE)` on a packaged launch, the app saves them inside the userData directory (`remote-campus.json` and `remote-owner-token.txt`). Later direct launches reuse the same remote backend without the original launcher or environment variables; missing or invalid saved configuration falls back safely to local mode. Tokens are never logged or shown in the renderer.

### 中文概览

- **安装与更新后复用真实数据：** 标准数据目录仍是 `%APPDATA%\muse-creative-campus`，安装器和更新不会删除它。打包版首次通过 `MUSE_CAMPUS_DESKTOP_USERDATA` 指定自定义数据目录后，会在标准目录写入 `data-directory.json` 指针；之后从安装器重建的、直接指向 exe 的快捷方式启动，仍复用原来的真实数据，不会回落到新的演示库。
- **远程后端配置持久化：** 打包版首次通过 `MUSE_CAMPUS_REMOTE_BACKEND_URL` 与 `MUSE_CAMPUS_REMOTE_OWNER_TOKEN(_FILE)` 以远程权威模式启动后，会把配置保存到 userData 内的 `remote-campus.json` 与 `remote-owner-token.txt`；之后无需原启动器或环境变量，直接启动 exe 即可继续使用同一远程后端。保存的配置缺失或无效时安全回落本地模式，令牌不写入日志或渲染进程。

## 0.3.0 · Connector inbox, file relay, and desktop workflow

### Windows desktop

- **Download saving:** Settings can choose one default download directory for all Muse account windows, and same-name files receive numeric suffixes instead of overwriting. Each download is written to a separate temporary file and appears under its final name only after the transfer completes and passes its format check; when the server provides a total byte count, it must match. MP4/M4V and similar containers are checked using container structure boundaries, ZIP using its file header and end marker, and WebM/MKV using the EBML header; if a download fails, is cancelled or fails its format check, that temporary file is removed.
- **Background auto-approval:** Off by default, this option works with web auto-approval to keep hidden Muse windows for all accounts and handle ordinary allow-type prompts while running in the background; opening an existing background window continues the current conversation. In that mode, a delivery card may be approved in a truly background Muse window only if the same scheduled task explicitly requests a single supported video or ZIP, access is limited to explicit holders of the link, and the expiry is positive and no more than 48 hours. Unknown, sensitive, mixed or ambiguously dated cards remain for manual review; ordinary visible windows keep the existing remembered-task ZIP rules. Memory use grows with the number of hidden windows.
- **Group send and compact account picker.** Settings can submit the same message to several selected Muse cloud chats. Results distinguish **confirmed** (a real, correlatable page receipt was observed), **attempted, awaiting confirmation** (typing and submission were observed without reliable confirmation), and **failed**. Unconfirmed results are not shown as successful delivery and are not retried automatically; verify them in the corresponding Muse chat. The picker is a searchable, fixed-height, scrollable multi-column grid with select-all-matching, clear and selected-count controls; selection is kept while filtering, and only selected accounts are submitted.
- **Shared account station starts with the desktop app.** The desktop app starts the shared account-station control plane and manages station runners in-app, making the account-station page and its local administration and borrowing bridge available while the app is running without starting a separate service first. Privileged station tokens and runner secrets remain in the desktop main process and OS secure storage.
- **Optional Telegram pending items with private-chat option buttons (off by default):** When enabled, Telegram reminds you about waiting choices or approvals only while the desktop app is running and the matching account window is open; private chats can act on the real options shown in Muse, while groups receive reminders only. Buttons are tied to the original item and expire when it is handled or replaced, so old messages do not gain buttons and repeat clicks do not re-run a handled item. The Telegram message confirms only after the Muse page no longer shows the item; a click acknowledgement alone is not completion, and a definite failure leaves the buttons in place without claiming success. Bot Token and proxy credentials are encrypted with OS secure storage; if the bot already uses a webhook or another polling client, Telegram may reject callback polling.
- **Proxy credential protection.** Saved account proxy usernames and passwords are encrypted in OS secure storage. Account views do not echo them and ordinary account files do not store them; credential-bearing pasted addresses are masked when they cannot be parsed, and user-facing errors scrub embedded proxy credentials.

### Organization, connector and files

- **Manager connector controls.** Authorized managers can read their managed scope, create tasks, cancel queued tasks and return an employee to the talent pool. Connector jobs renew their lease while the member remains employed; disabling or dismissing a member stops renewal and cancels active connector jobs.
- **Pull-based inbox (connector 0.6.1).** Managers and employees can exchange messages with unread counts and `unreadOnly`, explicit read receipts, and idempotent sends. Reading or sending a message does not heartbeat, claim a task or change a lease. Running workers must call the inbox tools themselves; there is no server push or insertion into an existing cloud chat, and existing connectors need a tool refresh.
- **Resume the same active job (connector 0.6.2).** When the same connector instance still owns an active job, claiming work again returns the original prompt, lease and resume flag instead of an empty job. A worker that lost local context can continue the same job without creating a duplicate; other connector instances still receive no job details.
- **TTL file relay (connector 0.7.0).** Files can be uploaded, listed and downloaded for handoff between Muse accounts. Uploads are isolated per file, default to a 200 MiB limit, and carry size and SHA-256 metadata. Access is scoped to the relevant task participants or manager. An interrupted download by an authorized manager can be retried while the upload remains available and is not treated as delivered. A completed download by an authorized manager other than the uploader consumes and deletes the file, while the uploader's own download does not consume it. Unclaimed files expire after a default 24-hour TTL.

### 中文概览

- **统一下载保存：** 设置中可为全部 Muse 账号窗口选择一个默认下载目录，同名文件使用数字后缀而不覆盖。每个下载先写入独立临时文件，仅在接收完成并通过格式检查后才以最终文件名出现；若服务器提供总字节数，还须与其匹配。MP4/M4V 等按容器结构边界检查，ZIP 使用文件头与结束标记，WebM/MKV 使用 EBML 头；下载失败、取消或校验不通过时，会清理这次临时文件。
- **后台自动授权：** 默认关闭；与网页自动授权同时开启后，为全部账号保持隐藏的 Muse 窗口并处理普通允许类提示，打开已有后台窗口会继续当前对话。在该模式下，真正后台的 Muse 窗口只有同时满足以下条件才复核并点击 `Allow`：同一计划任务明确包含单个已支持的视频或 ZIP、仅明确持链者可访问、期限为正数且不超过 48 小时。未知、敏感、混合或期限含糊的卡片仍留人工复核；普通可见窗口沿用已记忆任务的 ZIP 规则。隐藏窗口越多占用内存越高。
- **群发与紧凑选择器。** 可将同一条消息提交到多个选中的 Muse 云端对话。结果区分「已确认」（观察到可关联的真实页面回执）、「已尝试待确认」（观察到键入与提交，但未获得可靠确认）和「失败」。未确认的结果不会显示为成功交付，也不会自动重发，请在对应 Muse 对话中人工核对。账号选择器为可搜索、固定高度、可滚动的多列网格，支持全选当前筛选结果、清空和显示已选数量；筛选时保留选择，只有已选账号会被提交。
- **共享账号站随桌面应用启动。** 桌面应用内置启动共享账号站控制面并托管号机运行器，使账号站页面、管理入口和本地借用桥接在应用运行期间可用，无需先单独启动服务。号机管理员令牌与运行器凭据仅保留在桌面主进程和系统安全存储中。
- **可选 Telegram 待处理事项与私聊操作按钮（默认关闭）：** 开启后，仅当桌面应用正在运行且对应账号窗口已打开时，Telegram 才会提醒等待选择或等待授权的事项；私聊可操作 Muse 页面上的真实选项，群组只收提醒。按钮绑定原事项，事项处理或替换后旧按钮失效，因此升级前的旧通知不会补按钮，重复点击也不会再次执行已处理事项。只有 Muse 页面不再显示该事项后，Telegram 消息才确认处理完成；仅收到点击确认不算完成，明确失败时会保留按钮且不宣称成功。Bot Token 与代理凭据经系统安全存储加密保存；若同一机器人已设置 Webhook 或另有轮询进程，Telegram 可能拒绝回调轮询。
- **代理信息保护。** 已保存的账号代理用户名和密码在系统安全存储中加密保存；账号界面不回显这些凭据，普通账号文件也不保存它们；无法解析的含认证粘贴地址会被遮盖，面向用户的报错信息会清理其中嵌入的代理凭据。
- **经理连接器工具。** 有权限的经理可读取管理范围、创建任务、撤回排队任务并把员工退回人才市场。连接器任务在成员仍在岗时自动续租；成员停用或解聘时停止续租并撤销活跃连接器任务。
- **拉取式收件箱（连接器 0.6.1）。** 经理与员工可双向收发消息，支持未读数与 `unreadOnly`、显式已读回执和幂等发送。读发消息不会心跳、领取任务或改变租约；运行中的员工须主动调用工具，服务端不推送、不强插既有云对话，旧连接器需刷新工具列表。
- **恢复同一活动任务（连接器 0.6.2）。** 同一连接器实例仍持有活动任务时，再次领取会返回原任务的提示词、租约与恢复标记，不再只给空任务。丢失本地上下文的员工可继续原任务而不重复建单；其他连接器实例仍看不到任务详情。
- **带 TTL 的文件中继（连接器 0.7.0）。** 支持跨 Muse 账号上传、列出和下载文件。每次上传独立隔离，默认单文件上限 200 MiB，并带大小与 SHA-256 元数据；访问按相关任务参与者或经理范围限制。有权限的经理下载中途断开不会被当作已交付，上传仍有效期间可以重试；非上传者的有权限经理完成下载后，文件会被消费并删除，上传者自取不消耗文件。未被领取的文件默认 24 小时后过期清理。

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
