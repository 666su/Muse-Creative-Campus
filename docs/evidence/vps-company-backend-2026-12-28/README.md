# VPS 单一公司后端上线记录（2026-12-28）

> 本文件是 [docs/codex-evidence.md](../../codex-evidence.md) 同日「VPS 单一公司后端上线」一节的独立备份，避免与并行会话对证据日志的编辑冲突。

## 2026-12-28 · VPS 单一公司后端上线：三家公司 20 人、旧令牌保留与桌面远程权威切换

- **完成者与分工**：DSH（DeepSeek Harness）审查 VPS/本机现状、部署新根控制面、执行可回滚合并、生成 18 个 Worker Token 并切换桌面园区为远程权威模式；Codex 独立验收待执行。模型 `deepseek-v4-1-flash-261214` / `high`。
- **用户能感知的变化**：`https://mcc.techcircuit.site` 现在提供新园区组织后端（`/api/campus/org/*`，需 owner 或 Worker Token）；VPS 库从 2 人试点扩为 3 家公司（TechCircuit / TechCypress / TechBalsam）、8 个部门、20 人（13 在岗 + 7 待聘），公司经理为 TechCircuit / TechCypress / TechBalsam；原 Muse 10 / 13 保留 member ID、Worker Token、连接器 instance/presence 与全部历史，仅按明确映射改名为 TechCypress / TechCypress2 并迁入 TechCypress 部门；其余 18 个账号获得各自新 Worker Token（已保存到本机凭据目录，未写入仓库或聊天）。新桌面园区改为远程权威模式：不启动本机调度器、不写本机 office.sqlite3，组织/会议/任务经本机 Host 代理到 VPS。
- **实现 / 运维要点**：
  - 部署前备份：VPS `/var/backups/mcc-company-cloud/20261228-151525/`（DB 快照、旧 `/opt/mcc-company-cloud`、nginx、systemd unit、service.env）；合并前备份：`/var/lib/mcc-company-cloud/maintenance/20261228-merge/command-center-before-merge.sqlite3`。
  - VPS `/opt/mcc-company-cloud` 更新为当前仓库的根控制面发布包（含 `src/office-org-routes.js`、`campus/backend/src/office.js`、新 `public/`、`scripts/office-merge.mjs`）；nginx 在 `mcc.techcircuit.site` 与 `company.techcircuit.site` 增加 `location ^~ /api/campus/org/` 代理，其余 `/api/*` 仍 404；旧 `/api/office/*`、`/api/office/worker/*` 与 OpenAPI 保持。
  - `src/office-merge.js` 新增仅限显式 `name` + `confirmRename: true` 的已有成员改名能力（保留 member ID/token/连接状态/历史）；`tests/office-merge.test.js` 增加改名确认与保留断言。
  - 合并以本机 20 人组织库为源、VPS 迁移后库为目标，映射文件逐公司/部门/成员显式给出目标 ID；旧空部门「云端协作验收」在确认无引用后删除。
  - 桌面 `local/MuseCreativeCampus/resources/app.asar` 用当前源码重建（备份 `local/MuseCreativeCampusUpgradeBackup/20261228-1520-app-before-remote.asar`）；`start-muse-campus.cmd` 增加可选 `local\remote-campus-env.cmd` 钩子（gitignored），其中设置 `MUSE_CAMPUS_REMOTE_BACKEND_URL=https://mcc.techcircuit.site` 与远程 owner token 文件路径（`local/userdata/muse-creative-campus/remote-owner-token.txt`，gitignored）；owner token 只在主进程读取，不进入渲染器。
