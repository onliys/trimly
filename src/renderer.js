'use strict';
/* global api */

const $ = (id) => document.getElementById(id);
const video = $('video');
const body = document.body;

const PLAYABLE_AUDIO = ['aac', 'mp3', 'opus', 'vorbis', 'flac', 'alac'];
const THUMB_COUNT = 14;

const S = {
  info: null,
  duration: 0,
  fps: 30,
  inP: 0,
  outP: 0,
  tracks: [], // { ...probeInfo, enabled, el }
  audioMode: 'none', // none | native | external
  proxy: false,
  muted: false,
  token: 0,
  exporting: false,
  stopAtOut: false,
  segs: [],
  history: [],
};

// ---------- 번역 ----------
// main 프로세스가 고른 언어의 사전(내장 + 사용자 번역 파일, 빠진 키는 영어)을 받아 씀
let L = {};
let LANG = { lang: 'ko', pref: 'auto', list: [] };
function tr(key, vars) {
  const s = L[key] ?? key;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
}
/** data-i18n(글자) / data-i18n-title(툴팁) / data-i18n-label(optgroup) 채우기 */
function applyI18n() {
  document.documentElement.lang = LANG.lang;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = tr(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = tr(el.dataset.i18nTitle);
  for (const el of document.querySelectorAll('[data-i18n-label]')) el.label = tr(el.dataset.i18nLabel);
}

// ---------- 유틸 ----------
function fmt(t) {
  if (!Number.isFinite(t) || t < 0) t = 0;
  const ms = Math.round(t * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  const core = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(r).padStart(3, '0')}`;
  return h > 0 || S.duration >= 3600 ? `${h}:${core}` : core;
}
function parseTime(str) {
  const parts = String(str).trim().split(':');
  if (!parts.length || parts.length > 3) return null;
  let t = 0;
  for (const p of parts) {
    if (!/^\d+(\.\d*)?$/.test(p.trim())) return null;
    t = t * 60 + parseFloat(p);
  }
  return t;
}
function fmtSize(b) {
  if (!b) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i >= 2 ? 1 : 0)} ${u[i]}`;
}
function fmtFps(f) { return f ? String(Math.round(f * 100) / 100) : '—'; }
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function toast(msg, type = 'info', action) {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.onclick = () => { action.run(); dismiss(); };
    el.appendChild(b);
  }
  $('toasts').appendChild(el);
  const dismiss = () => { el.classList.add('out'); setTimeout(() => el.remove(), 260); };
  setTimeout(dismiss, action ? 7000 : type === 'error' ? 6000 : 3200);
}

function setStatus(text) {
  if (text == null) { $('viewerStatus').classList.add('hidden'); return; }
  $('viewerStatusText').textContent = text;
  $('viewerStatus').classList.remove('hidden');
}

// ---------- 파일 열기 ----------
function clearMedia() {
  video.pause();
  video.removeAttribute('src');
  video.load();
  for (const t of S.tracks) if (t.el) { t.el.pause(); t.el.removeAttribute('src'); t.el.load(); }
  S.tracks = [];
  S.audioMode = 'none';
  S.proxy = false;
  $('thumbs').innerHTML = '';
  $('audioPrep').classList.add('hidden');
}

function loadVideoSrc(url) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('error', onErr);
      clearTimeout(timer);
      resolve(ok);
    };
    const onMeta = () => finish(video.videoWidth > 0);
    const onErr = () => finish(false);
    const timer = setTimeout(() => finish(false), 10000);
    video.addEventListener('loadedmetadata', onMeta);
    video.addEventListener('error', onErr);
    video.src = url;
    video.load();
  });
}

async function openFile(p) {
  if (!p) return;
  if (S.exporting) { toast(tr('err.busyExport'), 'error'); return; }
  toggleSettings(false);
  const token = ++S.token;
  clearMedia();
  await api.reset();
  setStatus(tr('status.analyzing'));

  let info;
  try {
    info = await api.probe(p);
  } catch (e) {
    if (token !== S.token) return;
    setStatus(null);
    toast(tr('err.open', { msg: e.message }), 'error');
    return;
  }
  if (token !== S.token) return;
  if (!info.hasVideo || !info.duration) {
    setStatus(null);
    toast(tr('err.noVideo'), 'error');
    return;
  }

  S.info = info;
  S.duration = info.duration;
  S.fps = info.fps || 30;
  S.inP = 0;
  S.outP = info.duration;
  resetSegs();
  renderCuts();
  // 오디오 트랙 기본 상태: 모두 켜기 / 기본(default) 트랙만 (없으면 첫 트랙)
  const hasDefault = info.audio.some((a) => a.isDefault);
  S.tracks = info.audio.map((a, i) => ({
    ...a,
    enabled: SET.audioTracks !== 'default' || (hasDefault ? a.isDefault : i === 0),
    el: null,
  }));
  // '마지막 설정 기억'이 꺼져 있으면 파일을 열 때마다 기본값으로
  if (!SET.rememberLast) applyExportValues(SET.export);
  body.classList.remove('no-file');
  document.title = `${info.name} — Trimly`;
  $('fileTitle').textContent = info.name;
  renderInfo();
  renderTracks();
  renderRange();
  renderTime();
  $('btnExport').disabled = false;

  // 썸네일 (비동기)
  const thumbs = $('thumbs');
  thumbs.innerHTML = Array.from({ length: THUMB_COUNT }, () => '<div></div>').join('');
  api.thumbs(info.path, info.duration, THUMB_COUNT).then((urls) => {
    if (token !== S.token) return;
    urls.forEach((u, i) => {
      if (!u) return;
      const d = thumbs.children[i];
      const img = new Image();
      img.onload = () => { d.style.backgroundImage = `url("${u}")`; d.classList.add('loaded'); };
      img.src = u;
    });
  }).catch(() => {});

  // 미리보기 영상
  setStatus(tr('status.loading'));
  let ok = await loadVideoSrc(info.url);
  if (token !== S.token) return;
  if (!ok) {
    S.proxy = true;
    setStatus(tr('status.proxy', { p: 0 }));
    try {
      const url = await api.proxy(info.path, info.duration);
      if (token !== S.token || !url) return;
      ok = await loadVideoSrc(url);
    } catch (e) {
      if (token !== S.token) return;
      toast(tr('err.proxy', { msg: e.message }), 'error');
    }
  }
  if (token !== S.token) return;
  setStatus(null);
  video.currentTime = 0;
  setupAudio(token);
}

