'use strict';
/* JS(drpy) 爬虫宿主（Windows 版）：与手机版 JsSpider 同约定。
 * 运行时与规则从配置地址下载执行；宿主注入 req（同步请求，drpy 约定）、
 * pdfh/pdfa/pd（cheerio 实现 jsoup 语义）、local、joinUrl、getProxy、md5。
 * 同步 req 用 worker 线程 + Atomics.wait 实现，蜘蛛代码不用改成 async。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const { fetchText, githubMirrorCandidates } = require('./core');
// cheerio 加载约 200ms+、每个蜘蛛一个 worker：懒加载，worker 先起来
// 下载蜘蛛代码，真正用到 pdfh/pdfa 时才加载，不拖搜索首结果。
let cheerio = null;
let acorn = null;
function loadCheerio() { if (!cheerio) cheerio = require('cheerio'); return cheerio; }
function loadAcorn() { if (!acorn) acorn = require('acorn'); return acorn; }
const UA = 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/120 Safari/537.36';

const SYNC_REQ_WORKER = `
const fs = require('fs');
const { workerData } = require('worker_threads');
(async () => {
  const { url, options, outFile, sab, mirrorCandidates } = workerData;
  const flag = new Int32Array(sab);
  let result;
  try {
    const method = String(options.method || 'GET').toUpperCase();
    const headers = { 'User-Agent': ${JSON.stringify(UA)}, ...(options.headers || {}) };
    let body;
    const bodyValue = options.body !== undefined ? options.body : options.data;
    if ((method === 'POST' || method === 'PUT') && bodyValue !== undefined && bodyValue !== null) {
      if (typeof bodyValue === 'object' && options.postType === 'form') {
        body = new URLSearchParams(Object.entries(bodyValue).map(([k, v]) => [k, String(v ?? '')])).toString();
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          headers['Content-Type'] = 'application/x-www-form-urlencoded';
        }
      } else if (typeof bodyValue === 'object') {
        body = JSON.stringify(bodyValue);
        if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          headers['Content-Type'] = 'application/json; charset=utf-8';
        }
      } else body = String(bodyValue);
    }
    const timeoutMs = Math.min(60000, Math.max(3000,
      options.timeout ? (options.timeout > 1000 ? options.timeout : options.timeout * 1000) : 10000));
    // GitHub raw/ghproxy 镜像回退（主线程算好候选）：404/断连换下一条，
    // 别把 404 正文当规则/代码返回给蜘蛛
    const candidates = (mirrorCandidates && mirrorCandidates.length)
      ? mirrorCandidates : [String(url)];
    let res; let buf; let lastFetchErr;
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      try {
        const r = await fetch(candidate, {
          method, headers, body,
          redirect: (options.redirect === 0 || options.redirect === '0' || options.redirect === false)
            ? 'manual' : 'follow',
          signal: AbortSignal.timeout(Math.min(timeoutMs, 8000)),
        });
        const b = Buffer.from(await r.arrayBuffer());
        const more = i < candidates.length - 1;
        // 镜像 404 或拿 200 回 HTML 错误页（.js/.json 地址）：换下一条
        if (more && (r.status === 404
          || (/[.](js|json)([?]|$)/i.test(String(url)) && /^\s*</.test(b.toString('utf8'))))) {
          lastFetchErr = new Error('HTTP ' + r.status + ' ' + candidate);
          continue;
        }
        res = r; buf = b;
        break;
      } catch (e) { lastFetchErr = e; }
    }
    if (!res) throw lastFetchErr || new Error('请求失败');
    const wantBuffer = options.buffer && options.buffer !== '0' && options.buffer !== 'false';
    let content;
    if (wantBuffer) content = buf.toString('base64');
    else if (options.encoding) {
      try { content = new TextDecoder(options.encoding).decode(buf); }
      catch (_) { content = buf.toString('utf8'); }
    } else content = buf.toString('utf8');
    const respHeaders = {};
    res.headers.forEach((v, k) => { respHeaders[k.toLowerCase()] = v; });
    respHeaders.location = res.url;
    result = { content, code: res.status, headers: respHeaders };
  } catch (e) {
    result = { content: '', code: 0, headers: {}, error: String(e && e.message || e) };
  }
  fs.writeFileSync(outFile, JSON.stringify(result));
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
})();
`;

let syncReqSeq = 0;
function syncReq(url, options = {}) {
  const outFile = path.join(os.tmpdir(), `orange-req-${process.pid}-${syncReqSeq++}.json`);
  const sab = new SharedArrayBuffer(4);
  const flag = new Int32Array(sab);
  const worker = new Worker(SYNC_REQ_WORKER, {
    eval: true,
    workerData: {
      url: String(url), options: options || {}, outFile, sab,
      mirrorCandidates: (!options || !options.method || /^get$/i.test(options.method))
        ? githubMirrorCandidates(String(url)) : [String(url)],
    },
  });
  worker.unref();
  const wait = Atomics.wait(flag, 0, 0, 70000);
  worker.terminate().catch(() => {});
  if (wait === 'timed-out') {
    try { fs.unlinkSync(outFile); } catch (_) {}
    return { content: '', code: 0, headers: {} };
  }
  try {
    const result = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    return result;
  } catch (_) {
    return { content: '', code: 0, headers: {} };
  } finally {
    try { fs.unlinkSync(outFile); } catch (_) {}
  }
}

// ---------- pdfh/pdfa/pd（与手机版 JsHtml 同语义，cheerio 实现） ----------

const ATTR_NAMES = new Set(['text', 'html', 'href', 'src', 'style', 'title', 'alt', 'value',
  'poster', 'data-src', 'data-original', 'data-url', 'data-href']);
const TAG_NAMES = new Set(['a', 'div', 'span', 'img', 'li', 'ul', 'p', 'td', 'tr', 'input',
  'video', 'source', 'h1', 'h2', 'h3', 'h4', 'em', 'strong', 'b', 'i', 'font', 'dd', 'dt', 'dl']);

function selectChain($, segments) {
  let current = $.root();
  for (const segment of segments) {
    let sel = segment.trim();
    if (!sel) continue;
    let eq = null; let lt = null; let gt = null;
    sel = sel.replace(/:(eq|lt|gt)\((\d+)\)/g, (_, kind, n) => {
      if (kind === 'eq') eq = Number(n);
      if (kind === 'lt') lt = Number(n);
      if (kind === 'gt') gt = Number(n);
      return '';
    }).trim();
    let next;
    if (!sel) next = current;
    else {
      try { next = current.find(sel); } catch (_) { next = $([]); }
      // 首段也可能直接命中根元素本身（如 html 片段就是目标标签）
      if (next.length === 0) {
        try { next = current.filter(sel); } catch (_) {}
      }
    }
    if (eq !== null) next = next.eq(eq);
    else if (lt !== null) next = next.slice(0, lt);
    else if (gt !== null) next = next.slice(gt + 1);
    current = next;
    if (current.length === 0) break;
  }
  return current;
}

function pdfa(html, parse) {
  if (!html || !String(parse || '').trim()) return [];
  const $ = loadCheerio().load(String(html));
  for (const alt of String(parse).split('||')) {
    const segments = alt.split('&&').map((s) => s.trim()).filter(Boolean);
    if (!segments.length) continue;
    const els = selectChain($, segments);
    if (els.length) return els.map((_, el) => $.html(el)).get();
  }
  return [];
}

function pdfh(html, parse) {
  if (!html || !String(parse || '').trim()) return '';
  const $ = loadCheerio().load(String(html));
  for (const alt of String(parse).split('||')) {
    const segments = alt.split('&&').map((s) => s.trim()).filter(Boolean);
    if (!segments.length) continue;
    const last = segments[segments.length - 1];
    const isExtract = ATTR_NAMES.has(last.toLowerCase()) || last.startsWith('data-')
      || (segments.length > 1 && /^[A-Za-z][\w-]*$/.test(last)
        && !TAG_NAMES.has(last.toLowerCase()));
    const selectSegments = isExtract ? segments.slice(0, -1) : segments;
    const els = selectSegments.length ? selectChain($, selectSegments) : $.root();
    if (!els.length) continue;
    const el = els.first();
    let value;
    if (!isExtract || /^text$/i.test(last)) value = el.text();
    else if (/^html$/i.test(last)) value = el.html() || '';
    else value = el.attr(last) || '';
    if (value) return value.trim ? value : value;
  }
  return '';
}

function joinUrl(from, to) {
  if (!to) return from;
  if (/^(https?|magnet|ftp):/.test(to)) return to;
  try { return new URL(to, from).toString(); } catch (_) { return to; }
}

function pd(html, parse, base = '') {
  const value = pdfh(html, parse);
  if (!value || !base) return value;
  if (/^(https?|magnet|data):/.test(value)) return value;
  return joinUrl(base, value);
}

// ---------- 模块加载 ----------

function normalizeModule(base, mod) {
  const m = String(mod).trim();
  if (/^https?:\/\//.test(m)) return m;
  if (m.startsWith('assets://')) {
    const name = m.split('/').pop();
    const dir = base.slice(0, base.lastIndexOf('/'));
    return [...new Set([`${dir}/${name}`, `${dir}/js/lib/${name}`, `${dir}/lib/${name}`])].join('|');
  }
  try { return new URL(m, base).toString(); } catch (_) { return m; }
}

function isCryptoJs(urlOrCandidates) {
  return urlOrCandidates.split('|').some((url) => {
    const name = url.split('?')[0].split('/').pop().toLowerCase();
    return ['crypto-js.js', 'crypto-js.min.js', 'cryptojs.js'].includes(name);
  });
}

/**
 * drpy 运行时 import 的内置库垫片：assets://js/lib/cheerio.min.js、
 * ./jsencrypt.js、./node-rsa.js、./pako.min.js、./json5.js、./jinja.js
 * 在 FongMi 里是内置 assets，配置仓库里常常没有这些文件（hebijunge
 * drpy_libs 只有 drpy2/gbk/模板），按相对路径下载必 404 整站起不来。
 * 宿主用 Node 自带能力顶上：cheerio 用已打包的 npm 包，pako 用 zlib，
 * JSEncrypt/NodeRSA 用 crypto，JSON5/jinja 给够用的最小实现。
 * 这些 import 多是副作用式（挂全局），同时把全局也设好。
 */
