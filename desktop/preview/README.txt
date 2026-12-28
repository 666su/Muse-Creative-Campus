Muse Creative Campus 隔离预览（合成账号 + 本机模拟云端/代理）

启动：双击本目录的 launch-preview.cmd（或执行：node launch-preview.mjs）
重置合成账号：node launch-preview.mjs --reset

- 正常 Electron 窗口启动，不使用、不依赖远程调试端口。
- 使用本目录内的 app/ 与 electron-dist/ 副本，不触碰已安装版。
- 隔离数据目录：本目录下 userdata/（通过 MUSE_CAMPUS_DESKTOP_USERDATA 指定）。
- 云端窗口加载本机模拟页面 http://127.0.0.1:47872/cloud，不连接真实 muse.ai。
- 固定节点使用本机模拟代理 http://127.0.0.1:47871；账号 A 经代理，账号 B 直连。
- 「测试连接」使用本机模拟 IP 回显 http://127.0.0.1:47873/ip（合成出口 IP 203.0.113.77）；不访问外部 ipify，也不会自动发请求。
- 仅含合成账号与旧格式合成记录；不读写真实 Muse 账号/登录/Cookie，不触碰旧叠号数据。

实走步骤：
1. 主窗口（3D 园区）顶栏点「账号管理」（或按 Ctrl+2）。
2. 在账号卡片点「节点与浏览器环境」查看/编辑节点、时区、语言、显示尺寸。
3. 在固定节点区「粘贴节点地址」可粘贴 `http://127.0.0.1:47871`、`127.0.0.1:47871:demo-user:demo-pass` 或 `demo-user:demo-pass@127.0.0.1:47871`，无协议格式（含裸地址）后手动选择协议，再点「测试连接」查看合成出口 IP 与延迟；粘贴/测试不点保存不会改动已保存设置。
4. 点「打开云端对话页」比较合成账号 A（经模拟代理、Asia/Tokyo、ja-JP）与 B（直连、America/New_York、en-US、1920×1080）。
5. 如端口 47871/47872/47873 被占用，可用环境变量 MUSE_PREVIEW_PROXY_PORT / MUSE_PREVIEW_TARGET_PORT / MUSE_PREVIEW_ECHO_PORT 指定空闲端口（并删除 userdata/accounts.json 或配合 --reset 重新生成账号绑定）。
