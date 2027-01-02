'use strict';
/**
 * 一个橙子 Tauri 新壳 Node sidecar（第二阶段）。
 * 复用正式版 windows/src 核心（core/proxy/js-py-jar 蜘蛛/search/transcode），
 * 数据层逻辑对齐 windows/main.js，但按「省内存流畅」收敛：
 * - 不全站预取、不预热蜘蛛：只预取当前站前 2 个分类；
 * - 结果缓存封顶 200 条、搜索缓存 200 条、落盘缓存 200 条；
 * - 海报按需经代理（proxy.js 自带内存/落盘封顶）。
 * 协议：POST /rpc {method,args} -> {ok,data|error}；GET /events?since=N
 * 拉事件（config:updated/search:progress）；/stream /proxy /transcode
 * 与正式版同路径，界面拿到的代理地址形状不变。
 * 启动后 stdout 打一行 ORANGE_SIDECAR_PORT=<port> 给 Tauri 壳。
 */
// 启动留痕：require 阶段崩了也要在数据目录留下原因，壳能读到
try {
  const _fs = require('fs'); const _path = require('path');
  const _ud = process.env.ORANGE_USER_DATA;
  if (_ud) {
    _fs.mkdirSync(_ud, { recursive: true });
    _fs.appendFileSync(_path.join(_ud, 'sidecar-boot.log'),
      `boot ${new Date().toISOString()} pid=${process.pid}\n`);
    process.on('uncaughtException', (e) => {
      try { _fs.writeFileSync(_path.join(_ud, 'sidecar-error.txt'), String((e && e.stack) || e)); } catch (_) {}
      console.error(e);
      if (!['EPIPE', 'ECONNRESET'].includes(e && e.code)) process.exit(1);
    });
  }
} catch (_) {}
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');

// 打包布局：bundle/server.js + bundle/src/*.js；本地开发：sidecar/server.js
// 直接引用 ../../windows/src。prepare-sidecar.mjs 负责组 bundle。
function loadSrc(name) {
  const bundled = path.join(__dirname, 'src', name);
  if (fs.existsSync(bundled)) return require(bundled);
  return require(path.join(__dirname, '..', '..', 'windows', 'src', name));
}
const {
  Engine, loadLive, pyCodeUrl, BROWSER_UA: UA, rootMsg,
  normalizePicUrl, picCustomHeaders, sitePosterReferer, fetchConfigBytes, fetchText,
} = loadSrc('core.js');
const { DiskResultCache, diskCacheKey } = loadSrc('disk-cache.js');
const { createStreamHandler } = loadSrc('proxy.js');
const { JsSpider } = loadSrc('js-spider.js');
const { PySpider } = loadSrc('py-spider.js');
const { JarSpider, probeJarGuarded, disposeSharedHost } = loadSrc('jar-spider.js');
const { runSearch, sortGroupsCurrentFirst } = loadSrc('search.js');
const { TMDB_CATEGORIES, tmdbCategory, normalizeTmdbItems } = loadSrc('tmdb.js');
const { fetchSuggestWords } = loadSrc('suggest.js');
const { Transcoder } = loadSrc('transcode.js');
const { downloadUpdate: downloadUpdateFile, PROXY_PREFIXES } = loadSrc('update-download.js');

const BENIGN = /write EOF|write EPIPE|read ECONNRESET|socket hang up/i;
process.on('uncaughtException', (e) => {
  if (e && (['EPIPE', 'ECONNRESET', 'ERR_STREAM_DESTROYED'].includes(e.code)
    || BENIGN.test(String(e.message || e)))) return;
  console.error(e);
});
process.on('unhandledRejection', (e) => { console.error(e); });

// 数据目录：Tauri 壳传 ORANGE_USER_DATA；本地默认 sidecar 同级 .orange-data
const userData = process.env.ORANGE_USER_DATA
  || path.join(__dirname, '.orange-data');
fs.mkdirSync(userData, { recursive: true });

// ---------- store ----------
const storeFile = path.join(userData, 'orange-store.json');
let store = { configUrl: '', configHistory: [], favorites: [], history: [], lastHome: null, placeholderPics: [], jsLocal: {} };
try { store = { ...store, ...JSON.parse(fs.readFileSync(storeFile, 'utf8')) }; } catch (_) {}
let saveTimer = null;
function saveStore() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.writeFile(storeFile, JSON.stringify(store, null, 2), () => {});
  }, 300);
}
function flushStoreSync() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  try { fs.writeFileSync(storeFile, JSON.stringify(store, null, 2)); } catch (_) {}
}
const jsLocalStore = {
  get: (k) => store.jsLocal[k],
  set: (k, v) => { store.jsLocal[k] = v; saveStore(); },
  delete: (k) => { delete store.jsLocal[k]; saveStore(); },
  snapshot: () => ({ ...store.jsLocal }),
};

// ---------- 事件队列（界面轮询） ----------
let eventSeq = 0;
const eventQueue = []; // {seq,type,payload} 封顶 200
function pushEvent(type, payload) {
  eventQueue.push({ seq: ++eventSeq, type, payload });
  while (eventQueue.length > 200) eventQueue.shift();
}