// ---------- 오디오 미리듣기 ----------
async function setupAudio(token) {
  const tks = S.tracks;
  if (!tks.length) { S.audioMode = 'none'; applyAudio(); return; }
  const canNative = !S.proxy && tks.length === 1 &&
    (PLAYABLE_AUDIO.includes(tks[0].codec) || tks[0].codec.startsWith('pcm_'));
  if (canNative) { S.audioMode = 'native'; applyAudio(); return; }

  // 여러 트랙(또는 재생 불가 코덱) → 트랙별로 추출해서 영상과 동기화
  S.audioMode = 'external';
  applyAudio();
  const pill = $('audioPrep');
  pill.textContent = tr('audio.prep', { p: 0 });
  pill.classList.remove('hidden');
  try {
    const urls = await api.extractAudio(S.info.path, tks.map((t) => t.codec), S.duration);
    if (token !== S.token || !urls) return;
    urls.forEach((u, i) => {
      const a = new Audio();
      a.preload = 'auto';
      a.src = u;
      tks[i].el = a;
    });
    pill.classList.add('hidden');
    applyAudio();
    syncAudio(true);
  } catch (e) {
    if (token !== S.token) return;
    pill.textContent = tr('audio.fail');
    toast(tr('err.audio', { msg: e.message }), 'error');
  }
}

function applyAudio() {
  body.classList.toggle('muted', S.muted);
  if (S.audioMode === 'native') {
    video.muted = S.muted || !S.tracks[0].enabled;
  } else {
    video.muted = true;
    for (const t of S.tracks) if (t.el) t.el.muted = S.muted || !t.enabled;
  }
}

function syncAudio(force) {
  if (S.audioMode !== 'external') return;
  const playing = !video.paused && !video.ended;
  for (const t of S.tracks) {
    const a = t.el;
    if (!a) continue;
    a.playbackRate = video.playbackRate;
    if (force || Math.abs(a.currentTime - video.currentTime) > 0.2) {
      try { a.currentTime = video.currentTime; } catch { /* not ready */ }
    }
    if (playing && a.paused) a.play().catch(() => {});
    if (!playing && !a.paused) a.pause();
  }
}

// ---------- 렌더링 ----------
function renderInfo() {
  const i = S.info;
  $('iRes').textContent = i.width ? `${i.width} × ${i.height}` : '—';
  $('iFps').textContent = i.fps ? `${fmtFps(i.fps)} fps` : '—';
  $('iDur').textContent = fmt(i.duration);
  $('iCodec').textContent = [i.videoCodec, ...new Set(i.audio.map((a) => a.codec))].filter(Boolean).join(' / ').toUpperCase() || '—';
  $('iCodec').title = $('iCodec').textContent;
  $('iSize').textContent = fmtSize(i.size);
  $('iFmt').textContent = i.container || '—';
  $('iFmt').title = i.container || '';
  $('srcFps').textContent = i.fps ? ` ${fmtFps(i.fps)}` : '';
  $('durTime').textContent = fmt(i.duration);
  renderResOptions();
}

function channelText(n, layout) {
  if (layout.includes('5.1')) return '5.1ch';
  if (layout.includes('7.1')) return '7.1ch';
  if (n === 1) return tr('tracks.mono');
  if (n === 2) return tr('tracks.stereo');
  return n ? `${n}ch` : '';
}

function renderTracks() {
  const list = $('tracks');
  if (!S.tracks.length) {
    list.innerHTML = `<div class="empty">${esc(tr('tracks.none'))}</div>`;
  } else {
    list.innerHTML = S.tracks.map((t, i) => {
      const name = t.title && !/^(SoundHandler|Sound Media Handler|Core Media Audio)$/i.test(t.title) ? t.title : tr('tracks.name', { n: i + 1 });
      const sub = [t.lang && t.lang !== 'und' ? t.lang.toUpperCase() : '', t.codec.toUpperCase(), channelText(t.channels, t.layout),
        t.sampleRate ? `${(t.sampleRate / 1000).toFixed(1).replace(/\.0$/, '')}kHz` : ''].filter(Boolean).join(' · ');
      return `<label class="track ${t.enabled ? 'on' : ''}">
        <div class="track-no">${i + 1}</div>
        <div class="track-meta"><div class="track-name" title="${esc(name)}">${esc(name)}</div><div class="track-sub">${esc(sub)}</div></div>
        <span class="switch"><input type="checkbox" data-i="${i}" ${t.enabled ? 'checked' : ''}><span class="slider"></span></span>
      </label>`;
    }).join('');
  }
  renderTrackHint();
}

function renderTrackHint() {
  const on = S.tracks.filter((t) => t.enabled).length;
  $('trackHint').textContent = on > 1 ? tr('tracks.mixHint') : '';
  refreshExportUI();
}

