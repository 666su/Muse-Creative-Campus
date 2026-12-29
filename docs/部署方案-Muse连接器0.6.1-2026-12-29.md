# Muse 连接器 0.6.1 最小安全部署方案与预检

日期：2026-12-29。执行归属：Codex（远端只读核对、备份、重启、验收）；DSH 未 SSH、未触碰生产、真实账号或现有任务。

## 1. 已定位的资源与未知项

| 项目 | 已确认/位置 | 说明 |
| --- | --- | --- |
| SSH 配置资源 | `C:\Users\48699\.ssh\mcc-config` | 内含 Host 别名 `target`（ProxyJump `jump`）；凭据文件与主机信息请 Codex 直接只读该配置，本文不输出密钥、不复制凭据。 |
| 远端后端 URL | `https://mcc.techcircuit.site` | 来自 `local/remote-campus-env.cmd`；匿名 OpenAPI 已核对为 0.6.0。 |
| 远端 owner 令牌文件 | `local\userdata\muse-creative-campus\remote-owner-token.txt` | 仅位置；DSH 未读取、未输出。部署脚本不需要令牌。 |
| SQLite 路径（已只读核实） | `/var/lib/mcc-company-cloud/data/command-center.db` | 管理员经 SSH 受信任目标直连只读 SQLite 已核实。部署脚本默认值并拒绝其他路径（除非显式 `--allow-custom-db-path`）。 |
| systemd 服务名（已只读核实） | `mcc-company-cloud.service` | Codex 基于本机可信 jump pin 与跳板历史 target pin 验证 SSH 后识别。 |
| 部署目录（已只读核实） | `/opt/mcc-company-cloud` | 四个线上文件（规格、connector、routes、scheduler）SHA-256 与候选 0.6.0 部署基线逐字节相同。 |
| 公开 OpenAPI 路径 | `/mcc-office-connector.openapi.json` | 部署前应为 0.6.0（7 动作），部署后应为 0.6.1（10 动作）。 |

远端只读发现命令（由 Codex 执行，禁止打印环境变量/凭据）：

```bash
# 1) 找到当前正式服务单元（只读）
systemctl list-units --type=service --all --no-pager | grep -i -E 'mcc|company|office|node'
# 2) 对候选单元确认状态、工作目录、启动命令与单元文件
systemctl show <unit> -p LoadState,ActiveState,SubState,WorkingDirectory,ExecStart,FragmentPath --no-pager
systemctl cat <unit>
# 3) 确认公网 vhost 指向该服务/端口（只读，不打印无关配置）
nginx -T 2>/dev/null | grep -n -A30 -B5 'mcc.techcircuit.site'
# 4) 确认部署目录四文件哈希与 0.6.0 基线一致（见交接文档指纹表）
cd <deploy-dir> && sha256sum src/office-cloud-connector.js src/office-routes.js src/office-scheduler.js public/mcc-office-connector.openapi.json
# 5) 确认 SQLite 路径与表存在（只读；不输出成员名/令牌/内容）
ls -l /var/lib/mcc-company-cloud/data/command-center.db
```

服务名、部署目录、SQLite 路径与四文件哈希已核实；Nginx vhost 路径白名单仍待只读确认后再考虑生产。当前生产最新只读聚合为 **5 running / 0 leased / 9 queued**（更早匿名快照 3/0/7）；最早活跃更新时间约 121 分钟前，不能判定已结束。**截至本稿没有备份、停止、重启或换文件，0.6.1 尚未切换。**

## 2. 最小可审核部署脚本

脚本位于候选工作树（未改主项目代码/启动器）：

- `scripts/deploy-office-connector-0.6.1.mjs`
- 预检测试：`tests/deploy-office-connector.test.js`
- 基线/候选文件指纹内嵌在脚本中，拒绝哈希不匹配的现网文件或候选文件。

脚本只做四件事：

