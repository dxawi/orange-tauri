'use strict';
/* 一个橙子 Windows 版更新包下载：多通道并行测速 + 分段并行下载。
 * 2026-12-28 Gong 要求电脑版下载走加速通道（gh.nny.de5.net 等）。
 * 2026-12-29 真机反馈下载好慢：旧逻辑逐通道单连接，gh.nny 失败后落到
 * gh-proxy.org，只要还有数据 trickle 就永不换通道（stall 计时被每个
 * chunk 重置），单连接被镜像限速就一路慢到底。
 * 新逻辑：
 * 1) 先并行测速所有通道（各拉 1MiB Range），按实测速度排序；
 * 2) 文件分 4MiB 一段、6 个 worker 并行拉，段轮流走不同镜像，
 *    单镜像限速也叠加得起来；
 * 3) 某段速度太慢（宽限后均速低于阈值）或长时间无数据，自动切
 *    下一通道续传该段剩余部分，不从头来；
 * 4) 通道不支持 Range / 不知道总大小时退回单连接逐通道，
 *    同样带慢速自动切换。
 * 完整性：与 GitHub Release 资产大小、sha256 digest 比对；
 * 拿不到资产信息时至少核对 Content-Length 与 exe 的 MZ 头。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const UPDATE_ASSETS = {
  setup: 'orange-windows-x64-setup.exe',
  portable: 'orange-windows-x64.exe',
};
const RELEASE_BASE =
  'https://github.com/dxawi/orange-releases/releases/download/windows-latest/';
const PROXY_PREFIXES = [
  'https://gh.nny.de5.net/',
  'https://gh-proxy.org/',
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
  'https://mirror.ghproxy.com/',
];

const DEFAULTS = {
  stallMs: 15000,          // 单连接多久没数据判定卡死
  probeBytes: 256 * 1024,  // 测速每通道拉多少（多通道并行别自抢带宽）
  probeMs: 4000,           // 测速最长等多久
  concurrency: 8,          // 分段并行 worker 数
  segmentBytes: 2 * 1024 * 1024,
  minSegmentTotal: 8 * 1024 * 1024, // 小于这个不分段
  slowGraceMs: 6000,       // 慢速判定宽限（起步慢不误杀）
  minSpeedBps: 256 * 1024, // 宽限后均速低于此切通道
};

function updateCandidates(kind) {
  const name = UPDATE_ASSETS[kind];
  if (!name) throw new Error(`未知更新包类型：${kind}`);
  const direct = RELEASE_BASE + name;
  return [
    ...PROXY_PREFIXES.map((prefix) => ({
      name: prefix.replace('https://', '').replace(/\/$/, ''),
      url: prefix + direct,
    })),
    { name: 'GitHub直连', url: direct },
  ];
}

/** 从 Release API 结果里取资产大小与 sha256（digest 形如 sha256:xxxx）。 */
function assetMeta(release, kind) {
  const name = UPDATE_ASSETS[kind];
  const asset = ((release && release.assets) || []).find((a) => a.name === name);
  if (!asset) return { size: 0, sha256: '' };
  const digest = String(asset.digest || '');
  return {
    size: Number(asset.size) || 0,
    sha256: digest.startsWith('sha256:') ? digest.slice(7).toLowerCase() : '',
  };
}

function header(res, name) {
  try { return res.headers.get(name); } catch (_) { return null; }
}

