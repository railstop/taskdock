// Push, import/export, and admin (users + backups) routes.
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const config = require('./config');
const { db } = require('./db');
const push = require('./push');
const backup = require('./backup');
const importer = require('./importer');
const events = require('./events');
const { requireAuth, requireAdmin, createUser } = require('./auth');
const { snapshot } = require('./api');
const { HttpError, ah, clampStr, parseJson, now } = require('./util');

const router = express.Router();
const memUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 * 1024 } });
const diskUpload = multer({ dest: os.tmpdir(), limits: { fileSize: 4 * 1024 * 1024 * 1024 } });

// ---------- push ----------
router.get('/push/key', requireAuth, (_req, res) => res.json({ publicKey: push.publicKey() }));
router.post('/push/subscribe', requireAuth, (req, res) => {
  push.subscribe(req.user.id, req.body, req.headers['user-agent']);
  res.json({ ok: true });
});
router.post('/push/unsubscribe', requireAuth, (req, res) => {
  push.unsubscribe(req.user.id, String(req.body.endpoint || ''));
  res.json({ ok: true });
});
router.get('/push/devices', requireAuth, (req, res) => {
  res.json(db().prepare('SELECT id, user_agent, created_at FROM push_subscriptions WHERE user_id=? ORDER BY created_at DESC').all(req.user.id));
});
router.delete('/push/devices/:id', requireAuth, (req, res) => {
  db().prepare('DELETE FROM push_subscriptions WHERE id=? AND user_id=?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});
router.post('/push/test', requireAuth, ah(async (req, res) => {
  const r = await push.sendToUser(req.user.id, {
    title: 'TaskDock', body: 'Notifications are working 🎉', tag: 'test', data: { url: '/' },
  });
  res.json(r);
}));

// ---------- import / export ----------
router.post('/import/file', requireAuth, memUpload.single('file'), ah(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'Choose a file to import');
  const text = req.file.buffer.toString('utf8');
  let data;
  if (/\.csv$/i.test(req.file.originalname) || (!text.trim().startsWith('{') && !text.trim().startsWith('['))) data = importer.csvToData(text);
  else {
    try { data = JSON.parse(text.replace(/^﻿/, '')); } catch { throw new HttpError(400, 'That file is not valid JSON or CSV'); }
  }
  res.json(importer.importData(req.user.id, data));
}));
router.post('/import/graph', requireAuth, ah(async (req, res) => {
  res.json(await importer.startGraph(req.user.id, clampStr(req.body.clientId, 64).trim(), clampStr(req.body.tenant, 64).trim()));
}));
router.get('/import/graph', requireAuth, (req, res) => res.json({ ...importer.jobStatus(req.user.id), serverClientId: !!config.msClientId }));

// Portable per-user export (also re-importable here, attachments embedded).
router.get('/export', requireAuth, (req, res) => {
  const s = snapshot(req.user.id);
  const withFiles = req.query.attachments !== '0';
  const out = {
    app: 'taskdock', version: config.version, exportedAt: now(), user: s.user.username,
    groups: s.groups,
    lists: s.lists.map((l) => ({
      id: l.id, name: l.name, emoji: l.emoji, theme: l.theme, isDefault: l.isDefault, group: (s.groups.find((g) => g.id === l.groupId) || {}).name || null,
      tasks: s.tasks.filter((t) => t.listId === l.id).map((t) => ({
        ...t, steps: s.steps.filter((x) => x.taskId === t.id).sort((a, b) => a.position - b.position).map((x) => ({ title: x.title, completed: x.completed })),
        attachments: s.attachments.filter((a) => a.taskId === t.id).map((a) => {
          const o = { name: a.filename, mime: a.mime, size: a.size };
          if (withFiles) { try { o.base64 = fs.readFileSync(path.join(config.attachmentsDir, a.id)).toString('base64'); } catch { /* missing file */ } }
          return o;
        }),
      })),
    })),
  };
  res.setHeader('Content-Disposition', `attachment; filename="taskdock-export-${s.user.username}-${now().slice(0, 10)}.json"`);
  res.json(out);
});

// ---------- admin: server settings & users ----------
router.get('/admin/overview', requireAdmin, (_req, res) => {
  const d = db();
  const reg = d.prepare("SELECT value FROM meta WHERE key='allowRegistration'").get();
  res.json({
    version: config.version,
    schema: d.pragma('user_version', { simple: true }),
    allowRegistration: reg ? reg.value === '1' : config.allowRegistration,
    backupTime: config.backupTime, backupKeep: config.backupKeep, backupDir: config.backupDir,
    counts: {
      users: d.prepare('SELECT COUNT(*) n FROM users').get().n,
      lists: d.prepare('SELECT COUNT(*) n FROM lists').get().n,
      tasks: d.prepare('SELECT COUNT(*) n FROM tasks').get().n,
      attachments: d.prepare('SELECT COUNT(*) n FROM attachments').get().n,
      devices: d.prepare('SELECT COUNT(*) n FROM push_subscriptions').get().n,
    },
    users: d.prepare('SELECT id, username, display_name, is_admin, created_at FROM users ORDER BY created_at').all(),
  });
});
router.patch('/admin/settings', requireAdmin, (req, res) => {
  if (req.body.allowRegistration !== undefined) {
    db().prepare("INSERT INTO meta(key,value) VALUES('allowRegistration',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(req.body.allowRegistration ? '1' : '0');
  }
  res.json({ ok: true });
});
router.post('/admin/users', requireAdmin, (req, res) => {
  const username = clampStr(req.body.username, 64).trim();
  if (!/^[A-Za-z0-9._@-]{2,64}$/.test(username)) throw new HttpError(400, 'Invalid username');
  if (String(req.body.password || '').length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (db().prepare('SELECT 1 FROM users WHERE username=?').get(username)) throw new HttpError(409, 'Username taken');
  createUser({ username, password: String(req.body.password), displayName: clampStr(req.body.displayName, 80) || username, isAdmin: !!req.body.isAdmin });
  res.json({ ok: true });
});
router.patch('/admin/users/:id', requireAdmin, (req, res) => {
  const u = db().prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!u) throw new HttpError(404, 'User not found');
  if (req.body.password) {
    if (String(req.body.password).length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
    db().prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(String(req.body.password), 11), u.id);
    db().prepare('DELETE FROM sessions WHERE user_id=?').run(u.id);
  }
  if (req.body.isAdmin !== undefined && u.id !== req.user.id) db().prepare('UPDATE users SET is_admin=? WHERE id=?').run(req.body.isAdmin ? 1 : 0, u.id);
  res.json({ ok: true });
});
router.delete('/admin/users/:id', requireAdmin, (req, res) => {
  if (req.params.id === req.user.id) throw new HttpError(400, "You can't delete yourself");
  db().prepare('DELETE FROM users WHERE id=?').run(req.params.id); // owned lists cascade
  res.json({ ok: true });
});

// ---------- admin: backups ----------
router.get('/admin/backups', requireAdmin, (_req, res) => res.json(backup.list()));
router.post('/admin/backups', requireAdmin, ah(async (_req, res) => res.json({ name: await backup.create('manual') })));
router.get('/admin/backups/:name', requireAdmin, (req, res) => {
  const p = backup.filePath(req.params.name);
  if (!p) throw new HttpError(404, 'Backup not found');
  res.download(p);
});
router.delete('/admin/backups/:name', requireAdmin, (req, res) => { backup.remove(req.params.name); res.json({ ok: true }); });
router.post('/admin/backups/:name/restore', requireAdmin, ah(async (req, res) => {
  const p = backup.filePath(req.params.name);
  if (!p) throw new HttpError(404, 'Backup not found');
  await backup.restore(p);
  events.notifyAll('reload');
  res.json({ ok: true });
}));
router.post('/admin/restore', requireAdmin, diskUpload.single('file'), ah(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'Choose a backup file');
  try { await backup.restore(req.file.path); } finally { fs.rm(req.file.path, { force: true }, () => {}); }
  events.notifyAll('reload');
  res.json({ ok: true });
}));

module.exports = router;
