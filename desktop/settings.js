// Settings window (minimal, read-only info + data/campus helpers).
(function () {
  const api = window.campusSettings;
  const $ = (id) => document.getElementById(id);
  let info = null;

  let toastTimer = null;
  function toast(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  async function load() {
    info = await api.info();
    $('version').textContent = `${info.appName} ${info.version}`;
    $('kernel').textContent = `Electron ${info.electron} · Chromium ${info.chrome} · Node ${info.node}`;
    $('accounts').textContent = `${info.accounts} 个 Muse 账号`;
    $('campus-url').textContent = info.campusUrl || '（园区服务尚未就绪）';
    $('data-dir').textContent = info.dataDir;
  }

  $('open-data').addEventListener('click', async () => {
    const result = await api.openDataDir();
    if (result?.ok === false) toast(`无法打开数据目录：${result.error || '未知错误'}`);
  });
  $('open-browser').addEventListener('click', async () => {
    const result = await api.openCampusBrowser();
    if (result?.ok === false) toast('园区服务尚未就绪');
  });
  $('copy-url').addEventListener('click', async () => {
    if (!info?.campusUrl) { toast('园区服务尚未就绪'); return; }
    try {
      await navigator.clipboard.writeText(info.campusUrl);
      toast('已复制园区地址');
    } catch {
      toast('复制失败，请手动选择地址复制');
    }
  });

  void load();
})();
