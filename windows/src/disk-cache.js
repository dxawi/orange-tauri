'use strict';
/* 首页/分类结果磁盘缓存：手机版主页整页缓存不重载，电脑版此前只有
 * 内存缓存，重启/隔天重开网盘站（多多夸克这类 Python 蜘蛛要冷启动+
 * 探域名+拉列表）又要干等十几秒。落盘后重开先秒出旧列表、后台刷新，
 * 与内存 stale-while-revalidate 同一套。海报代理地址带本地代理端口，
 * 端口每次启动都变，落盘前剥掉 picProxy 等字段，读回时由调用方重算。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const POSTER_PROXY_FIELDS = ['picProxy', 'picHeroProxy', 'picSlideProxy'];

/** 深拷贝并剥掉海报代理字段（不改原对象，界面还在用）。 */
function stripPosterProxies(data) {
  if (!data || typeof data !== 'object') return data;
  const clone = JSON.parse(JSON.stringify(data));
  const stripList = (list) => {
    if (!Array.isArray(list)) return;
    for (const vod of list) {
      if (!vod || typeof vod !== 'object') continue;
      for (const field of POSTER_PROXY_FIELDS) delete vod[field];
    }
  };
  stripList(clone.list);
  // 详情对象本身也带 picProxy（落盘端口失效），一并剥掉读回重算
  for (const field of POSTER_PROXY_FIELDS) delete clone[field];
  return clone;
}

/** 缓存键：配置地址+站身份+种类，换配置/同 key 不同站不串。 */
function diskCacheKey(configUrl, site, kind, extra = '') {
  const raw = [configUrl || '', site && site.key, site && site.api,
    site && site.ext, kind, extra].join('|');
  return crypto.createHash('md5').update(raw).digest('hex');
}

class DiskResultCache {
  constructor(file, opts = {}) {
    this.file = file;
    this.maxEntries = opts.maxEntries || 900;
    this.entries = new Map(); // key -> {at, data}
    this.loaded = false;
    this.saveTimer = null;
  }

  load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const [key, entry] of Object.entries(parsed || {})) {
        if (entry && typeof entry.at === 'number' && entry.data) {
          this.entries.set(key, entry);
        }
      }
    } catch (_) { /* 没缓存/坏文件就当空，下次写入覆盖 */ }
  }

  get(key) {
    this.load();
    return this.entries.get(key) || null;
  }

  set(key, data, at = Date.now()) {
    this.load();
    this.entries.set(key, { at, data: stripPosterProxies(data) });
    if (this.entries.size > this.maxEntries) {
      // 超限删最旧的，留最近用的站
      const sorted = [...this.entries.entries()].sort((a, b) => a[1].at - b[1].at);
      for (const [oldKey] of sorted.slice(0, this.entries.size - this.maxEntries)) {
        this.entries.delete(oldKey);
      }
    }
    this.scheduleSave();
  }

  scheduleSave() {
    if (this.saveTimer) return;
    // 全站预取时每秒写很多条：落盘最多 10 秒一次，别反复 stringify
    // 整份大缓存堵主进程（代理/IPC 都在等它）
    const wait = Math.max(800, 10000 - (Date.now() - (this.lastSaveAt || 0)));
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.lastSaveAt = Date.now();
      const body = JSON.stringify(Object.fromEntries(this.entries));
      try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); } catch (_) {}
      // 先写临时文件再改名，写一半断电不毁整份缓存
      const tmp = `${this.file}.tmp-${process.pid}`;
      fs.writeFile(tmp, body, (err) => {
        if (err) return;
        fs.rename(tmp, this.file, () => {});
      });
    }, wait);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }
}

module.exports = { DiskResultCache, diskCacheKey, stripPosterProxies };
