'use strict';
// 예전 main.js(IPC 처리) + preload.js(window.api) 역할.
// renderer.js가 쓰는 window.api를 그대로 제공합니다.
(() => {
  const T = window.__TAURI__;
  const H = TB.host;
  const { path, fs } = H;
  const media = TB.media;
  const exporter = TB.exporter;
  const settings = TB.settings;
  const shellMenu = TB.shellMenu;
  const i18n = TB.i18n;
  const { t } = i18n;
  const VIDEO_EXTS = shellMenu.VIDEO_EXTS;

  // ---------- 이벤트 (main → renderer 대신) ----------
  const listeners = { progress: new Set(), 'open-file': new Set() };
  const send = (ch, ...a) => { for (const cb of listeners[ch]) { try { cb(...a); } catch (e) { console.error(e); } } };
  const on = (ch, cb) => { listeners[ch].add(cb); return () => listeners[ch].delete(cb); };
  T.event.listen('open-file', (e) => send('open-file', e.payload));

  // ---------- Windows 악센트 색 ----------
  // 레지스트리 AccentPalette(8색: Light3, Light2, Light1, 기본, Dark1~3)를 읽어
  // Windows 11 다크 모드처럼 Light2를 주 색으로 사용. 실패하면 기본 악센트 색을 밝게 섞어 씀.
  function hexMix(a, b, w) {
    const p = (h, i) => parseInt(h.substr(1 + i * 2, 2), 16);
    return '#' + [0, 1, 2].map((i) => Math.round(p(a, i) * (1 - w) + p(b, i) * w).toString(16).padStart(2, '0')).join('');
  }
  function accentFrom(raw) {
    let light2 = null, light3 = null;
    if (raw && raw.palette && /^[0-9a-f]{64}$/i.test(raw.palette)) {
      const c = (i) => '#' + raw.palette.substr(i * 8, 6).toLowerCase();
      light3 = c(0); light2 = c(1);
    }
    if (!light2) {
      const base = raw && raw.base && /^[0-9a-f]{6}$/i.test(raw.base) ? '#' + raw.base : '#5b8def';
      light2 = hexMix(base, '#ffffff', 0.35);
      light3 = hexMix(base, '#ffffff', 0.5);
    }
    return { accent: light2, hover: light3 };
  }
  function applyAccent(c) {
    if (!c || !/^#[0-9a-f]{6}$/i.test(c.accent)) return;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.accent.substr(i, 2), 16));
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const s = document.documentElement.style;
    s.setProperty('--accent', c.accent);
    s.setProperty('--accent-hover', c.hover || c.accent);
    s.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.16)`);
    s.setProperty('--accent-line', `rgba(${r}, ${g}, ${b}, 0.5)`);
    s.setProperty('--accent-text', lum > 0.55 ? '#000000' : '#ffffff');
  }
  const accentReady = H.invoke('accent_raw').then((raw) => applyAccent(accentFrom(raw))).catch(() => {});
  T.event.listen('accent-changed', (e) => applyAccent(accentFrom(e.payload)));

  // ---------- 임시 폴더 / 세션 ----------
  let TEMP_ROOT = null;
  let session = 0;
  let sessionDir = null;
  const sessionJobs = new Set();
  const exportJobs = new Set();

  async function newSession() {
    for (const p of sessionJobs) media.killJob(p);
    sessionJobs.clear();
    if (sessionDir) await fs.rm(sessionDir);
    session++;
    sessionDir = path.join(TEMP_ROOT, `${H.env.pid}-${session}`);
    await fs.mkdir(sessionDir);
    return session;
  }

  function cleanErr(e) {
    return String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  /** 예전 이름(VideoCrop)의 설정 폴더가 있으면 한 번만 옮겨 옴 */
  async function migrateOldUserData() {
    try {
      const newDir = H.env.userData;
      const oldFile = path.join(H.env.appData, 'VideoCrop', 'settings.json');
      if (await fs.exists(path.join(newDir, 'settings.json')) || !(await fs.exists(oldFile))) return;
      await fs.writeText(path.join(newDir, 'settings.json'), await fs.readText(oldFile));
    } catch { /* 옮기지 못해도 기본값으로 시작 */ }
  }

  // ---------- 시작 ----------
  const boot = (async () => {
    await H.init();
    await migrateOldUserData();
    await settings.init(H.env.userData);
    await i18n.init({ userData: H.env.userData, resourceDir: H.env.resourceDir, locale: H.env.locale, pref: settings.get().language });
    TEMP_ROOT = path.join(H.env.tmpdir, 'trimly');
    await fs.rm(TEMP_ROOT);
    await newSession();
  })();

  // 설치 프로그램이 부른 작업: 창 없이 우클릭 메뉴를 등록/해제하고 종료
  boot.then(async () => {
    const task = H.env.task;
    if (!task) return;
    try {
      if (task === 'register-shell') { await shellMenu.enable(); settings.set({ shellMenu: true }); }
      else if (task === 'unregister-shell') { await shellMenu.disable(); settings.set({ shellMenu: false }); }
    } catch (e) { console.error(e); }
    await settings.flush();
    await H.invoke('app_exit');
  });

  // 빌드된 exe: 우클릭 메뉴를 기본으로 등록하고, exe 위치가 바뀌었으면 갱신
  boot.then(async () => {
    if (H.env.task || !H.env.packaged || settings.get().shellMenu === false) return;
    try {
      const st = await shellMenu.status();
      if (!st.enabled || !st.current) await shellMenu.enable();
      if (settings.get().shellMenu !== true) settings.set({ shellMenu: true });
    } catch { /* ignore */ }
  });

  // 처리기: 시작 준비가 끝난 뒤 실행
  const h = (fn) => async (...a) => { await boot; return fn(...a); };

  function uniquePathCheck() {
    return async (p) => {
      if (!(await fs.exists(p))) return p;
      const dir = path.dirname(p);
      const ext = path.extname(p);
      const base = path.basename(p, ext);
      for (let n = 2; ; n++) {
        const q = path.join(dir, `${base} (${n})${ext}`);
        if (!(await fs.exists(q))) return q;
      }
    };
  }
  const uniquePath = uniquePathCheck();

  const i18nState = () => ({ lang: i18n.current(), pref: settings.get().language, dict: i18n.getDict(), list: i18n.list() });
  let hwCache = null;

  const api = {
    initialFile: h(() => H.invoke('initial_file')),

    openDialog: h(() => H.invoke('dlg_open', {
      title: t('dlg.open'),
      filters: [{ name: t('dlg.videos'), extensions: VIDEO_EXTS }, { name: t('dlg.allFiles'), extensions: ['*'] }],
    })),

    /** 내보낼 파일 경로: 설정(저장 위치·이름 규칙·저장 창 여부)에 따라 결정 */
    saveDialog: h(async (src, format, meta = {}) => {
      const s = settings.get();
      const F = exporter.FORMATS[format];
      let dir = path.dirname(src);
      if (s.saveLocation === 'folder' && s.saveFolder) {
        const st = await fs.stat(s.saveFolder);
        if (st && st.isDir) dir = s.saveFolder; // 폴더가 없으면 원본 폴더
      }
      const name = settings.fileName(s.fileNamePattern, { name: path.basename(src, path.extname(src)), format, ...meta });
      const def = await uniquePath(path.join(dir, `${name}.${format}`));
      if (!s.askSaveLocation) return def;
      return H.invoke('dlg_save', {
        title: t('dlg.save'),
        defaultPath: def,
        filters: [{ name: F ? F.label : format.toUpperCase(), extensions: [format] }],
      });
    }),

    // ---------- 설정 ----------
    getSettings: h(() => ({ settings: settings.get(), defaults: settings.DEFAULTS })),
    setSettings: h((patch) => settings.set(patch)),
    resetSettings: h(() => settings.reset()),
    pickFolder: h(() => H.invoke('dlg_folder', { title: t('dlg.folder') })),
    previewName: h((pattern) => settings.fileName(pattern, { name: t('preview.name'), start: 12, end: 95, format: 'mp4' })),

    detectHw: h(async (force) => {
      if (!hwCache || force) hwCache = media.detectHwEncoders();
      return hwCache;
    }),

    appInfo: h(async () => ({
      version: H.env.version,
      electron: H.env.webview, // 화면 엔진(WebView2) 버전
      ffmpeg: await media.ffmpegVersion(),
      userData: H.env.userData,
    })),

    openPath: h((p) => H.invoke('open_path', { path: p })),
    openUrl: (url) => H.invoke('open_url', { url }),

    exportPlan: h((opts) => {
      try { return exporter.plan(opts); } catch (e) { return { error: cleanErr(e), notes: [] }; }
    }),

    reset: h(async () => { await newSession(); return true; }),

    probe: h(async (file) => {
      try { return await media.probe(file); } catch (e) { throw new Error(cleanErr(e)); }
    }),

    thumbs: h((file, duration, count) => media.thumbnails(file, duration, count, sessionDir, sessionJobs)),

    extractAudio: h(async (file, codecs, duration) => {
      const id = session;
      try {
        return await media.extractAudio(file, codecs, duration, sessionDir, sessionJobs,
          (v) => { if (id === session) send('progress', { kind: 'audio', value: v }); });
      } catch (e) {
        if (e.canceled) return null;
        throw new Error(cleanErr(e));
      }
    }),

    proxy: h(async (file, duration) => {
      const id = session;
      try {
        return await media.makeProxy(file, duration, sessionDir, sessionJobs,
          (v) => { if (id === session) send('progress', { kind: 'proxy', value: v }); });
      } catch (e) {
        if (e.canceled) return null;
        throw new Error(cleanErr(e));
      }
    }),

    exportVideo: h(async (opts) => {
      try {
        const hw = settings.get().hwAccel;
        const r = await exporter.exportMedia({ ...opts, hw: hw === 'off' ? null : hw }, exportJobs,
          (v) => send('progress', { kind: 'export', value: v }));
        return { ok: true, path: opts.output, ...r };
      } catch (e) {
        return { ok: false, canceled: !!e.canceled, error: cleanErr(e) };
      }
    }),

    cancelExport: h(() => {
      for (const p of exportJobs) media.killJob(p);
      return true;
    }),

    reveal: h((p) => H.invoke('reveal', { path: p })),

    shellStatus: h(() => shellMenu.status()),
    shellModern: h(async () => {
      await shellMenu.enableModern();
      settings.set({ shellMenu: true });
      return shellMenu.status();
    }),
    shellSet: h(async (enabled) => {
      if (enabled) await shellMenu.enable(); else await shellMenu.disable();
      settings.set({ shellMenu: !!enabled });
      return shellMenu.status();
    }),

    // ---------- 언어 ----------
    i18nGet: h(() => i18nState()),
    i18nSet: h(async (pref) => {
      settings.set({ language: pref });
      await i18n.setLang(pref);
      if (H.env.packaged) shellMenu.relabel().catch(() => {}); // 탐색기 메뉴 이름도 새 언어로
      return i18nState();
    }),
    i18nReload: h(async () => {
      await i18n.setLang(settings.get().language);
      return i18nState();
    }),
    i18nOpenFolder: h(async () => H.invoke('open_path', { path: await i18n.prepareUserDir() })),

    // 탐색기에서 끌어 온 파일은 창(Tauri)이 경로와 함께 알려 줌 → onOpenFile로 전달
    pathForFile: () => null,
    onOpenFile: (cb) => on('open-file', cb),
    onProgress: (cb) => on('progress', cb),
  };

  // 예전 contextBridge처럼 rejection 메시지를 정리
  for (const [k, fn] of Object.entries(api)) {
    if (k.startsWith('on') || k === 'pathForFile') continue;
    api[k] = (...a) => Promise.resolve().then(() => fn(...a)).catch((e) => { throw new Error(cleanErr(e)); });
  }

  window.api = api;
  TB.ready = Promise.all([boot, accentReady]);
  TB.send = send;
})();