function renderRange() {
  const d = S.duration || 1;
  const l = (S.inP / d) * 100;
  const r = (S.outP / d) * 100;
  $('range').style.left = `${l}%`;
  $('range').style.width = `${r - l}%`;
  $('dimLeft').style.width = `${l}%`;
  $('dimRight').style.width = `${100 - r}%`;
  $('lblIn').textContent = fmt(S.inP);
  $('lblOut').textContent = fmt(S.outP);
  const kept = keptRanges();
  $('lblLen').textContent = fmt(kept.reduce((s, [a, b]) => s + (b - a), 0));
  const removed = S.segs.filter((s) => s.removed && s.end > S.inP && s.start < S.outP).length;
  $('lblCuts').textContent = removed ? ` ${tr('tl.cuts', { n: removed })}` : '';
  if (document.activeElement !== $('inStart')) { $('inStart').value = fmt(S.inP); $('inStart').classList.remove('invalid'); }
  if (document.activeElement !== $('inEnd')) { $('inEnd').value = fmt(S.outP); $('inEnd').classList.remove('invalid'); }
  updateExportButton();
  scheduleExportRefresh();
}

let curSegIdx = -1;
function renderTime() {
  const t = video.currentTime || 0;
  const pct = `${(t / (S.duration || 1)) * 100}%`;
  $('curTime').textContent = fmt(t);
  $('playhead').style.left = pct;
  $('scrubFill').style.width = pct;
  const i = segIndexAt(t);
  if (i !== curSegIdx) { curSegIdx = i; renderCuts(); }
}

// ---------- 컷편집 (분할 / 구간 삭제) ----------
// S.segs: 전체 길이를 덮는 구간 목록 [{ start, end, removed }]
function resetSegs() { S.segs = [{ start: 0, end: S.duration, removed: false }]; S.history = []; curSegIdx = -1; }
function segIndexAt(t) {
  const s = S.segs;
  for (let i = 0; i < s.length; i++) if (t < s[i].end || i === s.length - 1) return i;
  return -1;
}
/** 실제로 내보낼 구간들 (시작~끝점 안에서 삭제되지 않은 부분, 인접 구간은 병합) */
function keptRanges() {
  const r = [];
  for (const s of S.segs) {
    if (s.removed) continue;
    const a = Math.max(s.start, S.inP);
    const b = Math.min(s.end, S.outP);
    if (b - a <= 0.01) continue;
    const last = r[r.length - 1];
    if (last && Math.abs(last[1] - a) < 1e-6) last[1] = b;
    else r.push([a, b]);
  }
  return r;
}
function pushHistory() {
  S.history.push(JSON.stringify(S.segs));
  if (S.history.length > 100) S.history.shift();
}
function afterCutChange() { renderCuts(); renderRange(); }

function splitAt(t) {
  if (!S.info) return;
  const i = segIndexAt(t);
  const s = S.segs[i];
  if (!s || t - s.start < 0.05 || s.end - t < 0.05) { toast(tr('cut.tooClose')); return; }
  pushHistory();
  S.segs.splice(i, 1, { start: s.start, end: t, removed: s.removed }, { start: t, end: s.end, removed: s.removed });
  afterCutChange();
}
function toggleCutAt(t) {
  if (!S.info) return;
  const s = S.segs[segIndexAt(t)];
  if (!s) return;
  if (S.segs.length === 1) { toast(tr('cut.needSplit')); return; }
  pushHistory();
  s.removed = !s.removed;
  afterCutChange();
}
function removeSplit(i) { // i번째 구간과 i+1번째 구간 사이의 분할 지점 제거
  const a = S.segs[i];
  const b = S.segs[i + 1];
  if (!a || !b) return;
  pushHistory();
  S.segs.splice(i, 2, { start: a.start, end: b.end, removed: a.removed && b.removed });
  afterCutChange();
}
function undoCut() {
  const prev = S.history.pop();
  if (!prev) return;
  S.segs = JSON.parse(prev);
  afterCutChange();
}

function renderCuts() {
  const d = S.duration || 1;
  const pc = (t) => `${(t / d) * 100}%`;
  const html = [];
  S.segs.forEach((s, i) => {
    const style = `left:${pc(s.start)};width:${pc(s.end - s.start)}`;
    if (s.removed) html.push(`<div class="cut-seg" style="${style}"></div>`);
    if (i === curSegIdx && S.segs.length > 1) html.push(`<div class="cur-seg" style="${style}"></div>`);
    if (i > 0) html.push(`<div class="split-mark" data-i="${i - 1}" style="left:${pc(s.start)}" title="${esc(tr('tl.splitMark.tip'))}"></div>`);
  });
  $('cuts').innerHTML = html.join('');
  const cur = S.segs[curSegIdx];
  $('btnCutText').textContent = tr(cur && cur.removed ? 'ctl.restore' : 'ctl.cut');
  $('btnUndo').classList.toggle('hidden', !S.history.length);
}

$('cuts').addEventListener('dblclick', (e) => {
  const m = e.target.closest('.split-mark');
  if (m) removeSplit(Number(m.dataset.i));
});

// ---------- 재생 ----------
const MIN_LEN = 0.1;
let exportStarted = 0;

function setIn(t) { S.inP = clamp(t, 0, S.outP - MIN_LEN); renderRange(); }
function setOut(t) { S.outP = clamp(t, S.inP + MIN_LEN, S.duration); renderRange(); }
function seek(t) { video.currentTime = clamp(t, 0, S.duration); renderTime(); }

function togglePlay() {
  if (!S.info) return;
  if (video.paused) {
    const t = video.currentTime;
    if (t >= S.outP - 0.02 || t < S.inP - 0.02) video.currentTime = S.inP;
    S.stopAtOut = true;
    video.play().catch(() => {});
  } else {
    video.pause();
  }
}
function playSelection() {
  if (!S.info) return;
  video.currentTime = S.inP;
  S.stopAtOut = true;
  video.play().catch(() => {});
}
function stepFrame(dir) {
  if (!S.info) return;
  video.pause();
  seek(video.currentTime + dir / (S.fps || 30));
}

