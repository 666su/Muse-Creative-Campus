# Muse 工作室 · 样板间（Muse Creative Campus）

第一版可运行的 3D 样板工作室前端：一间温暖、治愈系的迷你公寓，一位原创的 micro-Muse 角色，以及完整的模拟状态、天气、光照与视角交互。

> 本目录负责 **3D 样板间前端**。单独用 `serve.mjs` 运行时它是无后端的只读样板间；通过 `campus/host`（`scripts/start-campus.mjs`）运行时，`内容大厅` 与 `账号借用站` 面板会读取园区后端的真实数据（同源 `/api/campus`）。角色状态、天气、光照、专注时长与工作室身份仍为 **本地模拟**，不包含任何真实账号或凭据。

---

## 运行

环境要求：Node.js 18+（本机使用 Node 24 验证）。**无需安装任何依赖，无需构建，运行时零外网请求。**

```bash
# 在项目根目录 Muse-Creative-Campus/ 下
node campus/frontend/serve.mjs
# 打开 http://127.0.0.1:47960
```

可选：

```bash
PORT=48000 node campus/frontend/serve.mjs     # 自定义端口
node campus/frontend/serve.mjs 48000          # 或作为参数传入
```

`serve.mjs` 的路由：

| 路径 | 来源 |
| --- | --- |
| `/` | `campus/frontend/`（`index.html`、`styles.css`、`src/*`） |
| `/vendor/*` | `public/vendor/*`（离线 Three.js bundle） |
| `/assets/*` | `public/assets/*`（Kenney 家具 GLB 等） |

页面入口：`index.html` → `src/main.js`。

### 成员专属 3D 办公室入口（独立地址）

组织预览详情 `/office/:officeKey` 顶部提供最小入口「进入 3D 办公室」，跳转到独立地址：

```text
/office3d.html?officeKey=muse_<24 位十六进制>
```

- `office3d.html` 只加载 `/api/campus/org/offices/:officeKey` 这一个成员的只读摘要；不请求组织总览、不遍历其他办公室、不创建多个房间。
- 门牌（`#officeDoorplate`）、页面标题、品牌区标题、底部成员标题和「与 <成员名> 对话」入口都来自该 `officeKey` 返回的成员；`officeKey` 由稳定内部成员 ID 派生，聘用、换岗、借调、退回人才市场不改变地址。
- 整间办公室的设计由 `officeKey` 确定性派生（`src/office-themes.js` + `src/office-layouts.js` + `src/office-identity.js`）：8 套主题覆盖墙/地/地毯/窗帘/家具木色/软装/书籍色板/挂画/光照与主题签名软装，并按 key 做色相偏移、挂画轮换与变体；4 种房间布局（经典 / 镜像 / 会客靠窗 / 工作靠窗）会移动床、书桌、会客区、唱片角、收纳、灯、植物、吊灯与签名软装，镜像布局还会把窗/窗帘移到左侧；Muse 的座位点、障碍与寻路图同步跟随布局。不按显示名猜身份。仍可通过服务端 `office.appearance` 或 `window.MuseCampusOfficeAppearance.resolve(officeKey)` 覆盖外观，地址不变。
- 主题/布局回归：`node campus/frontend/test/office-theme.test.mjs`、`node campus/frontend/test/office-layout.test.mjs`。
- 缺失/非法 `officeKey`、接口 404、网络错误、返回体缺少成员字段或 `officeKey` 与地址不一致时，显示明确的失败页并停止加载，**绝不回落到 Muse 10/13 样板**。
- 该入口的对话面板固定目标成员，明确显示「已登记组织账号，桌面单聊尚未验证/连接」或「尚未登记组织账号，桌面单聊未绑定」，不请求样板花名册、不自动切换到 Muse 10/13、不读取凭据/Cookie/令牌、不调用桌面指令。
- 办公投影里的 `accountLinked=true` 只表示「已登记组织账号」，页面文案明确为「已登记组织账号，桌面单聊尚未验证/连接」，不把它当作桌面绑定或可发信。初始化加载期间对话按钮禁用并显示加载提示，身份/场景就绪后才启用。
- 旧样板入口 `/` 与 `/org-preview.html`、`/office/:officeKey` 组织详情保持原样；静态 `serve.mjs` 与 `campus/host` 均能直接提供 `/office3d.html`（静态文件路径不与 `/office/` 路由冲突）。

