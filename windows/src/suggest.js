'use strict';
// 搜索输入智能联想（与手机版一致）：豆瓣影视建议优先 + 百度联想补位，
// 百度里明显非影视的（知乎/知网/中药功效等）过滤掉，最多 8 条；
// 任一拉不到不影响另一个；都拉不到返回空，界面不报错。
const NON_FILM = /知乎|知网|中药|功效|副作用|多少钱|价格表|股票|基金|天气|地图|翻译|字典|词典|成语|作文|论文|招聘|考试|教程|官网|登录入口|软件下载|app下载/i;
async function fetchSuggestWords(keyword, fetchText) {
  const kw = String(keyword || '').trim();
  if (!kw) return [];
  const enc = encodeURIComponent(kw);
  const ua = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36' };
  const douban = (async () => {
    try {
      const arr = JSON.parse(await fetchText(
        `https://movie.douban.com/j/subject_suggest?q=${enc}`,
        { headers: { ...ua, Referer: 'https://movie.douban.com/' }, timeoutMs: 4000 }));
      return Array.isArray(arr)
        ? arr.map((x) => String((x && x.title) || '').trim()).filter(Boolean) : [];
    } catch (_) { return []; }
  })();
  const baidu = (async () => {
    try {
      const root = JSON.parse(await fetchText(
        `https://www.baidu.com/sugrec?prod=wise&wd=${enc}`,
        { headers: ua, timeoutMs: 4000 }));
      const g = root && Array.isArray(root.g) ? root.g : [];
      return g.map((x) => String((x && x.q) || '').trim())
        .filter((w) => w && !NON_FILM.test(w));
    } catch (_) { return []; }
  })();
  const [d, b] = await Promise.all([douban, baidu]);
  return [...new Set([...d, ...b])].filter((w) => w !== kw).slice(0, 8);
}
module.exports = { fetchSuggestWords };