function builtinJsModule(mod) {
  const name = String(mod).split('?')[0].split('/').pop().toLowerCase();
  const zlib = require('zlib');
  const nodeCrypto = require('crypto');
  if (name.startsWith('cheerio')) {
    const cheerio = loadCheerio();
    return { default: cheerio, ...cheerio };
  }
  if (name.startsWith('pako')) {
    const toBuf = (data) => (typeof data === 'string'
      ? Buffer.from(data, 'utf8') : Buffer.from(data));
    const pako = {
      gzip: (data) => new Uint8Array(zlib.gzipSync(toBuf(data))),
      deflate: (data) => new Uint8Array(zlib.deflateSync(toBuf(data))),
      inflate: (data) => new Uint8Array(zlib.inflateSync(toBuf(data))),
      ungzip: (data) => new Uint8Array(zlib.gunzipSync(toBuf(data))),
    };
    globalThis.pako = pako;
    return { default: pako, ...pako };
  }
  if (name.startsWith('jsencrypt')) {
    class JSEncrypt {
      setPublicKey(key) { this.publicKey = key; }
      setPrivateKey(key) { this.privateKey = key; }
      getPublicKey() { return this.publicKey || ''; }
      getPrivateKey() { return this.privateKey || ''; }
      encrypt(text) {
        try {
          return nodeCrypto.publicEncrypt(
            { key: this.publicKey, padding: nodeCrypto.constants.RSA_PKCS1_PADDING },
            Buffer.from(String(text), 'utf8')).toString('base64');
        } catch (_) { return false; }
      }
      decrypt(text) {
        try {
          return nodeCrypto.privateDecrypt(
            { key: this.privateKey, padding: nodeCrypto.constants.RSA_PKCS1_PADDING },
            Buffer.from(String(text), 'base64')).toString('utf8');
        } catch (_) { return false; }
      }
    }
    globalThis.JSEncrypt = JSEncrypt;
    return { default: JSEncrypt };
  }
  if (name.startsWith('node-rsa')) {
    class NodeRSA {
      constructor(key, _format, options) {
        if (key && typeof key === 'object' && key.b) {
          const pair = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: key.b });
          this.publicKey = pair.publicKey.export({ type: 'pkcs1', format: 'pem' });
          this.privateKey = pair.privateKey.export({ type: 'pkcs1', format: 'pem' });
        } else if (typeof key === 'string' && key.includes('PRIVATE')) {
          this.privateKey = key;
        } else if (typeof key === 'string') {
          this.publicKey = key;
        }
        this.options = options || {};
      }
      setOptions(options) { this.options = { ...this.options, ...options }; }
      exportKey(type) {
        return String(type || '').includes('private') ? this.privateKey : this.publicKey;
      }
      encrypt(data, encoding) {
        const out = nodeCrypto.publicEncrypt(
          { key: this.publicKey, padding: nodeCrypto.constants.RSA_PKCS1_PADDING },
          Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8'));
        return encoding === 'base64' ? out.toString('base64') : out;
      }
      decrypt(data, encoding) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'base64');
        const out = nodeCrypto.privateDecrypt(
          { key: this.privateKey, padding: nodeCrypto.constants.RSA_PKCS1_PADDING }, buf);
        return encoding === 'utf8' ? out.toString('utf8') : out;
      }
    }
    globalThis.NodeRSA = NodeRSA;
    return { default: NodeRSA };
  }
  if (name.startsWith('json5')) {
    const JSON5 = {
      parse: (text) => {
        try { return JSON.parse(text); } catch (_) {
          // JSON5 对象字面量（无引号键/单引号/尾逗号）：受控求值，
          // 输入是蜘蛛自己拿到的数据，与执行蜘蛛代码同信任级
          return Function(`"use strict"; return (${String(text)});`)();
        }
      },
      stringify: (value) => JSON.stringify(value),
    };
    globalThis.JSON5 = JSON5;
    return { default: JSON5, ...JSON5 };
  }
  if (name.startsWith('jinja')) {
    const lookup = (obj, expr) => expr.trim().split('.')
      .reduce((acc, key) => (acc == null ? acc : acc[key]), obj);
    const jinja = {
      render: (template, obj = {}) => String(template)
        .replace(/\{%\s*if\s+([\w.]+)\s*%\}([\s\S]*?)(?:\{%\s*else\s*%\}([\s\S]*?))?\{%\s*endif\s*%\}/g,
          (_, expr, yes, no) => (lookup(obj, expr) ? yes : (no || '')))
        .replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, expr) => {
          const value = lookup(obj, expr);
          return value == null ? '' : String(value);
        }),
    };
    globalThis.jinja = jinja;
    return { default: jinja, ...jinja };
  }
  return null;
}

