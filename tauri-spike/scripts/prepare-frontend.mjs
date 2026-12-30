// 构建前准备前端：复制正式 renderer 到 frontend/app/ 并注入 shim。
// 只读 ../windows/renderer，不改正式文件。frontend/app/ 不入仓。
import { cpSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, '..', 'windows', 'renderer');
const dst = join(root, 'frontend', 'app');
if (!existsSync(src)) { console.error('找不到正式 renderer:', src); process.exit(1); }

rmSync(dst, { recursive: true, force: true });
cpSync(src, dst, { recursive: true });
// 图标：renderer 引用 ../assets/icon.png，复制到 frontend/assets/
mkdirSync(join(root, 'frontend', 'assets'), { recursive: true });
cpSync(join(root, '..', 'windows', 'assets', 'icon.png'),
       join(root, 'frontend', 'assets', 'icon.png'));
// Tauri 图标
mkdirSync(join(root, 'src-tauri', 'icons'), { recursive: true });
cpSync(join(root, '..', 'windows', 'assets', 'icon.png'),
       join(root, 'src-tauri', 'icons', 'icon.png'));

// 注入 shim：在 app.js 之前加载
const idx = join(dst, 'index.html');
let html = readFileSync(idx, 'utf8');
if (!html.includes('shim.js')) {
  html = html.replace('<script src="episode-ranges.js">',
    '<script src="../shim.js"></script>\n<script src="episode-ranges.js">');
  writeFileSync(idx, html);
}
console.log('frontend prepared:', dst);
