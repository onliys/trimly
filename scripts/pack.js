// 설치 파일 만들기: [설치 화면 exe] + [zstd 압축 앱 파일] + [메타 JSON] + [푸터]
// 실행: node scripts/pack.js  (먼저 tauri build, installer cargo build가 끝나 있어야 함)
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const pkg = require('../package.json');
const r = (...p) => path.join(ROOT, ...p);

// 설치 폴더 안 경로 → 원본 파일
const files = [
  ['Trimly.exe', r('src-tauri', 'target', 'release', 'Trimly.exe')],
  ['bin\\ffmpeg.exe', r('src-tauri', 'bin', 'ffmpeg.exe')],
  ['bin\\ffprobe.exe', r('src-tauri', 'bin', 'ffprobe.exe')],
  ['TrimlyShell.dll', r('native', 'out', 'TrimlyShell.dll')],
  ['trimly-shell.msix', r('native', 'out', 'trimly-shell.msix')],
  ['trimly.cer', r('native', 'out', 'trimly.cer')],
  ['LICENSE.txt', r('LICENSE')],
  ...fs.readdirSync(r('locales')).filter((f) => f.endsWith('.json')).map((f) => [`locales\\${f}`, r('locales', f)]),
];

const parts = [Buffer.from('TRMLPAY1')];
let total = 0;
for (const [name, src] of files) {
  const data = fs.readFileSync(src);
  const nb = Buffer.from(name, 'utf8');
  const head = Buffer.alloc(4 + nb.length + 8);
  head.writeUInt32LE(nb.length, 0);
  nb.copy(head, 4);
  head.writeBigUInt64LE(BigInt(data.length), 4 + nb.length);
  parts.push(head, data);
  total += data.length;
  console.log(`  ${name.padEnd(22)} ${(data.length / 1048576).toFixed(2)} MB`);
}
parts.push(Buffer.alloc(4)); // 끝 표시
const raw = Buffer.concat(parts);

const t0 = Date.now();
const C = zlib.constants;
const comp = zlib.zstdCompressSync(raw, {
  params: {
    [C.ZSTD_c_compressionLevel]: 19,
    [C.ZSTD_c_windowLog]: 27,
    [C.ZSTD_c_enableLongDistanceMatching]: 1,
    [C.ZSTD_c_nbWorkers]: 8,
  },
});
console.log(`압축: ${(raw.length / 1048576).toFixed(1)} MB → ${(comp.length / 1048576).toFixed(1)} MB (${((Date.now() - t0) / 1000).toFixed(0)}초)`);

const ui = fs.readFileSync(r('installer', 'target', 'release', 'trimly-setup.exe'));
const meta = Buffer.from(JSON.stringify({ version: pkg.version }), 'utf8');
const footer = Buffer.alloc(28);
footer.writeBigUInt64LE(BigInt(comp.length), 0);
footer.writeBigUInt64LE(BigInt(total), 8);
footer.writeUInt32LE(meta.length, 16);
footer.write('TRIMLYPK', 20, 'latin1');

fs.mkdirSync(r('dist'), { recursive: true });
const out = r('dist', `Trimly-Setup-${pkg.version}.exe`);
fs.writeFileSync(out, Buffer.concat([ui, comp, meta, footer]));
console.log(`완료: ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
