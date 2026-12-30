'use strict';
/* 本地转码兜底：网盘 4K 文件多为 MKV/HEVC/AC3，手机 Exo 硬解能播，
 * Chromium <video> 解不了（黑屏/直接报错，玩偶夸克《炼气十万年》实测）。
 * 原生播放失败时把本地代理流喂给内置 ffmpeg：H264+AAC 只换封装
 * （remux，秒出不损画质），其余转 H264+AAC，输出 HLS 给 hls.js。
 * 输入只认本机代理地址（127.0.0.1/localhost），不接受外部 URL，
 * 避免渲染进程拿它当任意地址下载器。
 *
 * 2026-12-26 修「转码慢、一直重复转码、转出来只有十几秒」：
 * - 播放列表改 event 类型：旧版无 ENDLIST 的直播式列表，hls.js 按直播
 *   跳到转码边缘前约 12 秒起播，播十几秒就追上边缘卡住、反复重拉，
 *   看着像只转出十几秒。event 列表从头播、时长随转码增长。
 * - 转码提速：ultrafast+zerolatency、2 秒分片、先攒 3 片（6 秒）再开播，
 *   保证转码跑在播放前面；探针减小 probesize 不再整段下载。
 * - 同一地址重复请求复用已有会话（含已转完的），不再从头重转；
 *   硬解失败自动降级软解 720p 重试一次。
 * - HLS 本身是 H264+AAC 时播放失败多半是网络问题，不再无谓 remux
 *   一遍拖慢换线（黑屏除外，换封装可能修时间戳）。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

function ffmpegExe() {
  if (process.env.ORANGE_FFMPEG) return process.env.ORANGE_FFMPEG;
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe'));
  }
  candidates.push(path.join(__dirname, '..', 'ffmpeg-runtime', 'ffmpeg.exe'));
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (_) {}
  }
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
}

function isLocalStreamUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    return /^https?:$/.test(u.protocol)
      && ['127.0.0.1', 'localhost', '0.0.0.0'].includes(u.hostname);
  } catch (_) { return false; }
}

/** 输入是不是 HLS 播放列表（代理地址把真实地址编码在 url 参数里）。 */
function isHlsInput(raw) {
  let s = String(raw || '');
  try { s = decodeURIComponent(s); } catch (_) {}
  return /\.m3u8(\?|&|$)/i.test(s) || /do=m3u8/i.test(s);
}