video.addEventListener('play', () => { body.classList.add('playing'); syncAudio(true); });
video.addEventListener('pause', () => { body.classList.remove('playing'); syncAudio(false); });
video.addEventListener('ended', () => { body.classList.remove('playing'); syncAudio(false); });
video.addEventListener('seeked', () => { renderTime(); syncAudio(true); });
video.addEventListener('ratechange', () => syncAudio(false));
video.addEventListener('waiting', () => { for (const t of S.tracks) t.el?.pause(); });
video.addEventListener('playing', () => syncAudio(true));

let lastSync = 0;
function tick(now) {
  if (S.info) {
    if (!video.paused && S.stopAtOut && video.currentTime >= S.outP) {
      if (SET.loopSelection) {
        video.currentTime = S.inP; // 반복 재생
      } else {
        video.pause();
        video.currentTime = S.outP;
        S.stopAtOut = false;
      }
    }
    // 삭제한 구간은 재생할 때 건너뛰기
    if (!video.paused && !video.seeking && S.segs.length > 1) {
      const s = S.segs[segIndexAt(video.currentTime)];
      if (s && s.removed) {
        if (S.stopAtOut && s.end >= S.outP) {
          if (SET.loopSelection) video.currentTime = S.inP;
          else { video.pause(); video.currentTime = S.outP; S.stopAtOut = false; }
        }
        else video.currentTime = Math.min(s.end + 0.001, S.duration);
      }
    }
    renderTime();
    if (now - lastSync > 500) { lastSync = now; if (!video.paused) syncAudio(false); }
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// ---------- 타임라인 드래그 ----------
(() => {
  const tl = $('timeline');
  let mode = null;
  let grabOffset = 0;
  let resume = false;
  const timeAt = (x) => {
    const r = tl.getBoundingClientRect();
    return clamp((x - r.left) / r.width, 0, 1) * S.duration;
  };
  tl.addEventListener('pointerdown', (e) => {
    if (!S.info || e.button !== 0) return;
    e.preventDefault();
    const t = timeAt(e.clientX);
    if (e.target.closest('#knob')) mode = 'seek'; // 재생 위치 동그라미
    else if (e.target.closest('#handleIn')) mode = 'in';
    else if (e.target.closest('#handleOut')) mode = 'out';
    else if (e.shiftKey && t >= S.inP && t <= S.outP) { mode = 'move'; grabOffset = t - S.inP; } // Shift+드래그: 구간 이동
    else mode = 'seek';
    // 드래그하는 동안은 멈춰 두고, 재생 위치를 잡았을 때만 놓으면 이어서 재생
    resume = mode === 'seek' && !video.paused;
    video.pause();
    body.classList.add('scrubbing');
    tl.setPointerCapture(e.pointerId);
    move(e);
  });
  const move = (e) => {
    if (!mode) return;
    const t = timeAt(e.clientX);
    if (mode === 'in') { setIn(t); seek(S.inP); }
    else if (mode === 'out') { setOut(t); seek(S.outP); }
    else if (mode === 'move') {
      const len = S.outP - S.inP;
      const start = clamp(t - grabOffset, 0, S.duration - len);
      S.inP = start; S.outP = start + len; renderRange(); seek(start);
    } else { seek(t); S.stopAtOut = t < S.outP; }
  };
  tl.addEventListener('pointermove', move);
  const end = () => {
    if (!mode) return;
    mode = null;
    body.classList.remove('scrubbing');
    if (resume) { S.stopAtOut = video.currentTime < S.outP; video.play().catch(() => {}); }
    resume = false;
  };
  tl.addEventListener('pointerup', end);
  tl.addEventListener('pointercancel', end);
})();

// ---------- 내보내기 옵션 ----------
const VIDEO_FMT = ['mp4', 'mov', 'mkv', 'webm'];
const ANIM_FMT = ['gif', 'webp'];
const LOSSLESS_FMT = ['wav', 'flac'];
const RES_STEPS = [2160, 1440, 1080, 720, 480, 360, 240];

// 앱 설정 (main 프로세스의 settings.json). 불러오기 전까지는 기본값 사용
let SET = {
  export: { format: 'mp4', mode: 'original', vcodec: 'h264', quality: 70, speed: 'medium', height: '', abr: '192', fps: 'source', customFps: '25', sizeLimit: '', customSize: '10' },
  rememberLast: true, audioTracks: 'all', seekStep: 5, loopSelection: false, hwAccel: 'off',
};
// 내보내기 패널의 현재 값
const E = { ...SET.export };
const lastUsed = () => { try { return JSON.parse(localStorage.getItem('exportOpts')) || {}; } catch { return {}; } };
const saveE = () => localStorage.setItem('exportOpts', JSON.stringify(E));

const kindOf = (f) => (VIDEO_FMT.includes(f) ? 'video' : ANIM_FMT.includes(f) ? 'anim' : 'audio');
const isCustom = () => {
  const k = kindOf(E.format);
  return k === 'anim' || (E.mode === 'custom' && !LOSSLESS_FMT.includes(E.format));
};
const enabledTracks = () => S.tracks.filter((t) => t.enabled).map((t) => t.index);

function setSeg(id, v) { for (const b of $(id).children) b.classList.toggle('on', b.dataset.v === String(v)); }
function bindSeg(id, onPick) {
  $(id).addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    setSeg(id, b.dataset.v);
    onPick(b.dataset.v);
    saveE();
    refreshExportUI();
  });
}

function renderResOptions() {
  const h = S.info ? S.info.height : 0;
  const w = S.info ? S.info.width : 0;
  const opts = [`<option value="">${esc(tr('res.source'))}${h ? ` (${w}×${h})` : ''}</option>`];
  for (const r of RES_STEPS) if (!h || r < h) opts.push(`<option value="${r}">${r}p</option>`);
  $('selRes').innerHTML = opts.join('');
  if (E.height && !RES_STEPS.includes(Number(E.height))) E.height = '';
  if (E.height && h && Number(E.height) >= h) E.height = '';
  $('selRes').value = E.height;
}