1. **只读 preflight**（默认模式）：校验目标 3 个 runtime 文件与 schema 的 LF 归一 SHA-256 等于 0.6.0 基线；校验候选 staging 文件等于 0.6.1 指纹；匿名读取公开 OpenAPI（或 `--public-spec-file`）校验版本、7 个现网动作与哈希；校验 systemd 单元 active 且 WorkingDirectory 与 `--deploy-dir` 一致；只读检查 SQLite 必需表、成员非空、无 `leased`/`running`/`uncertain` 任务（为安全同时拒绝 `uncertain`，因为现有 ACTIVE 语义包含它）。
2. **apply**（需 `--confirm`）：再次只读 preflight → 打开 SQLite 执行 `BEGIN IMMEDIATE` 取得写锁 → 在锁内再次确认无活动任务 → 保持锁的同时 `systemctl stop` 并等待 inactive → 释放锁（检查-停机竞态期间任何 worker 都无法 claim/transition 任务）→ 备份 0.6.0 四文件到备份目录 → `VACUUM INTO` 生成完整事务一致的 DB 备份并 `PRAGMA integrity_check` → 原子替换仅 3 个源码 + 1 个 schema → `node --check` 与 JSON 校验 → `systemctl start` → 等待 active → 校验公开 OpenAPI 0.6.1（10 动作）→ 校验 DB 新增 `read_at` 与两个索引、成员身份摘要不变、既有 job ID 全部仍在、消息数不减少 → 写入 `deployment.json`（不含凭据）。
3. **失败自动恢复**：apply 中途失败时尽力停服务、恢复 0.6.0 四文件并给旧 scheduler 的 `office_manager_messages` INSERT 加显式列名（列名兼容回滚版，保留 `read_at` 与 0.6.1 已接受的新消息）、启动旧服务并校验 0.6.0 规格；若恢复也失败则停服务并报错，留给 Codex 手工处理。
4. **rollback**（需 `--confirm` 与同一 `--backup-dir`）：停止服务前同样锁库检查无活动任务；停止后先把当前 0.6.1 DB 与候选文件另存备份；恢复 0.6.0 四文件。默认 `--rollback-mode compatible`：只把旧 scheduler 的无列名七值 INSERT 改为显式列名（`id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at`），**保留 `read_at` 列与所有新消息**，旧 0.6.0 逻辑即可继续写入；`--rollback-mode restore-backup` 仅在锁内确认备份后没有新消息、新任务状态或已读变化时才允许还原 `command-center.before-0.6.1.sqlite3`，否则以 `new_writes_present` 拒绝（避免吞掉新写入）。启动旧服务并校验公开规格回到 0.6.0（7 动作）。

脚本不执行：SSH、读取/输出令牌、修改 Nginx、修改真实账号/配置、迁移或取消既有排队任务、清理旧 MCC 数据。

### 命令示例（由 Codex 在远端执行）

```bash
# 只读预检（默认 mode）
node scripts/deploy-office-connector-0.6.1.mjs --mode preflight \
  --service mcc-company-cloud.service --deploy-dir /opt/mcc-company-cloud \
  --db-path /var/lib/mcc-company-cloud/data/command-center.db \
  --public-spec-url https://mcc.techcircuit.site/mcc-office-connector.openapi.json

# 仅在作者/Codex 确认空闲且备份目录新建后执行
node scripts/deploy-office-connector-0.6.1.mjs --mode apply --confirm \
  --service mcc-company-cloud.service --deploy-dir /opt/mcc-company-cloud \
  --db-path /var/lib/mcc-company-cloud/data/command-center.db \
  --backup-dir /var/backups/mcc-connector-0.6.1-$(date +%Y%m%d-%H%M%S) \
  --staging-dir <本候选工作树路径>

# 如需回退（默认列名兼容版，保留 read_at 与 0.6.1 已接受的新消息）
node scripts/deploy-office-connector-0.6.1.mjs --mode rollback --confirm \
  --service mcc-company-cloud.service --deploy-dir /opt/mcc-company-cloud \
  --db-path /var/lib/mcc-company-cloud/data/command-center.db \
  --backup-dir <apply 时的备份目录> \
  --staging-dir <本候选工作树路径>

# 仅当确认 0.6.1 未接受任何新写入时，才可用旧 DB 备份还原
node scripts/deploy-office-connector-0.6.1.mjs --mode rollback --confirm \
  --rollback-mode restore-backup \
  --service mcc-company-cloud.service --deploy-dir /opt/mcc-company-cloud \
  --db-path /var/lib/mcc-company-cloud/data/command-center.db \
  --backup-dir <apply 时的备份目录> --staging-dir <本候选工作树路径>
```

### 部署后验证命令（Codex 执行）