/** 并行测速一个通道：拉 probeBytes 的 Range，返回 {channel, ok, speedBps, range, total}。 */
async function probeChannel(channel, opts) {
  const { fetchImpl, probeBytes, probeMs } = opts;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('测速超时')), probeMs);
  const started = Date.now();
  let got = 0;
  let range = false;
  let total = 0;
  try {
    const res = await fetchImpl(channel.url, {
      headers: { 'User-Agent': 'orange-windows', Range: `bytes=0-${probeBytes - 1}` },
      signal: controller.signal,
      redirect: 'follow',
    });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    range = res.status === 206;
    const cr = header(res, 'content-range') || '';
    const m = /\/(\d+)\s*$/.exec(cr);
    if (m) total = Number(m[1]);
    if (!total && !range) total = Number(header(res, 'content-length')) || 0;
    for await (const chunk of res.body) {
      got += Buffer.isBuffer(chunk) ? chunk.length : Buffer.from(chunk).length;
      if (got >= probeBytes) break;
    }
    const elapsed = Math.max(1, Date.now() - started);
    if (!got) throw new Error('测速没拿到数据');
    return { channel, ok: true, speedBps: got * 1000 / elapsed, range, total };
  } catch (e) {
    // 测速超时但已拿到一部分数据：按实测速度算（慢通道也能被识别出来降级）
    if (got > 0) {
      const elapsed = Math.max(1, Date.now() - started);
      return { channel, ok: true, speedBps: got * 1000 / elapsed, range, total };
    }
    return { channel, ok: false, speedBps: 0, range: false, total: 0, error: (e && e.message) || String(e) };
  } finally {
    clearTimeout(timer);
    try { controller.abort(); } catch (_) {}
  }
}

/** 测速排序：快的在前，失败的按原顺序垫后。返回 {ranked, probes, total}。 */
async function rankChannels(candidates, opts) {
  const probes = await Promise.all(candidates.map((c) => probeChannel(c, opts)));
  const ok = probes.filter((p) => p.ok).sort((a, b) => b.speedBps - a.speedBps);
  const bad = probes.filter((p) => !p.ok);
  const total = (ok.find((p) => p.total) || {}).total || 0;
  return { ranked: [...ok, ...bad].map((p) => p.channel), probes, total };
}

/* ---------------- 分段并行下载 ---------------- */

function stateFileOf(partFile) { return `${partFile}.json`; }

function loadResumeState(partFile, total, segmentBytes, meta) {
  try {
    const st = JSON.parse(fs.readFileSync(stateFileOf(partFile), 'utf8'));
    if (st.total !== total || st.segmentBytes !== segmentBytes) return null;
    if (meta.sha256 && st.sha256 && st.sha256 !== meta.sha256) return null;
    if (fs.statSync(partFile).size !== total) return null;
    if (!Array.isArray(st.done)) return null;
    return st;
  } catch (_) { return null; }
}