function exportFps() {
  if (E.fps === 'source') return null;
  if (E.fps === 'custom') {
    const v = parseFloat(E.customFps);
    return v >= 1 && v <= 240 ? v : NaN;
  }
  return Number(E.fps);
}

/** 용량 제한(MB). 없으면 null, 잘못된 값이면 NaN */
function exportSizeLimit() {
  if (!E.sizeLimit || !isCustom() || kindOf(E.format) !== 'video') return null;
  const v = parseFloat(E.sizeLimit === 'custom' ? E.customSize : E.sizeLimit);
  return v >= 1 ? v : NaN;
}

function exportOpts() {
  const custom = isCustom();
  return {
    sizeLimit: exportSizeLimit(),
    format: E.format,
    mode: custom ? 'custom' : 'original',
    vcodec: E.vcodec,
    quality: Number(E.quality),
    speed: E.speed,
    height: custom && E.height ? Number(E.height) : null,
    fps: kindOf(E.format) !== 'audio' ? exportFps() : null,
    ranges: keptRanges(),
    audioBitrate: Number(E.abr),
    hw: SET.hwAccel && SET.hwAccel !== 'off' ? SET.hwAccel : null,
    tracks: enabledTracks(),
    src: S.info
      ? { videoCodec: S.info.videoCodec, audioCodecs: S.info.audio.map((a) => a.codec), fps: S.info.fps }
      : { videoCodec: '', audioCodecs: [], fps: 0 },
  };
}

function qualityWord(q) { return tr(q < 30 ? 'q.low' : q < 55 ? 'q.mid' : q < 80 ? 'q.high' : 'q.vhigh'); }

let planSeq = 0;
let planError = null;
async function refreshExportUI() {
  const k = kindOf(E.format);
  const custom = isCustom();
  const hasAudioOut = k !== 'anim' && enabledTracks().length > 0;
  const show = (id, on) => $(id).classList.toggle('hidden', !on);
  show('rowMode', k !== 'anim' && !LOSSLESS_FMT.includes(E.format));
  show('customBox', custom);
  show('rowCodec', k === 'video' && E.format !== 'webm');
  show('rowQuality', k !== 'audio');
  show('rowSpeed', k === 'video' || E.format === 'webp');
  show('rowRes', k !== 'audio');
  show('rowFps', k !== 'audio');
  show('rowAbr', hasAudioOut && !LOSSLESS_FMT.includes(E.format));
  show('rowSize', k === 'video');
  $('customFpsRow').classList.toggle('hidden', E.fps !== 'custom');
  $('customSizeRow').classList.toggle('hidden', E.sizeLimit !== 'custom');
  $('quality').style.setProperty('--p', `${E.quality}%`);

  const seq = ++planSeq;
  const o = exportOpts();
  const notes = [];
  let p = { notes: [] };
  if (S.info) {
    p = await api.exportPlan({ ...o, fps: Number.isNaN(o.fps) ? null : o.fps, sizeLimit: Number.isNaN(o.sizeLimit) ? null : o.sizeLimit });
    if (seq !== planSeq) return;
  }
  planError = p.error || (Number.isNaN(o.fps) ? tr('err.fps')
    : Number.isNaN(o.sizeLimit) ? tr('err.size') : null);

  // 품질 라벨
  let qv = `${E.quality} · ${qualityWord(E.quality)}`;
  if (E.format === 'gif') qv += ` · ${tr('q.colors', { n: Math.min(256, Math.round(32 + E.quality * 2.24)) })}`;
  else if (p.crf != null) qv += ` · CRF ${p.crf}`;
  $('qualityVal').textContent = qv;

  if (S.info) notes.push(...(p.notes || []));
  $('planNotes').innerHTML = (planError ? [`<li class="error">${esc(planError)}</li>`] : [])
    .concat(notes.map((n) => `<li>${esc(n)}</li>`)).join('');
  updateExportButton();
}

let refreshQueued = false;
function scheduleExportRefresh() {
  if (refreshQueued) return;
  refreshQueued = true;
  setTimeout(() => { refreshQueued = false; refreshExportUI(); }, 120);
}

function updateExportButton() {
  $('btnExport').disabled = !S.info || S.outP - S.inP < 0.05 || !!planError;
}

/** 내보내기 패널 값을 통째로 바꾸고 컨트롤에 반영 */
function applyExportValues(values) {
  Object.assign(E, SET.export, values);
  E.quality = Number(E.quality);
  $('selFormat').value = E.format;
  setSeg('segMode', E.mode);
  setSeg('segCodec', E.vcodec);
  setSeg('segSpeed', E.speed);
  setSeg('segFps', E.fps);
  $('quality').value = E.quality;
  $('selAbr').value = E.abr;
  $('customFps').value = E.customFps;
  $('selSize').value = E.sizeLimit;
  $('customSize').value = E.customSize;
  renderResOptions();
  refreshExportUI();
}
applyExportValues({});

