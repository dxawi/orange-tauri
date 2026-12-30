'use strict';
/* jar 爬虫宿主（Windows 版，2026-12-24 Gong 点选继续做普通 jar 支持）：
 * exe 内置精简 JRE + Java 宿主（extraResources 的 java-runtime/ 与
 * java-host/，构建时由 scripts/prepare-java.ps1 用 jlink 生成运行时、
 * 编译 java/host-src）。普通 dex jar 由宿主用 dex2jar 转成 class jar
 * （按内容 md5 缓存，只转一次）后 JVM 加载 csp_ 类；加固 jar
 * （.guard 加密载荷 + 安卓 .so 解密库，饭太硬/王二小这类）电脑上
 * 解不开、不解密，检测到就屏蔽并说明。Java 进程懒启动：用到 jar 站
 * 才起，不拖慢首屏；全站共用一个宿主进程，闲置 10 分钟回收，
 * 崩溃/超时杀进程下次自动重启，不拖垮界面。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { fetchBytes } = require('./core');

const GUARDED_MSG = '加固 jar 电脑不支持（加密载荷靠安卓解密库，电脑上解不开），这个站已屏蔽';

/** zip 条目名列表（只读中央目录，不解压）。 */
function zipEntryNames(buf) {
  const names = [];
  // 中央目录结束记录 EOCD 从尾部找签名 0x06054b50
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return names;
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && off + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    names.push(buf.toString('utf8', off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

/** 加固 jar 检测：带 .guard 加密载荷，或 assets//lib/ 下 native .so
 * 解密库的才是加固壳（与 Java 宿主 inspectJar 同一判定）。普通 jar
 * 在其它路径（如 META-INF/native/）带 .so 不误屏蔽，dex 照常加载。 */
function inspectJarBuffer(buf) {
  const entries = zipEntryNames(buf);
  const guarded = entries.some((e) => {
    const lower = e.toLowerCase();
    return lower.endsWith('.guard')
      || ((lower.startsWith('assets/') || lower.startsWith('lib/')) && lower.endsWith('.so'));
  });
  return { guarded, entries };
}

function javaExe() {
  if (process.env.ORANGE_JAVA) return process.env.ORANGE_JAVA;
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'java-runtime', 'bin', exe));
  }
  candidates.push(path.join(__dirname, '..', 'java-runtime', 'bin', exe));
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (_) {}
  }
  return 'java'; // 开发/测试环境用系统 Java
}

function hostClasspath() {
  const dirs = [];
  if (process.resourcesPath) dirs.push(path.join(process.resourcesPath, 'java-host'));
  dirs.push(path.join(__dirname, '..', 'java-host'));
  dirs.push(path.join(__dirname, '..', 'java'));
  for (const d of dirs) {
    const hostJar = path.join(d, 'host.jar');
    try {
      if (fs.existsSync(hostJar)) {
        const deps = path.join(d, 'deps');
        const sep = process.platform === 'win32' ? ';' : ':';
        return fs.existsSync(deps) ? `${hostJar}${sep}${deps}${path.sep}*` : hostJar;
      }
    } catch (_) {}
  }
  return '';
}

/** 全站共用的 Java 宿主进程：stdin/stdout JSON 行协议，宿主内线程池并发。 */
class JarHost {
  constructor(opts = {}) {
    this.cacheDir = opts.cacheDir || path.join(os.tmpdir(), 'orange-jar-cache');
    this.dataDir = opts.dataDir || path.join(this.cacheDir, 'data');
    this.child = null;
    this.pending = new Map();
    this.seq = 0;
    this.buffer = '';
  }