async function downloadSegmented(ranked, probes, partFile, total, opts, emit, meta = {}) {
  const { fetchImpl, stallMs, concurrency, segmentBytes, slowGraceMs, minSpeedBps } = opts;
  const rangeOk = new Set(probes.filter((p) => p.ok && p.range).map((p) => p.channel.name));
  let usable = ranked.filter((c) => rangeOk.has(c.name));
  if (!usable.length) throw new Error('没有通道支持分段下载');
  // 测速明显太慢的通道（不到最快 1/4）不参与分段轮转，只作兜底，
  // 免得它分到段后拖住整个下载（如 ghproxy.net 实测只有别人的零头）
  const probeSpeed = new Map(probes.map((p) => [p.channel.name, p.speedBps]));
  const bestSpeed = Math.max(...usable.map((c) => probeSpeed.get(c.name) || 0));
  const fastEnough = usable.filter((c) => (probeSpeed.get(c.name) || 0) >= bestSpeed * 0.25);
  if (fastEnough.length) usable = fastEnough;
  const slowThreshold = Math.min(512 * 1024,
    Math.max(minSpeedBps, bestSpeed * 0.1));

  const segments = [];
  for (let start = 0; start < total; start += segmentBytes) {
    segments.push({
      index: segments.length, start, end: Math.min(total, start + segmentBytes) - 1, done: 0,
    });
  }
  // 断点续传：上次中断/失败保留 .part + 状态文件，已下分段不重下
  // （Gong 真机 96% 停住又从零重来、还更慢，就是旧逻辑没续传）
  const resume = loadResumeState(partFile, total, segmentBytes, meta);
  if (resume) {
    segments.forEach((seg, i) => {
      const segLen = seg.end + 1 - seg.start;
      seg.done = Math.max(0, Math.min(segLen, Number(resume.done[i]) || 0));
    });
  } else {
    fs.writeFileSync(partFile, '');
    fs.truncateSync(partFile, total);
  }
  const fd = fs.openSync(partFile, 'r+');
  const dead = new Set();
  const used = new Set();
  let received = segments.reduce((n, s) => n + s.done, 0);
  let nextSeg = 0;
  let failure = null;
  let lastSaveAt = 0;
  const saveState = (force = false) => {
    const now = Date.now();
    if (!force && now - lastSaveAt < 1000) return;
    lastSaveAt = now;
    try {
      fs.writeFileSync(stateFileOf(partFile), JSON.stringify({
        total, segmentBytes, sha256: meta.sha256 || '',
        done: segments.map((s) => s.done), updatedAt: now,
      }));
    } catch (_) {}
  };
  saveState(true);

  const label = () => (used.size > 1
    ? `多通道并行（${[...used].join(' + ')}）`
    : ([...used][0] || usable[0].name));

  async function attempt(seg, channel) {
    const from = seg.start + seg.done;
    const controller = new AbortController();
    let stallTimer = null;
    const armStall = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => controller.abort(new Error('通道长时间无数据')), stallMs);
    };
    armStall();
    const started = Date.now();
    let attemptBytes = 0;
    try {
      const res = await fetchImpl(channel.url, {
        headers: { 'User-Agent': 'orange-windows', Range: `bytes=${from}-${seg.end}` },
        signal: controller.signal,
        redirect: 'follow',
      });
      if (res.status !== 206 || !res.body) {
        dead.add(channel.name);
        throw new Error(`HTTP ${res.status}（不支持分段）`);
      }
      used.add(channel.name);
      for await (const chunk of res.body) {
        armStall();
        let buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const remain = (seg.end + 1) - (seg.start + seg.done);
        if (buf.length > remain) buf = buf.subarray(0, remain);
        if (buf.length) {
          fs.writeSync(fd, buf, 0, buf.length, seg.start + seg.done);
          seg.done += buf.length;
          attemptBytes += buf.length;
          received += buf.length;
          saveState();
          emit({ channel: label(), received, total });
        }
        if (seg.done >= seg.end + 1 - seg.start) break;
        // 慢速自动切通道：宽限后均速太低且这段还剩不少，换通道续传
        const elapsed = Date.now() - started;
        if (elapsed > slowGraceMs && usable.length > 1
          && attemptBytes * 1000 / elapsed < slowThreshold
          && (seg.end + 1 - seg.start - seg.done) > 512 * 1024) {
          controller.abort(new Error('通道太慢，自动切换'));
          throw new Error('通道太慢，自动切换');
        }
      }
    } finally {
      if (stallTimer) clearTimeout(stallTimer);
      try { controller.abort(); } catch (_) {}
    }
    if (seg.done < seg.end + 1 - seg.start) throw new Error('分段下载不完整');
  }

  async function worker() {
    while (!failure) {
      const seg = segments[nextSeg++];
      if (!seg) return;
      const segLen = seg.end + 1 - seg.start;
      let lastErr = null;
      // 每段最多试 usable.length+2 次，轮流换通道（起始通道按段号错开，
      // 让并行段分散到不同镜像，叠加带宽）
      for (let t = 0; t < usable.length + 2 && seg.done < segLen; t++) {
        const channel = usable[(seg.index + t) % usable.length];
        if (dead.has(channel.name) && usable.some((c) => !dead.has(c.name))) continue;
        try {
          await attempt(seg, channel);
          lastErr = null;
        } catch (e) {
          lastErr = e;
          if (seg.done >= segLen) { lastErr = null; break; }
        }
      }
      saveState(true);
      if (seg.done < segLen) {
        failure = new Error(`分段 ${seg.index + 1}/${segments.length} 下载失败：${(lastErr && lastErr.message) || lastErr}`);
        return;
      }
    }
  }

  try {
    emit({ channel: label(), received, total }, true);
    await Promise.all(Array.from(
      { length: Math.min(concurrency, segments.length) }, () => worker()));
  } finally {
    saveState(true);
    try { fs.closeSync(fd); } catch (_) {}
  }
  if (failure) throw failure;
  if (received !== total) throw new Error(`下载不完整（${received}/${total} 字节）`);
  return { used: [...used], label: label() };
}