$('selFormat').addEventListener('change', () => {
  const prevKind = kindOf(E.format);
  E.format = $('selFormat').value;
  // GIF/WebP로 처음 바꿀 때는 용량이 폭발하지 않게 적당한 기본값으로
  if (kindOf(E.format) === 'anim' && prevKind !== 'anim' && S.info) {
    if (E.fps === 'source' && S.info.fps > 30) { E.fps = '15'; setSeg('segFps', '15'); }
    if (!E.height && S.info.height > 480) { E.height = '480'; $('selRes').value = '480'; }
  }
  saveE();
  refreshExportUI();
});
bindSeg('segMode', (v) => { E.mode = v; });
bindSeg('segCodec', (v) => { E.vcodec = v; });
bindSeg('segSpeed', (v) => { E.speed = v; });
bindSeg('segFps', (v) => {
  E.fps = v;
  if (v === 'custom') setTimeout(() => $('customFps').focus());
});
$('quality').addEventListener('input', () => { E.quality = Number($('quality').value); saveE(); refreshExportUI(); });
$('selRes').addEventListener('change', () => { E.height = $('selRes').value; saveE(); refreshExportUI(); });
$('selAbr').addEventListener('change', () => { E.abr = $('selAbr').value; saveE(); refreshExportUI(); });
$('customFps').addEventListener('input', () => { E.customFps = $('customFps').value; saveE(); refreshExportUI(); });
$('selSize').addEventListener('change', () => {
  E.sizeLimit = $('selSize').value;
  if (E.sizeLimit === 'custom') setTimeout(() => $('customSize').focus());
  saveE(); refreshExportUI();
});
$('customSize').addEventListener('input', () => { E.customSize = $('customSize').value; saveE(); scheduleExportRefresh(); });

function bindTimeInput(id, apply) {
  const el = $(id);
  const commit = () => {
    const t = parseTime(el.value);
    if (t == null || !S.info) { el.classList.add('invalid'); return; }
    el.classList.remove('invalid');
    apply(t);
    el.value = fmt(id === 'inStart' ? S.inP : S.outP);
  };
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { commit(); el.blur(); }
    if (e.key === 'Escape') { el.blur(); renderRange(); }
  });
  el.addEventListener('blur', () => { if (S.info) { commit(); renderRange(); } });
}
bindTimeInput('inStart', (t) => { setIn(t); seek(S.inP); });
bindTimeInput('inEnd', (t) => { setOut(t); seek(S.outP); });

async function doExport() {
  if (!S.info || S.exporting || $('btnExport').disabled) return;
  const opts = exportOpts();
  if (Number.isNaN(opts.fps)) { toast(tr('err.fps'), 'error'); $('customFps').focus(); return; }
  video.pause();
  const output = await api.saveDialog(S.info.path, E.format, { start: S.inP, end: S.outP });
  if (!output) return;

  S.exporting = true;
  const started = performance.now();
  $('exportFile').textContent = output.split(/[\\/]/).pop();
  $('exportBar').style.width = '0%';
  $('exportPct').textContent = '0%';
  $('exportEta').textContent = tr('eta.calc');
  $('exportModal').classList.remove('hidden');
  exportStarted = started;

  const res = await api.exportVideo({ ...opts, input: S.info.path, output, start: S.inP, end: S.outP });

  S.exporting = false;
  $('exportModal').classList.add('hidden');
  if (res.ok) {
    const sec = ((performance.now() - started) / 1000).toFixed(1);
    const name = res.path.split(/[\\/]/).pop();
    toast(tr('exp.done', { s: sec, name }), 'success', { label: tr('exp.reveal'), run: () => api.reveal(res.path) });
    if (res.fellBack) toast(tr('exp.fellBack'));
    if (res.overLimit) toast(tr('exp.overLimit'), 'error');
    if (SET.afterExport === 'reveal') api.reveal(res.path);
    else if (SET.afterExport === 'open') api.openPath(res.path);
  } else if (res.canceled) {
    toast(tr('exp.canceled'));
  } else {
    toast(tr('exp.failed', { msg: res.error }), 'error');
  }
}

api.onProgress(({ kind, value }) => {
  const pct = Math.round(value * 100);
  if (kind === 'export') {
    $('exportBar').style.width = `${value * 100}%`;
    $('exportPct').textContent = `${pct}%`;
    const el = (performance.now() - exportStarted) / 1000;
    if (value > 0.02 && el > 1.5) {
      const left = Math.max(0, (el / value) * (1 - value));
      const time = left >= 60 ? tr('time.min', { m: Math.floor(left / 60), s: Math.round(left % 60) }) : tr('time.sec', { s: Math.ceil(left) });
      $('exportEta').textContent = tr('eta.left', { t: time });
    }
  } else if (kind === 'audio') {
    $('audioPrep').textContent = tr('audio.prep', { p: pct });
  } else if (kind === 'proxy') {
    setStatus(tr('status.proxy', { p: pct }));
  }
});

// ---------- 이벤트 바인딩 ----------
const pickFile = async () => { const p = await api.openDialog(); if (p) openFile(p); };
$('btnOpen').onclick = pickFile;
$('btnOpen2').onclick = pickFile;
$('btnPlay').onclick = togglePlay;
$('btnPrevFrame').onclick = () => stepFrame(-1);
$('btnNextFrame').onclick = () => stepFrame(1);
$('btnSetIn').onclick = () => setIn(video.currentTime);
$('btnSetOut').onclick = () => setOut(video.currentTime);
$('btnPlaySel').onclick = playSelection;
$('btnSplit').onclick = () => splitAt(video.currentTime);
$('btnCut').onclick = () => toggleCutAt(video.currentTime);
$('btnUndo').onclick = undoCut;
$('btnMute').onclick = () => { S.muted = !S.muted; applyAudio(); };
$('btnExport').onclick = doExport;
$('btnCancelExport').onclick = () => api.cancelExport();
video.addEventListener('click', togglePlay);

$('tracks').addEventListener('change', (e) => {
  const i = Number(e.target.dataset.i);
  if (!S.tracks[i]) return;
  S.tracks[i].enabled = e.target.checked;
  e.target.closest('.track').classList.toggle('on', e.target.checked);
  applyAudio();
  renderTrackHint();
});

