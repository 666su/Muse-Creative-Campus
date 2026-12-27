# 第二阶段：跨组织共享会议室（最小真实流程）

> 本批与工作室 3D 队列独立，只做后端、接口和组织侧轻量入口；没有把逻辑共享会议室说成可进入的 3D 场景。未接生产账号/真实平台，未发布。

## 1. 结论

- 已实现两个**逻辑**共享会议室：`shared-a`（共享会议室 A）、`shared-b`（共享会议室 B），可通过 `GET /api/campus/org/meeting-rooms` 发现；同一房间同时只能有一场活跃会议（`room_id` 非空的会议）。
- 跨组织会议支持主持人与受邀者来自不同品牌子公司或集团直属部门；沿用旧会议四阶段：**主持开场 → 成员汇报 → 成员讨论 → 主持人纪要**。
- 部门内旧会议保持兼容：默认 `scope='department'`、`roomId=null`，继续强制同部门主持/参会；旧数据库自动迁移并回填参与者。
- 显式邀请决定参会与可见性：只有 owner、主持人和受邀成员能看到会议、发言与纪要；未受邀者（包括同部门未受邀经理）和待聘成员看不到，也不能通过通用任务接口读取/取消会议发言。
- 邀请采用**自动接受**（`invitationMode: 'auto_accept'`），当前没有接受/拒绝/请假界面；这是本批明确限制，已在会议视图和预览页标明。

## 2. 数据模型与迁移

`src/office-meetings.js`：

- `office_meetings` 新增：
  - `scope TEXT NOT NULL DEFAULT 'department' CHECK (scope IN ('department','cross_org'))`
  - `room_id TEXT`（`shared-a` / `shared-b`，部门内旧会议可为空）
- 新增 `office_meeting_participants(meeting_id, member_id, role, department_id, invited_by, created_at)`：
  - `role` 为 `chair` 或 `invitee`；
  - `department_id` 是邀请时该成员的有效部门快照；
  - 唯一键 `(meeting_id, member_id)`。
- `migrateMeetings(db)` 为旧库补列/建表，并从 `office_meeting_turns` 回填旧会议的 chair/invitee；旧会议默认 `scope='department'`、`roomId=null`。
- 部门内会议的旧 requestId 指纹保持原格式；新增 scope/room 字段只用于新格式请求，避免旧幂等重试失效。
- 跨组织会议没有单独的“会议任务”表：每个发言轮次仍是一条 `office_jobs`，但由 `advanceMeetings` 内部创建，且落在**发言者自己的当前有效部门**，只面向该会议的显式受邀成员。这不是通用跨部门派单接口。

## 3. 权限边界

### 3.1 召开

- 只有 owner（园区管理员）或**会议主持人本人**可以创建会议。
- 主持人必须是启用中的经理（`role='manager'`）、非待聘、具备 Muse 执行能力。
- 跨组织会议：
  - 必须指定 `roomId`（`shared-a`/`shared-b`），且该房间当前没有活跃会议；
  - `departmentId` 可省略，省略时使用主持人的归属部门作为“主办部门”；若提供必须等于主持人归属部门；
  - 受邀者最多 4 位（沿用旧上限），必须启用、非待聘、具备执行能力；
  - 主持人不会因此获得受邀者部门的雇佣/派单/借调管理权。
- 部门内会议（`scope='department'`）：沿用旧规则——主持人必须属于该部门，参会者有效部门必须等于该部门，非 owner 只能由主持人本人发起。

### 3.2 参会与发言

- 参会者 = 主持人 + 显式邀请列表（`office_meeting_participants`）。
- 每个轮次由系统按顺序提交为 speaker 的任务：
  - 部门内会议：提交到 `meeting.department_id`（旧行为）；
  - 跨组织会议：提交到 speaker 的**当前有效部门**；若 speaker 借调到其他部门，任务落在借调部门；若借调归还/到期，后续轮次落在其当前部门。