// ---------- 代理 ----------
let proxyPort = 0;
const proxyBase = () => `http://127.0.0.1:${proxyPort}`;
function proxyUrlFor(url, headers = {}, imageWidth = 0) {
  const h = Buffer.from(JSON.stringify(headers), 'utf8').toString('base64url');
  const iw = imageWidth ? `&iw=${Math.round(imageWidth)}` : '';
  return `${proxyBase()}/stream?url=${encodeURIComponent(url)}&h=${h}${iw}`;
}
function decodeHeadersParam(raw) {
  if (!raw) return {};
  try { return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch (_) {}
  try { return JSON.parse(Buffer.from(raw, 'base64').toString('utf8')); } catch (_) {}
  const headers = {};
  for (const line of String(raw).split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return headers;
}

// ---------- 蜘蛛宿主（懒启动，用到才起） ----------
const jsSpiders = new Map();
const pySpiders = new Map();
const jarSpiders = new Map();
const jarCacheDir = () => path.join(userData, 'jar_cache');
const engine = new Engine(
  (site) => {
    const key = `${site.api}|${site.ext}`;
    if (!jsSpiders.has(key)) jsSpiders.set(key, new JsSpider(site, jsLocalStore, proxyBase));
    touchSpider(key); trimSpiders(new Set([key]));
    return jsSpiders.get(key);
  },
  (site) => {
    const key = `${site.api}|${site.ext}`;
    if (!pySpiders.has(key)) {
      let api = pyCodeUrl(site);
      if (!/^https?:\/\//i.test(api)) {
        try { api = new URL(api, engine.configUrl).toString(); } catch (_) {}
      }
      const ext = String(site.api).split('?')[0].toLowerCase().endsWith('.py') ? site.ext : '';
      pySpiders.set(key, new PySpider({ ...site, api, ext }, {
        proxyBase, cacheDir: path.join(userData, 'py_cache'),
      }));
    }
    touchSpider(key); trimSpiders(new Set([key]));
    return pySpiders.get(key);
  },
  (site) => {
    const key = `${site.key}|${site.api}|${site.ext}`;
    if (!jarSpiders.has(key)) {
      const jarUrl = site.jar || (engine.config && engine.config.spider) || '';
      jarSpiders.set(key, new JarSpider({ ...site, jarUrl }, {
        proxyBase, cacheDir: jarCacheDir(),
      }));
    }
    touchSpider(key); trimSpiders(new Set([key]));
    return jarSpiders.get(key);
  },
  (site) => {
    const maps = site.isJar
      ? [[jarSpiders, `${site.key}|${site.api}|${site.ext}`]]
      : [[jsSpiders, `${site.api}|${site.ext}`], [pySpiders, `${site.api}|${site.ext}`]];
    for (const [map, key] of maps) {
      const spider = map.get(key);
      if (spider) { try { spider.dispose(); } catch (_) {} map.delete(key); }
    }
  },
);
function disposeAllSpiders() {
  for (const m of [jsSpiders, pySpiders, jarSpiders]) {
    for (const s of m.values()) { try { s.dispose(); } catch (_) {} }
    m.clear();
  }
  try { disposeSharedHost(); } catch (_) {}
}
// 进程封顶+快速回收（2027-01-01 真机：搜索触全站后 91 个子进程、
// 内存 1.35GB 不回收）。每站一个 python/java 子进程，搜索一轮能起
// 上百个；必须 LRU 封顶，超了立刻杀最久没用的闲置蜘蛛（忙的不杀，
// 等它闲下来由定时器补杀）。闲置 90 秒回收（原 10 分钟太久）。
const spiderLastUsed = new Map();
const SPIDER_CAPS = [[pySpiders, 6], [jarSpiders, 4], [jsSpiders, 8]];
function spiderBusy(s) {
  return Boolean((s.pending && s.pending.size > 0) || s.callRunning
    || (s.pendingCalls && s.pendingCalls.length > 0));
}
function touchSpider(key) { spiderLastUsed.set(key, Date.now()); }
function trimSpiders(keepKeys) {
  for (const [map, cap] of SPIDER_CAPS) {
    if (map.size <= cap) continue;
    const sorted = [...map.entries()]
      .sort((a, b) => (spiderLastUsed.get(a[0]) || 0)
        - (spiderLastUsed.get(b[0]) || 0));
    for (const [key, spider] of sorted) {
      if (map.size <= cap) break;
      if (keepKeys && keepKeys.has(key)) continue;
      if (spiderBusy(spider)) continue;
      try { spider.dispose(); } catch (_) {}
      map.delete(key); spiderLastUsed.delete(key);
    }
  }
}
setInterval(() => {
  const now = Date.now();
  for (const [map] of SPIDER_CAPS) {
    for (const [key, spider] of map) {
      const idleMs = map === jsSpiders ? 180 * 1000 : 90 * 1000;
      if (now - (spiderLastUsed.get(key) || 0) > idleMs
        && !spiderBusy(spider)) {
        try { spider.dispose(); } catch (_) {}
        map.delete(key); spiderLastUsed.delete(key);
      }
    }
  }
  trimSpiders(null);
}, 30 * 1000).unref();

const transcoder = new Transcoder();
const streamHandler = createStreamHandler({
  proxyUrlFor: (u, h) => proxyUrlFor(u, h),
  userAgent: UA,
  // Node https 直连被图床拦时换 undici fetch 再试（原生版无 Chromium 栈）
  fetchImpl: typeof fetch === 'function' ? (u, o) => fetch(u, o) : undefined,
  posterCacheDir: () => path.join(userData, 'poster_cache'),
});
const handleStream = streamHandler.handleStream;

// ---------- 结果缓存（封顶收紧） ----------
const RESULT_CACHE_MAX = 200;
const resultCache = new Map();
const resultInflight = new Map();
let diskResultCache = null;
function getDiskResultCache() {
  if (!diskResultCache) {
    diskResultCache = new DiskResultCache(
      path.join(userData, 'result_cache.json'), { maxEntries: 200 });
  }
  return diskResultCache;
}
let configGeneration = 0;
function cached(key, ttlMs, fn, staleMs = 0, shouldCache = null, persist = null) {
  let hit = resultCache.get(key);
  if (!hit && persist) {
    const disk = getDiskResultCache().get(persist.key);
    if (disk && (!shouldCache || shouldCache(disk.data))) {
      if (persist.revive) persist.revive(disk.data);
      hit = { at: disk.at, data: disk.data };
      resultCache.set(key, hit);
    }
  }
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < ttlMs) return Promise.resolve(hit.data);
  if (!resultInflight.has(key)) {
    const generation = configGeneration;
    const promise = Promise.resolve().then(fn).then((data) => {
      if (generation === configGeneration && (!shouldCache || shouldCache(data))) {
        resultCache.delete(key);
        resultCache.set(key, { at: Date.now(), data });
        while (resultCache.size > RESULT_CACHE_MAX) {
          resultCache.delete(resultCache.keys().next().value);
        }
        if (persist) getDiskResultCache().set(persist.key, data);
      }
      return data;
    }).finally(() => resultInflight.delete(key));
    promise.catch(() => {});
    resultInflight.set(key, promise);
  }
  if (hit && staleMs && age < staleMs) return Promise.resolve(hit.data);
  return resultInflight.get(key);
}
const DISK_STALE_MS = 24 * 60 * 60 * 1000;
function siteByKey(key) {
  const site = engine.config?.sites.find((s) => s.key === key);
  if (!site) throw new Error('站点不存在，先加载配置');
  if (site.adult) throw new Error('18+站已屏蔽');
  spiderLastUsed.set(`${site.api}|${site.ext}`, Date.now());
  spiderLastUsed.set(`${site.key}|${site.api}|${site.ext}`, Date.now());
  return site;
}
function posterProxyUrl(rawPic, site, imageWidth) {
  if (!rawPic) return '';
  const bases = [site && site.ext, site && site.api, engine.configUrl];
  const pic = normalizePicUrl(rawPic, bases);
  if (!pic) return '';
  if (/^data:image/i.test(pic) || pic.includes('127.0.0.1')) return pic;
  if (!/^https?:\/\//i.test(pic)) return '';
  const headers = { ...picCustomHeaders(rawPic) };
  if (!Object.keys(headers).some((k) => /^referer$/i.test(k))) {
    const referer = sitePosterReferer(site);
    if (referer) headers.Referer = referer;
  }
  return proxyUrlFor(pic, headers, imageWidth);
}
function withPosterProxy(vod, site) {
  if (!vod) return vod;
  if (vod.pic) {
    vod.picProxy = posterProxyUrl(vod.pic, site, 360) || vod.picProxy || '';
    vod.picHeroProxy = posterProxyUrl(vod.pic, site, 720) || vod.picProxy;
  }
  if (vod.picSlide) vod.picSlideProxy = posterProxyUrl(vod.picSlide, site, 1280) || '';
  return vod;
}
function persistFor(site, kind, extra = '') {
  return {
    key: diskCacheKey(engine.configUrl, site, kind, extra),
    revive: (data) => { (data.list || [data]).forEach((v) => withPosterProxy(v, site)); },
  };
}
function homeData(site, background = false) {
  return cached(`home|${site.key}`, 5 * 60 * 1000, async () => {
    const r = await engine.home(site, { background });
    r.list.forEach((v) => withPosterProxy(v, site));
    return r;
  }, DISK_STALE_MS,
  (r) => Boolean(r && (r.list.length || r.categories.length)),
  persistFor(site, 'home'));
}
function categoryData(site, tid, page, background = false) {
  return cached(`cat|${site.key}|${tid}|${page}`, 5 * 60 * 1000, async () => {
    const r = await engine.category(site, tid, page, { background });
    r.list.forEach((v) => withPosterProxy(v, site));
    return r;
  }, DISK_STALE_MS,
  (r) => Boolean(r && r.list.length),
  persistFor(site, 'cat', `${tid}|${page}`));
}
// 预取收敛：只当前站前 2 分类、串行，不全站预取不预热
const categoryPrefetched = new Set();
function prefetchCategories(site, categories) {
  const generation = configGeneration;
  const key = `${generation}|${site.key}`;
  if (categoryPrefetched.has(key) || !categories?.length) return;
  categoryPrefetched.add(key);
  (async () => {
    for (const cat of categories.slice(0, 2)) {
      if (generation !== configGeneration) return;
      try { await categoryData(site, cat.id, 1, true); } catch (_) {}
    }
  })();
}

// ---------- 配置 ----------
const CONFIG_CACHE_TTL = 15 * 60 * 1000;
const configCacheDir = () => path.join(userData, 'config_cache');
function configCacheFile(url) {
  return path.join(configCacheDir(),
    crypto.createHash('md5').update(url.trim()).digest('hex') + '.bin');
}
function readConfigCache(url) {
  try {
    const file = configCacheFile(url);
    return { bytes: fs.readFileSync(file), at: fs.statSync(file).mtimeMs };
  } catch (_) { return null; }
}
function writeConfigCache(url, bytes) {
  fs.mkdir(configCacheDir(), { recursive: true }, () => {
    const file = configCacheFile(url);
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFile(tmp, bytes, (err) => { if (!err) fs.rename(tmp, file, () => {}); });
  });
}
function probeCacheFile() { return path.join(jarCacheDir(), 'probe-cache.json'); }
function readProbeCache() {
  try { return JSON.parse(fs.readFileSync(probeCacheFile(), 'utf8')); } catch (_) { return {}; }
}
function configPayload(config, extra = {}) {
  return {
    configUrl: engine.configUrl,
    sites: engine.visibleSites().map((s) => ({
      key: s.key, name: s.name, type: s.type, searchable: s.searchable,
      indexs: s.indexs, unsupported: s.unsupported, netdisk: Boolean(s.netdisk),
    })),
    totalSites: config.sites.length,
    configHistory: store.configHistory,
    magnetHidden: config.sites.filter((s) => s.magnet).length,
    adultHidden: config.sites.filter((s) => s.adult).length,
    jarHidden: config.sites.filter((s) => s.guardedJar && !s.magnet).length,
    jarSupported: config.sites.filter((s) => s.isJar && !s.guardedJar && !s.magnet).length,
    lives: config.lives,
    ...extra,
  };
}
function applyProbeCache(config) {
  const probeCache = readProbeCache();
  for (const site of config.sites) {
    if (site.isJar && probeCache[site.jar || config.spider]) {
      site.guardedJar = true;
      site.unsupported = '加固 jar 电脑不支持';
    }
  }
}
function probeJarsInBackground(config, generation) {
  const probeCache = readProbeCache();
  const jarUrls = [...new Set(config.sites.filter((x) => x.isJar && !x.adult)
    .map((x) => x.jar || config.spider).filter(Boolean))]
    .filter((u) => !(u in probeCache));
  if (!jarUrls.length) return;
  Promise.all(jarUrls.map(async (jarUrl) => {
    try { probeCache[jarUrl] = await probeJarGuarded(jarUrl, jarCacheDir()); } catch (_) {}
  })).then(() => {
    fs.mkdir(jarCacheDir(), { recursive: true }, () => {
      fs.writeFile(probeCacheFile(), JSON.stringify(probeCache), () => {});
    });
    if (generation !== configGeneration) return;
    let changed = false;
    for (const site of config.sites) {
      if (site.isJar && probeCache[site.jar || config.spider] && !site.guardedJar) {
        site.guardedJar = true;
        site.unsupported = '加固 jar 电脑不支持';
        changed = true;
      }
    }
    if (changed) {
      pushEvent('config:updated', configPayload(config,
        { notice: '加固 jar 站已屏蔽（电脑不支持）' }));
    }
  }).catch(() => {});
}
function refreshConfigInBackground(url, oldBytes, generation) {
  fetchConfigBytes(url).then((bytes) => {
    writeConfigCache(url, bytes);
    if (bytes.equals(oldBytes)) return;
    if (generation !== configGeneration || engine.configUrl !== url) return;
    const config = engine.loadConfigFromBytes(bytes, url);
    applyProbeCache(config);
    resultCache.clear(); siteSearchCache.clear();
    pushEvent('config:updated', configPayload(config));
    probeJarsInBackground(config, generation);
  }).catch(() => {});
}

// ---------- 搜索 ----------
const SEARCH_TTL = 10 * 60 * 1000;
const siteSearchCache = new Map();
const siteSearchInflight = new Map();
function searchSiteCached(site, keyword) {
  const key = `${site.key}|${keyword}`;
  const hit = siteSearchCache.get(key);
  if (hit && Date.now() - hit.at < SEARCH_TTL) return Promise.resolve(hit.list);
  if (siteSearchInflight.has(key)) return siteSearchInflight.get(key);
  const generation = configGeneration;
  const promise = engine.search(site, keyword, 15000)
    .then((list) => {
      list.forEach((v) => withPosterProxy(v, site));
      if (generation === configGeneration) {
        while (siteSearchCache.size >= 200) {
          siteSearchCache.delete(siteSearchCache.keys().next().value);
        }
        siteSearchCache.set(key, { at: Date.now(), list });
      }
      return list;
    })
    .finally(() => siteSearchInflight.delete(key));
  siteSearchInflight.set(key, promise);
  return promise;
}
function spiderOf(site) {
  if (site.isJar) return jarSpiders.get(`${site.key}|${site.api}|${site.ext}`);
  const key = `${site.api}|${site.ext}`;
  return site.isPy ? pySpiders.get(key) : jsSpiders.get(key);
}
const siteIsWarm = (site) => {
  const s = spiderOf(site);
  return !!(s && s.isWarm && s.isWarm());
};
let latestSearchToken = 0;

// ---------- TMDB（多通道竞速：自有镜像/直连/通用代理，失败回退缓存） ----------
// 2027-01-01 Gong 真机国内抓取失败。通道实测：浏览器 UA 直连被
// Cloudflare 拦（403），okhttp UA 直连通；自有域名 www.100km.top
// /api/tmdb 镜像（Vercel 中转）通且带 6 小时 CDN 缓存；allorigins
// 通用代理兜底。任一通道解析出列表即胜出；全失败回退上次成功
// 缓存，再不行用内置快照，永不白屏报错。海报走 proxy.js 的
// weserv/wsrv 图片代理回退。
const tmdbCacheFile = () => path.join(userData, 'tmdb-cache.json');
let tmdbSeed = null;
function loadTmdbSeed() {
  if (tmdbSeed) return tmdbSeed;
  for (const p of [path.join(__dirname, 'src', 'tmdb-seed.json'),
    path.join(__dirname, '..', '..', 'windows', 'src', 'tmdb-seed.json')]) {
    try { tmdbSeed = JSON.parse(fs.readFileSync(p, 'utf8')); return tmdbSeed; } catch (_) {}
  }
  tmdbSeed = { categories: {} };
  return tmdbSeed;
}
function parseTmdbHtml(html) {
  const cheerio = require('cheerio');
  const $ = cheerio.load(html);
  const raw = [];
  $('a[href^="/movie/"], a[href^="/tv/"]').each((_, a) => {
    const href = $(a).attr('href') || '';
    const m = href.match(/^\/(movie|tv)\/(\d+)/);
    if (!m) return;
    let card = $(a);
    for (let i = 0; i < 6 && card.parent().length; i++) {
      card = card.parent();
      if (card.find('img.poster').length && card.find('h2').length) break;
    }
    const img = card.find('img.poster, img').first();
    const name = (card.find('h2').first().text() || img.attr('alt') || '').trim();
    if (!img.length || !name) return;
    const src = (img.attr('srcset') || '').split(',').pop()?.trim().split(' ')[0]
      || img.attr('data-src') || img.attr('src') || '';
    raw.push({
      tmdbId: m[2], mediaType: m[1], name, pic: src,
      date: card.find('.release_date, .content p, p').first().text().trim(),
      percent: Number(card.find('.user_score_chart').attr('data-percent') || 0),
    });
  });
  return normalizeTmdbItems(raw);
}
function tmdbChannels(category) {
  const pathOnly = new URL(category.url).pathname;
  const mirror = (host) =>
    `https://${host}/api/tmdb?path=${encodeURIComponent(pathOnly)}`;
  return [
    { url: mirror('www.100km.top'), ua: 'okhttp/3.12.0' },
    { url: category.url, ua: 'okhttp/3.12.0' },
    { url: mirror('100km.top'), ua: 'okhttp/3.12.0' },
    { url: category.url.replace('www.themoviedb.org', 'tmdb.org'), ua: 'okhttp/3.12.0' },
    { url: category.url, ua: UA },
    { url: `https://api.allorigins.win/raw?url=${encodeURIComponent(category.url)}`, ua: 'okhttp/3.12.0' },
  ];
}
async function fetchTmdbList(category) {
  const channels = tmdbChannels(category);
  return new Promise((resolve, reject) => {
    let settled = false; let failures = 0; let lastErr = null;
    const controllers = new Set();
    const finish = (fn, v) => {
      if (settled) return; settled = true;
      for (const c of controllers) { try { c.abort(); } catch (_) {} }
      fn(v);
    };
    channels.forEach((ch, i) => {
      setTimeout(async () => {
        if (settled) return;
        const controller = new AbortController();
        controllers.add(controller);
        try {
          const res = await fetch(ch.url, {
            headers: { 'User-Agent': ch.ua, 'Accept-Language': 'zh-CN' },
            redirect: 'follow',
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const list = parseTmdbHtml(await res.text());
          if (list.length < 5) throw new Error('解析为空');
          finish(resolve, list);
        } catch (e) {
          failures += 1;
          if (!/abort/i.test(String(e && e.message || e))) lastErr = e;
          if (failures >= channels.length) {
            finish(reject, lastErr || new Error('TMDB 推荐抓取失败，稍后再试'));
          }
        } finally { controllers.delete(controller); }
      }, i * 800);
    });
  });
}
const tmdbRefreshing = new Set();
async function tmdbHome(categoryId) {
  const category = tmdbCategory(categoryId);
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(tmdbCacheFile(), 'utf8')); } catch (_) {}
  const hit = cache[category.id];
  const payload = (list) => ({
    categories: TMDB_CATEGORIES, categoryId: category.id,
    list: list.map((v) => withPosterProxy({ ...v }, null)),
  });
  const refresh = async () => {
    const list = await fetchTmdbList(category);
    cache[category.id] = { at: Date.now(), list };
    fs.writeFile(tmdbCacheFile(), JSON.stringify(cache), () => {});
    return list;
  };
  if (hit?.list?.length) {
    // 有缓存先展示（哪怕过期），后台刷新，下次打开是新的，不白屏等
    if (Date.now() - hit.at >= 6 * 3600 * 1000 && !tmdbRefreshing.has(category.id)) {
      tmdbRefreshing.add(category.id);
      refresh().catch(() => {}).finally(() => tmdbRefreshing.delete(category.id));
    }
    return payload(hit.list);
  }
  try {
    return payload(await refresh());
  } catch (e) {
    const seed = loadTmdbSeed().categories?.[category.id];
    if (seed?.length) return payload(seed);
    throw e;
  }
}

// ---------- 在线更新（正式版：orange-releases windows-latest） ----------
// 当前版本由壳经 ORANGE_VERSION 注入；最新版查正式仓安装包资产的
// 日期/大小，下载失败时回退 orange-tauri 测试包资产。下载复用多通道分段逻辑
// （测速/续传/校验），进度经事件队列推界面。
const CURRENT_VERSION = process.env.ORANGE_VERSION || '1.0.13';
const UPDATE_RELEASE_BASE =
  'https://github.com/dxawi/orange-releases/releases/download/windows-latest/';
const UPDATE_FALLBACK_BASE =
  'https://github.com/dxawi/orange-tauri/releases/download/tauri-spike-test/';
const UPDATE_ASSET_NAMES = {
  setup: 'orange-windows-x64-setup.exe',
  portable: 'orange-windows-x64-portable.zip',
};
const UPDATE_FALLBACK_NAMES = {
  setup: 'orange-tauri-spike-setup.exe',
  portable: 'orange-tauri-spike-portable.zip',
};
let updateDownloading = false;
async function fetchUpdateRelease() {
  const res = await fetch(
    'https://api.github.com/repos/dxawi/orange-releases/releases/tags/windows-latest',
    { headers: { 'User-Agent': 'orange-tauri' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`检查更新失败 HTTP ${res.status}`);
  return res.json();
}
function updateAsset(rel, kind) {
  const name = UPDATE_ASSET_NAMES[kind];
  return ((rel && rel.assets) || []).find((a) => a.name === name) || null;
}
function openDownloaded(file, launch) {
  try {
    if (process.platform === 'win32') {
      // 安装包直接打开引导安装；免安装 zip 在文件夹里定位
      const args = launch ? ['/C', 'start', '', file] : [file];
      const cmd = launch ? 'cmd' : 'explorer';
      const finalArgs = launch ? args : ['/select,', file];
      spawn(cmd, finalArgs, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    }
  } catch (_) {}
}

// ---------- RPC 方法表（对齐 preload 的数据类方法） ----------
const methods = {
  getStore: async () => ({
    configUrl: store.configUrl,
    configHistory: store.configHistory || [],
    lastHome: store.lastHome || null,
    placeholderPics: store.placeholderPics || [],
    favorites: store.favorites.map((v) => withPosterProxy({ ...v }, {})),
    history: store.history.map((v) => withPosterProxy({ ...v }, {})),
  }),
  setStore: async (patch, from) => {
    const changed = {};
    for (const k of ['configUrl', 'configHistory', 'favorites', 'history', 'lastHome', 'placeholderPics']) {
      if (patch && k in patch) { store[k] = patch[k]; changed[k] = patch[k]; }
    }
    saveStore();
    // 双窗口数据一致：小窗存进度/浏览窗口删历史，另一窗口同步
    if (Object.keys(changed).length) {
      pushEvent('store:changed', { patch: changed, from: from || '' });
    }
    return true;
  },
  loadConfig: async (url) => {
    resultCache.clear(); resultInflight.clear();
    siteSearchCache.clear(); siteSearchInflight.clear();
    categoryPrefetched.clear();
    configGeneration += 1;
    const generation = configGeneration;
    disposeAllSpiders();
    const trimmed = String(url || '').trim();
    const cachedConfig = readConfigCache(trimmed);
    let config = null;
    let notice = '';
    if (cachedConfig) {
      try { config = engine.loadConfigFromBytes(cachedConfig.bytes, trimmed); } catch (_) {}
      if (config && Date.now() - cachedConfig.at >= CONFIG_CACHE_TTL) {
        refreshConfigInBackground(trimmed, cachedConfig.bytes, generation);
      }
    }
    if (!config) {
      try {
        // 总超时 35 秒：镜像全挂也不能让界面无限「正在加载配置」
        const bytes = await Promise.race([
          fetchConfigBytes(trimmed),
          new Promise((_, reject) => setTimeout(
            () => reject(new Error('配置下载超时（35秒），检查网络或换个配置地址')), 35000)),
        ]);
        config = engine.loadConfigFromBytes(bytes, trimmed);
        writeConfigCache(trimmed, bytes);
      } catch (e) {
        if (!cachedConfig) throw e;
        config = engine.loadConfigFromBytes(cachedConfig.bytes, trimmed);
        notice = '配置下载失败，已用本地缓存';
      }
    }
    applyProbeCache(config);
    store.configUrl = trimmed;
    store.configHistory = [trimmed,
      ...(store.configHistory || []).filter((x) => x !== trimmed)].slice(0, 20);
    saveStore();
    probeJarsInBackground(config, generation);
    return configPayload(config, notice ? { notice } : {});
  },
  tmdbHome: (categoryId) => tmdbHome(categoryId),
  home: async (key) => {
    const site = siteByKey(key);
    const r = await homeData(site);
    if (!r.list.length && r.categories.length) {
      categoryData(site, r.categories[0].id, 1, true).catch(() => {});
    }
    prefetchCategories(site, r.categories);
    return r;
  },
  category: (key, tid, page) => categoryData(siteByKey(key), tid, page),
  detail: (key, id) => {
    const site = siteByKey(key);
    return cached(`detail|${key}|${id}`, 10 * 60 * 1000, async () => {
      // 详情总超时 28 秒：蜘蛛单次调用最长挂 90 秒、空结果还重试，
      // 不设限界面会一直停在「加载详情…」；超时后 inflight 清掉，
      // 界面重试能真正重新发起，而不是加入同一个挂住的请求
      const vod = await Promise.race([
        engine.detail(site, id),
        new Promise((_, reject) => setTimeout(
          () => reject(new Error('详情加载超时（28秒），换个站或稍后再试')), 28000)),
      ]);
      return vod ? withPosterProxy(vod, site) : null;
    }, DISK_STALE_MS,
    (vod) => Boolean(vod && vod.playSources && vod.playSources.length),
    persistFor(site, 'detail', String(id)));
  },
  suggest: (keyword) => fetchSuggestWords(keyword, fetchText),
  searchAll: async (keyword, currentKey, token) => {
    latestSearchToken = token || 0;
    const kw = String(keyword || '').trim();
    const sites = engine.visibleSites()
      .filter((x) => !x.unsupported && x.searchable !== 0);
    const cacheKey = `search|${kw}`;
    const hit = resultCache.get(cacheKey);
    if (hit && Date.now() - hit.at < SEARCH_TTL) {
      return {
        groups: sortGroupsCurrentFirst(hit.data, currentKey || ''),
        total: sites.length, cached: true,
      };
    }
    const groups = await runSearch({
      sites, keyword: kw, currentKey: currentKey || '',
      isWarm: siteIsWarm,
      concurrency: 12, jsConcurrency: 8, pyConcurrency: 3, jarConcurrency: 4,
      timeoutMs: 6000, liveTimeoutMs: 3000,
      isCancelled: () => latestSearchToken !== (token || 0),
      searchSite: (site) => searchSiteCached(site, kw),
      onProgress: ({ done, total, site, list }) => {
        if (latestSearchToken !== (token || 0)) return;
        pushEvent('search:progress', {
          token, done, total,
          group: list.length ? { siteKey: site.key, siteName: site.name, list } : null,
        });
      },
      onLate: ({ site, list }) => {
        if (latestSearchToken !== (token || 0)) return;
        const group = { siteKey: site.key, siteName: site.name, list };
        const hitCache = resultCache.get(cacheKey);
        if (hitCache && !hitCache.data.some((g) => g.siteKey === site.key)) {
          hitCache.data = sortGroupsCurrentFirst([...hitCache.data, group], currentKey || '');
        }
        pushEvent('search:progress', {
          token, done: sites.length, total: sites.length, group, late: true,
        });
      },
    });
    // 搜索触了全站蜘蛛：立刻封顶回收，只留当前站（防进程繁殖）
    try {
      const cur = engine.config?.sites.find((s) => s.key === currentKey);
      trimSpiders(cur ? new Set([
        `${cur.api}|${cur.ext}`, `${cur.key}|${cur.api}|${cur.ext}`,
      ]) : null);
    } catch (_) {}
    if (latestSearchToken === (token || 0)) {
      while (resultCache.size >= RESULT_CACHE_MAX) {
        resultCache.delete(resultCache.keys().next().value);
      }
      resultCache.set(cacheKey, { at: Date.now(), data: groups });
    }
    return { groups, total: sites.length, cached: false };
  },
  play: async (key, flag, episodeId) => {
    const site = siteByKey(key);
    const r = await engine.play(site, flag, episodeId);
    // parse=1 且静态嗅探/解析接口没拿到直链：垫片调壳隐藏窗口
    // 真加载嗅探（sniff_parse），这里把 headers/UA 带回去给它。
    let localProxy = '';
    try {
      const raw = r.url.startsWith('proxy://')
        ? `${proxyBase()}/proxy?${r.url.slice('proxy://'.length).replace(/^[?/]+/, '')}`
        : r.url;
      const parsed = new URL(raw);
      if (['127.0.0.1', 'localhost', '0.0.0.0'].includes(parsed.hostname)
        && parsed.pathname === '/proxy') {
        const doAction = parsed.searchParams.get('do') || '';
        if (!['ck', 'm3u8', 'segment', 'js', 'py', 'jar'].includes(doAction)
          && !parsed.searchParams.get('site')) {
          parsed.searchParams.set('do', site.isJar ? 'jar' : site.isPy ? 'py' : 'js');
          parsed.searchParams.set('site', site.key);
          if (doAction) parsed.searchParams.set('action', doAction);
        }
        localProxy = `${proxyBase()}${parsed.pathname}${parsed.search}`;
      }
    } catch (_) {}
    if (localProxy) {
      const kind = /do=m3u8|\.m3u8/i.test(localProxy) ? 'hls' : 'native';
      return { url: localProxy, rawUrl: r.url, kind, parse: r.parse };
    }
    try {
      const parsed = new URL(r.url);
      if (['127.0.0.1', 'localhost', '0.0.0.0'].includes(parsed.hostname)) {
        const kind = /\.m3u8/i.test(parsed.pathname) ? 'hls' : 'native';
        return { url: r.url, rawUrl: r.url, kind, parse: r.parse };
      }
    } catch (_) {}
    const lower = r.url.toLowerCase();
    const kind = lower.includes('.m3u8') || lower.includes('type=m3u8') ? 'hls'
      : lower.split('?')[0].endsWith('.flv') ? 'flv' : 'native';
    const headers = r.headers || {};
    return {
      url: proxyUrlFor(r.url, headers), rawUrl: r.url, kind, parse: r.parse,
      headers, userAgent: headers['User-Agent'] || headers['user-agent'] || '',
    };
  },
  // 嗅探拿到直链后经本机代理包装（与 play 正常路径同形状）
  wrapPlayUrl: async (url, headers) => {
    const lower = String(url || '').toLowerCase();
    const kind = lower.includes('.m3u8') || lower.includes('type=m3u8') ? 'hls'
      : lower.split('?')[0].endsWith('.flv') ? 'flv' : 'native';
    return { url: proxyUrlFor(url, headers || {}), rawUrl: url, kind, parse: 0, headers: headers || {} };
  },
  transcode: async (url, reason) => {
    const r = await transcoder.start(String(url || ''), { reason: String(reason || '') });
    return { url: `${proxyBase()}/transcode/${r.id}/index.m3u8`, kind: 'hls', mode: r.mode };
  },
  stopTranscode: async () => { transcoder.stop(); return true; },
  loadLive: (url) => cached(`live|${url}`, 10 * 60 * 1000, () => loadLive(url)),
  livePlayUrl: async (rawUrl) => {
    let url = String(rawUrl || '');
    const headers = {};
    const bar = url.indexOf('|');
    if (bar > 0) {
      for (const pair of url.slice(bar + 1).split('&')) {
        const eq = pair.indexOf('=');
        if (eq > 0) headers[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
      }
      url = url.slice(0, bar);
    }
    const lower = url.toLowerCase();
    return {
      url: proxyUrlFor(url, headers),
      kind: lower.includes('.m3u8') || lower.includes('type=m3u8') ? 'hls'
        : lower.split('?')[0].endsWith('.flv') ? 'flv' : 'native',
    };
  },
  checkUpdate: async () => {
    try {
      const rel = await fetchUpdateRelease();
      const asset = updateAsset(rel, 'setup');
      if (asset) {
        return { version: CURRENT_VERSION, latestAt: asset.updated_at, size: asset.size };
      }
    } catch (_) { /* API 限流/连不上时走直链 HEAD 兜底 */ }
    // HEAD 也走镜像竞速，别直连 GitHub 干等
    const headUrls = [...PROXY_PREFIXES.map((p) => p + UPDATE_RELEASE_BASE
      + UPDATE_ASSET_NAMES.setup),
    UPDATE_RELEASE_BASE + UPDATE_ASSET_NAMES.setup];
    const res = await Promise.any(headUrls.map(async (u) => {
      const r = await fetch(u, { method: 'HEAD', redirect: 'follow',
        signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r;
    }));
    return {
      version: CURRENT_VERSION,
      latestAt: res.headers.get('last-modified') || '',
      size: Number(res.headers.get('content-length')) || 0,
    };
  },
  downloadUpdate: async (kind) => {
    if (updateDownloading) throw new Error('正在下载更新包，等它下完再点');
    updateDownloading = true;
    try {
      let meta = { size: 0, sha256: '' };
      try {
        const asset = updateAsset(await fetchUpdateRelease(), kind);
        if (asset) {
          meta = {
            size: Number(asset.size) || 0,
            sha256: String(asset.digest || '').startsWith('sha256:')
              ? String(asset.digest).slice(7).toLowerCase() : '',
          };
        }
      } catch (_) { /* API 连不上退化为大小/文件头校验 */ }
      const name = UPDATE_ASSET_NAMES[kind];
      if (!name) throw new Error(`未知更新包类型：${kind}`);
      // 主仓有资产就只走主仓镜像，备用仓只在主仓没资产时用：
      // 主备 10 通道重复测速/分段互相抢带宽，反而慢（Gong 反馈）
      const base = meta.size ? UPDATE_RELEASE_BASE + name
        : UPDATE_FALLBACK_BASE + UPDATE_FALLBACK_NAMES[kind];
      const candidates = [
        ...PROXY_PREFIXES.map((prefix) => ({
          name: prefix.replace('https://', '').replace(/\/$/, ''),
          url: prefix + base,
        })),
        { name: 'GitHub直连', url: base },
      ];
      const downloads = path.join(os.homedir(), 'Downloads');
      const result = await downloadUpdateFile(kind, downloads, meta, {
        candidates,
        fileName: name,
        expectZip: name.endsWith('.zip'),
        onProgress: (prog) => pushEvent('update:progress', prog),
      });
      openDownloaded(result.file, kind === 'setup');
      return result;
    } finally { updateDownloading = false; }
  },
};

// ---------- HTTP 服务：RPC + 事件 + 流代理（同端口） ----------
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}
const server = http.createServer(async (req, res) => {
  req.on('error', () => {});
  res.on('error', () => {});
  try {
    const u = new URL(req.url, proxyBase());
    if (req.method === 'OPTIONS') { sendJson(res, 204, {}); return; }
    if (u.pathname === '/health') { sendJson(res, 200, { ok: true }); return; }
    if (u.pathname === '/events') {
      const since = Number(u.searchParams.get('since')) || 0;
      sendJson(res, 200, {
        seq: eventSeq,
        events: eventQueue.filter((e) => e.seq > since),
      });
      return;
    }
    if (u.pathname === '/rpc' && req.method === 'POST') {
      const chunks = [];
      let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > 4 * 1024 * 1024) throw new Error('rpc body too large');
        chunks.push(c);
      }
      const { method, args } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const fn = methods[method];
      if (!fn) { sendJson(res, 200, { ok: false, error: `unknown method ${method}` }); return; }
      try {
        const data = await fn(...(Array.isArray(args) ? args : []));
        sendJson(res, 200, { ok: true, data });
      } catch (e) {
        sendJson(res, 200, { ok: false, error: rootMsg(e) });
      }
      return;
    }
    if (u.pathname === '/stream') {
      const target = u.searchParams.get('url') || '';
      if (!/^https?:\/\//.test(target)) { res.writeHead(400); res.end('bad url'); return; }
      await handleStream(req, res, target,
        decodeHeadersParam(u.searchParams.get('h')),
        Number(u.searchParams.get('iw')) || 0);
      return;
    }
    if (u.pathname.startsWith('/transcode/')) {
      const [, , id, name] = u.pathname.split('/');
      const file = transcoder.fileFor(id, name || '');
      if (!file) { res.writeHead(404); res.end('no transcode'); return; }
      const headers = {
        'Content-Type': name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      };
      try { headers['Content-Length'] = fs.statSync(file).size; } catch (_) {}
      res.writeHead(200, headers);
      const s = fs.createReadStream(file);
      s.on('error', () => { if (!res.destroyed) res.destroy(); });
      s.pipe(res);
      return;
    }
    if (u.pathname === '/proxy') {
      const doAction = u.searchParams.get('do') || '';
      if (doAction === 'ck') {
        res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return;
      }
      if (['py', 'jar', 'js'].includes(doAction)) {
        const siteKey = u.searchParams.get('site') || '';
        const site = engine.config?.sites.find((s) => s.key === siteKey);
        if (!site) { res.writeHead(404); res.end('no site'); return; }
        const spider = doAction === 'py' ? engine.getPySpider(site)
          : doAction === 'jar' ? engine.getJarSpider(site) : engine.getJsSpider(site);
        const r = await spider.proxy(Object.fromEntries(u.searchParams.entries()));
        if (!r) { res.writeHead(404); res.end('no proxy'); return; }
        res.writeHead(r.code, { 'Content-Type': r.type, 'Access-Control-Allow-Origin': '*' });
        res.end(r.body);
        return;
      }
      const target = u.searchParams.get('url') || '';
      if (/^https?:\/\//.test(target)) {
        const headers = decodeHeadersParam(
          u.searchParams.get('headers') || u.searchParams.get('header'));
        for (const k of ['Referer', 'referer', 'User-Agent', 'user-agent']) {
          if (u.searchParams.get(k)) headers[k] = u.searchParams.get(k);
        }
        await handleStream(req, res, target, headers);
        return;
      }
      res.writeHead(404); res.end('unknown proxy action');
      return;
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    if (res.destroyed || res.writableEnded) return;
    try {
      if (!res.headersSent) sendJson(res, 502, { ok: false, error: rootMsg(e) });
      else res.end();
    } catch (_) {}
  }
});
server.requestTimeout = 0;
server.timeout = 0;
server.keepAliveTimeout = 75000;
server.headersTimeout = 60000;
server.on('connection', (socket) => {
  try { socket.setNoDelay(true); } catch (_) {}
  socket.on('error', () => {});
});
server.on('clientError', (err, socket) => { try { socket.destroy(); } catch (_) {} });
server.on('error', (e) => {
  console.error('sidecar listen failed:', e && e.message);
  try {
    fs.writeFileSync(path.join(userData, 'sidecar-error.txt'),
      'listen failed: ' + String((e && e.stack) || e));
  } catch (_) {}
  process.exit(1);
});
server.listen(0, '127.0.0.1', () => {
  proxyPort = server.address().port;
  // 端口文件通道：stdout 管道万一被吞，壳轮询这个文件也能拿到端口
  try {
    const tmp = path.join(userData, 'sidecar-port.txt.tmp');
    fs.writeFileSync(tmp, String(proxyPort));
    fs.renameSync(tmp, path.join(userData, 'sidecar-port.txt'));
  } catch (_) {}
  console.log(`ORANGE_SIDECAR_PORT=${proxyPort}`);
});

// 壳退出时 stdin 关闭 -> 自行收尾，不留孤儿进程。
// 仅壳显式开启时监听（本地手动跑 stdin 关闭不该自退）。
if (process.env.ORANGE_SIDECAR_STDIN_WATCH === '1') {
  process.stdin.on('end', () => shutdown());
  process.stdin.resume();
}
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  flushStoreSync();
  try { transcoder.stop(); } catch (_) {}
  disposeAllSpiders();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
