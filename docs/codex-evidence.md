# Codex 任务完成证据日志（docs/codex-evidence.md）

> 分工说明：本项目由 **Codex** 指派任务与审查；受 Codex 5 小时使用限制，实际实现与验证由 **DSH（DeepSeek Harness）** 完成。文件名按比赛约定保留为 `codex-evidence.md`。
> 下列功能由 DSH 在本工作区完成（部分通过 Codex MCP 启动的并行 DSH 会话实现，随后在本会话统一复跑测试复核）。
>
> 约定：每完成一个功能追加一条，写清 **日期 / 完成者 / 做了什么 / 改了哪些文件 / 怎么验证的**。
> 只记录真实做过并验证过的工作；未验证或待用户验收的事项明确标注，不写成已完成。日期为北京时间（Asia/Shanghai）。

---

## 2026-12-27 · 组织与专属办公室底座（集团 / 品牌子公司 / 直属部门 / 人才市场）

- **完成者**：DSH（DeepSeek Harness），任务由 Codex 指派。
- **做了什么**：建立唯一组织与雇佣数据源（`OfficeScheduler` + `office_*.sqlite`），支持 3 家品牌子公司 + 2 个集团直属部门、公司经理 / 部门负责人 / owner 权限范围、共享人才市场与按权限雇佣 / 退回；专属办公室地址 `officeKey = muse_<sha256 前 24 位>` 稳定不变；成员目录分页（默认 20、上限 50）与最小投影（不返回 accountUuid / Token / 任务正文）；演示库持久标记与合成种子（`--total 100` → 24 在岗 + 76 待聘）；一键启动器隔离 `MCC_*` / 旧环境变量。
- **改动文件**：`src/office-scheduler.js`、`src/office-directory.js`、`src/office-routes.js`、`src/vault.js`、`campus/backend/src/office.js`、`campus/backend/src/app.js`、`campus/frontend/org-preview.{html,css,js}`、`scripts/seed-campus-org-demo.mjs`、`scripts/start-campus.mjs`、`tests/office-organization.test.js`、`tests/office-directory.test.js`、`tests/start-campus-env.test.js`、`tests/seed-campus-demo.test.js`、`campus/backend/test/office-org.test.js`、`docs/PHASE1-组织与办公室底座.md`。
- **怎么验证的**：2026-12-27 复跑根控制面 / 组织 / 目录 / 会议 / 启动器 / seed 套件（`tests/office-scheduler.test.js tests/office-organization.test.js tests/office-directory.test.js tests/office-cross-org-meeting.test.js tests/start-campus-env.test.js tests/seed-campus-demo.test.js`）**41/41 通过**；`campus/backend` 4 文件全套 **19/19 通过**（含 `office-org.test.js`）。

## 2026-12-27 · 跨组织共享会议室（逻辑房间 A/B + 显式邀请 + 可见性）

- **完成者**：DSH（DeepSeek Harness），任务由 Codex 指派。
- **做了什么**：新增两个逻辑共享会议室 `shared-a` / `shared-b`，同一房间同时仅允许一场活跃会议；跨组织会议支持主持人 / 受邀者来自不同品牌或集团直属部门，受邀者最多 4 位、显式邀请决定可见性（仅 owner / 主持 / 受邀可看会议、发言与纪要）；保留部门内旧会议兼容与旧库迁移回填；邀请自动接受并明确标注（暂无接受 / 拒绝界面）；新增公开逐房占用接口 `GET /api/campus/org/meeting-rooms`（`id/name` + `occupied/activeMeetingCount/state`，不含正文）。
- **改动文件**：`src/office-meetings.js`、`src/office-scheduler.js`、`src/office-directory.js`、`campus/backend/src/office.js`、`campus/backend/src/app.js`、`campus/backend/src/meeting-room-public.js`、`campus/frontend/org-preview.js`、`tests/office-cross-org-meeting.test.js`、`campus/backend/test/office-meetings.test.js`、`docs/PHASE2-跨组织共享会议室.md`。
- **怎么验证的**：`tests/office-cross-org-meeting.test.js + tests/office-directory.test.js` **9/9 通过**；`campus/backend` 4 文件全套 **19/19 通过**；本机演示 Host 实测 `GET /api/campus/org/meeting-rooms` 返回两间房及公开占用字段。

## 2026-12-27 · 3D 员工总景（100 人分页加载与深链）

