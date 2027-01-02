'use strict';
const $ = (s) => document.querySelector(s);
const state = {
  sites: [], siteKey: '', categories: [], categoryId: '',
  page: 1, pageCount: 0, favorites: [], history: [], configUrl: '', configHistory: [],
  detail: null, detailSiteKey: '', sourceIndex: 0, epIndex: -1, epRange: 0,
  heroItems: [], heroIndex: 0, heroShownIndex: -1, tmdbMode: true, tmdbCategory: 'movie', tmdbHotWords: [],
  playbackRate: Number(localStorage.getItem('orange-playback-rate')) || 1,
  lastHome: null, placeholderPics: [], homeTouched: false, currentView: 'home', miniPlayer: false,
  miniDesktop: false, miniWasPlaying: false, miniPosition: 0, currentStream: null, pendingStartAt: 0, playingTitle: '', playing: null,
};
let hls = null;
// 混合版：原版界面不动，播放器换原生 libmpv（状态同步回 #player）
if (window.OrangeMpv && window.__TAURI__) OrangeMpv.install($('#player'));
let flvPlayer = null;
// 分片在途跟踪：hls.startLoad() 不是无害的“踢一下”——它会先
// stopLoad() 中止正在下载的分片并重置加载器（hls.js 1.7.5 源码
// StreamController.startLoad→stopLoad→fragmentLoader.abort）。
// v1.0.10 看门狗在慢分片下载途中反复 startLoad，等于每 6/12 秒
// 把快下完的片掐掉从零重拉，真机播到一半卡住正在恢复。
// 以后只在没有分片在途时才 startLoad，慢片交给代理竞速拉完。
let hlsFragLoading = 0;
let hlsLastFragLoadedAt = 0;
function kickHlsLoad() {
  if (!hls || hlsFragLoading > 0) return false;
  try { hls.startLoad(); return true; } catch (_) { return false; }
}

function toast(msg, ms = 3200) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.add('hidden'), ms);
}
function setStatus(msg) { $('#status').textContent = msg || ''; }
function unwrap(r) {
  if (!r || !r.ok) throw new Error((r && r.error) || '出错了');
  return r.data;
}
function showView(name, opts = {}) {
  const leavingDetail = state.currentView === 'detail' && name !== 'detail';
  // 播放中离开播放页：主播放器直接缩成桌面小窗继续播（同一 video 不重拉流），
  // 另开浏览窗口承载目标页；本窗口停在播放页变小窗，不切视图。
  if (leavingDetail && !opts.noMini && !state.miniDesktop && hasPlayableVideo()) {
    enterMiniPlayer({ view: name, site: opts.site || '', q: opts.q || '' });
    return 'mini';
  }
  if (name !== 'home') stopHeroTimer();
  else startHeroTimer();
  for (const v of document.querySelectorAll('.view')) v.classList.add('hidden');
  $(`#view-${name}`).classList.remove('hidden');
  for (const n of document.querySelectorAll('.nav')) {
    n.classList.toggle('active', n.dataset.view === name
      || (name === 'detail' && n.dataset.view === 'home'));
  }
  state.currentView = name;
  return name;
}
// 播放页左上角「← 返回」：直接回主页停播，不出小窗（Gong 2026-12-26）。
// 先存进度/历史保续播记忆，停播停转码。顶部 首页/收藏/历史/设置、
// 搜索、换站离开播放页仍变小窗续播，不受影响。
function backToHomeStop() {
  saveProgress(true);
  attachSeq += 1; // 作废还没回来的换线/解析，别关了又自己播起来
  stopPlayer($('#player'));
  if (window.orange.stopTranscode) window.orange.stopTranscode().catch(() => {});
  state.playingTitle = '';
  state.currentStream = null;
  state.activePlayKey = '';
  state.epIndex = -1;
  showView('home', { noMini: true });
}

// 小窗续播（2026-12-26 Gong 选定「主播放器直接变小窗」）：离开播放页时
// 当前窗口直接缩小成桌面小窗，同一 video 继续播不断声不黑屏；另开浏览
// 窗口逛目标页。小窗左上返回恢复原窗口，右上最小化只收小窗自己、
// 关闭停播（浏览窗口保留）。不再用系统画中画，也不再新开小窗重拉流。
function hasPlayableVideo() {
  const video = $('#player');
  return state.epIndex >= 0 && !video.ended
    && Boolean(video.currentSrc || video.getAttribute('src') || hls || flvPlayer);
}
function movePlayerWrap(slot) {
  const video = $('#player');
  const wasPlaying = !video.paused && !video.ended;
  slot.appendChild($('#playerWrap'));
  // Chromium 挪动 video 节点可能暂停：原来在播就立刻续上，不重拉流
  if (wasPlaying && video.paused) video.play().catch(() => {});
}
async function enterMiniPlayer(target = { view: 'home' }) {
  if (state.miniDesktop || !hasPlayableVideo()) return false;
  hideFsPanel();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  state.miniPlayer = true;
  state.miniDesktop = true;
  state.miniWasPlaying = !$('#player').paused && !$('#player').ended;
  saveProgress(true);
  document.body.classList.add('desktop-mini');
  movePlayerWrap($('#miniPlayerSlot'));
  $('#player').controls = false; // 小窗用 B 站式自绘控制，藏原生条
  $('#miniPlayer').classList.remove('hidden');
  updateMiniControls();
  showMiniChrome();
  try {
    const ok = unwrap(await window.orange.becomeMini(target));
    if (!ok) throw new Error('become mini failed');
    return true;
  } catch (_) {
    // 变小窗失败：恢复播放页样子，播放不断
    exitMiniUi();
    showView(target.view || 'home', { noMini: true });
    return false;
  }
}
function exitMiniUi() {
  state.miniPlayer = false;
  state.miniDesktop = false;
  document.body.classList.remove('desktop-mini');
  movePlayerWrap($('#playerSlot'));
  $('#player').controls = false; // 原生 controls 已删，自绘底部条
  $('#miniPlayer').classList.add('hidden');
  $('#miniPlayer').classList.remove('mini-compact', 'show-chrome');
}
// 返回按钮：关浏览窗口，播放窗口恢复原大小/位置/最大化与播放页，继续播
async function returnToPlayback() {
  if (!state.miniDesktop) { showView('detail'); return; }
  saveProgress(true);
  exitMiniUi();
  showView('detail');
  window.scrollTo({ top: 0 });
  try { unwrap(await window.orange.returnFromMini()); } catch (_) {}
  const video = $('#player');
  if (!video.ended && video.paused && state.miniWasPlaying) video.play().catch(() => {});
}
// 关闭小窗：停播停转码后关掉本窗口，浏览窗口保留继续逛
async function closeMiniPlayer() {
  saveProgress(true);
  attachSeq += 1;
  stopPlayer($('#player'));
  if (window.orange.stopTranscode) window.orange.stopTranscode().catch(() => {});
  state.playingTitle = '';
  state.currentStream = null;
  state.activePlayKey = '';
  if (state.miniDesktop) {
    try { unwrap(await window.orange.closeMiniSelf()); } catch (_) {}
  } else {
    exitMiniUi();
  }
}
// 小窗最小化只最小化小窗自己进任务栏，与浏览窗口无关
function minimizeMiniPlayer() {
  if (window.orange.minimizeMini) window.orange.minimizeMini().catch(() => {});
}
// 浏览窗口点新集：主进程先停掉并关掉小窗，再在本窗口播，不双声
if (window.orange.onStopForClaim) {
  window.orange.onStopForClaim(async () => {
    saveProgress(true);
    attachSeq += 1;
    stopPlayer($('#player'));
    if (window.orange.stopTranscode) window.orange.stopTranscode().catch(() => {});
    state.currentStream = null;
    state.activePlayKey = '';
    try { unwrap(await window.orange.claimAck()); } catch (_) {}
  });
}
// 关主/浏览窗口 = 退出整个 App：主进程通知各窗口先存进度停播，再全关
if (window.orange.onPrepareQuit) {
  window.orange.onPrepareQuit(async () => {
    saveProgress(true);
    attachSeq += 1;
    stopPlayer($('#player'));
    if (window.orange.stopTranscode) window.orange.stopTranscode().catch(() => {});
    state.currentStream = null;
    try { unwrap(await window.orange.quitAck()); } catch (_) {}
  });
}
// 双窗口数据同步：另一窗口改了历史/收藏/配置，本窗口跟上，别拿旧数组覆盖
if (window.orange.onStoreChanged) {
  window.orange.onStoreChanged((patch) => {
    if (!patch) return;
    if (patch.history) {
      state.history = patch.history;
      if (state.currentView === 'history' && !state.miniDesktop) renderSaved('history');
    }
    if (patch.favorites) {
      state.favorites = patch.favorites;
      if (state.currentView === 'favorites' && !state.miniDesktop) renderSaved('favorites');
      updateFavBtn();
    }
    if (patch.configHistory) {
      state.configHistory = patch.configHistory;
      renderConfigHistory();
    }
    if (patch.configUrl && patch.configUrl !== state.configUrl && !state.miniDesktop) {
      $('#configInput').value = patch.configUrl;
    }
    if (patch.lastHome) state.lastHome = patch.lastHome;
    if (patch.placeholderPics) state.placeholderPics = patch.placeholderPics;
  });
}
// 主窗口最小化就正常进任务栏，不转小窗（Gong 2026-12-30 定版）；
// 小窗只由点顶部导航离开播放页触发
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// 记住上次停留的主页站源（含 TMDB），重开恢复，不再每次跳 TMDB。
// 带上配置地址：换了配置同名 key 不是同一个站，不误恢复。
function rememberHome(siteKey) {
  state.lastHome = { configUrl: state.configUrl || '', siteKey };
  window.orange.setStore({ lastHome: state.lastHome });
}

// 站名：写入历史/收藏时按 siteKey 查当前配置存下来，换配置后旧记录
// 还能看出是哪个站；查不到存空，渲染时再按 siteKey 回查兜底。
function siteNameForKey(siteKey) {
  const site = state.sites.find((x) => x.key === siteKey);
  return (site && site.name) || '';
}
function savedSiteName(item) {
  return (item && item.siteName) || siteNameForKey(item && item.siteKey);
}

// 历史/收藏只显示当前配置下的记录（Gong 2027-01-01 定版）：别的配置
// 的记录点进去站不在当前配置里、放不出来，干脆不显示；切回那个配置
// 它们还在，不删。地址先归一化：剥 gh-proxy 等镜像前缀、jsdelivr 形式
// 还原成 raw、去尾斜杠，同一配置填原地址/镜像地址都认。旧记录没存
// configUrl 的，按站还在不在当前配置里判断（在就能播、显示）。
function normalizeConfigUrl(url) {
  let u = String(url || '').trim();
  if (!u) return '';
  for (let i = 0; i < 3; i += 1) {
    const m = u.match(/^https?:\/\/(?:gh-proxy\.org|gh-proxy\.com|ghproxy\.net|mirror\.ghproxy\.com|gh\.nny\.de5\.net)\/(.+)$/i);
    if (!m) break;
    u = m[1];
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  }
  const jsd = u.match(/^https?:\/\/cdn\.jsdelivr\.net\/gh\/([^/]+)\/([^/@]+)@([^/]+)\/(.+)$/i);
  if (jsd) u = `https://raw.githubusercontent.com/${jsd[1]}/${jsd[2]}/${jsd[3]}/${jsd[4]}`;
  return u.replace(/\/+$/, '');
}
function savedInCurrentConfig(item) {
  if (!item) return false;
  const cur = normalizeConfigUrl(state.configUrl);
  const own = normalizeConfigUrl(item.configUrl);
  if (own) {
    if (own !== cur) return false;
  } else if (!cur) {
    return true; // 没配置、旧记录也没地址，无从判断先显示
  }
  // 站已不在当前配置（配置更新删站）点进去也放不出来，一并隐藏；
  // 站点列表还没加载完时不误藏
  if (state.sites.length && item.siteKey
    && !state.sites.some((x) => x.key === item.siteKey)) return false;
  return true;
}
function visibleSaved(list) {
  return (list || []).filter(savedInCurrentConfig);
}

function cardHtml(vod, siteName, index = 99) {
  const pic = vod.picProxy || vod.pic;
  // 首屏海报优先并行：前 24 张 eager（约首屏 3 行），前 12 张高优先；
  // 24 张之后 lazy+low，不跟首屏抢带宽，空闲预加载再补下一屏。
  // 代理失败再直连原图试一次，都失败才去掉露出占位
  const eager = index < 24;
  const priority = index < 12 ? 'high' : eager ? 'auto' : 'low';
  const fallback = vod.pic && vod.pic !== pic && /^https?:\/\//.test(vod.pic) ? vod.pic : '';
  return `<div class="card" data-id="${esc(vod.id)}" data-remark="${esc(vod.remark || '')}" data-score="${esc(vod.score || '')}">
    <div class="poster">${pic ? `<img loading="${eager ? 'eager' : 'lazy'}" decoding="async" fetchpriority="${priority}" src="${esc(pic)}" data-fallback="${esc(fallback)}" alt="">` : esc((vod.name || '橙').slice(0, 1))}
      ${vod.remark ? `<span class="remark">${esc(vod.remark)}</span>` : ''}</div>
    <div class="name" title="${esc(vod.name)}">${esc(vod.name)}</div>
    <div class="sub">${esc([siteName || [vod.year, vod.area, vod.typeName].filter(Boolean).join(' · '), vod.score ? `${vod.score}分` : ''].filter(Boolean).join(' · '))}</div>
  </div>`;
}
// 悬停预取详情：鼠标停在海报上就后台拉详情（主进程缓存），
// 点进去直接出线路选集，不用再等蜘蛛。停 150ms 才拉，划过不刷站。
const detailPrefetched = new Set();
function bindCardHover(el, siteKey, vod) {
  if (!siteKey || !vod || !vod.id) return;
  let timer = null;
  const start = () => {
    timer = setTimeout(() => {
      const key = `${siteKey}|${vod.id}`;
      if (detailPrefetched.has(key)) return;
      detailPrefetched.add(key);
      window.orange.detail(siteKey, vod.id).catch(() => detailPrefetched.delete(key));
    }, 150);
  };
  el.addEventListener('mouseenter', start);
  el.addEventListener('mouseleave', () => clearTimeout(timer));
}
// 长按海报搜索（Gong 2027-01-01）：长按 600ms 多站搜该片，
// 短按原行为不变；移动超 10px（滚动/拖动）取消，长按触发后
// 吞掉随后的 click，别又打开详情。历史选择模式下不触发。
function bindLongPressSearch(el, name, canFire) {
  if (!el || !name) return;
  let timer = null;
  let startX = 0; let startY = 0;
  const cancel = () => { clearTimeout(timer); timer = null; };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (canFire && !canFire()) return;
    startX = e.clientX; startY = e.clientY;
    cancel();
    timer = setTimeout(() => {
      timer = null;
      el.addEventListener('click', (ev) => {
        ev.preventDefault(); ev.stopPropagation();
      }, { capture: true, once: true });
      $('#searchInput').value = name;
      toast(`多站搜索：${name}`, 2000);
      doSearch();
    }, 600);
  });
  el.addEventListener('pointermove', (e) => {
    if (timer && (Math.abs(e.clientX - startX) > 10
      || Math.abs(e.clientY - startY) > 10)) cancel();
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) =>
    el.addEventListener(ev, cancel));
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
function bindCards(container, list, siteKey, siteName) {
  container.querySelectorAll('.card').forEach((el, i) => {
    el.addEventListener('click', () => openDetail(siteKey, list[i]));
    bindLongPressSearch(el, list[i] && list[i].name);
    bindCardHover(el, siteKey, list[i]);
    bindPosterFallback(el, list[i], siteKey);
  });
}
// 列表海报回退（与历史自愈共用 findBetterPoster）：代理图失败→直连原图→
// 原图重试一次（防瞬时网络/图床抽风）→详情/多站按片名找真海报→
// 片名首字干净占位。失败卡片重新进视口 30 秒后可再找一次，上限 2 次不刷站。
function bindPosterFallback(el, vod, siteKey, onFound, onBadDimension) {
  const poster = el.querySelector('.poster');
  if (!poster || !vod) return;
  let img = poster.querySelector('img');
  let attempts = 0;
  let lastTryAt = Date.now();
  const showPlaceholder = () => {
    if (img) { img.remove(); img = null; }
    if (!poster.querySelector('.poster-fallback')) {
      const sp = document.createElement('span');
      sp.className = 'poster-fallback';
      sp.textContent = (vod.name || '橙').slice(0, 1);
      poster.prepend(sp);
    }
  };
  const applyFound = (found) => {
    vod.pic = found.pic;
    vod.picProxy = found.picProxy || '';
    if (onFound) onFound(found);
    const fb = poster.querySelector('.poster-fallback');
    if (fb) fb.remove();
    if (!img) {
      img = document.createElement('img');
      img.alt = '';
      poster.prepend(img);
      bindImg();
    }
    img.style.visibility = '';
    img.dataset.stage = 'found';
    img.src = vod.picProxy || vod.pic;
  };
  const tryFind = () => {
    if (attempts >= 2) { showPlaceholder(); return; }
    attempts += 1;
    lastTryAt = Date.now();
    findBetterPoster({
      siteKey: siteKey || vod.siteKey || '', id: vod.id, name: vod.name, pic: vod.pic,
    }).then((found) => { if (found) applyFound(found); else showPlaceholder(); })
      .catch(() => showPlaceholder());
  };
  const retryOriginal = () => {
    const base = vod.picProxy || vod.pic;
    if (!img || !base || attempts >= 1) { tryFind(); return; }
    attempts += 1;
    lastTryAt = Date.now();
    img.dataset.stage = 'retry';
    img.src = base + (base.includes('?') ? '&' : '?') + 'r=' + Date.now();
  };
  function bindImg() {
    if (!img || img.dataset.posterBound) return;
    img.dataset.posterBound = '1';
    img.addEventListener('error', () => {
      if (img.dataset.fallback) {
        const fb = img.dataset.fallback;
        img.dataset.fallback = '';
        img.src = fb;
        return;
      }
      if (img.dataset.stage === 'found') { showPlaceholder(); return; }
      retryOriginal();
    });
    img.addEventListener('load', () => {
      if (isBadPosterImg(img) && img.dataset.stage !== 'found') {
        if (onBadDimension) onBadDimension();
        else tryFind();
      }
    });
  }
  bindImg();
  if (!vod.pic || isSuspiciousPic(vod.pic)) {
    // 历史条目交给详情校正队列统一处理，别两条路径重复找图
    if (!onBadDimension) {
      if (img) img.style.visibility = 'hidden';
      tryFind();
    }
  } else if (img && img.complete && img.naturalWidth && isBadPosterImg(img)) {
    if (onBadDimension) onBadDimension();
    else tryFind();
  }
  if ('IntersectionObserver' in window) {
    const ob = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !poster.querySelector('img')
        && attempts < 2 && Date.now() - lastTryAt > 30000) tryFind();
    }, { rootMargin: '200px' });
    ob.observe(el);
  }
}

// ---------- 配置与站点 ----------
function applyConfigData(data, url) {
  const configChanged = normalizeConfigUrl(state.configUrl) !== normalizeConfigUrl(url);
  state.sites = data.sites;
  state.configUrl = url;
  if (data.configHistory) { state.configHistory = data.configHistory; renderConfigHistory(); }
  $('#configInput').value = url;
  const unsupportedCount = data.sites.filter((s) => s.unsupported).length;
  $('#configInfo').textContent = `共 ${data.totalSites} 个站，显示 ${data.sites.length} 个`
    + (data.jarHidden ? `，加固 jar 站屏蔽 ${data.jarHidden} 个（电脑不支持）` : '')
    + (data.magnetHidden ? `，磁力站屏蔽 ${data.magnetHidden} 个` : '')
    + (data.adultHidden ? `，18+站屏蔽 ${data.adultHidden} 个` : '')
    + (unsupportedCount ? `；不支持的站 ${unsupportedCount} 个（标灰）` : '');
  const select = $('#siteSelect');
  select.innerHTML = '<option value="__tmdb__">TMDB推荐</option>' + data.sites.map((s) =>
    `<option value="${esc(s.key)}" ${s.unsupported ? 'disabled' : ''}>${esc(s.name)}${s.unsupported ? '（不支持）' : ''}</option>`).join('');
  if (state.tmdbMode) select.value = '__tmdb__';
  else if (data.sites.some((s) => s.key === state.siteKey)) select.value = state.siteKey;
  syncSiteSelectLabel();
  // 换了配置：历史/收藏只显示新配置下的记录，旧勾选作废，正在看就刷新
  if (configChanged) exitHistorySelectMode();
  if (state.currentView === 'history' && !historySelectMode) renderSaved('history');
  if (state.currentView === 'favorites') renderSaved('favorites');
  updateFavBtn();
  updateDetailSource(); // 站点列表刷新（jar 探针等）后来源行站名跟上
  if (data.notice) toast(data.notice, 4000);
  return data.sites.find((s) => s.indexs === 1 && !s.unsupported)
    || data.sites.find((s) => !s.unsupported);
}