class JsSpiderCore {
  constructor(site, store, proxyBase) {
    this.site = site;
    this.store = store; // {get(k), set(k,v), delete(k)} local 持久化
    this.proxyBase = proxyBase; // () => http://127.0.0.1:port
    this.spider = null;
    this.initError = null;
    this.moduleCache = new Map();
    this.codeCache = new Map();
  }

  hostGlobals() {
    const store = this.store;
    return {
      req: syncReq,
      fetch: syncReq,
      pdfh, pdfa, pd, joinUrl,
      getProxy: () => `${typeof this.proxyBase === 'function' ? this.proxyBase() : this.proxyBase}/proxy?do=js&site=${encodeURIComponent(this.site.key)}`,
      print: (...a) => console.log('[js-spider]', ...a),
      log: (...a) => console.log('[js-spider]', ...a),
      md5: (s) => crypto.createHash('md5').update(String(s)).digest('hex'),
      local: {
        get: (a, b) => store.get(`js:${this.site.key}:${b === undefined ? a : `${a}|${b}`}`) ?? '',
        set: (a, b, c) => store.set(`js:${this.site.key}:${c === undefined ? a : `${a}|${b}`}`,
          String(c === undefined ? b : c)),
        delete: (a, b) => store.delete(`js:${this.site.key}:${b === undefined ? a : `${a}|${b}`}`),
      },
    };
  }

