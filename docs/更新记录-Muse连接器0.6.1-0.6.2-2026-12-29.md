# Muse 连接器 0.6.1 / 0.6.2 更新记录

日期：2026-12-29（北京时间）。本记录对应 `manager-dispatch-connector-inbox` 分支。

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
