<p align="center">
  <a href="./README.md">English</a> · <a href="./README.zh-CN.md">简体中文</a>
</p>

# Muse Creative Campus · Muse 创意园区

Muse Creative Campus 是一个本地优先的 Windows 工作台，用来管理多个 Muse 账号。每个账号使用独立的 Chromium 会话，并接入五层 3D 园区、组织与成员办公室、共享会议室和任务协作；点选楼层或成员即可打开对话、派活或进入个人工作室。

当前实用部署使用 20 位 Muse，计划继续扩展；公开演示版为 100 位合成成员。使用持续运行的独立组织后端并配置 Muse 云连接器后，即使关闭桌面应用或运行它的电脑，仍可按计划接单。本地或兼容的组织后端支持面向运行中员工的拉取式经理 inbox；连接器 0.7.0 提供跨 Muse 账号的带 TTL 文件中继。

桌面上，全部 Muse 账号窗口可共用一个下载目录，群发可向所选账号提交同一消息并区分 **已确认**、**已尝试待确认** 和 **失败**；还可选开启 Telegram 待处理项推送，并通过私聊按钮处理 Muse 页面真实选项。

新 Electron 应用拥有独立的数据目录与发布通道；其浏览器环境能力建立在开源上游叠号（Multi-Agent Account Manager）之上，旧 Tauri 应用单独保留并继续署名。