document.addEventListener('keydown', (e) => {
  if (S.exporting) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && k === ',') { e.preventDefault(); toggleSettings(); return; }
  if (settingsOpen()) { if (k === 'escape') toggleSettings(false); return; }
  const tgt = e.target;
  if (tgt instanceof Element && tgt.matches('input:not([type=range]):not([type=checkbox]), select')) return;
  if (e.ctrlKey && k === 'o') { e.preventDefault(); pickFile(); return; }
  if (e.ctrlKey && k === 'e') { e.preventDefault(); doExport(); return; }
  if (e.ctrlKey && k === 'z') { e.preventDefault(); undoCut(); return; }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  switch (k) {
    case ' ': e.preventDefault(); togglePlay(); break;
    case 'i': setIn(video.currentTime); break;
    case 'o': setOut(video.currentTime); break;
    case 'm': S.muted = !S.muted; applyAudio(); break;
    case 'arrowleft': e.preventDefault(); e.shiftKey ? seek(video.currentTime - (Number(SET.seekStep) || 5)) : stepFrame(-1); break;
    case 'arrowright': e.preventDefault(); e.shiftKey ? seek(video.currentTime + (Number(SET.seekStep) || 5)) : stepFrame(1); break;
    case 'home': e.preventDefault(); playSelection(); break;
    case 'end': e.preventDefault(); video.pause(); seek(S.outP); break;
    case 's': splitAt(video.currentTime); break;
    case 'delete': case 'backspace': e.preventDefault(); toggleCutAt(video.currentTime); break;
    default:
  }
});

// 드래그 앤 드롭
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; body.classList.add('dragging'); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; body.classList.remove('dragging'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  body.classList.remove('dragging');
  const f = e.dataTransfer.files[0];
  if (f) openFile(api.pathForFile(f));
});

// 탐색기 메뉴 토글
let shellSt = null;
function showModern(st = shellSt) {
  if (!st) return;
  shellSt = st;
  $('rowModernMenu').hidden = !st.supported || !st.enabled;
  $('btnModernMenu').textContent = tr(st.modern ? 'modern.using' : 'modern.on');
  $('btnModernMenu').disabled = !!st.modern;
}
(async () => {
  const tg = $('shellToggle');
  const btn = $('btnModernMenu');
  try { const st = await api.shellStatus(); tg.checked = st.enabled; showModern(st); } catch { /* ignore */ }
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = tr('modern.registering');
    try {
      const st = await api.shellModern();
      showModern(st);
      toast(tr('shell.modernOk'), 'success');
    } catch (e) {
      btn.disabled = false;
      btn.textContent = tr('modern.on');
      toast(tr('shell.modernFail', { msg: String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }), 'error');
    }
  });
  tg.addEventListener('change', async () => {
    tg.disabled = true;
    try {
      const st = await api.shellSet(tg.checked);
      tg.checked = st.enabled;
      showModern(st);
      toast(tr(st.enabled ? 'shell.added' : 'shell.removed'), 'success');
    } catch (e) {
      tg.checked = !tg.checked;
      toast(tr('shell.setFail', { msg: e.message }), 'error');
    }
    tg.disabled = false;
  });
})();

// ---------- 설정 화면 ----------
const settingsOpen = () => !$('settings').classList.contains('hidden');
function toggleSettings(open = !settingsOpen()) {
  if (open === settingsOpen()) return;
  $('settings').classList.toggle('hidden', !open);
  body.classList.toggle('settings-open', open);
  $('btnSettings').classList.toggle('on', open);
  if (open) {
    video.pause();
    renderSettings();
    refreshHwStatus(false);
  }
}

const getPath = (obj, key) => key.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
const patchFor = (key, value) => key.split('.').reduceRight((acc, k) => ({ [k]: acc }), value);

function qualityText(q) { return `${q} · ${qualityWord(q)}`; }

/** data-key 컨트롤에 현재 설정 값 채우기 + 조건부 표시 */
function renderSettings() {
  for (const el of document.querySelectorAll('#settings [data-key]')) {
    const v = getPath(SET, el.dataset.key);
    if (el.type === 'checkbox') el.checked = !!v;
    else if (document.activeElement !== el) el.value = v ?? '';
  }
  for (const el of document.querySelectorAll('#settings [data-val-of]')) el.textContent = qualityText(getPath(SET, el.dataset.valOf));
  for (const el of document.querySelectorAll('#settings input[type=range]')) el.style.setProperty('--p', `${el.value}%`);
  for (const el of document.querySelectorAll('#settings [data-show-if]')) {
    const [key, want] = el.dataset.showIf.split('=');
    el.classList.toggle('hidden', String(getPath(SET, key)) !== want);
  }
  $('saveFolderText').textContent = SET.saveFolder || tr('s.folder.none');
  api.previewName(SET.fileNamePattern).then((n) => { $('namePreview').textContent = `${n}.${SET.export.format}`; });
}

async function setSetting(key, value) {
  SET = await api.setSettings(patchFor(key, value)); // 바로 저장됨
  // 기본값을 바꾸면 지금 내보내기 패널에도 바로 반영
  if (key.startsWith('export.')) applyExportValues(SET.export);
  if (key === 'hwAccel') refreshExportUI();
  renderSettings();
}

$('settings').addEventListener('change', (e) => {
  const el = e.target.closest('[data-key]');
  if (!el) return;
  let v = el.type === 'checkbox' ? el.checked : el.value;
  if (el.type === 'number') {
    const n = parseFloat(v);
    const min = parseFloat(el.min); const max = parseFloat(el.max);
    if (!Number.isFinite(n)) { renderSettings(); return; }
    v = ['export.customFps', 'export.customSize'].includes(el.dataset.key) ? String(clamp(n, min, max)) : clamp(n, min, max);
  }
  if (el.type === 'range') v = Number(v);
  setSetting(el.dataset.key, v);
});
// 슬라이더는 끄는 동안 값만 미리 표시
$('settings').addEventListener('input', (e) => {
  const el = e.target;
  if (el.type === 'range' && el.dataset.key) {
    const lbl = document.querySelector(`#settings [data-val-of="${el.dataset.key}"]`);
    if (lbl) lbl.textContent = qualityText(Number(el.value));
    el.style.setProperty('--p', `${el.value}%`);
  }
  if (el.id === 'namePattern') api.previewName(el.value).then((n) => { $('namePreview').textContent = `${n}.${SET.export.format}`; });
});

