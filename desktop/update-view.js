// Pure view-model for the Settings update card. Kept separate from
// settings.js so the state-to-copy/action mapping can be unit-tested in Node.
(function (root) {
  const STATUS = {
    zh: {
      unsupported: '当前版本不支持应用内更新',
      idle: '尚未检查更新',
      checking: '正在检查更新…',
      available: '发现新版本',
      'not-available': '已是最新版本',
      downloading: '正在下载并校验更新包…',
      downloaded: '更新包已下载并通过完整性校验，可以重启安装',
      installing: '正在重启并安装更新…',
      error: '更新失败',
    },
    en: {
      unsupported: 'In-app updates are not supported in this build',
      idle: 'Not checked yet',
      checking: 'Checking for updates…',
      available: 'New version available',
      'not-available': 'You are up to date',
      downloading: 'Downloading and verifying the update…',
      downloaded: 'Update downloaded and integrity-verified. Restart to install.',
      installing: 'Restarting and installing the update…',
      error: 'Update failed',
    },
  };
  const MODE_REASON = {
    zh: {
      dev: '开发模式（未打包）不支持应用内更新。',
      portable: '便携版（portable）不支持应用内更新。',
      unpacked: '解压版（win-unpacked）不支持应用内更新。',
      'unsupported-platform': '应用内更新仅支持 Windows 安装版（NSIS）。',
      unavailable: '更新组件不可用。',
    },
    en: {
      dev: 'Development mode (not packaged) does not support in-app updates.',
      portable: 'Portable builds do not support in-app updates.',
      unpacked: 'Unpacked builds (win-unpacked) do not support in-app updates.',
      'unsupported-platform': 'In-app updates are supported only on the Windows NSIS install.',
      unavailable: 'Update component unavailable.',
    },
  };
  const ERROR_TEXT = {
    zh: {
      invalid_manifest: '发布清单校验失败，已拒绝下载。',
      check_failed: '检查更新失败。',
      download_failed: '下载更新失败。',
      install_failed: '启动安装失败。',
      unsupported: '当前版本不支持应用内更新。',
      busy: '更新操作正在进行中，请稍候。',
      not_available: '当前没有已发现的可用更新，请先检查更新。',
      not_downloaded: '更新包尚未下载并通过校验。',
      downloaded: '更新包已下载并通过校验，请直接重启安装。',
      unavailable: '更新组件不可用。',
      untrusted_caller: '更新请求来源不受信任。',
      ERR_UPDATER_CHANNEL_FILE_NOT_FOUND: '未找到发布清单（campus-win.yml）；该版本可能尚未发布到固定 Release 通道。',
      ERR_UPDATER_INVALID_SIGNATURE: '更新包签名校验失败，已拒绝安装。',
      ERR_UPDATER_INVALID_VERSION: '发布清单中的版本号无效。',
      ERR_UPDATER_WEB_INSTALLER_DISABLED: '更新清单指向 Web 安装器，已拒绝。',
      ERR_UPDATER_INVALID_UPDATE_INFO: '发布清单内容无效。',
      ERR_UPDATER_NETWORK: '网络请求失败，请检查网络后重试。',
      update_error: '更新操作失败。',
    },
    en: {
      invalid_manifest: 'The release manifest failed validation; download refused.',
      check_failed: 'Update check failed.',
      download_failed: 'Update download failed.',
      install_failed: 'Failed to start the installer.',
      unsupported: 'In-app updates are not supported in this build.',
      busy: 'An update operation is already in progress. Please wait.',
      not_available: 'No update is ready to download. Check for updates first.',
      not_downloaded: 'The update has not been downloaded and verified yet.',
      downloaded: 'The update is downloaded and verified. Restart to install.',
      unavailable: 'Update component unavailable.',
      untrusted_caller: 'The update request came from an untrusted sender.',
      ERR_UPDATER_CHANNEL_FILE_NOT_FOUND: 'Update manifest (campus-win.yml) not found; this version may not be published to the fixed Release channel yet.',
      ERR_UPDATER_INVALID_SIGNATURE: 'Update package signature verification failed; installation refused.',
      ERR_UPDATER_INVALID_VERSION: 'The version in the release manifest is invalid.',
      ERR_UPDATER_WEB_INSTALLER_DISABLED: 'The manifest points to a web installer; refused.',
      ERR_UPDATER_INVALID_UPDATE_INFO: 'The release manifest is invalid.',
      ERR_UPDATER_NETWORK: 'Network request failed. Check your connection and retry.',
      update_error: 'Update operation failed.',
    },
  };

  function text(en, zh, enText) {
    return en ? enText : zh;
  }

  function formatBytes(value) {
    const bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${Math.round(bytes)} B`;
  }

  function formatProgress(progress, en) {
    const percent = Number(progress?.percent);
    const safePercent = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
    const transferred = formatBytes(progress?.transferred);
    const total = formatBytes(progress?.total);
    if (transferred && total) return `${safePercent.toFixed(1)}% · ${transferred} / ${total}`;
    return `${safePercent.toFixed(1)}%`;
  }

  function errorSummary(error, en) {
    const table = en ? ERROR_TEXT.en : ERROR_TEXT.zh;
    const code = error && typeof error.code === 'string' ? error.code : '';
    const retry = error && typeof error.retry === 'string' ? error.retry : '';
    const fallback = retry === 'download' ? 'download_failed' : retry === 'install' ? 'install_failed' : 'update_error';
    const summary = table[code] || table[fallback] || table.update_error;
    const message = error && typeof error.message === 'string' ? error.message.trim() : '';
    if (!message || message === summary) return summary;
    return `${summary}\n${message}`;
  }

  function buildUpdateView(state, isEnglish) {
    const s = state && typeof state === 'object' ? state : {};
    const en = isEnglish === true;
    const lang = en ? 'en' : 'zh';
    const supported = s.supported === true;
    const status = supported ? (typeof s.status === 'string' ? s.status : 'idle') : 'unsupported';
    const currentVersion = typeof s.currentVersion === 'string' ? s.currentVersion : '';
    const availableVersion = typeof s.availableVersion === 'string' ? s.availableVersion : '';
    const statusTable = STATUS[lang];
    let statusText = statusTable[status] || statusTable.error;
    let detail = '';

    if (status === 'available' && availableVersion) {
      statusText = text(en, `发现新版本 ${availableVersion}`, `New version available: ${availableVersion}`);
    } else if (status === 'not-available') {
      statusText = text(
        en,
        `已是最新版本${currentVersion ? `（${currentVersion}）` : ''}`,
        `You are up to date${currentVersion ? ` (${currentVersion})` : ''}`,
      );
    } else if (status === 'downloading') {
      statusText = text(
        en,
        `正在下载并校验${availableVersion ? ` ${availableVersion}` : '更新包'}…`,
        `Downloading and verifying${availableVersion ? ` ${availableVersion}` : ' the update'}…`,
      );
    } else if (status === 'downloaded') {
      statusText = text(
        en,
        `新版本 ${availableVersion || ''} 已下载并通过完整性校验，可以重启安装。`,
        `Version ${availableVersion || ''} downloaded and integrity-verified. Restart to install.`.replace('  ', ' '),
      );
    } else if (status === 'installing') {
      statusText = text(
        en,
        `正在重启并安装${availableVersion ? ` ${availableVersion}` : '更新'}…`,
        `Restarting and installing${availableVersion ? ` ${availableVersion}` : ' the update'}…`,
      );
    } else if (status === 'error') {
      statusText = text(en, '更新失败', 'Update failed');
      detail = errorSummary(s.error, en);
    } else if (status === 'unsupported') {
      const reasons = MODE_REASON[lang];
      detail = reasons[s.mode] || reasons.unavailable;
    }

    let action = null;
    if (supported) {
      switch (status) {
        case 'idle':
          action = { type: 'check', label: text(en, '检查更新', 'Check for Updates') };
          break;
        case 'not-available':
          action = { type: 'check', label: text(en, '重新检查', 'Check Again') };
          break;
        case 'checking':
          action = { type: null, label: text(en, '正在检查…', 'Checking…') };
          break;
        case 'available':
          action = { type: 'download', label: text(en, '下载更新', 'Download Update') };
          break;
        case 'downloading':
          action = { type: null, label: text(en, '正在下载…', 'Downloading…') };
          break;
        case 'downloaded':
          action = { type: 'install', label: text(en, '重启并安装', 'Restart and Install') };
          break;
        case 'installing':
          action = { type: null, label: text(en, '正在重启安装…', 'Restarting to install…') };
          break;
        case 'error': {
          const retry = s.error && s.error.retry === 'download'
            ? 'download'
            : s.error && s.error.retry === 'install' ? 'install' : 'check';
          const label = retry === 'download'
            ? text(en, '重试下载', 'Retry Download')
            : retry === 'install'
              ? text(en, '重试安装', 'Retry Install')
              : text(en, '重试检查', 'Retry Check');
          action = { type: retry, label };
          break;
        }
        default:
          action = { type: 'check', label: text(en, '检查更新', 'Check for Updates') };
      }
    }

    const progress = s.progress && typeof s.progress === 'object' ? s.progress : null;
    const rawPercent = Number(progress?.percent);
    const percent = Number.isFinite(rawPercent) ? Math.max(0, Math.min(100, rawPercent)) : 0;
    const showProgress = status === 'downloading' || status === 'downloaded';
    const showAvailable = Boolean(availableVersion)
      && ['available', 'downloading', 'downloaded', 'installing'].includes(status);
    const notes = typeof s.releaseNotes === 'string' && s.releaseNotes.trim() ? s.releaseNotes.trim() : '';
    const showNotes = Boolean(notes) && ['available', 'downloading', 'downloaded'].includes(status);
    const busy = status === 'checking' || status === 'downloading' || status === 'installing';

    return {
      status,
      supported,
      statusText,
      detail,
      currentVersion,
      availableVersion,
      showAvailable,
      showProgress,
      percent: Math.round(percent * 10) / 10,
      progressText: progress ? formatProgress(progress, en) : '',
      showNotes,
      notes,
      action,
      busy,
      canConfirmInstall: Boolean(action && action.type === 'install'),
    };
  }

  root.CampusUpdateView = { buildUpdateView, errorSummary };
})(typeof window !== 'undefined' ? window : globalThis);
