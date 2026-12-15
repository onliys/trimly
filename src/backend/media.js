'use strict';
// ffmpeg / ffprobe 실행: 분석, 썸네일, 미리듣기 오디오, 미리보기 영상, GPU 인코더 확인
(() => {
  const { path, spawn, kill, exec } = TB.host;
  const { t } = TB.i18n;

  const FFMPEG = 'ffmpeg';
  const FFPROBE = 'ffprobe';

  const toUrl = (p) => TB.host.url(p);

  function lastLines(text, n = 6) {
    return text.trim().split(/\r?\n/).slice(-n).join('\n');
  }

  /** ffmpeg 실행. jobs(Set)에 넣어두면 외부에서 kill 가능. onProgress(0~1) */
  function runFfmpeg(args, { duration, onProgress, jobs } = {}) {
    return new Promise((resolve, reject) => {
      const full = ['-hide_banner', '-nostdin', '-y'];
      if (onProgress) full.push('-progress', 'pipe:1', '-nostats');
      full.push(...args);
      const onLine = onProgress ? (raw) => {
        const line = raw.trim();
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m && duration > 0) onProgress(Math.max(0, Math.min(1, Number(m[1]) / 1e6 / duration)));
      } : null;
      const p = spawn(FFMPEG, full, { onLine });
      jobs?.add(p);
      p.done.then((r) => {
        jobs?.delete(p);
        if (p.canceledByUser) reject(Object.assign(new Error(t('err.canceled')), { canceled: true }));
        else if (r.code === 0) resolve();
        else reject(new Error(lastLines(r.stderr) || t('err.ffmpegCode', { code: r.code })));
      }, (e) => { jobs?.delete(p); reject(e); });
    });
  }

  function killJob(p) {
    if (!p || p.exitCode !== null) return;
    p.canceledByUser = true;
    kill(p);
  }

  function parseRate(r) {
    if (!r || r === '0/0') return 0;
    const [a, b] = r.split('/').map(Number);
    return b ? a / b : a;
  }

  async function probe(file) {
    const r = await exec(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
    if (!r.ok) throw new Error(lastLines(String(r.stderr || t('err.probe'))));
    let j;
    try { j = JSON.parse(r.stdout); } catch { throw new Error(t('err.probe')); }
    const streams = j.streams || [];
    const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    const audio = streams.filter((s) => s.codec_type === 'audio').map((s, i) => ({
      index: i,
      codec: s.codec_name || '?',
      channels: s.channels || 0,
      layout: s.channel_layout || '',
      sampleRate: Number(s.sample_rate) || 0,
      lang: (s.tags && (s.tags.language || s.tags.LANGUAGE)) || '',
      title: (s.tags && (s.tags.title || s.tags.TITLE || s.tags.handler_name)) || '',
      isDefault: !!(s.disposition && s.disposition.default),
    }));
    const fmt = j.format || {};
    const duration = Number(fmt.duration) || Number(v && v.duration) || 0;
    let fps = v ? parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate) : 0;
    if (fps > 1000) fps = parseRate(v.r_frame_rate);
    return {
      path: file,
      name: path.basename(file),
      url: toUrl(file),
      size: Number(fmt.size) || 0,
      container: (fmt.format_long_name || fmt.format_name || '').split(',')[0],
      duration,
      hasVideo: !!v,
      width: v ? v.width : 0,
      height: v ? v.height : 0,
      fps: Math.round(fps * 1000) / 1000,
      videoCodec: v ? v.codec_name : '',
      audio,
    };
  }

  async function ffprobeJson(args) {
    const r = await exec(FFPROBE, ['-v', 'error', '-of', 'json', ...args]);
    if (!r.ok) return null;
    try { return JSON.parse(r.stdout); } catch { return null; }
  }

  /**
   * t(초, 파일 시작 기준) 이하에서 가장 가까운 영상 키프레임 시각. 못 찾으면 t.
   * 스트림 복사로 자를 때 영상·소리 시작을 키프레임에 맞추면, 편집 목록(edit list)을
   * 무시하는 플레이어에서도 싱크가 어긋나지 않습니다.
   */
  async function keyframeBefore(file, t) {
    if (t <= 0.001) return 0;
    const f = await ffprobeJson(['-show_entries', 'format=start_time', file]);
    const st = Number(f && f.format && f.format.start_time) || 0;
    for (const back of [30, Infinity]) {
      const from = Math.max(0, st + t - back);
      const j = await ffprobeJson(['-select_streams', 'v:0', '-read_intervals', `${from.toFixed(3)}%${(st + t + 0.5).toFixed(3)}`,
        '-show_entries', 'packet=pts_time,dts_time,flags', file]);
      let best = -1;
      for (const pk of (j && j.packets) || []) {
        if (!String(pk.flags || '').startsWith('K')) continue;
        const ts = Number(pk.pts_time !== undefined && pk.pts_time !== 'N/A' ? pk.pts_time : pk.dts_time) - st;
        if (Number.isFinite(ts) && ts <= t + 0.002 && ts > best) best = ts;
      }
      if (best >= 0) return best;
      if (from <= 0) break;
    }
    return t;
  }

  async function thumbnails(file, duration, count, dir, jobs) {
    const times = Array.from({ length: count }, (_, i) => ((i + 0.5) * duration) / count);
    const results = new Array(count).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < count) {
        const i = next++;
        const out = path.join(dir, `thumb_${i}.jpg`);
        try {
          await runFfmpeg(['-ss', times[i].toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=-2:96', '-q:v', '5', out], { jobs });
          results[i] = toUrl(out);
        } catch (e) {
          if (e.canceled) return;
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    return results;
  }

  // 브라우저가 그대로 재생할 수 있는 코덱 → 재인코딩 없이 복사할 컨테이너
  const COPY_EXT = { aac: 'm4a', alac: 'm4a', mp3: 'mp3', opus: 'webm', vorbis: 'webm', flac: 'flac' };
  // 변환이 필요할 때: Opus 최고속 설정 (AAC보다 약 4배 빠름)
  const PREVIEW_ENC = ['-c:a', 'libopus', '-b:a', '96k', '-compression_level', '0', '-ac', '2'];

  /**
   * 미리듣기용으로 각 오디오 트랙을 개별 파일로 추출.
   *  - 재생 가능한 코덱: 스트림 복사 (모두 한 프로세스, 파일을 한 번만 읽음 → 매우 빠름)
   *  - 그 외(AC3, DTS, PCM 등): 트랙마다 별도 프로세스로 병렬 변환
   */
  async function extractAudio(file, codecs, duration, dir, jobs, onProgress) {
    const outs = new Array(codecs.length);
    const copyIdx = [];
    const encIdx = [];
    codecs.forEach((c, i) => (COPY_EXT[c] ? copyIdx : encIdx).push(i));

    const tasks = [];
    const prog = new Array(1 + encIdx.length).fill(0);
    const weight = [copyIdx.length ? 0.15 : 0, ...encIdx.map(() => 1)];
    const report = () => {
      if (!onProgress) return;
      const w = weight.reduce((a, b) => a + b, 0) || 1;
      onProgress(prog.reduce((a, p, k) => a + p * weight[k], 0) / w);
    };

    const copyTask = async (encodeFallback) => {
      const args = ['-i', file];
      for (const i of copyIdx) {
        const out = path.join(dir, `audio_${i}.${encodeFallback ? 'webm' : COPY_EXT[codecs[i]]}`);
        outs[i] = out;
        args.push('-map', `0:a:${i}`, '-vn', '-sn', '-dn');
        if (encodeFallback) args.push(...PREVIEW_ENC);
        else args.push('-c:a', 'copy');
        args.push(out);
      }
      await runFfmpeg(args, { duration, jobs, onProgress: (v) => { prog[0] = v; report(); } });
    };
    if (copyIdx.length) {
      tasks.push(copyTask(false).catch((e) => {
        if (e.canceled) throw e;
        return copyTask(true); // 복사가 안 되면 변환으로 재시도
      }));
    }
    encIdx.forEach((i, k) => {
      const out = path.join(dir, `audio_${i}.webm`);
      outs[i] = out;
      tasks.push(runFfmpeg(['-i', file, '-map', `0:a:${i}`, '-vn', '-sn', '-dn',
        ...PREVIEW_ENC, out],
      { duration, jobs, onProgress: (v) => { prog[k + 1] = v; report(); } }));
    });

    await Promise.all(tasks);
    return outs.map(toUrl);
  }

  /** 브라우저에서 재생할 수 없는 코덱용 미리보기 영상 생성 */
  async function makeProxy(file, duration, dir, jobs, onProgress) {
    const out = path.join(dir, 'proxy.mp4');
    await runFfmpeg(['-i', file, '-map', '0:v:0', '-an', '-vf', "scale=-2:'min(720,ih)'",
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-g', '15', '-pix_fmt', 'yuv420p', out],
    { duration, onProgress, jobs });
    return toUrl(out);
  }

  /** GPU 하드웨어 인코더 사용 가능 여부 (작은 테스트 인코딩으로 확인) */
  async function detectHwEncoders() {
    const test = async (enc) => (await exec(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.2',
      '-c:v', enc, '-f', 'null', '-'], { timeout: 15000 })).ok;
    const [nvenc, qsv, amf] = await Promise.all([test('h264_nvenc'), test('h264_qsv'), test('h264_amf')]);
    return { nvenc, qsv, amf };
  }

  let ffVer = null;
  async function ffmpegVersion() {
    if (ffVer) return ffVer;
    const r = await exec(FFMPEG, ['-version']);
    ffVer = (r.ok && (/ffmpeg version (\S+)/.exec(r.stdout) || [])[1]) || '?';
    return ffVer;
  }

  TB.media = {
    FFMPEG, FFPROBE, runFfmpeg, probe, keyframeBefore, thumbnails, extractAudio, makeProxy, killJob, detectHwEncoders, ffmpegVersion,
  };
})();
