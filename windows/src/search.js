'use strict';
/* 多站搜索调度：边搜边出，不等全部站搜完才显示。
 * 第二轮（2026-12-24 Gong 多站配置仍慢）：
 * - JS 蜘蛛大多在等网络（同步 req 阻塞的是 worker 线程），并发可以
 *   放宽到 10；Python 子进程重，单独限 4。旧版 JS/Py 共用 4-6 个
 *   槽位，几十站排队，首结果和全部完成都被队列拖住。
 * - 单站放行超时缩短（6 秒/直播 3 秒），但超时后底层继续跑，
 *   迟到结果在窗口内经 onLate 补推界面，不丢结果也不拖进度。
 * - 冷 Python 靠后（子进程启动+init 最贵），当前站永远第一。 */

function isLiveSite(site) {
  return /直播/.test(String(site && site.name || ''));
}

/** 结果分组排序：当前站组始终排首位，别站保持到达顺序，组内不动。
 * 边搜边出时界面靠插入位置实现（当前站组 prepend），这里保证
 * runSearch 返回值与缓存命中时同样是当前站首位。 */
function sortGroupsCurrentFirst(groups, currentKey) {
  const list = Array.isArray(groups) ? groups.slice() : [];
  if (!currentKey) return list;
  const idx = list.findIndex((g) => g && g.siteKey === currentKey);
  if (idx > 0) list.unshift(list.splice(idx, 1)[0]);
  return list;
}

/** 搜索顺序：当前站 > CMS/T4（无冷启动）> 已热蜘蛛 > 冷 JS > 冷 Python > 直播站。 */
function prioritizeSites(sites, currentKey, isWarm) {
  const score = (site) => {
    let s = 0;
    if (currentKey && site.key === currentKey) s -= 100;
    if (site.type === 3) {
      if (isWarm && isWarm(site)) s += 5;
      else s += site.isPy ? 30 : site.isJar ? 25 : 20;
    }
    if (isLiveSite(site)) s += 50;
    return s;
  };
  return sites
    .map((site, i) => ({ site, i, s: score(site) }))
    .sort((a, b) => (a.s - b.s) || (a.i - b.i))
    .map((x) => x.site);
}

/**
 * runSearch({ sites, keyword, searchSite, onProgress, onLate, isCancelled,
 *             currentKey, isWarm, concurrency, spiderConcurrency,
 *             jsConcurrency, pyConcurrency, timeoutMs, liveTimeoutMs, lateMs })
 * searchSite(site) => Promise<list>；onProgress({done,total,site,list,timedOut})
 * 每站完成（含超时/失败，list=[]）回调一次。超时放行后底层在 lateMs
 * 窗口内回来且有结果，再回调 onLate({site,list}) 补推。返回有结果的
 * 分组 [{siteKey, siteName, list}]（当前站组排首位，别站完成顺序）。
 */
async function runSearch(opts) {
  const {
    sites, searchSite, onProgress, onLate, isCancelled,
    currentKey = '', isWarm = null,
    concurrency = 16, spiderConcurrency = 10,
    timeoutMs = 6000, liveTimeoutMs = 3000, lateMs = 20000,
  } = opts;
  const jsConcurrency = opts.jsConcurrency || spiderConcurrency;
  const pyConcurrency = opts.pyConcurrency || Math.min(4, spiderConcurrency);
  const jarConcurrency = opts.jarConcurrency || 6;
  const queue = prioritizeSites(sites, currentKey, isWarm);
  const total = queue.length;
  const groups = [];
  let done = 0;
  let running = 0;
  let runningJs = 0;
  let runningPy = 0;
  let runningJar = 0;
  let notify = null;
  const wake = () => { if (notify) { const n = notify; notify = null; n(); } };
  const slotFree = (s) => s.type !== 3
    || (s.isJar ? runningJar < jarConcurrency
      : s.isPy ? runningPy < pyConcurrency : runningJs < jsConcurrency);

  const launch = (site) => {
    running += 1;
    if (site.type === 3) {
      if (site.isJar) runningJar += 1;
      else if (site.isPy) runningPy += 1;
      else runningJs += 1;
    }
    const limit = isLiveSite(site) ? liveTimeoutMs : timeoutMs;
    const startedAt = Date.now();
    let settled = false;
    const finish = (list, timedOut) => {
      if (settled) return;
      settled = true;
      running -= 1;
      if (site.type === 3) {
        if (site.isJar) runningJar -= 1;
        else if (site.isPy) runningPy -= 1;
        else runningJs -= 1;
      }
      done += 1;
      const clean = Array.isArray(list) ? list : [];
      if (clean.length) groups.push({ siteKey: site.key, siteName: site.name, list: clean });
      if (onProgress) {
        try { onProgress({ done, total, site, list: clean, timedOut: !!timedOut }); } catch (_) {}
      }
      wake();
    };
    let timer = setTimeout(() => finish([], true), limit);
    if (timer.unref) timer.unref();
    // 超时只放行界面和调度槽位，底层请求继续跑完（结果由调用方进缓存，
    // 窗口内回来经 onLate 补推，不因为放行早把结果丢掉）
    Promise.resolve()
      .then(() => searchSite(site))
      .then((list) => {
        clearTimeout(timer);
        if (!settled) { finish(list, false); return; }
        const clean = Array.isArray(list) ? list : [];
        if (clean.length && onLate && Date.now() - startedAt <= lateMs
          && !(isCancelled && isCancelled())) {
          try { onLate({ site, list: clean }); } catch (_) {}
        }
      })
      .catch(() => { clearTimeout(timer); finish([], false); });
  };

  while (done < total) {
    if (isCancelled && isCancelled()) break;
    // 挑下一个能跑的：蜘蛛满额时先跑后面的 CMS/T4，不让队头阻塞
    let launched = true;
    while (launched && running < concurrency && queue.length) {
      launched = false;
      const idx = queue.findIndex(slotFree);
      if (idx >= 0) {
        launch(queue.splice(idx, 1)[0]);
        launched = true;
      }
      if (isCancelled && isCancelled()) break;
    }
    if (done >= total || (isCancelled && isCancelled())) break;
    if (!running) break; // 理论上到不了，防死等
    await new Promise((resolve) => { notify = resolve; });
  }
  return sortGroupsCurrentFirst(groups, currentKey);
}

module.exports = { runSearch, prioritizeSites, isLiveSite, sortGroupsCurrentFirst };
