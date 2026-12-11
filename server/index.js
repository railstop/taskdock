const express = require('express');
const path = require('path');
const fs = require('fs');
const config = require('./config');
const dbm = require('./db');
const backup = require('./backup');
const push = require('./push');
const scheduler = require('./scheduler');
const auth = require('./auth');
const { HttpError } = require('./util');

dbm.init({ beforeMigrate: (from, to) => backup.preMigrationCopy(from, to) });
push.init();

const app = express();
app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');
app.use(express.json({ limit: '50mb' }));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.get('/api/health', (_req, res) => {
  try { dbm.db().prepare('SELECT 1').get(); res.json({ ok: true, version: config.version }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.use('/api', auth.loadUser);
// Basic CSRF guard: state-changing API calls must be same-origin JSON/fetch.
app.use('/api', (req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin) {
    try { if (new URL(origin).host !== req.headers.host) return next(new HttpError(403, 'Cross-origin request blocked')); }
    catch { return next(new HttpError(403, 'Bad origin')); }
  }
  next();
});
app.use('/api/auth', auth.router);
app.use('/api', require('./routes-extra'));
app.use('/api', require('./api').router);
app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

// Static PWA. The service worker and index must never be cached by the browser
// so updates show up straight away.
const pub = path.join(__dirname, '..', 'public');
const indexHtml = fs.readFileSync(path.join(pub, 'index.html'), 'utf8').replace(/__VERSION__/g, config.version);
// Build id = hash of every public file, so any change ships a new service worker.
const crypto = require('crypto');
const buildHash = crypto.createHash('sha1');
(function walk(dir) {
  for (const f of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p); else buildHash.update(fs.readFileSync(p));
  }
})(pub);
const BUILD = buildHash.digest('hex').slice(0, 10);
const swJs = fs.readFileSync(path.join(pub, 'sw.js'), 'utf8').replace(/__VERSION__/g, config.version).replace(/__BUILD__/g, BUILD);
app.get('/sw.js', (_req, res) => { res.type('application/javascript').setHeader('Cache-Control', 'no-cache'); res.send(swJs); });
app.get(['/', '/index.html'], (_req, res) => { res.type('html').setHeader('Cache-Control', 'no-cache'); res.send(indexHtml); });
app.use(express.static(pub, { index: false, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

app.use((err, _req, res, _next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Server error' : err.message });
});

app.listen(config.port, () => {
  console.log(`TaskDock ${config.version} listening on :${config.port} (data: ${config.dataDir})`);
  scheduler.start();
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { dbm.close(); process.exit(0); });
