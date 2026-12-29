# Muse 连接器 0.6.1 / 0.6.2 / 0.7.0 更新记录

日期：2026-12-29（北京时间）。本记录对应 `manager-dispatch-connector-inbox` 分支。

## 0.7.0 · VPS 共享交付中转（跨 Muse 账号取件）

### 解决的问题

- 员工 Muse 上传后返回的 `https://muse.ai/files/...` 链接绑定上传者账号，经理的 Muse 账号没有权限，无法直接下载员工成片。
- 新增 MCC VPS 交付中转：员工先把文件上传到 MCC，经理凭权限按 artifact ID 下载。

### 接口

- `POST /api/office/worker/connector/artifacts?name=<文件名>&taskId=<可选任务ID>`
  - `application/octet-stream` 原始字节，必须有正整数 `Content-Length`
  - 默认单文件上限 200 MiB，可通过 `MCC_ARTIFACT_MAX_BYTES` 调整
  - 返回 `id`、`filename`、`size`、`sha256`、`taskId`、`uploaderId`、`createdAt`、`expiresAt`、`url`
- `GET /api/office/worker/connector/artifacts?taskId=<可选>`：列出当前成员有权访问、未过期未删除的中转文件
- `GET /api/office/worker/connector/artifacts/{id}`：下载原始文件，响应头带 `X-Artifact-Id`、`X-Artifact-Sha256`、`X-Artifact-Task-Id`

### 隔离、防串单与清理

- 每次上传生成独立 UUID，文件按 UUID 存储，同名文件不会覆盖或串件。
- 绑定任务的文件只允许上传者、该任务的派发经理、领取人和目标成员访问；同部门其他经理也不能下载或消费另一个经理派发的任务成片。
- 未绑定任务的文件仅上传者和上传者所属部门经理可访问。
- 经理（非上传者）成功下载后，文件立即标记为已接收并在响应结束后删除；重复下载返回 404，不会重复取件或误删其他经理的文件。
- 未被领取的文件默认 24 小时后由定时清理删除（`MCC_ARTIFACT_TTL_MS` 可调整）；已标记接收的残留文件也会被清理。
- 上传时核对 `Content-Length`，下载时核对文件大小并给出 sha256 供经理验收。

### 验证

- 新增隔离测试：同名文件并发上传、跨经理/跨员工 403、上传者下载不删除、经理下载后自动删除、TTL 清理、未认证 401。
- 线上实测：员工上传 09/10 成片 → `douyin` 列出并下载 → 大小与 sha256 均一致 → 第二次下载 404（已自动删除）。
- 测试：`tests/office-artifacts.test.js` 通过；调度测试 33/33；部署脚本测试 5/5。
- 生产部署备份后缀 `.bak-20261229-202135`、`.bak-20261229-202251`；Nginx 上传路径 `client_max_body_size 200m`，流式写入磁盘。

## 0.6.2 · 修复 activeJobId 悬空，可恢复同一任务

### 修复内容

- `claimOfficeTask` 在返回 `activeJobId` 时，如果该活跃任务属于当前云连接器实例，不再返回 `job: null`，而是返回同一个任务：
  - `prompt`、`title`、`mode`
  - `leaseId`、`leaseVersion`、`leaseUntil`
  - `resumed: true`
  - `manager_plan` 任务额外返回 `planning`
- 连接器不会创建第二份任务；丢失本地上下文的 Muse 可用返回的 prompt 和租约继续或完成原任务。
- 其他情况（非同一连接器实例、或无法确认归属）仍返回 `job: null`，不泄露其他任务内容。
- OpenAPI 版本升到 **0.6.2**，保留原 7 个现网动作和 3 个消息动作，共 9 条路径 / 10 个操作。

### 修复的现网现象

- Muse 15 / 16 / 17 的 running 任务只剩 `activeJobId`、`job: null`，本地没有 prompt 和 leaseId/leaseVersion，无法执行也无法回执。
- 0.6.2 上线后用真实 token 验证：`claimOfficeTask` 对 Muse 15 / 16 / 17 均返回 `state=running`、`resumed=true` 及对应任务的完整 prompt/lease。
- Muse 15 / 16 / 17 刷新连接器后已恢复同一任务；Muse 16 的 10 号任务已 `succeeded` 并回传实际 MP4 下载链接。

### 验证

- 调度测试 33/33。
- 相关根套件（office-merge、office-organization、office-directory、office-cross-org-meeting）19/19。
- 部署脚本测试 5/5。
- 现网公开规格返回 0.6.2 / 9 路径；生产备份后缀 `.bak-20261229-195116`。

## 0.6.1 · 经理工具、自动续租与即时消息收件箱

- 保留并暴露经理派活、排队任务撤回、解聘员工工具（`getManagerOfficeScope`、`createManagedOfficeTask`、`cancelManagedOfficeTask`、`dismissManagedMember`）。
- 云端连接器任务在成员仍启用且未退回人才市场时自动续租；停用或退回人才市场时停止续租并取消活跃连接器任务。
- 新增拉取式消息动作：
  - `GET /api/office/worker/connector/messages` → `readOfficeMessages`
  - `POST /api/office/worker/connector/messages` → `sendOfficeMessage`
  - `POST /api/office/worker/connector/messages/{id}/read` → `markOfficeMessageRead`