  /** 蜘蛛代码磁盘缓存（12 小时，与手机版一致）：几十个 JS 站共用
   * 同一套运行时库，旧版每个 worker 各下载一遍，冷启动搜索光下载
   * 就几秒；落盘后同配置后续站、重启应用都直接读本地。 */
  diskCacheFile(url) {
    const dir = process.env.ORANGE_JS_CACHE || path.join(os.tmpdir(), 'orange-js-cache');
    return path.join(dir, crypto.createHash('md5').update(url).digest('hex') + '.js');
  }

  async downloadModule(urlOrCandidates) {
    if (isCryptoJs(urlOrCandidates)) {
      const file = path.join(__dirname, '..', 'assets', 'crypto-js.js');
      return fs.readFileSync(file, 'utf8');
    }
    let lastError = null;
    for (const url of urlOrCandidates.split('|')) {
      if (this.codeCache.has(url)) return this.codeCache.get(url);
      const cacheFile = this.diskCacheFile(url);
      try {
        const stat = fs.statSync(cacheFile);
        if (Date.now() - stat.mtimeMs < 12 * 60 * 60 * 1000) {
          const code = fs.readFileSync(cacheFile, 'utf8');
          // 旧版把 404/HTML 错误页缓存过，命中就永远 Unexpected token：
          // 缓存内容不像 JS 直接作废重下
          if (code.trim() && !/^\s*</.test(code) && !/^404\b/.test(code.trim())) {
            this.codeCache.set(url, code); return code;
          }
          try { fs.unlinkSync(cacheFile); } catch (_) {}
        }
      } catch (_) { /* 无缓存就下载 */ }
      try {
        const code = await fetchText(url, { throwOnHttpError: true, rejectHtml: true });
        if (!code.trim()) throw new Error('下载内容为空');
        if (/^404\b/.test(code.trim())) throw new Error('下载内容是 404 错误页');
        this.codeCache.set(url, code);
        try {
          fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
          const tmp = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
          fs.writeFileSync(tmp, code, 'utf8');
          fs.renameSync(tmp, cacheFile);
        } catch (_) { /* 缓存写失败不影响使用 */ }
        return code;
      } catch (e) { lastError = e; }
    }
    throw new Error(`JS 模块下载失败 ${urlOrCandidates.split('|')[0]}：${lastError && lastError.message}`);
  }

