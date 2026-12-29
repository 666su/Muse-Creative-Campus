# Muse 管理连接器 0.6.0 → 0.6.1 消息候选交接

日期：2026-12-29（北京时间）。实现与本地自测：DSH。状态：本地候选，尚未由 Codex 独立验收，尚未部署、未修改生产/真实账号/现有任务。本文只记录合成数据与匿名公开规格核对。

## 1. 定位结果：现网活动的是 0.6.0 管理连接器，不是 0.2.0 缓存

- 匿名只读 `GET https://mcc.techcircuit.site/mcc-office-connector.openapi.json`：HTTP 200，`info.version` 为 **0.6.0**，共 **7 个动作**：
  - `GET /api/office/worker/self` → `checkOfficeConnectorIdentity`
  - `POST /api/office/worker/connector/claim` → `claimOfficeTask`
  - `POST /api/office/worker/connector/jobs/{id}/complete` → `completeOfficeTask`
  - `GET /api/office/worker/manager` → `getManagerOfficeScope`
  - `POST /api/office/worker/manager/jobs` → `createManagedOfficeTask`
  - `POST /api/office/worker/manager/jobs/{id}/cancel` → `cancelManagedOfficeTask`
  - `POST /api/office/worker/manager/members/{id}/dismiss` → `dismissManagedMember`
- 公开规格只读快照：`.campus-runtime/connector-live-v0.6-baseline/live-openapi-0.6.0.json`，SHA-256 `1b646f7722a58ca30d82d119485af9378a70179a191a37941a53bbce75f65380`。
- 本机已部署候选快照 `.campus-runtime/deploy-connector-lease/` 的 OpenAPI 与匿名现网快照字节一致；三份 runtime 文件与该快照内容一致（仅工作树 checkout 的换行差异，LF 归一后相同）：
  - `office-cloud-connector.js`：`3a37d8a18a35d7c26def4710ab8fe1ad18ca3171cb6629891916e37a945c9da1`
  - `office-routes.js`：`b532f1ad18b2f29d87934c4f232d533724f65aa499530f0fcbe9530a00140cc2`
  - `office-scheduler.js`：`115249626bfc540d615e1e5bf5691f1851e9620b345ef5f7b9ae4aa29b353a9a`
- 结论：0.6.0 是另一份更大的管理连接器规格，包含经理范围读取、派活、撤回排队任务、解聘员工等能力，**不是** GitHub v0.2.0 小规格的缓存。GitHub v0.2.0 本地/公开候选只有 6 个动作（3 个基础动作 + 3 个 inbox 动作），缺少上述 4 个经理动作；绝不能用 0.2.0 覆盖 0.6.0。
- 现场截图现象解释：0.6.0 没有发消息工具；经理催问若走 `createManagedOfficeTask` 就是普通排队任务，会排在 running 后等员工当前任务交付，不会进入 inbox。此前本地/公开候选的 inbox 从未部署到现网。

## 2. 候选 0.6.1 的合并基底

- 工作树：`.agents/worktrees/manager-dispatch-connector-inbox`，分支 `manager-dispatch-connector-inbox`，基于 `manager-dispatch-connector` 提交 `6f6ef70`。
- **OpenAPI 契约基底**：现网匿名快照 `live-openapi-0.6.0.json`（已复制到候选 `tests/fixtures/office-connector-live-v0.6.0.json` 供契约测试，SHA-256 相同）。
- **runtime 合并基底**：`.campus-runtime/deploy-connector-lease/` 三件套（内容与 0.6.0 工作树 LF 归一后相同）。候选只在其上追加 inbox 能力，不改 0.6.0 的经理派活/撤回/解聘/自动续租逻辑。

## 3. 0.6.1 改动内容

- **OpenAPI**：版本 `0.6.1`；保留全部 7 个现网动作及签名；仅给 `claimOfficeTask` 的 200 schema 追加可选 `messaging` 属性；新增 3 个独立动作：
  - `GET /api/office/worker/connector/messages` → `readOfficeMessages`
  - `POST /api/office/worker/connector/messages` → `sendOfficeMessage`
  - `POST /api/office/worker/connector/messages/{id}/read` → `markOfficeMessageRead`