async function loadConfig(url, keepHome = false, restoreSiteKey = '') {
  setStatus('正在加载配置…');
  try {
    const data = unwrap(await window.orange.loadConfig(url));
    const first = applyConfigData(data, url);
    if (!first) {
      setStatus('');
      if (!keepHome) {
        $('#homeEmpty').textContent = '这个配置没有电脑版能开的站（加固 jar/磁力站已屏蔽），换个普通 jar/JS/CMS/T4 源多的配置试试';
        $('#homeEmpty').classList.remove('hidden');
      }
      return;
    }
    if (keepHome) {
      setStatus('');
      // 启动恢复上次站源：配置加载完直接进那个站（用户已手动切过就不抢）；
      // 上次站已不存在/不支持（换配置后）才停 TMDB推荐，不乱跳第一个站
      if (restoreSiteKey && !state.homeTouched) {
        const target = data.sites.find((s) => s.key === restoreSiteKey && !s.unsupported);
        if (target) await openSite(target.key);
        else { $('#siteSelect').value = '__tmdb__'; syncSiteSelectLabel(); }
      }
      return;
    }
    $('#siteSelect').value = first.key;
    await openSite(first.key);
  } catch (e) {
    setStatus('');
    toast(`配置加载失败：${e.message}`, 5000);
    if (!keepHome) showView('settings');
  }
}

// jar 加固后台探针完成：刷新站点列表，不打断当前浏览；
// 当前站被屏蔽才切到第一个可用站
if (window.orange.onConfigUpdated) {
  window.orange.onConfigUpdated((data) => {
    if (!data || data.configUrl !== state.configUrl) return;
    const currentKey = state.siteKey;
    const first = applyConfigData(data, state.configUrl);
    const current = data.sites.find((s) => s.key === currentKey && !s.unsupported);
    if (state.tmdbMode) {
      $('#siteSelect').value = '__tmdb__';
    } else if (current) {
      $('#siteSelect').value = currentKey;
    } else if (first) {
      $('#siteSelect').value = first.key;
      openSite(first.key);
    }
    syncSiteSelectLabel();
  });
}

// TMDB 热门推荐主页：不用配置也有推荐；点海报有配置就多站搜索播放
async function openTmdb(categoryId, remember = true) {
  resetLoadMore();
  state.tmdbMode = true;
  if (remember) rememberHome('__tmdb__');
  state.tmdbCategory = categoryId || state.tmdbCategory || 'movie';
  state.categoryId = state.tmdbCategory;
  state.page = 1;
  showView('home');
  $('#siteSelect').value = '__tmdb__';
  syncSiteSelectLabel();
  $('#grid').innerHTML = '';
  state.heroItems = [];
  $('#hero').classList.add('hidden');
  $('#homeSectionHead').classList.add('hidden');
  $('#homeEmpty').classList.add('hidden');
  setStatus('正在加载 TMDB 推荐…');
  const categoryAtStart = state.tmdbCategory;
  try {
    const data = unwrap(await window.orange.tmdbHome(state.tmdbCategory));
    // 启动占位竞态：TMDB 还没回来用户/恢复逻辑已切到站源，
    // 这份旧结果别盖掉站首页（重启后看起来像跳回 TMDB 的一因）
    if (!state.tmdbMode || state.tmdbCategory !== categoryAtStart) return;
    // 热门片名留一份给搜索面板当热词，不另接外部接口
    state.tmdbHotWords = SearchHistory.hotWords(data.list);
    state.categories = data.categories;
    renderCategories();
    renderGrid(data.list, false);
    setStatus('');
    if (!data.list.length) {
      $('#homeEmpty').textContent = 'TMDB 推荐暂时没内容，稍后再试';
      $('#homeEmpty').classList.remove('hidden');
    }
  } catch (e) {
    if (!state.tmdbMode || state.tmdbCategory !== categoryAtStart) return;
    hotWordsAttemptAt = Date.now(); // 刚抓失败，搜索面板别立刻重试
    setStatus('');
    $('#homeEmpty').textContent = `TMDB 推荐加载失败：${e.message}。填了配置也能从右上角切站点看`;
    $('#homeEmpty').classList.remove('hidden');
  }
}
function openTmdbCard(vod) {
  if (!state.sites.length) {
    toast('先在设置里填配置，点海报就能多站搜索播放', 4500);
    showView('settings');
    return;
  }
  $('#searchInput').value = vod.name;
  doSearch();
}

async function openSite(key, remember = true) {
  if (key === '__tmdb__') { await openTmdb(state.tmdbCategory, remember); return; }
  resetLoadMore();
  state.tmdbMode = false;
  state.siteKey = key;
  // 站源框标签必须跟当前站同步：启动恢复上次站时框里还写着
  // 「TMDB推荐」就是这里漏了（自定义下拉标签不随 select.value 变，
  // 2026-12-26 真机反馈重启后都是 TMDB 源）
  const select = $('#siteSelect');
  if ([...select.options].some((o) => o.value === key)) select.value = key;
  syncSiteSelectLabel();
  if (remember) rememberHome(key);
  state.categoryId = '';
  state.page = 1;
  if (showView('home', { site: key }) === 'mini') return; // 浏览窗口打开该站
  $('#grid').innerHTML = '';
  state.heroItems = [];
  $('#hero').classList.add('hidden');
  $('#homeSectionHead').classList.add('hidden');
  $('#homeEmpty').classList.add('hidden');
  setStatus('正在加载站点…');
  try {
    const data = unwrap(await window.orange.home(key));
    if (key !== state.siteKey) return;
    state.categories = data.categories;
    renderCategories();
    // 首页没推荐列表只有分类（肥猫潮流/玩偶夸克等 jar 站常见）：
    // 自动进分类出列表，不留空白等用户点导航。第一个分类临时回空/
    // 报错就顺着往后试几个（静默试，成功哪个停哪个），全空才提示。
    if (!data.list.length && data.categories.length) {
      for (const cat of data.categories.slice(0, 6)) {
        if (key !== state.siteKey) return;
        if (await openCategory(cat.id, true)) return;
      }
      if (key !== state.siteKey) return;
      setStatus('');
      $('#homeEmpty').textContent = '这个站首页暂时没内容，点上面的分类或换个站试试';
      $('#homeEmpty').classList.remove('hidden');
      return;
    }
    renderGrid(data.list, false);
    setStatus('');
    if (!data.list.length && !data.categories.length) {
      $('#homeEmpty').textContent = '这个站首页没内容，换个站试试';
      $('#homeEmpty').classList.remove('hidden');
    }
  } catch (e) {
    setStatus('');
    $('#homeEmpty').textContent = `加载失败：${e.message}`;
    $('#homeEmpty').classList.remove('hidden');
  }
}

function renderCategories() {
  const box = $('#categories');
  box.innerHTML = state.categories.map((c) =>
    `<button class="chip ${c.id === state.categoryId ? 'active' : ''}" data-id="${esc(c.id)}">${esc(c.name)}</button>`).join('');
  box.querySelectorAll('.chip').forEach((el) => {
    el.addEventListener('click', () => (state.tmdbMode ? openTmdb(el.dataset.id) : openCategory(el.dataset.id)));
  });
}

async function openCategory(tid, quiet = false) {
  resetLoadMore();
  const siteKey = state.siteKey;
  state.categoryId = tid;
  state.page = 1;
  renderCategories();
  $('#grid').innerHTML = '';
  $('#homeEmpty').classList.add('hidden');
  setStatus('正在加载…');
  try {
    const data = unwrap(await window.orange.category(siteKey, tid, 1));
    if (siteKey !== state.siteKey || tid !== state.categoryId) return false;
    state.pageCount = data.pageCount || 0;
    renderGrid(data.list, false);
    updateLoadMore(data.list.length);
    setStatus('');
    return data.list.length > 0;
  } catch (e) {
    if (siteKey !== state.siteKey || tid !== state.categoryId) return false;
    setStatus('');
    if (!quiet) toast(`加载失败：${e.message}`);
    return false;
  }
}

// ---------- 首页横幅主推 ----------
// 取当前列表前 5 部有海报的轮播（大厂式主推横幅），海报墙去掉这几部
// 不重复出现；列表太短（<10 部）不做横幅，全部进海报墙。
let heroTimer = null;
let heroRenderToken = 0;
const heroPreloads = new Map();
function heroBackdropUrl(vod) {
  return vod.picSlideProxy || vod.picSlide || vod.picHeroProxy || vod.picProxy || vod.pic || '';
}
function heroPosterUrl(vod) {
  return vod.picHeroProxy || vod.picProxy || vod.pic || '';
}
function preloadHeroImage(url) {
  if (!url) return Promise.resolve(false);
  if (!heroPreloads.has(url)) {
    // 预载记录限量：切站多了旧横幅图别一直钉在内存里
    while (heroPreloads.size >= 20) heroPreloads.delete(heroPreloads.keys().next().value);
    heroPreloads.set(url, new Promise((resolve) => {
      const pre = new Image();
      pre.onload = () => resolve(true);
      pre.onerror = () => resolve(false);
      pre.src = url;
    }));
  }
  return heroPreloads.get(url);
}
function setupHero(list) {
  // 同一张占位图重复的只取一部（实测横幅全是同一张兔子海报、标题在换）：
  // 按原始海报地址去重，从列表里往后补够 5 部不同图的。
  const seenPic = new Set();
  const items = [];
  for (const v of list) {
    const key = String(v.picSlide || v.pic || '').trim();
    if (!key || seenPic.has(key)) continue;
    seenPic.add(key);
    items.push(v);
    if (items.length >= 5) break;
  }
  const hero = $('#hero');
  if (list.length < 10 || items.length < 3) {
    state.heroItems = [];
    hero.classList.add('hidden');
    stopHeroTimer();
    return list;
  }
  state.heroItems = items;
  state.heroIndex = 0;
  state.heroShownIndex = -1;
  // 5 张横幅图全部预载，轮播时图已就绪，不再标题换了图还停在上一张
  items.forEach((v) => { preloadHeroImage(heroBackdropUrl(v)); preloadHeroImage(heroPosterUrl(v)); });
  renderHero();
  startHeroTimer();
  const heroSet = new Set(items);
  return list.filter((v) => !heroSet.has(v));
}
function renderHero() {
  const index = state.heroIndex;
  const vod = state.heroItems[index];
  if (!vod) return;
  const token = ++heroRenderToken;
  const backdrop = heroBackdropUrl(vod);
  const apply = () => {
    if (token !== heroRenderToken) return;
    state.heroShownIndex = index;
    const hero = $('#hero');
    const img = $('#heroImg');
    const poster = $('#heroPoster');
    // 竖版海报只有几百像素宽，硬拉满 1400px 横幅必然糊（Gong 实测）。
    // 有横版轮播图（vod_pic_slide）才全幅清晰展示；没有就模糊背景 +
    // 右侧原比例清晰竖海报，绝不把竖图拉宽冒充大图。
    const slide = vod.picSlideProxy || vod.picSlide || '';
    const pic = heroPosterUrl(vod);
    const setMode = (slideMode) => {
      hero.classList.toggle('hero-slide', slideMode);
      hero.classList.toggle('hero-poster-mode', !slideMode);
    };
    setMode(Boolean(slide));
    img.onload = () => {
      // 没标横版图但海报本身是高清横图时，也全幅清晰展示
      if (!slide && img.naturalWidth >= 900 && img.naturalWidth >= img.naturalHeight * 1.4) {
        setMode(true);
      }
    };
    img.onerror = () => {
      if (slide && pic && img.src !== pic) { setMode(false); img.src = pic; }
      else if (vod.pic && img.src !== vod.pic) img.src = vod.pic;
    };
    if (backdrop && img.src !== backdrop) img.src = backdrop;
    poster.onerror = () => {
      if (vod.pic && poster.src !== vod.pic) poster.src = vod.pic;
    };
    if (pic && poster.src !== pic) poster.src = pic;
    // 标题和图在同一帧一起换，绝不出现标题是新片、图还是上一张
    $('#heroName').textContent = vod.name || '';
    $('#heroMeta').textContent = [vod.remark, vod.year, vod.area, vod.typeName,
      vod.score && `评分 ${vod.score}`].filter(Boolean).join(' · ');
    $('#heroDots').innerHTML = state.heroItems.map((_, i) =>
      `<button class="hero-dot ${i === index ? 'active' : ''}" data-i="${i}" aria-label="第 ${i + 1} 部"></button>`).join('');
    hero.classList.remove('hidden');
  };
  // 图没就绪先不换标题（旧图旧标题一起停留），就绪或等满 4.5 秒再一起换
  Promise.race([
    preloadHeroImage(backdrop),
    new Promise((r) => setTimeout(r, 4500)),
  ]).then(apply);
}
function heroStep(delta) {
  if (!state.heroItems.length) return;
  state.heroIndex = (state.heroIndex + delta + state.heroItems.length) % state.heroItems.length;
  renderHero();
}
function startHeroTimer() {
  stopHeroTimer();
  if (state.heroItems.length < 2) return;
  if ($('#view-home').classList.contains('hidden')) return;
  heroTimer = setInterval(() => heroStep(1), 5000);
}
function stopHeroTimer() {
  if (heroTimer) { clearInterval(heroTimer); heroTimer = null; }
}

let gridRenderToken = 0;
function renderGrid(list, append) {
  const grid = $('#grid');
  const token = ++gridRenderToken;
  if (!append) {
    grid.innerHTML = '';
    gridSeenIds.clear();
    list.forEach((v) => gridSeenIds.add(String(v.id)));
    list = setupHero(list);
    const cat = state.categories.find((c) => c.id === state.categoryId);
    $('#homeSectionTitle').textContent = cat ? cat.name : '正在热播';
    $('#homeSectionCount').textContent = list.length ? `${list.length} 部${state.tmdbMode ? ' · TMDB' : ''}` : '';
    $('#homeSectionHead').classList.toggle('hidden', !list.length);
  }
  // 分批渲染：一次塞几十上百张卡（含海报解码）会卡住滚动和点击，
  // 先出第一批，后面的帧间隙补齐。
  // 海报优先级按全列表位置算：翻页 append 时序号接着上一页，
  // 不再每页前 24 张都 eager 抢首屏/当前屏带宽。
  const baseIndex = append ? grid.children.length : 0;
  const BATCH = 24;
  let i = 0;
  const step = () => {
    if (token !== gridRenderToken) return;
    const slice = list.slice(i, i + BATCH);
    const start = grid.children.length;
    grid.insertAdjacentHTML('beforeend', slice.map((v, j) => cardHtml(v, '', baseIndex + i + j)).join(''));
    [...grid.children].slice(start).forEach((el, j) => {
      el.addEventListener('click', () => (state.tmdbMode ? openTmdbCard(slice[j]) : openDetail(state.siteKey, slice[j])));
      bindLongPressSearch(el, slice[j] && slice[j].name);
      if (!state.tmdbMode) bindCardHover(el, state.siteKey, slice[j]);
      bindPosterFallback(el, slice[j], state.tmdbMode ? '' : state.siteKey);
    });
    i += BATCH;
    if (i < list.length) requestAnimationFrame(step);
  };
  step();
  schedulePosterPreload(list, baseIndex, token);
  if (!append) updateLoadMore(0);
}
// 空闲预加载下一屏海报：首屏 eager 出完后浏览器空闲时，6 并发把
// 24~72 位的海报先拉进代理/落盘缓存，往下滚直接命中秒出；
// 不在首屏加载期抢带宽，切站/换分类（token 变）立即停。
const posterPreloaded = new Set();
function schedulePosterPreload(list, baseIndex, token) {
  const urls = list
    .map((v, j) => ({ url: v.picProxy || v.pic || '', index: baseIndex + j }))
    .filter((x) => x.url && x.index >= 24 && x.index < 72 && !posterPreloaded.has(x.url))
    .map((x) => x.url);
  if (!urls.length) return;
  const run = () => {
    if (token !== gridRenderToken || document.hidden) return;
    let i = 0;
    const worker = () => {
      if (token !== gridRenderToken || i >= urls.length) return;
      const url = urls[i++];
      posterPreloaded.add(url);
      const img = new Image();
      img.decoding = 'async';
      img.onload = img.onerror = worker;
      img.src = url;
    };
    for (let k = 0; k < 6; k++) worker();
  };
  if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 1500 });
  else setTimeout(run, 800);
}
let loadingMore = false;
let loadMoreAutoBlocked = false;
let loadMoreGen = 0;
const gridSeenIds = new Set();
// 切站/切分类重置分页状态：旧请求回来时靠代次号丢弃，loadingMore
// 不再泄漏卡死「正在加载…」（2026-12-30 Gong 首页一直转）
function resetLoadMore() {
  loadMoreGen += 1;
  loadingMore = false;
  loadMoreAutoBlocked = false;
  state.pageCount = 0;
  gridSeenIds.clear();
}
function updateLoadMore(lastCount) {
  state.hasMore = Boolean(state.categoryId)
    && (state.pageCount ? state.page < state.pageCount : lastCount >= 20);
  const btn = $('#loadMore');
  btn.classList.toggle('hidden', !state.hasMore);
  btn.textContent = loadingMore ? '正在加载…' : (loadMoreAutoBlocked ? '加载失败，点这里重试' : '加载更多');
}
// 下滑自动加载更多（Gong：不用点）：哨兵进视口前 1200px 就预加载下一页，
// 加载中不重复触发；失败停自动触发、留按钮手动重试，不无限重试刷站。
async function loadNextPage() {
  if (loadingMore || !state.hasMore || state.tmdbMode) return;
  const gen = loadMoreGen;
  loadingMore = true;
  loadMoreAutoBlocked = false;
  updateLoadMore(20);
  const siteKey = state.siteKey;
  const categoryId = state.categoryId;
  state.page += 1;
  try {
    const data = unwrap(await window.orange.category(siteKey, categoryId, state.page));
    if (gen !== loadMoreGen) return;
    if (data.pageCount) state.pageCount = data.pageCount;
    // 站方忽略 pg 每页回同样列表时去重，全重复视为到底不再连拉
    const fresh = data.list.filter((v) => !gridSeenIds.has(String(v.id)));
    fresh.forEach((v) => gridSeenIds.add(String(v.id)));
    if (!fresh.length) state.pageCount = state.page - 1;
    renderGrid(fresh, true);
    updateLoadMore(fresh.length);
    // 不再成功后链式 maybeAutoLoadMore：没滚动就连拉好几页串行等慢站，
    // 底部一直「正在加载…」。滚动/IO 触发接力即可。
  } catch (e) {
    if (gen !== loadMoreGen) return;
    state.page -= 1;
    loadMoreAutoBlocked = true;
    updateLoadMore(20);
    toast(`加载失败：${e.message}`);
  } finally {
    if (gen === loadMoreGen) { loadingMore = false; updateLoadMore(20); }
  }
}
function maybeAutoLoadMore() {
  if (!state.hasMore || loadingMore || loadMoreAutoBlocked) return;
  const btn = $('#loadMore');
  if (btn.classList.contains('hidden')) return;
  if ($('#view-home').classList.contains('hidden')) return;
  const rect = btn.getBoundingClientRect();
  if (rect.top < window.innerHeight + 600) loadNextPage();
}
if ('IntersectionObserver' in window) {
  new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) maybeAutoLoadMore();
  }, { rootMargin: '600px 0px' }).observe($('#loadMore'));
}
window.addEventListener('scroll', maybeAutoLoadMore, { passive: true });