  /** 把 ES module 代码转成 async 函数体：import 变 await __load，export 收进 __exports。
   *  用 acorn 真解析只动顶层 import/export 语句，正则会误伤字符串里的 import
   *  （cheerio 里的 jinja 解析器就有 "import" 字符串，2026-12-24 实测）。 */
  transformModule(code) {
    const source = String(code).replace(/^\uFEFF/, '');
    const ast = loadAcorn().parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    const edits = [];
    const exported = [];
    let modSeq = 0;
    for (const node of ast.body) {
      if (node.type === 'ImportDeclaration') {
        const mod = JSON.stringify(node.source.value);
        if (!node.specifiers.length) {
          edits.push([node.start, node.end, `await __load(${mod});`]);
          continue;
        }
        const tmp = `__mod${modSeq++}`;
        const lines = [`const ${tmp} = await __load(${mod});`];
        for (const spec of node.specifiers) {
          if (spec.type === 'ImportDefaultSpecifier') {
            lines.push(`const ${spec.local.name} = ${tmp}.default ?? ${tmp};`);
          } else if (spec.type === 'ImportNamespaceSpecifier') {
            lines.push(`const ${spec.local.name} = ${tmp};`);
          } else {
            const imported = spec.imported.name || spec.imported.value;
            lines.push(imported === spec.local.name
              ? `const ${spec.local.name} = ${tmp}[${JSON.stringify(imported)}];`
              : `const ${spec.local.name} = ${tmp}[${JSON.stringify(imported)}];`);
          }
        }
        edits.push([node.start, node.end, lines.join('\n')]);
      } else if (node.type === 'ExportDefaultDeclaration') {
        edits.push([node.start, node.declaration.start, '__exports.default = ']);
      } else if (node.type === 'ExportNamedDeclaration') {
        if (node.declaration) {
          edits.push([node.start, node.declaration.start, '']);
          const decl = node.declaration;
          if (decl.type === 'VariableDeclaration') {
            for (const d of decl.declarations) {
              if (d.id.type === 'Identifier') exported.push(d.id.name);
            }
          } else if (decl.id) exported.push(decl.id.name);
        } else if (node.source) {
          const tmp = `__mod${modSeq++}`;
          const lines = [`const ${tmp} = await __load(${JSON.stringify(node.source.value)});`];
          for (const spec of node.specifiers) {
            const local = spec.local.name || spec.local.value;
            const exportedName = spec.exported.name || spec.exported.value;
            lines.push(`__exports[${JSON.stringify(exportedName)}] = ${tmp}[${JSON.stringify(local)}];`);
          }
          edits.push([node.start, node.end, lines.join('\n')]);
        } else {
          const lines = node.specifiers.map((spec) => {
            const local = spec.local.name || spec.local.value;
            const exportedName = spec.exported.name || spec.exported.value;
            return `__exports[${JSON.stringify(exportedName)}] = ${local};`;
          });
          edits.push([node.start, node.end, lines.join('\n')]);
        }
      } else if (node.type === 'ExportAllDeclaration') {
        const mod = JSON.stringify(node.source.value);
        edits.push([node.start, node.end, node.exported
          ? `__exports[${JSON.stringify(node.exported.name)}] = await __load(${mod});`
          : `Object.assign(__exports, await __load(${mod}));`]);
      }
    }
    let out = source;
    for (const [startPos, endPos, text] of edits.sort((a, b) => b[0] - a[0])) {
      out = out.slice(0, startPos) + text + out.slice(endPos);
    }
    const tail = exported.map((n) => `__exports[${JSON.stringify(n)}] = ${n};`).join('\n');
    return `${out}\n${tail}\nreturn __exports;`;
  }

