'use strict';
// Trimly 설치 / 제거 화면
const T = window.__TAURI__;
const invoke = T.core.invoke;
const win = T.window.getCurrentWindow();
const $ = (id) => document.getElementById(id);

const STR = {
  ko: {
    titleInstall: 'Trimly 설치', titleUninstall: 'Trimly 제거',
    tagline: '가볍고 빠른 동영상 자르기 도구',
    location: '설치 위치', change: '변경', pickTitle: '설치할 폴더 선택',
    desktop: '바탕 화면에 바로가기 만들기',
    shellMenu: "탐색기 우클릭 메뉴에 'Trimly로 편집' 추가",
    shell: '탐색기 메뉴를 등록하는 중…',
    space: '필요한 공간 {need} · 남은 공간 {free}', spaceBad: '공간이 부족합니다 (필요 {need} · 남은 공간 {free})',
    install: '설치', update: '업데이트', reinstall: '다시 설치',
    updateNote: '설치된 버전 {old} → 새 버전 {new}', sameNote: '이미 설치된 버전({old})을 다시 설치합니다',
    prepare: '준비하는 중…', extract: '파일을 설치하는 중…', finish: '바로가기를 만드는 중…', remove: '파일을 지우는 중…',
    doneInstall: '설치가 끝났습니다', doneInstallNote: '시작 메뉴에서도 Trimly를 찾을 수 있습니다',
    doneUninstall: 'Trimly를 제거했습니다', doneUninstallNote: '이용해 주셔서 고맙습니다',
    launch: 'Trimly 실행', close: '닫기', retry: '다시 시도', cancel: '취소',
    errTitle: '문제가 생겼습니다',
    unQuestion: '이 PC에서 Trimly를 제거할까요?', unData: '설정과 사용자 번역 파일도 삭제', uninstall: '제거',
    runTitle: 'Trimly가 실행 중입니다', runText: '계속하려면 Trimly를 종료해야 합니다. 저장하지 않은 작업이나 진행 중인 내보내기는 취소됩니다.',
    runClose: '종료하고 계속',
  },
  en: {
    titleInstall: 'Trimly Setup', titleUninstall: 'Uninstall Trimly',
    tagline: 'A light, fast video trimmer',
    location: 'Install location', change: 'Change', pickTitle: 'Choose a folder',
    desktop: 'Create a desktop shortcut',
    shellMenu: "Add 'Edit with Trimly' to the Explorer right-click menu",
    shell: 'Setting up the Explorer menu…',
    space: 'Required {need} · Available {free}', spaceBad: 'Not enough space (required {need} · available {free})',
    install: 'Install', update: 'Update', reinstall: 'Reinstall',
    updateNote: 'Installed {old} → new {new}', sameNote: 'Version {old} is already installed and will be reinstalled',
    prepare: 'Preparing…', extract: 'Installing files…', finish: 'Creating shortcuts…', remove: 'Removing files…',
    doneInstall: 'Trimly is installed', doneInstallNote: 'You can also find Trimly in the Start menu',
    doneUninstall: 'Trimly has been removed', doneUninstallNote: 'Thanks for using Trimly',
    launch: 'Open Trimly', close: 'Close', retry: 'Try again', cancel: 'Cancel',
    errTitle: 'Something went wrong',
    unQuestion: 'Remove Trimly from this PC?', unData: 'Also delete settings and custom translations', uninstall: 'Uninstall',
    runTitle: 'Trimly is running', runText: 'Trimly must be closed to continue. Unsaved work and running exports will be canceled.',
    runClose: 'Close and continue',
  },
};
let L = STR.ko;
const tr = (k, v) => (L[k] || k).replace(/\{(\w+)\}/g, (m, n) => (v && n in v ? v[n] : m));

let info = null;
let dir = '';

// ---------- 악센트 색 (Trimly와 같은 계산) ----------
function hexMix(a, b, w) {
  const p = (h, i) => parseInt(h.substr(1 + i * 2, 2), 16);
  return '#' + [0, 1, 2].map((i) => Math.round(p(a, i) * (1 - w) + p(b, i) * w).toString(16).padStart(2, '0')).join('');
}
function applyAccent(palette, baseHex) {
  let accent, hover;
  if (palette && /^[0-9a-f]{64}$/i.test(palette)) {
    hover = '#' + palette.substr(0, 6); accent = '#' + palette.substr(8, 6);
  } else {
    const base = baseHex && /^[0-9a-f]{6}$/i.test(baseHex) ? '#' + baseHex : '#5b8def';
    accent = hexMix(base, '#ffffff', 0.35); hover = hexMix(base, '#ffffff', 0.5);
  }
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(accent.substr(i, 2), 16));
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const s = document.documentElement.style;
  s.setProperty('--accent', accent);
  s.setProperty('--accent-hover', hover);
  s.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.18)`);
  s.setProperty('--accent-text', lum > 0.55 ? '#000000' : '#ffffff');
}

// ---------- 화면 ----------
function show(id) {
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('on', p.id === id));
}
const fmtSize = (b) => (b >= 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1048576))} MB`);