- **路由**：在 0.6.0 既有路由表上追加上述 3 条 connector 路由，以及组织后端通用的 `GET/POST /api/office/worker/messages`、`POST /api/office/worker/messages/{id}/read`；原 `manager/jobs`、`manager/jobs/{id}/cancel`、`manager/members/{id}/dismiss`、`manager/messages` 全部保留。
- **消息语义**：
  - 复用 `office_manager_messages`，新增可空 `read_at` 列与 `(recipient_id, read_at)`、`(sender_id, created_at)` 索引；旧消息原样保留、`read_at` 初始为 NULL；插入改为显式列清单。
  - 权限与之前一致：经理↔经理跨部门/跨公司保留；经理↔自己当前管理范围内的员工；员工↔当前管理其有效部门的经理；有效借调按 `effectiveDepartment`；禁止员工横向、跨范围、待聘发送、停用收发；身份来自 Worker Token。
  - 收件箱返回仅当前有权联系人的 `contacts`（`id`/`name`/`role`）、`unreadCount`、`messages`；`unreadOnly=true` 按最早未读优先取回，标已读后可继续，避免被最近 100 条挤出窗口的旧未读丢失。
  - `state: inboxed` 表示已写入收件箱；收件人显式标记后为 `state: read` 并带 `readAt`；同 `requestId` 同内容幂等，改内容 409。
  - 消息动作不调用 heartbeat/claim/transition，不新增任务、不占用或改变租约、在线/心跳/任务状态；0.6.0 的云端连接器自动续租、在岗恢复、停用/退回/解聘撤销任务逻辑均保持不变。
  - **区分已排队催问与真正 inbox**：`createManagedOfficeTask` 仍只创建 `queued` 任务；只有 `sendOfficeMessage` 写入 inbox。**不自动迁移、不自动取消任何现有排队任务**；现有催问任务继续按原队列语义运行。
  - 拉取式，无服务端推送、无强插入运行中云对话。
- **测试**：`tests/office-scheduler.test.js` 追加成员消息权限/借调/已读/幂等/旧库迁移/运行中任务不受影响/真实 HTTP 双向收发/`unreadOnly` 测试，以及契约测试：以现网 0.6.0 快照为基线逐操作深比对，验证 7 个动作全部保留（仅允许 `claimOfficeTask` 追加可选 `messaging`），并验证 3 个新动作存在。另修复 0.6.0 基线中已有的一处测试时序不稳定：`manager dismisses...` 用例两次同优先级提交共享模拟时钟，按随机 UUID 排序导致偶发失败；候选仅在两次提交间 `advance(1)`，不改产品逻辑（原始 0.6.0 工作树可复现该失败）。

## 4. 文件指纹（供 Codex 远端只读核对）

部署快照（`.campus-runtime/deploy-connector-lease/`）原始 SHA-256 与 LF 归一相同：

| 文件 | 部署快照 SHA-256 | 候选 SHA-256（LF 归一） |
| --- | --- | --- |
| `office-cloud-connector.js` | `3a37d8a18a35d7c26def4710ab8fe1ad18ca3171cb6629891916e37a945c9da1` | `a43d9384b6f2afe78e2493e45100c9e9da4158b1f4177200fcb6da58bfcde30b` |
| `office-routes.js` | `b532f1ad18b2f29d87934c4f232d533724f65aa499530f0fcbe9530a00140cc2` | `ca496e9d49e8c242ef3997031a1ea34145fa023cb086193279521475fc387702` |
| `office-scheduler.js` | `115249626bfc540d615e1e5bf5691f1851e9620b345ef5f7b9ae4aa29b353a9a` | `0b3f3941960a0a79d68cff85a4ddcdd5e303f3796a61914f667c01e9bf537dfd` |
| `mcc-office-connector.openapi.json` | `1b646f7722a58ca30d82d119485af9378a70179a191a37941a53bbce75f65380` | `f3817a2992acf56ab78262f1b4bc0eb0aa864bf7831228fd326866f54b6a1ecc` |

候选测试文件 `tests/office-scheduler.test.js`：raw SHA-256 `d835cb355c53799808a5f7dc4feadcb863a023f7999825f71db17ec91439b0db`，LF 归一 `d640c463a4190f78194201605c689b916d7de084d2135c24c1881fff8c8ac873`（若后续仅改文档不变）。候选 runtime 工作树 checkout 使用 CRLF，因此候选 raw hash 与 LF 归一 hash 可能不同；远端比对请先做 LF 归一或直接比对 `git diff` 内容。候选与部署快照的 LF 归一差异应仅为本轮 inbox 追加，无 0.6.0 功能删除。