  async loadModule(urlOrCandidates) {
    if (this.moduleCache.has(urlOrCandidates)) return this.moduleCache.get(urlOrCandidates);
    const code = await this.downloadModule(urlOrCandidates);
    const base = urlOrCandidates.split('|')[0];
    const hosts = this.hostGlobals();
    const hostNames = Object.keys(hosts);
    let body;
    try {
      body = this.transformModule(code);
    } catch (e) {
      throw new Error(`JS 模块解析失败 ${base}：${e.message}（开头：${code.slice(0, 60).replace(/\s+/g, ' ')}）`);
    }
    const fn = new Function('__load', '__exports', ...hostNames,
      `return (async () => {\n${body}\n})();`);
    const promise = fn(
      (mod) => {
        // FongMi 5.9.3 内置 catvod 模块，dual.js 靠它拿 Spider 基类；
        // 电脑版没有内置，按相对路径解析会下载到空模块，蜘蛛类起不来。
        if (mod === 'catvod') {
          return Promise.resolve({
            Spider: class Spider {},
            net: { req: async (url, opts) => syncReq(url, opts || {}) },
          });
        }
        const builtin = builtinJsModule(mod);
        if (builtin) return Promise.resolve(builtin);
        return this.loadModule(normalizeModule(base, mod));
      },
      {},
      ...hostNames.map((n) => hosts[n]),
    );
    this.moduleCache.set(urlOrCandidates, promise);
    // 下载/执行失败别缓存死 promise，网络恢复后能重试
    promise.catch(() => {
      if (this.moduleCache.get(urlOrCandidates) === promise) {
        this.moduleCache.delete(urlOrCandidates);
      }
    });
    return promise;
  }

  async ensureInit() {
    if (this.spider) return this.spider;
    if (this.initError && Date.now() - (this.initErrorAt || 0) < 15000) {
      throw new Error(this.initError);
    }
    this.initError = null;
    try {
      const code = await this.downloadModule(this.site.api);
      if (!code.includes('export') && code.includes('var rule')) {
        throw new Error('这个 JS 是 drpy 规则文件，需要配置里 api 指向 drpy 运行时、ext 指向规则');
      }
      if (!globalThis.CryptoJS) {
        try {
          const cryptoExports = await this.loadModule('crypto-js.js');
          globalThis.CryptoJS = cryptoExports.default || cryptoExports;
        } catch (_) {}
      }
      const legacyBefore = globalThis.__JS_SPIDER__;
      const exportsObj = await this.loadModule(this.site.api);
      let spider = exportsObj.default || exportsObj.__jsEvalReturn?.() || null;
      if (!spider && typeof globalThis.__jsEvalReturn === 'function') {
        spider = globalThis.__jsEvalReturn();
      }
      // dual.js 写法（qist js 配置）：export default 是 class App extends
      // Spider，方法在原型上（homeContent 等），同时往 globalThis 写
      // __JS_SPIDER__ 旧对象（home 等）。旧版直接拿 class 当蜘蛛，
      // home 方法不存在，整站加载不出来。优先用新写的旧对象，
      // 没有就实例化 class。
      const legacy = globalThis.__JS_SPIDER__;
      if (legacy && legacy !== legacyBefore && typeof legacy.home === 'function') {
        spider = legacy;
      } else if (typeof spider === 'function') {
        let inst = null;
        try { inst = new spider(); } catch (_) {}
        if (!inst || (typeof inst.home !== 'function' && typeof inst.homeContent !== 'function')) {
          try { inst = spider(); } catch (_) {}
        }
        if (inst && (typeof inst === 'object' || typeof inst === 'function')) spider = inst;
      }
      if (!spider || (typeof spider !== 'object' && typeof spider !== 'function')) {
        throw new Error('JS 爬虫没有导出蜘蛛对象（export default / __jsEvalReturn）');
      }
      this.spider = spider;
      if (typeof spider.init === 'function') {
        try { await spider.init(this.site.ext || ''); } catch (_) { /* init 异常不致命 */ }
      }
      return spider;
    } catch (e) {
      this.initError = `JS 爬虫加载失败：${e.message || e}`;
      this.initErrorAt = Date.now();
      throw new Error(this.initError);
    }
  }

