'use strict';
// 本地流代理（播放防卡顿版）：
// - 上游 keep-alive 连接池：分片不再每片新建 TCP/TLS（旧版每片握手，延迟全叠在播放上）
// - m3u8 分片预取+缓存：播当前片时并行预取后面 3 片，hls.js 请求时直接命中缓存
// - mp4 大 Range 并行分片拉取：4 连接各拉 2MB 按序拼回，单连接被 CDN 限速时不卡
// - 客户端断开立即掐上游：切集/拖动后旧流不再白占带宽
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { rewriteM3u8, filterAdSegments, isPlaceholderImage } = require('./core');
const { spawn } = require('child_process');
let ffmpegExePath = '';
try { ffmpegExePath = require('./transcode').ffmpegExe(); } catch (_) {}

// webp/avif 海报转 jpg（原生版 WinUI 解不了 webp）：内置 ffmpeg 管道转
function webpToJpeg(buf) {
  return new Promise((resolve) => {
    if (!ffmpegExePath) { resolve(null); return; }
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const ff = spawn(ffmpegExePath,
        ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'],
        { windowsHide: true });
      const chunks = [];
      const timer = setTimeout(() => { try { ff.kill(); } catch (_) {} finish(null); }, 8000);
      ff.stdout.on('data', (c) => chunks.push(c));
      ff.on('error', () => { clearTimeout(timer); finish(null); });
      ff.on('close', (code) => {
        clearTimeout(timer);
        const out = Buffer.concat(chunks);
        finish(code === 0 && out.length > 100 && out[0] === 0xff && out[1] === 0xd8 ? out : null);
      });
      ff.stdin.on('error', () => {});
      ff.stdin.end(buf);
    } catch (_) { finish(null); }
  });
}

// 内存缓存封顶 48MB（原 96MB）：分片预取 4 片+海报够用，任务管理器里少占一截；
// 海报有落盘缓存兜底，淘汰了读盘秒出不降速
const CACHE_MAX_BYTES = 48 * 1024 * 1024;
const CACHE_ENTRY_MAX = 8 * 1024 * 1024;
const PREFETCH_VOD = 6; // 预取后续 6 片，卡顿衔接更稳
const PREFETCH_LIVE = 3;
// 预取并发 4（v1.0.13 改回第一版聚合方式）：剧踪热播线是 3000k
// 码率、单片约 1.5MB，CDN 单连接限速时一条连接喂不满 3Mbps，
// 必须靠多条预取连接并行聚合带宽，正式请求命中缓存秒出。
// v1.0.12 限并发 2 + 正式片到达取消其它预取“让路”，实测（限速
// 上游集成 A/B）每片都把已下载一半的预取作废重拉，上游流量浪费
// 近一倍、有效吞吐只剩码率的 31%，真机播到 23:45 仍卡。不要再
// 取消在途预取，也不要正式片另开一条重复下载同一片。
const PREFETCH_CONCURRENCY = 4;
// 网盘大文件（夸克/阿里等单连接限速明显）：连接开多并行拉，
// 任一连接被限速不拖住整条流；单次多给一些，播放器少重新发 Range。
const RANGE_CHUNK = 2 * 1024 * 1024;
const RANGE_WINDOW = 6;
const RANGE_SERVE_CAP = 32 * 1024 * 1024;

const httpAgent = new http.Agent({
  keepAlive: true, maxSockets: 32, maxFreeSockets: 16, timeout: 60000, scheduling: 'lifo',
});
const httpsAgent = new https.Agent({
  keepAlive: true, maxSockets: 32, maxFreeSockets: 16, timeout: 60000, scheduling: 'lifo',
});

function upstreamRequest(url, headers, range, redirects = 5, timeoutMs = 60000, useDefaultAgent = false) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { reject(e); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const reqHeaders = { ...headers };
    if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'accept-encoding')) {
      reqHeaders['Accept-Encoding'] = 'identity';
    }
    if (range) reqHeaders.Range = range;
    const req = lib.request(u, {
      method: 'GET',
      headers: reqHeaders,
      rejectUnauthorized: false,
      agent: useDefaultAgent ? undefined : (u.protocol === 'https:' ? httpsAgent : httpAgent),
      autoSelectFamily: true,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        resolve(upstreamRequest(new URL(res.headers.location, url).toString(), headers, range, redirects - 1, timeoutMs));
        return;
      }
      resolve({ res, finalUrl: url, req });
    });
    req.on('socket', (socket) => { try { socket.setNoDelay(true); } catch (_) {} });
    req.on('error', (e) => {
      // 个别 CDN 对 keepAlive 复用连接 TLS 握手异常（EPROTO wrong
      // version，剧踪 XG 线实测）：换默认 agent 新连接重试一次
      if (e && e.code === 'EPROTO' && !useDefaultAgent) {
        resolve(upstreamRequest(url, headers, range, redirects, timeoutMs, true));
        return;
      }
      reject(e);
    });
    // socket 空闲超时：CDN 偶尔停顿别 30 秒就掐断整条流
    req.setTimeout(timeoutMs, () => req.destroy(new Error('上游超时')));
    req.end();
  });
}