// ---------- 详情与播放 ----------
function setDetailBackdrop(vod) {
  const pic = vod && (vod.picProxy || vod.pic);
  const box = $('#detailBackdrop');
  if (!pic) { box.classList.add('hidden'); return; }
  const img = $('#detailBackdropImg');
  img.onerror = () => {
    if (vod.pic && img.src !== vod.pic) img.src = vod.pic;
    else box.classList.add('hidden');
  };
  img.src = pic;
  box.classList.remove('hidden');
}

// 播放倍速：0.75/1/1.25/1.5/2，记住选择，切集换线自动带上
function applyPlaybackRate() {
  const video = $('#player');
  video.playbackRate = state.playbackRate;
  document.querySelectorAll('#speedBar button').forEach((el) =>
    el.classList.toggle('active', Number(el.dataset.rate) === state.playbackRate));
}
function setPlaybackRate(rate) {
  state.playbackRate = rate;
  localStorage.setItem('orange-playback-rate', String(rate));
  applyPlaybackRate();
}

// 视频分辨率：倍速条左侧显示实际解码尺寸（1080p · 1920×1080），
// HLS 自适应切档/切集换线后 video 的 resize 事件会带新尺寸跟上。
function updateVideoResolution() {
  const video = $('#player');
  const el = $('#videoResolution');
  if (!video || !el) return;
  const text = VideoResolution.formatResolution(video.videoWidth, video.videoHeight);
  el.textContent = text;
  el.classList.toggle('hidden', !text);
}
function clearVideoResolution() {
  const el = $('#videoResolution');
  if (!el) return;
  el.textContent = '';
  el.classList.add('hidden');
}

// 播放来源：右侧面板/全屏选集面板顶部一行「来源：站名 · 线路名」，
// 切线路、自动换线、换站打开详情都自动更新（Gong 2026-12-30 真机反馈
// 播放界面看不出当前来源）。站名按 detailSiteKey 查站点列表，详情还没
// 加载完先只显示站名，线路出来再补上。
function updateDetailSource() {
  const site = state.sites.find((s) => s.key === state.detailSiteKey);
  const siteName = (site && site.name) || (state.detail && state.detail.siteName) || '';
  const sourceName = state.detail?.playSources?.[state.sourceIndex]?.name || '';
  const text = [siteName, sourceName].filter(Boolean).join(' · ');
  document.querySelectorAll('.detail-source').forEach((el) => {
    el.textContent = text ? `来源：${text}` : '';
    el.title = text;
    el.classList.toggle('hidden', !text);
  });
}

async function openDetail(siteKey, vodSummary) {
  showView('detail');
  state.detailSiteKey = siteKey;
  state.detail = null;
  state.sourceIndex = 0;
  updateDetailSource();
  state.epIndex = -1;
  updatePrevNextButtons();
  state.epRange = 0;
  $('#detailName').textContent = vodSummary.name || '';
  setDetailBackdrop(vodSummary);
  applyPlaybackRate();
  $('#detailMeta').textContent = '正在加载详情…';
  $('#detailContent').textContent = '';
  $('#sources').innerHTML = '';
  $('#epRanges').innerHTML = '';
  $('#episodes').innerHTML = '';
  $('#fsSources').innerHTML = '';
  $('#fsEpRanges').innerHTML = '';
  $('#fsEpisodes').innerHTML = '';
  hideFsPanel();
  saveProgress(true);
  stopPlayer($('#player'));
  $('#playerHint').textContent = '点右侧选集开始播放';
  $('#playerHint').classList.remove('hidden');
  try {
    const vod = unwrap(await window.orange.detail(siteKey, vodSummary.id));
    if (!vod) throw new Error('详情为空');
    state.detail = { ...vod, siteKey };
    // 详情 pic 是站方占位图标（如大「18」）或为空、列表海报是真图时，
    // 用列表海报，别把坏图写进历史/收藏
    if ((!vod.pic || isSuspiciousPic(vod.pic)) && vodSummary.pic && !isSuspiciousPic(vodSummary.pic)) {
      state.detail.pic = vodSummary.pic;
      state.detail.picProxy = vodSummary.picProxy || '';
    }
    // 详情海报写回历史/收藏：列表给的大「18」占位图点进来就被真海报替换
    updateSavedPosterFromDetail(siteKey, state.detail);
    setDetailBackdrop(state.detail);
    $('#detailName').textContent = vod.name;
    refreshSkipLabels();
    $('#detailMeta').textContent = [vod.year, vod.area, vod.typeName,
      vod.score && `评分 ${vod.score}`, vod.actor && `主演 ${vod.actor}`]
      .filter(Boolean).join(' · ');
    $('#detailContent').textContent = vod.content || '';
    renderSources();
    updateFavBtn();
    const target = resumeTarget(state.detail);
    if (vod.playSources[target.sourceIndex]?.episodes[target.epIndex]) {
      if (target.startAt > 0) {
        toast(`已续播到 ${Math.floor(target.startAt / 60)}:${String(Math.floor(target.startAt % 60)).padStart(2, '0')}`);
      }
      playEpisode(target.sourceIndex, target.epIndex, new Set(), target.startAt);
    }
  } catch (e) {
    $('#detailMeta').textContent = `详情加载失败：${e.message}`;
  }
}

function renderSources() {
  const vod = state.detail;
  updateDetailSource(); // 切线路/自动换线都走这里，来源行跟着更新
  const html = vod.playSources.map((s, i) =>
    `<button class="chip ${i === state.sourceIndex ? 'active' : ''}" data-i="${i}">${esc(s.name)}</button>`).join('');
  // 右侧面板与全屏选集面板共用同一份线路渲染，两边永远一致
  [$('#sources'), $('#fsSources')].forEach((box) => {
    box.innerHTML = html;
    box.querySelectorAll('.chip').forEach((el) => {
      el.addEventListener('click', () => {
        state.sourceIndex = Number(el.dataset.i);
        renderSources();
      });
    });
  });
  // 切线路后区间重置到当前集所在区间（没在播/集号越界则第一区间）
  const eps = vod.playSources[state.sourceIndex]?.episodes || [];
  state.epRange = EpisodeRanges.rangeIndexForEpisode(state.epIndex, eps.length);
  renderEpisodes();
}

// 选集区间：每 20 集一个区间（1-20、21-40…），点区间只显示该区间；
// 集数 ≤20 不显示区间行。区间和选集点击都用委托。
// 顶部条上一集/下一集禁用态：没在播/第一集上一集禁用，最后一集下一集禁用
function updatePrevNextButtons() {
  const eps = state.detail?.playSources[state.sourceIndex]?.episodes || [];
  const prev = $('#prevEpBtn'); const next = $('#nextEpBtn');
  if (!prev || !next) return;
  prev.disabled = state.epIndex <= 0;
  next.disabled = state.epIndex < 0 || state.epIndex >= eps.length - 1;
}
function renderEpisodes() {
  updatePrevNextButtons();
  const vod = state.detail;
  const eps = vod?.playSources[state.sourceIndex]?.episodes || [];
  const rangeBoxes = [$('#epRanges'), $('#fsEpRanges')];
  const epBoxes = [$('#episodes'), $('#fsEpisodes')];
  if (!eps.length) {
    rangeBoxes.forEach((b) => { b.innerHTML = ''; });
    epBoxes.forEach((b) => { b.innerHTML = '<div class="meta">没有播放线路</div>'; });
    return;
  }
  const { ranges, range, items } = EpisodeRanges.rangeSlice(eps, state.epRange);
  state.epRange = range.index;
  const rangeHtml = ranges.length > 1
    ? ranges.map((r) =>
      `<button class="chip ep-range ${r.index === range.index ? 'active' : ''}" data-r="${r.index}">${r.label}</button>`).join('')
    : '';
  const epHtml = items.map(({ index, ep }) =>
    `<button class="ep ${index === state.epIndex ? 'active' : ''}" data-i="${index}" title="${esc(ep.name)}">${esc(ep.name)}</button>`).join('');
  rangeBoxes.forEach((b) => { b.innerHTML = rangeHtml; });
  epBoxes.forEach((b) => { b.innerHTML = epHtml; });
}

function stopPlayer(video) {
  wantPlaying = false;
  if (window.OrangeMpv) OrangeMpv.stop();
  clearVideoResolution();
  if (hls) { hls.destroy(); hls = null; }
  hlsFragLoading = 0;
  if (flvPlayer) { try { flvPlayer.destroy(); } catch (_) {} flvPlayer = null; }
  video.pause();
  video.removeAttribute('src');
  video.load();
}

const scriptCache = {};
function loadScriptOnce(src) {
  if (!scriptCache[src]) {
    scriptCache[src] = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.onload = resolve;
      el.onerror = () => { delete scriptCache[src]; reject(new Error('播放器组件加载失败')); };
      document.head.appendChild(el);
    });
  }
  return scriptCache[src];
}
// 空闲预载 hls 组件（本地文件），第一次点播不用等组件加载
if (window.requestIdleCallback) {
  requestIdleCallback(() => loadScriptOnce('vendor/hls.min.js').catch(() => {}), { timeout: 5000 });
} else {
  setTimeout(() => loadScriptOnce('vendor/hls.min.js').catch(() => {}), 3000);
}
let attachSeq = 0;
function tryPlay(video) {
  wantPlaying = true;
  const wasMuted = video.muted;
  const p = video.play();
  if (!p || !p.catch) return;
  p.catch(() => {
    if (!video.paused) return;
    video.muted = true;
    video.play().then(() => {
      if (wasMuted || video.volume === 0) return;
      // 出画后恢复声音；若恢复声音被策略暂停，退回静音播，
      // 下一次任意点击/按键再恢复，绝不卡在「点一下才播」
      setTimeout(() => {
        video.muted = false;
        setTimeout(() => {
          if (video.paused && !video.ended) {
            video.muted = true;
            video.play().catch(() => {});
            const unmute = () => { video.muted = false; };
            addEventListener('pointerdown', unmute, { once: true });
            addEventListener('keydown', unmute, { once: true });
          }
        }, 400);
      }, 600);
    }).catch(() => {});
  });
}
/**
 * 挂播放器并等真正出画：resolve({ok:true}) 已播放且有画面，
 * resolve({ok:false, reason}) 失败；reason 分 timeout（网络连不上/
 * 太慢）/ error（报错）/ black（有时间没画面，多半编码不支持），
 * 调用方据此换线并给对的提示，别把联通慢线路说成编码问题。
 * 参考猫窝电脑版公开行为：点开就播、卡了自动换线——所以这里必须
 * 能判定成功失败，调用方才能自动换线路/频道，旧版挂上就不管，
 * 直播第一条地址坏了永远黑屏、点播黑屏有时间也不知道换线。
 */
async function attachPlayer(video, url, kind, isLive = false, triedFallback = false, triedTranscode = false, startAt = 0) {
  const seq = ++attachSeq;
  if (startAt > 0) state.pendingStartAt = startAt;
  stopPlayer(video);
  video.playbackRate = state.playbackRate;
  if (window.OrangeMpv && window.__TAURI__) {
    // mpv 直连优先（原生版不卡的路径）：有 rawUrl+headers 时绕开本地
    // 代理分片转发；无 headers 时走代理清单（保留去广/防盗链处理）。
    const data = window.__mpvPlayData || {};
    const headers = data.headers || {};
    const direct = data.rawUrl && /^https?:/i.test(data.rawUrl)
      && Object.keys(headers).length > 0 && !url.includes('/proxy?');
    const playUrl = direct ? data.rawUrl : url;
    try {
      await OrangeMpv.load(playUrl, direct ? headers : {}, startAt);
    } catch (e) {
      return { ok: false, reason: 'error' };
    }
    if (seq !== attachSeq) return { ok: false, reason: 'error' };
    const r = await OrangeMpv.waitPlaying(35000);
    if (r.ok && !isLive) state.currentStream = { url, kind };
    return r;
  }
  // hls/flv 组件（合计约 770KB）首屏不加载，第一次播放时才拉，启动先出界面
  try {
    if (kind === 'hls' && !window.Hls) await loadScriptOnce('vendor/hls.min.js');
    if (kind === 'flv' && !window.flvjs) await loadScriptOnce('vendor/flv.min.js');
  } catch (e) { toast(e.message); return { ok: false, reason: 'error' }; }
  if (seq !== attachSeq) return { ok: false, reason: 'error' }; // 已切到别的集/频道，旧的作废

  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok, reason = 'error') => {
      if (settled) return;
      settled = true;
      if (ok && !isLive) state.currentStream = { url, kind };
      clearTimeout(timer);
      clearInterval(blackCheck);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('loadeddata', onPlaying);
      video.removeEventListener('canplay', onPlaying);
      resolve({ ok, reason: ok ? '' : reason });
    };
    const fail = (reason = 'error') => {
      if (settled) return; // 已出画成功：后面卡顿靠 hls 恢复，别再重复转码/换类型重挂
      if (video.videoWidth > 0 && !video.paused) { finish(true); return; }
      if (seq !== attachSeq) { finish(false); return; }
      const settleTo = (promise) => {
        // 兜底结果就是本次结果，调用方别误判失败去换线抢播
        settled = true;
        clearTimeout(timer);
        clearInterval(blackCheck);
        video.removeEventListener('playing', onPlaying);
        video.removeEventListener('loadeddata', onPlaying);
        video.removeEventListener('canplay', onPlaying);
        promise.then(resolve, () => resolve({ ok: false, reason }));
      };
      // 编码兜底：MKV/HEVC/AC3 等 Chromium 解不了（网盘 4K 文件，
      // 手机 Exo 能播电脑黑屏），本地代理流喂内置 ffmpeg 转 HLS 再播。
      // 只对报错/黑屏走转码，纯超时多半网络问题，转码也救不了。
      if (!triedTranscode && !isLive && reason !== 'timeout'
        && /^https?:\/\/(127\.0\.0\.1|localhost)/.test(url)
        && window.orange.transcode) {
        const hint = $('#playerHint');
        if (hint) { hint.textContent = reason === 'black' ? '编码不兼容，转码播放中…' : '这条线路直接播不了，尝试转码播放…'; hint.classList.remove('hidden'); }
        settleTo((async () => {
          const data = unwrap(await window.orange.transcode(url, reason));
          if (video.videoWidth > 0 && !video.paused) return { ok: true, reason: '' };
          state.transcodePlayKey = state.currentPlayKey || '';
          return attachPlayer(video, data.url, 'hls', false, true, true, startAt);
        })());
        return;
      }
      // 判错类型互换兜底：.m3u8 实际直链 / 无扩展名实际 HLS。
      // 只对报错互换：超时是网络连不上/太慢，同地址换类型再等一轮
      // 只会把转圈翻倍（慢线路上每条线白等 25 秒），直接换下一条线。
      if (!triedFallback && reason === 'error' && (kind === 'hls' || kind === 'native')) {
        settleTo(attachPlayer(video, url, kind === 'hls' ? 'native' : 'hls',
          isLive, true, triedTranscode, startAt));
        return;
      }
      finish(false, reason);
    };
    const onPlaying = () => {
      video.playbackRate = state.playbackRate; // 换源后倍速别被重置
      updateVideoResolution();
      if (video.videoWidth > 0) finish(true);
    };
    video.addEventListener('playing', onPlaying);
    video.addEventListener('loadeddata', onPlaying);
    video.addEventListener('canplay', onPlaying);
    const isTranscode = url.includes('/transcode/');
    // 按进展判超时，不用固定一刀切：一点数据没进来（readyState/
    // 缓冲/时间全零）18 秒判超时早换线；已经有数据在进的慢线路
    // 放宽到 45 秒，别把快出画的慢起播掐掉换线从头等。
    const attachStartedAt = Date.now();
    const noProgressLimit = isLive ? 10000 : isTranscode ? 60000 : 12000;
    const progressLimit = isLive ? 20000 : isTranscode ? 60000 : 35000;
    // 超时不一刀切：数据还在进（缓冲在涨/时间在走）就续期，能播的
    // 慢线路别掐掉换线；彻底没进展才判超时。timer 只作兜底上限。
    const timer = setTimeout(() => fail('timeout'), progressLimit * 3);
    // 黑屏判定从严（Gong 真机：明明能播却跳过去、误报编码不支持）：
    // 续播 seek 时 currentTime 一上来就是几百秒、画面还没出来，旧判定
    // 4 秒就判黑屏转码/换线。真编码黑屏是声音在播、时间持续推进、
    // readyState 已够播却始终没画面——三者齐了持续 6 秒才判。
    let blackSince = 0;
    let lastCheckTime = -1;
    let lastBufferedEnd = 0;
    let lastProgressAt = Date.now();
    const blackCheck = setInterval(() => {
      if (seq !== attachSeq) { finish(false); return; }
      if (video.videoWidth > 0 && !video.paused) { finish(true); return; }
      let bufferedEnd = 0;
      try {
        if (video.buffered && video.buffered.length) {
          bufferedEnd = video.buffered.end(video.buffered.length - 1);
        }
      } catch (_) {}
      const timeAdvancing = lastCheckTime >= 0
        && video.currentTime > lastCheckTime + 0.2;
      if (bufferedEnd > lastBufferedEnd + 0.1 || timeAdvancing
        || video.readyState >= 3) lastProgressAt = Date.now();
      lastBufferedEnd = Math.max(lastBufferedEnd, bufferedEnd);
      const hasProgress = bufferedEnd > 0 || video.readyState >= 2;
      if (!hasProgress && Date.now() - attachStartedAt > noProgressLimit) {
        fail('timeout');
        return;
      }
      if (Date.now() - attachStartedAt > progressLimit
        && Date.now() - lastProgressAt > 15000) {
        fail('timeout');
        return;
      }
      const trulyBlack = !video.paused && video.readyState >= 3
        && timeAdvancing && video.videoWidth === 0
        && video.currentTime > 0.5;
      if (trulyBlack) {
        if (!blackSince) blackSince = Date.now();
        else if (Date.now() - blackSince > 6000) fail('black');
      } else blackSince = 0;
      lastCheckTime = video.currentTime;
    }, 1000);

    if (kind === 'hls' && window.Hls && Hls.isSupported()) {
      hls = new Hls({
        // 转码 event 列表从头播，别按直播跳到转码边缘只剩十几秒
        startPosition: startAt > 0 ? startAt : isTranscode ? 0 : -1,
        enableWorker: true,
        startFragPrefetch: true,
        capLevelToPlayerSize: true,
        abrEwmaDefaultEstimate: 1500000,
        abrBandWidthFactor: 0.9,
        abrBandWidthUpFactor: 0.7,
        // 转码/网盘缓冲攒厚一点：上游网盘速度忽快忽慢、转码也要跑在
        // 播放前面，缓冲薄了就一卡一卡；本地分片拉取快，攒得起
        maxBufferLength: isLive ? 30 : isTranscode ? 90 : 90,
        maxMaxBufferLength: isLive ? 60 : isTranscode ? 180 : 180,
        maxBufferSize: 160 * 1000 * 1000,
        backBufferLength: isLive ? 15 : 15, // 回看缓冲让给前向缓冲，拖回 15 秒内仍秒回
        maxStarvationDelay: 4,
        maxLoadingDelay: 4,
        liveSyncDurationCount: 3,
        liveMaxLatencyDurationCount: 6,
        // 30 秒与代理竞速总预算 28 秒对齐：旧 15 秒会在代理快拉完时
        // 掐断本地请求、整片作废重拉。慢片由代理并行竞速补救。
        fragLoadingTimeOut: 30000,
        fragLoadingMaxRetry: 6,
        fragLoadingRetryDelay: 1000,
        fragLoadingMaxRetryTimeout: 8000,
        manifestLoadingTimeOut: 15000,
        manifestLoadingMaxRetry: 3,
        levelLoadingTimeOut: 15000,
        levelLoadingMaxRetry: 4,
        nudgeMaxRetry: 3, // hls.js 官方默认
        capLevelOnFPSDrop: true, // 掉帧（画面慢半拍）自动降档，官方开关
      });
      let recoveries = 0;
      hlsFragLoading = 0;
      hls.on(Hls.Events.FRAG_LOADING, () => { hlsFragLoading += 1; });
      hls.on(Hls.Events.FRAG_LOADED, () => {
        hlsFragLoading = Math.max(0, hlsFragLoading - 1);
        hlsLastFragLoadedAt = Date.now();
      });
      hls.on(Hls.Events.FRAG_LOAD_EMERGENCY_ABORTED, () => {
        hlsFragLoading = Math.max(0, hlsFragLoading - 1);
      });
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
        // 多编码清单优先 H264：H265 在 Chromium 上常黑屏有声
        const levels = data.levels || hls.levels || [];
        const avc = levels.findIndex((l) => /avc1|avc3/i.test(l.videoCodec || l.codecs || ''));
        const hasHevc = levels.some((l) => /hvc1|hev1/i.test(l.videoCodec || l.codecs || ''));
        if (avc >= 0 && hasHevc) hls.currentLevel = avc;
        // WebView2 的 HEVC 靠 Windows 商店扩展、开关打不开（Electron
        // 靠 D3D11VA 能硬解，新壳不能）：纯 HEVC 清单且本机不支持，
        // 别硬播出有声无画，直接判黑屏走转码兜底
        if (hasHevc && avc < 0 && !hevcSupported()) { fail('black'); return; }
        tryPlay(video);
      });
      let lastFragRecoverAt = 0;
      let fatalRecoveries = [];
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (seq !== attachSeq) return;
        if (!data.fatal) {
          // 非 fatal 分片错误 hls.js 自己会重试；只有加载器已空闲
          // （没有分片在途）且缓冲薄时才踢醒。有片在途时 startLoad
          // 会中止它整片重拉，越恢复越卡（v1.0.11 真机仍卡主因）。
          if (/frag/i.test(String(data.details || ''))) {
            hlsFragLoading = Math.max(0, hlsFragLoading - 1);
          }
          if (video.videoWidth > 0
            && /frag|level|manifest/i.test(String(data.details || ''))
            && (video.paused || bufferedAhead(video) < 6)
            && Date.now() - lastFragRecoverAt > 8000) {
            lastFragRecoverAt = Date.now();
            kickHlsLoad();
          }
          return;
        }
        // 已出过画说明能播：fatal 只恢复不判失败，别把能播的跳走。
        // 但恢复要限流计数：30 秒内 fatal 超过 3 次说明这条连接
        // 救不回来，无限 startLoad 只会原地打转冻住——升级看门狗
        // 到同址重挂阶梯（保留进度），还不行再重新解析/换线。
        hlsFragLoading = 0;
        if (video.videoWidth > 0) {
          const now = Date.now();
          fatalRecoveries = fatalRecoveries.filter((t) => now - t < 30000);
          fatalRecoveries.push(now);
          if (fatalRecoveries.length > 3) {
            fatalRecoveries = [];
            if (wantPlaying) {
              stallStage = Math.max(stallStage, 2);
              stallSince = stallSince
                ? Math.min(stallSince, now - 40000) : now - 40000;
            }
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
          else hls.startLoad();
          return;
        }
        if (recoveries < 3 && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          recoveries++; hls.startLoad(); return;
        }
        if (recoveries < 3 && data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          recoveries++; hls.recoverMediaError(); return;
        }
        fail(data.type === Hls.ErrorTypes.MEDIA_ERROR ? 'error' : 'timeout');
      });
    } else if (kind === 'flv' && window.flvjs && flvjs.isSupported()) {
      flvPlayer = flvjs.createPlayer(
        { type: 'flv', url, isLive },
        {
          enableStashBuffer: true,
          stashInitialSize: 512 * 1024,
          lazyLoad: false,
          autoCleanupSourceBuffer: true,
        },
      );
      flvPlayer.attachMediaElement(video);
      flvPlayer.on(flvjs.Events.ERROR, () => fail('error'));
      if (startAt > 0) {
        video.addEventListener('loadedmetadata', () => {
          try { video.currentTime = startAt; } catch (_) {}
        }, { once: true });
      }
      flvPlayer.load();
      tryPlay(video);
    } else {
      video.preload = 'auto';
      if (startAt > 0) {
        video.addEventListener('loadedmetadata', () => {
          try { video.currentTime = startAt; } catch (_) {}
        }, { once: true });
      }
      video.src = url;
      video.onerror = () => {
        if (video.videoWidth === 0) { fail('error'); return; }
        // 已出画后代理断连等错误：回拨看门狗起表，立刻走恢复阶梯
        if (wantPlaying && !stallSince) stallSince = Date.now() - 6000;
      };
      tryPlay(video);
    }
  });
}