  async call(name, args, allowMissing = false) {
    const spider = await this.ensureInit();
    // 新式方法名别名：homeContent/categoryContent/detailContent 等
    const aliases = {
      home: 'homeContent', homeVod: 'homeVideoContent', category: 'categoryContent',
      detail: 'detailContent', search: 'searchContent', play: 'playerContent',
    };
    let method = spider[name];
    let callArgs = args;
    if (typeof method !== 'function' && aliases[name]
        && typeof spider[aliases[name]] === 'function') {
      method = spider[aliases[name]];
      if (name === 'detail' && !Array.isArray(args[0])) callArgs = [[args[0]]];
    }
    if (typeof method !== 'function') {
      if (allowMissing) return '';
      throw new Error(`JS 蜘蛛没有 ${name} 方法`);
    }
    const result = await Promise.race([
      Promise.resolve().then(() => method.apply(spider, callArgs)),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`JS 蜘蛛 ${name} 执行超时`)), 60000)),
    ]);
    if (result === null || result === undefined) return '';
    return typeof result === 'string' ? result : JSON.stringify(result);
  }

  /** 本地代理 do=js 转发：蜘蛛 proxy(params) 返回 [code, type, body]。 */
  async proxy(params) {
    const spider = await this.ensureInit();
    if (typeof spider.proxy !== 'function') return null;
    const r = await spider.proxy(params);
    if (Array.isArray(r) && r.length >= 3) {
      return { code: r[0] || 200, type: r[1] || 'text/plain', body: String(r[2] ?? '') };
    }
    return null;
  }
}


/** 主进程侧客户端：蜘蛛跑在 worker 线程，同步 req 阻塞的是 worker，
 *  主进程事件循环（本地代理/IPC）不受影响，界面不卡。 */
class JsSpider {
  constructor(site, store, proxyBase) {
    this.site = site;
    this.store = store;
    this.proxyBase = proxyBase;
    this.worker = null;
    this.pending = new Map();
    this.seq = 0;
  }

  ensureWorker() {
    if (this.worker) return this.worker;
    const worker = new Worker(path.join(__dirname, 'js-spider-worker.js'), {
      workerData: {
        site: this.site,
        jsLocal: this.store && this.store.snapshot ? this.store.snapshot() : {},
        proxyBase: typeof this.proxyBase === 'function' ? this.proxyBase() : this.proxyBase,
      },
    });
    worker.on('message', (msg) => {
      if (msg.type === 'local-set') { if (this.store) this.store.set(msg.key, msg.value); return; }
      if (msg.type === 'local-delete') { if (this.store) this.store.delete(msg.key); return; }
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(new Error(msg.error || 'JS 爬虫执行失败'));
    });
    worker.on('error', (e) => {
      for (const pending of this.pending.values()) pending.reject(e);
      this.pending.clear();
      this.worker = null;
    });
    worker.unref();
    this.worker = worker;
    return worker;
  }

  armIdleTimer() {
    clearTimeout(this.idleTimer);
    // 闲置 10 分钟才回收：搜索间复用已热蜘蛛，不反复冷启动下载+init
    this.idleTimer = setTimeout(() => this.dispose(), 10 * 60 * 1000);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  dispose() {
    clearTimeout(this.idleTimer);
    if (this.worker) {
      const worker = this.worker;
      this.worker = null;
      worker.terminate().catch(() => {});
    }
  }

  request(payload) {
    this.armIdleTimer();
    const worker = this.ensureWorker();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('JS 爬虫执行超时'));
      }, 90000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      worker.postMessage({ id, ...payload });
    });
  }

  call(name, args, allowMissing = false) {
    return this.request({ type: 'call', name, args, allowMissing });
  }

  isWarm() { return !!this.worker; }

  /** 预热：只下载蜘蛛代码+init，不调业务方法，第一次搜索不用等冷启动。 */
  warmup() {
    return this.request({ type: 'warmup' });
  }

  proxy(params) {
    return this.request({ type: 'proxy', params });
  }
}

module.exports = { JsSpider, JsSpiderCore, syncReq, pdfh, pdfa, pd, joinUrl };