```bash
systemctl is-active <unit>
curl -fsS https://mcc.techcircuit.site/mcc-office-connector.openapi.json | node -e \
  "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(j.info.version,Object.keys(j.paths).length)})"
# 预期：0.6.1 10（9 条路径、10 个操作：保留原 7 动作 + 3 个 inbox 动作）
curl -fsS https://mcc.techcircuit.site/api/health
# DB 只读核对（由 Codex 用只读连接/查询，不打印成员名、令牌或消息正文）
# PRAGMA table_info(office_manager_messages) 应包含 read_at；
# PRAGMA integrity_check 应为 ok；
# 既有 queued/在岗成员/任务 ID 计数与部署前快照一致或仅因正常 claim 前进。
```

若 Nginx vhost 使用精确路径白名单，需确认新路径 `/api/office/worker/connector/messages`、`/api/office/worker/connector/messages/{id}/read` 与组织后端 `/api/office/worker/messages*` 已被代理；匿名请求即使返回 401 也不能证明后端路由已注册（根服务在匹配路由前先校验 Worker Token）。如白名单缺失，需按既有部署授权单独增加精确代理并平滑重载，不能假设脚本已修改 Nginx。

## 3. 合成库预检验证（已由 DSH 执行）

`tests/deploy-office-connector.test.js` **5/5 通过**：

1. **空闲分支**：合成 SQLite 仅含 `queued` 任务时 preflight 成功，输出 `queued: 1`、`active: {}`；分别置为 `running`、`leased`、`uncertain` 后 preflight 均非零退出，错误码 `active_tasks`，不停止/修改服务或文件。
2. **列名兼容回滚补丁**：8 列（含 `read_at`）消息表中同时存在旧消息与新 0.6.1 消息并带已读时间；`patchRollbackScheduler` 仅把旧无列名七值 INSERT 替换为显式列名；`read_at` 与两条消息正文/已读时间完整保留，显式列名七值插入成功、无列名七值插入仍按预期失败。
3. **合成 apply + 兼容回滚全流程**：使用基线 0.6.0 文件 fixture、合成 DB 与 fake systemd 控制器；apply 后公开规格为 0.6.1、DB 新增 `read_at` 与索引；模拟 0.6.1 接受新消息并标已读；默认兼容回滚后公开规格回到 0.6.0（7 动作）、`read_at` 与新消息/已读时间保留、旧 scheduler 使用显式列名插入成功、fake 服务 active。
4. **`restore-backup` 无新写入分支**：apply 后未发生新写入时，`--rollback-mode restore-backup` 成功还原 0.6.0 DB 备份（7 列）与规格。
5. **`restore-backup` 有新写入分支**：apply 后模拟 0.6.1 接受新消息，`restore-backup` 在停服务前以 `new_writes_present` 拒绝；公开规格仍为 0.6.1、服务仍 active、新消息仍在。

相关候选测试回归：`tests/office-scheduler.test.js` **33/33**、组织/目录/跨组织会议/merge **19/19**、园区后端 4 套件 **9/9**（合计 **61/61**，与上一轮一致；本轮新增部署脚本与测试未改 runtime）。

## 4. 执行边界与恢复要点

- 授权条件：仅在确认正式后端当前无 `running`/`leased` 任务后，Codex 才执行 apply；脚本同时拒绝 `uncertain`。
- 只换四文件：`src/office-cloud-connector.js`、`src/office-routes.js`、`src/office-scheduler.js`、`public/mcc-office-connector.openapi.json`。不换 `campus/backend`、不换启动器、不换桌面端、不修改 Nginx（除非 Codex 单独确认/授权白名单）。
- 完整 DB 事务备份用 `VACUUM INTO` 生成；队列、全部成员身份、任务与消息均包含。备份文件与 `deployment.json` 仅留在备份目录，不写入日志/聊天。
- 恢复时**不要用旧 DB 备份覆盖当前库**，否则会吞掉 0.6.1 上线后已接受的新消息/新任务。默认兼容回滚保留 `read_at` 与所有新消息；只有确认未重新开放写入时，`restore-backup` 才允许还原 `command-center.before-0.6.1.sqlite3`。
- 现场已排队的催问仍是 queued 任务，不自动迁移为 inbox、不自动取消；只有升级后新调用 `sendOfficeMessage` 才进入 inbox。
- 旧 Muse 连接器需重新导入/刷新 OpenAPI；已有运行中上下文需主动调用 `readOfficeMessages`/`markOfficeMessageRead`/`sendOfficeMessage`；服务端不推送、不强插入。
- DSH 未 SSH、未读取真实账号凭据、未执行任何远端命令、未改生产或主工作树/启动器。