- **完成者**：DSH（DeepSeek Harness），任务由 Codex 指派。
- **做了什么**：`campus-overview.html` 从组织接口分页加载全部 100 位 Muse，总景以轻量 3D 标记渲染（待聘区单独着色），100 个唯一成员标记与 100 个唯一办公室地址；支持 `?zone=department:<id>`、`?zone=company:<id>`、`?zone=direct`、`?zone=talent`、`?member=<id>` 深链；空态 / 失败 / 数量不一致明确报错，不展示半截总景。
- **改动文件**：`campus/frontend/campus-overview.{html,css,js}`、`campus/frontend/campus-overview-core.js`、`public/office-scene.js`、`public/office-geometry.js`、`public/office-org-view.js`、`campus/frontend/test/campus-overview.test.mjs`。
- **怎么验证的**：`node campus/frontend/test/campus-overview.test.mjs` **8/8 通过**（深链规范化、100 人分页与布局、空 / 失败 / 数量不一致、实时 seeded HTTP 目录、状态分类、分区近景只含当前分区、页面契约）。

## 2026-12-27 · 工作室角色表现与一对一 Muse 对话入口（Muse 10/13 样板）

- **完成者**：DSH（DeepSeek Harness），任务由 Codex 指派。
- **做了什么**：重做持书 / 翻页 / 双手姿态，修复行走 / 落座 / 起身 / 上下床途中切换目标的重定向与道具残留；右侧新增「与 Muse 10/13 对话」入口（桌面 / 移动 / 键盘 `C`、`G`），读取 `/api/campus/overview` 核对花名册，对独立浏览器离线、花名册缺失、未绑定桌面账号、服务端错误分别给出明确原因；不按显示名猜账号、不伪造聊天记录。
- **改动文件**：`campus/frontend/src/muse.js`、`campus/frontend/src/main.js`、`campus/frontend/index.html`、`campus/frontend/styles.css`、`campus/frontend/test/muse-model.test.mjs`、`campus/frontend/test/e2e.mjs`、`campus/frontend/README.md`。
- **怎么验证的**：`node campus/frontend/test/muse-model.test.mjs` **4/4 通过**（持书朝向与翻页、七种状态姿态、快速切换无瞬移 / 无残留、reduced-motion）。说明：历史 `e2e.mjs` 58/58 是接入内容 / 账号面板前的基线，本轮未在受限沙箱内复跑完整 Chrome E2E。

## 2026-12-27 · 成员专属 3D 办公室入口

- **完成者**：DSH（DeepSeek Harness），任务由 Codex 指派。
- **做了什么**：目录 `/office/<officeKey>` 可进入 `/office3d.html?officeKey=<officeKey>`；按单成员加载（不请求总览与花名册），刷新后身份一致；缺失 / 非法 key、404、响应错配时失败关闭且不回落 Muse 10/13 样板；门牌、页面标题、品牌与对话目标绑定该成员；未绑定桌面账号时明确说明「已登记组织账号 ≠ 桌面单聊已连接」。
- **改动文件**：`campus/frontend/src/office-identity.js`、`campus/frontend/office3d.html`、`campus/frontend/office3d.css`、`campus/frontend/src/main.js`、`campus/frontend/src/muse.js`、`campus/frontend/org-preview.js`、`campus/frontend/test/office-entry.test.mjs`、`campus/frontend/test/office-entry-boot.test.mjs`、`campus/frontend/README.md`。
- **怎么验证的**：`node campus/frontend/test/office-entry.test.mjs` **2/2 通过**、`node campus/frontend/test/office-entry-boot.test.mjs` **3/3 通过**；`tests/office-directory.test.js` 覆盖 officeKey 在雇佣 / 换岗 / 借调 / 退回后不变。用户此前已在浏览器验收经理、待聘 Muse 与坏地址（记录在交付文档）。

## 2026-12-27 · 成员工位近景、成员操作面板与点人协作（派活 / 任务摘要 / 对话桥）

- **完成者**：DSH（DeepSeek Harness），任务由 Codex 指派。
- **做了什么**：
  - 分区近景：进入品牌公司 / 部门 / 集团直属 / 人才市场后只渲染当前分区（保留原坐标），工位随人数使用完整家具或轻量桌椅，成员标签常显并做碰撞抬升，>24 人启用紧凑标签；总景保持轻量标记。
  - 成员操作面板：单击人物 / 工位 / 列表先开面板，提供「详情 / 对话 / 派活 / 进入专属办公室」；状态按目录字段分类（在线空闲 / 在线 / 忙碌 / 执行中 / 排队中 / 待核实 / 离线 / 未知 / 停用 / 待聘）；20 秒自动刷新、暂停与页面隐藏停止轮询。
  - 派活：复用 `POST /api/campus/org/jobs`，带 `departmentId`、`targetMemberId`、`requestId` 幂等；401 / 403 / 409 / 网络结果未知分开提示；待聘 / 停用 / 非 Muse 在表单前阻断。
  - 最小任务摘要：新增 `GET /api/campus/org/tasks/summary?officeKey=&limit=`，只返回最小状态字段，按 owner / 经理 / 成员范围授权，隐藏任务正文 / 结果与会议旁观任务。
  - 对话：新增 `/api/campus/org/chat/status`、`POST /api/campus/org/chat/requests`、`GET /api/campus/org/chat/requests/:id` 与桌面桥 `presence / claim / complete`（30 秒租约、失败 / uncertain 不自动重发、送达后清空正文）；桌面端 `office-campus-chat-bridge.ts` 接入「Muse 执行端」面板，校验 `providerId + accountUuid` 后调用现有 `sendOfficeDirectMessage`；未连接时禁用发送，不登记假请求。
