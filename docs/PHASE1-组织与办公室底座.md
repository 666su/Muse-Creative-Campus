# 第一阶段：集团组织与专属办公室底座

> 本文件记录 2026-12-27 本批实现、验收证据、演示/真实链路边界与第二阶段接入缺口。旧 MCC 项目只读参考，未修改旧数据、现网或真实凭据。

## 1. 结论

- 已跑通本地隔离链路：**待聘 Muse → 获授权的品牌子公司部门或集团直属部门雇佣 → 出现在部门目录 → 按已有安全权限进入派单流程**。
- 组织、权限、办公室 key、人才池、任务和会议均以**内部成员 ID** 为对外主键；账号映射只在服务端使用 `providerId + accountUuid`。本批只接入 Muse 执行能力，Hark/Cue 仅保留绑定与能力标记，不提供失效的派单/会议按钮。
- 组织总览只返回计数与部门摘要；成员目录按页加载（默认 20、上限 50）；专属办公室只加载单个成员。100 位合成 Muse 已通过目录/办公室/雇佣/并发验收。
- 旧会议路由仍保持同部门校验；跨组织邀请尚未实现，登记为第二阶段明确邀请范围需求，不能通过删除校验放开。

## 2. 唯一数据源与隔离边界

### 2.1 唯一组织/雇佣数据源

- 唯一数据源：`OfficeScheduler` 管理的 `office_*.sqlite` 数据库（`src/office-scheduler.js` / `src/office-directory.js`）。
- 园区后端（`campus/backend`）通过 `campus/backend/src/office.js` 打开同一个 `office` 数据库，只暴露最小字段投影和受控写路由；`campus.sqlite3` 仍只保存花名册/内容/状态，**不保存第二份雇佣事实**。
- 低层 `campus/backend` 支持 `CAMPUS_OFFICE_DB` 指定 office 数据库路径（默认 `<CAMPUS_DATA_DIR>/office.sqlite3`）。**一键启动器 `scripts/start-campus.mjs` 有意剥离外部 `CAMPUS_OFFICE_DB`/`CAMPUS_*`，固定使用 `<CAMPUS_DATA_ROOT>/campus/office.sqlite3`**（默认 root 为 `%LOCALAPPDATA%/Muse-Creative-Campus/dev`），避免误连旧库/真实库。
- 根服务 `src/server.js` 的 `/api/office` 路由表已抽到 `src/office-routes.js` 共用；园区后端只挂载 `/api/office/worker/*`，**不挂载完整 owner snapshot**。`GET /api/office/snapshot` 在园区链返回 404。
- 园区启动脚本不启动根服务；所有子进程都会剥离 `MCC_*`、`CAMPUS_*`、`MAS_*` 和旧 `ACCOUNT_STATION_URL`，再由启动器显式传入园区自己的路径、端口和令牌。旧 `MCC_CAMPUS_DATA` 不再生效，改用 `CAMPUS_DATA_ROOT`。
- 根服务与园区后端同时在一个进程创建时，`src/vault.js` 的 `claimVaultKeyFile` 会以不同 key 文件冲突失败关闭；同一 key 文件允许多个所有者共享。根服务初始化失败或 `close()` 中 `engine.shutdown()` 抛错都会释放 claim。

### 2.2 来源标记

- `CAMPUS_ORG_SOURCE=demo|real|unconfigured`（默认 `unconfigured`）显式声明数据来源。
- 总览 `source` 返回 `{kind:'office-sqlite', dataKind, demo, realMuseConnectors}`。
- `demo` 不再由“在线连接器数量”推断：真实来源即使全部 Muse 离线，仍显示 `demo:false`。
- 演示数据库由 `scripts/seed-campus-org-demo.mjs` 生成，默认路径与一键启动器一致：`<CAMPUS_DATA_ROOT>/campus/office.sqlite3`（默认 `%LOCALAPPDATA%/Muse-Creative-Campus/dev/campus/office.sqlite3`）。成员名和品牌名均明确标注“演示/占位/合成”，使用确定性合成 UUID，不读取真实账号。`--total` 表示**总 Muse 人数（含负责人/公司经理）**，例如 `--total 100` 得到 8 位合成负责人 + 92 位合成员工（默认再雇佣 16 位到部门，24 在岗 + 76 待聘 = 100）。
- 演示库带持久标记表 `office_demo_seed_marker(source='campus-demo-seed')`。脚本在构建 `OfficeScheduler`/修改任何 schema 之前只读检查现有库；**默认拒绝已存在的非演示库**（包括真实 office 库或空库），只接受不存在的全新路径或带演示标记的库。

