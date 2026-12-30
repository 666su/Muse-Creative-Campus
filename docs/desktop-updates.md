# Desktop updates · 桌面版更新

## For Windows users

Install the Windows x64 Setup from the [latest Muse Creative Campus release](https://github.com/666su/Muse-Creative-Campus/releases/latest). If your current Muse Creative Campus installation predates the Muse update control, run this Setup once over that installation first; the Muse data directory is retained. The older Multi-Agent Command Center / Tauri app has a different appId, data directory, and update stream: install Muse Creative Campus separately and do not overwrite or modify the old package. In-app updates cannot bootstrap themselves into an older Muse Creative Campus build.

For later installed versions, open **Settings → Check for updates**. If a newer release is available, choose **Download update**, then **Restart and install**. Save any open work before restarting. Muse account data and campus databases live in the app data folder.

The portable build does not use the in-app updater. Download a newer portable executable and replace the old one. Users of the earlier Multi-Agent Command Center install Muse Creative Campus as a separate app; it does not replace the old appId or its data.

**Data and remote configuration across updates.** Installers and auto-updates do not delete `%APPDATA%\muse-creative-campus`. If a packaged build is started with a custom `MUSE_CAMPUS_DESKTOP_USERDATA` directory, the app writes `data-directory.json` inside the standard `%APPDATA%\muse-creative-campus` directory and remembers that custom directory; later launches from an installer-created shortcut that points directly at the executable keep using the same real data. Explicitly choosing the standard directory again atomically resets that pointer so the next plain launch no longer follows the old custom location; a failed pointer write preserves the previous valid pointer for a later retry. When remote authority mode is configured through `MUSE_CAMPUS_REMOTE_BACKEND_URL` and `MUSE_CAMPUS_REMOTE_OWNER_TOKEN` / `MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE`, a packaged build stores the normalized backend URL and owner token together in one `remote-campus.json` v2 record encrypted with Electron `safeStorage`, replaced atomically, and reuses it on later direct launches without the original launcher environment. Existing 0.3.2 v1 `remote-campus.json` and `remote-owner-token.txt` pairs remain readable without modification and are upgraded when the app is started again with explicit remote configuration. The legacy token file is left in place and ignored once v2 exists, including when v2 is damaged or cannot be decrypted; in that case the app falls back to local mode rather than reading the legacy pair. If encryption or persistence is unavailable, an explicitly configured launch still connects with its explicit values, existing saved configuration is left unchanged, and a generic non-secret warning is logged. Development launches may connect from explicit environment variables but do not read or write persisted remote configuration by default. Older builds that only understand v1 treat a v2 record as invalid and fall back to local mode. The owner token is never logged or exposed to the renderer.

## Trust boundary and signing status

Current Windows builds are **unsigned**: they have no Authenticode publisher signature, so `app-update.yml` contains no publisher name and Windows cannot verify a publisher identity. The in-app updater is available only for installed NSIS builds on Windows; development runs, portable builds, and unpacked builds are refused. It never checks, downloads, or installs automatically—each step requires an explicit user action.

The updater uses the fixed Muse HTTPS feed `https://github.com/666su/Muse-Creative-Campus/releases/latest/download` with channel `campus-win` and manifest `campus-win.yml`. It accepts only the exact `Muse-Creative-Campus-<version>-setup.exe` artifact named by the manifest and verifies the installer SHA-512 before installation. HTTPS and SHA-512 protect integrity **as long as the GitHub repository, release account, and manifest are trusted**; they do not establish an independent publisher identity if that account or manifest is compromised. Download releases only from the official repository. The manifest itself has no independent signature. When a future Setup is Authenticode-signed, electron-updater can use the publisherName written into the bundled `app-update.yml` by that signed build for its normal signature check; this unsigned build relies on the manifest SHA-512.

## Publish a new version

1. Set the same release version in the root `package.json` and `package-lock.json` (for example, `npm version patch --no-git-tag-version`). Use that version for the GitHub tag, installer filename, and manifest.
2. On Windows, run `npm ci`, the relevant tests, and `npm run build:desktop`. The build must produce local artifacts only (`--publish never`); it must not upload to GitHub. Building generates `dist-desktop/` from the checked-out source.
3. From that one build, expect these files in `dist-desktop/`:
   - `Muse-Creative-Campus-<version>-setup.exe` — the NSIS installer;
   - `Muse-Creative-Campus-<version>-setup.exe.blockmap` — the Setup blockmap;
   - `campus-win.yml` — the Muse update manifest (not `latest.yml`);
   - optional `Muse-Creative-Campus-<version>-portable.exe`.
4. Run `npm run verify:desktop-update` before creating the draft. It checks the pinned provider, URL, and `campus-win` channel in `package.json` and `win-unpacked/resources/app-update.yml`, checks that `campus-win.yml` matches the package version and lists exactly one NSIS installer, checks the installer size and SHA-512 against the manifest, and checks that `app.asar` contains `electron-updater`. Do not upload `latest.yml`; the Muse channel is intentionally isolated as `campus-win.yml`.
5. Create a GitHub Release **draft** and, from the same `dist-desktop` build, drag these files into the draft’s asset area: `Muse-Creative-Campus-<version>-setup.exe`, `campus-win.yml`, `Muse-Creative-Campus-<version>-setup.exe.blockmap`, and the optional portable exe. Do not mix files from different builds or versions.
6. Publish the release as **Latest** only after every attachment has finished uploading. Verify the public manifest and installer size and SHA-512, then check the signature status of the published installer. Keep each version’s assets together and increment the version for any subsequent build.
7. From a previously installed Muse Creative Campus version that has the update control, open Settings and verify the displayed new version. Download, install, restart, and confirm the new version in Settings. For an older Muse Creative Campus build without the update control, install the current Setup once first (retaining the Muse data directory), then verify the next release through the in-app flow. The older Multi-Agent Command Center / Tauri app is separate and must not be overwritten.

## 给 Windows 用户

从 [Muse Creative Campus 最新 Release](https://github.com/666su/Muse-Creative-Campus/releases/latest) 下载 Windows x64 Setup。如果当前 Muse Creative Campus 安装版没有 Muse 更新入口，必须先运行当前 Setup 覆盖安装一次并沿用 Muse 数据目录；应用内更新无法把自身引导进更旧的 Muse Creative Campus 版本。旧 Multi-Agent Command Center / Tauri 是不同 appId、不同数据和更新流，Muse 必须单独安装，不要覆盖或改动旧包。

之后的安装版打开 **设置 → 检查更新**，选择 **下载更新**，再点 **重启并安装**。重启前保存手头工作。Muse 账号数据和园区数据库位于应用数据目录。

便携版不走应用内更新，下载新的便携版 exe 替换旧文件即可。旧 Multi-Agent Command Center 用户应把 Muse Creative Campus 作为独立应用安装，它不会替换旧 appId 或旧数据。

**更新后的数据与远程配置。** 安装器和应用内更新不会删除 `%APPDATA%\muse-creative-campus`。打包版若曾通过 `MUSE_CAMPUS_DESKTOP_USERDATA` 使用自定义数据目录，会在标准目录 `%APPDATA%\muse-creative-campus` 写入 `data-directory.json` 记住该目录；之后即使安装器重建的快捷方式直接指向 exe，也会继续复用同一份真实数据。再次显式选择标准目录会以原子替换重置指针，之后无环境变量启动不再被旧自定义目录导回；指针写入失败时保留原有有效指针，供后续重试。若通过 `MUSE_CAMPUS_REMOTE_BACKEND_URL` 与 `MUSE_CAMPUS_REMOTE_OWNER_TOKEN` / `MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE` 配置远程权威后端，打包版会把规范化后的后端地址与 owner token 一起加密进 `remote-campus.json` v2 的单个 `safeStorage` 密文并原子替换，之后无需原启动器环境也能直接复用。已安装 0.3.2 的 v1 `remote-campus.json` 与 `remote-owner-token.txt` 保持只读兼容；再次带明确远端环境启动时升级为 v2。旧令牌文件保留不删，一旦存在 v2 就被忽略；v2 损坏或无法解密时回落到本地模式，不回退到可能已失效的 v1 凭据。若加密或持久化不可用，显式配置的启动仍会按显式值连接，旧配置保持不变，并记录不含私密的通用警告。开发版可用显式环境变量连接，但默认不读取也不写入持久化远程配置。只理解 v1 的旧版本会把 v2 视为无效并回落本地模式。owner token 不会写入日志或暴露给渲染进程。

## 信任边界与签名状态

当前 Windows 构建**未做 Authenticode 签名**：没有发布者签名，`app-update.yml` 不含 publisher name，Windows 无法验证发布者身份。应用内更新只支持 Windows 上已安装的 NSIS 版本；开发运行、便携版和解压版会被拒绝。应用不会自动检查、下载或安装，每一步都需要用户明确操作。

更新器固定使用 Muse 的 HTTPS 更新源 `https://github.com/666su/Muse-Creative-Campus/releases/latest/download`、频道 `campus-win` 和清单 `campus-win.yml`。它只接受清单指定的 `Muse-Creative-Campus-<version>-setup.exe`，并在安装前校验安装包 SHA-512。HTTPS 与 SHA-512 只有在 **GitHub 仓库、Release 账号和清单本身可信**时才能保证完整性；如果该账号或清单被攻破，它们不能独立证明发布者身份。请只从官方仓库下载。清单本身没有独立签名。未来 Setup 经过 Authenticode 签名后，electron-updater 可以使用该签名构建写入随包 `app-update.yml` 的 publisherName 做常规签名校验；当前未签名构建依赖清单中的 SHA-512。

## 发版步骤

1. 在根目录 `package.json` 和 `package-lock.json` 写入同一个发布版本号（例如 `npm version patch --no-git-tag-version`）。GitHub tag、安装包文件名和更新清单都使用该版本号。
2. 在 Windows 上运行 `npm ci`、相关测试和 `npm run build:desktop`。构建脚本必须只生成到本机（`--publish never`），不能上传 GitHub；`dist-desktop/` 必须来自当前检出的同一份源码。
3. 同一次构建应在 `dist-desktop/` 生成：
   - `Muse-Creative-Campus-<version>-setup.exe`：NSIS 安装包；
   - `Muse-Creative-Campus-<version>-setup.exe.blockmap`：Setup 对应的 blockmap；
   - `campus-win.yml`：Muse 更新清单（不是 `latest.yml`）；
   - 可选的 `Muse-Creative-Campus-<version>-portable.exe`。
4. 创建草稿前运行 `npm run verify:desktop-update`。它会核对 `package.json` 与 `win-unpacked/resources/app-update.yml` 中固定的 provider、URL 和 `campus-win` 频道，核对 `campus-win.yml` 的版本与唯一的 NSIS 安装包，核对安装包大小和 SHA-512，并检查 `app.asar` 是否包含 `electron-updater`。不要上传 `latest.yml`；Muse 频道固定隔离为 `campus-win.yml`。
5. 新建 GitHub Release **草稿**，从同一次构建的 `dist-desktop` 直接把以下文件拖入草稿附件区：`Muse-Creative-Campus-<version>-setup.exe`、`campus-win.yml`、`Muse-Creative-Campus-<version>-setup.exe.blockmap`，以及可选的便携版 exe。不要混用不同构建或不同版本的文件。
6. 等全部附件上传完成后再把 Release 发布为 **Latest**。随后匿名核对公开清单、安装包大小与 SHA-512，并检查已发布安装包的签名状态。每个版本的资产保持在同一 Release，后续构建必须递增版本号。
7. 在已有 Muse 更新入口的上一 Muse Creative Campus 安装版中打开设置，确认显示的新版本；下载、安装、重启后在设置中确认版本号。没有更新入口的旧 Muse Creative Campus 版本必须先安装一次当前 Setup（沿用 Muse 数据目录），再验证后续版本的应用内更新流程。旧 Multi-Agent Command Center / Tauri 是独立应用，不能覆盖。
