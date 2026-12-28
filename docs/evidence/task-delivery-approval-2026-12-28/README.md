# 任务交付两段式审批（A task needs review → Needs review）自动批准

- 日期：2026-12-28
- 实现与自测：DSH（DeepSeek Harness，`deepseek-v4-1-flash-261214`）
- 状态：DSH 完成实现和本地模拟自测。Codex 独立复跑隔离 Electron 测试，23/23 项通过。真实 muse.ai 页面尚未实测。
- 证据摘要已追加至 [`docs/codex-evidence.md`](../../codex-evidence.md)。

## 用户可见变化

1. 页面出现两段式「A task needs review / Review」时，独立审批模块会先点一次 Review 打开详情并识别卡片内容；未匹配规则的卡片进入现有「待处理」页（标题为「任务交付待核对：<任务名>」）和设置窗口的待核对列表，不会盲点 Allow。
2. 在设置窗口按「账号 + 计划任务名」记住规则后，同一任务再次交付无需逐单确认；只有同时满足以下条件才会自动点该卡片自己的 Allow：
   - 卡片问题明确是上传文件并创建公开链接，且计划任务名与详情中的 `scheduled task` / `计划任务` 一致；
   - 文件名为 `.zip`（单个文件）；
   - 公开范围为 `Anyone with the link can access this file` 或对应中文；
   - 有效期明确且不超过 48 小时；
   - 规则绑定当前 Muse 账号（规则不会跨账号生效）；
   - 卡片不含财务、付款、账号权限、密码/令牌/凭据、删除等敏感请求。
3. 旧版「Muse 网页自动授权」开关保留：它仍会点击 Needs review 区域之外的通用 Allow 提示；但会跳过整个 Needs review 区域（含未授权、敏感、未知文件等不匹配规则的卡片）。因此「全局开关开 + 该任务未授权」时 Allow 点击数为 0。
4. 云朵只读 observer / 隐藏后台窗口通过显式 `--muse-readonly-observer` / `--muse-hidden-background` 参数、`--muse-task-approval=0`、`--muse-auto-approve=0` 以及主进程 webContents 白名单四重条件拒绝自动审批；独立 preload 也直接早退。

## 改动文件

新增（独立审批模块与测试）：

- `desktop/task-delivery-approval.mjs`：按账号存储的规则库、元数据-only 审批报告、主进程 IPC（规则读取/新增/删除、待核对状态、决策记录）；校验 webContents→账号映射、设置窗口信任来源和允许审批的 webContents 白名单。
- `desktop/preload-task-approval.cjs`：独立页面预加载脚本（按 session 注册），负责 Review 触发、卡片解析、账号规则匹配、一次性 Allow 点击与元数据上报；观察者/隐藏后台参数直接早退。
- `desktop/tests/task-delivery-approval.test.mjs`：规则隔离、报告脱敏、主进程权限、观察者拒绝、中文可见性回归、旧 preload 跳过区域、接线静态/单元测试。
- `desktop/tests/task-delivery-approval-e2e.mjs`：真实 Electron + 本地 mock 页面端到端测试（隔离临时 userData、合成账号、本地 HTTP mock）。

最小 hook / 界面：

- `desktop/main.mjs`：导入并注册独立审批模块；在账号 session 上 `registerPreloadScript` 注册独立 preload；`cloudPreloadArgs` 增加 `--muse-task-approval` 与 observer/hidden 参数；仅普通可见账号窗口及其弹窗加入允许审批白名单；新增 `sendToAccountWebContents` 规则广播和 `isTrustedSettingsSender`；删除账号时清理规则。
- `desktop/preload-cloud.cjs`：旧全局 Allow 点击器新增 `isTaskReviewRegion` 并在 `findApproveButton` 中跳过；旧 tick 在 observer/hidden 参数下早退；待处理提示收集跳过已自动批准的卡片，并为未匹配任务卡片提供可读标题。
- `desktop/preload-settings.cjs`、`desktop/settings.html`、`desktop/settings.js`：设置窗口新增任务交付审批区域（待核对卡片、已记住规则、最近元数据记录；「记住并允许此任务」「移除规则」按钮），并更新旧自动授权说明。

未改动：本机正式 `desktop-settings.json`、现有代理/时区配置、真实账号数据、`local/` 运行副本；未调用任何真实账号上传或发布文件。

## 实际验证

1. 语法检查（全部通过）：
   - `node --check desktop/task-delivery-approval.mjs desktop/preload-task-approval.cjs desktop/preload-cloud.cjs desktop/main.mjs desktop/settings.js desktop/preload-settings.cjs`
2. 单元/静态测试：
   - `node --test desktop/tests/task-delivery-approval.test.mjs` → **6/6 通过**
   - `node --test desktop/tests/*.test.mjs` → **48/48 通过**（含既有 `muse-auto-approve`、`muse-prompts`、cloud-assistant、tray 等测试）
3. 真实 Electron 本地 mock E2E（`node desktop/tests/task-delivery-approval-e2e.mjs`）→ **23/23 通过**，覆盖：
   - 全局自动授权开 + 任务未授权：Review 打开 1 次，Allow 0 次（旧全局点击被阻止）；
   - 未匹配卡片同时出现在现有待处理机制（`prompts:list`）和设置窗口待核对列表；
   - 通过设置 UI 记住账号 A + 任务规则后，当前卡片自动点 Allow 1 次；
   - 同任务二次交付无需手点自动通过；
   - 中文两段式卡片（中文按钮/标签/有效期）规则匹配后自动通过；
   - 非匹配任务、非 ZIP 文件、72 小时有效期、英文/中文受限可见性、财务请求均 0 次 Allow；
   - 全局开关关时通用 Allow 0 次；全局开关开时 Needs review 之外的通用 Allow 仍按旧流程点击 1 次（兼容性）；
   - 账号隔离：账号 A 的规则不会自动批准账号 B（B 的 Review 打开、Allow 0）；
   - 报告文件仅含任务名/文件类型/公开范围/有效期/决策/原因等元数据，不含文件名、公开链接、`Jason` 或页面内容；
   - 规则文件仅绑定账号 A；合成账号保持 direct 网络与原始时区。
4. 测试安全边界：E2E 使用 `os.tmpdir()` 下隔离 userData、合成账号、本地 `127.0.0.1` mock 页面；未使用真实 Muse 账号、未上传/发布任何文件。

## 已知限制 / 未验证

- 真实 `muse.ai` 页面 DOM 与文案尚未实测；当前解析基于可见文本结构（英文/中文）。若真实页面的标签、按钮文案或层级不同，卡片会保守地留在待核对列表而不会自动批准。
- Review 触发依赖「A task needs review / 任务需要审核」等横幅文案和 `Review / 审核 / 查看` 按钮文案；文案不同可能不会自动打开详情（可手动打开后仍会识别卡片，或按实际 DOM 再补充）。
- 任务名匹配做 NFKC、空白归一和大小写不敏感比较；仅大小写不同的任务名会共享同一条规则。
- 旧版全局自动授权在 Needs review 区域之外仍按原有宽泛逻辑工作；本次只保证 Needs review 区域被整体跳过。
- 观察者/隐藏后台路径由参数、主进程白名单和独立 preload 早退共同拒绝；`cloud-assistant` 的隐藏只读窗口单元测试已覆盖其 `show:false`、禁用审批参数与销毁流程，但未做隐藏窗口内审批卡片的完整 E2E 点击观测。