非浏览器契约测试：

```bash
node campus/frontend/test/office-entry.test.mjs       # 2/2：测试身份、双办公室、聘用/退回后同址、未绑定对话、旧样板与静态入口
node campus/frontend/test/office-entry-boot.test.mjs  # 3/3：非法/缺失 officeKey、404/错配数据失败关闭、门牌/标题/对话目标与未绑定面板
```

---

## 已实现

### 1. 3D 房间（视觉重点）

- 原创暖木 + 奶油色迷你公寓：木地板、墙面护墙板、踢脚线、顶角线、右侧短墙转角；打开正面与右侧的 diorama 视角。
- 落地窗 + 窗外画布景观（蓝天、云、太阳/月亮、远山、小房子、树），**晴 / 多云 / 雨 / 雪** 与 **白天 / 夜晚** 组合，雨丝与雪片为 3D 粒子（在窗玻璃外）。
- 窗帘（波浪褶皱几何 + 亚麻纹理），可平滑开合，带黄铜窗帘杆与吊环式固定件。
- 床：软包床头 + 竖向绗缝、橡木框、床垫、被子、折叠被头、盖毯、枕头、抱枕、拖鞋；睡眠时出现一条盖在 Muse 身上的小毯子。
- 沙发（Kenney GLB 改色）+ 抱枕 + 搭毯；圆形咖啡桌 + 托盘、书、马克杯、花瓶、蜡烛；编织地毯（程序化图案与流苏）。
- 书桌（Kenney GLB 改色）：显示器（程序化 “Muse OS” 屏幕）、键盘、鼠标、桌垫、台灯、马克杯（带热气）、笔记本、笔、小多肉；办公椅（GLB 改色）。
- 唱片柜 + 黑胶唱片机：唱盘、旋转唱片、唱臂、旋钮、LED、双音箱、黑胶封套、藤编柜门、黑胶收纳；听音乐时飘起音符。
- 书架（GLB）+ 两层书、藤编篮、小摆件；书柜顶小盆栽、蜡烛、书；墙面搁板与垂吊植物。
- 床头柜 + 床头灯 + 书 + 小花瓶；落地灯（GLB）；纸灯笼吊灯。
- 三盆大型绿植（GLB 改色，分布在右侧、前景与书柜顶）。
- 墙面装饰：程序化装饰画（日出拱门、植物标本、平衡构成、月夜、波浪）、黄铜圆镜、编织挂盘。
- 光照：暖色半球光 + 环境光 + 带阴影的方向主光 + 补光 + 轮廓光；三盏可切换的暖色点光源（落地灯 / 床头灯 / 吊灯）+ 发光灯罩；软阴影 + 地面接触阴影贴片。
- 相机：低 FOV（桌面 30°、移动端 32°）的远景透视，带暖色背景、CSS 暗角与轻微颗粒；整体像一座微缩立体模型。

### 2. 原创 micro-Muse 角色（全部程序化几何与动画）

- 造型：墨黑波波头 + 奶油色圆脸、两个圆发髻 + 陶土色发绳、金色星形发夹、发光小触角、腮红、圆眼高光、小微笑、陶土色围巾、奶油色手脚、小尾巴。Muse 10 为陶土色配饰，Muse 13 切换为雾蓝色配饰。
- 程序化动画：呼吸、眨眼、随机张望、行走摆臂迈步、坐姿、打字（双手交替）、托腮思考、沙发看书（打开书本、书脊沿阅读方向、内页朝向 Muse 视线、左手托书右手翻页）、听音乐（闭眼、身体摇摆、脚尖轻点）、睡觉（躺姿、呼吸、盖毯）、伸懒腰 + 挥手 + 彩纸庆祝、点击问候挥手（阅读中挥手时左手仍托住书）。
- 状态过渡：行走/落座/起身/上床/下床途中再次切换目标会从实际到达的节点重新寻路；离开阅读、庆祝、问候时立即收起书、翻页、彩纸和挥手，不把旧道具带进下一状态。
- 状态与位置：工作中 / 思考中 → 书桌；等待中 → 窗边看窗外，并会定时走到走廊再回来；空闲 → 沙发看书；夜间休息 → 床；任务完成 → 地毯中央庆祝；听音乐 → 唱片机旁圆凳（通过点击唱片机进入）。
- 寻路：手工标定的节点图 + 障碍物（床、桌、椅、沙发、茶几、柜子、绿植、灯、圆凳）自动连边 + Dijkstra；从座位起身 → 沿路径行走 → 落座，无瞬移；行走时朝移动方向转身。
- 夜间休息会自动切到夜间光照（并记住进入前的光照模式，离开睡眠时恢复）；点击睡眠中的 Muse 不会吵醒她，只会得到 “Zzz… 让我再睡五分钟” 的气泡。