### 2.3 最小投影

目录/办公室接口允许字段：

`memberId, officeKey, officeRoute, displayName, providerId, role, enabled, status, available, inTalentPool, departmentId, departmentName, effectiveDepartmentId, companyId, companyName, isCompanyManager, isDepartmentHead, managedDepartments, capabilities, accountLinked`（办公室详情另有 `affiliation`）。

明确不返回：`accountUuid`、`museUuid`、`workerToken`、token、私聊正文、任务标题/指令/结果、owner snapshot、管理员令牌。

## 3. 组织模型与管理范围

- `office_companies`：品牌子公司，正式名称由所有者配置，名称唯一。
- `office_departments.company_id`：空为集团直属，非空为品牌子公司部门；`kind='talent_pool'` 是内部人才市场占位部门，不进入普通部门列表。
- `office_company_managers(company_id, member_id)`：显式公司经理。必须是该公司某部门的启用经理，且一个成员只能管理一家公司；成员退回人才市场或所属部门移出公司时自动解除。
- **公司经理**：可管理本公司的所有普通部门（雇佣、派单等走同一 `ownerOrManager` 范围校验），不能管理其他品牌或集团直属部门。
- **部门负责人**：`role='manager'` 且归属该部门的成员；可有多个，目录全部展示。只能管理本部门，不能管理同公司其他部门，除非同时被指定为公司经理。
- **集团直属**：没有公司经理，只有部门负责人和所有者；集团直属负责人只能管理本部门。
- **所有者**：园区管理员令牌对应的 owner 范围，可跨部门管理。
- 跨组织联络：`sendManagerMessage` 允许任意两位经理跨部门/跨公司联系，普通成员不能进入该经理消息路由；联系不改变雇佣、派单或查看范围。
- 旧 `office_members.muse_uuid` 仍是全表 `UNIQUE`，`addMember`/`registerTalentMember` 仍按裸 UUID 查重。本批把它登记为后续多厂商迁移项，新组织接口不依赖裸 UUID；未来若改为 `(provider_id, muse_uuid)` 复合唯一，必须保留旧数据/全部外键并补升级回归。

## 4. 契约

### 4.1 专属办公室 key 与路由

- `officeKey = 'muse_' + sha256('muse-office:' + memberId).hex.slice(0, 24)`。
- 只由内部成员 ID 派生，与部门、公司、角色、借调、退回人才市场、数据库重开无关；待聘成员也有专属办公室。
- UI 路由：`/office/<officeKey>`；API：`GET /api/campus/org/offices/<officeKey>`。
- 成员目录项同时返回 `officeKey` 与 `officeRoute`。

