'use strict';
// 搜索面板纯逻辑：最近搜索（localStorage 存最近 10 条、去重、最新在前）
// 与热门推荐热词（复用 TMDB 热门列表的片名，不另接外部接口）。
// 渲染层和 node 测试共用这一份。
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SearchHistory = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const STORAGE_KEY = 'orange-search-history';
  const MAX_RECENT = 10;
  const HOT_LIMIT = 10;

  // 任意输入 → 干净的最近搜索表：去空白、去空、去重（保留首次出现，
  // 即最新位置）、截到上限。存档被改坏时也不抛错。
  function normalizeRecent(list, max = MAX_RECENT) {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(list) ? list : []) {
      const word = String(item ?? '').trim();
      if (!word || seen.has(word)) continue;
      seen.add(word);
      out.push(word);
      if (out.length >= max) break;
    }
    return out;
  }

  // 真正执行一次搜索后记入：新词置顶，重复词挪到最前，超上限挤掉最旧
  function addRecent(list, keyword, max = MAX_RECENT) {
    const word = String(keyword ?? '').trim();
    if (!word) return normalizeRecent(list, max);
    return normalizeRecent([word, ...(Array.isArray(list) ? list : [])], max);
  }

  function parseRecent(raw) {
    try { return normalizeRecent(JSON.parse(raw || '[]')); }
    catch (_) { return []; }
  }

  // storage 传 localStorage（或测试里的假对象）；读写失败都静默降级，
  // 搜索本身不能因为存不下记录就卡住
  function loadRecent(storage) {
    try { return parseRecent(storage.getItem(STORAGE_KEY)); }
    catch (_) { return []; }
  }
  function saveRecent(storage, list) {
    const clean = normalizeRecent(list);
    try { storage.setItem(STORAGE_KEY, JSON.stringify(clean)); } catch (_) {}
    return clean;
  }
  function recordRecent(storage, keyword) {
    return saveRecent(storage, addRecent(loadRecent(storage), keyword));
  }
  function clearRecent(storage) {
    try { storage.removeItem(STORAGE_KEY); } catch (_) {}
    return [];
  }

  // TMDB 热门列表 → 热词：只取片名、去重、截上限；列表为空/抓不到时
  // 返回空数组，面板就只显示最近搜索，不报错不空白卡死
  function hotWords(items, limit = HOT_LIMIT) {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(items) ? items : []) {
      const word = String(typeof item === 'string' ? item : (item && item.name) || '').trim();
      if (!word || seen.has(word)) continue;
      seen.add(word);
      out.push(word);
      if (out.length >= limit) break;
    }
    return out;
  }

  return {
    STORAGE_KEY, MAX_RECENT, HOT_LIMIT,
    normalizeRecent, addRecent, parseRecent,
    loadRecent, saveRecent, recordRecent, clearRecent, hotWords,
  };
});
