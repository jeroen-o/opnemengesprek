// Rooktest: laadt de site in Chromium en controleert de belangrijkste functies.
// Lokaal: npm i --no-save playwright axe-core && npx playwright install chromium && node tests/smoke.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
const AXE = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.txt': 'text/plain', '.xml': 'application/xml' };
const server = createServer(async (req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path.endsWith('/')) path += 'index.html';
  const file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  try { const body = await readFile(file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const BASE = 'http://localhost:' + server.address().port + '/';

let failed = 0;
const check = (ok, name, extra = '') => { console.log((ok ? '✓ ' : '✗ ') + name + (extra ? ' — ' + extra : '')); if (!ok) failed++; };

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE.slice(0, -1) });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  await page.goto(BASE, { waitUntil: 'networkidle' });

  check(await page.$eval('.tab.active', e => e.dataset.tab) === 'record', 'Opnemen is de standaard-tab');
  for (const f of ['vendor/transformers-3.8.1/transformers.min.js', 'vendor/transformers-3.8.1/ort-wasm-simd-threaded.jsep.wasm', 'vendor/pdfjs-3.11.174/pdf.min.js', 'vendor/pdfjs-3.11.174/pdf.worker.min.js']) {
    const r = await page.request.get(BASE + f); check(r.ok(), 'Bibliotheek aanwezig: ' + f);
  }
  const unlabeled = await page.$$eval('input,select,textarea', els => els.filter(e => e.type !== 'hidden' && e.type !== 'file' && !e.labels?.length && !e.getAttribute('aria-label') && !e.closest('label')).map(e => e.id));
  check(!unlabeled.length, 'Alle invoervelden hebben een label', unlabeled.join(', '));

  // Opnemen met de nepmicrofoon van Chromium
  await page.fill('#customerName', 'Test Klant');
  await page.check('#consentCheck');
  await page.waitForTimeout(500);
  check(await page.isVisible('#micPickWrap'), 'Microfoonkeuze zichtbaar');
  await page.click('#startBtn');
  let level = 0;
  for (let i = 0; i < 60 && !level; i++) { await page.waitForTimeout(100); level = Math.max(level, parseInt(await page.$eval('#levelBar', e => e.style.width), 10) || 0); }
  check(level > 0, 'Niveaumeter reageert', level + '%');
  await page.click('#stopBtn');
  await page.waitForSelector('#previewView', { state: 'visible' });
  check(true, 'Opname gestopt en klaar voor uitschrijven');

  // Transcript plakken en analyseren
  await page.click('.tab[data-tab=transcript]');
  await page.fill('#transcriptText', '[00:01] Adviseur: Wat is uw bruto jaarinkomen en heeft u kinderen?\n[00:10] Klant: Ons inkomen is zestigduizend euro, we hebben twee kinderen.\n[00:30] Adviseur: Over uw pensioen komen we volgende keer op terug.');
  await page.click('.tab[data-tab=checklist]');
  await page.waitForTimeout(500);
  check(await page.$$eval('.cl-suggest:not(.defer)', e => e.length) > 0, 'Onderwerpen herkend in transcript');
  check(await page.$$eval('.cl-suggest.defer', e => e.length) > 0, 'Uitgesteld onderwerp herkend');

  // Mobiel: geen horizontale scroll
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(BASE, { waitUntil: 'networkidle' });
  const sw = await m.evaluate(() => document.documentElement.scrollWidth);
  check(sw <= 390, 'Geen horizontale scroll op mobiel', sw + 'px');

  // Toegankelijkheid (WCAG 2.2 AA) met axe-core, op elk tabblad
  const axeRun = async () => { await page.addScriptTag({ content: AXE }).catch(() => {}); return page.evaluate(async () => (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] })).violations.map(v => v.id + ' (' + v.nodes.map(n => n.target.join(' ')).slice(0, 3).join(', ') + ')')); };
  const found = new Set();
  for (const t of ['record', 'live', 'transcript', 'checklist', 'docs', 'verslag', 'handleiding']) { await page.click(`.tab[data-tab=${t}]`); await page.waitForTimeout(200); (await axeRun()).forEach(v => found.add(t + ': ' + v)); }
  check(!found.size, 'Geen WCAG 2.2 AA-schendingen (axe-core)', [...found].join(' | '));
  await page.goto(BASE + 'privacy.html', { waitUntil: 'networkidle' });
  const priv = await axeRun();
  check(!priv.length, 'Privacypagina: geen WCAG 2.2 AA-schendingen', priv.join(' | '));

  check(!errors.length, 'Geen fouten in de console', errors.join(' | '));
} finally {
  await browser.close();
  server.close();
}
if (failed) { console.log(`\n${failed} controle(s) mislukt`); process.exit(1); }
console.log('\nAlle controles geslaagd');
