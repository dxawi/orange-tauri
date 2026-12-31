// 组 sidecar bundle（构建前跑，只读 ../windows，不改正式文件）：
// sidecar-bundle/{server.js,src/,assets/crypto-js.js,python/,java/,
//   node_modules/{cheerio,acorn,...}, node.exe(CI 拷), python-runtime?,
//   java-runtime?, java-host?, ffmpeg-runtime?}
// 运行时目录存在才带（CI 先跑 windows/scripts/prepare-*.ps1 生成）。
import {
  cpSync, existsSync, mkdirSync, rmSync, readdirSync, statSync, writeFileSync,
} from 'node:fs';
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
console.log('sidecar bundle:', dst,
  (size(dst) / 1024 / 1024).toFixed(1) + 'MB (不含 node.exe)');
