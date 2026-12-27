// Bakes each map's spawn into src/spawns.js at build time, the way the contact shadows are baked:
// the phone then just reads a number instead of raycasting a city grid on every load.
// Usage: node tools/bake-spawns.mjs <tree> [--force]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const tree = path.resolve(process.argv[2] || '.');
const force = process.argv.includes('--force');
const outFile = path.join(tree, 'src/spawns.js');

const newestSrc = Math.max(...fs.readdirSync(path.join(tree, 'src'))
  .filter(f => f.endsWith('.js') && f !== 'spawns.js')
  .map(f => fs.statSync(path.join(tree, 'src', f)).mtimeMs));
if (!force && fs.existsSync(outFile) && fs.statSync(outFile).mtimeMs > newestSrc) {
  console.log('spawns.js is up to date, skipping bake (use --force to redo)');
  process.exit(0);
}

const ids = fs.readFileSync(path.join(tree, 'src/world.js'), 'utf8')
  .split('export const MAPS = [')[1].split('];')[0]
  .match(/id: '([^']+)'/g).map(s => s.slice(5, -1));

const PORT = 9100 + Math.floor(Math.random() * 60);
const srv = spawn('python3', ['-m', 'http.server', String(PORT), '--directory', tree], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 1200));

const UA = 'Mozilla/5.0 (Linux; Android 9; SM-G950F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36';
const br = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'] });
const page = await br.newPage();
await page.setUserAgent(UA);
await page.setViewport({ width: 844, height: 390, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });

const baked = {};
for (const id of ids) {
  await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  for (let k = 0; k < 400; k++) {
    const ok = await page.evaluate(() => {
      const m = document.getElementById('menu'), l = document.getElementById('loader');
      return !!(m && !m.classList.contains('hidden') && l && l.classList.contains('hidden'));
    }).catch(() => false);
    if (ok) break;
    await new Promise(r => setTimeout(r, 120));
  }
  await page.evaluate(i => window.__map(i), id);
  for (let k = 0; k < 400; k++) {
    const h = await page.evaluate(() => !document.getElementById('hud').classList.contains('hidden')).catch(() => false);
    if (h) break;
    await new Promise(r => setTimeout(r, 120));
  }
  await new Promise(r => setTimeout(r, 1600));
  const cp = await page.evaluate(() => window.__clearprobe()).catch(() => null);
  if (!cp) { console.log('SKIP', id, 'no probe'); continue; }
  baked[id] = [+cp.pos[0].toFixed(2), 0, +cp.pos[2].toFixed(2), +cp.yaw.toFixed(4)];
  console.log(id, JSON.stringify(baked[id]), 'min', cp.min, 'fwd', cp.forward, 'tier', cp.note);
}
await br.close();
srv.kill();

const body = `// GENERATED at build time by tools/bake-spawns.mjs - do not edit by hand.
// One spawn per map, measured once on a real build with the open-street test, so the phone
// loads a number instead of raycasting a city grid. The runtime scan stays as a safety net.
export const BAKED_SPAWNS = ${JSON.stringify(baked, null, 2)};
`;
fs.writeFileSync(outFile, body);
console.log('wrote', outFile, Object.keys(baked).length, 'maps');
