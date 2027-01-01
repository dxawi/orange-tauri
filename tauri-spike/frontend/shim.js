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
  var winFs = false; // 主窗口全屏中（壳窗口全屏+CSS 铺满，不用 DOM 全屏）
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
    // 全屏控制条显隐不只靠 :fullscreen 伪类（WebView2 窗口全屏/
    // 小窗全屏时伪类与 fullscreenElement 可能对不上，v0.2.7 真机
    // 点什么都不出顶部/底部条）：垫片统一管 controls-visible 类，
    // 类在就强制显、类不在且全屏中就强制藏，盖过 app 的 opacity 规则
    '.player-wrap.controls-visible .speed-bar,',
    '.player-wrap.controls-visible .bottom-bar',
    '{opacity:1!important;visibility:visible!important;transform:none!important;',
    'z-index:30!important;pointer-events:auto!important}',
    '.player-wrap.controls-visible{cursor:default!important}',
    'body.mini-fullscreen .mini-player .player-wrap:not(.controls-visible):not(.is-paused) .speed-bar,',
    'body.mini-fullscreen .mini-player .player-wrap:not(.controls-visible):not(.is-paused) .bottom-bar',
    '{opacity:0!important;visibility:hidden!important;pointer-events:none!important}',
    'body.mini-fullscreen .mini-player .player-wrap.is-paused .speed-bar,',
    'body.mini-fullscreen .mini-player .player-wrap.is-paused .bottom-bar',
    '{opacity:1!important;visibility:visible!important;pointer-events:auto!important}',
    'body.mini-fullscreen .mini-player .player-wrap:not(.controls-visible){cursor:none!important}',
    // 主窗口全屏（v1.0.5）：DOM 元素全屏在 WebView2 真机进 top layer
    // 后顶部/底部条始终不显（v0.2.9 垫片显隐修过仍不行）。改壳窗口
    // 全屏 + 播放器 fixed 铺满，条在正常 DOM 层，显隐只认
    // controls-visible / is-paused，盖过 hover 常显与 :fullscreen 规则。
    'body.window-fullscreen{overflow:hidden;background:#000}',
    // 全屏只留播放器顶部工具条+底部条：App 顶栏（logo/导航/搜索）藏掉。
    // 播放器 fixed 在详情页层叠上下文内、z-index 再高也压不过顶栏，
    // 2027-01-01 真机截图顶栏还在画面上，必须 display:none。
    'body.window-fullscreen #topbar,body.mini-fullscreen #topbar{display:none!important}',
    'body.window-fullscreen #playerWrap{position:fixed!important;inset:0!important;',
    'width:100%!important;height:100%!important;aspect-ratio:auto!important;',
    'border-radius:0!important;z-index:200!important;background:#000!important}',
    'body.window-fullscreen #playerWrap video{width:100%!important;height:100%!important}',
    'body.window-fullscreen .player-wrap .speed-bar,',
    'body.window-fullscreen .player-wrap .bottom-bar{z-index:30!important}',
    'body.window-fullscreen .player-wrap:not(.controls-visible):not(.is-paused) .speed-bar,',
    'body.window-fullscreen .player-wrap:not(.controls-visible):not(.is-paused) .bottom-bar',
    '{opacity:0!important;visibility:hidden!important;pointer-events:none!important}',
    'body.window-fullscreen .player-wrap.controls-visible .speed-bar,',
    'body.window-fullscreen .player-wrap.controls-visible .bottom-bar,',
    'body.window-fullscreen .player-wrap.is-paused .speed-bar,',
    'body.window-fullscreen .player-wrap.is-paused .bottom-bar',
    '{opacity:1!important;visibility:visible!important;transform:none!important;',
    'pointer-events:auto!important;display:flex!important}',
    'body.window-fullscreen .player-wrap:not(.controls-visible):not(.is-paused){cursor:none!important}',
    'body.window-fullscreen .player-wrap.controls-visible,',
    'body.window-fullscreen .player-wrap.is-paused{cursor:default!important}',
    // 已在小窗里不再显示小窗模式钮
    'body.desktop-mini #miniModeBtn{display:none!important}',
    // ===== UI 精修（Gong 2027-01-01 授权含布局，ui-ux-pro-max/
    // web-design-toolkit 定版）：等线+米白柔和、扁平实心橙去渐变
    // 发光、白底黑字小字、悬停变橙、浅灰边聚焦橙边、圆角间距
    // 统一、动效 150-220ms 只动 transform/opacity、减动效支持。
    // 只注入样式，不动正式 renderer 功能。 =====
    ':root{--orange:#f26d21;--orange-deep:#d95a12;--orange-soft:#fff1e6;',
    '--ink:#1d1a16;--muted:#6b655c;--faint:#9a938a;--line:#e9e2d8;',
    '--shadow:0 1px 3px rgba(60,45,25,.06);',
    '--shadow-hover:0 8px 24px rgba(60,45,25,.12)}',
    'body{background:#faf7f2;color:var(--ink);',
    'font-family:"DengXian","Microsoft YaHei UI","PingFang SC",sans-serif}',
    '#topbar{background:#fffdfa;border-bottom:1px solid var(--line);box-shadow:none}',
    '.topbar-inner{max-width:1280px;height:60px;padding:0 24px;gap:22px}',
    '.brand{font-size:18px;letter-spacing:.01em}',
    '.brand img{width:34px;height:34px;border-radius:9px;box-shadow:none}',
    '#topbar .nav{font-size:15px;color:#33302a;padding:9px 13px;border-radius:9px;',
    'transition:background .15s ease,color .15s ease}',
    '#topbar .nav:hover{background:#f6efe6;color:var(--orange-deep)}',
    '#topbar .nav.active{color:var(--orange-deep)}',
    '#siteSelectBtn,.searchbox{background:#f6f1ea;border:1px solid var(--line);height:38px}',
    '#siteSelectBtn:hover,#siteSelectBtn.open,.searchbox:focus-within',
    '{background:#fff;border-color:var(--orange)}',
    '.searchbox>button,.primary,.chip.active,.nav.active,.fav.on,.ep.active',
    '{background:var(--orange)!important;box-shadow:none!important;color:#fff!important}',
    '.searchbox>button:hover,.primary:hover{background:var(--orange-deep)!important;color:#fff!important}',
    // 实心橙按钮悬停文字恒白（hero-play 原样式悬停橙字，垫片改橙底后橙底橙字看不见）
    '.hero-play,.hero-play:hover,.chip.active:hover,.ep.active:hover,',
    '.fav.on:hover,#topbar .nav.active:hover{color:#fff!important}',
    // 播放器按钮不留焦点橙框（点全屏后按空格出现橙框，Gong 反馈）
    '.player-wrap button:focus,.player-wrap button:focus-visible,',
    '.bottom-bar button:focus,.speed-bar button:focus{outline:none!important;box-shadow:none!important}',
    'main{padding:22px 24px 52px}',
    '.view{max-width:1280px}',
    '.view>h2,#searchTitle{font-size:21px;margin:2px 0 16px}',
    '#categories{border-bottom:1px solid var(--line);margin-bottom:20px}',
    '#categories .chip{font-size:15px;color:#4a463f;padding:9px 15px 11px}',
    '#categories .chip:hover{color:var(--orange-deep);background:transparent}',
    '.grid{grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:22px 18px}',
    '.card{background:#fff;border:1px solid var(--line);border-radius:12px;',
    'box-shadow:var(--shadow);transition:transform .2s ease,box-shadow .2s ease}',
    '.card:hover{transform:translateY(-3px);box-shadow:var(--shadow-hover)}',
    '.card .name{font-size:14px;padding:11px 12px 3px}',
    '.card .sub{font-size:12px;color:var(--faint);padding:0 12px 12px}',
    '.hero{border-radius:14px;box-shadow:none;margin-bottom:24px}',
    '.hero-play{box-shadow:none;background:var(--orange)}',
    '.hero-play:hover{background:var(--orange-deep)}',
    '.detail-side,.detail-lower,.live-side,.about,.empty',
    '{background:#fff;border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow)}',
    '.player-wrap{border-radius:12px;box-shadow:0 6px 24px rgba(60,45,25,.16)}',
    '.ep{border:1px solid var(--line);border-radius:9px;background:#fff;',
    'transition:border-color .15s ease,color .15s ease,background .15s ease}',
    '.ep:hover{border-color:var(--orange);color:var(--orange-deep);transform:none}',
    '.chip,.preset,.back,.more{background:#fff;border:1px solid var(--line);box-shadow:none}',
    '.chip:hover,.preset:hover,.back:hover,.more:hover',
    '{color:var(--orange-deep);border-color:var(--orange);transform:none}',
    '.field input{background:#fff;border:1px solid var(--line);border-radius:10px;box-shadow:none}',
    '.field input:focus{border-color:var(--orange);box-shadow:0 0 0 3px rgba(242,109,33,.14)}',
    // 站点下拉在顶栏拖拽区内：不设 no-drag 时滚轮/拖滚动条被
    // 窗口拖动吃掉，列表拉不下来（Gong 2027-01-01 截图）
    '.site-panel{border:1px solid var(--line);border-radius:12px;',
    'box-shadow:0 12px 32px rgba(60,45,25,.14);-webkit-app-region:no-drag;',
    'max-height:min(520px,72vh);overflow-y:auto;overscroll-behavior:contain;',
    'scrollbar-width:thin}',
    '.site-panel::-webkit-scrollbar{width:10px}',
    '.search-panel{-webkit-app-region:no-drag;overscroll-behavior:contain}',
    '*::-webkit-scrollbar-thumb{background:rgba(150,135,115,.35);background-clip:content-box}',
    '*::-webkit-scrollbar-thumb:hover{background:rgba(242,109,33,.5);background-clip:content-box}',
    '@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}',
  ].join('');
  document.head.appendChild(style);

  // 下拉列表滚轮手动接管：捕获阶段直接滚面板，防拖拽区/父级吞滚轮
  document.addEventListener('wheel', function (e) {
    var panel = e.target.closest && e.target.closest('#sitePanel,.search-panel');
    if (!panel || panel.classList.contains('hidden')) return;
    panel.scrollTop += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    e.preventDefault();
    e.stopPropagation();
  }, { passive: false, capture: true });

  // 播放器按钮点完移走焦点，空格只暂停/继续不激活按钮、不留焦点框
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('.player-wrap button');
    if (b) setTimeout(function () { b.blur(); }, 0);
  }, true);

  // 全屏入口统一拦截（捕获阶段，先于 app.js 的按钮/双击处理）：
  // 小窗全屏时点全屏钮 = 退回小窗；普通播放走壳窗口全屏，不再走
  // DOM requestFullscreen（真机刚进全屏有条、3 秒藏后鼠标移动/点击
  // 唤不回，top layer 里事件与显隐对不上，v0.2.9 修显隐仍不行）。
  function setWinFullscreen(on) {
    return invoke('set_window_fullscreen', { on: on }).then(function (r) {
      winFs = on && r !== false;
      document.body.classList.toggle('window-fullscreen', winFs);
      var btn = document.querySelector('#fullscreenBtn');
      if (btn) btn.textContent = winFs ? '退出全屏' : '全屏';
      if (winFs) showFsChrome();
      else {
        clearTimeout(fsChromeTimer);
        var w = document.querySelector('#playerWrap');
        if (w) w.classList.remove('controls-visible');
      }
      return winFs;
    }).catch(function () {
      // 旧壳无此命令时回退 DOM 全屏，至少能全屏
      var wrap = document.querySelector('#playerWrap');
      if (on && wrap && wrap.requestFullscreen) {
        return wrap.requestFullscreen().then(function () { return true; })
          .catch(function () { return false; });
      }
      if (!on && document.fullscreenElement) {
        return document.exitFullscreen().then(function () { return false; })
          .catch(function () { return false; });
      }
      return false;
    });
  }
  function toggleWinFullscreen() { return setWinFullscreen(!winFs); }
  document.addEventListener('click', function (e) {
    if (!e.target.closest
      || !e.target.closest('#fullscreenBtn,#bbFullscreen')) return;
    e.preventDefault();
    e.stopPropagation();
    if (miniFs) window.orange.exitFullscreenMini();
    else toggleWinFullscreen();
  }, true);
  document.addEventListener('dblclick', function (e) {
    if (miniFs || document.body.classList.contains('desktop-mini')) return;
    var wrap = document.querySelector('#playerWrap');
    if (!wrap || !wrap.contains(e.target)) return;
    if (e.target.closest && e.target.closest('#speedBar,#fsPanel,#bottomBar')) return;
    e.preventDefault();
    e.stopPropagation();
    toggleWinFullscreen();
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && winFs) {
      e.preventDefault();
      e.stopPropagation();
      setWinFullscreen(false);
    }
  }, true);

  // ===== 全屏顶部/底部条同显同藏（Gong 2027-01-01 v0.2.7 真机：
  // 全屏点什么都不出按钮）。app.js 的唤回只认
  // document.fullscreenElement：小窗是窗口全屏（fullscreenElement
  // 为空）唤不回；普通全屏在 WebView2 里事件/伪类也可能对不上。
  // 垫片在捕获阶段统一听 mousemove/pointermove/click/按键，
  // 只要在任一种全屏里就显条、停 3 秒藏（选集面板开着/鼠标停在
  // 条上/暂停时不藏，与旧版定版一致）。空格仍只暂停（垫片空格
  // 拦截在前，这里只显条不吞键）；Esc 退全屏走浏览器/壳原路。
  var fsChromeTimer = null;
  function inAnyFullscreen() {
    return winFs || miniFs || Boolean(document.fullscreenElement);
  }
  function showFsChrome() {
    var wrap = document.querySelector('#playerWrap');
    if (!wrap) return;
    wrap.classList.add('controls-visible');
    clearTimeout(fsChromeTimer);
    if (!inAnyFullscreen()) return;
    fsChromeTimer = setTimeout(function hideFsChrome() {
      var panel = document.querySelector('#fsPanel');
      var bar = document.querySelector('#speedBar');
      var bottom = document.querySelector('#bottomBar');
      var video = document.querySelector('#player');
      var keep = (panel && !panel.classList.contains('hidden'))
        || (panel && panel.matches(':hover'))
        || (bar && bar.matches(':hover'))
        || (bottom && bottom.matches(':hover'))
        || (video && video.paused);
      if (keep && inAnyFullscreen()) {
        fsChromeTimer = setTimeout(hideFsChrome, 1000);
        return;
      }
      wrap.classList.remove('controls-visible');
    }, 3000);
  }
  ['mousemove', 'pointermove', 'click', 'touchstart'].forEach(function (ev) {
    document.addEventListener(ev, function () {
      if (inAnyFullscreen()) showFsChrome();
    }, true);
  });
  document.addEventListener('keydown', function (e) {
    if (inAnyFullscreen() && e.key !== 'Escape') showFsChrome();
  }, true);
  document.addEventListener('fullscreenchange', function () {
    if (document.fullscreenElement) {
      // 万一 video 单独全屏（条在全屏元素外永远看不见），换容器全屏
      var wrap = document.querySelector('#playerWrap');
      var video = document.querySelector('#player');
      if (wrap && video && document.fullscreenElement === video) {
        wrap.requestFullscreen().then(showFsChrome).catch(function () {});
        return;
      }
      showFsChrome();
    } else if (!miniFs) {
      clearTimeout(fsChromeTimer);
      var w = document.querySelector('#playerWrap');
      if (w) w.classList.remove('controls-visible');
    }
  });
  // 小窗进/退全屏时同步显条（fullscreenMini 切换 miniFs 后调用）
  var origFullscreenMini = window.orange.fullscreenMini;
  window.orange.fullscreenMini = function () {
    return origFullscreenMini().then(function (r) {
      if (miniFs) showFsChrome();
      return r;
    });
  };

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
      if (winFs) return setWinFullscreen(false).then(function () {
        return origEnterMini(target);
      });
      return origEnterMini(target);
    };
    window.showView = function (name, opts) {
      opts = opts || {};
      var leaving = false;
      try {
        leaving = state.currentView === 'detail' && name !== 'detail'
          && !state.miniDesktop;
      } catch (e) {}
      if (leaving) {
        if (winFs) setWinFullscreen(false);
        stopPlaybackLeaving();
      }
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
