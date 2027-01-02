// 组 sidecar bundle（构建前跑，只读 ../windows，不改正式文件）：
// sidecar-bundle/{server.js,src/,assets/crypto-js.js,python/,java/,
//   node_modules/{cheerio,acorn,...}, node.exe(CI 拷), python-runtime?,
//   java-runtime?, java-host?, ffmpeg-runtime?}
// 运行时目录存在才带（CI 先跑 windows/scripts/prepare-*.ps1 生成）。
import {
  cpSync, existsSync, mkdirSync, rmSync, readdirSync, statSync, writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const win = join(root, '..', 'windows');
const dst = join(root, 'sidecar-bundle');

rmSync(dst, { recursive: true, force: true });
mkdirSync(dst, { recursive: true });
cpSync(join(root, 'sidecar', 'server.js'), join(dst, 'server.js'));
cpSync(join(win, 'src'), join(dst, 'src'), { recursive: true });
mkdirSync(join(dst, 'assets'), { recursive: true });
cpSync(join(win, 'assets', 'crypto-js.js'), join(dst, 'assets', 'crypto-js.js'));
cpSync(join(win, 'python'), join(dst, 'python'), {
  recursive: true,
  filter: (p) => !p.includes('__pycache__'),
});
mkdirSync(join(dst, 'java'), { recursive: true });
for (const f of ['host.jar']) {
  const p = join(win, 'java', f);
  if (existsSync(p)) cpSync(p, join(dst, 'java', f));
}
if (existsSync(join(win, 'java', 'deps'))) {
  cpSync(join(win, 'java', 'deps'), join(dst, 'java', 'deps'), { recursive: true });
}
// 运行时（CI 生成，本地没有就跳过，jar/py/转码站届时不可用但不崩）
for (const d of ['python-runtime', 'java-runtime', 'java-host', 'ffmpeg-runtime']) {
  const p = join(win, d);
  if (existsSync(p)) {
    cpSync(p, join(dst, d), { recursive: true });
    console.log('runtime bundled:', d);
  } else {
    console.log('runtime missing (skipped):', d);
  }
}
// node 依赖：从 cheerio/acorn 递归补全传递依赖（手动列会漏，如
// cheerio 1.2 的 encoding-sniffer），缺了直接构建失败，不出坏包。
import { readFileSync } from 'node:fs';
const seen = new Set(); const queue = ['cheerio', 'acorn']; const missing = [];
while (queue.length) {
  const d = queue.shift();
  if (seen.has(d)) continue; seen.add(d);
  const p = join(win, 'node_modules', d);
  if (!existsSync(p)) { missing.push(d); continue; }
  cpSync(p, join(dst, 'node_modules', d), { recursive: true });
  try {
    const pkg = JSON.parse(readFileSync(join(p, 'package.json'), 'utf8'));
    for (const dep of Object.keys(pkg.dependencies || {})) queue.push(dep);
  } catch (_) {}
}
console.log('deps bundled:', [...seen].join(','));
if (missing.length) { console.error('deps missing:', missing.join(',')); process.exit(1); }
writeFileSync(join(dst, 'package.json'),
  JSON.stringify({ name: 'orange-sidecar', private: true, version: '0.1.0' }, null, 2));

function size(dir) {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    total += e.isDirectory() ? size(p) : statSync(p).size;
  }
  return total;
}
// 混合版：libmpv-2.dll 随 sidecar-bundle 分发（钉官方 LGPL 版，与原生版同源）。
// 下载失败直接构建失败，不出缺播放内核的坏包。
{
  const version = 'v0.42.0';
  const name = `libmpv-${version}-x86_64-w64-mingw32-lgpl.zip`;
  const url = `https://github.com/mpv-player/mpv/releases/download/${version}/${name}`;
  const zip = join(dst, name);
  const extract = join(dst, 'libmpv-extract');
  execFileSync('curl', ['-L', '--fail', '-o', zip, url], { stdio: 'inherit' });
  mkdirSync(extract, { recursive: true });
  execFileSync('tar', ['-xf', zip, '-C', extract], { stdio: 'inherit' });
  const find = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { const r = find(p); if (r) return r; }
      else if (e.name === 'libmpv-2.dll') return p;
    }
    return null;
  };
  const dll = find(extract);
  if (!dll) { console.error('libmpv-2.dll not in official zip'); process.exit(1); }
  cpSync(dll, join(dst, 'libmpv-2.dll'));
  rmSync(zip, { force: true });
  rmSync(extract, { recursive: true, force: true });
  console.log('libmpv bundled:', version);
}
console.log('sidecar bundle:', dst,
  (size(dst) / 1024 / 1024).toFixed(1) + 'MB (不含 node.exe)');
