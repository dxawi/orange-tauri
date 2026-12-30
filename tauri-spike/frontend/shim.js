// window.orange 垫片（Tauri 新壳第二阶段）：
// - 数据类方法走 Node sidecar 本地 RPC（配置/站点/详情/播放/搜索…）；
// - 窗口类方法走 Tauri invoke；事件（config:updated/search:progress）
//   轮询 sidecar /events 分发。接口形状与正式 preload 一致，
//   返回 {ok,data|error}，renderer 不改。
(function () {
  var invoke = function (cmd, args) {
    if (window.__TAURI__ && window.__TAURI__.core) {
      return window.__TAURI__.core.invoke(cmd, args || {});
    }
    return Promise.resolve(null);
  };
  var empty = function (v) { return function () { return Promise.resolve(v); }; };
  var noop = function () {};

  // sidecar 端口：壳启动 sidecar 后经 invoke 告知；等不到就重试，
  // 界面先打开、数据随后到（不堵首屏）。
  var basePromise = null;
  function sidecarBase() {
    if (!basePromise) {
      basePromise = (async function () {
        for (var i = 0; i < 100; i++) {
          try {
            var port = await invoke('sidecar_port');
            if (port) return 'http://127.0.0.1:' + port;
          } catch (e) {}
          await new Promise(function (r) { setTimeout(r, 300); });
        }
        throw new Error('sidecar 未启动');
      })();
      basePromise.catch(function () { basePromise = null; });
    }
    return basePromise;
  }
  function rpc(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    return sidecarBase().then(function (base) {
      return fetch(base + '/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: method, args: args }),
      }).then(function (r) { return r.json(); });
    }).catch(function (e) {
      return { ok: false, error: String((e && e.message) || e) };
    });
  }

  // 事件轮询：1 秒一次本地请求，开销可忽略；有订阅者才启动
  var listeners = { 'config:updated': [], 'search:progress': [] };
  var eventSeq = 0;
  var polling = false;
  function startPolling() {
    if (polling) return;
    polling = true;
    (async function loop() {
      for (;;) {
        try {
          var base = await sidecarBase();
          var r = await fetch(base + '/events?since=' + eventSeq);
          var j = await r.json();
          eventSeq = j.seq;
          (j.events || []).forEach(function (ev) {
            (listeners[ev.type] || []).forEach(function (cb) {
              try { cb(ev.payload); } catch (e) {}
            });
          });
        } catch (e) {}
        await new Promise(function (res) { setTimeout(res, 1000); });
      }
    })();
  }
  function on(type) {
    return function (cb) {
      if (listeners[type]) { listeners[type].push(cb); startPolling(); }
    };
  }

  window.orange = {
    // 数据类（sidecar 真功能）
    getStore: function () { return rpc('getStore'); },
    setStore: function (patch) { return rpc('setStore', patch); },
    loadConfig: function (url) { return rpc('loadConfig', url); },
    home: function (key) { return rpc('home', key); },
    tmdbHome: function (categoryId) { return rpc('tmdbHome', categoryId); },
    category: function (key, tid, page) { return rpc('category', key, tid, page); },
    detail: function (key, id) { return rpc('detail', key, id); },
    suggest: function (keyword) { return rpc('suggest', keyword); },
    searchAll: function (keyword, currentKey, token) {
      return rpc('searchAll', keyword, currentKey, token);
    },
    play: function (key, flag, episodeId) { return rpc('play', key, flag, episodeId); },
    transcode: function (url, reason) { return rpc('transcode', url, reason); },
    stopTranscode: function () { return rpc('stopTranscode'); },
    loadLive: function (url) { return rpc('loadLive', url); },
    livePlayUrl: function (url) { return rpc('livePlayUrl', url); },
    checkUpdate: function () { return rpc('checkUpdate'); },
    downloadUpdate: empty({ ok: false, error: '新壳测试版暂不支持在线更新' }),
    openExternal: function (url) { window.open(url, '_blank'); return Promise.resolve({ ok: true, data: true }); },
    onSearchProgress: on('search:progress'),
    onConfigUpdated: on('config:updated'),
    onUpdateProgress: noop,
    // 窗口类（Tauri invoke；小窗全套功能对齐阶段再补）
    minimizeWindow: function () { return invoke('window_control', { action: 'minimize' }); },
    restoreWindow: empty(null),
    windowControl: function (action) { return invoke('window_control', { action: action }); },
    becomeMini: function () { return invoke('open_mini'); },
    returnFromMini: empty(null),
    closeMiniSelf: empty(null),
    minimizeMini: empty(null),
    dragMiniStart: noop, dragMiniMove: noop, dragMiniEnd: noop,
    fullscreenMini: empty(null),
    exitFullscreenMini: empty(null),
    setSpaceCapture: noop,
    claimPlayback: empty({ ok: true, data: true }),
    claimAck: empty(null),
    quitAck: empty(null),
    onWindowMinimized: noop, onWindowRestored: noop, onWindowMaximized: noop,
    onSpaceToggle: noop, onStopForClaim: noop, onPrepareQuit: noop,
    onStoreChanged: noop,
  };
  window.__ORANGE_SPIKE__ = true;
})();
