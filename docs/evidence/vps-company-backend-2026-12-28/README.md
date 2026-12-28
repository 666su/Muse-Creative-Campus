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
