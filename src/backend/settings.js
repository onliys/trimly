'use strict';
// 앱 설정 (userData/settings.json)
(() => {
  const { path, fs } = TB.host;

  const DEFAULTS = {
    // 내보내기 기본값
    export: {
      format: 'mp4',
      mode: 'original', // original | custom
      vcodec: 'h264', // h264 | hevc
      quality: 70, // 0~100
      speed: 'medium', // fast | medium | slow
      height: '', // '' = 원본, 또는 2160/1440/1080/720/480/360/240
      abr: '192',
      fps: 'source', // source | 15 | 24 | 30 | 60 | custom
      customFps: '25',
      sizeLimit: '', // '' = 제한 없음, 또는 MB 값('10', '25', …), 'custom'
      customSize: '10', // MB
    },
    rememberLast: true, // 마지막으로 쓴 내보내기 설정 유지 (끄면 파일을 열 때마다 기본값으로)

    // 저장
    saveLocation: 'source', // source | folder
    saveFolder: '',
    fileNamePattern: '{name}_cut',
    askSaveLocation: true, // false면 저장 창 없이 바로 저장
    afterExport: 'notify', // notify | reveal | open

    // 인코딩
    hwAccel: 'off', // off | nvenc | qsv | amf

    // 편집 · 재생
    audioTracks: 'all', // all | default
    seekStep: 5,
    loopSelection: false,

    // 언어
    language: 'auto', // auto | ko | en | 사용자 번역 파일 코드

    // 시스템
    shellMenu: null, // null = 아직 정하지 않음
  };

  let file = null;
  let cache = null;

  function merge(base, over) {
    const out = { ...base };
    for (const k of Object.keys(over || {})) {
      if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) out[k] = merge(base[k], over[k]);
      else if (k in base) out[k] = over[k];
    }
    return out;
  }

  async function init(userDataDir) {
    file = path.join(userDataDir, 'settings.json');
    let raw = {};
    try { raw = JSON.parse(await fs.readText(file)); } catch { /* 처음 실행 */ }
    cache = merge(DEFAULTS, raw);
    return cache;
  }

  function get() { return cache; }

  // 쓰기는 순서대로 (빠르게 여러 번 바꿔도 마지막 값이 남게)
  let writing = Promise.resolve();
  function save() {
    const text = JSON.stringify(cache, null, 2);
    writing = writing.then(() => fs.writeText(file, text)).catch(() => {});
    return writing;
  }

  function set(patch) {
    cache = merge(cache, patch);
    save();
    return cache;
  }

  function reset() {
    // 탐색기 메뉴 상태는 실제 레지스트리와 맞춰 둠, 언어는 초기화해도 그대로
    const keep = { shellMenu: cache.shellMenu, language: cache.language };
    cache = merge(DEFAULTS, keep);
    save();
    return cache;
  }

  /** 파일 이름 규칙 적용: {name} {date} {time} {start} {end} {format} */
  function fileName(pattern, { name, start, end, format }) {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const tc = (t) => {
      const s = Math.floor(t);
      const h = Math.floor(s / 3600);
      return `${h ? `${h}h` : ''}${p2(Math.floor((s % 3600) / 60))}m${p2(s % 60)}s`;
    };
    let out = String(pattern || '{name}_cut')
      .replace(/\{name\}/g, name)
      .replace(/\{date\}/g, `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`)
      .replace(/\{time\}/g, `${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`)
      .replace(/\{start\}/g, tc(start || 0))
      .replace(/\{end\}/g, tc(end || 0))
      .replace(/\{format\}/g, format);
    out = out.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
    return out || `${name}_cut`;
  }

  const flush = () => writing;

  TB.settings = { DEFAULTS, init, get, set, reset, fileName, flush };
})();
