'use strict';
// 片头/片尾跳过判定：与手机版 FullscreenControls.applySkip 同行为。
// 按剧名记（skip_intro_<剧名哈希> / skip_outro_<剧名哈希>，哈希与
// Java String.hashCode 一致），每集只跳一次；片头跳到设定秒数，
// 片尾剩余秒数到设定值切下一集，设定后当集生效（见 shouldRearmOutro）。
// 渲染层与 node 测试共用纯逻辑。
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SkipIntroOutro = api;
})(typeof self !== 'undefined' ? self : this, function () {
  function javaHash(str) {
    let h = 0;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(16);
  }
  function skipKey(intro, showName) {
    return (intro ? 'skip_intro_' : 'skip_outro_') + javaHash(showName);
  }
  // 显示格式分:秒（188 -> 3:08，129 -> 2:09，0 -> 0:00），
  // 与播放器进度 3:09/20:58 同格式，不用秒数。
  function formatSkipTime(sec) {
    const s = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0;
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  // 片尾当集武装判定：刚设定时本集先不触发（设定点就在片尾区内，
  // 立刻切是误触发）；播放位置回到片尾点之前、剩余时间明显大于
  // 设定值（留 2 秒余量）后重新武装，本集播到片尾点就切下一集。
  function shouldRearmOutro({ remain, outro, blocked }) {
    return !!blocked && outro > 0 && Number.isFinite(remain) && remain > outro + 2;
  }
  // 返回 {action:'intro', seekTo} / {action:'outro'} / null。
  // pos/dur 单位秒；introDone/outroDone 表示本集已跳过（或刚设定，
  // 本集不立刻触发，与手机版一致）。暂停时不跳；没拿到总时长不跳。
  function decide({ pos, dur, intro, outro, introDone, outroDone, playing }) {
    if (!playing || !Number.isFinite(dur) || dur <= 0) return null;
    if (!Number.isFinite(pos) || pos < 0) return null;
    if (intro > 0 && pos > 0 && pos < intro && !introDone) {
      return { action: 'intro', seekTo: intro };
    }
    const remain = dur - pos;
    if (outro > 0 && remain > 0 && remain <= outro && !outroDone) {
      return { action: 'outro' };
    }
    return null;
  }
  return { javaHash, skipKey, formatSkipTime, shouldRearmOutro, decide };
});
