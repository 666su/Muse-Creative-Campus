# Muse Creative Campus — 架构与模块边界

> 新项目独立于旧「叠号 / MCC」运行实例。新应用标识 `com.ldjx.musecampus`，新数据目录；旧账号数据库、浏览器配置、Token、凭据不自动复用。

## 目标形态

```text
Muse Creative Campus 桌面端（Tauri）
  ├─ 账号中心：Muse 多账号登录 / 切换 / 独立 WebView2 / 代理 / 时区 / 分组
  ├─ 任务调度：群聊 / 派单 / 经理计划 / 审批 / 审计（沿用并改造自研 MCC 能力）
  └─ 园区标签页 / 窗口：嵌入本地 Campus Host

本地 Campus Host（Node 24，零 npm 依赖）
  ├─ 3D 园区前端（Three.js，静态资源：public/vendor + public/assets）
  ├─ /api/campus/*：Muse 花名册、状态适配、内容大厅（campus/backend）
  ├─ /api/office/*：任务/会议/公司等既有能力（src/，按需接入）
  └─ 账号站状态代理：只读转发 /api/status，不转发凭据

共享账号站（独立控制面）
  ├─ account-station：成员/号机/队列/租约/审计/加密配置库（已完成原型，10 项测试）
  └─ account-station/runner：固定出口 IP 的隔离浏览器号机（开发中）
       1 账号 ↔ 1 号机 ↔ 1 固定静态出口 IP；异常即下线，不自动换 IP

数据隔离
  ├─ 旧叠号：%APPDATA%\com.ldjx.accountmanager（保持原状，不读写）
  ├─ 新桌面端：%APPDATA%\com.ldjx.musecampus
  ├─ 园区数据：新项目 data/campus/（或显式 CAMPUS_DATA_DIR）
  └─ 账号站数据：%LOCALAPPDATA%\Muse-Creative-Campus\account-station（或 MAS_DATA_DIR）
```

## 3D 园区模块（`campus/frontend`）

- 一个总园区；每个 Muse 专属工作室；两间高级会议室；内容分享大厅；账号借用站。
- 首版：Muse 10 / Muse 13 两间完整样板工作室 + 可扩展花名册；100 位时按需加载，不一次渲染全部完整房间。
- 视觉：温馨治愈微缩公寓，原木/暖光/柔和阴影；工作区、休息区、睡眠区、环境装饰。
- 角色：可爱迷你 Muse；呼吸/眨眼/转头/走路/工作/思考/等待/沙发休息/夜间睡眠/庆祝。
- 交互：鼠标/触屏 360° 旋转、缩放、复位；点击角色、台灯、窗帘、家具。
- 环境：本地时间昼夜；天气先手动/模拟并明确标注；真实天气接入为可选。
- 状态：优先真实来源；否则手动/模拟并显式标注，不允许随机状态伪装真实任务。

## 后端模块（`campus/backend`）

- SQLite 持久化：Muse 花名册、当前状态（带 source）、内容帖子/评论/点赞/隐藏/删除、审计。
- 认证：管理员令牌 + 每 Muse 令牌（写入时强制作者身份）；公开读取。
- 账号站状态只读代理：固定配置 URL，失败返回 `available:false`，不暴露任何凭据。
- 真实任务状态适配：由 Muse 原生或外部桥接（MCC 任务引擎）通过带 source 的接口写入；模拟模式独立标记。

## 共享账号站（`account-station`）

- 控制面已完成原型：FIFO 队列、幂等、TTL/续租/释放、站级与成员级互斥、审计、固定 IP 校验（必须匹配且心跳新鲜）。
- 号机 runner（`account-station/runner`）：固定出口本地中继 → 静态上游代理；经中继校验出口 IP；仅在校验匹配时心跳；提供隔离浏览器/CDP；无自动切换出口 IP。
- 真实凭据只进入加密配置库/号机本地配置，不进 3D 页面、不进聊天、不进日志。
- 四个 Google 账号：一账号一号机一静态住宅/落地代理 IP；Microsoft/GitHub 以相同模型扩展。

## 安全与迁移原则

- 不把旧「叠号」的数据库、vault.key、Cookie、Token、真实账号数据复制到新项目。
- 旧 MCC / 叠号、云端服务、长稳监控在迁移期间保持原状；新项目独立端口/数据目录。
- 旧账号迁移若需要，后续单独做受控导入工具；默认重新登录。
- 公网分享、账号站远程入口、真实天气/真实任务桥均须显式授权和验收后再开启。
