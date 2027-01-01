'use strict';
/* 一个橙子 Windows 版核心引擎：与手机版 Core.kt 同一套规则移植。
 * 支持 type 0/1 CMS、type 4 远程接口、type 3 的 JS(drpy) 爬虫（见 js-spider.js）
 * 和 Python 爬虫（见 py-spider.js，exe 内置 CPython 运行时）。
 * jar 爬虫（见 jar-spider.js，exe 内置精简 JRE）：普通 dex jar 转
 * class 后 JVM 跑；加固 jar（.guard+.so，饭太硬/王二小）电脑解不开，
 * 检测到屏蔽并计数说明。磁力站屏蔽不显示。 */

// 配置站普遍按 UA 分流：浏览器 UA 给网页，okhttp UA 才给真配置（与手机版 Net.UA 一致）
const UA = 'okhttp/3.12.0';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/**
 * GitHub raw 国内常连不上/极慢：配置里 .py/.js 代码地址全是
 * raw.githubusercontent.com 时（zc1230/tvbox-py 184 站全是），
 * 配置本身换 jsdelivr 也没用，蜘蛛代码还是拉不到。GET 时先试
 * jsdelivr 镜像（cdn.jsdelivr.net/gh/owner/repo@branch/path），
 * 失败再回原地址。反过来 jsdelivr 地址也补 raw 兜底。
 */
function githubMirrorCandidates(url) {
  const u = String(url || '').trim();
  const out = [];
  const add = (candidate) => {
    if (candidate && !out.includes(candidate)) out.push(candidate);
  };
  // ghproxy 类代理前缀（ghproxy.net / gh-proxy.net / git.yylx.win 等）：
  // 解出内嵌的 raw/github 地址再生成镜像，代理本身 404 时还有别的路
  // （2026-12-25 瓜子APP：ghproxy 里 drpy2.min.js 404 Unexpected token）。
  let inner = u;
  const proxied = u.match(/^https?:\/\/[^/]+\/(https?:\/\/(?:raw\.githubusercontent\.com|gist\.githubusercontent\.com|github\.com)\/.+)$/i);
  if (proxied) inner = proxied[1];
  let m = inner.match(/^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/i)
    || inner.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:raw|blob)\/([^/]+)\/(.+)$/i);
  if (!m) {
    m = inner.match(/^https:\/\/cdn\.jsdelivr\.net\/gh\/([^/]+)\/([^/@]+)@([^/]+)\/(.+)$/i);
    if (m) {
      const [, owner, repo, branch, path] = m;
      const raw = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}`;
      add(u);
      add(`https://ghproxy.net/${raw}`);
      add(`https://gh-proxy.com/${raw}`);
      add(`https://gh-proxy.org/${raw}`);
      add(`https://mirror.ghproxy.com/${raw}`);
      add(`https://gh.nny.de5.net/${raw}`);
      add(raw);
      addDepsStripped(add, owner, repo, branch, path);
      return out;
    }
    // GitHub release/仓库压缩包/gist：jsdelivr 用不了，走 gh 代理前缀
    // 竞速（2027-01-01 Gong：配置很多是 GitHub 的，用户填原地址即可，
    // 不用自己拼代理；蜘蛛 jar 同理走 fetchBytes/fetchText 这里）
    if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:releases\/download|archive)\//i.test(inner)
      || /^https:\/\/gist\.githubusercontent\.com\//i.test(inner)) {
      add(`https://gh-proxy.org/${inner}`);
      add(`https://gh-proxy.com/${inner}`);
      add(`https://ghproxy.net/${inner}`);
      add(`https://mirror.ghproxy.com/${inner}`);
      add(`https://gh.nny.de5.net/${inner}`);
      add(inner);
      add(u);
      return out;
    }
    return [u];
  }
  const [, owner, repo, branch, path] = m;
  const raw = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}`;
  add(`https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${path}`);
  // 国内镜像通道（与手机版一致）：jsdelivr/raw 在国内也常连不上，
  // qist js.json、zc1230 tvbox-py 两个地址都加载不出来就是这类
  add(`https://ghproxy.net/${raw}`);
  add(`https://gh-proxy.com/${raw}`);
  add(`https://gh-proxy.org/${raw}`);
  add(`https://mirror.ghproxy.com/${raw}`);
  add(`https://gh.nny.de5.net/${raw}`);
  add(raw);
  // 配置生成器把 deps 拼到 dist 子目录下（dist/drpy/deps/...）时原路径
  // 在仓库里不存在、所有镜像都 404，实际文件在仓库根 deps/...：
  // 补一条去掉 deps 之前前缀的候选（hebijunge drpy-full 实测）。
  addDepsStripped(add, owner, repo, branch, path);
  add(u);
  return out;
}

function addDepsStripped(add, owner, repo, branch, path) {
  const idx = path.indexOf('/deps/');
  if (idx <= 0) return;
  const stripped = path.slice(idx + 1);
  const raw = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${stripped}`;
  add(`https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${stripped}`);
  add(`https://ghproxy.net/${raw}`);
  add(raw);
}

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isTransientNetError = (e) => /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|fetch failed/i
  .test(String((e && e.message) || e));

/**
 * 镜像候选并行竞速（hedged）：第一个立即发，600ms 没回来就并行发
 * 第二个，依次类推；任一成功立即用并掐掉其余。旧版串行逐个试、
 * 每个还重试 3 次，国内第一个镜像连不上时光等超时就几十秒
 * （2026-12-25 Gong 反馈加载配置缓慢）。
 * 候选快速失败时不等间隔、立即发下一个。
 */
function raceHedged(candidates, attempt, staggerMs = 600) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let nextIndex = 0;
    let running = 0;
    let failures = 0;
    let lastErr = null;
    let timer = null;
    const controllers = new Set();
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      for (const c of controllers) { try { c.abort(); } catch (_) {} }
      fn(value);
    };
    const launch = () => {
      if (settled || nextIndex >= candidates.length) return;
      const candidate = candidates[nextIndex++];
      const controller = new AbortController();
      controllers.add(controller);
      running += 1;
      if (nextIndex < candidates.length) {
        timer = setTimeout(launch, staggerMs);
      }
      Promise.resolve()
        .then(() => attempt(candidate, controller.signal))
        .then((value) => finish(resolve, value))
        .catch((e) => {
          running -= 1;
          failures += 1;
          controllers.delete(controller);
          if (settled) return;
          if (!/abort/i.test(String((e && e.message) || e))) lastErr = e;
          else if (!lastErr) lastErr = e;
          if (failures >= candidates.length) {
            finish(reject, lastErr || new Error('请求失败'));
          } else if (running === 0) {
            if (timer) clearTimeout(timer);
            launch();
          }
        });
    };
    launch();
  });
}

async function fetchText(url, opts = {}) {
  const isGet = !opts.method || /^get$/i.test(opts.method);
  const candidates = isGet ? githubMirrorCandidates(url) : [url];
  if (candidates.length > 1) {
    return raceHedged(candidates, (candidate, signal) => fetchTextOnce(candidate, {
      ...opts,
      signal,
      timeoutMs: Math.min(opts.timeoutMs || 10000, 10000),
    }));
  }
  let lastErr;
  for (let attempt = 0; attempt < (isGet ? 3 : 1); attempt++) {
    try {
      return await fetchTextOnce(candidates[0], opts);
    } catch (e) {
      lastErr = e;
      if (!isTransientNetError(e)) break;
      if (attempt < 2) await sleepMs(600 * (attempt + 1));
    }
  }
  throw lastErr;
}

