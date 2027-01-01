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
        var lastErr = '';
        // 最多等 75 秒；壳放弃重试（gaveUp）立刻把真实错误抛给界面，
        // 不再吞掉换成通用文案（v0.2.2 真机等满 120 秒只看到通用错误）。
        for (var i = 0; i < 250; i++) {
          var st = null;
          try { st = await invoke('sidecar_status'); } catch (e) {}
          if (st && st.port) {
            // 健康检查：端口在但服务没应答不算起来，继续等/报错
            try {
              var ctl = new AbortController();
              var t = setTimeout(function () { ctl.abort(); }, 1500);
              var hr = await fetch('http://127.0.0.1:' + st.port + '/health',
                { signal: ctl.signal });
              clearTimeout(t);
              if (hr.ok) return 'http://127.0.0.1:' + st.port;
            } catch (e) { lastErr = 'sidecar 端口已开但健康检查无应答'; }
          }
          if (st && st.error) lastErr = st.error;
          if (st && st.gaveUp) {
            throw new Error('后台服务启动失败：' + (st.error || lastErr || '未知原因')
              + (st.stderr ? '（' + String(st.stderr).slice(-300) + '）' : ''));
          }
          await new Promise(function (r) { setTimeout(r, 300); });
        }
        throw new Error('后台服务启动超时（等了75秒）'
          + (lastErr ? '：' + lastErr : '，可能是杀软拦截了 node.exe'));
      })();
      basePromise.catch(function () { basePromise = null; });
    }
    return basePromise;
  }
  // RPC 全带超时：任何一环卡住界面都要能报错，不能无限「正在加载」
  var RPC_TIMEOUT = {
    getStore: 20000, setStore: 20000, loadConfig: 45000, tmdbHome: 30000,
    home: 45000, category: 45000, detail: 45000, suggest: 15000,
    searchAll: 90000, play: 60000, wrapPlayUrl: 15000, transcode: 60000,
    checkUpdate: 30000, downloadUpdate: 1800000, loadLive: 45000,
  };
  function rpc(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    return sidecarBase().then(function (base) {
      var ctl = new AbortController();
      var ms = RPC_TIMEOUT[method] || 30000;
      var t = setTimeout(function () { ctl.abort(); }, ms);
      return fetch(base + '/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: method, args: args }),
        signal: ctl.signal,
      }).then(function (r) { return r.json(); })
        .finally(function () { clearTimeout(t); });
    }).catch(function (e) {
      var msg = String((e && e.message) || e);
      if (/abort/i.test(msg)) {
        msg = '请求超时（' + method + ' 等了'
          + Math.round((RPC_TIMEOUT[method] || 30000) / 1000) + '秒没回应）';
      }
      return { ok: false, error: msg };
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
      var failStreak = 0;
      for (;;) {
        try {
          var base = await sidecarBase();
          var r = await fetch(base + '/events?since=' + eventSeq);
          var j = await r.json();
          eventSeq = j.seq;
          failStreak = 0;
          (j.events || []).forEach(function (ev) {
            (listeners[ev.type] || []).forEach(function (cb) {
              try { cb(ev.payload); } catch (e) {}
            });
          });
        } catch (e) {
          failStreak += 1;
          // sidecar 确认起不来就停轮询，不后台空转吃 CPU
          if (/后台服务启动失败/.test(String((e && e.message) || e))) {
            polling = false;
            return;
          }
        }
        // 失败退避：1s 起翻倍封顶 30s
        var wait = Math.min(1000 * Math.pow(2, failStreak), 30000);
        await new Promise(function (res) { setTimeout(res, wait); });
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

  var miniFs = false; // 小窗窗口全屏中（界面切正常全屏控制，藏小窗钮）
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
    returnFromMini: function () {
      miniFs = false;
      document.body.classList.remove('mini-fullscreen');
      return wrapOk(invoke('return_from_mini'));
    },
    closeMiniSelf: function () {
      miniFs = false;
      document.body.classList.remove('mini-fullscreen');
      return wrapOk(invoke('close_mini_self'));
    },
    minimizeMini: function () { return wrapOk(invoke('minimize_mini')); },
    dragMiniStart: function () { invoke('drag_mini_start'); },
    dragMiniMove: function () { invoke('drag_mini_move'); },
    dragMiniEnd: function () { invoke('drag_mini_end'); },
    fullscreenMini: function () {
      return wrapOk(invoke('fullscreen_mini')).then(function (r) {
        if (r.ok) {
          miniFs = !miniFs;
          document.body.classList.toggle('mini-fullscreen', miniFs);
        }
        return r;
      });
    },
    exitFullscreenMini: function () {
      return wrapOk(invoke('exit_fullscreen_mini')).then(function (r) {
        if (r.ok) {
          miniFs = false;
          document.body.classList.remove('mini-fullscreen');
        }
        return r;
      });
    },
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

  // ===== 小窗定版（Gong 2027-01-01）：只有点「小窗模式」按钮才进小窗；
  // 点顶部导航/搜索/换站离开播放页正常停播，不再自动变小窗。
  // 正式 renderer 不动，全部在垫片里注入/拦截（app.js 顶层函数是
  // 全局绑定，替换 window.showView/enterMiniPlayer 后内部调用走新版；
  // state/saveProgress 等词法全局在调用时解析）。 =====
  var explicitMini = false;
  var style = document.createElement('style');
  style.textContent = [
    // 小窗全屏：藏小窗钮（左上返回/右上最小化关闭/中间大圆钮/底部小窗条），
    // 显示正常顶部工具条+底部条，与普通全屏一致
    'body.mini-fullscreen .mini-actions,body.mini-fullscreen .mini-center,',
    'body.mini-fullscreen .mini-bottom,body.mini-fullscreen .mini-drag,',
    'body.mini-fullscreen .mini-edge{display:none!important}',
    'body.mini-fullscreen .mini-player .speed-bar{display:flex!important}',
    'body.mini-fullscreen .mini-player .bottom-bar{display:flex!important}',
    'body.mini-fullscreen.desktop-mini .mini-player{cursor:default}',
    'body.mini-fullscreen.desktop-mini .mini-player:not(.show-chrome){cursor:default}',
    // 已在小窗里不再显示小窗模式钮
    'body.desktop-mini #miniModeBtn{display:none!important}',
  ].join('');
  document.head.appendChild(style);

  // 小窗全屏时点正常全屏钮 = 退小窗全屏回小窗（别再叠文档全屏）
  document.addEventListener('click', function (e) {
    if (!miniFs) return;
    if (e.target.closest && e.target.closest('#fullscreenBtn,#bbFullscreen')) {
      e.preventDefault();
      e.stopPropagation();
      window.orange.exitFullscreenMini();
    }
  }, true);

  function stopPlaybackLeaving() {
    try { saveProgress(true); } catch (e) {}
    try { attachSeq += 1; } catch (e) {}
    try { stopPlayer(document.querySelector('#player')); } catch (e) {}
    if (window.orange.stopTranscode) window.orange.stopTranscode().catch(function () {});
    try {
      state.playingTitle = '';
      state.currentStream = null;
      state.activePlayKey = '';
      state.epIndex = -1;
    } catch (e) {}
  }

  function patchApp() {
    if (typeof window.showView !== 'function'
      || typeof window.enterMiniPlayer !== 'function') return;
    var origShowView = window.showView;
    var origEnterMini = window.enterMiniPlayer;
    // 自动进小窗全部拦下（点导航、起播后冒小窗等），只认按钮
    window.enterMiniPlayer = function (target) {
      if (!explicitMini) return Promise.resolve(false);
      return origEnterMini(target);
    };
    window.showView = function (name, opts) {
      opts = opts || {};
      var leaving = false;
      try {
        leaving = state.currentView === 'detail' && name !== 'detail'
          && !state.miniDesktop;
      } catch (e) {}
      if (leaving) stopPlaybackLeaving();
      var next = {};
      for (var k in opts) next[k] = opts[k];
      next.noMini = true;
      return origShowView(name, next);
    };
    // 播放器顶部工具条加「小窗模式」钮（选集/全屏那排，扁平同款）
    var bar = document.querySelector('#speedBar');
    var fsBtn = document.querySelector('#fullscreenBtn');
    if (bar && fsBtn && !document.querySelector('#miniModeBtn')) {
      var btn = document.createElement('button');
      btn.id = 'miniModeBtn';
      btn.type = 'button';
      btn.textContent = '小窗模式';
      btn.title = '主播放器变小窗继续播，浏览窗口打开首页';
      btn.addEventListener('click', function () {
        explicitMini = true;
        Promise.resolve(window.enterMiniPlayer({ view: 'home' }))
          .then(function (ok) {
            explicitMini = false;
            if (!ok) {
              try { toast('先选一集开始播放再进小窗'); } catch (e) {}
            }
          })
          .catch(function () { explicitMini = false; });
        btn.blur();
      });
      bar.insertBefore(btn, fsBtn);
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', patchApp);
  } else {
    patchApp();
  }
})();