/** 完整性校验失败时逐段比对重下：只替换与另一通道不一致的分段，不整包重来。 */
async function repairSegments(ranked, probes, partFile, total, opts, emit) {
  const { fetchImpl, segmentBytes, stallMs } = opts;
  const usable = ranked.filter((c) => probes.some((p) => p.ok && p.range && p.channel.name === c.name));
  if (!usable.length) throw new Error('没有通道可修复分段');
  const fd = fs.openSync(partFile, 'r+');
  let repaired = 0;
  try {
    let index = 0;
    for (let start = 0; start < total; start += segmentBytes, index++) {
      const end = Math.min(total, start + segmentBytes) - 1;
      const segLen = end + 1 - start;
      const current = Buffer.alloc(segLen);
      fs.readSync(fd, current, 0, segLen, start);
      let fresh = null;
      for (let t = 0; t < usable.length && !fresh; t++) {
        const channel = usable[(index + t) % usable.length];
        try {
          const res = await fetchImpl(channel.url, {
            headers: { 'User-Agent': 'orange-windows', Range: `bytes=${start}-${end}` },
            signal: AbortSignal.timeout(stallMs),
            redirect: 'follow',
          });
          if (res.status !== 206 || !res.body) continue;
          const chunks = [];
          let got = 0;
          for await (const chunk of res.body) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            chunks.push(buf); got += buf.length;
            if (got >= segLen) break;
          }
          if (got >= segLen) fresh = Buffer.concat(chunks).subarray(0, segLen);
        } catch (_) {}
      }
      if (!fresh) throw new Error(`分段 ${index + 1} 修复时下不到`);
      if (!fresh.equals(current)) {
        fs.writeSync(fd, fresh, 0, segLen, start);
        repaired += 1;
      }
      emit({ channel: '校验修复中', received: total, total }, true);
    }
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
  }
  return repaired;
}

/* ---------------- 单连接兜底（不支持 Range / 不知总大小） ---------------- */

async function downloadSingle(channel, partFile, meta, opts, emit) {
  const { fetchImpl, stallMs, slowGraceMs, minSpeedBps, allowSlowSwitch } = opts;
  const controller = new AbortController();
  let stallTimer = null;
  const armStall = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => controller.abort(new Error('通道长时间无数据')), stallMs);
  };
  armStall();
  const started = Date.now();
  try {
    // 断点续传：已有 .part 就带 Range 续下剩余部分，不从零重来。
    // 但带分段状态文件的 .part 是预分配的整文件大小、内部有空洞，
    // 不能当单连接前缀用，跳过续传。
    let resumeFrom = 0;
    try {
      if (!fs.existsSync(stateFileOf(partFile))) {
        const size = fs.statSync(partFile).size;
        if (size > 0 && (!meta.size || size < meta.size)) resumeFrom = size;
      }
    } catch (_) {}
    const headers = { 'User-Agent': 'orange-windows' };
    if (resumeFrom) headers.Range = `bytes=${resumeFrom}-`;
    const res = await fetchImpl(channel.url, {
      headers,
      signal: controller.signal,
      redirect: 'follow',
    });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const resumed = resumeFrom > 0 && res.status === 206;
    if (!resumed) resumeFrom = 0;
    const contentLength = Number(header(res, 'content-length')) || 0;
    const total = meta.size || (contentLength ? contentLength + resumeFrom : 0);
    if (meta.size && contentLength && contentLength + resumeFrom !== meta.size) {
      throw new Error(`大小对不上（通道报 ${contentLength + resumeFrom}，应为 ${meta.size}）`);
    }
    const out = fs.createWriteStream(partFile, { flags: resumed ? 'a' : 'w' });
    let outError = null;
    out.on('error', (e) => { outError = e; });
    let received = resumeFrom;
    let attemptBytes = 0;
    try {
      for await (const chunk of res.body) {
        armStall();
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        received += buf.length;
        attemptBytes += buf.length;
        if (outError) throw outError;
        if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
        emit({ channel: channel.name, received, total });
        const elapsed = Date.now() - started;
        if (allowSlowSwitch && elapsed > slowGraceMs
          && attemptBytes * 1000 / elapsed < minSpeedBps
          && (!total || total - received > 4 * 1024 * 1024)) {
          throw new Error('通道太慢，自动切换');
        }
      }
    } finally {
      out.end();
      await new Promise((r) => out.once('finish', r));
    }
    if (outError) throw outError;
    if (total && received !== total) {
      throw new Error(`下载不完整（${received}/${total} 字节）`);
    }
    return { received, total };
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
    try { controller.abort(); } catch (_) {}
  }
}