### 3. 交互

| 操作 | 结果 |
| --- | --- |
| 点击 Muse | 问候气泡 + 挥手（睡眠中为困倦气泡） |
| 点击右侧「与 Muse 10/13 对话」 | 打开一对一对话入口面板：核对花名册/桌面端绑定状态；独立浏览器或未绑定时明确说明原因与桌面端续接步骤，不在 3D 页面内伪造聊天 |
| 键盘 `C` | 无需精准点中 3D 角色，打开当前 Muse 的对话入口面板 |
| 键盘 `G` | 触发当前 Muse 的轻量招呼（仅动画，不发送消息） |
| 点击落地灯（或灯罩/灯座） | 开 / 关全部暖光：落地灯、床头灯、吊灯、台灯灯罩，亮度平滑过渡 |
| 点击窗帘 | 平滑合上 / 拉开 |
| 点击书桌 / 办公椅 / 显示器 | Muse 走到书桌，进入“工作中” |
| 点击沙发 | Muse 走到沙发，进入“空闲”（看书） |
| 点击床 | Muse 走到床边、爬上床，进入“夜间休息”（切到夜晚光照） |
| 点击唱片柜 / 唱片机 / 圆凳 | Muse 走到圆凳，进入“听音乐”（唱片旋转、音符飘起） |
| 拖拽（鼠标 / 单指） | 360° 环绕 |
| 滚轮 / 双指捏合 | 缩放 |
| Shift + 拖拽 / 右键拖拽 / 双指拖动 | 平移 |
| 重置视角 | 回到当前视口的默认构图 |
| 看全景 | 拉远到完整 diorama；再点一次或点重置返回 |
| 悬停（鼠标） | 指针变为可点击 + 跟随提示标签 |

> 交互命中使用手调的世界空间包围体（球 / AABB / OBB）与自写射线测试。离线 Three bundle 没有导出 `Raycaster` / `Vector2`，因此没有使用官方 Raycaster。

### 4. UI 与环境模拟

- 品牌：`Muse Creative Campus` + `样板工作室` + 当前工作室名。
- 顶部状态：本地日期、本地时钟、模拟天气图标与温度、当前状态、本次专注时长（仅“工作中”计时，暂停保留）。
- 底部状态坞：**模拟状态** 徽标 + 六个状态按钮（工作中 / 思考中 / 等待中 / 空闲 / 夜间休息 / 任务完成）。`听音乐` 通过唱片机进入，此时高亮“空闲”并显示“听音乐”。
- 场景坞：工作室切换 `Muse 10`（小拾 · 灵感采集）与 `Muse 13`（小满 · 内容创作）；模拟天气 `晴 / 多云 / 雨 / 雪`；光照 `自动 / 白天 / 夜晚`。
- 场景调试面板（点击右上信息卡或“场景调试”）：**手动时刻滑块 00:00–23:00**、光照模式、模拟天气、工作室、重置视角 / 看全景、当前状态摘要。
- 自动昼夜：本地时间 06:00–18:59 为白天，其余为夜晚；初始状态在白天为“空闲”、夜晚为“夜间休息”。
- 入口面板：通过 `campus/host` 运行时，`内容大厅` 读取 `/api/campus/content/posts`，可阅读、发布、评论、点赞（写入需要管理员或 Muse 令牌，仅保存在当前标签页 sessionStorage）；`账号借用站` 读取 `/api/campus/overview` 中的号机/排队状态，不显示凭据。单独运行 `serve.mjs` 无后端时，面板会明确显示“集成待接入”的离线说明。
- 移动端：`⋯` 打开“更多”面板，内含上述入口、场景调试与操作提示。

### 5. 响应式、性能与降级