function collect(res, cap, onData) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    res.on('data', (c) => {
      size += c.length;
      if (onData) onData(size);
      if (cap && size > cap) { res.destroy(); reject(new Error('too large')); return; }
      chunks.push(c);
    });
    res.on('end', () => resolve(Buffer.concat(chunks)));
    res.on('error', reject);
  });
}

function createStreamHandler({ proxyUrlFor, userAgent, fetchImpl, posterCacheDir }) {
  const cache = new Map(); // key -> {buf, contentType, size}
  const inflight = new Map(); // key -> 预取任务 {promise,reqs,abort,cancelled}
  const imageInflight = new Map(); // 海报 key -> Promise<{entry,noCache}|null>，同图并发只拉一次
  const playlists = new Map(); // segKey -> {urls, headers, live}
  const seenPlaylists = new Set(); // 已见清单地址：重拉同清单不取消预取
  let cacheBytes = 0;

  const keyOf = (url, headers) => `${url}\n${JSON.stringify(headers || {})}`;

  function cachePut(key, entry) {
    if (!entry || entry.buf.length > CACHE_ENTRY_MAX) return;
    const old = cache.get(key);
    if (old) cacheBytes -= old.size;
    cache.delete(key);
    cache.set(key, entry);
    cacheBytes += entry.size;
    while (cacheBytes > CACHE_MAX_BYTES && cache.size > 1) {
      const [k, v] = cache.entries().next().value;
      cache.delete(k);
      cacheBytes -= v.size;
    }
  }
  function cacheGet(key) {
    const entry = cache.get(key);
    if (!entry) return null;
    cache.delete(key);
    cache.set(key, entry); // LRU 触摸
    return entry;
  }

  // 海报落盘缓存：内存 LRU 重启就没、代理端口每次变 Chromium 缓存也失效，
  // 首屏海报每次冷启动全重下。落盘后重启直接读盘秒出（7 天过期、200MB 上限）。
  const POSTER_DISK_MAX = 200 * 1024 * 1024;
  const POSTER_TTL_MS = 7 * 24 * 3600 * 1000;
  let posterWrites = 0;
  function posterDir() {
    try { return typeof posterCacheDir === 'function' ? posterCacheDir() : posterCacheDir; }
    catch (_) { return ''; }
  }
  function posterFile(key) {
    const dir = posterDir();
    if (!dir) return '';
    return path.join(dir, crypto.createHash('sha1').update(key).digest('hex'));
  }
  // webp/avif 原生版 WinUI 解不了，缓存里有也当没有、重新找 jpg
  const isWebpBuf = (buf, type) => /image\/(webp|avif)/i.test(type || '')
    || (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF'
      && buf.subarray(8, 12).toString('latin1') === 'WEBP');
  async function posterDiskGet(key) {
    const file = posterFile(key);
    if (!file) return null;
    try {
      const [buf, metaRaw] = await Promise.all([
        fs.promises.readFile(file),
        fs.promises.readFile(`${file}.json`, 'utf8').catch(() => '{}'),
      ]);
      if (buf.length < 100) return null;
      const meta = JSON.parse(metaRaw || '{}');
      const savedAt = Number(meta.savedAt) || (await fs.promises.stat(file)).mtimeMs;
      if (Date.now() - savedAt > POSTER_TTL_MS) return null;
      if (isWebpBuf(buf, meta.contentType || '')) return null;
      if (isPlaceholderImage(buf, meta.url || '')) {
        fs.promises.unlink(file).catch(() => {});
        fs.promises.unlink(`${file}.json`).catch(() => {});
        return null;
      }
      return { buf, contentType: meta.contentType || 'image/jpeg', size: buf.length };
    } catch (_) { return null; }
  }
  function posterDiskPut(key, entry) {
    const file = posterFile(key);
    if (!file) return;
    (async () => {
      try {
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(`${file}.tmp`, entry.buf);
        await fs.promises.rename(`${file}.tmp`, file);
        await fs.promises.writeFile(`${file}.json`,
          JSON.stringify({ contentType: entry.contentType, url: entry.url || '', savedAt: Date.now() }));
        posterWrites += 1;
        if (posterWrites % 50 === 0) {
          const dir = path.dirname(file);
          const names = await fs.promises.readdir(dir);
          const files = [];
          let total = 0;
          for (const name of names) {
            if (name.endsWith('.json') || name.endsWith('.tmp')) continue;
            const fp = path.join(dir, name);
            const st = await fs.promises.stat(fp).catch(() => null);
            if (st) { files.push({ fp, size: st.size, mtime: st.mtimeMs }); total += st.size; }
          }
          files.sort((a, b) => a.mtime - b.mtime);
          for (const f of files) {
            if (total <= POSTER_DISK_MAX) break;
            await fs.promises.unlink(f.fp).catch(() => {});
            await fs.promises.unlink(`${f.fp}.json`).catch(() => {});
            total -= f.size;
          }
        }
      } catch (_) { /* 落盘失败不影响出图 */ }
    })();
  }

  // 预取一个分片进缓存（已缓存/已在拉则跳过）。失败静默，正式请求时会自己拉。
  // 限并发排队：同时最多 4 条预取连接并行聚合带宽（见上）。
  const prefetchQueue = [];
  let prefetchActive = 0;
  function pumpPrefetch() {
    while (prefetchActive < PREFETCH_CONCURRENCY && prefetchQueue.length) {
      const task = prefetchQueue.shift();
      task.queued = false;
      if (task.cancelled) continue;
      prefetchActive += 1;
      task.run().finally(() => { prefetchActive -= 1; pumpPrefetch(); });
    }
  }
  function prefetch(url, headers) {
    const key = keyOf(url, headers);
    if (cache.has(key)) return Promise.resolve(cache.get(key));
    const existing = inflight.get(key);
    if (existing) return existing.promise;
    const task = {
      key, url, headers, reqs: new Set(), cancelled: false, queued: true, promise: null, run: null,
      abort() {
        this.cancelled = true;
        for (const r of this.reqs) { try { r.destroy(); } catch (_) {} }
      },
    };
    task.promise = new Promise((resolve) => { task.resolve = resolve; });
    task.run = async () => {
      try {
        if (task.cancelled) { task.resolve(null); return; }
        const { res, req } = await upstreamRequest(
          url, { 'User-Agent': userAgent, ...headers }, null, 5, 10000);
        task.reqs.add(req);
        if (task.cancelled) { try { req.destroy(); } catch (_) {} task.resolve(null); return; }
        if (res.statusCode !== 200) { res.resume(); task.resolve(null); return; }
        const declared = Number(res.headers['content-length'] || 0);
        if (declared > CACHE_ENTRY_MAX) { res.destroy(); task.resolve(null); return; }
        // 预取总时限 20 秒：慢滴连接别长期占着预取槽和带宽
        const deadline = setTimeout(() => { try { req.destroy(); } catch (_) {} }, 20000);
        try {
          const buf = await collect(res, CACHE_ENTRY_MAX);
          if (declared && buf.length !== declared) { task.resolve(null); return; }
          const entry = { buf, contentType: res.headers['content-type'] || '', size: buf.length };
          if (!task.cancelled) cachePut(key, entry);
          task.resolve(task.cancelled ? null : entry);
        } finally { clearTimeout(deadline); }
      } catch (_) {
        task.resolve(null);
      } finally {
        if (inflight.get(key) === task) inflight.delete(key);
      }
    };
    inflight.set(key, task);
    prefetchQueue.push(task);
    pumpPrefetch();
    return task.promise;
  }
  // 正式分片让路：取消除它自己以外的在途/排队预取，带宽全给正式片；
  // 正式片交付后 prefetchNext 会重新排后面的片。
  function cancelPrefetchesExcept(exceptKey) {
    for (const task of [...inflight.values()]) {
      if (task.key === exceptKey) continue;
      task.abort();
      if (task.queued) {
        // 排队任务被取消后 run 永远不会执行，必须手动收尾，
        // 否则正式请求加入这个死 promise 要等竞速计时才自救
        task.queued = false;
        if (inflight.get(task.key) === task) inflight.delete(task.key);
        task.resolve(null);
      }
    }
    for (let i = prefetchQueue.length - 1; i >= 0; i--) {
      if (prefetchQueue[i].key !== exceptKey) prefetchQueue.splice(i, 1);
    }
    pumpPrefetch();
  }

  function prefetchNext(url, headers) {
    const pl = playlists.get(keyOf(url, headers));
    if (!pl) return;
    const idx = pl.urls.indexOf(url);
    if (idx < 0) return;
    const n = pl.live ? PREFETCH_LIVE : PREFETCH_VOD;
    for (let i = idx + 1; i <= Math.min(idx + n, pl.urls.length - 1); i++) {
      prefetch(pl.urls[i], pl.headers);
    }
  }

  function registerPlaylist(text, finalUrl, headers) {
    const live = !text.includes('#EXT-X-ENDLIST');
    const urls = [];
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      let abs;
      try { abs = new URL(t, finalUrl).toString(); } catch (_) { continue; }
      if (/\.m3u8(\?|$)/i.test(abs)) continue; // 子列表不是分片，不预取
      urls.push(abs);
    }
    if (!urls.length) return { live, urls };
    const pl = { urls, headers, live };
    for (const u of urls) playlists.set(keyOf(u, headers), pl);
    if (playlists.size > 20000) playlists.clear();
    return pl;
  }

  function sendBuffer(res, entry, opts = {}) {
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Content-Type': entry.contentType || 'application/octet-stream',
      'Content-Length': entry.buf.length,
      'Accept-Ranges': 'bytes',
    };
    // 海报给长缓存：回列表/切页不再重下载原图抢播放带宽。
    // 兜底占位图（防盗链页/18 图标）绝不长缓存，否则浏览器钉死一天
    if (opts.noCache) headers['Cache-Control'] = 'no-store';
    else if (/^image\//i.test(entry.contentType || '')) {
      headers['Cache-Control'] = 'public, max-age=86400';
    }
    res.writeHead(200, headers);
    res.end(entry.buf);
  }

  // mp4 等大文件 Range：多连接并行拉 2MB 块、按序写回。
  // 返回 true 表示已处理；false 表示上游不支持 Range，调用方走普通转发（first 已消费需注意）。
  async function handleParallelRange(req, res, targetUrl, headers, start, reqEnd) {
    const firstEnd = start + RANGE_CHUNK - 1;
    const first = await upstreamRequest(targetUrl, headers, `bytes=${start}-${firstEnd}`);
    const cr = String(first.res.headers['content-range'] || '');
    const m = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+)/i);
    if (first.res.statusCode !== 206 || !m) {
      // 上游不支持 Range（回 200 全量）或异常：原样转发这一条，不再并行
      return { handled: false, first };
    }
    const total = Number(m[3]);
    const serveEnd = Math.min(reqEnd == null ? total - 1 : reqEnd, total - 1, start + RANGE_SERVE_CAP - 1);
    const contentType = first.res.headers['content-type'] || 'application/octet-stream';
    res.writeHead(206, {
      'Access-Control-Allow-Origin': '*',
      'Content-Type': contentType,
      'Content-Length': serveEnd - start + 1,
      'Content-Range': `bytes ${start}-${serveEnd}/${total}`,
      'Accept-Ranges': 'bytes',
    });

    const chunkStarts = [];
    for (let s = start; s <= serveEnd; s += RANGE_CHUNK) chunkStarts.push(s);
    const pending = new Map();
    const activeReqs = new Set();
    let aborted = false;
    res.on('close', () => {
      aborted = true;
      for (const r of activeReqs) { try { r.destroy(); } catch (_) {} }
      try { first.req.destroy(); } catch (_) {}
    });

    // 块流式写回，不再整块攒完才给播放器：旧版 collect 满 2MB 才写，
    // 网盘单连接慢时首字节要等几秒、每块都顿一下，看着就是卡。
    // 并行窗口内的块先暂停在 socket 缓冲里，按序逐块放行写回；
    // 块中途断了从已写偏移续拉剩余部分，不整块重来。
    const fetchChunk = (i) => {
      if (pending.has(i)) return pending.get(i);
      const s = chunkStarts[i];
      const e = Math.min(s + RANGE_CHUNK - 1, serveEnd);
      const p = (async () => {
        if (i === 0) { first.res.pause(); return { up: first.res, upReq: first.req }; }
        for (let attempt = 0; attempt < 2; attempt++) {
          const { res: up, req: upReq } = await upstreamRequest(targetUrl, headers, `bytes=${s}-${e}`);
          if (up.statusCode !== 206) { up.resume(); continue; }
          up.pause();
          return { up, upReq };
        }
        throw new Error('chunk failed');
      })();
      p.catch(() => {});
      pending.set(i, p);
      return p;
    };
    const writeChunk = async (i) => {
      const s = chunkStarts[i];
      const e = Math.min(s + RANGE_CHUNK - 1, serveEnd);
      let written = 0;
      let { up, upReq } = await fetchChunk(i);
      for (;;) {
        activeReqs.add(upReq);
        try {
          await new Promise((resolve, reject) => {
            up.on('data', (c) => {
              written += c.length;
              if (!res.write(c)) {
                up.pause();
                res.once('drain', () => up.resume());
              }
            });
            up.on('end', resolve);
            up.on('error', reject);
            up.resume();
          });
          return;
        } catch (err) {
          if (aborted || res.destroyed || written >= e - s + 1) throw err;
          // 中途断流：从断点续拉这一块剩下的
          const retry = await upstreamRequest(targetUrl, headers,
            `bytes=${s + written}-${e}`);
          if (retry.res.statusCode !== 206) { retry.res.resume(); throw err; }
          up = retry.res; upReq = retry.req;
        } finally {
          activeReqs.delete(upReq);
        }
      }
    };

    try {
      for (let i = 0; i < chunkStarts.length; i++) {
        for (let j = i; j < Math.min(i + RANGE_WINDOW, chunkStarts.length); j++) fetchChunk(j);
        await writeChunk(i);
        pending.delete(i);
        if (aborted || res.destroyed) return { handled: true };
      }
      res.end();
    } catch (e) {
      if (!aborted && !res.destroyed) res.destroy(e);
    }
    return { handled: true };
  }

  // 海报防盗链兜底（与手机版 loadImage 同一套顺序）：带错 Referer 时图床
  // 直接 403/418，旧版只试一次就空白，还把失败响应带长缓存头，浏览器
  // 缓存一天永久空白。依次换：原头 → 无 Referer → 图片域名 Referer →
  // 豆瓣专用 → okhttp UA → http/https 互换，拿到真图才停。
  async function handleImage(req, res, targetUrl, headersIn, imageWidth) {
    const width = Math.min(1600, Math.max(320, Number(imageWidth) || 540));
    // 缓存键只认图片地址+宽度，不带请求头：同一张海报从首页（带站
    // Referer）和历史页（重启后无站信息、空头）进来必须是同一个键，
    // 否则落盘缓存永远对不上、历史海报每次重启全重下（Gong 真机慢）。
    const key = `${targetUrl}\nw=${width}`;
    const hit = cacheGet(key);
    if (hit && !isWebpBuf(hit.buf, hit.contentType) && !isPlaceholderImage(hit.buf, targetUrl)) { sendBuffer(res, hit); return; }
    let diskHit = await posterDiskGet(key);
    if (!diskHit) {
      // 旧版键（带头/540 宽）落盘的图也认，命中后迁到新键，不白重下
      const legacyKeys = [
        `${keyOf(targetUrl, headersIn || {})}\nw=${width}`,
        `${keyOf(targetUrl, {})}\nw=${width}`,
        `${keyOf(targetUrl, headersIn || {})}\nw=540`,
        `${keyOf(targetUrl, {})}\nw=540`,
        `${targetUrl}\nw=540`,
      ];
      for (const legacyKey of legacyKeys) {
        if (legacyKey === key) continue;
        diskHit = await posterDiskGet(legacyKey);
        if (diskHit) { posterDiskPut(key, diskHit); break; }
      }
    }
    if (diskHit) { cachePut(key, diskHit); sendBuffer(res, diskHit); return; }
    // 同一张海报并发请求（横幅+卡片+背景常同时要）只拉一次，其余等结果，
    // 不再每路各竞速一遍多组头白占带宽、拖慢首屏其他海报
    let task = imageInflight.get(key);
    if (!task) {
      task = fetchImageEntry(key, targetUrl, headersIn, width)
        .catch(() => null)
        .finally(() => imageInflight.delete(key));
      imageInflight.set(key, task);
    }
    const result = await task;
    if (res.destroyed) return;
    if (result) { sendBuffer(res, result.entry, { noCache: result.noCache }); return; }
    // 失败绝不给长缓存：旧版 403 也带 max-age=86400，修好也要等一天
    res.writeHead(502, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    res.end('海报加载失败');
  }

  async function fetchImageEntry(key, targetUrl, headersIn, width) {
    const given = { ...(headersIn || {}) };
    const noReferer = { ...given };
    for (const k of Object.keys(noReferer)) {
      if (/^referer$/i.test(k)) delete noReferer[k];
    }
    let picOrigin = '';
    try { picOrigin = `${new URL(targetUrl).origin}/`; } catch (_) {}
    const attempts = [];
    const seen = new Set();
    const add = (url, headers, kind = 'direct') => {
      const sig = `${url}\n${JSON.stringify(headers)}`;
      if (!seen.has(sig)) { seen.add(sig); attempts.push([url, headers, kind]); }
    };
    // Accept 不带 webp/avif：原生版 WinUI 解不了 webp，海报全空白；
    // given 里的 Accept 也不能盖掉这一条
    add(targetUrl, { 'User-Agent': userAgent, ...given, Accept: 'image/jpeg,image/png,image/gif,image/*;q=0.8,*/*;q=0.5' });
    if (/doubanio\.com/i.test(targetUrl)) {
      add(targetUrl, { 'User-Agent': userAgent, Referer: 'https://movie.douban.com/' });
    }
    add(targetUrl, { 'User-Agent': userAgent, ...noReferer });
    // 国内代理回退（与手机版一致）：好几个源图床国内直连不通、开 VPN
    // 才有海报，weserv/wsrv 图片代理国内可达，排在直连兜底前面试
    if (/^https?:\/\//i.test(targetUrl) && !/weserv\.nl|wsrv\.nl/i.test(targetUrl)) {
      const encoded = encodeURIComponent(targetUrl);
      add(`https://images.weserv.nl/?url=${encoded}&w=${width}&q=85&output=jpg`, { 'User-Agent': userAgent }, 'weserv');
      add(`https://wsrv.nl/?url=${encoded}&w=${width}&q=85&output=jpg`, { 'User-Agent': userAgent }, 'weserv');
    }
    if (picOrigin) add(targetUrl, { 'User-Agent': userAgent, ...noReferer, Referer: picOrigin });
    add(targetUrl, { 'User-Agent': 'okhttp/3.12.0', ...noReferer });
    const swapped = targetUrl.startsWith('https://')
      ? `http://${targetUrl.slice(8)}`
      : targetUrl.startsWith('http://') ? `https://${targetUrl.slice(7)}` : '';
    if (swapped) add(swapped, { 'User-Agent': userAgent, ...noReferer });

    const looksImage = (buf, type) => /^image\//i.test(type || '')
      || (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8)
      || buf.subarray(0, 4).toString('latin1') === '\x89PNG'
      || buf.subarray(0, 4).toString('latin1') === 'GIF8'
      || (buf.subarray(0, 4).toString('latin1') === 'RIFF'
        && buf.subarray(8, 12).toString('latin1') === 'WEBP');
    let fallback = null;
    let done = false;
    let result = null;
    const acceptEntry = (buf, type) => {
      if (done || !buf || buf.length < 100) return false;
      const entry = { buf, contentType: type || 'image/jpeg', size: buf.length };
      // 200 但不是真图（防盗链占位/错误页）：先留兜底，继续换头找真图
      if (!looksImage(buf, type)) { if (!fallback) fallback = entry; return false; }
      // webp/avif 原生版解不了：留兜底本地转 jpg；覆盖先到的占位/错误页兜底
      if (isWebpBuf(buf, type)) {
        if (!fallback || !isWebpBuf(fallback.buf, fallback.contentType)) fallback = entry;
        return false;
      }
      // 站方占位图标（如大大的「18」小方图）：同样只兜底不缓存，
      // 渲染层识别后会去详情/多站找真海报自愈
      if (isPlaceholderImage(buf, targetUrl)) { if (!fallback) fallback = entry; return false; }
      entry.url = targetUrl;
      done = true;
      result = { entry };
      cachePut(key, entry);
      posterDiskPut(key, entry);
      return true;
    };
    // 多组头竞速（与手机版一致）：串行逐个试时一条卡满超时，后面能通的
    // 也要等，横幅图几十秒不出来、标题都轮走了图还停在上一张。
    // 每 120ms 往后并行发一条（weserv 回退 240ms 就起跑），任一拿到真图立即用。
    // 间隔再短会让每张海报多打几路兜底请求，反而抢首屏其他海报带宽。
    const raceAttempts = (runOne) => new Promise((resolve) => {
      let pending = attempts.length;
      let directPending = attempts.filter((a) => a[2] !== 'weserv').length;
      if (!pending) { resolve(); return; }
      let resolved = false;
      const finish = () => { if (!resolved) { resolved = true; resolve(); } };
      attempts.forEach(([url, headers, kind], i) => {
        setTimeout(async () => {
          if (!done && !resolved) {
            try { await runOne(url, headers); } catch (_) { /* 换下一组头 */ }
          }
          pending -= 1;
          if (kind !== 'weserv') directPending -= 1;
          // 已有 webp 兜底且直连都试完：本地 ffmpeg 转 jpg 即可，
          // 不再等 weserv（国内常连不上、卡满 6 秒，海报迟迟不出）
          if (done || pending <= 0 ||
              (directPending <= 0 && fallback &&
               isWebpBuf(fallback.buf, fallback.contentType))) finish();
        }, i * 120);
      });
    });
    await raceAttempts(async (url, headers) => {
      const { res: upstream } = await upstreamRequest(url, headers, null, 5, 6000);
      if (upstream.statusCode !== 200) { upstream.resume(); return; }
      const buf = await collect(upstream, CACHE_ENTRY_MAX);
      acceptEntry(buf, upstream.headers['content-type'] || '');
    });
    if (done) return result;
    // 已拿到 webp 原图就本地转 jpg，不再多跑一轮网络兜底
    if (fallback && isWebpBuf(fallback.buf, fallback.contentType)) {
      const jpg = await webpToJpeg(fallback.buf);
      if (jpg) {
        const entry = { buf: jpg, contentType: 'image/jpeg', size: jpg.length, url: targetUrl };
        cachePut(key, entry);
        posterDiskPut(key, entry);
        return { entry };
      }
    }
    // Node https 直连全失败时换 Chromium 网络栈（Electron net.fetch）：
    // 部分图床拦 Node 的 TLS 指纹、或用户网络要走系统代理，浏览器栈能通
    if (fetchImpl) {
      await raceAttempts(async (url, headers) => {
        const r = await fetchImpl(url, {
          headers, redirect: 'follow', signal: AbortSignal.timeout(8000),
        });
        if (r.status !== 200) return;
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > CACHE_ENTRY_MAX) return;
        const type = (r.headers && r.headers.get && r.headers.get('content-type')) || '';
        acceptEntry(buf, type);
      });
      if (done) return result;
    }
    if (fallback && isWebpBuf(fallback.buf, fallback.contentType)) {
      const jpg = await webpToJpeg(fallback.buf);
      if (jpg) {
        const entry = { buf: jpg, contentType: 'image/jpeg', size: jpg.length, url: targetUrl };
        cachePut(key, entry);
        posterDiskPut(key, entry);
        return { entry };
      }
    }
    if (fallback) return { entry: fallback, noCache: true };
    return null;
  }

  async function handleStream(req, res, targetUrl, headersIn, imageWidth) {
    // 播放器切集/拖动/关小窗会掐断本地连接，往已断的 res 写抛 write EOF/EPIPE；
    // res 没有 error 监听时是未捕获异常，Electron 弹崩溃框。断流静默即可。
    req.on('error', () => {});
    res.on('error', () => {});
    const headers = { 'User-Agent': userAgent, ...(headersIn || {}) };
    const range = req.headers.range;
    const rangeMatch = range && String(range).match(/bytes=(\d+)-(\d*)/);
    const looksM3u8Url = /\.m3u8(\?|$)/i.test(targetUrl);

    // 海报图片走防盗链多头兜底（渲染层 img 的 Accept 带 image/，或地址是图片扩展名）
    const accept = String(req.headers.accept || '');
    // iw 是海报代理专属参数：原生版 BitmapImage 不带 image/ Accept、
    // 海报地址又常无扩展名，只靠前两条会漏进流路径导致海报全空白。
    if (!range && (Number(imageWidth) > 0 || accept.includes('image/')
      || /\.(jpe?g|png|webp|gif|avif|bmp)(\?|$)/i.test(targetUrl))) {
      await handleImage(req, res, targetUrl, headersIn || {}, imageWidth);
      return;
    }

    // 第一版路径（v0.2.4-v1.0.5 真机没卡过）：分片边下边流式
    // 转发给 hls.js（下面 teeCache），播放器持续收到数据。
    // v1.0.10 改整片缓冲完才给首字节 + 15 秒分片超时，慢片被
    // 反复掐断重拉播到一半卡住——回退流式，只保留预取让路。
    if (!range && !looksM3u8Url) {
      const key = keyOf(targetUrl, headersIn || {});
      const hit = cacheGet(key);
      if (hit) { sendBuffer(res, hit); prefetchNext(targetUrl, headersIn || {}); return; }
      const flying = inflight.get(key);
      if (flying) {
        // 正式片加入在途预取等它下完（第一版做法），不另开一条
        // 重复下载同一片、更不取消其它预取。排队中的立刻提为
        // 在途（正式片优先于预取队列）。预取有 20 秒总时限，
        // 失败/超时 resolve null 后正式请求自己拉，不会死等。
        if (flying.queued) {
          const qi = prefetchQueue.indexOf(flying);
          if (qi >= 0) prefetchQueue.splice(qi, 1);
          flying.queued = false;
          prefetchActive += 1;
          flying.run().finally(() => { prefetchActive -= 1; pumpPrefetch(); });
        }
        const entry = await flying.promise;
        if (entry && !res.destroyed) {
          sendBuffer(res, entry);
          prefetchNext(targetUrl, headersIn || {});
          return;
        }
        if (res.destroyed) return;
      }
    }

    // mp4 大 Range 并行拉取（小 Range 如 HLS byte-range、探活请求走普通转发）
    if (rangeMatch && !looksM3u8Url) {
      const start = Number(rangeMatch[1]);
      const reqEnd = rangeMatch[2] === '' ? null : Number(rangeMatch[2]);
      const want = reqEnd == null ? Infinity : reqEnd - start + 1;
      if (want > RANGE_CHUNK) {
        const r = await handleParallelRange(req, res, targetUrl, headers, start, reqEnd);
        if (r.handled) return;
        // 上游不支持 Range：转发已拿到的全量响应
        const upstream = r.first.res;
        const outHeaders = { 'Access-Control-Allow-Origin': '*' };
        for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
          if (upstream.headers[k]) outHeaders[k] = upstream.headers[k];
        }
        res.writeHead(upstream.statusCode, outHeaders);
        res.on('close', () => { try { r.first.req.destroy(); } catch (_) {} });
        upstream.on('error', () => { if (!res.destroyed) res.destroy(); });
        upstream.pipe(res);
        return;
      }
    }

    // 上游瞬时断连（慢线路/DNS 抖动）重试一次：hls.js 对清单/分片
    // 有重试，但原生 mp4 和清单首拉没有，一次 ECONNRESET 就整条线
    // 判死换线。只重试还没拿到响应的连接类错误，不重试 HTTP 状态。
    // 切集/换线拉新清单：旧集预取立刻取消，别抢新集起播带宽。
    // 同一清单重拉（直播刷新/看门狗重挂）不取消：那正是要播的片，
    // 取消等于把已下载的预取作废（v1.0.12 卡顿的一环）。
    if (looksM3u8Url && !seenPlaylists.has(targetUrl)) {
      seenPlaylists.add(targetUrl);
      if (seenPlaylists.size > 200) seenPlaylists.clear();
      cancelPrefetchesExcept(null);
    }
    let upstreamResult;
    try {
      upstreamResult = await upstreamRequest(targetUrl, headers, range);
    } catch (e) {
      if (!/ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|EPIPE|socket hang up|上游超时/i
        .test(String((e && (e.code || e.message)) || e))) throw e;
      await new Promise((r) => setTimeout(r, 500));
      upstreamResult = await upstreamRequest(targetUrl, headers, range);
    }
    let { res: upstream, finalUrl, req: upReq } = upstreamResult;
    // CDN 对 UA/Referer 挑得很：带错头 403 就整条播不了（手机版靠多头
    // 候选线路兜底）。代理层依次换：无 Referer → 目标域名 Referer →
    // okhttp UA，拿到非 403 再往下走。
    if ([401, 403, 418].includes(upstream.statusCode)) {
      const noReferer = { ...headers };
      for (const k of Object.keys(noReferer)) {
        if (/^referer$/i.test(k)) delete noReferer[k];
      }
      let origin = '';
      try { origin = `${new URL(targetUrl).origin}/`; } catch (_) {}
      const variants = [
        noReferer,
        ...(origin ? [{ ...noReferer, Referer: origin }] : []),
        { ...noReferer, 'User-Agent': 'okhttp/3.12.0' },
      ];
      for (const variant of variants) {
        if (JSON.stringify(variant) === JSON.stringify(headers)) continue;
        try {
          const retry = await upstreamRequest(targetUrl, variant, range);
          if (![401, 403, 418].includes(retry.res.statusCode)) {
            upstream.resume();
            ({ res: upstream, finalUrl, req: upReq } = retry);
            break;
          }
          retry.res.resume();
        } catch (_) { /* 换下一组头 */ }
      }
    }
    res.on('close', () => { try { upReq.destroy(); } catch (_) {} });
    const contentType = upstream.headers['content-type'] || '';
    const looksM3u8 = /\.m3u8(\?|$)/i.test(finalUrl) || /mpegurl/i.test(contentType);
    if (looksM3u8 && upstream.statusCode < 400) {
      const text = (await collect(upstream, 8 * 1024 * 1024)).toString('utf8');
      if (text.includes('#EXTM3U')) {
        // 预取列表也用过滤后的：不然开头是广告时预取的全是广告分片
        const pl = registerPlaylist(filterAdSegments(text, finalUrl), finalUrl, headersIn || {});
        const rewritten = rewriteM3u8(text, finalUrl, (u) => proxyUrlFor(u, headersIn || {}));
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache',
          // 带长度 ffmpeg 读播放列表才知道 EOF，不带会等/重连
          'Content-Length': Buffer.byteLength(rewritten),
        });
        res.end(rewritten);
        // 点播：提前并行拉前 2 片，起播后不用逐片等握手+下载
        if (!pl.live) {
          for (const u of pl.urls.slice(0, PREFETCH_VOD)) prefetch(u, headersIn || {});
        }
        return;
      }
      res.writeHead(upstream.statusCode, {
        'Content-Type': contentType || 'text/plain', 'Access-Control-Allow-Origin': '*',
      });
      res.end(text);
      return;
    }

    const outHeaders = { 'Access-Control-Allow-Origin': '*' };
    for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      if (upstream.headers[k]) outHeaders[k] = upstream.headers[k];
    }
    if (/^image\//i.test(contentType) && upstream.statusCode === 200) {
      outHeaders['Cache-Control'] = 'public, max-age=86400';
    }
    res.writeHead(upstream.statusCode, outHeaders);

    // 无 Range 的分片大小响应：边转发边留缓存（回看/重试不再重拉）
    const declared = Number(upstream.headers['content-length'] || 0);
    const teeCache = !range && upstream.statusCode === 200
      && (!declared || declared <= CACHE_ENTRY_MAX);
    if (!teeCache) {
      upstream.on('error', () => { if (!res.destroyed) res.destroy(); });
      upstream.pipe(res);
      prefetchNext(targetUrl, headersIn || {});
      return;
    }
    const chunks = [];
    let size = 0;
    let overflow = false;
    upstream.on('data', (c) => {
      if (!overflow) {
        size += c.length;
        if (size > CACHE_ENTRY_MAX) { overflow = true; chunks.length = 0; }
        else chunks.push(c);
      }
      if (!res.write(c)) upstream.pause(), res.once('drain', () => upstream.resume());
    });
    upstream.on('end', () => {
      if (!overflow) {
        cachePut(keyOf(targetUrl, headersIn || {}), {
          buf: Buffer.concat(chunks), contentType, size,
        });
      }
      if (!res.destroyed) res.end();
    });
    upstream.on('error', () => { if (!res.destroyed) res.destroy(); });
    prefetchNext(targetUrl, headersIn || {});
  }

  return { handleStream, _cache: cache, _inflight: inflight };
}

module.exports = { createStreamHandler, upstreamRequest };
