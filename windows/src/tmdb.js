'use strict';
// TMDB 热门推荐（Gong 2026-12-26：不用配置主页也有推荐，抓 TMDB）。
// TMDB 官方 API 要申请 key，这里抓 TMDB 公开热门页（主进程隐藏窗口
// 真加载，Cloudflare 校验在真浏览器里能过），只取片名/海报/评分/日期
// 做推荐展示；点海报走配置多站搜索播放，TMDB 本身不提供播放。
const TMDB_CATEGORIES = [
  { id: 'movie', name: '热门电影', url: 'https://www.themoviedb.org/movie?language=zh-CN' },
  { id: 'tv', name: '热门剧集', url: 'https://www.themoviedb.org/tv?language=zh-CN' },
  { id: 'trending', name: '本周热门', url: 'https://www.themoviedb.org/discover/movie?language=zh-CN&sort_by=popularity.desc' },
];

function tmdbCategory(id) {
  return TMDB_CATEGORIES.find((c) => c.id === id) || TMDB_CATEGORIES[0];
}

// 页面里执行的提取脚本：TMDB 卡片 .card，标题 h2 a，海报 img.poster，
// 评分 .user_score_chart[data-percent]，日期 p。海报升到 w500 清晰版。
const TMDB_EXTRACT_SCRIPT = `(() => {
  const seen = new Set();
  const out = [];
  // 新版 TMDB：数字 id 链接 + 祖先卡片里的 img.poster/h2/.release_date；
  // 旧版 .card 结构同样能被这套祖先查找覆盖
  for (const link of document.querySelectorAll('a[href^="/movie/"], a[href^="/tv/"]')) {
    const href = link.getAttribute('href') || '';
    const m = href.match(/^\\/(movie|tv)\\/(\\d+)/);
    if (!m || seen.has(m[1] + m[2])) continue;
    let card = link;
    for (let i = 0; i < 6 && card.parentElement; i++) {
      card = card.parentElement;
      if (card.querySelector('img.poster') && card.querySelector('h2')) break;
    }
    const img = card.querySelector('img.poster, img');
    const name = (card.querySelector('h2')?.textContent || img?.alt || '').trim();
    if (!img || !name) continue;
    seen.add(m[1] + m[2]);
    const src = img.getAttribute('srcset')?.split(',').pop()?.trim().split(' ')[0]
      || img.getAttribute('data-src') || img.src || '';
    const date = (card.querySelector('.release_date, .content p, p')?.textContent || '').trim();
    const percent = Number(card.querySelector('.user_score_chart')?.dataset.percent || 0);
    out.push({ tmdbId: m[2], mediaType: m[1], name, pic: src, date, percent });
    if (out.length >= 40) break;
  }
  return out;
})()`;

function normalizeTmdbItems(raw) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    const name = String(item && item.name || '').trim();
    if (!name) continue;
    const key = `${item.mediaType || ''}|${item.tmdbId || name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let pic = String(item.pic || '').trim();
    if (pic.startsWith('//')) pic = `https:${pic}`;
    // w220 小图升 w780，海报墙高清屏和横幅右侧海报都清晰
    pic = pic.replace(/\/t\/p\/w\d+(_and_h\d+_face)?\//, '/t/p/w780/');
    if (!/^https:\/\/(image|media)\.(tmdb|themoviedb)\.org\//.test(pic)) continue;
    const year = String(item.date || '').match(/(19|20)\d{2}/)?.[0] || '';
    const percent = Number(item.percent) || 0;
    out.push({
      id: `tmdb-${item.mediaType || 'movie'}-${item.tmdbId || name}`,
      name,
      pic,
      year,
      typeName: item.mediaType === 'tv' ? '剧集' : '电影',
      score: percent > 0 ? (percent / 10).toFixed(1) : '',
      remark: '',
      tmdb: true,
    });
  }
  return out;
}

module.exports = { TMDB_CATEGORIES, tmdbCategory, TMDB_EXTRACT_SCRIPT, normalizeTmdbItems };