  ensureChild() {
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    const cp = hostClasspath();
    if (!cp) throw new Error('jar 宿主未打包（host.jar 不存在）');
    fs.mkdirSync(this.dataDir, { recursive: true });
    const child = spawn(javaExe(), [
      // -Xverify:none：dex2jar 产物偶有 stackmap/类型推断对不上的类，
      // JVM 校验会 VerifyError 整站加载失败；关校验这类类能正常跑
      // （2026-12-27 合成坏 stackmap 类实测：不加报错、加了可加载）。
      // 不加 -Xint：纯解释执行会让 dex 转换和蜘蛛调用慢一个量级，
      // 宿主真崩溃靠 JarSpider 自动重试一次兜底。
      '-Xms32m', '-Xmx512m', '-Xverify:none', '-Dfile.encoding=UTF-8',
      '-cp', cp, 'orange.jarhost.JarHost',
    ], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ORANGE_JAR_DATA: this.dataDir },
    });
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let idx;
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (_) { continue; }
        const pending = this.pending.get(msg.id);
        if (!pending) continue;
        this.pending.delete(msg.id);
        if (msg.ok) pending.resolve(msg.result ?? '');
        else {
          const err = new Error(msg.error || 'jar 爬虫执行失败');
          err.guarded = !!msg.guarded;
          pending.reject(err);
        }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      process.stderr.write(`[jar-host] ${chunk}`);
    });
    const failAll = (err) => {
      for (const pending of this.pending.values()) pending.reject(err);
      this.pending.clear();
      if (this.child === child) this.child = null;
    };
    // 子进程先退出（崩/超时被杀/闲置回收）后，后台预取再往 stdin 写会抛
    // write EOF/EPIPE；管道流没有 error 监听时是未捕获异常，Electron 直接弹
    // 崩溃框。管道错误只当通信失败，拒绝在途请求、下次调用重启子进程。
    child.stdin.on('error', (e) => failAll(new Error(`jar 宿主通信失败：${e.message}`)));
    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});
    child.on('error', (e) => failAll(new Error(`Java 运行时启动失败：${e.message}`)));
    child.on('exit', (code) => {
      if (this.pending.size) failAll(new Error(`jar 宿主进程退出（code=${code}）`));
      else if (this.child === child) this.child = null;
    });
    this.child = child;
    this.touchIdle();
    return child;
  }

  touchIdle() {
    clearTimeout(this.idleTimer);
    // 闲置 10 分钟回收 Java 进程：搜索间复用，不常驻吃内存
    this.idleTimer = setTimeout(() => this.dispose(), 10 * 60 * 1000);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  request(payload, timeoutMs = 90000) {
    const child = this.ensureChild();
    this.touchIdle();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // 超时杀宿主：僵死蜘蛛可能占着线程，下次调用重启宿主
        try { child.kill(); } catch (_) {}
        if (this.child === child) this.child = null;
        reject(new Error('jar 爬虫执行超时'));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      if (!child.stdin.writable || child.stdin.destroyed || child.stdin.writableEnded) {
        this.pending.delete(id);
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        reject(new Error('jar 宿主通信失败：进程已退出'));
        return;
      }
      child.stdin.write(JSON.stringify({ id, ...payload }) + '\n', (err) => {
        if (err) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(new Error(`jar 宿主通信失败：${err.message}`));
        }
      });
    });
  }

  isRunning() { return !!(this.child && this.child.exitCode === null); }

  dispose() {
    clearTimeout(this.idleTimer);
    if (this.child) {
      try { this.child.kill(); } catch (_) {}
      this.child = null;
    }
    for (const pending of this.pending.values()) {
      pending.reject(new Error('jar 宿主已回收'));
    }
    this.pending.clear();
  }
}

let sharedHost = null;
function getSharedHost(opts) {
  if (!sharedHost) sharedHost = new JarHost(opts);
  return sharedHost;
}
function disposeSharedHost() {
  if (sharedHost) { sharedHost.dispose(); sharedHost = null; }
}

const jarDownloadInflight = new Map();

/** 下载 spider jar 并按地址缓存到本地（探加固、首次调用共用；
 * 同地址并发只下一次，后台探针和打开站点不重复下载）。 */
async function downloadJarCached(url, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const name = crypto.createHash('md5').update(url).digest('hex') + '.jar';
  const file = path.join(cacheDir, name);
  try {
    const stat = fs.statSync(file);
    if (stat.size > 1024) return file;
  } catch (_) {}
  if (jarDownloadInflight.has(file)) return jarDownloadInflight.get(file);
  const promise = (async () => {
    const bytes = await fetchBytes(url, {
      // zip 魔数 PK：镜像回 HTML 错误页不算下载成功
      validate: (b) => b.length > 1024 && b[0] === 0x50 && b[1] === 0x4b,
    });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, file);
    return file;
  })().finally(() => jarDownloadInflight.delete(file));
  jarDownloadInflight.set(file, promise);
  return promise;
}

/** 探一个 jar 地址是不是加固：下载（走缓存）+ 看 zip 条目。失败抛错由调用方决定。 */
async function probeJarGuarded(url, cacheDir) {
  const file = await downloadJarCached(url, cacheDir);
  return inspectJarBuffer(fs.readFileSync(file)).guarded;
}

/** 宿主进程中途死了（崩溃/被杀/闲置回收）而不是蜘蛛本身报错：
 * 这类失败重启宿主重试一次就能恢复；超时不算（重试只会再等一轮）。 */
function isHostDied(e) {
  return /宿主进程退出|宿主通信失败|宿主已回收|Java 运行时启动失败/.test((e && e.message) || '');
}