- 1440×900 与 390×844 验证无横向溢出；移动端底部为两行玻璃坞，状态按钮可横向滑动；视角按钮移至右上，不遮挡房间。
- `devicePixelRatio` 上限 2；持续低于约 16fps 时自动把像素比逐级降到 1（不会再升回）。
- 阴影贴图 1024，方向光阴影相机收紧到房间范围；共享几何体缓存；无后处理管线。
- 模拟步长 `dt` 上限 0.25s，软件渲染器（SwiftShader）帧率很低时角色移动仍接近真实时间。
- `prefers-reduced-motion: reduce`：跳过开场相机动画、停止彩纸与天气粒子运动、减慢/关闭部分待机摆动；同时在每秒轮询中同步系统偏好变化（部分 WebView 不派发 change 事件）。
- WebGL 不可用或渲染器创建失败时显示友好的降级页（`fallback-webgl.png` 已验证）。
- 无外部字体、CDN、图片或网络请求；所有文字使用系统字体，所有贴图运行时用 Canvas 绘制。

---

## 模拟 vs 真实（重要）

| 项目 | 当前实现 | 是否真实 |
| --- | --- | --- |
| 角色状态（工作 / 思考 / 等待 / 空闲 / 夜间休息 / 任务完成 / 听音乐） | 页面内状态机 + 用户点击 | **模拟** |
| 专注时长 | 仅统计当前页面处于“工作中”的秒数 | **模拟** |
| 天气（晴 / 多云 / 雨 / 雪 + 温度） | 固定数值 + 本地绘制 | **模拟**，不请求天气 API |
| 光照 / 时刻 | 本地时间自动；可手动时刻或固定白天/夜晚 | **模拟** |
| 工作室身份（Muse 10 / Muse 13） | 本地文案、配饰颜色、屏幕与问候语切换 | **模拟**；同一间房，无真实账号 |
| 内容大厅 | 通过 host 读取园区后端；支持阅读/发布/评论/点赞；后端不可用时显示离线说明 | **已接入园区后端**（同源 `/api/campus`），不伪造内容 |
| 账号借用站 | 通过 host 读取账号站只读状态（号机/排队） | **已接入账号站状态**，不包含真实账号、登录态或凭据 |
| 任务状态 / 真实专注统计 / 实时协作 | 角色仍由页面内状态机驱动 | **待接入** |

---

## 验证

### 端到端脚本

```bash
# 1) 启动静态服务器（保持运行）
node campus/frontend/serve.mjs

# 2) 另开终端，启动无头 Chrome（SwiftShader，独立临时 profile，端口 9334）
"/c/Program Files/Google/Chrome/Application/chrome.exe" \
  --headless=new --remote-debugging-port=9334 \
  --user-data-dir="C:/Users/<you>/AppData/Local/Temp/muse-chrome-9334" \
  --window-size=1440,900 --hide-scrollbars --no-first-run \
  --no-default-browser-check --disable-extensions \
  --use-angle=swiftshader --enable-unsafe-swiftshader \
  --ignore-gpu-blocklist --no-sandbox about:blank

# 3) 运行验证（会覆盖 screenshots/ 里的最终截图）
node campus/frontend/test/e2e.mjs
```

`test/e2e.mjs` 使用 Node 内置 `fetch` / `WebSocket` 直连 CDP，无 Puppeteer 等依赖。`test/last-run.log` 保留的是接入内容/账号面板前的 **58/58 历史基线**；本轮已更新脚本，新增持书近景/侧视截图、状态逐项与快速切换、桌面/手机/键盘对话入口、目标 Muse 切换、离线/错误/未绑定路径，并支持 `STUDIO_URL` 与 `ONLINE_STUDIO_URL` 两个环境变量（后者用于园区 Host 的在线花名册路径）。

非浏览器模型测试（不需要 Chrome/WebGL）：

```bash
node campus/frontend/test/muse-model.test.mjs
```

本轮实际结果：**4/4 项通过**，覆盖持书朝向/双手位置、翻页单调性与收起、阅读中挥手仍托书、七种状态与家具对位、快速切换不瞬移/不残留道具、reduced-motion 下无彩纸且状态稳定。注意本机受限环境不允许 `node --test` 派生子进程，直接运行测试文件即可。

覆盖内容：