- 待聘成员、停用成员、非 Muse 执行者不能参会/发言；受邀后被退回人才市场会在下一轮被中断并取消排队中的会议轮次任务。
- 发言已排队后成员发生借调归还/到期：已排队在旧部门的会议轮次任务不会被丢弃；受邀成员仍可通过显式邀请声明认领该任务（`claim` 的跨组织会议轮次回退路径），不会永久挂起；后续轮次使用当前有效部门。回归见 `tests/office-cross-org-meeting.test.js`。

### 3.3 查看发言/纪要

- 可见者：owner、会议主持人、显式受邀成员。
- `meetingSnapshot(db, {viewer})` / `meetingForViewer`：
  - owner 可见全部；
  - 成员 viewer 必须是启用、非待聘，且在 `office_meeting_participants` 中；
  - 未受邀成员、同部门未受邀经理、待聘成员查询返回空/404。
- 会议视图字段：`id, departmentId, scope, roomId, invitationMode, chairId, title, agenda, state, createdAt, updatedAt, participants, turns`；不包含账号 UUID、Worker Token。
- 部门内旧会议也采用同样的显式参与者可见性；owner 云办公室仍可见全部。

### 3.4 防泄漏/防篡改（旁观经理）

会议发言实际是 speaker 部门里的 job，因此额外收紧通用任务路径：

- `managerSnapshot.jobs` 会排除会议轮次 job，除非查看者本身是该会议的参与者；`managerSnapshot.meetings` 也只返回参与者可见会议。
- `cancelQueued` 对非 owner 调用且目标是会议轮次 job 时拒绝（`meeting turn tasks can only be cancelled through the meeting`），旁观经理不能通过 `/api/office/worker/manager/jobs/:id/cancel` 取消/打断会议发言。
- 通用派单 API（`POST /api/campus/org/jobs`）仍按原有部门/公司管理范围校验；会议主持经理不能借此给其他公司/直属部门派普通任务。
- 园区链仍不挂载 `/api/office/snapshot`（404）；目录/办公室不返回任务正文/结果。
- 取消会议仍仅 owner 可用（沿用旧权限）；主持人不能通过通用任务接口取消自己的会议，只能由 owner 取消。此项列为后续可扩展点。