async function verifyFile(file, meta, opts = {}) {
  const stat = fs.statSync(file);
  if (meta.size && stat.size !== meta.size) {
    throw new Error(`大小对不上（下到 ${stat.size}，应为 ${meta.size}）`);
  }
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(2);
  fs.readSync(fd, head, 0, 2, 0);
  fs.closeSync(fd);
  const isMz = head[0] === 0x4d && head[1] === 0x5a;
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  if (opts.expectZip ? !isZip : !isMz) {
    throw new Error(opts.expectZip
      ? '下载内容不是 zip 包（PK 头不对）'
      : '下载内容不是 Windows 程序（MZ 头不对）');
  }
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const rs = fs.createReadStream(file);
    rs.on('data', (c) => hash.update(c));
    rs.on('end', resolve);
    rs.on('error', reject);
  });
  const sha256 = hash.digest('hex');
  if (meta.sha256 && sha256 !== meta.sha256) {
    throw new Error('哈希校验不过（文件可能被代理改过或下坏了）');
  }
  return { size: stat.size, sha256 };
}

/**
 * 下载更新包到 destDir，成功返回 { file, channel, channels, size, sha256 }。
 * meta 为 { size, sha256 }（可为 0/空）。fetchImpl/onProgress 可注入便于测试。
 * onProgress 收到 { channel, received, total, speedBps, etaSec }。
 */
