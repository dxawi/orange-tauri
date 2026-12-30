'use strict';
/* Python 爬虫宿主（Windows 版）：与手机版 PySpider 同约定。
 * exe 内置 CPython 运行时（extraResources 的 python/，构建时由
 * scripts/prepare-python.ps1 下载官方 embeddable 包 + 装 requests/bs4/
 * lxml/pycryptodome），用户不用自己装 Python。每个站一个子进程，
 * stdin/stdout JSON 行协议，调用串行排队；蜘蛛崩/超时只死子进程，
 * 下次调用自动重启重新 init，不拖垮主进程。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { fetchText } = require('./core');

function pythonExe() {
  if (process.env.ORANGE_PYTHON) return process.env.ORANGE_PYTHON;
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'python', 'python.exe'));
  }
  candidates.push(path.join(__dirname, '..', 'python-runtime', 'python.exe'));
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (_) {}
  }
  // 开发/测试环境（Linux/macOS 或本机装了 Python）：用系统 python
  return process.platform === 'win32' ? 'python' : 'python3';
}

function hostDir() {
  if (process.resourcesPath) {
    const packaged = path.join(process.resourcesPath, 'python-host');
    try { if (fs.existsSync(path.join(packaged, 'runner.py'))) return packaged; } catch (_) {}
  }
  return path.join(__dirname, '..', 'python');
}

class PySpider {
  /** site: 站点对象；opts: {proxyBase: () => 本地代理地址, cacheDir} */
  constructor(site, opts = {}) {
    this.site = site;
    this.proxyBase = opts.proxyBase || (() => 'http://127.0.0.1:9978');
    this.cacheDir = opts.cacheDir || path.join(os.tmpdir(), 'orange-py-cache');
    this.child = null;
    this.pending = new Map();
    this.seq = 0;
    this.buffer = '';
    this.pendingCalls = []; // {run, priority, resolve, reject} 前台优先于后台预取/预热
    this.callRunning = false;
    this.initPayload = null;
    this.initError = null;
  }

  proxyUrl() {
    const base = typeof this.proxyBase === 'function' ? this.proxyBase() : this.proxyBase;
    return `${base}/proxy?do=py&site=${encodeURIComponent(this.site.key)}`;
  }

  async buildInitPayload() {
    if (this.initPayload) return this.initPayload;
    // 代码磁盘缓存 12 小时（与 JS 蜘蛛一致）：重启/切回配置不用
    // 每个 Python 站重新下载一遍 .py
    let filePath = '';
    let code = '';
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      const name = crypto.createHash('md5').update(this.site.api).digest('hex') + '.py';
      filePath = path.join(this.cacheDir, name);
      const stat = fs.statSync(filePath);
      if (Date.now() - stat.mtimeMs < 12 * 60 * 60 * 1000) {
        const cached = fs.readFileSync(filePath, 'utf8');
        if (cached.trim() && !/^\s*</.test(cached)) code = cached;
      }
    } catch (_) { /* 无缓存就下载 */ }
    if (!code) {
      code = await fetchText(this.site.api, { throwOnHttpError: true, rejectHtml: true });
      if (!code.trim()) throw new Error('Python 蜘蛛下载内容为空');
      // 蜘蛛顶层常用 __file__，把缓存 .py 真实路径给它（与手机版一致）
      try {
        if (filePath) fs.writeFileSync(filePath, code, 'utf8');
      } catch (_) { filePath = ''; }
    }
    this.initPayload = {
      code, ext: this.site.ext || '', proxyUrl: this.proxyUrl(), filePath,
    };
    return this.initPayload;
  }

  ensureChild() {
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    const exe = pythonExe();
    const runner = path.join(hostDir(), 'runner.py');
    const child = spawn(exe, ['-u', runner], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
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
        else pending.reject(new Error(msg.error || 'Python 爬虫执行失败'));
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      process.stderr.write(`[py-spider:${this.site.key}] ${chunk}`);
    });
    const failAll = (err) => {
      for (const pending of this.pending.values()) pending.reject(err);
      this.pending.clear();
      if (this.child === child) this.child = null;
    };
    // 子进程先退出（崩/超时被杀/闲置回收）后，后台预取再往 stdin 写会抛
    // write EOF/EPIPE；管道流没有 error 监听时是未捕获异常，Electron 直接弹
    // 崩溃框。管道错误只当通信失败，拒绝在途请求、下次调用重启子进程。
    child.stdin.on('error', (e) => failAll(new Error(`Python 蜘蛛通信失败：${e.message}`)));
    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});
    child.on('error', (e) => failAll(new Error(
      `Python 运行时启动失败（${exe}）：${e.message}`)));
    child.on('exit', (code) => {
      if (this.pending.size) {
        failAll(new Error(`Python 蜘蛛进程退出（code=${code}）`));
      } else if (this.child === child) this.child = null;
    });
    this.child = child;
    this.inited = false;
    return child;
  }

  request(payload, timeoutMs = 90000) {
    const child = this.ensureChild();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // 超时杀掉子进程，下次调用重启，避免僵死蜘蛛占着队列
        try { child.kill(); } catch (_) {}
        if (this.child === child) this.child = null;
        reject(new Error('Python 爬虫执行超时'));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      if (!child.stdin.writable || child.stdin.destroyed || child.stdin.writableEnded) {
        this.pending.delete(id);
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        reject(new Error('Python 蜘蛛通信失败：进程已退出'));
        return;
      }
      child.stdin.write(JSON.stringify({ id, ...payload }) + '\n', (err) => {
        if (err) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(new Error(`Python 蜘蛛通信失败：${err.message}`));
        }
      });
    });
  }

  async ensureInit() {
    if (this.child && this.inited) return;
    // 下载失败别永久记死：网络恢复/镜像切换后 15 秒可重试
    if (this.initError && Date.now() - (this.initErrorAt || 0) < 15000) {
      throw new Error(this.initError);
    }
    this.initError = null;
    try {
      // 先起子进程再下载蜘蛛代码：Python 启动+import 与 .py 镜像下载
      // 并行，冷站少等一截（网盘站首次打开最明显）
      this.ensureChild();
      const payload = await this.buildInitPayload();
      // proxyUrl 端口每次启动可能变，init 前刷新
      payload.proxyUrl = this.proxyUrl();
      await this.request({ type: 'init', ...payload }, 60000);
      this.inited = true;
    } catch (e) {
      this.initError = `Python 爬虫加载失败：${e.message || e}`;
      this.initErrorAt = Date.now();
      throw new Error(this.initError);
    }
  }

  /** 与 JsSpider.call 同签名：name 是 Python 方法名，返回 JSON 字符串。
   * opts.background=true 为后台预取/预热：用户前台点击（分类/详情/播放）
   * 插队到未开始的后台调用前面，不被预取首页堵十几秒（手机版无此堵）。 */
  call(name, args, allowMissing = false, opts = {}) {
    clearTimeout(this.idleTimer);
    // 闲置 10 分钟才回收子进程：搜索间复用，不反复冷启动
    this.idleTimer = setTimeout(() => this.dispose(), 10 * 60 * 1000);
    if (this.idleTimer.unref) this.idleTimer.unref();
    const run = async () => {
      await this.ensureInit();
      try {
        return await this.request({ type: 'call', name, args });
      } catch (e) {
        if (allowMissing) return '';
        throw new Error(`Python 爬虫执行失败：${e.message || e}`);
      }
    };
    return this.enqueue(run, opts.background ? 0 : 1);
  }

  enqueue(run, priority = 1) {
    return new Promise((resolve, reject) => {
      const item = { run, priority, resolve, reject };
      if (priority > 0) {
        // 前台插到所有未开始的后台调用之前，前台之间保持先后
        const idx = this.pendingCalls.findIndex((x) => x.priority === 0);
        if (idx >= 0) this.pendingCalls.splice(idx, 0, item);
        else this.pendingCalls.push(item);
      } else {
        this.pendingCalls.push(item);
      }
      this.pumpQueue();
    });
  }

  pumpQueue() {
    if (this.callRunning) return;
    const item = this.pendingCalls.shift();
    if (!item) return;
    this.callRunning = true;
    Promise.resolve().then(item.run).then(item.resolve, item.reject)
      .finally(() => { this.callRunning = false; this.pumpQueue(); });
  }

  /** 本地代理 do=py 转发：蜘蛛 proxy(params) 返回 [code, type, body]。 */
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

  isWarm() { return !!(this.child && this.inited); }

  /** 预热：起子进程+init，第一次搜索不用等冷启动。 */
  warmup() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.dispose(), 10 * 60 * 1000);
    if (this.idleTimer.unref) this.idleTimer.unref();
    return this.enqueue(() => this.ensureInit(), 0); // 预热后台，用户点击优先
  }

  dispose() {
    clearTimeout(this.idleTimer);
    this.inited = false;
    for (const pending of this.pending.values()) {
      pending.reject(new Error('Python 蜘蛛已回收'));
    }
    this.pending.clear();
    if (this.child) {
      try { this.child.kill(); } catch (_) {}
      this.child = null;
    }
  }
}

module.exports = { PySpider, pythonExe, hostDir };