- 页面加载、WebGL 场景启动、控制台无错误、无横向溢出；默认与侧视持书截图。
- 真实鼠标/触摸事件：点击角色、灯、窗帘、书桌、沙发、唱片机、床；拖拽环绕、滚轮缩放、Shift 拖拽平移、重置视角、看全景、悬停标签。
- 状态切换：点击家具与状态按钮；工作计时；思考、等待、任务完成；睡眠自动夜间与离开睡眠恢复；逐项姿态/道具、快速连续切换、旧道具清理。
- 对话入口：桌面右侧按钮、移动端「对话」按钮与更多面板入口、键盘 `C` / `G`、目标 Muse 10↔13 切换、独立浏览器离线说明、园区花名册未绑定说明、服务端错误与重试、无凭据输入框/无发送按钮。
- 天气：雨、雪粒子与天空切换；工作室切换；光照自动 / 夜晚 / 手动 21:00。
- 面板：内容大厅、账号借用站、调试面板、Escape 关闭。
- 移动端 390×844：布局不溢出、底部坞与视角按钮在视口内、触摸问候、`⋯` 更多面板、内容大厅占位、工作室 / 天气切换、单指环绕、双指缩放、重置视角。
- `prefers-reduced-motion: reduce` 通过 CDP 媒体模拟验证。
- WebGL 不可用时的降级页（在页面脚本执行前替换 `HTMLCanvasElement.prototype.getContext` 对 webgl 的返回值）。

### 截图（`campus/frontend/screenshots/`）

| 文件 | 说明 |
| --- | --- |
| `desktop-day.png` | 1440×900，默认构图，白天，Muse 在沙发上看书 |
| `desktop-greeting.png` | 点击 Muse：问候气泡 + 挥手 |
| `desktop-work.png` | 工作中：书桌前打字，专注计时运行 |
| `desktop-listen.png` | 听音乐：圆凳、闭眼摇摆、漂浮音符 |
| `desktop-celebrate.png` | 任务完成：伸懒腰、挥手、彩纸 |
| `desktop-night-sleep.png` | 夜间休息：夜晚光照、暖灯、窗外月亮、盖毯睡觉 |
| `desktop-night-bubble.png` | 点击睡眠中的 Muse：困倦气泡 |
| `desktop-curtain-closed.png` | 窗帘合上 |
| `desktop-snow.png` | 模拟雪天 + 雪片 |
| `desktop-panorama.png` | 看全景 |
| `desktop-panel-hall.png` | 内容大厅占位面板 |
| `mobile-day.png` | 390×844 CSS @2x（780×1688 像素） |
| `mobile-greeting.png` | 移动端触摸问候气泡 |
| `mobile-390x844.png` | 390×844 像素 @1x |
| `fallback-webgl.png` | WebGL 不可用降级页 |

> 更新后的 `test/e2e.mjs` 还会输出：`desktop-reading.png`（默认近景持书）、`desktop-reading-side.png`（侧视持书）、`state-*.png`（逐状态）、`desktop-greeting-reading.png`、`mobile-chat.png`、`desktop-chat-offline.png`、`desktop-chat-muse13.png`、`desktop-chat-unlinked.png`、`desktop-chat-error.png`。本轮受限沙箱内无法启动带调试端口的 Chrome/Edge，以上新截图尚未生成，需在允许启动浏览器的环境执行完整 E2E 后补齐。

---

## 文件结构

```text
campus/frontend/
├─ index.html            # 页面骨架与 UI 标记
├─ styles.css            # 玻璃拟态 UI、响应式、reduced-motion
├─ serve.mjs             # 零依赖本地静态服务器（默认 127.0.0.1:47960）
├─ README.md
├─ src/
│  ├─ main.js            # 启动、UI 绑定、状态/天气/光照/面板、拾取、调试 API
│  ├─ room.js            # 地板/墙/窗/天空/窗帘/灯光/雨雪粒子/环境状态
│  ├─ furniture.js       # GLB 加载改色 + 床/桌/柜/唱片机/书/植物等程序化家具
│  ├─ muse.js            # 角色几何、姿态动画、状态机、寻路、彩纸
│  ├─ controls.js        # 自写轨道/平移/缩放控制（鼠标 + 触摸）
│  ├─ kit.js             # 网格构建辅助、材质/几何缓存、拾取体辅助
│  ├─ textures.js        # Canvas 程序化贴图（地板/地毯/画/天空/屏幕/黑胶…）
│  └─ three-extra.js     # 软盒/车削/管状/窗帘几何、数学与缓动
├─ test/
│  ├─ cdp-client.mjs     # 零依赖 CDP 客户端
│  ├─ e2e.mjs            # 端到端验证 + 最终截图
│  └─ last-run.log       # 最近一次 E2E 输出
└─ screenshots/
```

