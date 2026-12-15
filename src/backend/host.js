'use strict';
// 네이티브 호스트(Rust) 호출 래퍼: 프로세스, 파일, 경로, 대화상자
// 예전 Electron 버전의 child_process / fs / path 역할
(() => {
  const T = window.__TAURI__;
  const invoke = T.core.invoke;
  let seq = 0;

  // ---------- 경로 (Windows) ----------
  const SEP = /[\\/]+/;
  const path = {
    join: (...parts) => parts.filter((p) => p != null && p !== '').join('\\').replace(/[\\/]+/g, '\\'),
    dirname(p) {
      const s = String(p).replace(/[\\/]+$/, '');
      const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
      if (i < 0) return '.';
      const d = s.slice(0, i);
      return /^[A-Za-z]:$/.test(d) ? d + '\\' : d;
    },
    basename(p, ext) {
      const parts = String(p).replace(/[\\/]+$/, '').split(SEP);
      let b = parts[parts.length - 1] || '';
      if (ext && b.toLowerCase().endsWith(ext.toLowerCase()) && b.length > ext.length) b = b.slice(0, -ext.length);
      return b;
    },
    extname(p) {
      const b = path.basename(p);
      const i = b.lastIndexOf('.');
      return i > 0 ? b.slice(i) : '';
    },
    resolve: (p) => String(p).replace(/\//g, '\\').replace(/\\+$/, ''),
  };

  // ---------- 파일 ----------
  const fs = {
    stat: (p) => invoke('fs_stat', { path: p }),
    exists: async (p) => !!(await invoke('fs_stat', { path: p })),
    readText: (p) => invoke('fs_read_text', { path: p }),
    readBytes: async (p) => new Uint8Array(await invoke('fs_read_bytes', { path: p })),
    writeText: (p, text, utf16 = false) => invoke('fs_write_text', { path: p, text, utf16 }),
    mkdir: (p) => invoke('fs_mkdir', { path: p }),
    rm: (p) => invoke('fs_rm', { path: p }),
    readdir: (p) => invoke('fs_readdir', { path: p }),
    mkdtemp: (prefix) => invoke('fs_mkdtemp', { prefix }),
  };

  // ---------- 프로세스 ----------
  /**
   * 실행. onLine이 있으면 표준 출력을 줄 단위로 받음.
   * 반환 job: { id, exitCode, canceledByUser, done: Promise<{code, stdout, stderr, killed}> }
   * exe가 'ffmpeg' / 'ffprobe'면 함께 설치된 실행 파일을 씀
   */
  function spawn(exe, args, { onLine, timeout } = {}) {
    const id = ++seq;
    const ch = new T.core.Channel();
    if (onLine) ch.onmessage = onLine;
    const job = { id, exitCode: null, canceledByUser: false };
    job.done = invoke('proc_run', { id, exe, args, stream: !!onLine, timeoutMs: timeout || null, onLine: ch })
      .then((r) => { job.exitCode = r.code == null ? -1 : r.code; return r; },
        (e) => { job.exitCode = -1; throw new Error(String((e && e.message) || e)); });
    return job;
  }

  function kill(job) { return invoke('proc_kill', { id: job.id }).catch(() => {}); }

  /** execFile과 같음: { ok, code, stdout, stderr } */
  async function exec(exe, args, opts = {}) {
    try {
      const r = await spawn(exe, args, opts).done;
      return { ok: r.code === 0 && !r.killed, code: r.code, stdout: r.stdout, stderr: r.stderr, killed: r.killed };
    } catch (e) {
      return { ok: false, code: null, stdout: '', stderr: e.message, killed: false };
    }
  }

  const host = {
    env: null,
    invoke,
    path,
    fs,
    spawn,
    kill,
    exec,
    url: (p) => T.core.convertFileSrc(p),
    async init() {
      if (!host.env) host.env = await invoke('app_env');
      return host.env;
    },
  };

  window.TB = window.TB || {};
  window.TB.host = host;
})();