- **改动文件**：`src/office-merge.js`、`tests/office-merge.test.js`、`start-muse-campus.cmd`、本日志；运维产物（不进仓库）：VPS 发布包/nginx/备份、`local/credentials/worker-tokens-20261228.json` 与 `worker-tokens-by-alias-20261228.json`、`local/remote-campus-env.cmd`、`local/userdata/muse-creative-campus/remote-owner-token.txt`、`local/MuseCreativeCampus/resources/app.asar`。
- **怎么验证的**：
  - 本地隔离：`node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none tests/office-merge.test.js` **7/7**；用 VPS 库快照复制件迁移 + dry-run + apply 验证 3 公司/8 部门/18 新成员/2 更新/3 经理、旧 Muse 10/13 token 认证、新 token 认证、历史摘要不变；新根服务对快照提供 `/api/campus/org/overview`（无凭证 401、owner 200）与旧 `/api/office/worker/self` 200。
  - 生产：`systemctl is-active mcc-company-cloud` active；HTTPS `/api/campus/org/overview` 无凭证 401、owner 200 返回 3 公司/8 部门/13 在岗/7 待聘；`/api/office/worker/self` 对 Muse 10/13 旧 token 与新生成的 TechCircuit / TechBalsam token 均 200；`/mcc-office-connector.openapi.json` 200；合并报告 `generatedTokens=18`、`verification` 全部 true、FK ok；Muse 10/13 连接器在服务重启/迁移后仍持续更新 `last_seen`（presence ready，instance_id 保留）。
  - 桌面：用隔离 Electron runtime + 临时 userData 启动新 app.asar（远程模式）→ Host 47963 `/api/health` 显示 backend `https://mcc.techcircuit.site`，`/api/campus/org/overview` 返回 3 公司/20 人，未生成本机 `campus-data/campus/office.sqlite3`；随后替换 `local/MuseCreativeCampus/resources/app.asar` 并经 `start-muse-campus.cmd` 同配置启动正式副本，47962 Host 返回同样 3 公司/20 人与会议 room shared-a/shared-b，主窗口标题正常。
- **未验证 / 已知边界**：
  - 其余 18 个 Muse 账号的 Worker Token 已生成并保存在本机凭据目录，但**尚未在各自 Muse 账号的自定义连接器安全凭据里登记**（服务端无法代填；需逐账号在 Muse 里配置或用浏览器自动化）。在登记前，这 18 个账号的连接器不会上线，Muse 10/13 除外。
  - 远程权威模式下内容大厅、Muse 工作状态等非 `/api/campus/org/*` 路由由 Host 明确返回 503；共享账号站仍走本地；待处理提示页走桌面 IPC。本机旧 `office.sqlite3` 保留未删，但远程模式下不再写入/调度。
  - 未推送 GitHub、未改旧 MCC 目录或正式系统级安装器；仅更新项目本地运行时副本 `local/MuseCreativeCampus`。
  - 桌面 `app.asar` 构建时工作区存在其他并行会话未提交改动（主题/放大渲染修复等），本提交未包含这些文件；如需最新 UI 可在并行工作提交后重建 app.asar。

## 2026-12-28 · Muse 自定义连接器（Mcc Office）逐账号登记

- **完成者与分工**：DSH（DeepSeek Harness）通过隔离 Electron runtime + CDP 自动化，在桌面端各账号独立 Chromium 分区（`persist:muse-<uuid>`）里逐账号打开 Muse，走 `https://muse.ai/connect/api-key?service=mcc_office&spec=...` 自定义连接器授权页，同意后填入该账号对应的 Worker Token 并提交；Codex 独立验收待执行。模型 `deepseek-v4-1-flash-261214` / `high`（DSH 会话记录）。
- **结果**：18 个需要登记的账号 **全部成功**（`muse7-TechCircuit` 与 `muse19` 另外在 Settings → Connectors → Connected 里确认出现 `Mcc Office / Custom`；其余以到达 `https://muse.ai/connect/complete` 且页面显示 `Connected` 确认）。`muse19` 曾因 Muse 登录失效停在 `https://muse.ai/?aymh_complete=1` 登录页，用户重新登录后补登记成功。加上原先已配置的 Muse 10（TechCypress）与 Muse 13（TechCypress2），**20 个账号全部完成登记**。结果清单（无令牌）：`local/credentials/connector-registration-results-20261228.json`。
- **连接器规格**：`{version:2, connector:{name:"custom.mcc-office", mode:"api_key", hosts:["company.techcircuit.site"], token_proxy:[{field:"mccWorkerToken", placement:"bearer_header"}]}}`，与 Muse 10/13 使用的 `company.techcircuit.site` 域和 bearer 注入一致；服务名 `mcc_office` 对应去掉 `custom.` 前缀后的名称。各账号 Token 取自 `local/credentials/worker-tokens-by-alias-20261228.json`，只在对应账号窗口内填入，不写入日志或聊天。
- **怎么验证的**：自动化实例使用复制到本机磁盘的隔离 userData 与临时 `--remote-debugging-port=9336`，通过主窗口 `window.campusDesktop.openCloudChat` 打开各账号窗口；成功账号到达 `/connect/complete`；`muse7-TechCircuit` 与 `muse19` 的 Connected 列表均出现 `Mcc Office Custom`；结束后停止隔离实例并删除临时 userData 副本，桌面端重新以远程权威模式启动（`47962` Host 返回 3 公司 / 20 人）。`muse19` 登录由用户本人在 Muse 窗口完成，未读取或保存其密码。
- **未验证 / 已知边界**：本次只登记连接器凭据；新登记的 18 个账号是否已具备 Muse 侧定期领取任务（类似 Muse 10/13 的每 5 分钟 scheduled task）尚未逐一确认，VPS 上这 18 个新成员在登记后尚未出现新的 `last_seen` 心跳。未修改 Muse 账号密码或登录态；未推送 GitHub。