### 页面内调试 API

页面加载后暴露 `window.__MUSE__`（仅本地、无凭据）：

```js
__MUSE__.debug.ui()          // { ready, phase, lightMode, weather, studio, state, workSeconds, sheet }
__MUSE__.debug.muse()        // { target, active, phase, spot, targetSpot, greet, excursion }
__MUSE__.debug.room()        // { night, weather, lampOn, curtainOpen, lampMix, nightMix, ... }
__MUSE__.debug.camera()      // { theta, phi, radius, target, panorama }
__MUSE__.debug.project('character' | 'lamp' | 'curtain' | 'sofa' | 'bed' | 'desk' | 'turntable')
__MUSE__.debug.pick(x, y)    // 命中类型（用于排查遮挡）
__MUSE__.actions.setState('work') / setWeather('rain') / setStudio(13) / setManualHour(21) / resetView() / openSheet('debug') ...
```

`window.__MUSE_READY__ === true` 表示加载层已结束、可以交互；WebGL 降级时 `window.__MUSE_FALLBACK__ === true`。

---

## 已知限制 / 待接入

- **待接入**：真实任务状态（工作 / 思考 / 等待 / 完成等）、真实天气、真实专注统计、账号借用申请/租约流程（目前仅状态展示）、完整实时同步。
- **真实 Muse 单聊**：桌面端 Tauri 已有原生单聊与按账号 UUID 隔离的会话/草稿，但园区花名册目前只有显示名/别名，没有经过验证的桌面账号 UUID 绑定，也没有 OS 级工作室深链；3D 页面因此只提供诚实的桌面端续接说明，不按显示名猜账号，不读取账号/Cookie/令牌，也不发送桌面指令。待组织迁移提供稳定内部成员 ID 与账号绑定契约后再接入受控跳转。
- 内容大厅/账号借用站在 `campus/host` 下会请求同源 `/api/campus` 后端；无后端时会显示离线说明，不伪造数据。
- Muse 10/13 样板工作室角色仍是程序化关键姿态 + 阻尼混合；成员专属办公室与园区总景使用 Rocketbox 真人骨骼模型和现成动作片段（工作、坐姿、睡眠、倾听、行走等），不是动作捕捉。没有布料模拟，毯子与被子为刚体动画。
- 没有音频输出（唱片机只有视觉旋转与音符）；没有环境音 / 交互音效。
- 交互命中是手调包围体，不是逐三角形射线检测；在极端遮挡角度下可能优先命中 Muse 或较大的家具体积。
- 移动端默认构图为了同时容纳沙发上的 Muse 与房间主体，会裁掉少量左侧沙发外沿 / 右侧柜体边缘；可用拖拽、缩放、重置视角或“看全景”查看全貌。
- 缺失 GLB 时加载器会记录 warning 并跳过该模型（房间其余程序化部分仍会渲染）；本次验证时 `public/assets/furniture/` 六个 GLB 全部存在，**未单独演练缺资源场景**。
- 仅验证 Chrome（无头 SwiftShader 与桌面 Chrome 内核）。Safari / Firefox / 真机触屏未实测；`100dvh`、Pointer Events、`backdrop-filter` 需要较新的浏览器。
- 已通过 `campus/host` 接入园区后端与账号站只读状态；尚未接入桌面端 Tauri 壳；没有路由，也没有跨刷新持久化（刷新后回到本地时间对应的初始状态与 Muse 10）。
- 未创建 git commit。

---

## 素材与许可

- 家具 GLB：**Kenney Furniture Kit 2.0**，CC0 1.0；许可文件位于 `public/assets/furniture/LICENSE-Kenney-Furniture.txt`。本前端只读取，未改动这些资源。
- Three.js 离线 bundle：`public/vendor/office-three.js`（含 Three.js 与 Rocketbox 辅助导出）；许可见 `public/vendor/LICENSE-three.txt`、`public/vendor/LICENSE-rocketbox-threejs.txt`。成员专属办公室与园区总景使用 `public/assets/rocketbox/` 下的 Rocketbox 写实头像 GLB；`/` 样板工作室默认保留程序化角色。
- 角色、家具上的程序化细节、装饰画、地毯、屏幕、黑胶、天空与全部贴图：本前端原创，运行时由 Canvas 2D 与 Three.js 几何体生成。
- 字体：仅使用系统字体（无外部字体文件）。