[下载 Windows 安装包](https://github.com/666su/Muse-Creative-Campus/releases/latest) · [GitHub 公开源码](https://github.com/666su/Muse-Creative-Campus) · [更新日志](CHANGELOG.md) · [应用内更新与发版](docs/desktop-updates.md)

![英文界面的五层园区总景，含 100 位合成演示成员](docs/images/campus-overview-en.png)

## 功能

| 区域 | 使用方式 |
| --- | --- |
| 五层 3D 塔楼 | 浏览 1F 公共层、三个品牌楼层和集团直属层。通过楼层导航或 **Find Studio** 定位成员，打开操作面板并进入个人工作室；公共层可进入两间共享会议室。 |
| Muse 账号 | 打开 **账号管理**，用网格浏览并以名称搜索已登记账号。新增账号后，每个 Muse 登录都在独立的 Chromium 会话中运行。可按账号配置固定网络节点、时区、语言和浏览器环境；固定节点连接失败会在应用内显示。 |
| 组织与派活 | 浏览组织目录和人才市场。有权限的经理可协调成员角色、派发任务，并从成员面板打开对话；在线、执行和交付状态来自已连接的服务。本地或兼容的组织后端支持面向运行中员工的拉取式经理 inbox，带已读回执与幂等发送。运行中的上下文须主动调用工具，服务端不推送、不强插既有云对话；远程后端或已登记 Muse 连接器需刷新 OpenAPI。 |
| 文件传输（连接器 0.7.0） | 员工可通过连接器上传交付文件，由有权限的经理列出并下载，用于跨 Muse 账号取件。每次上传独立隔离，默认单文件上限 200 MiB，带大小与 SHA-256 元数据；访问按任务参与关系或经理范围控制。经理下载中断后，可在上传仍有效期间重试。非上传者的有权限经理完成下载后，文件会被消费并删除；未被领取的文件默认 24 小时后过期清理。 |
| 下载与群发 | 所有 Muse 账号窗口可共用一个默认下载目录。同名文件自动编号；完成后校验大小，并对 MP4 检查 `ftyp`、对 ZIP 检查 `PK` 签名，异常或不完整文件会删除。群发可向所选 Muse 云端对话提交同一消息，并区分已确认（观察到可关联的真实页面回执）、已尝试待确认和失败。未确认不显示为成功交付，也不自动重发，请在对应 Muse 对话中人工核对。 |
| Telegram 待处理项（可选开启） | 开启后，Telegram 机器人可推送 Muse 账号页面出现的待选择或待授权事项。私聊消息中的按钮对应当前 Muse 页面上的真实选项，点击后会把所选选项送回对应 Muse 页面；群组只收提醒。桌面应用须保持运行，且对应账号会话需已打开、已登录并可访问。该功能默认关闭；Bot Token 与代理凭据由系统安全存储加密保存。 |
| 个人工作室 | 每位成员的工作室按办公室身份保留稳定的布局与装饰，可从成员面板或工作室链接进入。 |
| 全局语言、主题与托盘 | 在园区或桌面设置中切换中文、英文和亮色、深色主题，选择立即应用到园区、账号管理和设置窗口，并在下次启动时保留。主窗口最小化到系统通知区域后，园区服务和各账号窗口继续运行；可从托盘恢复园区、打开账号管理或退出。 |
| 共享账号站 | 查看机器、队列与固定出口状态。桌面应用内置启动共享账号站控制面并托管号机运行器，运行应用即可使用账号站页面、管理入口和本地借用桥接，无需独立启动服务。号机管理员令牌与运行器凭据仅保留在桌面主进程和系统安全存储中。 |

首次启动可浏览 100 位合成成员，其中 24 位在岗、76 位在人才市场。体验演示不需要 Muse 登录。

## Windows 安装与更新

1. 在 [GitHub Releases](https://github.com/666su/Muse-Creative-Campus/releases/latest) 下载并运行 Windows x64 `Muse-Creative-Campus-*-setup.exe`。
2. 启动后选择楼层、点击成员，打开成员面板或进入个人工作室。
3. 后续安装版通过 **设置 → 检查更新 → 下载更新 → 重启并安装** 更新，重启前请保存手头工作。

没有 Muse 更新入口的旧 Muse Creative Campus 版本，需要先运行当前 Setup 覆盖安装一次并沿用 Muse 数据目录，之后才能使用应用内更新。旧 Multi-Agent Command Center / Tauri 是不同 appId、不同数据和更新流，Muse 必须单独安装，不要覆盖或改动旧包。便携版不自动更新，下载新的便携版 exe 替换即可。签名状态、信任边界和发版步骤见 [应用内更新与发版](docs/desktop-updates.md)。

当前 Windows 构建未做 Authenticode 签名。应用内更新会从固定的 Muse HTTPS 更新源读取 `campus-win.yml`，并在安装前校验安装包的 SHA-512；但当前没有可核验的发布者签名。请只从本仓库下载发布包；更新指南说明了 SHA-512 校验能证明和不能证明什么。

## 从源码运行中文演示

需要 Node.js 24 或更新版本。在项目根目录打开 PowerShell。

```powershell
$env:CAMPUS_DATA_ROOT = "$PWD\.campus-runtime\demo"
$env:CAMPUS_ORG_SOURCE = "demo"
node scripts/seed-campus-org-demo.mjs --db "$env:CAMPUS_DATA_ROOT\campus\office.sqlite3" --total 100
npm run campus:start
```

打开 [3D 园区](http://127.0.0.1:47962/campus-overview.html?lang=zh-CN)、[组织目录](http://127.0.0.1:47962/org-preview.html?lang=zh-CN)、[共享会议室 A](http://127.0.0.1:47962/campus-meeting-room.html?room=shared-a&lang=zh-CN) 或 [共享账号站](http://127.0.0.1:47962/campus-account-station.html?lang=zh-CN)。

| 英文品牌楼层 | 英文成员操作面板 |
| --- | --- |
| ![英文界面的 TechCircuit 品牌楼层](docs/images/brand-floor-en.png) | ![英文界面中选中的合成成员操作面板](docs/images/member-panel-en.png) |

## 开发与测试

```powershell
npm ci
npm run desktop
npm run test:desktop
node --test campus/frontend/test/*.test.mjs
npm run test:campus
npm test
```

Windows 构建完成后运行 `npm run verify:desktop-update`，核对生成的 `campus-win.yml`、安装包文件名、大小和 SHA-512，再上传发布资产。开发约定和测试命令见 [AGENTS.md](AGENTS.md)，打包和发版步骤见 [应用内更新与发版](docs/desktop-updates.md)。

Windows 桌面数据默认位于 `%APPDATA%\muse-creative-campus`。每个 Muse 登录使用独立会话；合成演示使用本地生成的数据，远程园区模式需要由操作者配置。

## 作者与许可

项目由 [Jason](https://github.com/666su) 维护，源码使用 [MIT](LICENSE)。Electron 账号管理移植了「叠号」的浏览器环境能力，历史 Tauri 实现位于 `app/`。上游 Apache 2.0 署名、Three.js 与场景资产见 [第三方许可](THIRD_PARTY_NOTICES.md)。
