'use strict';
// 창 동작: 제목줄 버튼(최소화/최대화/닫기), 제목줄 끌기, 파일 끌어다 놓기, 기본 우클릭 메뉴 막기
// (예전 Electron의 titleBarOverlay와 -webkit-app-region: drag 역할)
(() => {
  const T = window.__TAURI__;
  const win = T.window.getCurrentWindow();

  // ---------- 제목줄 버튼 ----------
  const GLYPH = { min: '', max: '', restore: '', close: '' };
  function buildCaption() {
    const bar = document.querySelector('.titlebar');
    if (!bar || bar.querySelector('.caption')) return;
    const box = document.createElement('div');
    box.className = 'caption';
    box.innerHTML = `<button class="cap-btn" data-cap="min" tabindex="-1">${GLYPH.min}</button>`
      + `<button class="cap-btn" data-cap="max" tabindex="-1">${GLYPH.max}</button>`
      + `<button class="cap-btn close" data-cap="close" tabindex="-1">${GLYPH.close}</button>`;
    bar.appendChild(box);
    const maxBtn = box.querySelector('[data-cap="max"]');
    box.querySelector('[data-cap="min"]').onclick = () => win.minimize();
    maxBtn.onclick = () => win.toggleMaximize();
    box.querySelector('[data-cap="close"]').onclick = () => win.close();
    const sync = async () => { maxBtn.textContent = (await win.isMaximized()) ? GLYPH.restore : GLYPH.max; };
    win.onResized(sync);
    sync();
    // 창이 비활성일 때 버튼 기호를 흐리게 (Windows 기본 동작)
    win.onFocusChanged(({ payload: focused }) => document.body.classList.toggle('win-inactive', !focused));
  }

  // ---------- 제목줄 끌기 / 두 번 클릭으로 최대화 ----------
  const NO_DRAG = 'button, input, select, textarea, a, .tb-btn, .caption';
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const bar = e.target.closest('.titlebar');
    if (!bar || e.target.closest(NO_DRAG)) return;
    if (e.detail === 2) win.toggleMaximize();
    else win.startDragging();
  });

  // ---------- 기본 우클릭 메뉴 막기 (Electron 버전처럼 메뉴 없음) ----------
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---------- 파일 끌어다 놓기: 창이 경로를 알려 줌 ----------
  const setDragging = (v) => document.body && document.body.classList.toggle('dragging', v);
  T.event.listen('tauri://drag-enter', () => setDragging(true));
  T.event.listen('tauri://drag-leave', () => setDragging(false));
  T.event.listen('tauri://drag-drop', (e) => {
    setDragging(false);
    const p = e.payload && e.payload.paths && e.payload.paths[0];
    if (p) TB.send('open-file', p);
  });

  // ---------- 준비되면 창 표시 (예전 ready-to-show) ----------
  const start = () => {
    buildCaption();
    TB.ready.finally(() => {
      if (TB.host.env && TB.host.env.task) return; // 설치 프로그램 작업 모드: 창을 띄우지 않음
      requestAnimationFrame(() => win.show());
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
