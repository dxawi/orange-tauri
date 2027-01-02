// 混合版：原版界面 + 原生 libmpv。把 mpv 状态同步回原版 <video> 元素
// 的属性/事件上，app.js 的进度条/片头片尾/自动下一集/历史逻辑不动。
// airspace：mpv 子窗口盖住同矩形 HTML，所以画面只占播放区中间带，
// 顶部倍速条与底部控制条留在上下黑条里可点；选集面板打开时画面让右。
(function () {
  var invoke = function (cmd, args) {
    return window.__TAURI__.core.invoke(cmd, args || {});
  };
  var S = {
    active: false, position: 0, duration: 0, paused: true, ended: false,
    volume: 1, muted: false, rate: 1, width: 0, height: 0,
    cache: 0, error: '', url: '',
  };
  var video = null;
  var pollTimer = null;
  var lastRectKey = '';

  function emit(name) {
    if (video) video.dispatchEvent(new Event(name));
  }

  function install(el) {
    video = el;
    var def = function (name, get, set) {
      Object.defineProperty(el, name, {
        configurable: true, enumerable: true, get: get,
        set: set || function () {},
      });
    };
    var lastSeekAt = 0, lastSeekTo = -1;
    def('currentTime', function () { return S.position; }, function (v) {
      S.position = Number(v) || 0;
      var now = Date.now();
      if (S.active && Math.abs(S.position - lastSeekTo) > 0.5 && now - lastSeekAt > 300) {
        lastSeekAt = now; lastSeekTo = S.position;
        invoke('mpv_seek', { seconds: S.position }).catch(function () {});
      }
    });
    def('duration', function () { return S.duration || NaN; });
    def('paused', function () { return S.paused; });
    def('ended', function () { return S.ended; });
    def('volume', function () { return S.volume; }, function (v) {
      S.volume = Math.min(1, Math.max(0, Number(v) || 0));
      invoke('mpv_set_volume', { volume: S.volume, muted: S.muted }).catch(function () {});
      emit('volumechange');
    });
    def('muted', function () { return S.muted; }, function (v) {
      S.muted = !!v;
      invoke('mpv_set_volume', { volume: S.volume, muted: S.muted }).catch(function () {});
      emit('volumechange');
    });
    def('playbackRate', function () { return S.rate; }, function (v) {
      S.rate = Number(v) || 1;
      invoke('mpv_set_speed', { speed: S.rate }).catch(function () {});
    });
    def('videoWidth', function () { return S.width; });
    def('videoHeight', function () { return S.height; });
    def('readyState', function () { return S.active && S.width > 0 ? 4 : 0; });
    def('currentSrc', function () { return S.url; });
    def('buffered', function () {
      var end = S.position + Math.max(0, S.cache);
      return {
        length: S.active ? 1 : 0,
        start: function () { return 0; },
        end: function () { return end; },
      };
    });
    el.play = function () {
      S.paused = false;
      invoke('mpv_pause', { paused: false }).catch(function () {});
      emit('play'); emit('playing');
      return Promise.resolve();
    };
    el.pause = function () {
      if (!S.paused) { S.paused = true; emit('pause'); }
      invoke('mpv_pause', { paused: true }).catch(function () {});
    };
    el.load = function () {};
  }

  var rectTimer = null;
  function syncRect() {
    if (!S.active) return;
    var wrap = document.getElementById('playerWrap');
    var mini = document.getElementById('miniPlayer');
    var rect = null, top = 52, bottom = 54;
    if (mini && !mini.classList.contains('hidden') && wrap && mini.contains(wrap)) {
      rect = wrap.getBoundingClientRect(); top = 40; bottom = 46;
    } else if (wrap) {
      var detail = document.getElementById('view-detail');
      if (detail && detail.classList.contains('hidden')) rect = null;
      else rect = wrap.getBoundingClientRect();
    }
    var visible = !!rect && rect.width > 40 && rect.height > 80
      && rect.bottom > 0 && rect.top < innerHeight;
    var x = 0, y = 0, w = 0, h = 0;
    if (visible) {
      x = rect.left; y = rect.top + top;
      w = rect.width; h = rect.height - top - bottom;
      var panel = document.getElementById('fsPanel');
      if (panel && !panel.classList.contains('hidden')) {
        var pr = panel.getBoundingClientRect();
        if (pr.width > 0) w = Math.max(160, pr.left - rect.left);
      }
      if (h < 40) visible = false;
    }
    var key = [visible, Math.round(x), Math.round(y), Math.round(w), Math.round(h)].join(',');
    if (key === lastRectKey) return;
    lastRectKey = key;
    invoke('mpv_set_rect', { x: x, y: y, w: w, h: h, visible: visible })
      .catch(function () {});
  }

  function poll() {
    if (!S.active) return;
    invoke('mpv_status').then(function (st) {
      if (!st || !S.active) return;
      var wasPaused = S.paused, wasEnded = S.ended;
      S.position = st.position || 0;
      S.duration = st.duration || 0;
      S.paused = !!st.paused;
      S.ended = !!st.ended;
      S.width = st.width || 0;
      S.height = st.height || 0;
      S.cache = st.cacheSeconds || 0;
      S.error = st.error || '';
      emit('timeupdate');
      if (wasPaused && !S.paused) { emit('play'); emit('playing'); }
      if (!wasPaused && S.paused && !S.ended) emit('pause');
      if (S.duration > 0) emit('durationchange');
      if (!wasEnded && S.ended) emit('ended');
    }).catch(function () {});
  }

  window.OrangeMpv = {
    install: install,
    isActive: function () { return S.active; },
    load: function (url, headers, startAt) {
      S.active = true; S.ended = false; S.error = ''; S.url = url;
      S.position = startAt || 0; S.duration = 0; S.width = 0; S.height = 0;
      lastRectKey = '';
      if (!pollTimer) pollTimer = setInterval(poll, 500);
      if (!rectTimer) rectTimer = setInterval(syncRect, 200);
      return invoke('mpv_load', {
        url: url, headers: headers || {}, startAt: startAt || 0,
      }).then(function () {
        return invoke('mpv_set_volume', { volume: S.volume, muted: S.muted })
          .catch(function () {});
      }).then(function () {
        return invoke('mpv_set_speed', { speed: S.rate }).catch(function () {});
      });
    },
    waitPlaying: function (timeoutMs) {
      var started = Date.now();
      return new Promise(function (resolve) {
        var check = function () {
          if (S.error) return resolve({ ok: false, reason: 'error' });
          if (S.width > 0 && !S.paused) return resolve({ ok: true });
          if (Date.now() - started > timeoutMs) {
            return resolve({ ok: false, reason: 'timeout' });
          }
          setTimeout(check, 300);
        };
        check();
      });
    },
    stop: function () {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (rectTimer) { clearInterval(rectTimer); rectTimer = null; }
      S.active = false; S.paused = true; S.ended = false; S.url = '';
      lastRectKey = '';
      invoke('mpv_stop').catch(function () {});
    },
  };

  addEventListener('resize', syncRect);
  addEventListener('scroll', syncRect, true);
  if (window.__TAURI__ && window.__TAURI__.event) {
    window.__TAURI__.event.listen('mpv-pointer', function (e) {
      var kind = e.payload;
      if (kind === 'move' || kind === 'wheel') {
        document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      } else if (kind === 'click' && video) {
        if (S.paused) video.play(); else video.pause();
      } else if (kind === 'dblclick') {
        var btn = document.getElementById('fullscreenBtn');
        if (btn) btn.click();
      }
    });
  }
})();