- **改动文件**：`campus/frontend/campus-overview.{html,css,js}`、`campus/frontend/campus-overview-core.js`、`public/office-scene.js`、`campus/backend/src/app.js`、`campus/backend/src/office.js`、`src/office-directory.js`、`src/office-collaboration.js`、`campus/backend/test/office-member-actions.test.js`、`campus/frontend/test/campus-overview.test.mjs`、`campus/frontend/test/campus-overview-boot.test.mjs`、`app/src/office-campus-chat-bridge.ts`、`app/src/office-native-panel.ts`、`app/src/main.ts`、`app/tests/office-campus-chat-bridge.test.mjs`、`app/package.json`、`package.json`、`docs/成员工位与点人协作交付-2026-12-27.md`。
- **怎么验证的**：`campus-overview.test.mjs` **8/8**、`campus-overview-boot.test.mjs` **1/1**、`campus/backend` 4 文件全套 **19/19**（含 `office-member-actions.test.js` 的派活幂等 / 越权 / 待聘 / 任务摘要权限 / 对话租约 / 无秘密泄漏）、`app/tests` 21/21（含对话桥）、`tests/office-directory.test.js` **6/6**、`cd app && npx tsc --noEmit` 通过。
- **未验证（不写成已通过）**：真实 Muse 账号绑定与桌面端真实外发（本机无真实账号）；桌面端 `muse-creative-campus.exe` 未重新打包；真实浏览器 3D 视觉与点击验收尚未由本轮执行。

## 2026-12-27 · 两间可进入的 3D 共享会议室（前端）

- **完成者**：DSH（DeepSeek Harness），任务由 Codex 指派。
- **做了什么**：新增 `/campus-meeting-room.html`（无 `room` 显示 A/B 选择卡，非法 `room` 明确提示且不加载 3D / 会议数据）与 `?room=shared-a|shared-b` 两间程序化 3D 会议室（长桌、椅子、主持位、4 个参会位、屏幕墙、灯光、A/B 配色）；未授权只显示公开占用，会议标题 / 议程 / 参会人 / 发言 / 纪要必须本人 Worker Token；主持人用经理 Worker Token 召开会议，跨组织邀请按目录分页加载候选人（过滤本人 / 待聘 / 停用 / 非 Muse，最多 4 位），请求 ID 随内容指纹幂等、双击保护；明确「邀请自动接受」；5 秒轮询本人可见会议与公开占用；WebGL 不可用时降级提示；演示数据横幅。
- **改动文件**：`campus/frontend/campus-meeting-room.{html,js,css}`、`campus/frontend/src/meeting-room-core.js`、`campus/frontend/src/meeting-room-scene.js`、`campus/backend/src/meeting-room-public.js`、`campus/backend/src/office.js`（2 行接入公开占用）、`campus/frontend/test/campus-meeting-room.test.mjs`、`campus/frontend/test/campus-meeting-room-boot.test.mjs`。
- **怎么验证的**：`campus-meeting-room.test.mjs` **5/5 通过**、`campus-meeting-room-boot.test.mjs` **5/5 通过**；`campus/backend` 4 文件全套 **19/19 通过**；本机演示 Host 实测 `/campus-meeting-room.html?room=shared-a`、`?room=shared-b` 返回 200，`GET /api/campus/org/meeting-rooms` 返回 `occupied/activeMeetingCount/state`。
- **未验证（不写成已通过）**：真实浏览器 3D 视觉与点击验收（本轮未授权 / 未执行无头 Chrome 调试）。

## 2026-12-27 · 仓库协作约定与证据日志

- **完成者**：DSH（DeepSeek Harness），任务由用户 / Codex 指派。
- **做了什么**：在仓库根目录新增 `AGENTS.md`（项目目标、技术栈、目录、运行方式、测试命令、协作约定）；新增本证据日志并补记 2026-12-27 已完成并验证的功能；在日志中明确完成者为 DSH（任务由 Codex 指派与审查）；初始化本地 git 仓库并提交（不推送、不改远程）。
- **改动文件**：`AGENTS.md`、`docs/codex-evidence.md`。
- **怎么验证的**：人工逐项核对内容与当前代码 / 测试一致；上述测试结果为本机 2026-12-27 复跑所得；提交记录见 `git log`。