$('nameTokens').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const inp = $('namePattern');
  const s = inp.selectionStart ?? inp.value.length;
  const en = inp.selectionEnd ?? inp.value.length;
  inp.value = inp.value.slice(0, s) + b.dataset.t + inp.value.slice(en);
  inp.focus();
  inp.setSelectionRange(s + b.dataset.t.length, s + b.dataset.t.length);
  setSetting('fileNamePattern', inp.value);
});

$('btnPickFolder').onclick = async () => {
  const p = await api.pickFolder();
  if (p) setSetting('saveFolder', p);
};

$('btnSaveCurrentAsDefault').onclick = async () => {
  SET = await api.setSettings({ export: { ...E } });
  renderSettings();
  toast(tr('s.saveDefault.done'), 'success');
};

$('btnResetSettings').onclick = async () => {
  SET = await api.resetSettings();
  localStorage.removeItem('exportOpts');
  applyExportValues(SET.export);
  renderSettings();
  refreshHwStatus(false);
  toast(tr('s.reset.done'), 'success');
};

$('btnOpenUserData').onclick = async () => { const i = await api.appInfo(); api.openPath(i.userData); };
$('btnHomepage').onclick = () => api.openUrl('https://github.com/onliys');

const HW_NAMES = { nvenc: 'NVIDIA NVENC', qsv: 'Intel Quick Sync', amf: 'AMD AMF' };
async function refreshHwStatus(force) {
  const st = $('hwStatus');
  st.textContent = tr('hw.checking');
  const hw = await api.detectHw(force);
  const sel = $('hwSelect');
  for (const opt of sel.options) {
    if (opt.value === 'off') continue;
    opt.disabled = !hw[opt.value];
    opt.textContent = HW_NAMES[opt.value] + (hw[opt.value] ? '' : ` ${tr('hw.unavailable')}`);
  }
  const found = ['nvenc', 'qsv', 'amf'].filter((k) => hw[k]).map((k) => HW_NAMES[k]);
  st.textContent = found.length ? tr('hw.available', { list: found.join(', ') }) : tr('hw.none');
  // 지정해 둔 GPU를 더 이상 쓸 수 없으면 CPU로
  if (SET.hwAccel !== 'off' && !hw[SET.hwAccel]) setSetting('hwAccel', 'off');
}

// 왼쪽 메뉴: 누르면 해당 섹션으로, 스크롤하면 현재 섹션 표시
$('settings').querySelector('.s-nav').addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a) return;
  e.preventDefault();
  document.querySelector(a.getAttribute('href')).scrollIntoView({ block: 'start' });
});
$('settingsContent').addEventListener('scroll', () => {
  const top = $('settingsContent').getBoundingClientRect().top;
  let cur = null;
  for (const g of document.querySelectorAll('.s-group')) if (g.getBoundingClientRect().top - top < 80) cur = g.id;
  const c = $('settingsContent');
  if (c.scrollTop + c.clientHeight >= c.scrollHeight - 4) cur = 's-about';
  for (const a of document.querySelectorAll('.s-nav a')) a.classList.toggle('on', a.getAttribute('href') === `#${cur}`);
});

$('btnSettings').onclick = () => toggleSettings();
$('btnCloseSettings').onclick = () => toggleSettings(false);

// ---------- 언어 ----------
function renderLangSelect() {
  const sel = $('langSelect');
  const opts = [`<option value="auto">${esc(tr('lang.auto'))}</option>`]
    .concat(LANG.list.map((l) => `<option value="${esc(l.code)}">${esc(l.name)}${l.user ? ` (${esc(l.code)}.json)` : ''}</option>`));
  sel.innerHTML = opts.join('');
  sel.value = LANG.list.some((l) => l.code === LANG.pref) ? LANG.pref : 'auto';
}

/** 받은 사전으로 화면 전체를 다시 그림 (언어 변경 / 번역 파일 다시 불러오기) */
function applyLang(st) {
  LANG = st;
  L = st.dict || {};
  applyI18n();
  renderLangSelect();
  if (S.info) { renderInfo(); renderTracks(); renderRange(); } else renderResOptions();
  renderCuts();
  refreshExportUI();
  showModern();
  renderAbout();
  if (settingsOpen()) { renderSettings(); refreshHwStatus(false); }
}

$('langSelect').addEventListener('change', async () => {
  applyLang(await api.i18nSet($('langSelect').value));
});
$('btnLangFolder').onclick = () => api.i18nOpenFolder();
$('btnLangReload').onclick = async () => {
  const st = await api.i18nReload();
  applyLang(st);
  toast(tr('lang.reloaded', { n: st.list.length }), 'success');
};

// ---------- 시작 ----------
let appInfo = null;
function renderAbout() {
  if (!appInfo) return;
  $('aboutVersions').textContent = tr('about.versions', { v: appInfo.version, e: appInfo.electron, f: appInfo.ffmpeg });
  $('aboutUserData').textContent = appInfo.userData;
}
api.appInfo().then((i) => { appInfo = i; renderAbout(); });

const settingsReady = api.getSettings().then(({ settings }) => {
  SET = settings;
  applyExportValues(SET.rememberLast ? lastUsed() : {});
}).catch(() => {});

// 번역을 받은 뒤에 화면을 보여 줌
const ready = Promise.all([
  settingsReady,
  api.i18nGet().then(applyLang).catch(() => applyI18n()),
]).finally(() => body.classList.remove('i18n-pending'));

api.onOpenFile((p) => ready.then(() => { toggleSettings(false); openFile(p); }));
ready.then(() => api.initialFile()).then((p) => { if (p) openFile(p); });
