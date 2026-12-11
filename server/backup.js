// Backups: a .tar.gz with a consistent SQLite snapshot (online backup API) plus
// every attachment. Scheduled daily, kept for BACKUP_KEEP days, downloadable,
// and restorable from the admin screen or by dropping a file into the backups folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const tar = require('tar');
const Database = require('better-sqlite3');
const config = require('./config');
const dbm = require('./db');

const NAME_RE = /^taskdock-\d{8}-\d{6}(-[a-z0-9-]+)?\.tar\.gz$/;

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

let running = null;

async function create(reason = 'manual') {
  if (running) return running; // never run two at once
  running = (async () => {
    fs.mkdirSync(config.backupDir, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-bak-'));
    try {
      await dbm.db().backup(path.join(tmp, 'taskdock.db'));
      fs.writeFileSync(path.join(tmp, 'backup.json'), JSON.stringify({
        app: 'taskdock', appVersion: config.version, schema: dbm.schemaVersion(), createdAt: new Date().toISOString(), reason,
      }, null, 2));
      const files = ['backup.json', 'taskdock.db'];
      if (fs.existsSync(config.attachmentsDir) && fs.readdirSync(config.attachmentsDir).length) {
        fs.cpSync(config.attachmentsDir, path.join(tmp, 'attachments'), { recursive: true });
        files.push('attachments');
      }
      const name = `taskdock-${stamp()}-${reason.replace(/[^a-z0-9-]/gi, '').toLowerCase()}.tar.gz`;
      const out = path.join(config.backupDir, name);
      await tar.c({ gzip: true, file: out + '.part', cwd: tmp, portable: true }, files);
      fs.renameSync(out + '.part', out);
      fs.chmodSync(out, 0o600); // contains password hashes
      console.log(`[backup] created ${name}`);
      return name;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  })();
  try { return await running; } finally { running = null; }
}

function list() {
  if (!fs.existsSync(config.backupDir)) return [];
  return fs.readdirSync(config.backupDir).filter((f) => NAME_RE.test(f) || f.endsWith('.tar.gz'))
    .map((f) => { const st = fs.statSync(path.join(config.backupDir, f)); return { name: f, size: st.size, createdAt: st.mtime.toISOString() }; })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function filePath(name) {
  if (!/^[A-Za-z0-9._-]+\.tar\.gz$/.test(name)) return null;
  const p = path.join(config.backupDir, name);
  return fs.existsSync(p) ? p : null;
}

function remove(name) {
  const p = filePath(name);
  if (p) fs.rmSync(p);
}

/** Keep the newest `keep` scheduled backups; manual/pre-* ones are kept for 90 days. */
function prune() {
  const all = list();
  const scheduled = all.filter((b) => b.name.includes('-scheduled'));
  for (const b of scheduled.slice(config.backupKeep)) remove(b.name);
  const cutoff = Date.now() - 90 * 86400000;
  for (const b of all) if (!b.name.includes('-scheduled') && Date.parse(b.createdAt) < cutoff) remove(b.name);
}

/** Restore from a backup archive path. Takes a safety backup first. */
async function restore(archivePath) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-restore-'));
  try {
    await tar.x({ file: archivePath, cwd: tmp, strict: true, filter: (p) => !p.includes('..') });
    const dbPath = path.join(tmp, 'taskdock.db');
    if (!fs.existsSync(dbPath)) throw Object.assign(new Error('Not a TaskDock backup (taskdock.db missing)'), { status: 400 });
    const probe = new Database(dbPath, { readonly: true });
    try {
      const ok = probe.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
      if (!ok) throw Object.assign(new Error('Backup database is not valid'), { status: 400 });
      const v = probe.pragma('user_version', { simple: true });
      if (v > dbm.schemaVersion()) throw Object.assign(new Error('Backup is from a newer TaskDock version. Update the app first.'), { status: 400 });
    } finally { probe.close(); }

    await create('pre-restore');
    dbm.close();
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(config.dbFile + ext, { force: true });
    fs.copyFileSync(dbPath, config.dbFile);
    fs.rmSync(config.attachmentsDir, { recursive: true, force: true });
    if (fs.existsSync(path.join(tmp, 'attachments'))) fs.cpSync(path.join(tmp, 'attachments'), config.attachmentsDir, { recursive: true });
    fs.mkdirSync(config.attachmentsDir, { recursive: true });
    dbm.init(); // runs migrations if the backup is from an older version
    console.log(`[backup] restored from ${path.basename(archivePath)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (!isOpen()) dbm.init();
  }
}
function isOpen() { try { dbm.db(); return true; } catch { return false; } }

/** Synchronous pre-migration snapshot (called before schema upgrades on startup). */
function preMigrationCopy(fromVersion, toVersion) {
  fs.mkdirSync(config.backupDir, { recursive: true });
  const dest = path.join(config.backupDir, `pre-migration-v${fromVersion}-to-v${toVersion}-${stamp()}.db`);
  dbm.db().exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  console.log(`[backup] pre-migration copy saved to ${dest}`);
}

module.exports = { create, list, filePath, remove, prune, restore, preMigrationCopy };