// 播放地址预解析缓存（2026-12-30 起播提速）：出画后空闲预解析
// 下一集和一条备线，点下一集/卡顿换线时省掉 spider 解析等待。
// 地址可能过期，缓存 3 分钟；播放失败即失效，下次重新解析。
const playResolveCache = new Map();
function resolvePlay(siteKey, sourceName, epId) {
  const key = `${siteKey}|${sourceName}|${epId}`;
  const hit = playResolveCache.get(key);
  if (hit && Date.now() - hit.at < 180000) return hit.promise;
  const promise = window.orange.play(siteKey, sourceName, epId).then(unwrap);
  playResolveCache.set(key, { at: Date.now(), promise });
  promise.catch(() => playResolveCache.delete(key));
  return promise;
}
function invalidatePlay(siteKey, sourceName, epId) {
  playResolveCache.delete(`${siteKey}|${sourceName}|${epId}`);
}
function prefetchPlayResolves(sourceIndex, epIndex) {
  const vod = state.detail;
  if (!vod) return;
  const run = () => {
    // 只预解析下一集，备线不预解析：spider 解析抢带宽/起子进程，
    // 播放刚起步时最容易把缓冲打断（频繁卡恢复的一因）
    const src = vod.playSources[sourceIndex];
    const nextEp = src && src.episodes[epIndex + 1];
    if (nextEp) resolvePlay(state.detailSiteKey, src.name, nextEp.id).catch(() => {});
  };
  if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 10000 });
  else setTimeout(run, 6000);
}
// 卡顿自动恢复（Gong 真机：播着播着突然停住不动，手动拉一下进度
// 就能播——流没死，是缓冲/解码卡住）。旧看门狗三个盲区：①video
// 被策略/解码暂停时 paused=true 直接跳过，永远不恢复；②readyState>=3
// 或 ahead>2 就重置计时，画面冻住但缓冲还在时永不触发；③网盘/转码
// 只写了「不换线」却没有任何恢复动作，停在那里等用户拉进度。
// 新阶梯（同线优先，换线最后）：6 秒重连分片+续播 → 12 秒微 seek
// （模拟手动拉进度，冲掉卡住的解码/缓冲点）→ 25 秒同地址重挂 →
// 40 秒同线重新解析续播 → 55 秒才换线。用户手动暂停不恢复：
// wantPlaying 只由用户开关/起播成功置位，系统暂停不清除。
// 灵敏度（2027-01-01 Gong：以前流畅、现在频繁卡住恢复）：旧阶梯
// 3 秒就 startLoad+降码率+弹提示，正常网络缓冲被打断成真卡、越恢复
// 越卡。网络缓冲（没缓冲、没被暂停）hls.js 自己在拉，不干预不提示；
// 只有解码冻住（有缓冲却不动/被系统暂停）才动手。
let hevcProbe = null;
function hevcSupported() {
  if (hevcProbe !== null) return hevcProbe;
  try {
    hevcProbe = Boolean(window.MediaSource && (
      MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"')
      || MediaSource.isTypeSupported('video/mp4; codecs="hev1.1.6.L93.B0"')));
  } catch (_) { hevcProbe = false; }
  return hevcProbe;
}
// 有声无画/画面冻住但时间在走：stall 阶梯只看 currentTime 发现不了。
// 用 totalVideoFrames 盯帧数：时间推进、帧数 4 秒不变 = 画面死了，
// 先转码（HEVC 多半）/恢复媒体错误，再犯就换线。
let lastTotalFrames = -1;
let frameFrozenSince = 0;
let noVideoKey = '';
let noVideoAt = 0;
async function recoverNoVideo(video) {
  const key = state.currentPlayKey || '';
  const at = Math.max(0, Math.floor(video.currentTime || 0));
  if (noVideoKey === key && Date.now() - noVideoAt < 60000) {
    // 转码/恢复过还无画：换线，别原地循环
    stallHint('画面出不来，自动换线续播…');
    recoverStall(video, 5).catch(() => {});
    return;
  }
  noVideoKey = key; noVideoAt = Date.now();
  const stream = state.currentStream;
  if (stream && stream.url && !stream.url.includes('/transcode/')
    && /^https?:\/\/(127\.0\.0\.1|localhost)/.test(stream.url)
    && window.orange.transcode) {
    stallHint('有声无画，转码播放中…');
    try {
      const data = unwrap(await window.orange.transcode(stream.url, 'black'));
      state.transcodePlayKey = key;
      await attachPlayer(video, data.url, 'hls', false, true, true, at);
      return;
    } catch (_) { /* 转码失败走媒体恢复 */ }
  }
  stallHint('画面卡住了，正在恢复…');
  if (typeof hls !== 'undefined' && hls) {
    try { hls.recoverMediaError(); } catch (_) {}
  }
  tryPlay(video);
}
let wantPlaying = false;
let stallSince = 0;
let stallStage = 0;
let stallLastTime = -1;
let stallRecoveringUntil = 0;
let lastStallSwitchAt = 0;
// 同一点循环防护（Gong 真机：同一时间点动一下卡一下重复动作）：
// 恢复后只推进一两秒又冻在原地，不算恢复成功——不重置阶梯，
// 下次冻住直接升下一级；重挂/重新解析/换线跳过坏点 3 秒，
// 微 seek 只往前跳绝不回退，免得拨回同一处无限循环。
let stallAnchorTime = -1;
let stallAnchorAt = 0;
let stallRepeat = 0;
function userTogglePlay(video) {
  if (video.paused) { wantPlaying = true; video.play().catch(() => {}); }
  else { wantPlaying = false; video.pause(); }
}
function stallHint(text) {
  const hint = $('#playerHint');
  if (!hint) return;
  if (text) { hint.textContent = text; hint.classList.remove('hidden'); }
  else hint.classList.add('hidden');
}
function resetStall() {
  if (stallStage > 0) stallHint('');
  stallSince = 0; stallStage = 0;
}
function bufferedAhead(video) {
  let ahead = 0;
  try {
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= video.currentTime + 0.5) {
        ahead = Math.max(ahead, video.buffered.end(i) - video.currentTime);
      }
    }
  } catch (_) {}
  return ahead;
}
async function recoverStall(video, stage) {
  const at = Math.max(0, Math.floor(video.currentTime || 0))
    + (stage >= 3 && stallRepeat >= 1 ? 3 : 0); // 同点复卡跳过坏点
  if (stage === 1) {
    // 网络缓冲（没缓冲、没被暂停）：不 seek、不降码率、不弹提示。
    // 有分片在途时绝不 startLoad（会中止它整片重拉）；只有加载器
    // 空闲停住时才踢醒。慢片交给代理竞速拉完。
    if (!video.paused && bufferedAhead(video) <= 1.5) {
      kickHlsLoad();
      return;
    }
    // 解码冻住：续上被暂停的 video；加载器空闲才重连
    stallHint('卡住了，正在恢复…');
    kickHlsLoad();
    if (typeof flvPlayer !== 'undefined' && flvPlayer) { try { flvPlayer.load(); } catch (_) {} }
    if (video.paused) tryPlay(video);
    return;
  }
  if (stage === 2) {
    // 微 seek 只在前面有缓冲时往前跳 1 秒越过卡点；没缓冲是网络问题，
    // 退 seek 只会重新缓冲更卡，不动，等下一阶梯
    const ahead = bufferedAhead(video);
    if (ahead <= 3 && !video.paused) {
      // 没缓冲不 seek、不中止在途分片；加载器空闲才踢醒。
      // 缓冲已见底才提示，避免频繁弹“正在恢复”打扰观影。
      if (ahead < 1) stallHint('卡住了，正在恢复…');
      kickHlsLoad();
      return;
    }
    stallHint('卡住了，正在恢复…');
    try {
      // 只往前跳越过卡点，绝不回退（回退会拨回同一处循环卡）
      if (ahead > 3) video.currentTime = video.currentTime + 1;
    } catch (_) {}
    stallLastTime = video.currentTime; // seek 跳变不算推进，别重置阶梯
    kickHlsLoad();
    tryPlay(video);
    return;
  }
  if (stage === 3) {
    // 同地址重挂：代理连接死了/转码流停滞时，旧连接等不回来，
    // 用同一地址重新挂播放器续播当前进度（不换线、不重新解析）
    stallRecoveringUntil = Date.now() + 20000;
    const stream = state.currentStream;
    if (stream && stream.url) {
      const r = await attachPlayer(video, stream.url, stream.kind, false, true, true, at);
      if (r.ok) { resetStall(); return; }
    }
    // 重挂失败直接进下一阶梯，别再干等。wantPlaying 必须恢复：
    // attachPlayer 的 stopPlayer 已把它清掉，不恢复看门狗直接
    // 退出、画面永远冻在那里（突然中断后不自愈的一因）
    stallRecoveringUntil = 0;
    wantPlaying = true;
    stallSince = Date.now() - 60000;
    return;
  }
  if (stage === 4) {
    // 同线重新解析：地址过期/转码会话死了，重新解析同一集同一线续播
    stallRecoveringUntil = Date.now() + 20000;
    invalidatePlay(state.detailSiteKey,
      state.detail.playSources[state.sourceIndex]?.name,
      state.detail.playSources[state.sourceIndex]?.episodes[state.epIndex]?.id);
    const ok = await playEpisode(state.sourceIndex, state.epIndex, new Set(), at, []);
    stallRecoveringUntil = 0;
    if (ok) { resetStall(); return; }
    wantPlaying = true; // 同上：失败别让看门狗死掉
    stallSince = Date.now() - 80000;
    return;
  }
  // stage 5：同线手段用尽才换线；没备线就重置阶梯周期重试同线，
  // 绝不停在那里。换线冷却 60 秒防来回跳。
  const vod = state.detail;
  const next = vod.playSources.findIndex((s2, i) =>
    i !== state.sourceIndex && s2.episodes.length > state.epIndex);
  if (next >= 0 && Date.now() - lastStallSwitchAt > 60000) {
    lastStallSwitchAt = Date.now();
    resetStall();
    stallHint('卡顿，自动换线续播…');
    playEpisode(next, state.epIndex, new Set([state.sourceIndex]), at, [])
      .then((ok) => {
        if (!ok) {
          // 换线也全失败：恢复看门狗，周期性从同线恢复阶梯重试，
          // 网络恢复后能自己续上，不冻死等用户重点集数
          wantPlaying = true;
          stallSince = Date.now();
          stallStage = 0;
        }
      })
      .catch(() => { wantPlaying = true; stallSince = Date.now(); stallStage = 0; });
  } else {
    stallSince = 0; stallStage = 0; // 下一轮重新走同线恢复阶梯
  }
}
setInterval(() => {
  const video = $('#player');
  if (!video || video.ended || !state.detail
    || state.epIndex < 0 || !wantPlaying
    || state.activePlayKey !== state.currentPlayKey) {
    stallSince = 0; stallStage = 0; stallLastTime = -1;
    stallAnchorTime = -1; stallRepeat = 0;
    lastTotalFrames = -1; frameFrozenSince = 0; return;
  }
  if (video.seeking) {
    // 用户自己拉进度：新位置重新算，不带旧锚点
    stallSince = 0; stallStage = 0; stallLastTime = video.currentTime;
    stallAnchorTime = -1; stallRepeat = 0; return;
  }
  if (Date.now() < stallRecoveringUntil) { stallLastTime = video.currentTime; return; }
  // 只认时间推进：在播（哪怕缓冲薄、readyState 低）就不干预；
  // 时间冻住就是卡住，readyState/缓冲再高也不算在播
  const advancing = stallLastTime >= 0
    && video.currentTime > stallLastTime + 0.1;
  stallLastTime = video.currentTime;
  // 帧冻结检测：时间在走、帧数不变（有声无画/慢半拍冻帧）
  try {
    const q = video.getVideoPlaybackQuality
      ? video.getVideoPlaybackQuality() : null;
    const frames = q ? q.totalVideoFrames : -1;
    if (frames >= 0 && advancing && !video.paused && video.videoWidth > 0) {
      if (frames === lastTotalFrames) {
        if (!frameFrozenSince) frameFrozenSince = Date.now();
        else if (Date.now() - frameFrozenSince > 4000) {
          frameFrozenSince = 0;
          recoverNoVideo(video).catch(() => {});
          return;
        }
      } else frameFrozenSince = 0;
    } else frameFrozenSince = 0;
    if (frames >= 0) lastTotalFrames = frames;
  } catch (_) {}
  if (advancing) {
    // 只在锚点附近蹭一两秒不算恢复：保留阶梯等级，下次冻住升级；
    // 真正推进离开锚点 5 秒以上才清零
    if (stallAnchorTime >= 0
      && Math.abs(video.currentTime - stallAnchorTime) <= 4
      && Date.now() - stallAnchorAt < 90000) {
      stallSince = 0;
      if (stallStage > 0) stallHint('');
    } else {
      stallAnchorTime = -1; stallRepeat = 0;
      resetStall();
    }
    return;
  }
  // 真近结尾（3 秒内）等 ended 自动下一集，别恢复动作抢戏
  if (Number.isFinite(video.duration) && video.duration > 0
    && video.duration - video.currentTime < 3) { resetStall(); return; }
  // 重挂放宽到 40 秒：先让代理竞速（28 秒预算）把慢片拉完，
  // 别在 25 秒重挂又把在途分片作废。真失效 40 秒后才重挂/换线。
  const thresholds = [6000, 12000, 40000, 60000, 80000];
  if (!stallSince) {
    if (stallAnchorTime >= 0
      && Math.abs(video.currentTime - stallAnchorTime) <= 4
      && Date.now() - stallAnchorAt < 90000) {
      // 同一点又冻住：记复卡，阶梯不从头走，2 秒后直接升下一级
      stallRepeat += 1;
      stallAnchorAt = Date.now();
      const next = thresholds[Math.min(stallStage, thresholds.length - 1)];
      stallSince = Date.now() - Math.max(0, next - 2000);
    } else {
      stallAnchorTime = video.currentTime;
      stallAnchorAt = Date.now();
      stallRepeat = 0;
      stallStage = 0;
      stallSince = Date.now();
    }
    return;
  }
  const waited = Date.now() - stallSince;
  if (stallStage < thresholds.length && waited >= thresholds[stallStage]) {
    stallStage += 1;
    // 不再自动降码率：ABR 自己会调，手动降档+startLoad 只会打断缓冲
    recoverStall(video, stallStage).catch(() => {});
  }
}, 1000);
// waiting/stalled 不提前起表：正常缓冲/seek 都触发，提前起表让阶梯
// 对没真卡的缓冲也动手；1 秒轮询发现冻住足够。playing 清表。
$('#player').addEventListener('playing', () => { wantPlaying = true; resetStall(); });