## 2026-12-28 · VPS 承载能力检查

- **检查结论**：VPS 为 2 vCPU、约 1.9 GB 内存（检查时 used 738 MB、available 1197 MB、2 GB swap 未使用）、磁盘 59 GB 总量 / 51 GB 可用（10% 已用）、负载 0.00；`mcc-company-cloud.service` 运行 1h 后 RSS 约 44 MB（384 MB MemoryMax，峰值 44.7 MB），数据库 260 KB + WAL 约 210 KB，任务/会议表为空。20 个账号的 Muse 连接器只按周期调用轻量 `/api/office/worker/*` 接口，VPS 只承担组织库与任务队列，不执行 Muse 模型任务；按当前余量（约 1.2 GB 可用内存、2 vCPU、51 GB 磁盘、2 GB swap）承载 20 个账号的轮询与任务队列没有压力。如后续任务队列/事件表长期堆积，建议定期 `VACUUM`/归档并观察 service 内存与 WAL 大小。

## 2026-12-28 · 200–500 个 Muse 账号容量评估

- **本地合成压测（隔离目录、未连接真实 VPS/真实库）**：`createApp` 启动根控制面并创建 500 名 Muse 成员（约 0.4 s）；并发 50 发起 500 次 `GET /api/office/worker/self` 全部成功共 481 ms；500 次 `POST /api/office/worker/connector/claim` 连续 3 轮全部成功，每轮约 0.95–1.27 s；进程 RSS 从 56 MB 升至约 153 MB（同进程含测试客户端）；500 人的 `/api/campus/org/overview` 返回 86 ms。说明控制面软件本身在 500 账号规模下没有明显瓶颈；500 个账号每 5 分钟轮询一次平均约 1.7 请求/秒，即使同刻突发也可在数秒内处理完。
- **VPS 余量评估**：2 vCPU / 1.9 GB 内存 / 51 GB 可用磁盘对 500 账号的控制面（组织库 + 任务队列 + Worker Token 认证，SQLite WAL，`token_hash` 唯一索引）足够；主要风险是内存余量：其他常驻服务占用约 700 MB，其中旧试点/预览服务 `mcc.service`（约 118 MB）、`mcc-phase4.service`（约 123 MB）、`mcc-company-preview-r2.service`（约 99 MB）、`mcc-company-connector-preview.service`（约 94 MB）以及 docker/containerd（约 155 MB）如确认不再使用可释放约 500 MB；否则建议把 VPS 内存升级到 4 GB，并将 `mcc-company-cloud.service` 的 `MemoryMax` 从 384 MB 提到 768 MB–1 GB 以便留出峰值余量。2 个 vCPU 足够；不在这台 VPS 上跑 Muse 模型/浏览器任务。
- **达到 500 账号前要处理的非 VPS 事项**：① 连接器登记/计划任务目前在桌面端逐账号自动化，18 个账号约需十余分钟，500 个账号要改成可并行、可断点续跑的批量流程，并管理登录失效重试；② 本地桌面端 22 个 `persist:muse-*` 分区已占约 500 MB，500 个分区预计约 10+ GB 本地磁盘，且 3D 总景/列表需要分页或分区渲染，避免一次打开过多账号窗口；③ Muse 云端 500 个账号每 5 分钟各跑一次计划任务（约 6000 次/小时）由 Muse 侧承担，需确认 Muse 的并发/配额限制；④ 组织接口增加分页与缓存、定期归档 `office_jobs`/`office_events` 并 `VACUUM`，nginx 访问日志轮转，监控 service RSS 与 WAL 增长；给 500 个计划任务加随机延迟（jitter）避免整点同时轮询。

## 2026-12-28 · 在线状态修复、VPS 旧服务清理与 Muse 计划任务阻塞排查

