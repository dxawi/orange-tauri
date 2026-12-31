// window.orange 垫片（Tauri 新壳功能对齐阶段）：
// - 数据类方法走 Node sidecar 本地 RPC；
// - 窗口/小窗/嗅探走 Tauri invoke，壳事件经 __TAURI__.event.listen；
// - 空格拦截在捕获阶段最先处理（原生 controls 已删、自绘条，
//   焦点在按钮上空格也不激活按钮，只切暂停/继续）；
// - parse=1 且 sidecar 没解析出直链时，调壳隐藏窗口真加载嗅探，
//   拿到直链再经 sidecar 代理包装。接口形状与正式 preload 一致。
(function () {
  var invoke = function (cmd, args) {
    if (window.__TAURI__ && window.__TAURI__.core) {
      return window.__TAURI__.core.invoke(cmd, args || {});
    }
    return Promise.resolve(null);
  };
  var wrapOk = function (p) {
    return Promise.resolve(p).then(function (data) {
      return { ok: true, data: data };
    }).catch(function (e) {
      return { ok: false, error: String((e && e.message) || e) };
    });
  };

  var basePromise = null;
  function sidecarBase() {
    if (!basePromise) {
      basePromise = (async function () {
        for (var i = 0; i < 400; i++) {
          try {
            var st = await invoke('sidecar_status');
            if (st && st.port) return 'http://127.0.0.1:' + st.port;
            if (st && st.gaveUp && st.error) throw new Error(st.error);
            var port = await invoke('sidecar_port');
            if (port) return 'http://127.0.0.1:' + port;
          } catch (e) {
            if (e && /sidecar-bundle|启动失败/.test(String(e.message || e))) throw e;
          }
          await new Promise(function (r) { setTimeout(r, 300); });
        }
        throw new Error('sidecar 未启动（等了120秒，壳还在重试或被杀软拦截）');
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

  // sidecar 事件轮询（config/search/update/store）
  var listeners = {
    'config:updated': [], 'search:progress': [],
    'update:progress': [], 'store:changed': [],
  };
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
  // 壳事件（stop-for-claim/prepare-quit/window-maximized）
  function onShell(event) {
    return function (cb) {
      if (window.__TAURI__ && window.__TAURI__.event) {
        window.__TAURI__.event.listen(event, function (e) { cb(e.payload); });
      }
    };
  }

  // 空格拦截：渲染层同步「该不该拦」，捕获阶段 keydown/keyup 全拦，
  // 只回发一次 toggle。输入控件里不拦（渲染层已按焦点算好开关，
  // 这里再兜底查一次 target）。
  var spaceCapture = false;
  var spaceToggleCbs = [];
  function spaceTargetOk(e) {
    var t = e.target;
    return !(t && (t.isContentEditable
      || ['INPUT', 'TEXTAREA', 'SELECT'].indexOf(t.tagName) >= 0));
  }
  document.addEventListener('keydown', function (e) {
    if (!spaceCapture || (e.code !== 'Space' && e.key !== ' ')) return;
    if (e.ctrlKey || e.metaKey || e.altKey || !spaceTargetOk(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) {
      spaceToggleCbs.forEach(function (cb) { try { cb(); } catch (err) {} });
    }
  }, true);
  document.addEventListener('keyup', function (e) {
    if (!spaceCapture || (e.code !== 'Space' && e.key !== ' ')) return;
    if (e.ctrlKey || e.metaKey || e.altKey || !spaceTargetOk(e)) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  var clientId = Math.random().toString(36).slice(2);
  function isMediaUrl(u) {
    return /\.(m3u8|mp4|flv|mkv|mov|webm)(\?|$)/i.test(u || '')
      || /type=m3u8/i.test(u || '');
  }

  window.orange = {
    getStore: function () { return rpc('getStore'); },
    setStore: function (patch) { return rpc('setStore', patch, clientId); },
    loadConfig: function (url) { return rpc('loadConfig', url); },
    home: function (key) { return rpc('home', key); },
    tmdbHome: function (categoryId) { return rpc('tmdbHome', categoryId); },
    category: function (key, tid, page) { return rpc('category', key, tid, page); },
    detail: function (key, id) { return rpc('detail', key, id); },
    suggest: function (keyword) { return rpc('suggest', keyword); },
    searchAll: function (keyword, currentKey, token) {
      return rpc('searchAll', keyword, currentKey, token);
    },
    play: async function (key, flag, episodeId) {
      var r = await rpc('play', key, flag, episodeId);
      // parse=1 还没直链：隐藏窗口真加载解析页嗅探（壳同时只开一个）
      if (r && r.ok && r.data && r.data.parse === 1
        && /^https?:\/\//.test(r.data.rawUrl || '')
        && !isMediaUrl(r.data.rawUrl)) {
        try {
          var sniffed = await invoke('sniff_parse', {
            url: r.data.rawUrl,
            userAgent: r.data.userAgent || null,
          });
          if (sniffed) {
            var wrapped = await rpc('wrapPlayUrl', sniffed, r.data.headers || {});
            if (wrapped && wrapped.ok) return wrapped;
          }
        } catch (e) {}
      }
      return r;
    },
    transcode: function (url, reason) { return rpc('transcode', url, reason); },
    stopTranscode: function () { return rpc('stopTranscode'); },
    loadLive: function (url) { return rpc('loadLive', url); },
    livePlayUrl: function (url) { return rpc('livePlayUrl', url); },
    checkUpdate: function () { return rpc('checkUpdate'); },
    downloadUpdate: function (kind) { return rpc('downloadUpdate', kind); },
    openExternal: function (url) {
      return wrapOk(invoke('open_external', { url: url }));
    },
    onSearchProgress: on('search:progress'),
    onConfigUpdated: on('config:updated'),
    onUpdateProgress: on('update:progress'),
    onStoreChanged: function (cb) {
      on('store:changed')(function (payload) {
        if (payload && payload.from === clientId) return;
        cb(payload && payload.patch);
      });
    },
    // 窗口/小窗全套（Tauri invoke，返回形状 {ok,data} 与正式版一致）
    minimizeWindow: function () { return wrapOk(invoke('minimize_window')); },
    restoreWindow: function () { return wrapOk(invoke('restore_window')); },
    windowControl: function (action) {
      return wrapOk(invoke('window_control', { action: action }));
    },
    becomeMini: function (target) {
      return wrapOk(invoke('become_mini', { target: target || {} }));
    },
    returnFromMini: function () { return wrapOk(invoke('return_from_mini')); },
    closeMiniSelf: function () { return wrapOk(invoke('close_mini_self')); },
    minimizeMini: function () { return wrapOk(invoke('minimize_mini')); },
    dragMiniStart: function () { invoke('drag_mini_start'); },
    dragMiniMove: function () { invoke('drag_mini_move'); },
    dragMiniEnd: function () { invoke('drag_mini_end'); },
    fullscreenMini: function () { return wrapOk(invoke('fullscreen_mini')); },
    exitFullscreenMini: function () { return wrapOk(invoke('exit_fullscreen_mini')); },
    setSpaceCapture: function (on) { spaceCapture = Boolean(on); },
    onSpaceToggle: function (cb) { spaceToggleCbs.push(cb); },
    claimPlayback: function () { return wrapOk(invoke('claim_playback')); },
    claimAck: function () { return wrapOk(invoke('claim_ack')); },
    quitAck: function () { return wrapOk(invoke('quit_ack')); },
    onWindowMinimized: function () {},
    onWindowRestored: function () {},
    onWindowMaximized: onShell('window-maximized'),
    onStopForClaim: onShell('stop-for-claim'),
    onPrepareQuit: onShell('prepare-quit'),
  };
  window.__ORANGE_SPIKE__ = true;
})();