async function updateSpace() {
  $('dirText').textContent = dir;
  $('dirText').title = dir;
  const free = await invoke('disk_free', { dir });
  const need = info.required + 4 * 1048576;
  const bad = free > 0 && free < need;
  $('spaceText').textContent = tr(bad ? 'spaceBad' : 'space', { need: fmtSize(need), free: fmtSize(free) });
  $('spaceText').classList.toggle('bad', bad);
  $('btnInstall').disabled = bad;
}

const cmpVer = (a, b) => {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
};

function setBusy(on) {
  document.body.classList.toggle('working', on);
  $('capClose').disabled = on; // 진행 중에는 닫기 막기
}

function progress(step, pct) {
  $('statusText').textContent = tr(step === 'done' ? 'finish' : step);
  $('bar').style.width = `${Math.round(pct * 100)}%`;
  $('pctText').textContent = `${Math.round(pct * 100)}%`;
}

// Trimly가 실행 중이면 물어보고 종료
function ensureClosed() {
  return new Promise(async (resolve) => {
    if (!(await invoke('trimly_running'))) return resolve(true);
    const m = $('modalRunning');
    m.classList.remove('hidden');
    $('btnRunCancel').onclick = () => { m.classList.add('hidden'); resolve(false); };
    $('btnRunClose').onclick = async () => {
      m.classList.add('hidden');
      await invoke('close_trimly');
      resolve(true);
    };
  });
}

function fail(e) {
  setBusy(false);
  $('errText').textContent = String((e && e.message) || e);
  show('pageError');
}

async function runInstall() {
  if (!(await ensureClosed())) return;
  setBusy(true);
  progress('prepare', 0);
  show('pageProgress');
  const ch = new T.core.Channel();
  ch.onmessage = ({ step, pct }) => progress(step, pct);
  try {
    await invoke('install', { dir, desktop: $('chkDesktop').checked, shell: $('chkShell').checked, onProgress: ch });
    setBusy(false);
    $('doneTitle').textContent = tr('doneInstall');
    $('doneNote').textContent = tr('doneInstallNote');
    $('btnLaunch').classList.remove('hidden');
    show('pageDone');
  } catch (e) { fail(e); }
}

async function runUninstall() {
  if (!(await ensureClosed())) return;
  setBusy(true);
  progress('prepare', 0);
  show('pageProgress');
  const ch = new T.core.Channel();
  ch.onmessage = ({ step, pct }) => progress(step, pct);
  try {
    await invoke('uninstall', { removeData: $('chkData').checked, onProgress: ch });
    setBusy(false);
    $('doneTitle').textContent = tr('doneUninstall');
    $('doneNote').textContent = tr('doneUninstallNote');
    $('btnLaunch').classList.add('hidden');
    show('pageDone');
  } catch (e) { fail(e); }
}

// ---------- 시작 ----------
(async () => {
  info = await invoke('setup_info');
  L = STR[info.lang] || STR.en;
  document.documentElement.lang = info.lang;
  applyAccent(info.accent, info.accentBase);
  document.querySelectorAll('[data-t]').forEach((el) => { el.textContent = tr(el.dataset.t); });
  dir = info.defaultDir;

  if (info.mode === 'install') {
    $('winTitle').textContent = `${tr('titleInstall')} · ${info.version}`;
    let label = 'install';
    if (info.installedVersion) {
      const c = cmpVer(info.version, info.installedVersion);
      label = c === 0 ? 'reinstall' : 'update';
      $('updateNote').textContent = c === 0 ? tr('sameNote', { old: info.installedVersion })
        : tr('updateNote', { old: info.installedVersion, new: info.version });
    }
    $('btnInstall').textContent = tr(label);
    await updateSpace();
    show('pageInstall');
  } else {
    $('winTitle').textContent = tr('titleUninstall');
    $('unDirText').textContent = dir;
    $('unDirText').title = dir;
    show('pageUninstall');
  }
  document.body.classList.remove('pending');
  requestAnimationFrame(() => win.show());
})().catch((e) => { document.body.classList.remove('pending'); fail(e); win.show(); });

$('btnDir').onclick = async () => {
  const p = await invoke('pick_dir', { title: tr('pickTitle'), current: dir });
  if (!p) return;
  // 고른 폴더 안에 Trimly 폴더를 만들어 설치
  dir = /[\\/]trimly$/i.test(p) ? p : `${p.replace(/[\\/]+$/, '')}\\Trimly`;
  updateSpace();
};
$('btnInstall').onclick = runInstall;
$('btnUninstall').onclick = runUninstall;
$('btnUnCancel').onclick = () => win.close();
$('btnClose').onclick = () => win.close();
$('btnErrClose').onclick = () => win.close();
$('btnRetry').onclick = () => (info.mode === 'install' ? runInstall() : runUninstall());
$('btnLaunch').onclick = async () => { await invoke('launch', { dir }); win.close(); };
$('capMin').onclick = () => win.minimize();
$('capClose').onclick = () => win.close();

// 제목줄 끌기
$('titlebar').addEventListener('mousedown', (e) => {
  if (e.button === 0 && !e.target.closest('button')) win.startDragging();
});
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('keydown', (e) => {
  if (e.key === 'F5' || (e.ctrlKey && ['r', 'f', 'p', 'u'].includes(e.key.toLowerCase()))) e.preventDefault();
});