- **完成者与分工**：DSH（DeepSeek Harness）排查“全员离线”，修改并部署在线窗口判断，清理 VPS 旧试点/预览服务，纠正连接器域名，并通过隔离 Electron + CDP 为 18 个账号配置 Muse 计划任务与处理审批。模型 `deepseek-v4-1-flash-261214` / `high`。
- **在线状态根因与修复**：Muse 10/13 实际 `presence=ready` 且 `last_seen` 每 5 分钟更新，但 `OfficeScheduler` 在线判断使用 `heartbeatMs=45s`，轮询间隔内大部分时间被判为 `offline`。新增独立 `presenceMs=600000`（10 分钟）用于 `available()`、snapshot 状态与目录投影 `memberStatus`；45 秒心跳继续用于连接器 session 归属互斥。单测见 `tests/office-scheduler.test.js`（4 分钟仍在线、超过 10 分钟静默转离线），相关测试 41/41 通过。改动提交 `63c169e`，并已把 `src/office-scheduler.js`、`src/office-directory.js` 同步到 VPS 重启 `mcc-company-cloud`；验证 `/api/campus/org/overview` 的 `online` 从 0 恢复为 2（TechCypress / TechCypress2）。
- **VPS 旧服务清理（未升级内存）**：停止并禁用 `mcc.service`、`mcc-phase4.service`、`mcc-company-preview-r2.service`、`mcc-company-connector-preview.service`；保留 `mcc-company-cloud`（47328）、nginx、docker（`diehao-sync` 容器）与 `sing-box`。内存 used 从 741 MB 降到 533 MB，available 从 1194 MB 升到 1402 MB（约释放 208 MB）。
- **连接器域名纠正**：公网 DNS 只有 `mcc.techcircuit.site → 3.143.5.186`；`company.techcircuit.site` 无 A 记录（`nslookup` 空、fetch ENOTFOUND），而此前 18 个新连接器使用 `company.techcircuit.site`。已用 `https://muse.ai/connect/api-key?service=mcc_office&spec=...` 将 18 个账号的 `custom.mcc-office` 重登记为 `hosts:["mcc.techcircuit.site"]`；`muse7-TechCircuit` 的 Connected 列表确认仍只有一个 `Mcc Office / Custom`（替换而非重复）。`muse17`/`muse18` 首次因页面加载慢失败，重试成功。结果：`local/credentials/reregister-results-20261228.json`。
- **Muse 计划任务**：为 18 个新账号逐个在 Muse 聊天中发送配置指令（读取开源 OpenAPI、验证 self、创建每 5 分钟「MCC Office 任务领取」计划任务、手动空队列 claim 验证）。13 个账号确认完成并在 VPS 上出现 `last_seen`/`cloudConnector`（`muse1-bargaining`、`muse2-slice`、`muse3-rednote`、`muse4-trader`、`muse5-X`、`muse6-douyin`、`muse8-blog`、`muse9-toutiao`、`muse11-TechBalsam`、`muse12`、`muse14-TechBalsam2`、`muse15`、`muse7-TechCircuit`）；结果：`local/credentials/schedule-results-20261228.json`。
- **阻塞与已知问题**：
  - 新账号的 Muse 计划任务每次运行会弹出审批「Allow Muse to share information with mcc.techcircuit.site for Mcc Office Task Claim?」，仅有「Allow once / Deny」；「More allow options」里的「Always allow for this scheduled task」为 `aria-disabled=true`，无法持久授权。批量点击「Allow once」可让当次运行继续（`douyin`、`Muse 12`、`Muse 15`、`rednote`、`TechBalsam`、`toutiao`、`X` 等随后更新了 `last_seen`），但约 10 分钟后再次离线，不能持续。Muse 10/13 的既有计划任务不受此影响（其通过 `credentials.request_api_access` + 安全录入卡建立凭据）。
  - `Muse 16`–`Muse 20` 的 Muse 首页加载约 1 秒后进入 「Something went wrong / Try again」错误页（重载、清 localStorage/indexedDB 后仍复现；接口请求均 200，未捕获到 JS 异常），因此无法在聊天中发送计划任务指令；这 5 个账号连接器域名已纠正，但仍无计划任务、`last_seen` 为空。
  - 结论：当前时点约 10–12/20 个账号在 10 分钟窗口内显示 ready；要“全部稳定在线”，需要改用 Muse 10/13 的 `credentials.request_api_access` + 安全卡凭据流程（或其等价持久授权），并解决 Muse 16–20 的 Muse 页面错误。未改 Muse 账号密码/登录态。
- **桌面端恢复**：自动化实例已停止、临时 userData 副本已删除；桌面端已重新以远程权威模式启动，`47962` Host 正常返回 3 公司 / 20 人（当时 `online=10`）。未推送 GitHub。