- 消息写入 `office_manager_messages`，新增可空 `read_at` 与两个索引；旧消息保留。
- `douyin` 与 Muse 3、5、8、9、12、15、16、17、18、19、20 的计划任务「MCC Office 任务领取」已更新为 claim/complete 后读取 inbox、回复并标记已读。
- 0.6.1 生产部署备份后缀 `.bak-20261229-171709`。

## 桌面端同步更新

- 桌面快捷方式改为带远程配置的启动器，连接 `https://mcc.techcircuit.site` 并显示现网真实数据（20 位成员、3 品牌、8 部门），不再显示 100 位合成演示数据。
- 来源声明文案修正为“已绑定 Muse 连接器 20 位（在线状态见成员列表）”，避免把已绑定连接器数误读为在线人数。
- `blog`、`toutiao` 因计划任务“读取 MCC Office 未读消息”的授权卡待批而离线，批准后恢复 `ready/available`。

## 已知边界

- 消息为拉取式，服务端不会主动推送或强插入已有云对话；运行中的 Muse 需要按计划任务提示词主动调用 `readOfficeMessages`。
- 部分 Muse 账号的固定网络节点可能临时不可用，需要重试或在账号管理切换节点。
- 真实视频生成受 Muse 订阅/配额限制；MCC 侧可恢复任务并记录回执，但不能替代 Muse 侧生成权限。
- 员工端本地 connector helper 需按 0.7.0 刷新并加入 `uploadOfficeArtifact` / `downloadOfficeArtifact` / `listOfficeArtifacts` 命令后，后续交付才会默认走 MCC 中转；`douyin` 已刷新并实测取件成功。

## 双向消息

- `sendOfficeMessage` 对经理↔本部门员工本来就是双向权限：经理可给员工发消息，员工也可给经理发消息、提问或回复；`readOfficeMessages` 双方都可拉取收件箱。
- 员工遇到模糊指令时可用 `sendOfficeMessage` 向经理追问，再按回复执行；已通过 `douyin` ↔ Muse 16 双向收发验证。

## 桌面端：下载保存、后台自动授权与群发（2026-12-29）

### 下载保存

- 设置 →「下载保存」可选择所有 Muse 账号统一使用的默认下载目录；本轮现场设为 `D:\Muse下载`，可随时在界面修改。
- 所有账号窗口下载都走同一目录，同名文件自动生成 `(1)` 等编号，不覆盖。
- 下载完成后校验文件大小；MP4 校验 `ftyp` 文件头、ZIP 校验 `PK` 签名，异常或不完整文件自动删除。

### 后台自动授权

- 设置 →「Muse 网页自动授权」下新增「后台自动授权」开关。
- 开启后为全部账号保持隐藏 Muse 窗口，未打开的账号页面也能自动点击 `Allow once / Allow / 允许` 类按钮；隐藏窗口不显示在任务栏。
- 20 个隐藏窗口会占用较多内存（现场总工作集约 7 GB），设置文案已提示；不需要时可在设置中关闭。
- 旧的任务交付审批卡片仍按原规则处理，不会被此开关直接批准。

### 群发 Muse 云端对话

- 设置 →「群发 Muse 云端对话」可多选账号，一次把同一条消息发送到所选账号的 Muse 云端对话，用于同时给几位经理派活。
- 现场用两个经理账号验证：提示“已发送到 2/2 个账号”，两个对话均收到同一条消息。
- 账号较多时不再使用纵向长列表：选择器改为账号管理风格，支持按名称搜索、全选当前筛选结果、清空、显示已选数量，并在固定高度的多列滚动网格中勾选账号。

### 后台自动授权补齐两段式任务卡片

- 之前后台自动授权只点普通 `Allow once / Allow`，会跳过 `A task needs review` 卡片，导致“上传文件并创建公开链接”的交付卡片一直停在 Needs approval。
- 现在隐藏后台窗口会先点 `Review` 展开卡片，再自动批准符合条件的视频/ZIP 公开链接文件交付：公开范围为 `Anyone with the link can access this file`、有效期不超过 48 小时、文件名不是敏感类型。
- 财务、账号权限、密码、登录、删除、未知文件或其他敏感请求仍只展开不批准，留给用户核对。
- 合成卡片实测：Review 1 次、Allow 1 次；敏感卡片实测：Review 1 次、Allow 0 次。

### 下载半成品问题修复

- 之前下载器直接写入最终文件名，文件还没下完时就能在下载目录看到并打开，播放器读到截断数据后会在几秒处报错。
- 现在下载先写入隐藏的 `.part` 临时文件；完成后核对大小，MP4 校验 `ftyp` 和完整 atom 结构，ZIP 校验 `PK`，WebM/MKV 校验 EBML 头；通过后才改成最终文件名。
- 失败、取消或校验不通过会自动删除临时文件，不再留下半成品。
- 最新版 `runway10-full.mp4` 已用修复后的下载器重新下载成功：40,063,530 字节、103.03 秒、1080×1920 H.264 + AAC，`ffmpeg` 全量解码通过；下载目录中只保留完整最终文件，没有 `.part` 残留。回收站恢复的旧版完整文件保存在 `local/backups/`。

### 全部升级 0.7

- 20 个 Muse 账号均已确认连接器升级到 OpenAPI 0.7.0，包含 `listOfficeArtifacts`、`uploadOfficeArtifact`、`downloadOfficeArtifact`。
- `douyin` 已实际从 MCC VPS 中转下载 09、10 两条成片并核对大小与 sha256；其余账号确认工具已升级并更新本地 helper（如有）。
