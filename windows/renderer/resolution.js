'use strict';
// 视频分辨率显示：1080p · 1920×1080。渲染层和 node 测试共用纯逻辑。
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VideoResolution = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // 常见档位按短边判定（竖屏视频短边是宽），容差内吸附到标准档，
  // 1920×800 这类宽银幕不硬套 1080p，只显示实际尺寸。
  const TIERS = [
    [2160, '4K'], [1440, '2K'], [1080, '1080p'], [720, '720p'],
    [540, '540p'], [480, '480p'], [360, '360p'],
  ];
  function formatResolution(width, height) {
    const w = Math.round(Number(width) || 0);
    const h = Math.round(Number(height) || 0);
    if (!w || !h) return '';
    const short = Math.min(w, h);
    const tier = TIERS.find(([v]) => Math.abs(short - v) <= Math.max(8, v * 0.03));
    const dims = `${w}×${h}`;
    return tier ? `${tier[1]} · ${dims}` : dims;
  }
  return { formatResolution };
});