/** 解析 ffmpeg -i 的 stderr：拿到视频/音频编码名（小写）与分辨率。 */
function parseCodecs(text) {
  const s = String(text || '');
  const v = s.match(/Stream #\d+:\d+[^\n]*?: Video: ([a-z0-9_]+)/i);
  const a = s.match(/Stream #\d+:\d+[^\n]*?: Audio: ([a-z0-9_]+)/i);
  const dim = s.match(/Video:[^\n]*?,\s*(\d{3,5})x(\d{3,5})/i);
  return {
    video: v ? v[1].toLowerCase() : '',
    audio: a ? a[1].toLowerCase() : '',
    width: dim ? Number(dim[1]) : 0,
    height: dim ? Number(dim[2]) : 0,
  };
}

/** H264 视频 + Chromium 能吃的音频（aac/mp3/opus/无音频）只换封装。
 * 但 4K 原样换封装等于把 4K 高码率原封不动喂 Chromium，解码+缓冲
 * 都吃紧、播着卡（网盘 4K 文件常见）；超过 1080p 一律降转 1080p。 */
function chooseMode(codecs) {
  if (codecs.video === 'h264' && !(codecs.width > 1920)
    && ['', 'aac', 'mp3', 'opus', 'vorbis'].includes(codecs.audio)) return 'remux';
  return 'transcode';
}

function buildArgs(input, dir, mode, opts = {}) {
  const hwaccel = opts.hwaccel !== false;
  const maxWidth = opts.maxWidth || 1920;
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (mode === 'transcode' && hwaccel) args.push('-hwaccel', 'auto');
  args.push(
    // 探针别整段下载：小 probesize 够认编码，起播快几秒
    '-probesize', '2M', '-analyzeduration', '2000000',
    // 上游断流自动重连，别转十几秒就 EOF 结束整集。
    // 注意不能加 -reconnect_streamed：服务器不认 Range 回 200 时
    // ffmpeg 会对播放列表无限重连空转，永远不出分片（实测）
    '-reconnect', '1', '-reconnect_delay_max', '5',
    '-rw_timeout', '20000000',
    '-i', input, '-map', '0:v:0', '-map', '0:a:0?',
  );
  if (mode === 'remux') {
    args.push('-c', 'copy');
  } else {
    args.push(
      // 4K 转 1080p 封顶；ultrafast+zerolatency 保证转速跑在播放前面，
      // veryfast 在笔记本上转 HEVC 跟不上实时，播十几秒就追上边缘卡住
      '-vf', `scale='min(${maxWidth},iw)':-2`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
      // ultrafast+纯 crf 码率冲得很高（复杂画面 20Mbps+），分片巨大、
      // 缓冲攒不住就卡；限住峰值码率，画质损失小、播放稳得多
      '-crf', '24',
      '-maxrate', maxWidth > 1280 ? '10M' : '6M',
      '-bufsize', maxWidth > 1280 ? '20M' : '12M',
      '-pix_fmt', 'yuv420p', '-profile:v', 'high',
      // 2 秒一个关键帧对齐 2 秒分片，分片切得干净、起播攒片快
      '-force_key_frames', 'expr:gte(t,n_forced*2)',
      '-g', '250', '-keyint_min', '25', '-sc_threshold', '0',
      '-c:a', 'aac', '-b:a', '160k', '-ac', '2',
      '-af', 'aresample=async=1',
    );
  }
  args.push(
    '-avoid_negative_ts', 'make_zero',
    // event 列表：从头播、时长随转码增长；直播式列表会被 hls.js
    // 跳到边缘前十几秒起播，播完就卡、反复重拉像重复转码
    '-f', 'hls', '-hls_time', '2', '-hls_list_size', '0',
    '-hls_playlist_type', 'event',
    '-hls_flags', 'independent_segments+temp_file',
    '-hls_segment_filename', path.join(dir, 'seg%05d.ts'),
    path.join(dir, 'index.m3u8'),
  );
  return args;
}

class Transcoder {
  constructor(opts = {}) {
    this.exe = opts.exe || ffmpegExe();
    this.baseDir = opts.baseDir || path.join(os.tmpdir(), 'orange-transcode');
    this.session = null; // {id, dir, child, input, mode, codecs, stderr, exited}
  }

  probe(input, timeoutMs = 12000) {
    return new Promise((resolve) => {
      let out = '';
      let done = false;
      const finish = (codecs) => { if (!done) { done = true; resolve(codecs); } };
      let child;
      try {
        child = spawn(this.exe, [
          '-hide_banner', '-nostdin',
          '-probesize', '2M', '-analyzeduration', '2000000',
          '-rw_timeout', '10000000',
          '-i', input,
        ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (_) { finish({ video: '', audio: '' }); return; }
      const timer = setTimeout(() => { try { child.kill(); } catch (_) {} finish(parseCodecs(out)); }, timeoutMs);
      child.stderr.on('data', (d) => { out += d; });
      child.stderr.on('error', () => {});
      child.on('error', () => { clearTimeout(timer); finish({ video: '', audio: '' }); });
      child.on('close', () => { clearTimeout(timer); finish(parseCodecs(out)); });
    });
  }

  stop() {
    const s = this.session;
    this.session = null;
    if (!s) return;
    try { s.child.kill(); } catch (_) {}
    fs.rm(s.dir, { recursive: true, force: true }, () => {});
  }

  segmentCount(session) {
    try {
      const text = fs.readFileSync(path.join(session.dir, 'index.m3u8'), 'utf8');
      return (text.match(/\.ts/g) || []).length;
    } catch (_) { return 0; }
  }

  /**
   * 启动转码会话，等攒够 3 个分片（约 6 秒）再返回，播放器挂上
   * 就有缓冲、转码继续在前面跑。同一地址已有会话（含已转完的
   * 完整列表）直接复用，不从头重复转。失败抛错带 ffmpeg 尾巴。
   */
  async start(input, opts = {}) {
    if (!isLocalStreamUrl(input)) throw new Error('转码只支持本地代理流');
    const waitMs = opts.waitMs || 45000;
    const cur = this.session;
    if (cur && cur.input === input && this.segmentCount(cur) >= 1
      && (!cur.exited || cur.exitCode === 0)) {
      return { id: cur.id, mode: cur.mode, codecs: cur.codecs, reused: true };
    }
    this.stop();
    const codecs = await this.probe(input);
    const mode = chooseMode(codecs);
    // HLS 本身编码兼容还播不了，多半网络/分片问题，remux 一遍只会
    // 更慢还重复；直接报错让上层换线。黑屏（时间戳问题）除外。
    if (mode === 'remux' && isHlsInput(input) && opts.reason !== 'black') {
      throw new Error('编码本身兼容，不用转码');
    }
    // 第一趟硬解 1080p；出不了片（硬解/滤镜不兼容）降级软解 720p 再试
    const attempts = mode === 'transcode'
      ? [{ hwaccel: true, maxWidth: 1920 }, { hwaccel: false, maxWidth: 1280 }]
      : [{ hwaccel: false, maxWidth: 1920 }];
    let lastErr = null;
    for (const attempt of attempts) {
      try {
        return await this.runOnce(input, mode, codecs, attempt, waitMs);
      } catch (e) {
        lastErr = e;
        if (this.session && this.session.input === input) this.stop();
      }
    }
    throw lastErr || new Error('转码失败');
  }

  async runOnce(input, mode, codecs, attempt, waitMs) {
    const id = crypto.randomBytes(6).toString('hex');
    const dir = path.join(this.baseDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const child = spawn(this.exe, buildArgs(input, dir, mode, attempt),
      { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const session = {
      id, dir, child, input, mode, codecs, stderr: '', exited: false, exitCode: null,
    };
    this.session = session;
    child.stderr.on('data', (d) => { session.stderr = (session.stderr + d).slice(-2000); });
    child.stderr.on('error', () => {});
    child.on('error', (e) => { session.exited = true; session.stderr += e.message; });
    child.on('close', (code) => { session.exited = true; session.exitCode = code; });
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (this.session !== session) throw new Error('转码已被新的播放取代');
      const segs = this.segmentCount(session);
      // 攒够 6 秒再开播；已转完（短片）有片就开播
      if (segs >= 3 || (session.exited && segs >= 1)) {
        return { id, mode, codecs };
      }
      if (session.exited) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    // 等太久但已有分片：先开播别干等，转码在后面继续追
    if (this.session === session && this.segmentCount(session) >= 1) {
      return { id, mode, codecs };
    }
    const tail = session.stderr.trim().split('\n').slice(-2).join(' ');
    throw new Error(`转码失败${tail ? `：${tail}` : ''}`);
  }

  /** 给本地代理服务器用的文件读取：只认当前会话的播放列表/分片名。 */
  fileFor(id, name) {
    const s = this.session;
    if (!s || s.id !== id) return null;
    if (!/^(index\.m3u8|seg\d{5}\.ts)$/.test(name)) return null;
    const file = path.join(s.dir, name);
    return fs.existsSync(file) ? file : null;
  }
}

module.exports = {
  Transcoder, ffmpegExe, isLocalStreamUrl, isHlsInput, parseCodecs, chooseMode, buildArgs,
};
