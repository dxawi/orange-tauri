'use strict';
// 选集区间：每 20 集一个区间（1-20、21-40…），集数 ≤20 不显示区间行。
// 渲染层和 node 测试共用这一份纯逻辑。
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EpisodeRanges = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const EP_RANGE_SIZE = 20;

  // total 集 → [{ index, start, end, label }]，start/end 为 0 起的集下标（含两端）
  function buildRanges(total, size = EP_RANGE_SIZE) {
    const ranges = [];
    for (let start = 0; start < total; start += size) {
      const end = Math.min(start + size, total) - 1;
      ranges.push({ index: ranges.length, start, end, label: `${start + 1}-${end + 1}` });
    }
    return ranges;
  }

  // 某集（0 起下标）落在第几个区间；集号越界时夹回首尾区间
  function rangeIndexForEpisode(epIndex, total, size = EP_RANGE_SIZE) {
    if (!total) return 0;
    const clamped = Math.max(0, Math.min(epIndex || 0, total - 1));
    return Math.floor(clamped / size);
  }

  // 取某个区间要显示的集（绝对下标），区间号越界自动夹回
  function rangeSlice(episodes, rangeIndex, size = EP_RANGE_SIZE) {
    const total = episodes.length;
    const ranges = buildRanges(total, size);
    if (!ranges.length) return { ranges, range: null, items: [] };
    const idx = Math.max(0, Math.min(rangeIndex || 0, ranges.length - 1));
    const range = ranges[idx];
    const items = [];
    for (let i = range.start; i <= range.end; i++) items.push({ index: i, ep: episodes[i] });
    return { ranges, range, items };
  }

  return { EP_RANGE_SIZE, buildRanges, rangeIndexForEpisode, rangeSlice };
});
