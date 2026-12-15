'use strict';
// 내보내기: 형식별 FFmpeg 인자 구성 (여러 구간 이어 붙이기 지원)
(() => {
const { path, fs } = TB.host;
const { runFfmpeg, keyframeBefore } = TB.media;
const { t } = TB.i18n;

const ANY = '*';
const FORMATS = {
  // 비디오
  mp4: { kind: 'video', label: 'MP4', vcodecs: ['h264', 'hevc'], copyV: ['h264', 'hevc', 'av1', 'mpeg4'], copyA: ['aac', 'mp3', 'ac3', 'eac3', 'alac'], aEnc: 'aac', faststart: true },
  mov: { kind: 'video', label: 'MOV', vcodecs: ['h264', 'hevc'], copyV: ['h264', 'hevc', 'mpeg4', 'prores', 'mjpeg'], copyA: ['aac', 'mp3', 'alac', 'ac3', 'pcm_s16le', 'pcm_s24le'], aEnc: 'aac', faststart: true },
  mkv: { kind: 'video', label: 'MKV', vcodecs: ['h264', 'hevc'], copyV: ANY, copyA: ANY, aEnc: 'aac' },
  webm: { kind: 'video', label: 'WEBM', vcodecs: ['vp9'], copyV: ['vp8', 'vp9', 'av1'], copyA: ['opus', 'vorbis'], aEnc: 'opus' },
  // 움직이는 이미지 (소리 없음)
  gif: { kind: 'anim', label: 'GIF' },
  webp: { kind: 'anim', label: 'WebP' },
  // 오디오
  mp3: { kind: 'audio', label: 'MP3', copyA: ['mp3'], aEnc: 'mp3' },
  wav: { kind: 'audio', label: 'WAV', copyA: [], aEnc: 'wav', lossless: true },
  ogg: { kind: 'audio', label: 'OGG', copyA: ['vorbis', 'opus'], aEnc: 'vorbis' },
  m4a: { kind: 'audio', label: 'M4A', copyA: ['aac', 'alac'], aEnc: 'aac', faststart: true },
  flac: { kind: 'audio', label: 'FLAC', copyA: ['flac'], aEnc: 'flac', lossless: true },
  opus: { kind: 'audio', label: 'OPUS', copyA: ['opus'], aEnc: 'opus' },
};
const allows = (list, c) => list === ANY || (list || []).includes(c);
const up = (s) => String(s || '?').toUpperCase();
const n3 = (x) => x.toFixed(3);

const AUDIO_ENC = {
  aac: (br) => ['-c:a', 'aac', '-b:a', `${br}k`],
  mp3: (br) => ['-c:a', 'libmp3lame', '-b:a', `${br}k`],
  vorbis: (br) => ['-c:a', 'libvorbis', '-b:a', `${br}k`],
  opus: (br) => ['-c:a', 'libopus', '-b:a', `${Math.min(br, 256)}k`],
  wav: () => ['-c:a', 'pcm_s16le'],
  flac: () => ['-c:a', 'flac'],
};

const ORIGINAL_Q = 92; // '원본' 모드인데 재인코딩이 불가피할 때 쓰는 품질
const PRESET = { fast: 'veryfast', medium: 'medium', slow: 'slow' };
const VP9_CPU = { fast: 6, medium: 4, slow: 2 };
const WEBP_LEVEL = { fast: 1, medium: 4, slow: 6 };
const HW_LABEL = { nvenc: 'NVIDIA NVENC', qsv: 'Intel Quick Sync', amf: 'AMD AMF' };

/** GPU 인코더 인자 (H.264 / H.265) */
function hwVideoArgs(hw, codec, speed, q, vb) {
  const enc = `${codec}_${hw}`;
  const cap = vb ? ['-maxrate', `${vb}k`, '-bufsize', `${vb}k`] : [];
  if (hw === 'nvenc') {
    return ['-c:v', enc, '-preset', { fast: 'p2', medium: 'p5', slow: 'p7' }[speed], '-tune', 'hq',
      '-rc', 'vbr', '-cq', String(q), '-b:v', vb ? `${vb}k` : '0', ...cap, '-pix_fmt', 'yuv420p'];
  }
  if (hw === 'qsv') {
    return ['-c:v', enc, '-preset', { fast: 'veryfast', medium: 'medium', slow: 'veryslow' }[speed],
      ...(vb ? ['-b:v', `${vb}k`, ...cap] : ['-global_quality', String(q)]), '-pix_fmt', 'nv12'];
  }
  return ['-c:v', enc, '-quality', { fast: 'speed', medium: 'balanced', slow: 'quality' }[speed],
    ...(vb ? ['-rc', 'vbr_peak', '-b:v', `${vb}k`, ...cap] : ['-rc', 'cqp', '-qp_i', String(q), '-qp_p', String(q)]),
    '-pix_fmt', 'yuv420p'];
}

/** 품질(0~100) → 코덱별 CRF */
function crfFor(codec, q) {
  if (codec === 'hevc') return Math.round(38 - q * 0.24); // 14~38
  if (codec === 'vp9') return Math.round(52 - q * 0.37); // 15~52
  return Math.round(36 - q * 0.24); // h264: 12~36
}

/** 내보낼 구간 목록 [[start, end], ...] (정렬·병합) */
function normRanges(o) {
  const src = o.ranges && o.ranges.length ? o.ranges : (o.end > o.start ? [[o.start, o.end]] : []);
  const r = src.map(([a, b]) => [Number(a), Number(b)]).filter(([a, b]) => b - a > 0.01).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [a, b] of r) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 0.001) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/**
 * 어떻게 내보낼지 결정. UI 안내에도 그대로 사용.
 * o = { format, mode, vcodec, quality, fps, tracks, ranges, src: { videoCodec, audioCodecs, fps } }
 */
function plan(o) {
  const F = FORMATS[o.format];
  if (!F) throw new Error(t('plan.unsupported', { f: o.format }));
  const tracks = o.tracks || [];
  const orig = o.mode === 'original' && F.kind !== 'anim';
  const ranges = normRanges(o);
  const multi = ranges.length > 1;
  const p = { kind: F.kind, video: null, audio: null, vcodec: null, crf: null, hw: null, segments: ranges.length, notes: [], error: null };

  if (!ranges.length) { p.error = t('plan.noRange'); return p; }

  if (F.kind === 'anim') {
    p.video = 'encode';
    if (tracks.length) p.notes.push(t('plan.animNoSound', { f: F.label }));
    if (o.format === 'gif' && !o.fps && o.src.fps > 50) p.notes.push(t('plan.gif50'));
  } else if (F.kind === 'video') {
    const codecOk = allows(F.copyV, o.src.videoCodec);
    if (orig && codecOk && !o.fps) {
      p.video = 'copy';
      p.notes.push(t(multi ? 'plan.copyMulti' : 'plan.copy'));
    } else {
      p.video = 'encode';
      p.vcodec = F.vcodecs.includes(o.vcodec) ? o.vcodec : F.vcodecs[0];
      p.crf = crfFor(p.vcodec, orig ? ORIGINAL_Q : o.quality);
      if (o.hw && HW_LABEL[o.hw] && (p.vcodec === 'h264' || p.vcodec === 'hevc')) {
        p.hw = o.hw;
        p.notes.push(t('plan.gpu', { hw: HW_LABEL[o.hw] }));
      }
      if (orig && !codecOk) p.notes.push(t('plan.reencodeCodec', { c: up(o.src.videoCodec), f: F.label }));
      else if (orig) p.notes.push(t('plan.reencodeFps'));
    }
  }

  if (F.kind !== 'anim') {
    if (!tracks.length) {
      if (F.kind === 'audio') p.error = t('plan.noAudioTrack');
      else p.notes.push(t('plan.silent'));
    } else if (tracks.length > 1) {
      p.audio = 'mix';
      p.notes.push(t('plan.mix', { n: tracks.length }));
    } else if (orig && allows(F.copyA, o.src.audioCodecs[tracks[0]]) && p.video !== 'encode') {
      // 영상을 다시 인코딩할 때는 소리를 복사하지 않음: 복사한 소리는 키프레임부터 들어가고
      // 그 차이가 edit list에만 남아, 이를 무시하는 플레이어에서 소리가 앞서 나옴
      p.audio = 'copy';
      if (F.kind === 'audio') p.notes.push(t('plan.audioCopy'));
    } else {
      p.audio = 'encode';
    }
  }
  // ---------- 용량 제한 (직접 설정 + 비디오 형식) ----------
  const limit = Number(o.sizeLimit) || 0;
  if (limit > 0 && F.kind === 'video' && p.video === 'encode' && !orig && !p.error) {
    const dur = ranges.reduce((s, [a, b]) => s + (b - a), 0);
    const totalK = (limit * 1024 * 1024 * 8 / 1000) * 0.96 / dur; // 컨테이너 오버헤드 여유 4%
    let aK = 0;
    if (p.audio) {
      aK = o.audioBitrate || 192;
      const cap = Math.max(48, Math.round(totalK * 0.12)); // 용량이 빠듯하면 소리 비트레이트도 줄임
      if (aK > cap) {
        aK = [48, 64, 96, 128, 160, 192, 256, 320].filter((b) => b <= cap).pop() || 48;
        p.notes.push(t('plan.audioLowered', { k: aK }));
      }
    }
    const vK = Math.floor(totalK - aK);
    if (vK < 60) {
      p.error = t('plan.sizeTooLong', { mb: limit });
    } else {
      p.vbitrate = vK;
      p.abitrate = aK || null;
      p.notes.push(t('plan.sizeFit', { mb: limit, rate: vK >= 1000 ? `${(vK / 1000).toFixed(1)} Mbps` : `${vK} kbps` }));
      if (vK < 1500 && !o.height) p.notes.push(t('plan.sizeLowRes'));
    }
  }

  if (multi) p.notes.unshift(t('plan.multi', { n: ranges.length }));
  return p;
}

const lab = (s) => `[${s}]`;
// negative_cts_offsets: B프레임 지연을 edit list 대신 CTTS v1로 처리 →
// edit list를 무시하는 플레이어에서도 영상·소리가 0초에서 같이 시작
const movflags = (F) => (F.kind === 'video' ? '+faststart+negative_cts_offsets' : '+faststart');

function buildArgs(o) {
  const F = FORMATS[o.format];
  const ranges = normRanges(o);
  const p = plan(o);
  if (p.error) throw new Error(p.error);
  const orig = o.mode === 'original' && F.kind !== 'anim';
  const tracks = o.tracks || [];
  // 여러 구간 → trim+concat 필터 (재인코딩 없는 경우는 exportMedia에서 구간별로 처리)
  const filterCut = ranges.length > 1;
  const dur = ranges.reduce((s, [a, b]) => s + (b - a), 0);
  const base = ranges[0][0];
  const span = ranges[ranges.length - 1][1] - base;
  let args = ['-ss', n3(base), '-i', o.input, '-t', n3(span)];
  if (!p.video && p.audio === 'copy') {
    // 오디오만 복사: 영상 키프레임에 끌려가지 않도록 근처까지 빠르게 이동 후 패킷 단위로 정밀 탐색
    const pre = Math.max(0, base - 15);
    args = ['-ss', n3(pre), '-i', o.input, '-ss', n3(base - pre), '-t', n3(span)];
  }

  const fc = [];
  const out = [];
  let vsrc = '0:v:0';

  // ---------- 여러 구간 자르고 이어 붙이기 (필터) ----------
  if (filterCut) {
    const N = ranges.length;
    const rel = ranges.map(([a, b]) => [n3(a - base), n3(b - base)]);
    const pairs = [];
    if (p.video) {
      fc.push(`[0:v:0]split=${N}${rel.map((_, k) => `[vs${k}]`).join('')}`);
      rel.forEach(([a, b], k) => fc.push(`[vs${k}]trim=start=${a}:end=${b},setpts=PTS-STARTPTS[v${k}]`));
    }
    if (p.audio) {
      if (tracks.length > 1) {
        const pre = tracks.map((t, k) => `[0:a:${t}]aformat=sample_rates=48000:channel_layouts=stereo[am${k}]`).join(';');
        fc.push(`${pre};${tracks.map((_, k) => `[am${k}]`).join('')}amix=inputs=${tracks.length}:duration=longest:normalize=0[amx]`);
        fc.push(`[amx]asplit=${N}${rel.map((_, k) => `[as${k}]`).join('')}`);
      } else {
        fc.push(`[0:a:${tracks[0]}]asplit=${N}${rel.map((_, k) => `[as${k}]`).join('')}`);
      }
      rel.forEach(([a, b], k) => fc.push(`[as${k}]atrim=start=${a}:end=${b},asetpts=PTS-STARTPTS[a${k}]`));
    }
    for (let k = 0; k < N; k++) pairs.push(`${p.video ? `[v${k}]` : ''}${p.audio ? `[a${k}]` : ''}`);
    fc.push(`${pairs.join('')}concat=n=${N}:v=${p.video ? 1 : 0}:a=${p.audio ? 1 : 0}${p.video ? '[vc]' : ''}${p.audio ? '[ac]' : ''}`);
    vsrc = 'vc';
  }

  // ---------- 영상 ----------
  if (p.video) {
    let fps = o.fps || null;
    if (o.format === 'gif' && !fps && o.src.fps > 50) fps = 50;
    const vf = [];
    if (fps) vf.push(`fps=${fps}`);
    if (!orig && o.height) vf.push(`scale=-2:${o.height}:flags=lanczos`);
    const speed = orig ? 'medium' : (o.speed || 'medium');
    const q = orig ? ORIGINAL_Q : o.quality;
    // 용량 제한: CRF는 유지하되 비트레이트 상한을 둠 (다시 시도할 때는 sizeScale로 더 낮춤)
    const vb = p.vbitrate ? Math.max(30, Math.floor(p.vbitrate * (o.sizeScale || 1))) : 0;
    const cap = vb ? ['-maxrate', `${vb}k`, '-bufsize', `${vb}k`] : [];

    // 필터를 거친 영상 라벨 얻기
    const filtered = () => {
      if (!filterCut) return null;
      if (!vf.length) return '[vc]';
      fc.push(`[vc]${vf.join(',')}[vf]`);
      return '[vf]';
    };

    if (o.format === 'gif') {
      const colors = Math.min(256, Math.round(32 + q * 2.24));
      const dither = q >= 60 ? 'sierra2_4a' : 'bayer:bayer_scale=3';
      fc.push(`${lab(vsrc)}${vf.length ? vf.join(',') : 'null'},split[g1][g2];[g1]palettegen=max_colors=${colors}:stats_mode=diff[pal];[g2][pal]paletteuse=dither=${dither}:diff_mode=rectangle[vout]`);
      out.push('-map', '[vout]', '-loop', '0');
    } else if (p.video === 'copy') {
      // make_zero는 쓰지 않음: 영상만 B프레임 지연만큼 밀려 edit list 의존이 생김 (키프레임 맞춤으로 음수 시각도 거의 없음)
      out.push('-map', '0:v:0', '-c:v', 'copy');
      if (o.src.videoCodec === 'hevc' && (o.format === 'mp4' || o.format === 'mov')) out.push('-tag:v', 'hvc1');
    } else {
      const fl = filtered();
      if (fl) out.push('-map', fl);
      else {
        out.push('-map', '0:v:0');
        if (vf.length) out.push('-vf', vf.join(','));
      }
      if (o.format === 'webp') {
        out.push('-c:v', 'libwebp_anim', '-q:v', String(Math.round(q)), '-compression_level', String(WEBP_LEVEL[speed]), '-loop', '0', '-pix_fmt', 'yuv420p');
      } else if (p.hw) {
        out.push(...hwVideoArgs(p.hw, p.vcodec, speed, p.crf, vb));
        if (p.vcodec === 'hevc' && (o.format === 'mp4' || o.format === 'mov')) out.push('-tag:v', 'hvc1');
      } else if (p.vcodec === 'hevc') {
        out.push('-c:v', 'libx265', '-preset', PRESET[speed], '-crf', String(p.crf), ...cap, '-pix_fmt', 'yuv420p', '-x265-params', 'log-level=error');
        if (o.format === 'mp4' || o.format === 'mov') out.push('-tag:v', 'hvc1');
      } else if (p.vcodec === 'vp9') {
        out.push('-c:v', 'libvpx-vp9', '-b:v', vb ? `${vb}k` : '0', '-crf', String(p.crf), ...cap, '-row-mt', '1', '-deadline', 'good', '-cpu-used', String(VP9_CPU[speed]), '-pix_fmt', 'yuv420p');
      } else {
        out.push('-c:v', 'libx264', '-preset', PRESET[speed], '-crf', String(p.crf), ...cap, '-pix_fmt', 'yuv420p');
      }
    }
  } else {
    out.push('-vn');
  }

  // ---------- 소리 ----------
  if (p.audio === 'copy') {
    out.push('-map', `0:a:${tracks[0]}`, '-c:a', 'copy');
  } else if (p.audio) {
    if (filterCut) {
      out.push('-map', '[ac]');
    } else if (p.audio === 'mix') {
      const pre = tracks.map((t, k) => `[0:a:${t}]aformat=sample_rates=48000:channel_layouts=stereo[am${k}]`).join(';');
      fc.push(`${pre};${tracks.map((_, k) => `[am${k}]`).join('')}amix=inputs=${tracks.length}:duration=longest:normalize=0[aout]`);
      out.push('-map', '[aout]');
    } else {
      out.push('-map', `0:a:${tracks[0]}`);
    }
    out.push(...AUDIO_ENC[F.aEnc](orig ? 320 : (p.abitrate || o.audioBitrate || 192)));
  } else {
    out.push('-an');
  }

  if (fc.length) args.push('-filter_complex', fc.join(';'));
  args.push(...out, '-sn', '-dn', '-map_metadata', '-1');
  if (F.faststart) args.push('-movflags', movflags(F));
  args.push(o.output);
  return { args, dur };
}

/** 재인코딩 없이(스트림 복사) 여러 구간 이어 붙이기: 구간별로 잘라낸 뒤 concat */
async function copyConcat(o, ranges, jobs, onProgress) {
  const total = ranges.reduce((s, [a, b]) => s + (b - a), 0);
  const ext = path.extname(o.output);
  const dir = await fs.mkdtemp('trimly-cut-');
  try {
    const parts = [];
    let done = 0;
    for (let k = 0; k < ranges.length; k++) {
      const part = path.join(dir, `part${k}${ext}`);
      const { args, dur } = buildArgs({ ...o, ranges: [ranges[k]], output: part });
      await runFfmpeg(args, { duration: dur, jobs, onProgress: (v) => onProgress?.((done + v * dur) / total * 0.97) });
      done += dur;
      parts.push(part);
    }
    const list = path.join(dir, 'list.ffconcat');
    await fs.writeText(list, 'ffconcat version 1.0\n' + parts.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\n`).join(''));
    // -copyts: 각 조각의 시각을 그대로 써야 영상이 소리보다 수십 ms 밀리지 않음
    const args = ['-f', 'concat', '-safe', '0', '-i', list, '-map', '0', '-c', 'copy', '-copyts'];
    if (FORMATS[o.format].faststart) args.push('-movflags', movflags(FORMATS[o.format]));
    args.push(o.output);
    await runFfmpeg(args, { jobs });
    onProgress?.(1);
  } finally {
    await fs.rm(dir);
  }
}

const fileSize = async (p) => ((await fs.stat(p)) || { size: 0 }).size;

async function exportMedia(o, jobs, onProgress) {
  if (path.resolve(o.input).toLowerCase() === path.resolve(o.output).toLowerCase()) {
    throw new Error(t('err.overwrite'));
  }
  const p = plan(o);
  if (p.error) throw new Error(p.error);
  if (p.video === 'copy') {
    // 스트림 복사: 각 구간 시작을 직전 키프레임으로 옮겨 영상·소리가 같은 지점에서 시작하게 함.
    // (안 그러면 앞부분 차이가 edit list로만 기록돼, 이를 무시하는 플레이어에서 싱크가 어긋남)
    // +1ms: 소수점 반올림으로 키프레임보다 앞을 가리켜 한 GOP 더 앞으로 가는 것을 방지
    const snapped = [];
    for (const [a, b] of normRanges(o)) {
      const k = await keyframeBefore(o.input, a);
      snapped.push([k > 0 ? Math.min(b - 0.02, k + 0.001) : 0, b]);
    }
    o = { ...o, ranges: snapped };
  }
  const ranges = normRanges(o);
  const run = async (opts) => {
    if (ranges.length > 1 && (p.video === 'copy' || (!p.video && p.audio === 'copy'))) {
      await copyConcat(opts, ranges, jobs, onProgress);
    } else {
      const { args, dur } = buildArgs(opts);
      await runFfmpeg(args, { duration: dur, onProgress, jobs });
    }
  };
  // 용량 제한이 있으면 결과 크기를 확인하고, 넘으면 비트레이트를 낮춰 다시 (최대 3번)
  const runSized = async (opts) => {
    await run(opts);
    if (!p.vbitrate) return {};
    const limit = Number(opts.sizeLimit) * 1024 * 1024;
    let scale = 1;
    for (let tries = 0; tries < 3; tries++) {
      const size = await fileSize(opts.output);
      if (size <= limit) return {};
      scale *= (limit / size) * 0.93;
      await run({ ...opts, sizeScale: scale });
    }
    return { overLimit: (await fileSize(opts.output)) > limit };
  };
  try {
    try {
      return { fellBack: false, ...(await runSized(o)) };
    } catch (e) {
      // GPU 인코딩이 실패하면 CPU로 한 번 더
      if (e.canceled || !p.hw) throw e;
      await fs.rm(o.output);
      return { fellBack: true, ...(await runSized({ ...o, hw: null })) };
    }
  } catch (e) {
    await fs.rm(o.output);
    throw e;
  }
}

TB.exporter = { FORMATS, plan, buildArgs, exportMedia, normRanges };
})();