async function playEpisode(sourceIndex, epIndex, triedSources = new Set(), startAt = 0, failReasons = []) {
  if (!state.miniDesktop && triedSources.size === 0 && window.orange.claimPlayback) {
    try { unwrap(await window.orange.claimPlayback()); } catch (_) {}
  }
  const vod = state.detail;
  const source = vod.playSources[sourceIndex];
  const ep = source?.episodes[epIndex];
  if (!ep) return;
  saveProgress(true);
  state.epIndex = epIndex;
  updatePrevNextButtons();
  state.playingTitle = `${vod.name} ${ep.name}`;
  state.playing = {
    siteKey: state.detailSiteKey, siteName: siteNameForKey(state.detailSiteKey),
    configUrl: state.configUrl || '', id: vod.id, name: vod.name,
    pic: vod.pic, picProxy: vod.picProxy || '',
    sourceName: source.name, epName: ep.name, epIndex,
  };
  if (state.sourceIndex !== sourceIndex) {
    state.sourceIndex = sourceIndex;
    renderSources(); // 区间随当前集重置，选集高亮在渲染时带上
  } else if (EpisodeRanges.rangeIndexForEpisode(epIndex,
    source.episodes.length) !== state.epRange) {
    state.epRange = EpisodeRanges.rangeIndexForEpisode(epIndex, source.episodes.length);
    renderEpisodes();
  }
  document.querySelectorAll('#episodes .ep, #fsEpisodes .ep').forEach((el) =>
    el.classList.toggle('active', Number(el.dataset.i) === epIndex));
  const playKey = `${state.detailSiteKey}|${vod.id}|${epIndex}`;
  state.currentPlayKey = playKey;
  // 同一集换线/重点不掐转码：主进程复用已转好的，不从头重复转；
  // 换了集才停，免得旧集在后台抢带宽/CPU
  if (state.transcodePlayKey && state.transcodePlayKey !== playKey
    && window.orange.stopTranscode) {
    state.transcodePlayKey = '';
    window.orange.stopTranscode().catch(() => {});
  }
  $('#playerHint').textContent = '正在加载…';
  $('#playerHint').classList.remove('hidden');
  triedSources.add(sourceIndex);
  try {
    const data = await resolvePlay(state.detailSiteKey, source.name, ep.id);
    window.__mpvPlayData = data;
    const attached = await attachPlayer($('#player'), data.url, data.kind, false, false, false, startAt);
    if (!attached.ok) {
      const err = new Error(attached.reason === 'timeout'
        ? '这条线路超时（网络连不上播放服务器）'
        : attached.reason === 'black'
          ? '这条线路黑屏（编码不支持）'
          : '这条线路播不了（地址失效或格式问题）');
      err.playReason = attached.reason;
      throw err;
    }
    state.activePlayKey = playKey; // 真正出画的集，ended 自动下一集认它
    prefetchPlayResolves(sourceIndex, epIndex);
    $('#playerHint').classList.add('hidden');
    recordHistory(vod, source.name, ep.name);
    return true;
  } catch (e) {
    invalidatePlay(state.detailSiteKey, source.name, ep.id);
    // 卡了/黑屏自动换线（参考猫窝公开行为）：同集换下一条线路，
    // 集数按同序号对齐，全部试完才报失败
    failReasons.push(e.playReason || 'error');
    const next = vod.playSources.findIndex((s, i) =>
      !triedSources.has(i) && s.episodes.length > epIndex);
    if (next >= 0) {
      $('#playerHint').textContent = e.playReason === 'timeout'
        ? '这条线路超时，自动换线…'
        : '这条线路播不了，自动换线…';
      return playEpisode(next, epIndex, triedSources, startAt, failReasons);
    }
    // 全部线路都超时：多半当前网络（运营商线路/DNS/防火墙）连不上
    // 播放服务器，说清是网络问题并给可操作的下一步，别只报编码
    $('#playerHint').textContent = failReasons.length
      && failReasons.every((r) => r === 'timeout')
      ? '播放失败：所有线路都超时，多半是当前网络连不上播放服务器。换手机热点试试，或改 DNS（223.5.5.5）再试，也可以换个站'
      : `播放失败：${e.message}`;
    $('#playerHint').classList.remove('hidden');
    return false;
  }
}

function findHistoryItem(siteKey, id, name) {
  // 只认当前配置的记录：别的配置同站同 id/同名不是同一条，别串续播
  const list = visibleSaved(state.history);
  return list.find((h) => h.siteKey === siteKey && h.id === id)
    // 详情 id 偶尔和列表 id 写法不同，按片名兜底找回记忆
    || (name ? list.find((h) => h.name === name && h.position > 0) : null)
    || null;
}
// 详情海报是权威图：与历史/收藏存的不同就写回并打校正标记
function updateSavedPosterFromDetail(siteKey, vod) {
  if (!vod || !vod.pic || isSuspiciousPic(vod.pic)) return;
  if (sharedHistoryPics(state.history).has(normalizedPicKey(vod.pic))) return;
  let changed = false;
  for (const list of [state.history, state.favorites]) {
    const item = list.find((h) => h.siteKey === siteKey && h.id === vod.id
      && savedInCurrentConfig(h));
    if (!item) continue;
    if (normalizedPicKey(item.pic) !== normalizedPicKey(vod.pic)) {
      item.pic = vod.pic;
      item.picProxy = vod.picProxy || '';
      delete item.picHealFailedAt;
      delete item.picBadDimension;
      changed = true;
    }
    if (list === state.history
      && (item.picCheckedPic !== item.pic || !item.picCheckedAt)) {
      item.picCheckedAt = Date.now();
      item.picCheckedPic = item.pic;
      delete item.picCheckFailedAt;
      changed = true;
    }
  }
  if (changed) {
    window.orange.setStore({ history: state.history, favorites: state.favorites });
  }
}
function recordHistory(vod, sourceName, epName) {
  const old = findHistoryItem(state.detailSiteKey, vod.id, vod.name);
  const sameEp = old && old.epName === epName;
  const vodPicBad = isSuspiciousPic(vod.pic)
    || sharedHistoryPics(state.history).has(normalizedPicKey(vod.pic));
  const keepOldPic = vodPicBad && old && old.pic && !isSuspiciousPic(old.pic)
    && normalizedPicKey(old.pic) !== normalizedPicKey(vod.pic);
  const item = {
    siteKey: state.detailSiteKey, siteName: siteNameForKey(state.detailSiteKey),
    configUrl: state.configUrl || '', id: vod.id, name: vod.name,
    pic: keepOldPic ? old.pic : vod.pic,
    picProxy: keepOldPic ? (old.picProxy || '') : (vod.picProxy || ''),
    remark: `${sourceName} ${epName}`,
    sourceName, epName, epIndex: state.epIndex,
    position: sameEp ? (old.position || 0) : 0,
    duration: sameEp ? (old.duration || 0) : 0,
    time: Date.now(),
    // 直接存详情海报并打校正标记，历史页不用再拉详情核对这条
    picCheckedAt: keepOldPic ? (old.picCheckedAt || 0)
      : (vod.pic && !vodPicBad ? Date.now() : 0),
    picCheckedPic: keepOldPic ? (old.picCheckedPic || '') : (vod.pic || ''),
  };
  state.history = [item, ...state.history.filter(
    (h) => !(h.siteKey === item.siteKey && h.id === item.id
      && (!h.configUrl
        || normalizeConfigUrl(h.configUrl) === normalizeConfigUrl(item.configUrl))))].slice(0, 100);
  window.orange.setStore({ history: state.history });
}
// 续播进度：播放中每 5 秒落盘一次，暂停/关小窗/关 App 立刻存。
// 下次打开同一片自动回到上次线路、集数和秒数（如看到 10 分钟）。
let lastProgressSave = 0;
function saveProgressAt(position, duration, force = true) {
  const p = state.playing;
  const pos = Number(position) || 0;
  if (!p || !(pos > 0)) return;
  // 续播跳转还没落到目标秒数时，播放器先报 0.x 秒：别把记忆冲掉
  if (state.pendingStartAt > 10 && pos < state.pendingStartAt - 5) return;
  if (state.pendingStartAt && pos >= state.pendingStartAt - 5) state.pendingStartAt = 0;
  const now = Date.now();
  if (!force && now - lastProgressSave < 5000) return;
  lastProgressSave = now;
  let item = findHistoryItem(p.siteKey, p.id, p.name);
  if (!item) {
    // recordHistory 还没跑（起播判定慢）也先建条目，进度不丢
    item = {
      siteKey: p.siteKey, siteName: p.siteName || siteNameForKey(p.siteKey),
      configUrl: p.configUrl || state.configUrl || '', id: p.id, name: p.name || '',
      pic: p.pic || '', picProxy: p.picProxy || '', remark: '',
      sourceName: p.sourceName, epName: p.epName, epIndex: p.epIndex,
      position: 0, duration: 0, time: now,
      picCheckedAt: p.pic && !isSuspiciousPic(p.pic) ? now : 0,
      picCheckedPic: p.pic || '',
    };
    state.history = [item, ...state.history].slice(0, 100);
  }
  item.siteKey = p.siteKey; item.id = p.id;
  const playingSiteName = p.siteName || siteNameForKey(p.siteKey);
  if (playingSiteName) item.siteName = playingSiteName;
  if (p.configUrl || state.configUrl) item.configUrl = p.configUrl || state.configUrl;
  if (p.name) item.name = p.name;
  // 播放中的详情海报与历史存的不同就更新，别让大「18」留在历史里
  if (p.pic && !isSuspiciousPic(p.pic)
    && !sharedHistoryPics(state.history).has(normalizedPicKey(p.pic))
    && normalizedPicKey(item.pic) !== normalizedPicKey(p.pic)) {
    item.pic = p.pic;
    item.picProxy = p.picProxy || '';
    delete item.picHealFailedAt;
    delete item.picBadDimension;
    item.picCheckedAt = now;
    item.picCheckedPic = item.pic;
  }
  item.position = pos;
  const dur = Number(duration) || 0;
  if (dur > 0) item.duration = dur;
  item.sourceName = p.sourceName; item.epName = p.epName; item.epIndex = p.epIndex;
  item.remark = `${p.sourceName} ${p.epName}`;
  item.time = now;
  window.orange.setStore({ history: state.history });
}
function saveProgress(force = false) {
  const video = $('#player');
  if (!video) return;
  saveProgressAt(video.currentTime,
    Number.isFinite(video.duration) ? video.duration : 0, force);
}
function resumePositionFor(sourceName, epName) {
  const vod = state.detail;
  if (!vod) return 0;
  const h = findHistoryItem(state.detailSiteKey, vod.id, vod.name);
  if (!h || h.epName !== epName) return 0;
  if (h.sourceName && sourceName && h.sourceName !== sourceName) {
    // 换了线路但同一集，进度照样能续
  }
  let startAt = Number(h.position) || 0;
  if (startAt < 10) return 0;
  // 快看完才从头；转码时长是边转边涨的，position 比 duration 大不算看完
  if (h.duration > 0 && startAt <= h.duration
    && h.duration - startAt < 30 && startAt / h.duration > 0.9) return 0;
  return startAt;
}
function resumeTarget(vod) {
  const h = findHistoryItem(state.detailSiteKey, vod.id, vod.name);
  if (!h || !vod.playSources?.length) return { sourceIndex: 0, epIndex: 0, startAt: 0 };
  let sourceIndex = vod.playSources.findIndex((src) => src.name === h.sourceName);
  if (sourceIndex < 0) sourceIndex = 0;
  const eps = vod.playSources[sourceIndex].episodes;
  let epIndex = eps.findIndex((e) => e.name === h.epName);
  if (epIndex < 0) epIndex = Math.min(Math.max(h.epIndex || 0, 0), eps.length - 1);
  const startAt = resumePositionFor(
    vod.playSources[sourceIndex].name, eps[Math.max(epIndex, 0)]?.name);
  return { sourceIndex, epIndex: Math.max(epIndex, 0), startAt };
}
function updateFavBtn() {
  const vod = state.detail;
  const on = Boolean(vod) && state.favorites.some((f) => f.siteKey === state.detailSiteKey && f.id === vod.id && savedInCurrentConfig(f));
  const btn = $('#favBtn');
  btn.textContent = on ? '★ 已收藏' : '☆ 收藏';
  btn.classList.toggle('on', on);
}

// ---------- 搜索 / 收藏 / 历史 ----------
// 边搜边出：主进程每搜完一个站就推过来，先回来的先显示，
// 不等全部站搜完（旧版最慢的站拖住整个结果页）。
// 排序：搜索发起时选中站的结果始终排首位——它一回来就插到顶部，
// 别站按到达顺序排其后，只插一个节点不全量重绘。
let searchToken = 0;
let searchShownSites = new Set();
let searchCurrentKey = '';
function appendSearchGroup(group) {
  if (!group || !group.list.length || searchShownSites.has(group.siteKey)) return;
  searchShownSites.add(group.siteKey);
  const box = $('#searchResults');
  const empty = box.querySelector('.empty');
  if (empty) empty.remove();
  const el = document.createElement('div');
  el.className = 'search-group';
  // 搜索结果海报全懒加载：几十组每组 15 张 eager 会跟搜索请求抢
  // 带宽和代理，屏内图浏览器自己会优先拉，不用 eager
  el.innerHTML = `<h3>${esc(group.siteName)}</h3>
    <div class="grid">${group.list.map((v, j) => cardHtml(v, '', j + 15)).join('')}</div>`;
  if (searchCurrentKey && group.siteKey === searchCurrentKey) box.prepend(el);
  else box.appendChild(el);
  bindCards(el, group.list, group.siteKey);
}
if (window.orange.onSearchProgress) {
  window.orange.onSearchProgress(({ token, done, total, group }) => {
    if (token !== searchToken) return; // 旧搜索的进度不串进来
    appendSearchGroup(group);
    $('#searchProgress').textContent = done < total
      ? `正在搜索…已搜 ${done}/${total} 站`
      : `搜完 ${total} 站`;
  });
}
// ---------- 搜索面板：最近搜索 + 热门推荐（对齐手机版）----------
// 空输入聚焦/点击搜索框时弹出：上半最近搜索（localStorage 最近 10 条、
// 去重、最新在前，可清空），下半 TMDB 热门片名当热词（复用主页已抓
// 的数据，不另接接口；抓不到就只显示最近搜索，不报错不空白卡死）。
// 点任意词填入搜索框走现有多站搜索；输入非空出智能联想（和手机一样）；
// Esc/点面板外关闭；两边都空时不弹空面板。
let hotWordsLoading = false;
let hotWordsAttemptAt = 0;
function hideSearchPanel() { $('#searchPanel').classList.add('hidden'); }
function renderSearchPanel() {
  const panel = $('#searchPanel');
  const recent = SearchHistory.loadRecent(localStorage);
  const hot = state.tmdbHotWords;
  if (!recent.length && !hot.length) { hideSearchPanel(); return false; }
  panel.innerHTML = `
    ${recent.length ? `<div class="search-panel-section">
      <div class="search-panel-head"><span>最近搜索</span>
        <button class="search-panel-clear" data-clear>清空</button></div>
      <div class="search-panel-chips">${recent.map((w) =>
        `<button class="search-word" data-word="${esc(w)}" title="${esc(w)}">${esc(w)}</button>`).join('')}</div>
    </div>` : ''}
    ${hot.length ? `<div class="search-panel-section">
      <div class="search-panel-head"><span>热门推荐</span></div>
      <div class="search-panel-hot">${hot.map((w, i) =>
        `<button class="search-hot-word" data-word="${esc(w)}" title="${esc(w)}"><span class="search-hot-rank${i < 3 ? ' top' : ''}">${i + 1}</span><span class="search-hot-name">${esc(w)}</span></button>`).join('')}</div>
    </div>` : ''}`;
  panel.classList.remove('hidden');
  return true;
}
// 热词还没抓到（主页还没加载完/切了站点）时，用现有的 TMDB 通道
// 补抓一次（主进程有 6 小时缓存）；失败静默，面板照常只出最近搜索。
async function ensureHotWords() {
  if (state.tmdbHotWords.length || hotWordsLoading) return;
  if (Date.now() - hotWordsAttemptAt < 60000) return;
  hotWordsLoading = true;
  hotWordsAttemptAt = Date.now();
  try {
    const data = unwrap(await window.orange.tmdbHome(state.tmdbCategory || 'movie'));
    state.tmdbHotWords = SearchHistory.hotWords(data.list);
    if (document.activeElement === $('#searchInput')
      && !$('#searchInput').value.trim()) renderSearchPanel();
  } catch (_) { /* 抓不到热词不打扰，面板只显示最近搜索 */ }
  hotWordsLoading = false;
}
let suggestGen = 0;
let suggestTimer = null;
function cancelSuggest() {
  suggestGen += 1;
  if (suggestTimer) { clearTimeout(suggestTimer); suggestTimer = null; }
}
function renderSuggest(words) {
  const panel = $('#searchPanel');
  if (!words.length) { hideSearchPanel(); return; }
  panel.innerHTML = `<div class="search-suggest">${words.map((w) =>
    `<button class="search-suggest-row" data-word="${esc(w)}" title="${esc(w)}">`
    + `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`
    + `<span>${esc(w)}</span></button>`).join('')}</div>`;
  panel.classList.remove('hidden');
}
// 输入智能联想（和手机一样）：打字停 350ms 拉豆瓣+百度建议，
// 整行放大镜+词，点选直接搜；过期结果作废，不盖新输入。
function showSearchPanel() {
  const kw = $('#searchInput').value.trim();
  if (!kw) {
    cancelSuggest();
    renderSearchPanel();
    ensureHotWords();
    return;
  }
  const gen = ++suggestGen;
  if (suggestTimer) clearTimeout(suggestTimer);
  suggestTimer = setTimeout(async () => {
    try {
      const words = unwrap(await window.orange.suggest(kw));
      if (gen !== suggestGen) return;
      if ($('#searchInput').value.trim() !== kw) return;
      if (document.activeElement !== $('#searchInput')) return;
      renderSuggest(words || []);
    } catch (_) { if (gen === suggestGen) hideSearchPanel(); }
  }, 350);
}
function pickSearchWord(word) {
  cancelSuggest();
  $('#searchInput').value = word;
  hideSearchPanel();
  doSearch();
}

async function doSearch() {
  const keyword = $('#searchInput').value.trim();
  if (!keyword) return;
  cancelSuggest();
  hideSearchPanel();
  SearchHistory.recordRecent(localStorage, keyword);
  const token = ++searchToken;
  searchShownSites = new Set();
  searchCurrentKey = state.siteKey || '';
  if (showView('search', { q: keyword }) === 'mini') return; // 浏览窗口带词搜索
  $('#searchTitle').textContent = `搜索「${keyword}」`;
  $('#searchProgress').textContent = '正在搜索…';
  $('#searchResults').innerHTML = '<div class="empty">正在多站搜索…</div>';
  try {
    const data = unwrap(await window.orange.searchAll(keyword, state.siteKey, token));
    if (token !== searchToken) return;
    // 缓存命中时没有进度推送，直接把分组逐个补上
    (data.groups || []).forEach(appendSearchGroup);
    $('#searchProgress').textContent = data.total
      ? `搜完 ${data.total} 站${data.cached ? '（缓存）' : ''}` : '';
    if (!searchShownSites.size) {
      $('#searchResults').innerHTML = '<div class="empty">没搜到，换个词试试</div>';
    }
  } catch (e) {
    if (token !== searchToken) return;
    $('#searchProgress').textContent = '';
    $('#searchResults').innerHTML = `<div class="empty">搜索失败：${esc(e.message)}</div>`;
  }
}

// 历史选择删除：点「选择」进选择模式，点卡片勾选/取消（不进详情），
// 删除选中先确认只删勾的并落盘；一键清除保留。删正在播的那条
// 不停播，进度保存时可能重建该条，属正常。
let historySelectMode = false;
const historySelected = new Set();
const historyKey = (v) => `${normalizeConfigUrl(v.configUrl)}|${v.siteKey}|${v.id}`;
function exitHistorySelectMode() {
  historySelectMode = false;
  historySelected.clear();
}
function updateHistorySelectBar() {
  const bar = $('#historySelectBar');
  if (!bar) return;
  const total = visibleSaved(state.history).length;
  bar.classList.toggle('hidden', !historySelectMode || total === 0);
  const n = historySelected.size;
  const delBtn = $('#historyDeleteSelectedBtn');
  delBtn.textContent = `删除选中（${n}）`;
  delBtn.disabled = n === 0;
  $('#historySelectAllBtn').textContent =
    n > 0 && n === total ? '取消全选' : '全选';
}

