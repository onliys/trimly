'use strict';
// Windows 11 우클릭 메뉴 확장 빌드: TrimlyShell.dll + trimly-shell.msix → native/out
// 필요: Visual Studio Build Tools(C++), Windows SDK (makeappx)
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
// src/backend/shell.js의 VIDEO_EXTS와 같게 유지
const VIDEO_EXTS = ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'wmv', 'flv', 'ts', 'mts', 'm2ts', '3gp', 'mpg', 'mpeg'];
const pkg = require('../package.json');

const HERE = __dirname;
const OUT = path.join(HERE, 'out');
const STAGE = path.join(OUT, 'pkg');

function findVcvars() {
  const vswhere = path.join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const dirs = execFileSync(vswhere, ['-all', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'])
    .toString().split(/\r?\n/).filter(Boolean);
  for (const d of dirs) {
    const f = path.join(d, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
    if (fs.existsSync(f)) return f;
  }
  throw new Error('MSVC(vcvars64.bat)를 찾지 못했습니다.');
}

function findMakeAppx() {
  const bin = path.join(process.env['ProgramFiles(x86)'], 'Windows Kits', '10', 'bin');
  const vers = fs.readdirSync(bin).filter((v) => /^10\./.test(v)).sort().reverse();
  for (const v of vers) {
    const f = path.join(bin, v, 'x64', 'makeappx.exe');
    if (fs.existsSync(f)) return f;
  }
  throw new Error('makeappx.exe를 찾지 못했습니다.');
}

// 단색 PNG (패키지 로고용 — 화면에 보이지 않음)
function png(size, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3).fill(Buffer.from([r, g, b]))]);
  const raw = Buffer.concat(Array(size).fill(row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function ensureCert() {
  const script = `
$ErrorActionPreference = 'Stop'
$c = Get-ChildItem Cert:\\CurrentUser\\My | Where-Object { $_.Subject -eq 'CN=Trimly' -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } | Select-Object -First 1
if (-not $c) {
  $c = New-SelfSignedCertificate -Type Custom -Subject 'CN=Trimly' -KeyUsage DigitalSignature -FriendlyName 'Trimly shell menu' \`
    -CertStoreLocation Cert:\\CurrentUser\\My -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3','2.5.29.19={text}') -NotAfter (Get-Date).AddYears(20)
}
[IO.File]::WriteAllBytes(${JSON.stringify(path.join(OUT, 'trimly.cer'))}.Replace('/', '\\'), $c.RawData)
$c.Thumbprint`;
  // 공개 인증서(trimly.cer)는 앱과 함께 배포 → 설정 화면에서 '로컬 컴퓨터\\신뢰할 수 있는 사람'에 등록(관리자 1회)
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]).toString().trim().split(/\r?\n/).pop();
}

function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(STAGE, 'Assets'), { recursive: true });

  // 1) DLL
  const vcvars = findVcvars();
  const cl = [
    'cl', '/nologo', '/O2', '/EHsc', '/LD', '/MT', '/utf-8', '/std:c++17', '/DUNICODE', '/D_UNICODE',
    `"${path.join(HERE, 'TrimlyShell.cpp')}"`,
    `/Fo"${OUT}\\\\"`, `/Fe"${path.join(OUT, 'TrimlyShell.dll')}"`,
    '/link', `/DEF:"${path.join(HERE, 'TrimlyShell.def')}"`, 'shlwapi.lib', 'ole32.lib', 'shell32.lib', 'advapi32.lib',
  ].join(' ');
  execFileSync('cmd.exe', ['/d', '/s', '/c', `"call "${vcvars}" >nul 2>nul && ${cl}"`], { stdio: 'inherit', windowsVerbatimArguments: true });
  for (const f of fs.readdirSync(OUT)) if (/\.(obj|exp|lib)$/.test(f)) fs.rmSync(path.join(OUT, f));

  // 2) 패키지
  const version = pkg.version.split('.').concat(['0', '0', '0']).slice(0, 3).join('.') + '.0';
  const items = VIDEO_EXTS.map((e) =>
    `            <desktop5:ItemType Type=".${e}"><desktop5:Verb Id="TrimlyEdit" Clsid="AB7D37C8-C573-44CD-B833-17C83E610FFE" /></desktop5:ItemType>`).join('\n');
  const manifest = fs.readFileSync(path.join(HERE, 'AppxManifest.xml'), 'utf8')
    .replace(/<!--.*?-->\r?\n/, '').replace('{{VERSION}}', version).replace('{{ITEM_TYPES}}', items);
  fs.writeFileSync(path.join(STAGE, 'AppxManifest.xml'), manifest);
  const color = [0x5b, 0x8d, 0xef];
  fs.writeFileSync(path.join(STAGE, 'Assets', 'StoreLogo.png'), png(50, color));
  fs.writeFileSync(path.join(STAGE, 'Assets', 'Square150x150Logo.png'), png(150, color));
  fs.writeFileSync(path.join(STAGE, 'Assets', 'Square44x44Logo.png'), png(44, color));
  const msix = path.join(OUT, 'trimly-shell.msix');
  execFileSync(findMakeAppx(), ['pack', '/o', '/nv', '/d', STAGE, '/p', msix], { stdio: 'inherit' });
  fs.rmSync(STAGE, { recursive: true, force: true });

  // 3) 서명 — 이 PC 전용 자체 서명 인증서(CN=Trimly)를 만들고 '신뢰할 수 있는 사람'에 등록
  const thumb = ensureCert();
  execFileSync(path.join(path.dirname(findMakeAppx()), 'signtool.exe'),
    ['sign', '/q', '/fd', 'SHA256', '/s', 'My', '/sha1', thumb, msix], { stdio: 'inherit' });
  console.log('native 빌드 완료 →', OUT);
}

main();