## 4. API（园区后端）

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /api/campus/org/meeting-rooms` | 公开读 | 返回两个逻辑会议室 `shared-a`/`shared-b` |
| `GET /api/campus/org/meetings` | 管理员或 office Worker Token | 返回调用者可见会议（owner 全部；成员仅主持/受邀；待聘为空） |
| `POST /api/campus/org/meetings` | 管理员或主持经理 Worker Token | 创建部门内/跨组织会议；`scope`、`roomId`、`chairId`、`participantIds`、`title`、`agenda`、`requestId` |
| `GET /api/campus/org/meetings/:id` | 管理员或 office Worker Token | 仅可见者返回会议详情/发言/纪要；否则 404 |
| `POST /api/campus/org/meetings/:id/cancel` | 管理员（owner） | 取消会议；非 owner 403 |

创建跨组织会议示例（主持经理使用自己的 Worker Token，不使用管理员令牌）：

```json
{
  "scope": "cross_org",
  "roomId": "shared-a",
  "chairId": "<chair memberId>",
  "participantIds": ["<invitee memberId 1>", "<invitee memberId 2>"],
  "title": "跨组织内容协作会",
  "agenda": "确认排期与交付",
  "requestId": "<uuid>"
}
```

会议轮次任务通过现有 `/api/office/worker/heartbeat`、`/claim`、`/jobs/:id/start`、`/jobs/:id/complete` 完成；主持/受邀成员的 Worker Token 各自领取自己的轮次。

## 5. 组织侧轻量入口

`campus/frontend/org-preview.html` 新增“共享会议室（成员视角）”面板：

- 列出两个逻辑共享会议室；**不声称是 3D 场景**。
- 需要成员自己的 office Worker Token 才能加载本人可见会议；不使用管理员令牌查看普通成员会议。
- 经理 Worker Token 可看到“召开共享会议”表单：选择范围（跨组织/本部门）、逻辑会议室、受邀成员、主题、议程；提交调用 `POST /api/campus/org/meetings`。
- 员工 Worker Token 只能查看自己受邀/主持的会议与发言纪要；未受邀者列表为空，待聘成员显示无会议权限。
- 面板显示“邀请自动接受（暂无意愿/批准界面）”和主持人为当前 Worker Token 对应经理。
- 邀请候选成员通过现有分页目录接口按需加载；不新增第二份组织数据。
- 独立浏览器实测（用户执行）：隔离浏览器用合成经理 Worker Token 选择 `shared-a`、邀请集团直属短视频切片 Muse，成功创建会议；受邀者使用自己的 Worker Token 能看到同一场会议。

## 6. 跨组织联络现状

- **经理之间**：复用现有 `office_manager_messages`、`/api/office/worker/manager/messages` 和 `managerSnapshot.messages`/`directory`；已允许跨部门/跨公司联系，园区 HTTP 回归已覆盖，不新增重复消息系统。
- **普通员工到普通员工**：当前**没有**安全可复用的园区后端通道，本批未实现，也没有用模拟消息伪装发送成功。
  - 现有真实接入点在桌面端：`app/src/main.ts` 的 `sendOfficeDirectMessage` / `send_direct_message`、`app/src/office-model.ts` 的 `officeKey([providerId, uuid])` 与 `cueDirectChats` 历史（按 `providerId + accountUuid` 索引）。
  - 验收缺口：园区后端尚无“已认证成员身份 → 桌面单聊适配器”的受控桥接（需要按 provider 能力开放、保留内部成员 ID 与会话历史关联、使用 `providerId + accountUuid` 做账号映射）；在桥接完成前，普通员工对普通员工不提供聊天按钮，也不把会议发言/经理消息当作员工私聊。

## 7. 验收与测试

- `tests/office-cross-org-meeting.test.js`（新增）3/3：
  - 跨组织会议显式邀请、两逻辑房间、房间占用、重复请求幂等、待聘/Hark/非主持经理拒绝；
  - 未受邀员工/经理/待聘不可见；主持/受邀可见全部发言与纪要；
  - 六轮发言分别落在主持/各受邀者当前部门；同部门未受邀经理看不到会议轮次 job 也不能取消；
  - 借调归还后旧部门排队轮次可被受邀者认领，会议继续完成；
  - 旧会议表迁移回填参与者、默认部门内 scope/room。
- `campus/backend/test/office-meetings.test.js`（新增）1/1：通过正式 HTTP 路由，用主持经理 Worker Token 创建跨组织会议，员工/主持/待聘/未受邀者分别验证列表与详情，完成六轮 worker 领取/开始/完成，验证部门归属、发言/纪要、非受邀经理不可见与不可取消。
- 既有会议回归：`tests/office-scheduler.test.js` 中旧部门内会议/经理计划/连接器会议测试继续通过。
- 用户独立 Windows 验收：campus/backend 17/17；跨组织会议+目录根级 9/9（含借调成员排队回原部门）。
- 组织预览页成员视角已独立浏览器实测：经理 Worker Token 召开共享会议室 A 会议并邀请集团直属 Muse，受邀者可见同一会议；逻辑房间未实现为 3D 场景。

## 8. 剩余项

1. 两间共享会议室目前是逻辑房间（`shared-a`/`shared-b`），没有 3D 场景/可进入房间；由工作室队列后续单独接入。
2. 邀请意愿/批准（接受、拒绝、请假）界面与状态尚未实现；当前自动接受并在视图标记 `invitationMode: 'auto_accept'`。
3. 取消会议仍仅 owner；主持人自助取消可作为后续权限扩展并补回归。
4. 普通员工到普通员工的跨组织私聊需要桌面单聊受控桥接；当前仅经理消息与会议发言可用，不用模拟消息。
5. 会议轮次任务会占用发言者当前部门的任务预算/24 小时限额；是否需要独立会议预算需后续产品决定。
6. 真实 Muse 账号/连接器、生产环境与 3D 会议场景不在本批范围。