// 历史/收藏海报自愈：有些站没海报时给年龄占位图标（大大的「18」小方图），
// 历史里显示成拉伸的 18。识别（文件名占位词 / 实际小尺寸近方形图）后
// 先拉该站详情海报、再按片名多站搜索找真海报，找到更新落盘；
// 实在找不到清掉坏图显示片名首字占位。已存在的坏条目不用删历史自愈。
function isSuspiciousPic(raw) {
  const url = String(raw || '').trim();
  if (!url) return false;
  let pathPart = url;
  try { pathPart = new URL(url).pathname; } catch (_) { pathPart = url.split(/[?#]/)[0]; }
  const file = pathPart.split('/').filter(Boolean).pop() || '';
  if (/^(18|18\+|adult|age|rating|placeholder|no[-_]?pic|nopic|default|empty|blank)\.(jpe?g|png|webp|gif)$/i.test(file)) return true;
  if (/^(18[-_+.]|r18[-_+.]|age18|18禁)/i.test(file)) return true;
  if (pathPart.split('/').some((seg) => /^(18|18\+|adult|rating)$/i.test(seg))) return true;
  return /(placeholder|no[-_]?pic|nopic|default[-_]?pic|pic[-_]?default)/i.test(pathPart);
}
function isBadPosterImg(img) {
  const w = img.naturalWidth; const h = img.naturalHeight;
  if (!w || !h) return false;
  const ratio = w / h;
  return Math.max(w, h) <= 220 && ratio >= 0.75 && ratio <= 1.33;
}
const posterHealTried = new Set();
let posterHealQueue = Promise.resolve();
const posterFoundByName = new Map(); // 本次运行按片名找到的真海报，列表/历史共用
const posterFindInflight = new Map();
// 按片名多站搜索找真海报（串行队列防刷站，同片名去重+缓存）
function searchPosterByName(name, excludePic, exactOnly = false) {
  if (!name || !window.orange.searchAll) return Promise.resolve(null);
  const cached = posterFoundByName.get(name);
  if (cached && cached.pic && cached.pic !== excludePic) return Promise.resolve(cached);
  const flightKey = `search|${name}|${excludePic || ''}`;
  if (posterFindInflight.has(flightKey)) return posterFindInflight.get(flightKey);
  const task = posterHealQueue.then(async () => {
    let found = null;
    try {
      const data = unwrap(await window.orange.searchAll(name, state.siteKey, -Date.now()));
      const usable = (v) => v.pic && v.pic !== excludePic && !isSuspiciousPic(v.pic)
        && !knownPlaceholderPics().has(normalizedPicKey(v.pic));
      // 先精确片名，再模糊（去空格标点/括号后缀，如「此刻的生活」对
      // 「此刻的生活 第1季」），同名多部时优先年份一致的在精确轮已命中
      for (const g of data.groups || []) {
        const hit = (g.list || []).find((v) => v.name === name && usable(v));
        if (hit) { found = hit; break; }
      }
      if (!found && !exactOnly) {
        const norm = (s) => String(s || '').replace(/[\s·・:：\-—_【】\[\]()（）]/g, '').toLowerCase();
        const target = norm(name);
        for (const g of data.groups || []) {
          const hit = (g.list || []).find((v) => usable(v)
            && (norm(v.name) === target || norm(v.name).startsWith(target)));
          if (hit) { found = hit; break; }
        }
      }
    } catch (_) { /* 搜不到就干净占位 */ }
    if (found) posterFoundByName.set(name, found);
    return found;
  }).catch(() => null);
  posterHealQueue = task.then(() => {}, () => {});
  posterFindInflight.set(flightKey, task);
  task.then(() => posterFindInflight.delete(flightKey));
  return task;
}
// 共用找图：先拉该站详情海报，再按片名多站搜索找真海报。
// 列表空白海报与历史「18」占位都走这一套。
function findBetterPoster(item) {
  const nameKey = item.name || '';
  if (nameKey && posterFoundByName.has(nameKey)
    && posterFoundByName.get(nameKey).pic !== item.pic) {
    return Promise.resolve(posterFoundByName.get(nameKey));
  }
  const flightKey = `${item.siteKey}|${item.id}|${item.pic || ''}`;
  if (posterFindInflight.has(flightKey)) return posterFindInflight.get(flightKey);
  const task = (async () => {
    if (item.siteKey && item.id) {
      try {
        const vod = unwrap(await window.orange.detail(item.siteKey, item.id));
        if (vod && vod.pic && vod.pic !== item.pic && !isSuspiciousPic(vod.pic)) {
          if (nameKey) posterFoundByName.set(nameKey, vod);
          return vod;
        }
      } catch (_) { /* 站不在当前配置/详情失败，走多站搜索 */ }
    }
    return searchPosterByName(item.name, item.pic);
  })().catch(() => null);
  posterFindInflight.set(flightKey, task);
  task.then(() => posterFindInflight.delete(flightKey));
  return task;
}
function healSavedPoster(item, view) {
  const key = `${view}|${item.siteKey}|${item.id}|${item.pic || ''}`;
  if (posterHealTried.has(key)) return;
  // 自愈失败只退避 10 分钟防刷站，不再 7 天锁死：下次打开再试，
  // 成功才打长期标记（2026-12-26 只剩一个「18」治不好的教训）
  if (item.picHealFailedAt && Date.now() - item.picHealFailedAt < 10 * 60 * 1000) return;
  posterHealTried.add(key);
  findBetterPoster(item).then((found) => {
    if (found) {
      item.pic = found.pic;
      item.picProxy = found.picProxy || '';
      delete item.picHealFailedAt;
    } else {
      item.pic = '';
      item.picProxy = '';
      item.picHealFailedAt = Date.now();
    }
    window.orange.setStore(view === 'favorites'
      ? { favorites: state.favorites } : { history: state.history });
    if (state.currentView === view && !state.miniDesktop) renderSaved(view);
  }).catch(() => {});
}

// 历史海报详情校正（2026-12-26 真机：大「18」是正常尺寸、正常加载的图，
// 文件名/尺寸识别根本不触发，上一版自愈没命中）。换思路不靠识别占位图：
// 打开历史页后台逐条拉详情（主进程有详情缓存），详情海报与历史不同就
// 原地换图落盘；详情同图且可疑（无图/占位名/多条共用同一图/小方图）
// 再按片名搜索，找不到首字占位不留大「18」。校正打标记，7 天内不重复拉。
const HISTORY_PIC_CHECK_TTL = 7 * 24 * 3600 * 1000;
const historyPicCheckInflight = new Set();
const historyPicCheckQueue = [];
let historyPicCheckActive = 0;
let historyPersistTimer = null;
function normalizedPicKey(pic) {
  const url = String(pic || '').trim();
  if (!url) return '';
  try { const u = new URL(url); return u.origin + u.pathname; } catch (_) {
    return url.split(/[?#]/)[0];
  }
}
// 已确认的站方占位图黑名单（持久化）：其它条目治好后只剩一条时，
// 它不再「多条共用」，靠黑名单仍认得出，不会漏网（最后一个「18」）
function knownPlaceholderPics() {
  return new Set(state.placeholderPics || []);
}
function rememberPlaceholderPics(keys) {
  const merged = [...new Set([...(state.placeholderPics || []), ...keys])].slice(-200);
  if (merged.length === (state.placeholderPics || []).length) return;
  state.placeholderPics = merged;
  window.orange.setStore({ placeholderPics: merged });
}
// 同一张图被 2 部以上不同片名共用 = 站方占位图（如大「18」），真海报不会这样
function sharedHistoryPics(list) {
  const byPic = new Map();
  for (const v of list || []) {
    const key = normalizedPicKey(v.pic);
    if (!key) continue;
    if (!byPic.has(key)) byPic.set(key, new Set());
    byPic.get(key).add(v.name || '');
  }
  const shared = new Set();
  for (const [key, names] of byPic) if (names.size >= 2) shared.add(key);
  return shared;
}
function historyPicSuspicious(item, shared) {
  return !item.pic || isSuspiciousPic(item.pic) || !!item.picBadDimension
    || knownPlaceholderPics().has(normalizedPicKey(item.pic))
    || (shared && shared.has(normalizedPicKey(item.pic)));
}
const HISTORY_PIC_CHECK_VERSION = 2;
function historyPicNeedsCheck(item, shared) {
  if (!item.siteKey || !item.id) return false;
  const now = Date.now();
  // 失败只退避 10 分钟：仍占位/无图的条目下次打开历史页再试，不锁死
  if (item.picHealFailedAt && now - item.picHealFailedAt < 10 * 60 * 1000
    && historyPicSuspicious(item, shared)) return false;
  if (historyPicSuspicious(item, shared)) return true;
  // 校正逻辑升级后旧标记作废复查一次：上一版把最后一个「18」误判
  // 正常并打了 7 天标记，靠版本号强制再查（详情同图也按片名搜一轮）
  if (item.picCheckV !== HISTORY_PIC_CHECK_VERSION) return true;
  if (item.picCheckedAt && item.picCheckedPic === item.pic
    && now - item.picCheckedAt < HISTORY_PIC_CHECK_TTL) return false;
  if (item.picCheckFailedAt && now - item.picCheckFailedAt < 10 * 60 * 1000) return false;
  return true;
}
function persistHistorySoon() {
  clearTimeout(historyPersistTimer);
  historyPersistTimer = setTimeout(() => {
    window.orange.setStore({ history: state.history });
  }, 400);
}
function refreshSavedCardPoster(view, item) {
  if (state.currentView !== view || state.miniDesktop) return;
  const grid = $(view === 'favorites' ? '#favGrid' : '#historyGrid');
  if (!grid) return;
  const el = [...grid.querySelectorAll('.card')]
    .find((c) => c.dataset.savedKey === historyKey(item));
  const poster = el && el.querySelector('.poster');
  if (!poster) return;
  const fb = poster.querySelector('.poster-fallback');
  let img = poster.querySelector('img');
  if (item.pic) {
    if (fb) fb.remove();
    if (!img) {
      img = document.createElement('img');
      img.alt = '';
      poster.prepend(img);
    }
    img.style.visibility = '';
    img.dataset.stage = 'found'; // 校正过的图不再触发找图回退
    img.dataset.fallback = '';
    const src = item.picProxy || item.pic;
    if (img.getAttribute('src') !== src) img.src = src;
  } else {
    if (img) img.remove();
    if (!fb) {
      const sp = document.createElement('span');
      sp.className = 'poster-fallback';
      sp.textContent = (item.name || '橙').slice(0, 1);
      poster.prepend(sp);
    }
  }
}
function applyHistoryPoster(item, found) {
  item.pic = found.pic;
  item.picProxy = found.picProxy || '';
  delete item.picHealFailedAt;
  delete item.picBadDimension;
  item.picCheckedAt = Date.now();
  item.picCheckedPic = item.pic;
  item.picCheckV = HISTORY_PIC_CHECK_VERSION;
  delete item.picCheckFailedAt;
  window.orange.setStore({ history: state.history });
  refreshSavedCardPoster('history', item);
}
async function checkHistoryPoster(task) {
  const findCurrent = () => state.history.find(
    (h) => h.siteKey === task.siteKey && h.id === task.id);
  let item = findCurrent();
  if (!item) return; // 已被删，不复活
  if (item.pic !== task.pic && !historyPicSuspicious(item, sharedHistoryPics(state.history))) {
    item.picCheckedAt = Date.now();
    item.picCheckedPic = item.pic;
    persistHistorySoon();
    return; // 已被别的路径校正过
  }
  const suspicious = historyPicSuspicious(item, sharedHistoryPics(state.history));
  let detail = null;
  let detailFailed = false;
  try {
    detail = unwrap(await window.orange.detail(task.siteKey, task.id));
  } catch (_) { detailFailed = true; }
  item = findCurrent();
  if (!item) return;
  if (item.pic !== task.pic && !historyPicSuspicious(item, sharedHistoryPics(state.history))) {
    item.picCheckedAt = Date.now();
    item.picCheckedPic = item.pic;
    persistHistorySoon();
    return;
  }
  // 详情图本身是多条共用的占位图时别换：正常海报不能被占位图覆盖。
  // 用调度时快照判：别的条目先校正完，共用图会从历史里消失，竞态下仍要认
  const detailPicBad = detail && detail.pic && (isSuspiciousPic(detail.pic)
    || knownPlaceholderPics().has(normalizedPicKey(detail.pic))
    || (task.sharedPics || []).includes(normalizedPicKey(detail.pic))
    || sharedHistoryPics(state.history).has(normalizedPicKey(detail.pic)));
  if (detail && detail.pic && !detailPicBad
    && normalizedPicKey(detail.pic) !== normalizedPicKey(item.pic)) {
    applyHistoryPoster(item, detail);
    return;
  }
  if (!suspicious) {
    // 旧版标记条目复查：详情同图也按片名搜一轮——最后一个「18」就是
    // 详情同图、又不再多条共用，被误判正常锁住的。搜到不同真海报就换，
    // 搜不到保留原图（正常海报不误清），打新版标记
    if (item.picCheckV !== HISTORY_PIC_CHECK_VERSION && !detailFailed) {
      const found = await searchPosterByName(item.name, item.pic, true);
      item = findCurrent();
      if (!item) return;
      if (found && normalizedPicKey(found.pic) !== normalizedPicKey(item.pic)) {
        // 旧图被证实是占位（同名真海报在别站）：记黑名单防同类残留
        rememberPlaceholderPics([normalizedPicKey(item.pic)]);
        applyHistoryPoster(item, found);
        return;
      }
    }
    // 详情同图/无图/拉不到但现有海报不像占位：保留，打标记别每次都拉
    if (detailFailed) item.picCheckFailedAt = Date.now();
    else {
      item.picCheckedAt = Date.now();
      item.picCheckedPic = item.pic;
      item.picCheckV = HISTORY_PIC_CHECK_VERSION;
      delete item.picCheckFailedAt;
    }
    persistHistorySoon();
    return;
  }
  // 详情也是那张坏图或拉不到：按片名多站搜索找真海报
  const found = await searchPosterByName(item.name, item.pic);
  item = findCurrent();
  if (!item) return;
  if (found) {
    if (item.pic) rememberPlaceholderPics([normalizedPicKey(item.pic)]);
    applyHistoryPoster(item, found);
    return;
  }
  // 找不到宁可首字占位，也不继续显示大「18」
  item.pic = '';
  item.picProxy = '';
  delete item.picBadDimension;
  item.picHealFailedAt = Date.now();
  item.picCheckedAt = Date.now();
  item.picCheckedPic = '';
  item.picCheckV = HISTORY_PIC_CHECK_VERSION;
  window.orange.setStore({ history: state.history });
  refreshSavedCardPoster('history', item);
}
function pumpHistoryPicChecks() {
  while (historyPicCheckActive < 3 && historyPicCheckQueue.length) {
    const task = historyPicCheckQueue.shift();
    historyPicCheckActive += 1;
    checkHistoryPoster(task).catch(() => {}).finally(() => {
      historyPicCheckActive -= 1;
      historyPicCheckInflight.delete(task.key);
      pumpHistoryPicChecks();
    });
  }
}
function scheduleHistoryPosterChecks(list) {
  const shared = sharedHistoryPics(list);
  if (shared.size) rememberPlaceholderPics([...shared]);
  for (const item of list || []) {
    if (!historyPicNeedsCheck(item, shared)) continue;
    const key = `${item.siteKey}|${item.id}`;
    if (historyPicCheckInflight.has(key)) continue;
    historyPicCheckInflight.add(key);
    historyPicCheckQueue.push({
      key, siteKey: item.siteKey, id: item.id, name: item.name, pic: item.pic,
      sharedPics: [...shared],
    });
  }
  pumpHistoryPicChecks();
}
function renderSaved(view) {
  const all = view === 'favorites' ? state.favorites : state.history;
  const list = visibleSaved(all); // 只显示当前配置的，别的配置隐藏不删
  const grid = $(view === 'favorites' ? '#favGrid' : '#historyGrid');
  const empty = $(view === 'favorites' ? '#favEmpty' : '#historyEmpty');
  grid.innerHTML = list.map((v, j) => cardHtml(v, savedSiteName(v), j)).join('');
  empty.textContent = all.length && !list.length
    ? (view === 'favorites'
      ? '当前配置下还没有收藏（其他配置的收藏已隐藏）'
      : '当前配置下还没有观看记录（其他配置的记录已隐藏）')
    : (view === 'favorites' ? '还没有收藏' : '还没有观看记录');
  empty.classList.toggle('hidden', list.length > 0);
  if (view === 'history') {
    $('#clearHistoryBtn').classList.toggle('hidden', list.length === 0);
    $('#selectHistoryBtn').classList.toggle('hidden', list.length === 0);
    if (!list.length) exitHistorySelectMode();
    updateHistorySelectBar();
  }
  grid.querySelectorAll('.card').forEach((el, i) => {
    el.dataset.savedKey = historyKey(list[i]);
    if (view === 'history' && historySelectMode) {
      const selected = historySelected.has(historyKey(list[i]));
      el.classList.add('selectable');
      el.classList.toggle('selected', selected);
      const check = document.createElement('span');
      check.className = 'select-check';
      check.textContent = selected ? '✓' : '';
      el.appendChild(check);
    }
    // 历史有站源 id 的走详情校正队列；没 id 的/收藏走旧自愈按名找图
    if ((!list[i].pic || isSuspiciousPic(list[i].pic))
      && (view !== 'history' || !list[i].siteKey || !list[i].id)) {
      healSavedPoster(list[i], view);
    }
    bindPosterFallback(el, list[i], list[i].siteKey, () => {
      delete list[i].picHealFailedAt;
      if (view === 'history') {
        list[i].picCheckedAt = Date.now();
        list[i].picCheckedPic = list[i].pic;
      }
      window.orange.setStore(view === 'favorites'
        ? { favorites: state.favorites } : { history: state.history });
    }, view === 'history' && list[i].siteKey && list[i].id ? () => {
      list[i].picBadDimension = true;
      scheduleHistoryPosterChecks(visibleSaved(state.history));
    } : null);
    bindLongPressSearch(el, list[i] && list[i].name,
      () => !(view === 'history' && historySelectMode));
    el.addEventListener('click', () => {
      if (view === 'history' && historySelectMode) {
        const key = historyKey(list[i]);
        if (historySelected.has(key)) historySelected.delete(key);
        else historySelected.add(key);
        renderSaved('history');
        return;
      }
      openDetail(list[i].siteKey, list[i]);
    });
  });
  // 历史/收藏下一屏海报空闲预加载（首屏 24 张 eager 先出，往下滚命中缓存）
  schedulePosterPreload(list, 0, gridRenderToken);
  // 打开历史页后台逐条详情校正海报（限流 3 路）：延到空闲再跑，
  // 别跟首屏海报抢带宽（真机历史页海报慢有一半是校正请求在抢）
  if (view === 'history') {
    const runChecks = () => { if (state.currentView === 'history') scheduleHistoryPosterChecks(list); };
    if (window.requestIdleCallback) requestIdleCallback(runChecks, { timeout: 2500 });
    else setTimeout(runChecks, 1200);
  }
}

// ---------- 事件 ----------
document.querySelectorAll('.nav').forEach((el) => {
  el.addEventListener('click', () => {
    const view = el.dataset.view;
    if (view === 'favorites' || view === 'history') { if (showView(view) !== 'mini') renderSaved(view); }
    else showView(view);
  });
});
$('#clearHistoryBtn').addEventListener('click', () => {
  const visible = visibleSaved(state.history);
  if (!visible.length) return;
  if (!window.confirm(`清空当前配置的观看记录？\n共 ${visible.length} 条，清空后不能恢复。其他配置的记录保留。`)) return;
  state.history = state.history.filter((v) => !savedInCurrentConfig(v));
  exitHistorySelectMode();
  window.orange.setStore({ history: state.history });
  renderSaved('history');
  toast('观看记录已清空');
});
$('#selectHistoryBtn').addEventListener('click', () => {
  historySelectMode = true;
  historySelected.clear();
  renderSaved('history');
});
$('#historySelectCancelBtn').addEventListener('click', () => {
  exitHistorySelectMode();
  renderSaved('history');
});
$('#historySelectAllBtn').addEventListener('click', () => {
  const visible = visibleSaved(state.history);
  if (historySelected.size === visible.length) historySelected.clear();
  else visible.forEach((v) => historySelected.add(historyKey(v)));
  renderSaved('history');
});
$('#historyDeleteSelectedBtn').addEventListener('click', () => {
  const n = historySelected.size;
  if (!n) return;
  if (!window.confirm(`删除选中的 ${n} 条观看记录？\n删除后不能恢复，其余记录保留。`)) return;
  state.history = state.history.filter((v) => !historySelected.has(historyKey(v)));
  exitHistorySelectMode();
  window.orange.setStore({ history: state.history });
  renderSaved('history');
  toast(`已删除 ${n} 条观看记录`);
});
$('#siteSelect').addEventListener('change', (e) => { state.homeTouched = true; syncSiteSelectLabel(); openSite(e.target.value); });
// 站源自定义下拉：与搜索面板同一套白底简约风，不用系统原生下拉
// （大字蓝色选中条与界面不搭，2026-12-26 Gong）。隐藏 select 仍是
// 状态持有者，换站逻辑不变；打开自动滚到当前站，键盘上下+回车可选。
function syncSiteSelectLabel() {
  const select = $('#siteSelect');
  const opt = select.options[select.selectedIndex];
  if (opt) $('#siteSelectLabel').textContent = opt.textContent;
}
function closeSitePanel() {
  $('#sitePanel').classList.add('hidden');
  $('#siteSelectBtn').classList.remove('open');
}
function openSitePanel() {
  const select = $('#siteSelect');
  const panel = $('#sitePanel');
  hideSearchPanel();
  panel.innerHTML = [...select.options].map((o) =>
    `<button class="site-row${o.value === select.value ? ' active' : ''}" type="button" role="option" data-key="${esc(o.value)}" ${o.disabled ? 'disabled' : ''} title="${esc(o.textContent)}"><span>${esc(o.textContent)}</span></button>`).join('');
  panel.classList.remove('hidden');
  $('#siteSelectBtn').classList.add('open');
  const active = panel.querySelector('.site-row.active');
  if (active) active.scrollIntoView({ block: 'center' });
}
function pickSite(key) {
  const select = $('#siteSelect');
  closeSitePanel();
  if (select.value === key) { syncSiteSelectLabel(); return; }
  select.value = key;
  select.dispatchEvent(new Event('change'));
}
$('#siteSelectBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  if ($('#sitePanel').classList.contains('hidden')) openSitePanel();
  else closeSitePanel();
});
$('#sitePanel').addEventListener('click', (e) => {
  const row = e.target.closest('.site-row');
  if (row && !row.disabled) pickSite(row.dataset.key);
});
$('#siteBox').addEventListener('keydown', (e) => {
  const panel = $('#sitePanel');
  const open = !panel.classList.contains('hidden');
  if (e.key === 'Escape' && open) {
    closeSitePanel();
    $('#siteSelectBtn').focus();
  } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    if (!open) { openSitePanel(); }
    const rows = [...panel.querySelectorAll('.site-row:not(:disabled)')];
    if (!rows.length) return;
    const idx = rows.indexOf(document.activeElement);
    const next = e.key === 'ArrowDown'
      ? rows[Math.min(rows.length - 1, idx + 1)]
      : rows[Math.max(0, idx < 0 ? rows.length - 1 : idx - 1)];
    if (next) { next.focus(); next.scrollIntoView({ block: 'nearest' }); }
  } else if (e.key === 'Enter' && open
    && document.activeElement.classList.contains('site-row')) {
    e.preventDefault();
    pickSite(document.activeElement.dataset.key);
  }
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#siteBox')) closeSitePanel();
});
function openHero() {
  const vod = state.heroItems[state.heroShownIndex >= 0 ? state.heroShownIndex : state.heroIndex];
  if (!vod) return;
  if (state.tmdbMode) openTmdbCard(vod);
  else openDetail(state.siteKey, vod);
}
$('#heroPlay').addEventListener('click', openHero);
$('#heroImg').addEventListener('click', openHero);
$('#heroPoster').addEventListener('click', openHero);
$('#heroPrev').addEventListener('click', () => { heroStep(-1); startHeroTimer(); });
$('#heroNext').addEventListener('click', () => { heroStep(1); startHeroTimer(); });
$('#heroDots').addEventListener('click', (e) => {
  const el = e.target.closest('.hero-dot');
  if (!el) return;
  state.heroIndex = Number(el.dataset.i);
  renderHero();
  startHeroTimer();
});
$('#hero').addEventListener('mouseenter', stopHeroTimer);
$('#hero').addEventListener('mouseleave', startHeroTimer);
$('#speedBar').addEventListener('click', (e) => {
  const el = e.target.closest('button[data-rate]');
  if (el) setPlaybackRate(Number(el.dataset.rate));
});
$('#searchBtn').addEventListener('click', doSearch);
$('#searchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doSearch();
  else if (e.key === 'Escape') { cancelSuggest(); hideSearchPanel(); }
});
$('#searchInput').addEventListener('focus', showSearchPanel);
$('#searchInput').addEventListener('click', showSearchPanel);
$('#searchInput').addEventListener('input', showSearchPanel);
// 面板内按下鼠标不抢输入框焦点，点词/清空的 click 照常触发
$('#searchPanel').addEventListener('mousedown', (e) => e.preventDefault());
$('#searchPanel').addEventListener('click', (e) => {
  if (e.target.closest('[data-clear]')) {
    SearchHistory.clearRecent(localStorage);
    renderSearchPanel(); // 清完只剩热词；热词也没有则面板收起
    $('#searchInput').focus();
    return;
  }
  const el = e.target.closest('[data-word]');
  if (el) pickSearchWord(el.dataset.word);
});
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#searchBox')) hideSearchPanel();
});
$('#episodes').addEventListener('click', (e) => {
  const el = e.target.closest('.ep');
  if (!el) return;
  const epIndex = Number(el.dataset.i);
  const source = state.detail?.playSources[state.sourceIndex];
  const startAt = resumePositionFor(source?.name, source?.episodes[epIndex]?.name);
  playEpisode(state.sourceIndex, epIndex, new Set(), startAt);
});
$('#epRanges').addEventListener('click', (e) => {
  const el = e.target.closest('.ep-range');
  if (!el) return;
  state.epRange = Number(el.dataset.r);
  renderEpisodes();
});
// 全屏选集：全屏整个播放器容器（不是只全屏 video），选集面板在
// 容器内右侧，全屏时点右上「选集」滑出，选集后自动收起继续看。
function hideFsPanel() { $('#fsPanel')?.classList.add('hidden'); }
// 顶部条上一集/下一集：与点选集同一续播逻辑（带该集记忆进度），
// 全屏顶部条同显时同样可用
function playAdjacentEpisode(delta) {
  const target = state.epIndex + delta;
  const source = state.detail?.playSources[state.sourceIndex];
  if (!source || target < 0 || target >= source.episodes.length) return;
  const startAt = resumePositionFor(source.name, source.episodes[target]?.name);
  playEpisode(state.sourceIndex, target, new Set(), startAt);
}
$('#prevEpBtn').addEventListener('click', () => playAdjacentEpisode(-1));
$('#nextEpBtn').addEventListener('click', () => playAdjacentEpisode(1));
$('#fsEpisodesBtn').addEventListener('click', () => {
  $('#fsPanel').classList.toggle('hidden');
});
$('#fsPanelClose').addEventListener('click', hideFsPanel);
$('#fsEpisodes').addEventListener('click', (e) => {
  const el = e.target.closest('.ep');
  if (!el) return;
  hideFsPanel();
  const epIndex = Number(el.dataset.i);
  const source = state.detail?.playSources[state.sourceIndex];
  const startAt = resumePositionFor(source?.name, source?.episodes[epIndex]?.name);
  playEpisode(state.sourceIndex, epIndex, new Set(), startAt);
});
$('#fsEpRanges').addEventListener('click', (e) => {
  const el = e.target.closest('.ep-range');
  if (!el) return;
  state.epRange = Number(el.dataset.r);
  renderEpisodes();
});
// 全屏顶部条（含选集）与底部原生控制条同显同藏（Gong 2026-12-30）：
// 鼠标任意移动/点击/按键两条一起显（原生条靠 Chromium 自己响应
// mousemove），停 3 秒一起藏；选集面板开着/鼠标停在顶部条或面板上/
// 键盘焦点在条上/已暂停时不藏。
// 注意不能用 :focus-within 判断——鼠标点「全屏」后按钮焦点会一直留在
// 条里，旧逻辑因此无限续期，底部藏了右上角还挂着（Gong 真机反馈）。
// 唤回监听挂 document 捕获阶段：全屏时鼠标事件目标可能是 video
// 原生控件的 shadow DOM，只挂 playerWrap 有时收不到，顶部条藏了
// 就再也不回来、没法选集（Gong 真机反馈）。
let speedBarTimer = null;
function showSpeedBar() {
  const wrap = $('#playerWrap');
  wrap.classList.add('controls-visible');
  clearTimeout(speedBarTimer);
  if (!document.fullscreenElement) return;
  speedBarTimer = setTimeout(() => {
    const panel = $('#fsPanel');
    const panelOpen = !panel.classList.contains('hidden');
    const bar = $('#speedBar');
    if (panelOpen || panel.matches(':hover')
      || bar.matches(':hover') || bar.matches(':focus-visible')
      || $('#player').paused) {
      showSpeedBar(); // 还在用，续 3 秒再判
      return;
    }
    wrap.classList.remove('controls-visible');
  }, 3000);
}
let lastPointerMoveAt = 0;
['mousemove', 'pointermove'].forEach((ev) => {
  document.addEventListener(ev, () => {
    lastPointerMoveAt = Date.now();
    if (document.fullscreenElement) showSpeedBar();
    retryPendingFsSwap();
  }, true);
});
$('#playerWrap').addEventListener('click', () => {
  if (document.fullscreenElement) showSpeedBar();
});
// 三条全屏路统一走容器全屏（2026-12-30 Gong 真机 106：双击和右下角
// 原生小图标全屏都没有顶部条，只有顶部「全屏」按钮有）。根因：双击/
// 原生按钮是 Chromium 原生控件把 video 单独全屏，事后在
// fullscreenchange 里再换容器，真机上换不过去（本地 Linux 瞬时过渡能
// 换、Windows 过渡慢激活失效），且 video+容器叠成全屏栈退出还会弹回。
// 修法：在捕获阶段、事件到达原生控件 shadow DOM 之前拦下双击和原生
// 全屏按钮的点击，自己对容器 requestFullscreen，video 永远不单独全屏。
function togglePlayerFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else $('#playerWrap').requestFullscreen().catch(() => toast('全屏失败'));
}
document.addEventListener('dblclick', (e) => {
  if (state.miniDesktop) return;
  const wrap = $('#playerWrap');
  if (!wrap.contains(e.target) || e.target.closest('#speedBar, #fsPanel, #bottomBar')) return;
  e.preventDefault();
  e.stopPropagation();
  togglePlayerFullscreen();
}, true);
// 自绘底部控制条（原生 controls 已删）：播放/进度/时间/音量/全屏。
// 全屏按钮走容器全屏，顶部条同显同藏；点画面播放/暂停同原生习惯。
function updateBottomBar() {
  const v = $('#player');
  $('#bbPlay').innerHTML = v.paused
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/></svg>';
  $('#bbMute').innerHTML = (v.muted || v.volume === 0)
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16 9l6 6M22 9l-6 6" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>';
  const dur = Number.isFinite(v.duration) ? v.duration : 0;
  $('#bbTime').textContent = `${fmtTime(v.currentTime)} / ${fmtTime(dur)}`;
  if (document.activeElement !== $('#bbSeek')) {
    $('#bbSeek').value = dur > 0 ? String(Math.round((v.currentTime / dur) * 1000)) : '0';
  }
  // 原生观感细条：已播白色填充比例
  $('#bbSeek').style.setProperty('--p', `${Number($('#bbSeek').value) / 10}%`);
  $('#bbVolume').style.setProperty('--p', `${v.muted ? 0 : Math.round(v.volume * 100)}%`);
  $('#playerWrap').classList.toggle('is-paused', v.paused);
}
$('#bbPlay').addEventListener('click', () => {
  const v = $('#player');
  userTogglePlay(v);
});
$('#bbSeek').addEventListener('input', (e) => {
  e.target.style.setProperty('--p', `${Number(e.target.value) / 10}%`);
  const v = $('#player');
  if (Number.isFinite(v.duration) && v.duration > 0) {
    v.currentTime = (Number(e.target.value) / 1000) * v.duration;
  }
});
$('#bbMute').addEventListener('click', () => { $('#player').muted = !$('#player').muted; updateBottomBar(); });
$('#bbVolume').addEventListener('input', (e) => {
  const v = $('#player');
  v.volume = Number(e.target.value) / 100;
  v.muted = v.volume === 0;
  updateBottomBar();
});
$('#bbFullscreen').addEventListener('click', togglePlayerFullscreen);
$('#player').addEventListener('click', () => {
  if (state.miniDesktop) return;
  const v = $('#player');
  userTogglePlay(v);
});
['play', 'pause', 'timeupdate', 'loadedmetadata', 'durationchange', 'volumechange', 'emptied']
  .forEach((ev) => $('#player').addEventListener(ev, updateBottomBar));