async function downloadUpdate(kind, destDir, meta = {}, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const fetchImpl = o.fetchImpl || fetch;
  o.fetchImpl = fetchImpl;
  const candidates = o.candidates || updateCandidates(kind);
  fs.mkdirSync(destDir, { recursive: true });
  const fileName = o.fileName || UPDATE_ASSETS[kind];
  const partFile = path.join(destDir, `${fileName}.part`);
  const destFile = path.join(destDir, fileName);

  // 进度包装：算平滑速度与剩余时间，限频 200ms（最后一帧不丢）
  let lastEmitAt = 0;
  let lastReceived = 0;
  let lastAt = Date.now();
  let speedBps = 0;
  let maxReceived = 0;
  const emit = (p, force = false) => {
    if (!o.onProgress) return;
    // 进度只进不退：切通道/重试/修复时不许从 96% 跳回 0
    if (p.total) maxReceived = Math.min(p.total, Math.max(maxReceived, p.received));
    p = { ...p, received: Math.max(p.received, maxReceived) };
    const now = Date.now();
    if (p.received > lastReceived && now > lastAt) {
      const inst = (p.received - lastReceived) * 1000 / (now - lastAt);
      speedBps = speedBps ? speedBps * 0.7 + inst * 0.3 : inst;
      lastReceived = p.received;
      lastAt = now;
    }
    if (!force && now - lastEmitAt < 200 && p.received < p.total) return;
    lastEmitAt = now;
    o.onProgress({
      ...p,
      speedBps: Math.round(speedBps),
      etaSec: speedBps > 0 && p.total > p.received
        ? Math.ceil((p.total - p.received) / speedBps) : 0,
    });
  };

  // 已有断点时进度从断点起显示，不先掉到 0
  if (meta.size) {
    const st = loadResumeState(partFile, meta.size, o.segmentBytes, meta);
    if (st) maxReceived = st.done.reduce((n, d) => n + (Number(d) || 0), 0);
  }

  const errors = [];
  let ranked = candidates;
  let probes = [];
  let probedTotal = 0;
  if (o.probe !== false && candidates.length > 1) {
    emit({ channel: '测速中', received: 0, total: meta.size || 0 }, true);
    ({ ranked, probes, total: probedTotal } = await rankChannels(candidates, o));
  }
  const total = meta.size || probedTotal;

  const cleanupState = () => { try { fs.unlinkSync(stateFileOf(partFile)); } catch (_) {} };

  // 分段并行（知道总大小且够大、至少一条通道支持 Range）。
  // 失败保留 .part+状态重试续传，不删已下部分；校验失败只修复坏分段。
  if (total >= o.minSegmentTotal && probes.some((p) => p.ok && p.range)) {
    for (let round = 0; round < 2; round++) {
      try {
        const { used, label } = await downloadSegmented(
          ranked, probes, partFile, total, o, emit, meta);
        let verified;
        try {
          verified = await verifyFile(partFile, { ...meta, size: meta.size || total }, o);
        } catch (verifyErr) {
          await repairSegments(ranked, probes, partFile, total, o, emit);
          verified = await verifyFile(partFile, { ...meta, size: meta.size || total }, o);
        }
        emit({ channel: label, received: total, total }, true);
        fs.renameSync(partFile, destFile);
        cleanupState();
        return { file: destFile, channel: label, channels: used, ...verified };
      } catch (e) {
        errors.push(`分段下载：${(e && e.message) || e}`);
        // 保留断点，下一轮/下次点击继续；短暂等待后重试一轮
        if (round === 0) await new Promise((r) => setTimeout(r, o.retryDelayMs ?? 1500));
      }
    }
    // 分段两轮都失败：保留断点供下次续传，不再单连接从零重来拖慢
    throw new Error(`下载中断，已保留进度，下次点击继续下载（${errors.join('；')}）`);
  }

  // 已有分段断点但这次通道都不支持 Range：保留进度等下次，不覆盖已下文件
  if (total >= o.minSegmentTotal && fs.existsSync(stateFileOf(partFile))) {
    throw new Error('下载中断，已保留进度，下次点击继续下载（通道暂时不支持断点续传）');
  }

  // 单连接逐通道（按测速排序），慢了自动切下一条，切通道保留已下部分续传
  for (let i = 0; i < ranked.length; i++) {
    const channel = ranked[i];
    try {
      lastAt = Date.now(); speedBps = 0;
      const { received } = await downloadSingle(channel, partFile, meta, {
        ...o, allowSlowSwitch: i < ranked.length - 1,
      }, emit);
      let verified;
      try {
        verified = await verifyFile(partFile, meta, o);
      } catch (verifyErr) {
        // 内容校验失败才删掉重下（网络失败/切通道不删）
        try { fs.unlinkSync(partFile); } catch (_) {}
        throw verifyErr;
      }
      emit({ channel: channel.name, received, total: received }, true);
      fs.renameSync(partFile, destFile);
      cleanupState();
      return { file: destFile, channel: channel.name, channels: [channel.name], ...verified };
    } catch (e) {
      errors.push(`${channel.name}：${(e && e.message) || e}`);
      // 保留 .part，下一通道 Range 续传
    }
  }
  // 清掉空 .part，有进度的保留供下次续传
  try { if (fs.statSync(partFile).size === 0) fs.unlinkSync(partFile); } catch (_) {}
  throw new Error(`所有下载通道都失败了（${errors.join('；')}）`);
}

module.exports = {
  UPDATE_ASSETS, PROXY_PREFIXES, updateCandidates, assetMeta, downloadUpdate, rankChannels,
};
