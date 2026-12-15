// npm install 후 자동 실행: ffmpeg-static / ffprobe-static 패키지가 받은 실행 파일을
// src-tauri/bin/ 으로 복사 (앱과 함께 설치되는 파일)
'use strict';
const fs = require('fs');
const path = require('path');

const out = path.join(__dirname, '..', 'src-tauri', 'bin');
fs.mkdirSync(out, { recursive: true });

const copy = (src, name) => {
  if (!src || !fs.existsSync(src)) {
    console.warn(`[copy-ffmpeg] ${name}을(를) 찾지 못했습니다: ${src}`);
    return;
  }
  fs.copyFileSync(src, path.join(out, name));
  console.log(`[copy-ffmpeg] ${name} → src-tauri/bin/`);
};

copy(require('ffmpeg-static'), 'ffmpeg.exe');
copy(require('ffprobe-static').path, 'ffprobe.exe');