updateBottomBar();
document.addEventListener('keydown', (e) => {
  if (document.fullscreenElement && e.key !== 'Escape') showSpeedBar();
});
$('#speedBar').addEventListener('mouseenter', showSpeedBar);
// 点完条上按钮立刻释放焦点并重启计时，别让焦点把条钉住不藏
$('#speedBar').addEventListener('click', (e) => {
  e.target.closest('button')?.blur();
  if (document.fullscreenElement) showSpeedBar();
});
// 分辨率跟实际画面走：元数据到、HLS 切档改尺寸都刷新
['loadedmetadata', 'resize', 'playing'].forEach((ev) =>
  $('#player').addEventListener(ev, updateVideoResolution));
// 离开播放页时还在加载、出画面后才冒小窗续播
$('#player').addEventListener('playing', () => {
  if (state.currentView !== 'detail' && !state.miniDesktop) enterMiniPlayer({ view: state.currentView });
});
$('#player').addEventListener('emptied', clearVideoResolution);
$('#fullscreenBtn').addEventListener('click', togglePlayerFullscreen);
// 兜底：万一 video 还是单独全屏了（拦截没覆盖的入口），把全屏元素
// 换成容器；换失败就记下，下次鼠标动/按键（有用户激活）再重试。
let pendingFsSwap = false;
function retryPendingFsSwap() {
  if (!pendingFsSwap || document.fullscreenElement !== $('#player')) return;
  pendingFsSwap = false;
  $('#playerWrap').requestFullscreen()
    .then(() => showSpeedBar())
    .catch(() => { pendingFsSwap = true; });
}
// 刚起播就进全屏黑屏有声音、退出再进就好（Gong 真机）：首次全屏
// video 图层没重绘。进全屏强制合成层重绘一次；若 1.5 秒还没呈现
// 过一帧（requestVideoFrameCallback 没回调）而声音在走，暂停再播
// 踢一下解码器呈现。只在真没帧时踢，正常播放不受影响。
function nudgeVideoRepaint() {
  const v = $('#player');
  v.style.opacity = '0.99';
  requestAnimationFrame(() => requestAnimationFrame(() => { v.style.opacity = ''; }));
  if (!v.requestVideoFrameCallback || v.paused) return;
  let presented = false;
  v.requestVideoFrameCallback(() => { presented = true; });
  setTimeout(() => {
    if (presented || !document.fullscreenElement || v.paused || v.readyState < 2) return;
    v.pause();
    v.play().catch(() => {});
  }, 1500);
}
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement === $('#player')) {
    pendingFsSwap = true;
    retryPendingFsSwap();
    return;
  }
  pendingFsSwap = false;
  const fs = Boolean(document.fullscreenElement);
  if (fs) nudgeVideoRepaint();
  $('#fullscreenBtn').textContent = fs ? '退出全屏' : '全屏';
  $('#fullscreenBtn').blur(); // 焦点别留在条里钉住不藏
  // 点原生控制条全屏按钮进全屏后，焦点留在 shadow DOM 按钮上
  // （真机照片黄色焦点框），空格会激活它退出全屏。移走焦点当
  // 第二道保险，主进程拦截是第一道（见空格暂停处）。
  if (document.activeElement === $('#player')) $('#player').blur();
  if (fs) showSpeedBar();
  else {
    hideFsPanel();
    clearTimeout(speedBarTimer);
    $('#playerWrap').classList.remove('controls-visible');
  }
});
// B 站式小窗控制：中间上一集/暂停/下一集大圆钮，底部进度条+时间+全屏，
// 悬停显示。系统画中画窗口由系统绘制，这套只在 App 内小窗生效。
function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60); const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
// 小窗上下中间同显同藏：鼠标动一起出，停 2.5 秒一起藏，暂停常显
let miniChromeTimer = null;
function showMiniChrome() {
  const box = $('#miniPlayer');
  if (!box) return;
  box.classList.add('show-chrome');
  clearTimeout(miniChromeTimer);
  miniChromeTimer = setTimeout(() => {
    if (!$('#player').paused) box.classList.remove('show-chrome');
  }, 2500);
}
$('#miniPlayer').addEventListener('mousemove', showMiniChrome);
$('#miniPlayer').addEventListener('mouseleave', () => {
  if (!$('#player').paused) $('#miniPlayer').classList.remove('show-chrome');
});
function updateMiniControls() {
  const video = $('#player');
  const playBtn = $('#miniPlayPause');
  if (!playBtn) return;
  playBtn.innerHTML = video.paused
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor" stroke="none"/></svg>';
  const dur = Number.isFinite(video.duration) ? video.duration : 0;
  $('#miniTime').textContent = `${fmtTime(video.currentTime)} / ${fmtTime(dur)}`;
  $('#miniProgressFill').style.width = dur > 0
    ? `${Math.min(100, (video.currentTime / dur) * 100)}%` : '0%';
  const eps = state.detail?.playSources[state.sourceIndex]?.episodes || [];
  $('#miniPrev').disabled = state.epIndex <= 0;
  $('#miniNext').disabled = state.epIndex < 0 || state.epIndex >= eps.length - 1;
  if (video.paused && state.miniPlayer) showMiniChrome();
}
$('#miniPlayPause').addEventListener('click', () => {
  const video = $('#player');
  userTogglePlay(video);
});
$('#miniPrev').addEventListener('click', () => {
  if (state.epIndex > 0) playEpisode(state.sourceIndex, state.epIndex - 1);
});
$('#miniNext').addEventListener('click', () => {
  const eps = state.detail?.playSources[state.sourceIndex]?.episodes || [];
  if (state.epIndex < eps.length - 1) playEpisode(state.sourceIndex, state.epIndex + 1);
});
$('#miniFullscreen').addEventListener('click', () => {
  if (state.miniDesktop && window.orange.fullscreenMini) {
    window.orange.fullscreenMini().catch(() => toast('全屏失败'));
  } else {
    $('#playerWrap').requestFullscreen().catch(() => toast('全屏失败'));
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.miniDesktop && window.orange.exitFullscreenMini) {
    window.orange.exitFullscreenMini().catch(() => {});
  }
}, true);
// 小窗进度条：点哪跳哪，也能按住拖动（拖动时不触发拖窗）
$('#miniProgress').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const bar = e.currentTarget;
  const seek = (ev) => {
    const video = $('#player');
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    const rect = bar.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
    video.currentTime = ratio * video.duration;
    updateMiniControls();
  };
  seek(e);
  const move = (ev) => seek(ev);
  const up = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', up);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
  e.preventDefault();
});
['play', 'pause', 'timeupdate', 'loadedmetadata', 'durationchange'].forEach((ev) =>
  $('#player').addEventListener(ev, () => { updateMiniControls(); saveProgress(ev === 'pause'); }));
