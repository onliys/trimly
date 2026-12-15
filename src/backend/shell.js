'use strict';
// 파일 탐색기 우클릭 메뉴 등록 (관리자 권한 불필요)
//  1) "연결 프로그램(Open with)" 목록에 Trimly 추가 — HKCU 레지스트리
//  2) "Trimly로 편집"
//     - Windows 11: sparse 패키지(trimly-shell.msix + TrimlyShell.dll)로 새 메뉴 최상단에 표시
//     - 패키지를 쓸 수 없으면: HKCU 레지스트리 동사 ('더 많은 옵션 표시' 안에 표시)
(() => {
  const H = TB.host;
  const { path, fs, exec } = H;
  const { t } = TB.i18n;

  const VIDEO_EXTS = ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'wmv', 'flv', 'ts', 'mts', 'm2ts', '3gp', 'mpg', 'mpeg'];
  const APP_NAME = 'Trimly';
  const VERB = 'Trimly';
  const PROGID = 'Trimly.Video';
  const PKG_NAME = 'Trimly.ShellMenu';
  const MSIX = 'trimly-shell.msix';
  const DLL = 'TrimlyShell.dll';
  // 예전 이름(VideoCrop)으로 등록된 항목 — 등록/해제할 때 함께 지움
  const LEGACY = [{ verb: 'VideoCrop', progid: 'VideoCrop.Video' }];
  const ROOT = 'HKEY_CURRENT_USER\\Software\\Classes';
  // Windows 11 새 메뉴(TrimlyShell.dll)가 읽어 가는 메뉴 이름 (선택한 언어)
  const APP_KEY = 'HKEY_CURRENT_USER\\Software\\Trimly';

  const env = () => H.env;
  const getCommand = () => `"${env().exePath}" "%1"`;

  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const str = (s) => `"${esc(s)}"`;

  function buildReg(enable, classicVerb = true) {
    const cmd = getCommand();
    const icon = `"${env().exePath}",0`;
    const out = ['Windows Registry Editor Version 5.00', ''];
    const key = (k, values = []) => {
      out.push(`[${k}]`);
      for (const [name, val] of values) out.push(`${name === '' ? '@' : str(name)}=${val}`);
      out.push('');
    };

    // 예전 이름의 항목 정리
    for (const l of LEGACY) {
      out.push(`[-${ROOT}\\${l.progid}]`, '');
      for (const ext of VIDEO_EXTS) {
        out.push(`[-${ROOT}\\SystemFileAssociations\\.${ext}\\shell\\${l.verb}]`, '');
        key(`${ROOT}\\.${ext}\\OpenWithProgids`, [[l.progid, '-']]);
      }
    }

    if (enable) {
      key(APP_KEY, [['MenuTitle', str(t('shellmenu.edit'))]]);
      key(`${ROOT}\\${PROGID}`, [['', str(t('shellmenu.progid'))]]);
      key(`${ROOT}\\${PROGID}\\Application`, [['ApplicationName', str(APP_NAME)], ['ApplicationIcon', str(icon)]]);
      key(`${ROOT}\\${PROGID}\\shell\\open`, [['FriendlyAppName', str(APP_NAME)]]);
      key(`${ROOT}\\${PROGID}\\shell\\open\\command`, [['', str(cmd)]]);
      for (const ext of VIDEO_EXTS) {
        if (classicVerb) {
          key(`${ROOT}\\SystemFileAssociations\\.${ext}\\shell\\${VERB}`, [['', str(t('shellmenu.edit'))], ['Icon', str(icon)]]);
          key(`${ROOT}\\SystemFileAssociations\\.${ext}\\shell\\${VERB}\\command`, [['', str(cmd)]]);
        } else {
          // 새 메뉴 항목과 겹치지 않게 예전 방식 항목은 지움
          out.push(`[-${ROOT}\\SystemFileAssociations\\.${ext}\\shell\\${VERB}]`, '');
        }
        key(`${ROOT}\\.${ext}\\OpenWithProgids`, [[PROGID, 'hex(0):']]);
      }
    } else {
      out.push(`[-${APP_KEY}]`, '');
      out.push(`[-${ROOT}\\${PROGID}]`, '');
      for (const ext of VIDEO_EXTS) {
        out.push(`[-${ROOT}\\SystemFileAssociations\\.${ext}\\shell\\${VERB}]`, '');
        key(`${ROOT}\\.${ext}\\OpenWithProgids`, [[PROGID, '-']]);
      }
    }
    return out.join('\r\n');
  }

  const run = (cmd, args) => exec(cmd, args);

  const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    `$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; ${script}`]);

  async function applyReg(enable, classicVerb) {
    const file = path.join(env().tmpdir, `trimly-shell-${env().pid}.reg`);
    await fs.writeText(file, '﻿' + buildReg(enable, classicVerb), true);
    const r = await run('reg', ['import', file]);
    await fs.rm(file);
    if (!r.ok) throw new Error(r.stderr.trim() || t('shellmenu.regFail'));
  }

  // ---------- Windows 11 새 메뉴 (sparse 패키지) ----------
  // 패키지는 이 PC에서 만든 자체 서명 인증서(trimly.cer)로 서명됨.
  // Windows가 받아들이려면 그 인증서가 '로컬 컴퓨터\신뢰할 수 있는 사람'에 있어야 함 → trust()로 1회 등록(관리자).
  const CER = 'trimly.cer';
  const appDir = () => env().exeDir;
  const markerFile = () => path.join(env().userData, 'shell-menu.json');

  async function modernSupported() {
    if (!env().packaged) return false;
    if (env().osBuild < 22000) return false; // Windows 10에는 새 메뉴가 없음
    for (const f of [MSIX, DLL, CER]) if (!(await fs.exists(path.join(appDir(), f)))) return false;
    return true;
  }

  let thumbCache = null;
  async function certThumb() {
    if (thumbCache) return thumbCache;
    let bytes = await fs.readBytes(path.join(appDir(), CER));
    const text = new TextDecoder().decode(bytes);
    if (text.includes('-----BEGIN')) { // PEM이면 DER로
      const b64 = text.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
      bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    }
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
    thumbCache = [...hash].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    return thumbCache;
  }

  async function certTrusted() {
    const r = await ps(`if (Test-Path ${psq(`Cert:\\LocalMachine\\TrustedPeople\\${await certThumb()}`)}) { 'yes' } else { 'no' }`);
    return r.ok && r.stdout.trim() === 'yes';
  }

  // UTF-16LE base64 (PowerShell -EncodedCommand)
  const encodeUtf16 = (s) => {
    let bin = '';
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); bin += String.fromCharCode(c & 0xff, c >> 8); }
    return btoa(bin);
  };

  // 관리자 확인(UAC) 창이 한 번 뜸 — 사용자가 설정에서 직접 눌렀을 때만 호출
  async function trust() {
    const cer = path.join(appDir(), CER);
    const inner = `Import-Certificate -FilePath ${psq(cer)} -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople | Out-Null`;
    const encoded = encodeUtf16(inner);
    const r = await ps(`$p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'; exit $p.ExitCode`);
    if (!r.ok || !(await certTrusted())) throw new Error(t('shellmenu.adminFail'));
  }

  // 패키지가 바뀌었는지 판단할 값: exe 폴더 + msix 크기/수정 시각
  async function modernStamp() {
    const st = await fs.stat(path.join(appDir(), MSIX));
    if (!st) throw new Error('no msix');
    return `${appDir()}|${st.size}|${st.mtimeMs}`;
  }

  async function modernInstalled() {
    const r = await ps(`if (Get-AppxPackage -Name ${psq(PKG_NAME)}) { 'yes' } else { 'no' }`);
    return r.ok && r.stdout.trim() === 'yes';
  }

  async function modernRemove() {
    await ps(`Get-AppxPackage -Name ${psq(PKG_NAME)} | Remove-AppxPackage`);
    await fs.rm(markerFile());
  }

  async function modernAdd() {
    await ps(`Get-AppxPackage -Name ${psq(PKG_NAME)} | Remove-AppxPackage`);
    const r = await ps(`Add-AppxPackage -Path ${psq(path.join(appDir(), MSIX))} -ExternalLocation ${psq(appDir())}`);
    // 실패도 기록해서, 같은 패키지로 매 실행마다 다시 시도하지 않게 함
    await fs.writeText(markerFile(), JSON.stringify({ stamp: await modernStamp(), failed: !r.ok }));
    if (!r.ok) throw new Error(r.stderr.trim() || t('shellmenu.pkgFail'));
  }

  async function readMarker() {
    try {
      const m = JSON.parse(await fs.readText(markerFile()));
      return m.stamp === (await modernStamp()) ? m : null;
    } catch { return null; }
  }

  // ---------- 공개 API ----------
  async function enable() {
    let modern = false;
    if (await modernSupported() && await certTrusted()) {
      try { await modernAdd(); modern = true; } catch { modern = false; }
    }
    await applyReg(true, !modern);
    return { modern };
  }

  // 설정의 'Windows 11 메뉴에 바로 표시' 버튼
  async function enableModern() {
    if (!(await modernSupported())) throw new Error(t('shellmenu.unsupported'));
    if (!(await certTrusted())) await trust();
    await fs.rm(markerFile());
    const r = await enable();
    if (!r.modern) throw new Error(t('shellmenu.modernFail'));
  }

  // 언어를 바꿨을 때: 등록돼 있으면 메뉴 이름만 다시 씀 (패키지는 그대로)
  async function relabel() {
    const st = await status();
    if (!st.enabled) return;
    await applyReg(true, !st.modern);
  }

  async function disable() {
    await modernRemove().catch(() => {});
    await applyReg(false, true);
  }

  async function status() {
    const supported = await modernSupported();
    const r = await run('reg', ['query', `HKCU\\Software\\Classes\\${PROGID}\\shell\\open\\command`, '/ve']);
    if (!r.ok) return { enabled: false, current: false, modern: false, supported, trusted: supported && await certTrusted() };
    let current = r.stdout.includes(getCommand());
    let modern = false;
    let trusted = false;
    if (supported) {
      trusted = await certTrusted();
      const m = trusted ? await readMarker() : null;
      if (trusted && !(m && m.failed)) { // 이 패키지로 이미 실패했다면 매번 재시도하지 않음
        modern = !!m && await modernInstalled();
        if (!modern) current = false; // 새 메뉴를 쓸 수 있는데 아직 안 됐거나 위치가 바뀜 → 다시 등록
      }
    }
    return { enabled: true, current, modern, supported, trusted };
  }

  TB.shellMenu = { VIDEO_EXTS, enable, enableModern, disable, status, relabel };
})();