class JarSpider {
  /** site 需带 jarUrl（站点 jar 或配置 spider，已补全）；opts {proxyBase, cacheDir} */
  constructor(site, opts = {}) {
    this.site = site;
    this.proxyBase = opts.proxyBase || (() => 'http://127.0.0.1:9978');
    this.cacheDir = opts.cacheDir || path.join(os.tmpdir(), 'orange-jar-cache');
    this.host = opts.host || getSharedHost({ cacheDir: this.cacheDir });
    this.queue = Promise.resolve();
    this.inited = false;
    this.initError = null;
    this.guarded = false;
  }

  proxyUrl() {
    const base = typeof this.proxyBase === 'function' ? this.proxyBase() : this.proxyBase;
    return `${base}/proxy?do=jar&site=${encodeURIComponent(this.site.key)}`;
  }

  async ensureInit(retried = false) {
    if (this.inited && this.host.isRunning()) return;
    if (this.guarded) throw new Error(GUARDED_MSG);
    if (this.initError) throw new Error(this.initError);
    const jarUrl = this.site.jarUrl || '';
    if (!/^https?:\/\//i.test(jarUrl)) {
      this.initError = 'jar 爬虫缺少 spider jar 地址（配置 spider/站点 jar 为空）';
      throw new Error(this.initError);
    }
    try {
      const jarFile = await downloadJarCached(jarUrl, this.cacheDir);
      const bytes = fs.readFileSync(jarFile);
      if (inspectJarBuffer(bytes).guarded) {
        this.guarded = true;
        this.site.guardedJar = true;
        throw new Error(GUARDED_MSG);
      }
      const contentMd5 = crypto.createHash('md5').update(bytes).digest('hex');
      const classJarFile = path.join(this.cacheDir, `${contentMd5}-class.jar`);
      // 首次转换 dex2jar 可能十几秒，init 给足 3 分钟；之后走缓存秒开
      await this.host.request({
        type: 'init',
        siteKey: this.site.key,
        jarFile,
        classJarFile,
        api: this.site.api,
        ext: this.site.ext || '',
        proxyUrl: this.proxyUrl(),
      }, 180000);
      this.inited = true;
    } catch (e) {
      if (e.guarded || /加固/.test(e.message || '')) {
        this.guarded = true;
        this.site.guardedJar = true;
        throw new Error(GUARDED_MSG);
      }
      // 宿主在 init 中途崩了：不把失败钉死在 initError 上，
      // 重启宿主重试一次（转换产物已落盘缓存，重试走缓存）
      if (!retried && isHostDied(e)) return this.ensureInit(true);
      this.initError = `jar 爬虫加载失败：${e.message || e}`;
      throw new Error(this.initError);
    }
  }

  /** 与 JsSpider/PySpider 同签名：name 是 CatVod 方法名，返回 JSON 字符串。 */
  call(name, args, allowMissing = false) {
    const run = async (retried = false) => {
      await this.ensureInit();
      try {
        return await this.host.request({
          type: 'call', siteKey: this.site.key, method: name, args,
          proxyUrl: this.proxyUrl(),
        });
      } catch (e) {
        if (allowMissing) return '';
        // 宿主被杀/重启后 inited 失效；中途崩溃自动重新 init 重试一次，
        // 用户不用手动再点一遍（蜘蛛自身报错不重试，避免重复副作用）
        if (!this.host.isRunning()) this.inited = false;
        if (!retried && isHostDied(e)) return run(true);
        throw new Error(`jar 爬虫执行失败：${e.message || e}`);
      }
    };
    // 同一站串行（蜘蛛内部状态），不同站靠宿主线程池并行
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }

  /** 本地代理 do=jar 转发：蜘蛛 proxy(params) 返回 [code, type, body]。 */
  async proxy(params) {
    try {
      const json = await this.call('proxy', [params]);
      if (!json || json === 'null') return null;
      const arr = JSON.parse(json);
      if (Array.isArray(arr) && arr.length >= 3) {
        return { code: arr[0] || 200, type: arr[1] || 'text/plain', body: String(arr[2] ?? '') };
      }
    } catch (_) {}
    return null;
  }

  isWarm() { return this.inited && this.host.isRunning(); }

  warmup() {
    const result = this.queue.then(() => this.ensureInit(), () => this.ensureInit());
    this.queue = result.catch(() => {});
    return result;
  }

  dispose() {
    this.inited = false;
    // 宿主全站共用，单站 dispose 不杀进程，闲置回收在宿主层
  }
}

module.exports = {
  JarSpider, JarHost, getSharedHost, disposeSharedHost,
  inspectJarBuffer, zipEntryNames, downloadJarCached, probeJarGuarded,
  javaExe, hostClasspath, GUARDED_MSG,
};