## 5. 验证结果（候选工作树，合成数据）

- `node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none tests/office-scheduler.test.js`：**33/33 通过**（含 0.6.0 原有经理范围/派活/撤回/解聘/自动续租测试 + 新增 5 项 inbox/迁移/HTTP/契约测试）。
- `node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none tests/office-organization.test.js tests/office-directory.test.js tests/office-cross-org-meeting.test.js tests/office-merge.test.js`：**19/19 通过**。
- `node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none campus/backend/test/office-org.test.js campus/backend/test/office-meetings.test.js campus/backend/test/office-member-actions.test.js campus/backend/test/office-cloud-chat.test.js`：**9/9 通过**。
- 相关合计：**61/61 通过**。`node --check` 与 OpenAPI JSON 解析通过。
- 已知无关基线问题：`tests/security-regression.test.js` 的 artifact symlink 用例在 Windows 上因 `realpath '/proc/self/fd/3'` 失败；0.6.0 分支基线缺少主工作区未提交的 `src/artifacts.js` 修复，与本轮 inbox 改动无关，未纳入上述 61 项。
- 未执行：真实 Muse 云端/真实账号/真实外发、生产 SSH、生产部署/重启、旧 MCC 数据访问。均未触碰。

## 6. 安全部署依赖与灰度步骤（Codex/作者执行，DSH 不执行远端）

1. **远端只读核对**：Codex 通过只读方式确认生产当前 `office-cloud-connector.js`、`office-routes.js`、`office-scheduler.js`、`mcc-office-connector.openapi.json` 的 SHA-256 与 `.campus-runtime/deploy-connector-lease/` 表一致（注意换行归一）；确认公开 OpenAPI 仍为 0.6.0 且 7 个动作齐全。任何一项不符先停下，不覆盖。
2. **备份与回退**：备份现有三份 runtime、OpenAPI、规格副本与 Nginx vhost（沿用既有 `.bak-*` 命名规范），记录哈希；确认备份可读。回退时恢复 0.6.0 四件套即可；新增 `read_at` 列可空、旧代码忽略，不需要破坏性回退数据库；若需回退数据则使用部署前 SQLite 备份。
3. **隔离灰度**：先在独立端口/隔离 SQLite（复制生产库的脱敏副本或合成库）部署 0.6.1 候选，确认启动迁移只新增可空列与索引、不改/不取消既有任务；用合成经理/下属/外人跑真实 HTTP：经理读取 scope 仍 200、派活/撤回/解聘仍可用、running 员工与经理双向 inbox 收发/已读/幂等、任务/租约/在线不变；再核对契约测试 0.6.0 基线快照 7 动作全部保留。
4. **灰度顺序**：先只更新公开 OpenAPI 到 0.6.1 并在隔离实例验证；再同步 runtime 到单个 canary 实例（或按既有 Nginx 精确路由/服务灰度），观察健康与既有任务状态；确认无回归后才扩大。**不自动迁移/取消现有任务**；现场已排队的催问保持原任务，只有升级后新调用 `sendOfficeMessage` 才进入 inbox。
5. **旧 Muse 连接器刷新**：旧连接器如缓存工具列表，必须重新导入/刷新 OpenAPI（或重启/重连）；确认工具列表同时保留原 7 个动作并出现 `readOfficeMessages`、`sendOfficeMessage`、`markOfficeMessageRead`。只更新服务端不会让缓存旧连接器自动获得新工具。
6. **运行中上下文**：服务端无法推送或强插入已有云对话；已有任务上下文必须主动调用 `readOfficeMessages`（必要时 `unreadOnly=true`）、`markOfficeMessageRead`、`sendOfficeMessage`。不要把“后端/规格已更新”写成“云端已上线”。
7. **SSH 权限**：DSH 无 SSH/生产授权，未执行任何远端操作；以上步骤需作者授权并由 Codex 协调执行。

## 7. 候选文件清单

- `src/office-scheduler.js`
- `src/office-cloud-connector.js`
- `src/office-routes.js`
- `public/mcc-office-connector.openapi.json`
- `tests/office-scheduler.test.js`
- `tests/fixtures/office-connector-live-v0.6.0.json`
- `docs/交接文档-Muse管理连接器0.6.1消息候选-2026-12-29.md`

未修改 0.6.0 工作树、未修改主工作树、未修改公开 v0.2.0 候选、未改生产/真实账号/现有任务。