async function fetchTextOnce(url, opts = {}) {
  const headers = { 'User-Agent': UA, ...(opts.headers || {}) };
  const { timeoutMs, signal: outerSignal, ...rest } = opts;
  // 有超时就真掐连接：搜索单站超时后不留悬空请求占带宽；
  // 镜像竞速的取消信号也要能掐掉落选候选
  const signals = [];
  if (timeoutMs) signals.push(AbortSignal.timeout(timeoutMs));
  if (outerSignal) signals.push(outerSignal);
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  let res;
  try {
    res = await fetch(url, { ...rest, headers, redirect: 'follow', signal });
  } catch (e) {
    // 证书过期/自签的站（手机版 2026-12-24 歪比巴卜同款问题）：
    // Node fetch 没有 verify=false 开关，退到 https 模块放行证书重试一次
    if (/certificate|CERT_|SSL|TLS/i.test(String(e && (e.cause || e)))) {
      return fetchTextInsecure(url, opts);
    }
    throw new Error(`请求失败：${rootMsg(e)}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  // 蜘蛛代码下载必须严格：404 正文当 JS 解析就是 Unexpected token
  if (!res.ok && (buf.length === 0 || opts.throwOnHttpError)) {
    throw new Error(`请求失败 HTTP ${res.status}`);
  }
  const text = buf.toString('utf8');
  // 代理镜像常拿 200 回 HTML 错误页，同样不能当 JS/JSON 用，抛错换镜像
  if (opts.rejectHtml && /^\s*</.test(text)) {
    throw new Error(`请求失败 HTTP ${res.status}（返回 HTML 不是代码）`);
  }
  return text;
}

function fetchTextInsecure(url, opts = {}) {
  const https = require('https');
  const http = require('http');
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method: opts.method || 'GET',
      headers: { 'User-Agent': UA, ...(opts.headers || {}) },
      rejectUnauthorized: false,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        resolve(fetchTextInsecure(new URL(res.headers.location, url).toString(), opts));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if ((res.statusCode < 200 || res.statusCode >= 300)
          && (text.length === 0 || opts.throwOnHttpError)) {
          reject(new Error(`请求失败 HTTP ${res.statusCode}`));
        } else if (opts.rejectHtml && /^\s*</.test(text)) {
          reject(new Error(`请求失败 HTTP ${res.statusCode}（返回 HTML 不是代码）`));
        } else resolve(text);
      });
    });
    req.on('error', reject);
    if (opts.signal) {
      if (opts.signal.aborted) req.destroy(new Error('请求已取消'));
      else opts.signal.addEventListener('abort',
        () => req.destroy(new Error('请求已取消')), { once: true });
    }
    req.setTimeout(opts.timeoutMs || 20000, () => req.destroy(new Error('请求超时')));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function fetchBytes(url, opts = {}) {
  const candidates = githubMirrorCandidates(url);
  // 配置地址 http 被重置时补 https 同址兜底（反之亦然）
  const swapped = /^http:\/\//i.test(url) ? `https://${url.slice(7)}`
    : /^https:\/\//i.test(url) && candidates.length === 1 ? `http://${url.slice(8)}` : '';
  if (swapped && !candidates.includes(swapped)) candidates.push(swapped);
  // 全部候选并行竞速：先回来的有效内容胜出。validate 不过的
  // （镜像拿 200 回 HTML 错误页）不算成功，继续等其他候选。
  return raceHedged(candidates, async (candidate, signal) => {
    const res = await fetch(candidate, {
      headers: { 'User-Agent': UA }, redirect: 'follow',
      // kstore 这类配置站国内慢，单候选给 25 秒；并行竞速下
      // 总等待约等于最快候选，不再串行叠加
      signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
    });
    if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (opts.validate && opts.validate(bytes) === false) {
      throw new Error('下载内容校验不通过');
    }
    return bytes;
  }, 500);
}

function rootMsg(e) {
  let cur = e;
  while (cur && cur.cause) cur = cur.cause;
  return String((cur && cur.message) || e || '未知错误');
}

/** JSON 容错：去 BOM/注释行/尾逗号。 */
function parseJsonLoose(text) {
  let t = String(text).replace(/^﻿/, '').trim();
  try { return JSON.parse(t); } catch (_) {}
  t = t.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  t = t.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(t);
}

/** 配置解码：纯 JSON / 伪装图片 ** 后 base64（饭太硬）/ 纯 base64。 */
function decodeConfig(bytes) {
  const raw = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
    ? bytes.subarray(3) : bytes;
  const text = raw.toString('utf8');
  try { return parseJsonLoose(text); } catch (_) {}
  let idx = text.indexOf('**');
  while (idx >= 0) {
    const v = decodeBase64Json(text.slice(idx + 2));
    if (v) return v;
    idx = text.indexOf('**', idx + 2);
  }
  const v = decodeBase64Json(text);
  if (v) return v;
  throw new Error('配置格式无法识别（拿到的不是配置 JSON）');
}

function decodeBase64Json(raw) {
  const b64 = String(raw).replace(/[^A-Za-z0-9+/=]/g, '');
  if (b64.length < 16) return null;
  try { return parseJsonLoose(Buffer.from(b64, 'base64').toString('utf8')); }
  catch (_) { return null; }
}

function fieldStr(o, key, fallback = '') {
  const v = o ? o[key] : undefined;
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
function fieldInt(o, key, fallback) {
  const v = o ? o[key] : undefined;
  if (typeof v === 'number') return Math.trunc(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') {
    const n = parseInt(v.trim(), 10);
    if (!Number.isNaN(n)) return n;
    if (/^(true|yes)$/i.test(v.trim())) return 1;
    if (/^(false|no)$/i.test(v.trim())) return 0;
  }
  return fallback;
}
function entryList(root, key) {
  const v = root ? root[key] : undefined;
  if (Array.isArray(v)) return v.filter((x) => x && typeof x === 'object');
  if (v && typeof v === 'object') {
    if ('api' in v || 'url' in v) return [v];
    return Object.values(v).filter((x) => x && typeof x === 'object');
  }
  return [];
}

/** 磁力站判定：与手机版 isMagnetSite 逐条一致（荐片豁免、网盘豁免弱词）。 */
function isNetdiskText(text) {
  if (!text) return false;
  const t = String(text).toLowerCase();
  const kw = ['网盘', '云盘', '夸克', '夸父', '优汐', '嘟嘟', 'quark', '阿里云', 'aliyun', 'alipan',
    'csp_ali', 'csp_quark', 'csp_uc', 'csp_baidu', 'csp_115', 'csp_pan', 'panquark', 'panali',
    'panuc', 'pan115', 'panbaidu', 'pantianyi', 'panxunlei', 'pan123', 'quarkps', '百度网',
    '天翼云', '迅雷云', 'pikpak', '123pan', '移动云', '联通云', '玩偶', 'wogg', '盘搜', 'pansou',
    'alist', '💾', 'pan.quark', 'quark.cn', 'drive.uc', 'aliyundrive', 'alipan.com',
    'pan.baidu', 'cloud.189', '115.com', 'xunlei.com', '123pan.com'];
  if (kw.some((k) => t.includes(k))) return true;
  if (/(?<![a-z])pan(?![a-z])/.test(t)) return true;
  return /"(quark|uc|ali|aliyun|alipan|115|baidu|tianyi|xunlei|123pan|pikpak)"\s*:/.test(t);
}
function isNetdiskSite(site) {
  return [site.name, site.key, site.api, site.ext, site.jar].some(isNetdiskText);
}
function isMagnetSite(site) {
  const t = `${site.name}|${site.key}|${site.api}`.toLowerCase();
  if (t.includes('荐片') || t.includes('jpj') || t.includes('jianpian')) return false;
  const ext = String(site.ext || '').toLowerCase();
  const strong = ['磁力', 'magnet', 'torrent', 'ed2k', '电驴', '电影港', 'dygang',
    'new6v', 'xb6v', 'bt之家', 'bt天堂', 'bttoo', '种子站', 'cili'];
  if (strong.some((k) => t.includes(k))) return true;
  if (['磁力', 'magnet', 'torrent', 'xb6v', 'dygang'].some((k) => ext.includes(k))) return true;
  if (isNetdiskSite(site)) return false;
  if (t.includes('6v')) return true;
  if (/(?<![a-z])bt(?![a-z0-9])/.test(t)) return true;
  const keyApi = `${site.key}|${site.api}`.toLowerCase();
  if (keyApi.includes('thunder')) return true;
  return false;
}

/** 18+ 站判定：与手机版 isAdultSite 逐条一致（Gong 2026-12-26 要求屏蔽）。
 * zc1230 配置 66 个站名带 [18+] 前缀、api 在 sources/18+/ 下；只认明确
 * 标记（18+/18禁/🔞/成人/色情/瑟影、/adult/ 路径、英文 adult/porn/jav
 * 整词、站名 AV 整词），不拿福利/午夜等模糊词扫，防误伤正常站。
 * ext 只认中文强词与 18+，不扫英文短词防 token 误伤。 */
function isAdultSite(site) {
  const norm = (x) => String(x || '').toLowerCase()
    .replace(/%2b/g, '+').replace(/%2f/g, '/').replace(/＋/g, '+');
  const t = norm(`${site.name}|${site.key}|${site.api}`);
  const strong = ['18+', '18禁', '🔞', '成人', '色情', '瑟影', '黄色视频', '黄色影院',
    '黄色仓库', '福利视频', '福利影院', '福利站', '福利姬', '麻豆', '草榴', '性爱',
    '偷拍', '/adult/', '/18+/'];
  if (strong.some((k) => t.includes(k))) return true;
  if (/(?<![a-z])(adult|porn|xnxx|xhamster|jav|missav|jable|onlyfans|pornhub)(?![a-z])/.test(t)) return true;
  if (/(?<![a-z])av(?![a-z])/.test(norm(site.name))) return true;
  const ext = norm(site.ext);
  return ['18+', '18禁', '🔞', '成人', '色情', '瑟影', '/adult/', '/18+/']
    .some((k) => ext.includes(k));
}

/** 成人分类判定（Gong 2026-12-30 真机：[影视]vip影院 分类「福利片」+
 * 首页大量福利片漏屏蔽）：分类名含福利/伦理/成人/三级/情色等整类隐藏。
 * 只看分类名本身，正常分类（电影/电视剧/综艺/动漫/纪录片）不命中。 */
const ADULT_CATEGORY_WORDS = ['福利', '伦理', '成人', '三级', '情色', '色情',
  '18+', '18禁', '🔞', '激情', '艳情', '风月', '香艳', '里番', 'h漫',
  '绅士', '老司机', '麻豆', '草榴', '性爱', '偷拍', '瑟影', '黄色'];
function isAdultCategoryName(name) {
  const t = String(name || '').toLowerCase().replace(/＋/g, '+');
  return ADULT_CATEGORY_WORDS.some((k) => t.includes(k));
}

/** 成人影片判定：以类型/备注/标签字段为主，片名只认「福利片」强标记，
 * 「福利」单独作片名普通词（如《福利院的故事》）不误伤。 */
function isAdultVod(vod) {
  if (!vod) return false;
  const typeText = `${vod.typeName || ''}`.toLowerCase();
  if (ADULT_CATEGORY_WORDS.some((k) => typeText.includes(k))) return true;
  const remarkText = `${vod.remark || ''}|${vod.tag || ''}`.toLowerCase();
  if (['福利片', '成人', '情色', '色情', '三级片', '18+', '18禁', '🔞', '伦理片']
    .some((k) => remarkText.includes(k))) return true;
  return String(vod.name || '').includes('福利片');
}
function filterAdultVods(list) {
  return (list || []).filter((v) => !isAdultVod(v));
}

/** jar 站判定：type 3 且不是 JS/Python 爬虫，就是 csp_ 开头的 jar 爬虫类。 */
function isJarSite(site) {
  if (site.type !== 3 || isPySite(site)) return false;
  const apiPath = String(site.api || '').split('?')[0].toLowerCase();
  return !apiPath.endsWith('.js') && !apiPath.endsWith('.py');
}

/** Python 站判定，两种写法都认：
 * 1) api 是 .py 地址，ext 是蜘蛛参数；
 * 2) PyramidStore/hipy 写法：api 是 py_xxx，ext 是 .py 文件地址。 */
function isPySite(site) {
  if (site.type !== 3) return false;
  const apiPath = String(site.api || '').split('?')[0].toLowerCase();
  if (apiPath.endsWith('.py')) return true;
  const extPath = String(site.ext || '').trim().split('?')[0].toLowerCase();
  return apiPath.startsWith('py_') && extPath.endsWith('.py');
}

/** Python 蜘蛛代码地址：写法1在 api，写法2在 ext。 */
function pyCodeUrl(site) {
  const apiPath = String(site.api || '').split('?')[0].toLowerCase();
  return apiPath.endsWith('.py') ? site.api : String(site.ext || '').trim();
}

/** 电脑版能不能跑这个站：能跑返回 ''，不能返回原因。 */
function unsupportedReason(site) {
  if (site.type === 0 || site.type === 1 || site.type === 4) return '';
  if (site.type === 3) {
    const apiPath = site.api.split('?')[0].toLowerCase();
    if (apiPath.endsWith('.js')) return '';
    if (isPySite(site)) return '';
    return ''; // jar 站走 Java 宿主；加固 jar 在配置加载时检测屏蔽（guardedJar）
  }
  return `暂不支持 type=${site.type} 的站点`;
}

/** 配置里的相对路径按配置地址补全（手机版构建 296 同款，Windows 之前漏了）：
 * qist js.json 这类配置 api 全是 ./js/xxx.js，不补全每个 JS 站搜索时
 * 都先起 worker 再报 Invalid URL，几十站排队失败，搜索自然慢。
 * 只补看着像路径的值：./ ../ / 开头，或无空格的 .js/.py/.json/.txt 文件；
 * csp_ 类名、ext 里的 JSON/令牌原样不动。中文/方括号文件名编码。 */
function resolveConfigUrl(value, baseUrl) {
  const v = String(value || '').trim();
  if (!v || !baseUrl || /^https?:\/\//i.test(v)) return v;
  const pathLike = v.startsWith('./') || v.startsWith('../') || v.startsWith('/')
    || (!/[\s{}<>]/.test(v) && /\.(js|py|json|txt)(\?[^#]*)?$/i.test(v));
  if (!pathLike) return v;
  try {
    return new URL(v, baseUrl).toString().replace(/\[/g, '%5B').replace(/\]/g, '%5D');
  } catch (_) { return v; }
}

function parseConfig(bytes, baseUrl = '') {
  const root = decodeConfig(bytes);
  const sites = [];
  for (const o of entryList(root, 'sites')) {
    try {
      const api = resolveConfigUrl(fieldStr(o, 'api').trim(), baseUrl);
      if (!api || api === 'null') continue;
      const site = {
        key: fieldStr(o, 'key', api) || api,
        name: fieldStr(o, 'name', api) || api,
        type: fieldInt(o, 'type', 0),
        api,
        ext: resolveConfigUrl(fieldStr(o, 'ext'), baseUrl),
        jar: fieldStr(o, 'jar') === 'null' ? '' : resolveConfigUrl(fieldStr(o, 'jar').split(';')[0].trim(), baseUrl),
        searchable: fieldInt(o, 'searchable', 1),
        changeable: fieldInt(o, 'changeable', 1),
        indexs: fieldInt(o, 'indexs', 0),
      };
      site.magnet = isMagnetSite(site);
      site.netdisk = isNetdiskSite(site);
      site.adult = isAdultSite(site);
      site.isJar = isJarSite(site);
      site.guardedJar = false; // 配置加载后探 jar 填：加固 jar 屏蔽
      site.isPy = isPySite(site);
      site.unsupported = unsupportedReason(site);
      sites.push(site);
    } catch (_) { /* 单站字段异常只跳过该站 */ }
  }
  if (!sites.length) throw new Error('配置里没有可用站点');
  // 站点置顶前五（Gong 2026-12-30）：剧踪影院/厂长影视/咕噜影视/金牌影视/西瓜，
  // 按名称包含匹配，其余保持配置原序（稳定排序）。TMDB推荐是界面虚拟
  // 入口、不在 sites 里，下拉里仍在最前。默认站仍按 indexs 逻辑，不受影响。
  const pinRank = (name) => {
    const pins = ['剧踪影院', '厂长影视', '咕噜影视', '金牌影视', '西瓜'];
    const i = pins.findIndex((k) => name.includes(k));
    return i < 0 ? pins.length : i;
  };
  sites.sort((a, b) => pinRank(a.name) - pinRank(b.name));
  const lives = entryList(root, 'lives')
    .map((o) => ({ name: fieldStr(o, 'name', '直播') || '直播', url: resolveConfigUrl(fieldStr(o, 'url').trim(), baseUrl) }))
    .filter((l) => l.url);
  const parses = entryList(root, 'parses')
    .map((o) => ({ name: fieldStr(o, 'name', '解析') || '解析', type: fieldInt(o, 'type', 0), url: resolveConfigUrl(fieldStr(o, 'url').trim(), baseUrl) }))
    .filter((p) => p.url);
  const spiderRaw = fieldStr(root, 'spider').trim();
  return {
    sites, lives, parses,
    spider: spiderRaw === 'null' ? '' : resolveConfigUrl(spiderRaw.split(';')[0].trim(), baseUrl),
  };
}

/** 下载配置原始字节并校验能解码（镜像回 HTML 错误页不算成功）。 */
async function fetchConfigBytes(url) {
  return fetchBytes(url.trim(), { validate: (bytes) => { decodeConfig(bytes); } });
}

async function loadConfig(url) {
  return parseConfig(await fetchConfigBytes(url), url.trim());
}

// ---------- 结果解析（与手机版 ResultParser 对应） ----------

function stripActionMarks(text) {
  return String(text || '').replace(/\[a=[^\]]*?\/\]/g, '').replace(/\[a=[^\]]*?\]/g, '')
    .replace(/\[\/a\]/g, '').trim();
}
// 元数据清洗（厂长影视主演是 [a=cr:{"name":"赵丽颖"}]赵丽颖[/a] 原始标记，
// 手机版构建 379 已清、Windows 漏了）：BBCode 式标记只留内文，HTML 标签
// 去掉，HTML 实体解码。数据层一处共用，列表/详情/搜索展示都干净。
function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}
function cleanMetaText(text) {
  return decodeHtmlEntities(String(text || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p\s*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    // [a=cr:{...}]名字[/a] 及 [b]/[color=..] 等 BBCode：去标记留内文，
    // 只认已知标签名，简介里正常的 [括号] 内容不误删
    .replace(/\[(?:a|b|i|u|s|color|size|url|img|quote|code|font|align|center|left|right|list|table|tr|td|span|div|p|br|hr|sup|sub|em|strong)(?:=[^\]]*)?\]/gi, '')
    .replace(/\[\/(?:a|b|i|u|s|color|size|url|img|quote|code|font|align|center|left|right|list|table|tr|td|span|div|p|sup|sub|em|strong)\]/gi, ''))
    .replace(/\s+/g, ' ')
    .trim();
}
// 主演/导演名单：标记分隔的名字拆开去重，用「 / 」连；无标记时按
// 常见分隔符拆，外国名里的空格保留
function cleanNameList(text) {
  const marked = String(text || '').replace(/\[\/a\]/gi, '\u0001');
  const cleaned = cleanMetaText(marked);
  const parts = cleaned.split(/[\u0001/／,，、;；|]+/)
    .map((s) => s.trim()).filter(Boolean);
  const seen = new Set();
  const names = [];
  for (const p of parts) {
    // 标记分隔时每段可能还粘着空格分隔的多个中文名
    const subs = marked.includes('\u0001') ? p.split(/\s+/) : [p];
    for (const s of subs) {
      const name = s.trim();
      if (name && !seen.has(name)) { seen.add(name); names.push(name); }
    }
  }
  return names.join(' / ');
}
function fieldText(o, key) {
  const v = o ? o[key] : undefined;
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) return v.map((x) => String(x ?? '')).join('#');
  return String(v);
}
/** 集号提取：第72集 / EP72 / 72 / 72话；认不出返回 null。 */
function episodeNumber(name) {
  const text = String(name || '').trim();
  const m = text.match(/第\s*(\d+(?:\.\d+)?)\s*[集话期回]/)
    || text.match(/^(?:EP|E)\s*0*(\d+(?:\.\d+)?)(?=$|[\s集话期回上下\-_:：])/i)
    || text.match(/^0*(\d+(?:\.\d+)?)(?=$|[\s集话期回上下\-_:：])/);
  return m ? Number(m[1]) : null;
}

/**
 * 选集统一正序：有些站把集倒着给（72→1），区间按位置算 1-20，
 * 显示的却是 72-53，区间和集号对不上，自动播放还会先播最新一集。
 * 集号覆盖够高时按集号升序稳定排序；认不出集号的不动原序。
 */
function sortEpisodes(eps) {
  if (!Array.isArray(eps) || eps.length < 2) return eps;
  const numbered = eps.map((ep, i) => ({ ep, i, n: episodeNumber(ep.name) }));
  const withNum = numbered.filter((x) => x.n !== null);
  if (withNum.length < 2 || withNum.length / eps.length < 0.8) return eps;
  // 已是正序就不动（避免同号上/下等被无谓重排）
  let descending = 0;
  for (let i = 1; i < withNum.length; i++) {
    if (withNum[i].n < withNum[i - 1].n) descending++;
  }
  if (!descending) return eps;
  return numbered
    .sort((a, b) => {
      if (a.n === null && b.n === null) return a.i - b.i;
      if (a.n === null) return 1;
      if (b.n === null) return -1;
      return a.n - b.n || a.i - b.i;
    })
    .map((x) => x.ep);
}

/** 一条线路的选集串（集名$地址#集名$地址）拆分并转正序，同地址集去重。 */
function parseEpisodeList(text) {
  const seen = new Set();
  const eps = String(text || '').split('#').filter((s) => s.trim()).map((ep) => {
    const i = ep.indexOf('$');
    return i >= 0 ? { name: ep.slice(0, i), id: ep.slice(i + 1) } : { name: '播放', id: ep };
  }).filter((ep) => {
    const id = ep.id.trim();
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return sortEpisodes(eps);
}

/** 线路名规范化：全半角/大小写/空白/标点差异不算不同线路
 * （「剧踪独家[热播X]」与「剧踪独家 热播x」同一条），
 * 但热播X/热播Y/热播②这类尾缀不同仍是不同线路，不误删。 */
function normalizeSourceName(name) {
  return String(name || '').normalize('NFKC').toLowerCase()
    .replace(/[\s[\]【】()（）{}<>《》·・\-_|/\\:：;；,，.。!！?？'"“”‘’]+/g, '');
}

/** 线路去重（Gong 2026-12-30：线路里好几个重复源）：
 * 1) 名称规范化相同 → 合并成一条，集数按地址去重拼接（不丢集）；
 * 2) 集数地址集合完全相同 → 只留第一条（名字不同也是真重复）；
 * 名字相近但地址不同的（热播X/Y/②）全部保留。 */
function dedupePlaySources(sources) {
  const out = [];
  const byName = new Map();
  const byAddrSet = new Map();
  for (const src of sources || []) {
    if (!src || !src.episodes || !src.episodes.length) continue;
    const nameKey = normalizeSourceName(src.name);
    const addrKey = [...new Set(src.episodes.map((e) => e.id.trim()))].sort().join('\n');
    const sameName = nameKey ? byName.get(nameKey) : null;
    if (sameName) {
      const have = new Set(sameName.episodes.map((e) => e.id.trim()));
      for (const ep of src.episodes) {
        if (!have.has(ep.id.trim())) { sameName.episodes.push(ep); have.add(ep.id.trim()); }
      }
      sameName.episodes = sortEpisodes(sameName.episodes);
      // 合并后地址集合变了，登记新集合，后续同集合的重复线也能认出
      byAddrSet.set([...have].sort().join('\n'), sameName);
      continue;
    }
    if (byAddrSet.has(addrKey)) continue;
    const entry = { name: src.name, episodes: [...src.episodes] };
    out.push(entry);
    if (nameKey) byName.set(nameKey, entry);
    byAddrSet.set(addrKey, entry);
  }
  return out;
}

function parseVod(o) {
  const sources = [];
  for (const [fromKey, urlKey] of [['vod_play_from', 'vod_play_url'], ['vod_down_from', 'vod_down_url']]) {
    const from = fieldText(o, fromKey);
    const url = fieldText(o, urlKey);
    if (!url) continue;
    let froms = from.split('$$$').filter((s) => s.trim());
    if (!froms.length) froms = [fromKey.includes('down') ? '下载' : '播放'];
    const urls = url.split('$$$');
    froms.forEach((name, idx) => {
      const eps = parseEpisodeList(urls[idx] || '');
      if (eps.length) sources.push({ name, episodes: eps });
    });
  }
  const picKeys = ['vod_pic', 'pic', 'vod_pic_slide', 'pic_slide', 'cover', 'vod_cover',
    'image', 'img', 'poster', 'thumb', 'vod_thumb', 'artwork', 'vod_img'];
  return {
    id: fieldStr(o, 'vod_id'),
    name: cleanMetaText(fieldStr(o, 'vod_name')),
    pic: picKeys.map((k) => fieldStr(o, k).trim()).find(Boolean) || '',
    // 横版轮播图单独留：有它首页横幅全幅清晰，没有才用竖海报（不硬拉宽）
    picSlide: ['vod_pic_slide', 'pic_slide', 'vod_backdrop', 'backdrop', 'vod_pic_banner', 'banner']
      .map((k) => fieldStr(o, k).trim()).find(Boolean) || '',
    remark: cleanMetaText(fieldStr(o, 'vod_remarks')),
    score: cleanMetaText(fieldStr(o, 'vod_score') || fieldStr(o, 'vod_douban_score')),
    year: cleanMetaText(fieldStr(o, 'vod_year')),
    area: cleanMetaText(fieldStr(o, 'vod_area')),
    typeName: cleanMetaText(fieldStr(o, 'type_name')),
    actor: cleanNameList(fieldStr(o, 'vod_actor')),
    director: cleanNameList(fieldStr(o, 'vod_director')),
    content: cleanMetaText(fieldStr(o, 'vod_content')),
    playSources: dedupePlaySources(sources),
    action: fieldStr(o, 'action'),
    tag: fieldStr(o, 'vod_tag') || fieldStr(o, 'tag'),
  };
}
function vodList(json) {
  const t = String(json || '').trim();
  if (!t || ['{}', '[]', 'null', 'undefined'].includes(t)) return [];
  let root;
  try { root = parseJsonLoose(t); } catch (_) {
    try {
      const arr = JSON.parse(t);
      return Array.isArray(arr) ? arr.filter((x) => x && typeof x === 'object').map(parseVod) : [];
    } catch (_) { return []; }
  }
  if (Array.isArray(root)) return root.filter((x) => x && typeof x === 'object').map(parseVod);
  const arr = root.list || root.data || root.result || root.vods;
  if (!Array.isArray(arr)) {
    return ('vod_id' in root || 'vod_name' in root || 'vod_play_url' in root)
      ? [parseVod(root)] : [];
  }
  return arr.filter((x) => x && typeof x === 'object').map(parseVod);
}
function categories(json) {
  try {
    const root = parseJsonLoose(json);
    if (!Array.isArray(root.class)) return [];
    return root.class.map((o) => ({ id: fieldStr(o, 'type_id'), name: cleanMetaText(fieldStr(o, 'type_name')) }))
      .filter((c) => c.name && !isAdultCategoryName(c.name));
  } catch (_) { return []; }
}
function pageInfo(json) {
  try {
    const root = parseJsonLoose(json);
    const num = (...keys) => {
      for (const k of keys) {
        const n = parseInt(root[k], 10);
        if (n > 0) return n;
      }
      return 0;
    };
    return {
      page: num('page', 'pg', 'currentPage', 'pageNum'),
      pageCount: num('pagecount', 'pageCount', 'pages', 'totalPage', 'totalPages'),
      total: num('total', 'totalcount', 'totalCount', 'count'),
    };
  } catch (_) { return { page: 0, pageCount: 0, total: 0 }; }
}

function isMediaUrl(raw) {
  const u = String(raw || '').trim().replace(/^["']|["']$/g, '').toLowerCase();
  if (!u) return false;
  const path = u.split('?')[0].split('#')[0];
  return ['.m3u8', '.mp4', '.mkv', '.flv', '.mpd', '.mov', '.avi', '.ts',
    '.webm', '.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg'].some((e) => path.endsWith(e))
    || u.includes('.m3u8?') || u.includes('.mp4?') || u.includes('type=m3u8')
    || u.includes('mime_type=video') || u.includes('video_mp4');
}

function parsePlayResult(json) {
  const t = String(json || '').trim().replace(/^["']|["']$/g, '');
  if (!t || ['{}', '[]', 'null', 'undefined'].includes(t)) return { url: '', headers: {}, parse: 0 };
  if (/^(https?:)?\/\//.test(t) || t.startsWith('proxy://')) {
    return { url: t.split('\n')[0].trim(), headers: {}, parse: 0 };
  }
  let root;
  try { root = parseJsonLoose(json); } catch (_) {
    const m = t.match(/https?:\/\/[^\s"'<>|]+/);
    return { url: m ? m[0] : '', headers: {}, parse: 0 };
  }
  const headers = {};
  for (const hRoot of [root, root.data, root.result]) {
    if (!hRoot || typeof hRoot !== 'object') continue;
    for (const key of ['header', 'headers']) {
      const raw = hRoot[key];
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) headers[k] = String(v);
      } else if (typeof raw === 'string' && raw.trim()) {
        try {
          const h = JSON.parse(raw);
          for (const [k, v] of Object.entries(h)) headers[k] = String(v);
        } catch (_) {
          for (const line of raw.split('\n')) {
            const i = line.indexOf(':');
            if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
          }
        }
      }
    }
  }
  let url = '';
  for (const cand of [root.url, root.playUrl, root.play_url,
    root.data && root.data.url, root.result && root.result.url,
    typeof root.data === 'string' && root.data.startsWith('http') ? root.data : '']) {
    if (Array.isArray(cand)) {
      const first = cand.find((x) => typeof x === 'string' && /^(https?:)?\/\//.test(x.trim()));
      if (first) { url = first.trim(); break; }
    } else if (typeof cand === 'string' && cand.trim().startsWith('[')) {
      try {
        const arr = JSON.parse(cand);
        const first = arr.find((x) => typeof x === 'string' && /^(https?:)?\/\//.test(x.trim()));
        if (first) { url = first.trim(); break; }
      } catch (_) {}
    } else if (typeof cand === 'string' && cand.trim()) { url = cand.trim(); break; }
  }
  url = url.replace(/\\\//g, '/').replace(/[\r\n\t]/g, '');
  if (url.includes('|')) {
    const parts = url.split('|');
    url = parts[0];
    for (const seg of parts.slice(1)) {
      const eq = seg.indexOf('=');
      const colon = seg.indexOf(':');
      if (eq > 0) headers[seg.slice(0, eq).trim()] = seg.slice(eq + 1).trim();
      else if (colon > 0) headers[seg.slice(0, colon).trim()] = seg.slice(colon + 1).trim();
    }
  }
  const flag = (v) => (typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0)
    : parseInt(v, 10) || 0);
  const parse = Math.max(flag(root.parse), flag(root.jx),
    flag(root.data && root.data.parse), flag(root.result && root.result.parse));
  return { url, headers, parse };
}

// ---------- 海报地址处理（与手机版 normalizePicUrl/picCustomHeaders 同一套规则） ----------
// Windows 旧版只认 http 开头的 pic、只带一个 Referer 试一次：相对路径、
// 协议相对 //、@Headers= 尾巴、多地址拼接的海报全空白，防盗链图床带错
// Referer 直接 403（咕噜首页 10 张只出 1 张就是这类）。

/** pic 尾部自定义头：@Headers={"Referer":".."}（可 URL 编码）或 @Referer=..@User-Agent=.. */
function picCustomHeaders(raw) {
  const text = String(raw || '').trim();
  const map = {};
  const m = text.match(/@headers?=/i);
  if (m) {
    let json = text.slice(m.index + m[0].length).trim();
    if (/%7b|%22/i.test(json)) {
      try { json = decodeURIComponent(json.replace(/\+/g, '%2B')); } catch (_) {}
    }
    const start = json.indexOf('{');
    const end = json.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const objText = json.slice(start, end + 1);
      try {
        for (const [k, v] of Object.entries(JSON.parse(objText))) {
          if (String(k).trim() && String(v).trim()) map[String(k).trim()] = String(v).trim();
        }
      } catch (_) {
        for (const kv of objText.matchAll(/["']([^"']+)["']\s*:\s*["']([^"']*)["']/g)) {
          if (kv[2].trim()) map[kv[1].trim()] = kv[2].trim();
        }
      }
    }
    if (Object.keys(map).length) return map;
  }
  const at = text.indexOf('@');
  if (at < 0 || !/(referer|user-agent|cookie)=/i.test(text.slice(at + 1))) return {};
  for (const part of text.slice(at + 1).split('@')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim()) map[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return map;
}

function originOf(u) {
  try { return new URL(u).origin; } catch (_) { return ''; }
}

/** 海报地址补全：多地址取第一条、剥 @Headers、协议相对、相对路径按站点域名补、无协议域名、未编码字符编码。bases 为候选基准地址（ext/api/配置地址）。 */
function normalizePicUrl(raw, bases = []) {
  let url = String(raw || '').trim().replace(/\\\//g, '/').split('$$$')[0].trim();
  if (!url) return '';
  if (/^data:image/i.test(url)) return url;
  if (url.includes('|') || url.includes('#')) {
    const parts = url.split(/[|#]/).map((s) => s.trim()).filter(Boolean);
    url = parts.find((p) => /^https?:\/\//i.test(p) || p.startsWith('//') || p.startsWith('/'))
      || parts[0] || url;
  }
  const headersAt = url.search(/@headers?=/i);
  if (headersAt > 0) url = url.slice(0, headersAt);
  const at = url.indexOf('@');
  if (at > 0 && /(referer|user-agent|cookie)=/i.test(url.slice(at + 1))) url = url.slice(0, at);
  const base = bases.map((b) => {
    const m = String(b || '').match(/https?:\/\/[^\s"'|]+/);
    return m ? originOf(m[0]) : '';
  }).find(Boolean) || '';
  if (url.startsWith('//')) url = `https:${url}`;
  else if (/^https?:\/\//i.test(url)) { /* 已完整 */ }
  else if (url.startsWith('/')) { if (base) url = base + url; }
  else if (/^\.\.?\//.test(url)) { if (base) url = `${base}/${url.replace(/^\.+\//, '')}`; }
  else if (/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\/.*/.test(url)) url = `https://${url}`;
  else if (base) url = `${base}/${url}`;
  // 空格/中文等未编码字符百分号编码，否则请求直接失败、海报空白
  return url.replace(/[^\x00-\x7F]|["<>\\^`{|} ]/g,
    (ch) => [...Buffer.from(ch, 'utf8')].map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join(''));
}


/** 可疑占位海报地址：站方没海报时给的年龄/占位图标（如大大的「18」图），
 *  文件名就是 18/placeholder/no_pic/default 这类。正常海报文件名是哈希/日期，
 *  不会整名叫 18，故只认完整文件名或明确占位词，避免误伤日期路径。 */
function isSuspiciousPicUrl(raw) {
  const url = String(raw || '').trim();
  if (!url) return false;
  let pathPart = url;
  try { pathPart = new URL(url).pathname; } catch (_) { pathPart = url.split(/[?#]/)[0]; }
  const file = pathPart.split('/').filter(Boolean).pop() || '';
  if (/^(18|18\+|adult|age|rating|placeholder|no[-_]?pic|nopic|default|empty|blank)\.(jpe?g|png|webp|gif)$/i.test(file)) return true;
  return /(placeholder|no[-_]?pic|nopic|default[-_]?pic|pic[-_]?default)/i.test(pathPart);
}

/** 图片实际尺寸（只读文件头）：PNG/JPEG/GIF/WebP，读不出返回 null。 */
function imageSize(buf) {
  if (!buf || buf.length < 10) return null;
  try {
    if (buf.subarray(0, 4).toString('latin1') === '\x89PNG' && buf.length >= 24) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (buf.subarray(0, 4).toString('latin1') === 'GIF8' && buf.length >= 10) {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) { // JPEG 扫 SOF 段
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i += 1; continue; }
        const marker = buf[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        }
        const len = buf.readUInt16BE(i + 2);
        if (len < 2) break;
        i += 2 + len;
      }
      return null;
    }
    if (buf.subarray(0, 4).toString('latin1') === 'RIFF'
      && buf.subarray(8, 12).toString('latin1') === 'WEBP' && buf.length >= 30) {
      const kind = buf.subarray(12, 16).toString('latin1');
      if (kind === 'VP8X') {
        return {
          width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)),
          height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)),
        };
      }
      if (kind === 'VP8 ' && buf.length >= 30) {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
      if (kind === 'VP8L' && buf.length >= 25) {
        const b = buf.readUInt32LE(21);
        return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
      }
    }
  } catch (_) { return null; }
  return null;
}

/** 占位图标判定：地址可疑，或实际是小尺寸近方形图（年龄图标多为小方图；
 *  真海报是竖版、横幅是横版且尺寸大得多）。读不出尺寸不误判。 */
function isPlaceholderImage(buf, url) {
  if (isSuspiciousPicUrl(url)) return true;
  const size = imageSize(buf);
  if (!size || !size.width || !size.height) return false;
  const maxSide = Math.max(size.width, size.height);
  const ratio = size.width / size.height;
  return maxSide <= 220 && ratio >= 0.75 && ratio <= 1.33;
}

/** 站点海报 Referer：ext 里明确域名优先（New6V 类防盗链认 ext 域名），其次 api 域名。 */
function sitePosterReferer(site) {
  const extUrl = String((site && site.ext) || '').match(/https?:\/\/[^\s"'|]+/);
  if (extUrl) { const o = originOf(extUrl[0]); if (o) return `${o}/`; }
  const apiOrigin = originOf(String((site && site.api) || ''));
  return apiOrigin ? `${apiOrigin}/` : '';
}

// ---------- 站点引擎 ----------

const enc = encodeURIComponent;
function cmsUrl(site, params) {
  return site.api + (site.api.includes('?') ? '&' : '?') + params;
}

function xmlTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`));
  return m ? m[1].trim() : '';
}
function parseCmsXmlCategories(xml) {
  return [...xml.matchAll(/<ty id="(\d+)">([\s\S]*?)<\/ty>/g)]
    .map((m) => ({ id: m[1], name: m[2].trim() }))
    .filter((c) => c.name && !isAdultCategoryName(c.name));
}
function parseCmsXmlVods(xml) {
  return [...xml.matchAll(/<video>([\s\S]*?)<\/video>/g)].map((m) => {
    const b = m[1];
    const sources = [];
    for (const dd of b.matchAll(/<dd flag="([\s\S]*?)">\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/dd>/g)) {
      const eps = parseEpisodeList(dd[2]);
      if (eps.length) sources.push({ name: dd[1], episodes: eps });
    }
    return {
      id: xmlTag(b, 'id'), name: cleanMetaText(xmlTag(b, 'name')), pic: xmlTag(b, 'pic'),
      remark: cleanMetaText(xmlTag(b, 'note')), year: cleanMetaText(xmlTag(b, 'year')),
      area: cleanMetaText(xmlTag(b, 'area')),
      typeName: cleanMetaText(xmlTag(b, 'type')),
      actor: cleanNameList(xmlTag(b, 'actor')),
      director: cleanNameList(xmlTag(b, 'director')),
      content: cleanMetaText(xmlTag(b, 'des')), playSources: dedupePlaySources(sources), action: '', tag: '',
    };
  });
}

// ---------- 静态 parse 嗅探（原生版无 WebView，靠这里从解析页 HTML 找直链）----------
// 候选收集后统一排序：m3u8 优先，其次 mp4/flv；广告/统计域名直接排除，
// 预告/样片类降权。转义（\/、\u002f、&#47;、%2f 等）先还原再扫，
// base64 疑似地址解码后校验确为媒体地址才收。iframe/embed 只跟一层。
const SNIFF_EXT_RANK = { m3u8: 0, mp4: 1, flv: 2, mkv: 3, mov: 4, webm: 5, mpd: 6 };
const SNIFF_EXTS = Object.keys(SNIFF_EXT_RANK).join('|');
const SNIFF_AD_HOST_RE = /(doubleclick|googlesyndication|googleadservices|google-analytics|googletagmanager|adservice|adsystem|adserver|cnzz|umeng|growingio|sensorsdata|matomo|piwik|hotjar|clarity\.ms|scorecardresearch|quantserve|adsrvr|adnxs|criteo|taboola|outbrain|popads|exoclick|juicyads|trafficjunky|adsterra|propellerads|onclickads|adcash|hilltopads|clickadu|admaven)/i;

function sniffChar(code) {
  return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
}

function decodeSniffEscapes(text) {
  return String(text || '')
    .replace(/&amp;/gi, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => sniffChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => sniffChar(parseInt(d, 10)))
    .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'")
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => sniffChar(parseInt(h, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_, h) => sniffChar(parseInt(h, 16)))
    .replace(/\\+\//g, '/')
    .replace(/\\(["'`])/g, '$1');
}

function sniffBaseUrl(html, pageUrl) {
  const m = String(html || '').match(/<base\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
  if (m) {
    try { return new URL(decodeSniffEscapes(m[1] || m[2]), pageUrl).toString(); } catch (_) {}
  }
  return pageUrl;
}

function isSniffAdOrStatsUrl(url) {
  const host = url.hostname.toLowerCase();
  if (SNIFF_AD_HOST_RE.test(host)) return true;
  if (host.split('.').some((label) => /^ads?\d*$/.test(label) || /^ad[-_]/.test(label)
    || /[-_]ads?$/.test(label) || /^(banners?|popunder|advert\w*)$/.test(label))) return true;
  let path = url.pathname.toLowerCase();
  try { path = decodeURIComponent(path); } catch (_) {}
  return /\/(ads?|advert\w*|banners?|popunder|sponsors?|promo|analytics|beacon|collect|tracking)\//.test(path);
}

/** 从一页 HTML/JSON 文本收集媒体候选，按 m3u8 优先排序，返回 [{url, score, penalty}]。 */
function sniffCandidatesFromHtml(html, pageUrl) {
  const base = sniffBaseUrl(html, pageUrl);
  const found = new Map();
  let order = 0;
  const add = (raw, context, extraPenalty) => {
    const value = String(raw || '').trim().replace(/[)\]};]+$/, '');
    if (!value || /[\s<>$]/.test(value) || /^(javascript|data|blob|about):/i.test(value)) return;
    let url;
    try { url = new URL(value, base); } catch (_) { return; }
    if (!/^https?:$/.test(url.protocol) || url.toString() === pageUrl) return;
    const ext = (url.pathname.match(new RegExp(`\\.(${SNIFF_EXTS})$`, 'i')) || [])[1];
    if (!ext || isSniffAdOrStatsUrl(url)) return;
    let penalty = extraPenalty || 0;
    const path = url.pathname.toLowerCase();
    if (/(^|[/_.\-])(preview|trailer|teaser|sample|promo|ads?)([/_.\-]|$)/.test(path)) penalty += 40;
    const bonus = /(url|file|src|source|video|play|hls|stream)/i.test(context || '') ? 5 : 0;
    const score = SNIFF_EXT_RANK[ext.toLowerCase()] * 100 + penalty - bonus;
    const key = url.toString();
    const old = found.get(key);
    if (!old || score < old.score) found.set(key, { url: key, score, penalty, order: order++ });
  };
  // 排除 $ 与非 ASCII：采集 API 的 vod_play_url 是「分享页$$$第01集$直链.m3u8」，
  // 不排除会把 $$$集名$ 一起拼进地址（量子资源实测），拉流必 404
  const bad = `[^\\s"'<>|\\\\$\\u0080-\\uffff)\`\\]};]`;
  const scan = (text, allowBase64, extraPenalty = 0) => {
    const patterns = [
      new RegExp(`https?:\\/\\/${bad}+?\\.(?:${SNIFF_EXTS})(?=[?#\\s\"'<>)\\]};,]|$)(?:\\?${bad}*)?`, 'gi'),
      new RegExp(`["'\`](${bad}+?\\.(?:${SNIFF_EXTS})(?=[?#\\s\"'<>)\\]};,]|$)(?:\\?${bad}*)?)["'\`]`, 'gi'),
      new RegExp(`(?:src|href|data-src|file|url|source)\\s*[:=]\\s*(${bad}+?\\.(?:${SNIFF_EXTS})(?=[?#\\s\"'<>)\\]};,]|$)(?:\\?${bad}*)?)`, 'gi'),
    ];
    for (const re of patterns) {
      for (const m of text.matchAll(re)) {
        add(m[1] || m[0], text.slice(Math.max(0, m.index - 60), m.index), extraPenalty);
      }
    }
    if (!allowBase64) return;
    // base64 疑似地址：引号里的长 token 逐个试解，解出媒体地址（或含
    // 媒体地址的 JSON）才收；上限防大页把 CPU 耗在无意义 token 上
    let tried = 0;
    for (const m of text.matchAll(/["'`]([A-Za-z0-9+/=_-]{16,4096})["'`]/g)) {
      if (++tried > 300) break;
      let decoded = m[1];
      for (let round = 0; round < 2; round++) {
        try {
          const b64 = decoded.replace(/-/g, '+').replace(/_/g, '/');
          decoded = Buffer.from(b64 + '='.repeat((4 - (b64.length % 4)) % 4), 'base64').toString('utf8');
        } catch (_) { decoded = ''; break; }
        if (!decoded || /[\u0000-\u0008\u000e-\u001f\ufffd]/.test(decoded)) { decoded = ''; break; }
        if (new RegExp(`\\.(?:${SNIFF_EXTS})(\\?|["'\\s]|$)`, 'i').test(decoded)) {
          const before = found.size;
          scan(decoded, false, 2);
          // 解码结果是裸相对地址时上面的正则不带引号扫不到，单独补一次
          if (found.size === before) add(decoded.trim(), '', 2);
          break;
        }
        if (!/^[A-Za-z0-9+/=_-]+$/.test(decoded.trim())) break; // 不是双层 base64 就停
        decoded = decoded.trim();
      }
    }
  };
  const text = decodeSniffEscapes(html);
  scan(text, true);
  // URL 编码过的地址（https%3A%2F%2F…%2Findex.m3u8）再扫一遍还原版
  if (/%(3a|2f)/i.test(text)) {
    let decoded = text;
    for (let i = 0; i < 3; i++) {
      decoded = decoded.replace(/%(3a|2f|3f|26|3d|25)/gi,
        (_, h) => sniffChar(parseInt(h, 16)));
    }
    if (decoded !== text) scan(decoded, false, 2);
  }
  return [...found.values()].sort((a, b) => a.score - b.score || a.order - b.order);
}

/** 页内 iframe/embed/object 的目标地址（相对补全、去广告统计域名、播放器类优先）。 */
function sniffFrameUrls(html, pageUrl) {
  const base = sniffBaseUrl(html, pageUrl);
  const text = decodeSniffEscapes(html);
  const out = [];
  const seen = new Set();
  const patterns = [
    /<(?:iframe|embed|frame)\b[^>]*?\b(?:src|data-src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi,
    /<object\b[^>]*?\bdata\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi,
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const raw = (m[1] || m[2] || m[3] || '').trim();
      if (!raw || /^(javascript|data|blob|about):/i.test(raw)) continue;
      let url;
      try { url = new URL(raw, base); } catch (_) { continue; }
      if (!/^https?:$/.test(url.protocol) || url.toString() === pageUrl) continue;
      if (isSniffAdOrStatsUrl(url)) continue;
      if (new RegExp(`\\.(${SNIFF_EXTS}|swf|png|jpe?g|gif|css|ico)(\\?|$)`, 'i').test(url.pathname)) continue;
      const key = url.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ url: key, rank: /(player|play|embed|video|stream)/i.test(key) ? 0 : 1, order: out.length });
    }
  }
  return out.sort((a, b) => a.rank - b.rank || a.order - b.order).map((f) => f.url);
}

class Engine {
  constructor(getJsSpider, getPySpider, getJarSpider, resetSpider) {
    this.config = null;
    this.configUrl = '';
    this.getJsSpider = getJsSpider; // (site) => JsSpider 实例
    this.getPySpider = getPySpider; // (site) => PySpider 实例
    this.getJarSpider = getJarSpider; // (site) => JarSpider 实例
    this.resetSpider = resetSpider; // (site) => 丢弃缓存实例，下次重新 init
  }

  /** type 3 分发：jar 走 Java 宿主、.py 走 Python（同 CatVod 方法名），其余 JS。 */
  spiderCall(site, jsName, pyName, args, allowMissing = false, opts = {}) {
    if (site.isJar) {
      if (site.guardedJar) throw new Error('加固 jar 电脑不支持，这个站已屏蔽');
      if (!this.getJarSpider) throw new Error('jar 爬虫宿主未接入');
      return this.getJarSpider(site).call(pyName, args, allowMissing);
    }
    if (site.isPy) {
      if (!this.getPySpider) throw new Error('Python 爬虫宿主未接入');
      return this.getPySpider(site).call(pyName, args, allowMissing, opts);
    }
    return this.getJsSpider(site).call(jsName, args, allowMissing);
  }

  async loadConfig(url) {
    this.config = await loadConfig(url);
    this.configUrl = url.trim();
    return this.config;
  }

  loadConfigFromBytes(bytes, url) {
    this.config = parseConfig(bytes, url.trim());
    this.configUrl = url.trim();
    return this.config;
  }

  visibleSites() {
    // 磁力站、18+ 站、加固 jar 站屏蔽不显示；普通 jar 站走 Java 宿主正常显示。
    // 全被屏蔽时返回空，界面提示换配置，不回退显示被屏蔽的站
    return this.config.sites.filter((s) => !s.magnet && !s.adult && !s.guardedJar);
  }

  async t4(site, params, timeoutMs = 0) {
    if (!site.ext) return fetchText(cmsUrl(site, params), { timeoutMs });
    const b64 = Buffer.from(site.ext, 'utf8').toString('base64');
    const started = Date.now();
    let first = '';
    // 两种 ext 写法共用一份超时预算，别串行各等一遍
    try {
      first = await fetchText(cmsUrl(site, `${params}&ext=${enc(b64)}`),
        { timeoutMs: timeoutMs ? Math.ceil(timeoutMs / 2) : 0 });
    } catch (_) {}
    if (first.trim() && !['{}', '[]', 'null'].includes(first.trim())) return first;
    const left = timeoutMs ? Math.max(500, timeoutMs - (Date.now() - started)) : 0;
    return fetchText(cmsUrl(site, `${params}&ext=${enc(site.ext)}`), { timeoutMs: left });
  }

  async home(site, opts = {}) {
    if (site.unsupported) throw new Error(`「${site.name}」${site.unsupported}`);
    if (site.type === 3) {
      let json = await this.spiderCall(site, 'home', 'homeContent', [true], false, opts);
      if (!categories(json).length && !vodList(json).length) {
        try { json = await this.spiderCall(site, 'home', 'homeContent', [false], false, opts); } catch (_) {}
      }
      let vods = vodList(json);
      if (!vods.length) {
        try {
          vods = vodList(await this.spiderCall(site, 'homeVod', 'homeVideoContent', [], true, opts));
        } catch (_) {}
      }
      return { categories: categories(json), list: filterAdultVods(vods) };
    }
    if (site.type === 4) {
      const json = await this.t4(site, 'filter=true', 12000);
      const cats = categories(json);
      const vods = vodList(json);
      if (!cats.length && !vods.length) {
        const json2 = await this.t4(site, 'ac=list', 12000);
        return { categories: categories(json2), list: filterAdultVods(vodList(json2)) };
      }
      return { categories: cats, list: filterAdultVods(vods) };
    }
    const text = await fetchText(cmsUrl(site, 'ac=list'), { timeoutMs: 12000 });
    return site.type === 1
      ? { categories: categories(text), list: filterAdultVods(vodList(text)) }
      : { categories: parseCmsXmlCategories(text), list: filterAdultVods(parseCmsXmlVods(text)) };
  }

  async category(site, tid, page, opts = {}) {
    if (site.unsupported) throw new Error(`「${site.name}」${site.unsupported}`);
    if (site.type === 3) {
      const json = await this.spiderCall(site, 'category', 'categoryContent', [tid, String(page), true, {}], false, opts);
      return { list: filterAdultVods(vodList(json)), ...pageInfo(json) };
    }
    if (site.type === 4) {
      const variants = [`ac=videolist&t=${enc(tid)}&pg=${page}`];
      if (page > 1) variants.push(`ac=videolist&t=${enc(tid)}&pg=${page}&filter=true`,
        `t=${enc(tid)}&pg=${page}`, `ac=videolist&t=${enc(tid)}&pg=${page - 1}`);
      let last = { list: [], page, pageCount: 0, total: 0 };
      const budgetStart = Date.now();
      for (let i = 0; i < variants.length; i++) {
        const left = 15000 - (Date.now() - budgetStart);
        if (left <= 500) break; // 变体共享15秒预算，慢站别串行挂死
        try {
          const json = await this.t4(site, variants[i], left);
          const info = pageInfo(json);
          const cp = { list: filterAdultVods(vodList(json)), page: info.page || page, pageCount: info.pageCount, total: info.total };
          if (cp.list.length || i === variants.length - 1) return cp;
          last = cp;
        } catch (e) {
          if (i === variants.length - 1 && !last.list.length) throw e;
        }
      }
      return last;
    }
    const text = await fetchText(cmsUrl(site, `ac=videolist&t=${enc(tid)}&pg=${page}`), { timeoutMs: 12000 });
    return site.type === 1
      ? { list: filterAdultVods(vodList(text)), ...pageInfo(text) }
      : { list: filterAdultVods(parseCmsXmlVods(text)), page, pageCount: 0, total: 0 };
  }

  async detail(site, id) {
    if (site.unsupported) throw new Error(`「${site.name}」${site.unsupported}`);
    if (site.type === 3) {
      // Python/jar 蜘蛛 detailContent 收 ids 列表，JS 蜘蛛 detail 收单个 id
      const fetchDetail = async () => {
        let vods = vodList(await this.spiderCall(site, 'detail', 'detailContent',
          (site.isPy || site.isJar) ? [[id]] : [id]));
        if (!vods.length && !site.isPy && !site.isJar) {
          try { vods = vodList(await this.spiderCall(site, 'detail', 'detailContent', [[id]])); } catch (_) {}
        }
        return vods;
      };
      const hasSources = (vods) => vods.some((v) => v.playSources.length);
      let vods = await fetchDetail();
      // 详情空/无播放源（与手机版一致）：同实例重试一次；仍无源则丢弃
      // 缓存实例重新 init 再试。网盘站（玩偶夸克等）蜘蛛内部会记死
      // 域名/session 状态，旧实例一直回空详情，换新实例重新探域名才活。
      if (!hasSources(vods)) {
        try { vods = await fetchDetail(); } catch (_) {}
      }
      if (!hasSources(vods) && this.resetSpider) {
        try {
          this.resetSpider(site);
          vods = await fetchDetail();
        } catch (_) {}
      }
      return vods.find((v) => v.playSources.length) || vods[0] || null;
    }
    if (site.type === 4) {
      return vodList(await this.t4(site, `ac=videolist&ids=${enc(id)}`))[0] || null;
    }
    const text = await fetchText(cmsUrl(site, `ac=videolist&ids=${enc(id)}`));
    return (site.type === 1 ? vodList(text) : parseCmsXmlVods(text))[0] || null;
  }

  async search(site, keyword, timeoutMs = 0) {
    if (site.unsupported || site.magnet || site.adult) return [];
    if (site.type === 3) {
      return filterAdultVods(vodList(await this.spiderCall(site, 'search', 'searchContent', [keyword, false, '1'])));
    }
    if (site.type === 4) {
      return filterAdultVods(vodList(await this.t4(site, `wd=${enc(keyword)}&quick=false&pg=1`, timeoutMs)));
    }
    const text = await fetchText(cmsUrl(site, `ac=videolist&wd=${enc(keyword)}`), { timeoutMs });
    return filterAdultVods(site.type === 1 ? vodList(text) : parseCmsXmlVods(text));
  }

  /** T4 返回的 127 本地代理地址换服务端域名（与手机版 rewriteT4LocalUrl 一致）。 */
  rewriteT4Url(site, url) {
    let u = String(url || '').trim();
    if (u.startsWith('proxy://')) {
      try {
        const api = new URL(site.api);
        if (['127.0.0.1', 'localhost', '0.0.0.0'].includes(api.hostname)) return u;
        return `${api.origin}/proxy?${u.slice('proxy://'.length).replace(/^[?/]+/, '')}`;
      } catch (_) { return u; }
    }
    if (!/^https?:\/\//.test(u) && !u.startsWith('//')) {
      try { u = new URL(u, site.api).toString(); } catch (_) {}
    }
    try {
      const parsed = new URL(u.startsWith('//') ? `https:${u}` : u);
      if (['127.0.0.1', 'localhost', '0.0.0.0'].includes(parsed.hostname)) {
        const api = new URL(site.api);
        if (!['127.0.0.1', 'localhost', '0.0.0.0'].includes(api.hostname)) {
          return `${api.origin}${parsed.pathname}${parsed.search}`;
        }
      }
    } catch (_) {}
    return u;
  }

  async play(site, flag, episodeId) {
    const id = String(episodeId || '').trim();
    if (/^magnet:/i.test(id) || /\.torrent(\?|$)/i.test(id)) {
      throw new Error('磁力不支持：迅雷是闭源引擎没授权不能打包，开源 BT 靠做种基本下不动');
    }
    let result;
    if (site.type === 3) {
      if (site.unsupported) throw new Error(`「${site.name}」${site.unsupported}`);
      result = parsePlayResult(await this.spiderCall(site, 'play', 'playerContent', [flag, id, []]));
    } else if (site.type === 4) {
      result = await this.t4Play(site, flag, id);
    } else {
      result = { url: id, headers: {}, parse: isMediaUrl(id) ? 0 : 1 };
    }
    if (!result.url) throw new Error('没拿到播放地址');
    if (site.type === 4) result.url = this.rewriteT4Url(site, result.url);
    if (result.url.startsWith('//')) result.url = `https:${result.url}`;
    // 需要解析的网页地址：配置 parses 逐个试，最后嗅探页面里的 m3u8/mp4
    if (result.parse === 1 && !isMediaUrl(result.url)) {
      const resolved = await this.resolveParse(result);
      if (resolved) result = { ...result, url: resolved, parse: 0 };
    }
    return result;
  }

  async t4Play(site, flag, id) {
    if (/^https?:\/\//.test(id) && isMediaUrl(id)) return { url: id, headers: {}, parse: 0 };
    if (id.startsWith('proxy://')) return { url: id, headers: {}, parse: 0 };
    const attempts = [
      `play=${enc(id)}&flag=${enc(flag)}`,
      `ac=play&play=${enc(id)}&flag=${enc(flag)}`,
      `play=${enc(id)}`,
      `flag=${enc(flag)}&id=${enc(id)}`,
    ];
    const extForms = !site.ext ? [''] : [
      `&ext=${enc(Buffer.from(site.ext, 'utf8').toString('base64'))}`,
      `&ext=${enc(site.ext)}`,
    ];
    let lastError = '服务端没返回播放地址';
    for (const params of attempts) {
      for (const extPart of extForms) {
        try {
          const json = await fetchText(cmsUrl(site, params + extPart));
          const r = parsePlayResult(json);
          if (r.url) return r;
          try {
            const o = parseJsonLoose(json);
            lastError = o.msg || o.message || o.error || lastError;
          } catch (_) {}
        } catch (e) { lastError = rootMsg(e); }
      }
    }
    if (/^https?:\/\//.test(id)) return { url: id, headers: {}, parse: 1 };
    throw new Error(`播放地址获取失败：${lastError}`);
  }

  async resolveParse(result) {
    const parses = (this.config.parses || []).filter((parse) =>
      parse && /^https?:\/\//i.test(parse.url || ''));
    // 解析接口并发竞速：串行逐个试最长等几十秒，用户以为播不了；
    // type 3 的 Demo/Web 聚合是占位名不是真地址，直接跳过
    const attempts = parses.map(async (parse) => {
      if (parse.type === 1 || parse.type === 2) {
        const sep = parse.url.includes('?') ? '&' : '?';
        const json = await fetchText(`${parse.url}${sep}url=${enc(result.url)}`,
          { timeoutMs: 12000 });
        const r = parsePlayResult(json);
        // 解析接口返回的常是无扩展名 CDN 直链，别只认 .m3u8/.mp4 后缀
        if (r.url && r.url !== result.url && /^https?:\/\//.test(r.url)
          && (isMediaUrl(r.url) || r.parse === 0)) return r.url;
        throw new Error('parse empty');
      }
      const sniffed = await this.sniff(parse.url + result.url, result.headers);
      if (sniffed) return sniffed;
      throw new Error('sniff empty');
    });
    attempts.push((async () => {
      const sniffed = await this.sniff(result.url, result.headers);
      if (sniffed) return sniffed;
      throw new Error('sniff empty');
    })());
    try {
      return await Promise.any(attempts);
    } catch (_) {
      return '';
    }
  }

  async sniff(pageUrl, headers, depth = 0, deadline = Date.now() + 12000) {
    try {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return '';
      const html = await fetchText(pageUrl, { headers, timeoutMs: Math.min(12000, remaining) });
      const best = sniffCandidatesFromHtml(html, pageUrl)[0] || null;
      // 本页已有干净的 m3u8 直接用，不多等；只有 mp4/降权候选或没找到时
      // 才跟一层 iframe/embed（解析页常把播放器嵌在 iframe 里），最多
      // 并发 4 个、共用同一总时限，已有候选时最多再等 5 秒不拖慢播放
      if (depth === 0 && (!best || best.penalty > 0 || !/\.m3u8(\?|$)/i.test(best.url))) {
        const frames = sniffFrameUrls(html, pageUrl).slice(0, 4);
        const frameDeadline = best ? Math.min(deadline, Date.now() + 5000) : deadline;
        if (frames.length && frameDeadline > Date.now()) {
          const frameHeaders = { ...(headers || {}) };
          if (!frameHeaders.Referer && !frameHeaders.referer) frameHeaders.Referer = pageUrl;
          const results = await Promise.all(frames.map((frameUrl) =>
            this.sniff(frameUrl, frameHeaders, depth + 1, frameDeadline).catch(() => '')));
          const frameM3u8 = results.find((u) => /\.m3u8(\?|$)/i.test(u || ''));
          if (frameM3u8 && (!best || best.penalty > 0 || !/\.m3u8(\?|$)/i.test(best.url))) {
            return frameM3u8;
          }
          if (!best) return results.find(Boolean) || '';
        }
      }
      return best ? best.url : '';
    } catch (_) { return ''; }
  }
}

// ---------- 直播 ----------

function parseLive(text) {
  const raw = [];
  if (text.includes('#EXTM3U') || text.includes('#EXTINF')) {
    let name = '';
    let group = '直播';
    for (const lineRaw of text.split('\n')) {
      const line = lineRaw.trim();
      if (line.startsWith('#EXTINF')) {
        name = line.slice(line.lastIndexOf(',') + 1).trim();
        const g = line.match(/group-title="([\s\S]*?)"/);
        group = (g && g[1].trim()) || '直播';
      } else if (line.startsWith('http') && name) {
        raw.push({ group, name, urls: [line] });
        name = '';
      }
    }
  } else {
    let group = '直播';
    for (const lineRaw of text.split('\n')) {
      const line = lineRaw.trim();
      if (!line) continue;
      if (line.endsWith(',#genre#')) {
        group = line.slice(0, -',#genre#'.length).trim();
      } else if (line.includes(',')) {
        const name = line.slice(0, line.indexOf(',')).trim();
        const urls = [...new Set(line.slice(line.indexOf(',') + 1).split('#')
          .map((s) => s.trim()).filter((s) => s.startsWith('http')))];
        if (name && urls.length) raw.push({ group, name, urls });
      }
    }
  }
  const map = new Map();
  for (const ch of raw) {
    const key = `${ch.group.trim()}\0${ch.name.replace(/\s+/g, '').toUpperCase()}`;
    if (!map.has(key)) map.set(key, ch);
    else {
      const old = map.get(key);
      old.urls = [...new Set([...old.urls, ...ch.urls])];
    }
  }
  return [...map.values()];
}

async function loadLive(url) {
  return parseLive(await fetchText(url.trim()));
}

// ---------- m3u8 广告分片过滤（与手机版 LocalProxy 同一套规则）----------
// 麦田等 Py 源的正片流里会突然穿插赌博网站广告：广告分片通常以
// EXT-X-DISCONTINUITY 与正片隔开、总时长十几秒、域名/目录/文件名前缀
// 与正片不同，地址里未必带 ad 字样，只靠关键词漏得厉害。四层判定：
// 1) 关键词（ad/赌博类词）；2) 不连续组：夹在正片组之间的短组且
// 域名/目录/前缀与正片不同；3) 无不连续标记时，少数派域名+目录的
// 短连续段；4) 同目录少数派文件名前缀的短连续段。
// 护栏：启发式（2/3/4）合计删掉超过总时长 15% 或分片数 25% 就整表
// 不删（多 CDN 轮换的正片长这样）；直播只走关键词层（不连续在直播
// 里是常态）；主列表（STREAM-INF）不删变体。
const AD_KEYWORD_RE = /(^|[/_.\-])(ads?|adv|advert\w*|guanggao|gg|promo\w*|sponsor\w*|casino|betting|gambling|baccarat|poker|slots?)([/_.\-]|$)|博彩|赌场|赌博|棋牌|威尼斯人|皇冠体育|开元棋牌|金沙娱乐|永利皇宫|澳门(娱乐|赌)/i;

function parsePlaylistSegments(text, baseUrl) {
  const lines = String(text || '').split(/\r?\n/);
  const segments = [];
  let pendingTags = [];
  let pendingExtinf = null;
  let master = false;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith('#EXT-X-STREAM-INF')) master = true;
    if (t.startsWith('#EXTINF')) { pendingExtinf = line; continue; }
    if (t.startsWith('#')) { pendingTags.push(line); continue; }
    let abs = t;
    try { abs = new URL(t, baseUrl).toString(); } catch (_) { /* 相对名原样 */ }
    let host = ''; let dir = ''; let prefix = '';
    try {
      const u = new URL(abs);
      host = u.host.toLowerCase();
      const slash = u.pathname.lastIndexOf('/');
      dir = u.pathname.slice(0, slash + 1);
      prefix = u.pathname.slice(slash + 1).replace(/\d+/g, '#');
    } catch (_) {
      const slash = abs.lastIndexOf('/');
      dir = slash >= 0 ? abs.slice(0, slash + 1) : '';
      prefix = abs.slice(slash + 1).split('?')[0].replace(/\d+/g, '#');
    }
    const durMatch = pendingExtinf && pendingExtinf.match(/#EXTINF:\s*([\d.]+)/);
    segments.push({
      uri: t, abs, host, dir, prefix,
      duration: durMatch ? Number(durMatch[1]) || 0 : 0,
      extinf: pendingExtinf || '',
      tags: pendingTags,
      discontinuity: pendingTags.some((x) => x.trim().startsWith('#EXT-X-DISCONTINUITY')),
    });
    pendingTags = [];
    pendingExtinf = null;
  }
  return { segments, master, live: !/#EXT-X-ENDLIST/.test(text) };
}

/** 返回应删除的分片下标集合（启发式超护栏时只保留关键词层结果）。 */
function adSegmentIndexes(text, baseUrl) {
  const { segments, master, live } = parsePlaylistSegments(text, baseUrl);
  const keyword = new Set();
  segments.forEach((s, i) => {
    if (AD_KEYWORD_RE.test(s.abs) || AD_KEYWORD_RE.test(s.extinf)) keyword.add(i);
  });
  if (master) return new Set(); // 变体列表删错就整档没了
  if (live || segments.length < 8) return keyword;
  const totalDur = segments.reduce((a, s) => a + s.duration, 0);
  if (totalDur < 120) return keyword; // 短片/预告片不做启发式，怕误删正片
  const heuristic = new Set();

  // 层 2：不连续组
  const groups = [];
  segments.forEach((s, i) => {
    if (i === 0 || s.discontinuity) groups.push([]);
    groups[groups.length - 1].push(i);
  });
  if (groups.length >= 2) {
    const groupDur = groups.map((g) => g.reduce((a, i) => a + segments[i].duration, 0));
    const mainGroups = groups.filter((g, gi) => groupDur[gi] >= 120);
    if (mainGroups.length) {
      const mainHosts = new Set(); const mainDirs = new Set(); const mainPrefixes = new Set();
      for (const g of mainGroups) for (const i of g) {
        mainHosts.add(segments[i].host); mainDirs.add(segments[i].dir);
        mainPrefixes.add(segments[i].prefix);
      }
      groups.forEach((g, gi) => {
        if (groupDur[gi] > 40 || g.length > 20) return;
        const prevMain = gi === 0 || groupDur[gi - 1] >= 60;
        const nextMain = gi === groups.length - 1 || groupDur[gi + 1] >= 60;
        if (!prevMain || !nextMain) return;
        const differs = g.some((i) => !mainHosts.has(segments[i].host)
          || !mainDirs.has(segments[i].dir) || !mainPrefixes.has(segments[i].prefix));
        // 首尾短组也可能是片头/片尾：要求域名或目录不同才删，
        // 中间穿插组前缀不同即可（赌博广告常同域名换目录/命名）
        const strongDiffers = g.some((i) => !mainHosts.has(segments[i].host)
          || !mainDirs.has(segments[i].dir));
        const middle = gi > 0 && gi < groups.length - 1;
        if (middle ? differs : strongDiffers) g.forEach((i) => heuristic.add(i));
      });
    }
  }

  // 层 3/4：少数派短连续段（无不连续标记的穿插）
  const minorityRuns = (keyOf) => {
    const byKey = new Map();
    segments.forEach((s) => byKey.set(keyOf(s), (byKey.get(keyOf(s)) || 0) + s.duration));
    let domKey = ''; let domDur = 0;
    for (const [k, d] of byKey) if (d > domDur) { domKey = k; domDur = d; }
    if (!domKey || domDur < totalDur * 0.8) return;
    let run = [];
    const flush = (endIdx) => {
      if (!run.length) return;
      const dur = run.reduce((a, i) => a + segments[i].duration, 0);
      const beforeOk = run[0] === 0 || keyOf(segments[run[0] - 1]) === domKey;
      const afterOk = endIdx >= segments.length || keyOf(segments[endIdx]) === domKey;
      if (dur <= 40 && run.length <= 20 && beforeOk && afterOk) {
        run.forEach((i) => heuristic.add(i));
      }
      run = [];
    };
    segments.forEach((s, i) => {
      if (keyOf(s) === domKey) flush(i);
      else run.push(i);
    });
    flush(segments.length);
  };
  minorityRuns((s) => `${s.host}${s.dir}`);
  minorityRuns((s) => s.prefix);

  const heurDur = [...heuristic].reduce((a, i) => a + segments[i].duration, 0);
  if (heurDur > totalDur * 0.15 || heuristic.size > segments.length * 0.25) return keyword;
  return new Set([...keyword, ...heuristic]);
}

/** 过滤广告分片后的播放列表文本；无广告时原样返回。 */
function filterAdSegments(text, baseUrl) {
  const drop = adSegmentIndexes(text, baseUrl);
  if (!drop.size) return text;
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let segIdx = -1;
  let pending = []; // 当前分片前的分片级标签+EXTINF，确认保留才输出
  let lastWasDiscontinuity = false;
  let hasKeptSegment = false;
  // 全局标签立即输出：首个分片是广告时也不能把 EXTM3U/头信息一起丢掉
  const GLOBAL_TAG = /^#EXT(M3U|-X-(VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY-SEQUENCE|PLAYLIST-TYPE|ALLOW-CACHE|INDEPENDENT-SEGMENTS|START|DEFINE|SERVER-CONTROL|PART-INF|MEDIA|I-FRAME-STREAM-INF|SESSION|ENDLIST))/;
  const pushLine = (line) => {
    const isDisc = line.trim().startsWith('#EXT-X-DISCONTINUITY')
      && !line.trim().startsWith('#EXT-X-DISCONTINUITY-SEQUENCE');
    if (isDisc && (lastWasDiscontinuity || !hasKeptSegment)) return;
    lastWasDiscontinuity = isDisc;
    out.push(line);
  };
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith('#')) {
      if (GLOBAL_TAG.test(t)) pushLine(line);
      else pending.push(line);
      continue;
    }
    segIdx++;
    if (drop.has(segIdx)) { pending = pending.filter((tag) => /^#EXT-X-(KEY|MAP)/.test(tag.trim())); continue; }
    // 分片前的标签里，KEY/MAP 等保留；孤立的 DISCONTINUITY 在 pushLine 收拾
    pending.forEach(pushLine);
    pending = [];
    lastWasDiscontinuity = false;
    hasKeptSegment = true;
    out.push(line);
  }
  pending.forEach(pushLine); // 尾巴上的分片级标签（少见）
  return out.join('\n') + '\n';
}

/** m3u8 播放列表重写：先过滤广告分片，分片/密钥/子列表都走本地代理并带原请求头。 */
function rewriteM3u8(text, baseUrl, proxyUrlFor) {
  return filterAdSegments(text, baseUrl).split('\n').map((line) => {
    const t = line.trim();
    if (!t) return line;
    if (t.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_, uri) =>
        `URI="${proxyUrlFor(new URL(uri, baseUrl).toString())}"`);
    }
    return proxyUrlFor(new URL(t, baseUrl).toString());
  }).join('\n');
}

module.exports = {
  UA, BROWSER_UA, fetchText, fetchBytes, githubMirrorCandidates, rootMsg, parseJsonLoose, decodeConfig, parseConfig, resolveConfigUrl,
  isMagnetSite, isAdultSite, isNetdiskSite, isJarSite, isPySite, pyCodeUrl, unsupportedReason, parseVod, vodList, categories,
  pageInfo, isMediaUrl, parsePlayResult, parseCmsXmlCategories, parseCmsXmlVods,
  Engine, parseLive, loadLive, rewriteM3u8, filterAdSegments, adSegmentIndexes, fetchConfigBytes, raceHedged,
  normalizePicUrl, picCustomHeaders, sitePosterReferer,
  isSuspiciousPicUrl, imageSize, isPlaceholderImage,
  cleanMetaText, cleanNameList, dedupePlaySources, normalizeSourceName,
  isAdultCategoryName, isAdultVod, filterAdultVods,
  sniffCandidatesFromHtml, sniffFrameUrls,
};
