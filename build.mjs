// Menyalin file website ke dist/ dan mengganti CDN unpkg dengan salinan lokal
// supaya chart tetap termuat di dalam APK (tanpa bergantung pada unpkg).
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { build } from 'esbuild';

const dist = 'dist';
rmSync(dist, { recursive: true, force: true });
mkdirSync(`${dist}/vendor`, { recursive: true });

for (const file of ['style.css', 'push-token.css']) cpSync(file, `${dist}/${file}`);
await build({
  entryPoints: ['app.js'],
  outfile: `${dist}/app.js`,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
});

const lib = 'node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js';
if (!existsSync(lib)) {
  console.error('lightweight-charts belum terpasang. Jalankan: npm install');
  process.exit(1);
}
cpSync(lib, `${dist}/vendor/lightweight-charts.js`);

const html = readFileSync('index.html', 'utf8').replace(
  /<script src="https:\/\/unpkg\.com\/lightweight-charts@[^"]+"><\/script>/,
  '<script src="vendor/lightweight-charts.js"></script>'
);
writeFileSync(`${dist}/index.html`, html);
console.log('dist/ siap.');