// 片头/片尾跳过（2026-12-29 Gong 要求，与手机版同行为）：倍速条上
// 点「片头/片尾」按当前进度直接设（片头=当前秒数，片尾=距结尾剩余
// 秒数），右键取消（手机版是长按）；按剧名记 localStorage，每集只
// 跳一次。片头刚设定的本集不立刻跳；片尾当集生效：设定瞬间已在
// 片尾区内不立刻切（防误触发），播放位置回到片尾点之前（剩余明显
// 大于设定值）即重新武装，本集播到片尾点切下一集。片尾切下一集走
// playEpisode 并清 activePlayKey，旧流 ended 不会再跳一集；最后一集
// 不切、播完自然停住。
let introSkippedKey = '';
let outroSkippedKey = '';
function skipShowName() { return state.detail?.name || ''; }
function skipSec(intro) {
  const v = Number(localStorage.getItem(SkipIntroOutro.skipKey(intro, skipShowName())));
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}
function refreshSkipLabels() {
  $('#skipIntroBtn').textContent = `片头·${SkipIntroOutro.formatSkipTime(skipSec(true))}`;
  $('#skipOutroBtn').textContent = `片尾·${SkipIntroOutro.formatSkipTime(skipSec(false))}`;
}
function skipEpisodeKey() {
  return state.currentPlayKey || `${skipShowName()}|${state.epIndex}`;
}
function setSkipDirect(intro) {
  const video = $('#player');
  if (state.epIndex < 0 || !skipShowName()) { toast('先选一集开始播放再设'); return; }
  const dur = video.duration;
  if (!intro && !(Number.isFinite(dur) && dur > 0)) {
    toast('还没拿到总时长，稍等再设片尾'); return;
  }
  const sec = intro ? Math.floor(video.currentTime || 0)
    : Math.max(0, Math.floor(dur - (video.currentTime || 0)));
  localStorage.setItem(SkipIntroOutro.skipKey(intro, skipShowName()), String(sec));
  if (intro) introSkippedKey = skipEpisodeKey();
  else outroSkippedKey = skipEpisodeKey();
  toast(sec > 0
    ? `已设${intro ? '片头' : '片尾'}：${SkipIntroOutro.formatSkipTime(sec)}（本剧${intro ? '' : '，本集播到片尾点切下一集'}，右键取消）`
    : `已取消${intro ? '片头' : '片尾'}跳过`);
  refreshSkipLabels();
}
function clearSkip(intro) {
  localStorage.setItem(SkipIntroOutro.skipKey(intro, skipShowName()), '0');
  toast(`已取消${intro ? '片头' : '片尾'}跳过`);
  refreshSkipLabels();
}
$('#skipIntroBtn').addEventListener('click', () => setSkipDirect(true));
$('#skipOutroBtn').addEventListener('click', () => setSkipDirect(false));
$('#skipIntroBtn').addEventListener('contextmenu', (e) => { e.preventDefault(); clearSkip(true); });
$('#skipOutroBtn').addEventListener('contextmenu', (e) => { e.preventDefault(); clearSkip(false); });
function applySkipIntroOutro() {
  const video = $('#player');
  if (state.epIndex < 0 || !skipShowName()) return;
  // 切集/换线加载中旧流还在播：只对真正出画的当前集跳，
  // 否则片尾切集后旧流 timeupdate 会连环再跳一集
  if (!state.activePlayKey || state.activePlayKey !== state.currentPlayKey) return;
  const key = skipEpisodeKey();
  // 片尾当集生效：刚设定时 outroSkippedKey 挡住本集防立刻误切；
  // 位置回到片尾点之前（剩余明显大于设定值）就解除挡住重新武装
  if (SkipIntroOutro.shouldRearmOutro({
    remain: video.duration - video.currentTime,
    outro: skipSec(false),
    blocked: outroSkippedKey === key,
  })) outroSkippedKey = '';
  const decision = SkipIntroOutro.decide({
    pos: video.currentTime, dur: video.duration,
    intro: skipSec(true), outro: skipSec(false),
    introDone: introSkippedKey === key,
    outroDone: outroSkippedKey === key,
    playing: !video.paused && !video.ended,
  });
  if (!decision) return;
  if (decision.action === 'intro') {
    introSkippedKey = key;
    video.currentTime = decision.seekTo;
    toast('已跳过片头');
    return;
  }
  outroSkippedKey = key;
  const eps = state.detail?.playSources[state.sourceIndex]?.episodes || [];
  if (state.epIndex >= eps.length - 1) return; // 最后一集不切，播完停住
  toast('跳过片尾，下一集');
  saveProgress(true);
  state.activePlayKey = ''; // 旧流 ended 不再触发自动下一集，不重复跳
  playEpisode(state.sourceIndex, state.epIndex + 1);
}
$('#player').addEventListener('timeupdate', applySkipIntroOutro);

// 自动播放下一集：一集自然播完切同线路下一集，最后一集停住。
// 正常页/全屏/小窗/转码都是同一个 video 元素，一处监听全覆盖；
// 手动暂停不触发 ended，关闭/返回停播清 activePlayKey 不误触发。
// 倍速由 attachPlayer 按 state.playbackRate 恢复，历史/进度由
// playEpisode 的 recordHistory/saveProgress 更新到新一集。
let endedRecoverKey = '';
let endedRecoverAt = 0;
$('#player').addEventListener('ended', () => {
  const v = $('#player');
  // ended 提前触发（流截断/时长写错）时离结尾还远：别跳下一集，
  // 先恢复本集续播一次；真播完（近结尾）才自动下一集
  if (Number.isFinite(v.duration) && v.duration > 60
    && v.duration - v.currentTime > 30
    && state.activePlayKey && state.activePlayKey === state.currentPlayKey
    && !(endedRecoverKey === state.currentPlayKey
      && Date.now() - endedRecoverAt < 60000)) {
    endedRecoverKey = state.currentPlayKey;
    endedRecoverAt = Date.now();
    const hint = $('#playerHint');
    if (hint) { hint.textContent = '播放中断，正在恢复…'; hint.classList.remove('hidden'); }
    playEpisode(state.sourceIndex, state.epIndex, new Set(),
      Math.max(0, Math.floor(v.currentTime || 0)), []);
    return;
  }
  const eps = state.detail?.playSources[state.sourceIndex]?.episodes || [];
  const next = AutoNext.nextEpisodeIndex({
    epIndex: state.epIndex,
    total: eps.length,
    activePlayKey: state.activePlayKey,
    currentPlayKey: state.currentPlayKey,
  });
  saveProgress(true);
  if (next >= 0) playEpisode(state.sourceIndex, next);
});
// 空格暂停/继续（Gong 2026-12-28）：全屏和播放页都生效，小窗同理。
// 焦点在搜索框/配置框/下拉等输入控件时不拦，正常打字；按钮聚焦时
// preventDefault 拦掉按钮的空格点击，只做暂停/继续，不双重触发。
// 真机失效根因（2026-12-29 复现）：焦点在 video 本身（点过画面或
// 原生控制条）时，keydown 这里暂停了，但 keyup 时原生 controls 的
// 播放按钮激活行为又把状态切回去，按下松开互相抵消、看起来没反应。
// 只拦 keydown 的 preventDefault 挡不住 keyup 的激活，必须在捕获
// 阶段把 keyup 也 preventDefault 掉，一次按键才只切一次。
// 更深一层（同日真机照片）：点原生全屏按钮进全屏，焦点留在
// shadow DOM 按钮上，空格事件根本不到页面（window 捕获也收不到），
// 直接激活按钮退出全屏，页面怎么拦都无效。主修复走主进程
// before-input-event：渲染层同步「空格该拦」状态，主进程拦下
// keydown/keyup 只回发 toggle；下面的页面监听留作兜底（主进程
// 状态没同步上时，焦点在普通按钮/body 仍能暂停）。主进程拦下时
// 页面收不到 keydown，不会双切。
function spaceCaptureWanted() {
  const t = document.activeElement;
  if (t && (t.isContentEditable
    || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return false;
  const inPlayer = document.fullscreenElement || state.miniDesktop
    || state.currentView === 'detail';
  return Boolean(inPlayer) && state.epIndex >= 0 && hasPlayableVideo();
}
function spaceToggleApplies(e) {
  if (e.code !== 'Space' && e.key !== ' ') return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const t = e.target;
  if (t && (t.isContentEditable
    || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return false;
  return spaceCaptureWanted();
}
function togglePlayPause() {
  const video = $('#player');
  userTogglePlay(video);
}
let spaceCaptureSynced = null;
function syncSpaceCapture() {
  const wanted = spaceCaptureWanted();
  if (wanted === spaceCaptureSynced) return;
  spaceCaptureSynced = wanted;
  if (window.orange.setSpaceCapture) window.orange.setSpaceCapture(wanted);
}
document.addEventListener('focusin', syncSpaceCapture);
document.addEventListener('focusout', () => setTimeout(syncSpaceCapture, 0));
document.addEventListener('fullscreenchange', syncSpaceCapture);
['playing', 'pause', 'emptied', 'ended'].forEach((ev) =>
  $('#player').addEventListener(ev, syncSpaceCapture));
setInterval(syncSpaceCapture, 500); // 切视图/切集等状态变化兜底同步
if (window.orange.onSpaceToggle) {
  window.orange.onSpaceToggle(() => {
    if (spaceCaptureWanted()) togglePlayPause();
  });
}
document.addEventListener('keydown', (e) => {
  if (e.repeat || !spaceToggleApplies(e)) return;
  e.preventDefault();
  togglePlayPause();
});
document.addEventListener('keyup', (e) => {
  if (!spaceToggleApplies(e)) return;
  e.preventDefault();
  e.stopPropagation();
}, true);
addEventListener('beforeunload', () => saveProgress(true));
addEventListener('pagehide', () => saveProgress(true));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveProgress(true);
});
$('#detailBack').addEventListener('click', backToHomeStop); // 返回=回主页停播不出小窗；顶部导航离开才小窗续播
$('#miniReturn').addEventListener('click', returnToPlayback);
$('#miniMinimize').addEventListener('click', () => minimizeMiniPlayer());
$('#miniClose').addEventListener('click', closeMiniPlayer);
// 桌面小窗拖动：按住画面/空白区域拖到桌面任意位置。渲染层只发
// 开始/移动/结束信号、不传坐标，主进程用 DIP 光标算位置并钉死尺寸
// （旧版用 e.screenX/window.screenX 算位置，Windows 显示缩放下与
// 主进程 DIP bounds 单位不一致，左右拖小窗越变越大，2026-12-26
// 真机两轮反馈）。不用 -webkit-app-region: drag——原生拖动区吃全部
// 鼠标事件，悬停同显同藏会失效。按钮与底部进度条不参与拖窗，
// 照常点击；移动超过 4px 才算拖，单击不误触；贴边 8px 留给缩放。
$('#miniPlayer').addEventListener('pointerdown', (e) => {
  if (!state.miniDesktop || e.button !== 0) return;
  if (e.target.closest('button, .mini-bottom')) return;
  const edge = 8;
  if (e.clientX < edge || e.clientY < edge
    || e.clientX > innerWidth - edge || e.clientY > innerHeight - edge) return;
  const startX = e.clientX; const startY = e.clientY;
  let dragging = false; let raf = 0;
  const flush = () => {
    raf = 0;
    if (dragging && window.orange.dragMiniMove) window.orange.dragMiniMove();
  };
  const move = (ev) => {
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
      dragging = true;
      // 主进程在此刻记录光标 DIP 与窗口 bounds，后续位移相对它算，
      // 不跳位；尺寸全程钉死起始值
      if (window.orange.dragMiniStart) window.orange.dragMiniStart();
    }
    if (!raf) raf = requestAnimationFrame(flush);
    showMiniChrome();
  };
  const up = () => {
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', up);
    if (raf) cancelAnimationFrame(raf);
    if (dragging && window.orange.dragMiniEnd) window.orange.dragMiniEnd();
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);
});
// App 内小窗（非桌面模式）拖顶部透明条移动位置
$('#miniDrag').addEventListener('pointerdown', (e) => {
  if (state.miniDesktop) return;
  if (e.target.closest('button')) return;
  const box = $('#miniPlayer');
  const rect = box.getBoundingClientRect();
  const dx = e.clientX - rect.left;
  const dy = e.clientY - rect.top;
  const move = (ev) => {
    box.style.left = `${Math.min(Math.max(0, ev.clientX - dx), innerWidth - rect.width)}px`;
    box.style.top = `${Math.min(Math.max(0, ev.clientY - dy), innerHeight - rect.height)}px`;
    box.style.right = 'auto';
    box.style.bottom = 'auto';
  };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
  addEventListener('pointermove', move);
  addEventListener('pointerup', up);
});
document.querySelector('[data-back]').addEventListener('click', () => showView('home'));
$('#loadMore').addEventListener('click', () => { loadMoreAutoBlocked = false; loadNextPage(); });
$('#favBtn').addEventListener('click', () => {
  const vod = state.detail;
  if (!vod) return;
  const exists = state.favorites.some((f) => f.siteKey === state.detailSiteKey && f.id === vod.id && savedInCurrentConfig(f));
  if (exists) {
    state.favorites = state.favorites.filter(
      (f) => !(f.siteKey === state.detailSiteKey && f.id === vod.id && savedInCurrentConfig(f)));
    toast('已取消收藏');
  } else {
    state.favorites.unshift({
      siteKey: state.detailSiteKey, siteName: siteNameForKey(state.detailSiteKey),
      configUrl: state.configUrl || '', id: vod.id, name: vod.name,
      pic: vod.pic, picProxy: vod.picProxy || '', remark: vod.remark || '',
    });
    toast('已收藏');
  }
  window.orange.setStore({ favorites: state.favorites });
  updateFavBtn();
});
// 配置框末尾记录小图标：点开/收起历史配置面板（对齐手机版）
$('#configHistoryBtn').addEventListener('click', () => {
  const panel = $('#configHistoryPanel');
  const open = panel.classList.toggle('hidden') === false;
  $('#configHistoryBtn').setAttribute('aria-expanded', String(open));
  if (open) renderConfigHistory();
});
function renderConfigHistory() {
  const box = $('#configHistory');
  if (!box) return;
  box.innerHTML = state.configHistory.length
    ? state.configHistory.map((u, i) =>
      `<div class="config-history-row"><button class="preset config-history-url" data-i="${i}" title="${esc(u)}">${esc(u)}</button>`
      + `<button class="preset config-history-del" data-i="${i}">删除</button></div>`).join('')
    : '<p class="meta">还没有历史配置地址</p>';
  box.querySelectorAll('.config-history-url').forEach((el) => {
    el.addEventListener('click', () => {
      const url = state.configHistory[Number(el.dataset.i)];
      $('#configInput').value = url;
      loadConfig(url).then(() => showView('home'));
    });
  });
  box.querySelectorAll('.config-history-del').forEach((el) => {
    el.addEventListener('click', () => {
      state.configHistory.splice(Number(el.dataset.i), 1);
      window.orange.setStore({ configHistory: state.configHistory });
      renderConfigHistory();
    });
  });
}
$('#checkUpdate').addEventListener('click', async () => {
  $('#updateInfo').textContent = '正在检查…';
  try {
    const data = unwrap(await window.orange.checkUpdate());
    const when = data.latestAt ? new Date(data.latestAt).toLocaleString('zh-CN') : '';
    $('#updateInfo').textContent = `当前版本 ${data.version}，最新版发布于 ${when}`
      + (data.size ? `（${(data.size / 1048576).toFixed(0)} MB）` : '');
  } catch (e) { $('#updateInfo').textContent = e.message; }
});
// 下载更新包走 App 内加速通道（gh.nny.de5.net 等代理优先、失败回退直连），
// 进度显示在更新信息行；安装包下完自动打开，免安装版在下载文件夹定位。
let updateDownloading = false;
if (window.orange.onUpdateProgress) {
  window.orange.onUpdateProgress((p) => {
    if (!updateDownloading) return;
    const mb = (n) => (n / 1048576).toFixed(1);
    const speed = p.speedBps ? ` · ${mb(p.speedBps)} MB/s` : '';
    const eta = p.etaSec
      ? ` · 约剩 ${p.etaSec >= 60 ? `${Math.ceil(p.etaSec / 60)} 分钟` : `${p.etaSec} 秒`}` : '';
    $('#updateInfo').textContent = p.channel === '测速中'
      ? '正在测速选最快通道…'
      : p.total
        ? `正在通过 ${p.channel} 下载… ${mb(p.received)} / ${mb(p.total)} MB`
          + `（${Math.floor(p.received * 100 / p.total)}%）${speed}${eta}`
        : `正在通过 ${p.channel} 下载… ${mb(p.received)} MB${speed}`;
  });
}
async function downloadUpdate(kind) {
  if (updateDownloading) return;
  updateDownloading = true;
  $('#downloadSetup').disabled = true;
  $('#downloadUpdate').disabled = true;
  $('#updateInfo').textContent = '正在连接加速通道下载…';
  try {
    const data = unwrap(await window.orange.downloadUpdate(kind));
    $('#updateInfo').textContent = kind === 'setup'
      ? `下载完成（${data.channel}），安装程序已打开，按提示安装即可。文件在：${data.file}`
      : `下载完成（${data.channel}），已在下载文件夹定位：${data.file}，关掉当前橙子后双击它即可`;
  } catch (e) {
    $('#updateInfo').textContent = `下载失败：${e.message}`;
  } finally {
    updateDownloading = false;
    $('#downloadSetup').disabled = false;
    $('#downloadUpdate').disabled = false;
  }
}
$('#downloadSetup').addEventListener('click', () => downloadUpdate('setup'));
$('#downloadUpdate').addEventListener('click', () => downloadUpdate('portable'));
$('#configSave').addEventListener('click', () => {
  const url = $('#configInput').value.trim();
  if (!url) { toast('先填配置地址'); return; }
  loadConfig(url).then(() => showView('home'));
});
// 只绑定带配置地址的预置按钮；检查更新/下载新版也用 .preset 样式，
// 若一并绑定会把 undefined 当配置加载并跳回首页。
document.querySelectorAll('.preset[data-url]').forEach((el) => {
  el.addEventListener('click', () => {
    if (!el.dataset.url) return;
    $('#configInput').value = el.dataset.url;
    loadConfig(el.dataset.url).then(() => showView('home'));
  });
});

// 无边框窗口控制：最小化/最大化/关闭只作用于自己窗口；
// 播放页点最小化也正常进任务栏，不变小窗（Gong 2026-12-30 定版）
$('#winMin').addEventListener('click', () => {
  if (window.orange.windowControl) {
    window.orange.windowControl('minimize').catch(() => {});
  }
});
$('#winMax').addEventListener('click', () => {
  if (window.orange.windowControl) window.orange.windowControl('maximize').catch(() => {});
});
$('#winClose').addEventListener('click', () => {
  saveProgress(true);
  if (window.orange.windowControl) window.orange.windowControl('close').catch(() => {});
});
if (window.orange.onWindowMaximized) {
  window.orange.onWindowMaximized((maximized) => {
    $('#winMax').title = maximized ? '还原' : '最大化';
    $('#winMax').setAttribute('aria-label', maximized ? '还原' : '最大化');
  });
}

// ---------- 启动 ----------
(async () => {
  try {
    const saved = unwrap(await window.orange.getStore());
    state.favorites = saved.favorites || [];
    state.history = saved.history || [];
    state.configHistory = saved.configHistory || [];
    state.lastHome = saved.lastHome || null;
    state.placeholderPics = saved.placeholderPics || [];
    // 配置还没加载完先认上次地址，历史/收藏过滤不闪别的配置的记录
    state.configUrl = saved.configUrl || '';
    renderConfigHistory();
    // 上次停在某个站就恢复那个站：TMDB 先占位（不记为上次选择），
    // 配置加载完切回上次站源；上次是 TMDB/没记录才停 TMDB
    const restoreSiteKey = saved.configUrl && state.lastHome
      && state.lastHome.configUrl === saved.configUrl
      && state.lastHome.siteKey && state.lastHome.siteKey !== '__tmdb__'
      ? state.lastHome.siteKey : '';
    $('#siteSelect').innerHTML = '<option value="__tmdb__">TMDB推荐</option>';
    openTmdb('movie', false);
    // 浏览窗口带目标页打开：view/site/q 由变小窗时传入
    const params = new URLSearchParams(location.search);
    const targetView = params.get('view') || '';
    const targetSite = params.get('site') || '';
    const targetQ = params.get('q') || '';
    if (saved.configUrl) {
      $('#configInput').value = saved.configUrl;
      await loadConfig(saved.configUrl, true, targetSite || restoreSiteKey);
    }
    if (targetSite && targetSite !== '__tmdb__' && state.siteKey !== targetSite) {
      $('#siteSelect').value = targetSite;
      await openSite(targetSite);
    } else if (targetView && targetView !== 'home' && targetView !== 'search') {
      showView(targetView);
      if (targetView === 'history') renderSaved('history');
      if (targetView === 'favorites') renderSaved('favorites');
    }
    if (targetView === 'search' && targetQ) {
      $('#searchInput').value = targetQ;
      doSearch();
    }
  } catch (e) {
    openTmdb('movie', false);
    toast(e.message);
  }
})();