### 4.2 园区组织 API（campus backend）

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /api/campus/org/overview` | 公开读 | 计数 + 品牌/直属部门摘要 + 公司经理/部门负责人；不含成员列表 |
| `GET /api/campus/org/departments/:id/members?limit=&cursor=` | 公开读 | 部门成员分页，默认 20、上限 50 |
| `GET /api/campus/org/companies/:id/members?limit=&cursor=` | 公开读 | 公司范围成员分页 |
| `GET /api/campus/org/direct/members?limit=&cursor=` | 公开读 | 集团直属成员分页 |
| `GET /api/campus/org/talent-pool/members?limit=&cursor=` | 公开读 | 待聘 Muse 分页 |
| `GET /api/campus/org/offices/:officeKey` | 公开读 | 单个成员办公室最小投影 |
| `POST /api/campus/org/companies` | 管理员 | 创建品牌子公司 |
| `POST /api/campus/org/departments` | 管理员 | 创建部门（`companyId` 可选，缺省为直属） |
| `PATCH /api/campus/org/departments/:id` | 管理员 | 调整部门归属，必须显式给 `companyId` |
| `POST/DELETE /api/campus/org/companies/:id/manager` | 管理员 | 指定/取消公司经理 |
| `POST /api/campus/org/members` | 管理员 | 直接添加成员（可绑定 Muse/Hark；Hark 无执行能力） |
| `POST /api/campus/org/talent-pool/members` | 管理员 | 登记待聘 Muse，返回一次性 Worker Token |
| `POST /api/campus/org/talent-pool/members/:id/hire` | 管理员（owner）或 office 经理 Worker Token | 雇佣到指定部门；经理仅能在自身范围雇佣；经理省略 `departmentId` 时默认本部门 |
| `POST /api/campus/org/members/:id/return` | 管理员或 Worker Token | 调度器只允许 owner；经理令牌会被 403 拒绝 |
| `POST /api/campus/org/jobs` | 管理员或 office 经理 Worker Token | 按已有安全范围提交任务（待聘不可被指定） |
| `/api/office/worker/*` | Worker Token | 复用现有 self/heartbeat/claim/connector/start/renew/progress/complete/manager 路由 |

分页响应：`{scope, id, items, limit, total, hasMore, nextCursor}`；游标为 `name,id` keyset，不重复。

### 4.3 能力标记

- `capabilities`：`execute, claim, dispatch, meeting, chat`。
- 当前仅 `muse` 可执行/领取/被派单/参会；`hark` 可绑定与聊天但 `execute/claim/dispatch/meeting=false`，不调用 Muse API、不 fallback；`chat` 仅对现有绑定适配点（Muse/Hark）为真。

## 5. 验收覆盖

### 5.1 已执行测试

| 测试 | 结果 | 覆盖 |
| --- | --- | --- |
| `tests/office-organization.test.js` | 3/3 | 旧部门表迁移、公司作用域、人才池隔离、经理/owner 雇佣、并发/停用/退回保护 |
| `tests/office-directory.test.js`（新增） | 6/6 | 公司经理与部门负责人不同范围、跨公司联系不等于授权、同部门会议回归、办公室 key 稳定性、20→100 合成 Muse 分页/办公室/雇佣/待聘不领任务、双 SQLite 连接并发雇佣唯一赢家、旧库升级与历史任务/消息可读、旧裸 UUID 唯一约束兼容基线 |
| `tests/start-campus-env.test.js`（新增） | 4/4 | 启动环境剥离 `MCC_*`/旧路径、`CAMPUS_DATA_ROOT`、vault claim 冲突与释放、根服务初始化/关闭失败释放、根服务与园区同进程隔离 |
| `tests/seed-campus-demo.test.js`（新增） | 3/3 | `--total` 含负责人、20→100 幂等扩展、拒绝已存在非演示库/真实 office 库且不创建 office schema/不写入合成成员 |
| `campus/backend/test/office-org.test.js`（新增） | 4/4 | HTTP 总览/分页/办公室最小投影、无 owner snapshot、真实来源离线不变演示、跨部门未授权雇佣/派单 403、待聘不领任务、公司经理/直属负责人/owner 雇佣、派单→领取→开始→完成、并发雇佣唯一成功、退回保护、Hark 能力不 fallback |
| `campus/backend/test/campus.test.js` | 11/11 + CLI 子进程项（本机沙箱禁止子进程，Codex 独立 12/12） | 原园区花名册/内容/状态/代理/配置 |
| `tests/office-scheduler.test.js` | 21/21（含长稳模拟） | 既有调度、会议、租约、经理计划、HTTP 端到端 |

> 本机受限环境使用 `tests/support/aes-vault-preload.mjs` 走已有 AES-GCM vault 路径并加 `--test-isolation=none`，避免 DPAPI PowerShell/子进程被沙箱拒绝；正常 Windows/Codex 运行不需要该 preload。

### 5.2 浏览器 UI 集成

- 独立浏览器验收（用户执行）：真组织预览代码 + 100 位合成 Muse，3 家子公司、2 个直属部门、75 在岗/25 待聘；公司经理与部门负责人显示正确；人才市场“加载更多”20→25；打开第二页成员办公室详情目标正确。（本批 seed 默认布局为 24 在岗 + 76 待聘，同样共 100 人；`--total` 始终表示总人数。）
- 预览入口：`/org-preview.html`；稳定办公室路由：`/office/<officeKey>`。
- 预览只使用最小组织投影，不启动 3D 人物或 100 个浏览器会话；工作室 3D 房间接入由另一条 DSH 会话后续单独接入。
- 复用方式：从 `public/cloud-office.js` 提取组织卡片/部门行/统计/角色标签到 `public/office-org-view.js`，owner 云办公室与园区预览共用；预览因最小投影和分页契约使用独立控制器，不加载完整 owner snapshot。

## 6. 100 位合成 Muse 规模测试覆盖与边界

已覆盖：

- 3 家可配置品牌 + 2 个集团直属部门 + 部门负责人 + 公司经理；
- 初始 20 位合成 Muse（含 8 位负责人，11 在岗 + 1 待聘），扩至 100 位合成 Muse（含负责人）；seed 的 `--total` 为总人数，HTTP/目录规模测试同样按 100 总成员断言；
- 总览只返回计数/摘要；部门/公司/直属/人才市场按 20 或 50 分页无重复；
- 100 个不同 officeKey 逐一读取单成员办公室详情；
- 待聘不领任务、雇佣后进入部门并可领取任务、跨范围拒绝、并发雇佣唯一赢家；
- 双 SQLite 连接（worker_threads）同时雇佣同一成员，仅一个成功。

未覆盖（真实账号规模另验）：

- 100 个真实 Muse 账号/凭据/连接器同时在线；
- 100 个浏览器会话或 100 个 3D 人物同时启动；
- 每个专属办公室的 3D 房间渲染与真实任务状态桥；
- Hark/Cue 执行器、真实网络/HTTPS/生产并发；
- 真实 100 位 Muse 长稳、真实会议/私聊端到端。

## 7. 现有单聊、任务、会议审查与第二阶段接入缺口

### 7.1 单聊/消息

- 现有 office 内消息：`office_manager_messages`，仅经理之间可用；`sendManagerMessage` 已允许跨部门/跨公司经理联系，普通成员不能调用；`inbox` 只返回本人收发；完整 owner snapshot 含全部消息正文，园区不暴露。
- 桌面端已有真实单聊：`app/src/main.ts` 的 `send_direct_message`，`app/src/office-model.ts` 的 `officeKey` 使用 `providerId + uuid`，`cueDirectChats` 以 `providerId + accountUuid` 索引；未按显示名识别。
- 缺口：园区后端尚未把“按目录跨组织私聊”接到桌面单聊桥；普通成员之间没有园区内消息接口；需要新增受控聊天适配器（按 provider 能力开放，Muse/Hark 使用现有适配点，不 fallback），个人会话历史按内部成员 ID 保存/关联，账号映射继续用 `providerId + accountUuid`。经理消息 UI 可在第二阶段直接复用现有路由。

### 7.2 任务/派单

- 现有调度器按部门建任务，owner/部门负责人/公司经理按范围提交；待聘不领取、不可被指定；worker 按 effective department 领取；经理计划与既有租约/预算/审计不变。
- 本批已提供 `POST /api/campus/org/jobs` 与 `/api/office/worker/*`，但预览页只展示能力标记，未展示派单 UI；任务标题/指令/结果不进入目录/办公室投影。
- 缺口：第二阶段任务面板（按角色最小任务摘要/进度）、派单 UI、跨组织只读协作视图；不能把完整 owner snapshot 给页面。

### 7.3 会议

- 现有 `src/office-meetings.js`：主持、汇报、讨论、纪要四阶段可沿用；当前强制：
  - 主持经理 `home_department === departmentId`；
  - 所有参会者 `effectiveDepartment === departmentId`；
  - 非 owner 只能由主持经理本人发起；
  - 最多 4 位参会者，每部门最多 3 场活跃会议。
- 第一阶段时跨组织会议尚未支持；后续已在 [PHASE2-跨组织共享会议室.md](<D:/save_files/aDrive/DeepSeek Harness/Muse-Creative-Campus/docs/PHASE2-跨组织共享会议室.md>) 实现显式邀请范围与两个逻辑共享会议室，并保留部门内旧会议兼容。
- 第二阶段必须新增显式邀请范围（如 meeting 级邀请列表/被邀请单位与权限），只对邀请成员与授权管理者可见，不能放开到全员；同时补共享会议室 UI、跨组织邀请/接受、纪要可见性和回归。

### 7.4 第二阶段验收路径

1. 集团总览 → 品牌子公司/集团直属部门 → 部门目录 → 专属办公室（办公室 key 稳定，按需加载单成员/单房间）。
2. 按目录发起跨组织私聊：按 provider 能力展示入口；经理走现有经理消息路由，Muse/Hark 走桌面单聊桥；验证普通成员不能走经理路由、跨组织联系不获得派单/雇佣权限、私聊正文不进入目录/办公室/owner 之外投影。
3. 给获授权成员派单：owner/部门负责人/公司经理范围校验；待聘与跨范围拒绝；员工 claim/start/progress/complete；任务进度按角色最小投影展示。
4. 走进共享会议室：新增显式跨组织邀请范围与权限，沿用主持/汇报/讨论/纪要；验证同部门旧行为回归、跨组织仅被邀请者可见、非邀请者不可见。
5. 浏览器 UI 验收覆盖总览、分页、办公室路由、雇佣/退回、派单与会议邀请；Hark/Cue 不显示可操作但失效的按钮。

## 8. 本地验收

### 8.1 隔离演示链路

```powershell
# 1) 先确定一键启动器的数据根；office 库固定在 $env:CAMPUS_DATA_ROOT\campus\office.sqlite3
$env:CAMPUS_DATA_ROOT = "D:\temp\campus-demo\root"

# 2) 把演示库直接 seed 到一键启动器实际使用的位置（合成 Muse；--total 为总人数，含负责人）
#    只接受全新路径或带演示标记的库；默认拒绝已存在的非演示库
node scripts/seed-campus-org-demo.mjs --db "$env:CAMPUS_DATA_ROOT\campus\office.sqlite3" --brands "演示品牌甲（占位）,演示品牌乙（占位）,演示品牌丙（占位）" --total 100

# 3) 启动园区（数据来源明确标为 demo）
$env:CAMPUS_ORG_SOURCE = "demo"
npm run campus:start

# 4) 打开
# http://127.0.0.1:47962/org-preview.html
# 写操作令牌：从 D:\temp\campus-demo\root\tokens.json 的 campusAdmin 读取，只填入页面本地输入框
```

> 一键启动器会剥离外部 `CAMPUS_OFFICE_DB`，只认 `$env:CAMPUS_DATA_ROOT\campus\office.sqlite3`；若把演示库 seed 到别处，启动后会看到空库。只有**直接启动低层 `campus/backend`**（如 `node campus/backend/src/server.js`）时才用 `CAMPUS_OFFICE_DB=<path>` 指向别的库。

### 8.2 测试命令

正常环境：

```powershell
node --test tests/office-organization.test.js
node --test tests/office-directory.test.js tests/start-campus-env.test.js
cd campus/backend; node --test
```

受限沙箱（本机已执行）：

```powershell
node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none tests/office-directory.test.js tests/start-campus-env.test.js
node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none campus/backend/test/office-org.test.js
node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none --test-skip-pattern "CLI refuses to start" campus/backend/test/campus.test.js
```

## 9. 本批改动文件

新增：

- `src/office-directory.js`：最小组织投影、分页、办公室 key 查询。
- `src/office-routes.js`：共享 office 路由表（根服务与园区共用 worker 路由）。
- `campus/backend/src/office.js`：园区打开唯一 office 库的适配器、受控写路由、worker 路由匹配。
- `campus/backend/test/office-org.test.js`：园区 HTTP 授权/路由/最小投影/并发/故障释放回归。
- `tests/office-directory.test.js`：组织管理范围、办公室 key、100 人规模、并发雇佣、旧库迁移回归。
- `tests/start-campus-env.test.js`：启动环境隔离、vault claim、根服务失败释放。
- `tests/seed-campus-demo.test.js`：演示 seed 人数语义、幂等扩展与非演示库拒绝。
- `tests/support/aes-vault-preload.mjs`：受限沙箱本地验证辅助（正常运行不使用）。
- `campus/frontend/org-preview.html`、`org-preview.js`、`org-preview.css`：独立组织/办公室预览入口。
- `public/office-org-view.js`：从 `cloud-office.js` 提取的组织卡片/部门行/统计/角色标签共享模块。
- `scripts/seed-campus-org-demo.mjs`：隔离演示库生成器。
- `docs/PHASE1-组织与办公室底座.md`：本文件。

修改：

- `src/office-scheduler.js`：公司经理表/权限范围、`officeKey`、能力标记、`managedDepartments`、公司经理快照范围、退回/部门归属变更时清理公司经理、旧 UUID 唯一约束迁移备注。
- `src/office-meetings.js`：补充“保持同部门校验、跨组织邀请待第二阶段显式范围”的说明。
- `src/server.js`：使用共享 office 路由；根服务 vault claim/释放与初始化失败清理。
- `src/vault.js`：进程级 vault claim 冲突与释放 API。
- `campus/backend/src/app.js`：组织最小投影/受控写路由/worker 路由、office 初始化失败关闭普通 store。
- `campus/backend/src/config.js`：`CAMPUS_OFFICE_DB`、`CAMPUS_ORG_SOURCE`。
- `campus/backend/src/server.js`：启动日志输出 office 库与来源。
- `campus/host/server.mjs`：`/api/office/*` 代理、`/preview/*` 复用 public 资源、`/office/*` 预览路由。
- `campus/frontend/serve.mjs`：预览静态路由兼容。
- `scripts/start-campus.mjs`：剥离旧 `MCC_*` 环境、`CAMPUS_DATA_ROOT`、显式传入 office 库/来源。
- `public/cloud-office.js`：复用共享组织视图，显示公司经理/部门负责人。
- `package.json`：新增测试脚本条目。

## 10. 演示与真实链路边界 / 确切剩余项

- 演示链路：本地已跑通；使用隔离演示库与合成 Muse；`CAMPUS_ORG_SOURCE=demo`；无真实账号/凭据；预览页无 3D 房间。
- 真实链路：唯一 office 库与最小投影/受控路由已具备；真实 Muse 连接器可复用 `/api/office/worker/*`，但本批未配置真实 Muse 凭据、未运行真实连接器、未做真实 100 账号规模验证；Hark/Cue 未接入执行器。
- 确切剩余项：
  1. 3D 专属办公室房间接入（另一条 DSH 会话负责的 frontend 区域；本批仅提供稳定 officeKey/路由与单成员 API）。
  2. 跨组织会议显式邀请范围、共享会议室 UI、权限与回归（已在第二阶段完成最小流程，见 [PHASE2-跨组织共享会议室.md](<D:/save_files/aDrive/DeepSeek Harness/Muse-Creative-Campus/docs/PHASE2-跨组织共享会议室.md>)）。
  3. 按目录跨组织私聊的园区/桌面桥接与普通成员会话历史。
  4. 园区主 UI 的派单/进度面板（API 已就绪，预览页暂只显示能力标记）。
  5. `(provider_id, muse_uuid)` 复合唯一迁移（含旧数据/外键/升级回归）与 Hark/Cue 适配；本批仅登记，不引入新依赖。
  6. 100 位真实 Muse 账号/连接器/浏览器/3D 并发规模验收（与合成规模测试分开报告）。
  7. 根服务 `src/server.js` 的旧品牌/旧 `MCC_*` 路径迁移仍是既有独立事项，本批未扩大其范围。
