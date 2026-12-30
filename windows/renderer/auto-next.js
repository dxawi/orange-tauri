'use strict';
// 自动播放下一集判定：渲染层和 node 测试共用这一份纯逻辑。
// 一集自然播完（video ended）→ 同线路下一集；最后一集停住。
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AutoNext = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // 返回要自动播放的下一集下标（0 起），不该自动播时返回 -1。
  // activePlayKey 是真正出过画的那一集，currentPlayKey 是当前选中的集：
  // 两者不一致说明正在切集/换线加载中，旧流的 ended 不能误触发跳集；
  // 全部线路播失败时两者也不一致，不会连环跳集。
  function nextEpisodeIndex({ epIndex, total, activePlayKey, currentPlayKey }) {
    if (!activePlayKey || activePlayKey !== currentPlayKey) return -1;
    if (!Number.isInteger(epIndex) || epIndex < 0) return -1;
    if (!total || epIndex >= total - 1) return -1; // 最后一集播完停住
    return epIndex + 1;
  }

  return { nextEpisodeIndex };
});
