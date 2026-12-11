const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const config = require('./config');
const { db } = require('./db');
const events = require('./events');
const recurrence = require('./recurrence');
const { uuid, now, HttpError, isDate, isIso, isId, clampStr, ah, parseJson } = require('./util');
const { requireAuth, publicUser } = require('./auth');

const router = express.Router();
router.use(requireAuth);

// ---------- serialisers ----------
const listOut = (r) => ({
  id: r.id, ownerId: r.owner_id, name: r.name, emoji: r.emoji, theme: r.theme, isDefault: !!r.is_default,
  role: r.role, groupId: r.group_id, position: r.position, sortBy: r.sort_by, sortDir: r.sort_dir,
  showCompleted: !!r.show_completed, createdAt: r.created_at, updatedAt: r.updated_at,
});
const taskOut = (r) => ({
  id: r.id, listId: r.list_id, title: r.title, notes: r.notes, completed: !!r.completed, completedAt: r.completed_at,
  important: !!r.important, dueDate: r.due_date, reminderAt: r.reminder_at, recurrence: parseJson(r.recurrence, null),
  myDayDate: r.my_day_date, categories: parseJson(r.categories, []), position: r.position, createdBy: r.created_by,
  assignedTo: r.assigned_to, createdAt: r.created_at, updatedAt: r.updated_at,
});
const stepOut = (r) => ({ id: r.id, taskId: r.task_id, title: r.title, completed: !!r.completed, position: r.position, createdAt: r.created_at });
const attOut = (r) => ({ id: r.id, taskId: r.task_id, filename: r.filename, mime: r.mime, size: r.size, createdAt: r.created_at });
const groupOut = (r) => ({ id: r.id, name: r.name, position: r.position, collapsed: !!r.collapsed });

// ---------- access helpers ----------
function membership(userId, listId) {
  const m = db().prepare('SELECT * FROM list_members WHERE list_id=? AND user_id=?').get(listId, userId);
  if (!m) throw new HttpError(404, 'List not found');
  return m;
}
function listMembers(listId) {
  return db().prepare('SELECT user_id FROM list_members WHERE list_id=?').all(listId).map((r) => r.user_id);
}
function getTask(userId, taskId) {
  const t = db().prepare(`SELECT t.* FROM tasks t JOIN list_members m ON m.list_id=t.list_id AND m.user_id=? WHERE t.id=?`).get(userId, taskId);
  if (!t) throw new HttpError(404, 'Task not found');
  return t;
}
function getStep(userId, stepId) {
  const s = db().prepare(`SELECT s.*, t.list_id FROM steps s JOIN tasks t ON t.id=s.task_id
    JOIN list_members m ON m.list_id=t.list_id AND m.user_id=? WHERE s.id=?`).get(userId, stepId);
  if (!s) throw new HttpError(404, 'Step not found');
  return s;
}
const clientId = (req) => clampStr(req.headers['x-client-id'], 64);
const localDate = (req) => {
  const d = req.headers['x-local-date'] || (req.body && req.body.localDate);
  return isDate(d) ? d : new Date().toISOString().slice(0, 10);
};
function touchList(listId) { db().prepare('UPDATE lists SET updated_at=? WHERE id=?').run(now(), listId); }
function changed(req, listId) { events.notify(listMembers(listId), clientId(req)); }
function changedSelf(req) { events.notify([req.user.id], clientId(req)); }

function removeAttachmentFiles(ids) {
  for (const id of ids) fs.rm(path.join(config.attachmentsDir, id), { force: true }, () => {});
}

// ---------- full sync ----------
function snapshot(userId) {
  const d = db();
  const lists = d.prepare(`SELECT l.*, m.role, m.group_id, m.position, m.sort_by, m.sort_dir, m.show_completed
    FROM lists l JOIN list_members m ON m.list_id=l.id AND m.user_id=?`).all(userId).map(listOut);
  const members = d.prepare(`SELECT lm.list_id, lm.role, u.id, u.username, u.display_name FROM list_members lm
    JOIN users u ON u.id=lm.user_id WHERE lm.list_id IN (SELECT list_id FROM list_members WHERE user_id=?)`).all(userId);
  const byList = {};
  for (const m of members) (byList[m.list_id] ||= []).push({ id: m.id, username: m.username, displayName: m.display_name, role: m.role });
  for (const l of lists) l.members = byList[l.id] || [];
  const visible = 'SELECT list_id FROM list_members WHERE user_id=?';
  return {
    serverTime: now(),
    version: config.version,
    user: publicUser(d.prepare('SELECT * FROM users WHERE id=?').get(userId)),
    groups: d.prepare('SELECT * FROM groups WHERE user_id=?').all(userId).map(groupOut),
    lists,
    tasks: d.prepare(`SELECT * FROM tasks WHERE list_id IN (${visible})`).all(userId).map(taskOut),
    steps: d.prepare(`SELECT s.* FROM steps s JOIN tasks t ON t.id=s.task_id WHERE t.list_id IN (${visible})`).all(userId).map(stepOut),
    attachments: d.prepare(`SELECT a.* FROM attachments a JOIN tasks t ON t.id=a.task_id WHERE t.list_id IN (${visible})`).all(userId).map(attOut),
  };
}
router.get('/sync', (req, res) => res.json(snapshot(req.user.id)));

router.get('/events', (req, res) => events.subscribe(req.user.id, clampStr(req.query.clientId, 64), res));

// ---------- settings & categories ----------
router.patch('/settings', (req, res) => {
  const cur = parseJson(req.user.settings, {});
  const body = req.body || {};
  const next = { ...cur, ...body };
  if (body.smartLists) next.smartLists = { ...(cur.smartLists || {}), ...body.smartLists };
  const json = JSON.stringify(next);
  if (json.length > 10000) throw new HttpError(400, 'Settings too large');
  db().prepare('UPDATE users SET settings=? WHERE id=?').run(json, req.user.id);
  if (typeof body.displayName === 'string' && body.displayName.trim()) {
    db().prepare('UPDATE users SET display_name=? WHERE id=?').run(clampStr(body.displayName.trim(), 80), req.user.id);
  }
  changedSelf(req);
  res.json({ ok: true });
});

router.put('/categories', (req, res) => {
  const cats = Array.isArray(req.body) ? req.body : [];
  const clean = cats.slice(0, 50).map((c) => ({ name: clampStr(c.name, 60).trim(), color: /^#[0-9a-fA-F]{6}$/.test(c.color) ? c.color : '#0078d4' })).filter((c) => c.name);
  db().prepare('UPDATE users SET categories=? WHERE id=?').run(JSON.stringify(clean), req.user.id);
  changedSelf(req);
  res.json(clean);
});

router.get('/users', (req, res) => {
  res.json(db().prepare('SELECT id, username, display_name FROM users ORDER BY username').all()
    .filter((u) => u.id !== req.user.id).map((u) => ({ id: u.id, username: u.username, displayName: u.display_name })));
});

// ---------- groups ----------
router.post('/groups', (req, res) => {
  const id = isId(req.body.id) ? req.body.id : uuid();
  const existing = db().prepare('SELECT * FROM groups WHERE id=? AND user_id=?').get(id, req.user.id);
  if (!existing) {
    const pos = typeof req.body.position === 'number' ? req.body.position
      : (db().prepare('SELECT MAX(position) p FROM groups WHERE user_id=?').get(req.user.id).p || 0) + 1;
    db().prepare('INSERT INTO groups(id,user_id,name,position,created_at) VALUES(?,?,?,?,?)')
      .run(id, req.user.id, clampStr(req.body.name, 120).trim() || 'Untitled group', pos, now());
  }
  changedSelf(req);
  res.json(groupOut(db().prepare('SELECT * FROM groups WHERE id=?').get(id)));
});
router.patch('/groups/:id', (req, res) => {
  const g = db().prepare('SELECT * FROM groups WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
  if (!g) throw new HttpError(404, 'Group not found');
  const b = req.body;
  db().prepare('UPDATE groups SET name=?, position=?, collapsed=? WHERE id=?').run(
    b.name !== undefined ? clampStr(b.name, 120).trim() || g.name : g.name,
    typeof b.position === 'number' ? b.position : g.position,
    b.collapsed !== undefined ? (b.collapsed ? 1 : 0) : g.collapsed, g.id);
  changedSelf(req);
  res.json(groupOut(db().prepare('SELECT * FROM groups WHERE id=?').get(g.id)));
});
router.delete('/groups/:id', (req, res) => {
  // To Do "Ungroup lists": lists stay, they just leave the group.
  db().prepare('DELETE FROM groups WHERE id=? AND user_id=?').run(req.params.id, req.user.id);
  changedSelf(req);
  res.json({ ok: true });
});

// ---------- lists ----------
const THEMES = ['blue', 'red', 'green', 'purple', 'pink', 'orange', 'teal', 'gray', 'indigo', 'brown', 'mint', 'sunset', 'ocean', 'forest', 'night'];
const SORTS = [null, 'importance', 'dueDate', 'myDay', 'alpha', 'created', 'manual'];

router.post('/lists', (req, res) => {
  const b = req.body || {};
  const id = isId(b.id) ? b.id : uuid();
  if (!db().prepare('SELECT 1 FROM lists WHERE id=?').get(id)) {
    const t = now();
    const pos = typeof b.position === 'number' ? b.position
      : (db().prepare('SELECT MAX(position) p FROM list_members WHERE user_id=?').get(req.user.id).p || 0) + 1;
    db().transaction(() => {
      db().prepare('INSERT INTO lists(id,owner_id,name,emoji,theme,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
        .run(id, req.user.id, clampStr(b.name, 255).trim() || 'Untitled list', b.emoji ? clampStr(b.emoji, 16) : null,
          THEMES.includes(b.theme) ? b.theme : 'blue', t, t);
      const gid = b.groupId && db().prepare('SELECT 1 FROM groups WHERE id=? AND user_id=?').get(b.groupId, req.user.id) ? b.groupId : null;
      db().prepare(`INSERT INTO list_members(list_id,user_id,role,group_id,position,joined_at) VALUES(?,?,'owner',?,?,?)`)
        .run(id, req.user.id, gid, pos, t);
    })();
  } else membership(req.user.id, id);
  changedSelf(req);
  res.json({ id });
});

router.patch('/lists/:id', (req, res) => {
  const m = membership(req.user.id, req.params.id);
  const l = db().prepare('SELECT * FROM lists WHERE id=?').get(req.params.id);
  const b = req.body || {};
  let shared = false;
  if (b.name !== undefined || b.emoji !== undefined || b.theme !== undefined) {
    if (l.is_default && b.name !== undefined && b.name !== l.name) throw new HttpError(400, 'The default list cannot be renamed');
    db().prepare('UPDATE lists SET name=?, emoji=?, theme=?, updated_at=? WHERE id=?').run(
      b.name !== undefined ? clampStr(b.name, 255).trim() || l.name : l.name,
      b.emoji !== undefined ? (b.emoji ? clampStr(b.emoji, 16) : null) : l.emoji,
      b.theme !== undefined && THEMES.includes(b.theme) ? b.theme : l.theme, now(), l.id);
    shared = true;
  }
  const gid = b.groupId === undefined ? m.group_id
    : (b.groupId && db().prepare('SELECT 1 FROM groups WHERE id=? AND user_id=?').get(b.groupId, req.user.id) ? b.groupId : null);
  db().prepare(`UPDATE list_members SET group_id=?, position=?, sort_by=?, sort_dir=?, show_completed=? WHERE list_id=? AND user_id=?`).run(
    gid,
    typeof b.position === 'number' ? b.position : m.position,
    b.sortBy !== undefined ? (SORTS.includes(b.sortBy) ? b.sortBy : null) : m.sort_by,
    b.sortDir !== undefined ? (b.sortDir === 'desc' ? 'desc' : 'asc') : m.sort_dir,
    b.showCompleted !== undefined ? (b.showCompleted ? 1 : 0) : m.show_completed,
    l.id, req.user.id);
  if (shared) changed(req, l.id); else changedSelf(req);
  res.json({ ok: true });
});

router.delete('/lists/:id', (req, res) => {
  const m = membership(req.user.id, req.params.id);
  const l = db().prepare('SELECT * FROM lists WHERE id=?').get(req.params.id);
  const users = listMembers(l.id);
  if (m.role !== 'owner') {
    // Member leaving a shared list
    db().prepare('DELETE FROM list_members WHERE list_id=? AND user_id=?').run(l.id, req.user.id);
    db().prepare('UPDATE tasks SET assigned_to=NULL WHERE list_id=? AND assigned_to=?').run(l.id, req.user.id);
  } else {
    if (l.is_default) throw new HttpError(400, 'The default Tasks list cannot be deleted');
    const atts = db().prepare('SELECT a.id FROM attachments a JOIN tasks t ON t.id=a.task_id WHERE t.list_id=?').all(l.id).map((r) => r.id);
    db().prepare('DELETE FROM lists WHERE id=?').run(l.id);
    removeAttachmentFiles(atts);
  }
  events.notify(users, clientId(req));
  res.json({ ok: true });
});

router.post('/lists/:id/duplicate', (req, res) => {
  membership(req.user.id, req.params.id);
  const l = db().prepare('SELECT * FROM lists WHERE id=?').get(req.params.id);
  const newId = uuid();
  const t = now();
  db().transaction(() => {
    db().prepare('INSERT INTO lists(id,owner_id,name,emoji,theme,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .run(newId, req.user.id, `${l.name} (copy)`, l.emoji, l.theme, t, t);
    const pos = (db().prepare('SELECT MAX(position) p FROM list_members WHERE user_id=?').get(req.user.id).p || 0) + 1;
    db().prepare(`INSERT INTO list_members(list_id,user_id,role,position,joined_at) VALUES(?,?,'owner',?,?)`).run(newId, req.user.id, pos, t);
    for (const task of db().prepare('SELECT * FROM tasks WHERE list_id=? AND completed=0').all(l.id)) {
      const tid = uuid();
      db().prepare(`INSERT INTO tasks(id,list_id,title,notes,important,due_date,reminder_at,recurrence,categories,position,created_by,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(tid, newId, task.title, task.notes, task.important, task.due_date, task.reminder_at,
        task.recurrence, task.categories, task.position, req.user.id, t, t);
      for (const s of db().prepare('SELECT * FROM steps WHERE task_id=?').all(task.id)) {
        db().prepare('INSERT INTO steps(id,task_id,title,completed,position,created_at) VALUES(?,?,?,0,?,?)').run(uuid(), tid, s.title, s.position, t);
      }
    }
  })();
  changedSelf(req);
  res.json({ id: newId });
});

// Sharing
router.post('/lists/:id/members', (req, res) => {
  const m = membership(req.user.id, req.params.id);
  if (m.role !== 'owner') throw new HttpError(403, 'Only the owner can share this list');
  const l = db().prepare('SELECT * FROM lists WHERE id=?').get(req.params.id);
  if (l.is_default) throw new HttpError(400, 'The default Tasks list cannot be shared');
  const u = db().prepare('SELECT * FROM users WHERE username=?').get(String(req.body.username || '').trim());
  if (!u) throw new HttpError(404, 'No user with that username on this server');
  const pos = (db().prepare('SELECT MAX(position) p FROM list_members WHERE user_id=?').get(u.id).p || 0) + 1;
  db().prepare(`INSERT OR IGNORE INTO list_members(list_id,user_id,role,position,joined_at) VALUES(?,?,'member',?,?)`).run(l.id, u.id, pos, now());
  changed(req, l.id);
  res.json({ ok: true });
});
router.delete('/lists/:id/members/:userId', (req, res) => {
  const m = membership(req.user.id, req.params.id);
  const self = req.params.userId === req.user.id;
  if (!self && m.role !== 'owner') throw new HttpError(403, 'Only the owner can remove people');
  const target = db().prepare('SELECT * FROM list_members WHERE list_id=? AND user_id=?').get(req.params.id, req.params.userId);
  if (!target) throw new HttpError(404, 'Not a member');
  if (target.role === 'owner') throw new HttpError(400, 'The owner cannot be removed');
  const users = listMembers(req.params.id);
  db().prepare('DELETE FROM list_members WHERE list_id=? AND user_id=?').run(req.params.id, req.params.userId);
  db().prepare('UPDATE tasks SET assigned_to=NULL WHERE list_id=? AND assigned_to=?').run(req.params.id, req.params.userId);
  events.notify(users, clientId(req));
  res.json({ ok: true });
});

// ---------- tasks ----------
function cleanCategories(v) {
  return Array.isArray(v) ? [...new Set(v.map((c) => clampStr(c, 60).trim()).filter(Boolean))].slice(0, 25) : [];
}

function insertTask(userId, b, listId, today) {
  const id = isId(b.id) ? b.id : uuid();
  const t = now();
  let rec = recurrence.normalize(b.recurrence);
  let due = isDate(b.dueDate) ? b.dueDate : null;
  if (rec && !due && !b.reminderAt) due = today;
  let position = typeof b.position === 'number' ? b.position : null;
  if (position === null) {
    const r = db().prepare('SELECT MIN(position) mn, MAX(position) mx FROM tasks WHERE list_id=?').get(listId);
    position = b.atBottom ? (r.mx ?? 0) + 1 : (r.mn ?? 0) - 1;
  }
  db().prepare(`INSERT INTO tasks(id,list_id,title,notes,completed,completed_at,important,due_date,reminder_at,recurrence,my_day_date,categories,position,created_by,assigned_to,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, listId, clampStr(b.title, 255).trim() || 'Untitled task', clampStr(b.notes, 100000),
    b.completed ? 1 : 0, b.completed ? (isIso(b.completedAt) ? b.completedAt : t) : null,
    b.important ? 1 : 0, due, isIso(b.reminderAt) ? new Date(b.reminderAt).toISOString() : null,
    rec ? JSON.stringify(rec) : null, isDate(b.myDayDate) ? b.myDayDate : null, JSON.stringify(cleanCategories(b.categories)),
    position, userId, null, isIso(b.createdAt) ? b.createdAt : t, t);
  return id;
}

router.post('/tasks', (req, res) => {
  const b = req.body || {};
  if (isId(b.id)) {
    const existing = db().prepare('SELECT list_id FROM tasks WHERE id=?').get(b.id);
    if (existing) { membership(req.user.id, existing.list_id); return res.json(taskOut(getTask(req.user.id, b.id))); }
  }
  let listId = b.listId;
  if (!listId) listId = db().prepare(`SELECT l.id FROM lists l WHERE l.owner_id=? AND l.is_default=1`).get(req.user.id).id;
  membership(req.user.id, listId);
  const id = db().transaction(() => {
    const tid = insertTask(req.user.id, b, listId, localDate(req));
    if (Array.isArray(b.steps)) {
      b.steps.slice(0, 200).forEach((s, i) => db().prepare('INSERT INTO steps(id,task_id,title,completed,position,created_at) VALUES(?,?,?,?,?,?)')
        .run(isId(s.id) ? s.id : uuid(), tid, clampStr(s.title, 255).trim() || 'Step', s.completed ? 1 : 0, i, now()));
    }
    return tid;
  })();
  touchList(listId);
  changed(req, listId);
  res.json(taskOut(getTask(req.user.id, id)));
});

function completeRecurring(userId, task, today) {
  const rule = parseJson(task.recurrence, null);
  if (!rule) return null;
  const next = recurrence.nextInstance(task, rule, today);
  const id = uuid();
  const t = now();
  db().prepare(`INSERT INTO tasks(id,list_id,title,notes,important,due_date,reminder_at,recurrence,categories,position,created_by,assigned_to,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, task.list_id, task.title, task.notes, task.important, next.due_date, next.reminder_at,
    task.recurrence, task.categories, task.position - 0.0001, task.created_by || userId, task.assigned_to, t, t);
  for (const s of db().prepare('SELECT * FROM steps WHERE task_id=?').all(task.id)) {
    db().prepare('INSERT INTO steps(id,task_id,title,completed,position,created_at) VALUES(?,?,?,0,?,?)').run(uuid(), id, s.title, s.position, t);
  }
  // The finished instance keeps its history but stops repeating.
  db().prepare('UPDATE tasks SET recurrence=NULL WHERE id=?').run(task.id);
  return id;
}

function patchTask(userId, task, b, today) {
  const f = {};
  if (b.title !== undefined) f.title = clampStr(b.title, 255).trim() || task.title;
  if (b.notes !== undefined) f.notes = clampStr(b.notes, 100000);
  if (b.important !== undefined) f.important = b.important ? 1 : 0;
  if (b.dueDate !== undefined) f.due_date = isDate(b.dueDate) ? b.dueDate : null;
  if (b.reminderAt !== undefined) {
    f.reminder_at = isIso(b.reminderAt) ? new Date(b.reminderAt).toISOString() : null;
    f.reminder_sent = 0;
  }
  if (b.recurrence !== undefined) {
    const rec = recurrence.normalize(b.recurrence);
    f.recurrence = rec ? JSON.stringify(rec) : null;
    if (rec && !task.due_date && f.due_date === undefined && !task.reminder_at) f.due_date = today;
  }
  if (b.myDayDate !== undefined) f.my_day_date = isDate(b.myDayDate) ? b.myDayDate : null;
  if (b.categories !== undefined) f.categories = JSON.stringify(cleanCategories(b.categories));
  if (typeof b.position === 'number') f.position = b.position;
  if (b.assignedTo !== undefined) {
    if (b.assignedTo && !db().prepare('SELECT 1 FROM list_members WHERE list_id=? AND user_id=?').get(b.listId || task.list_id, b.assignedTo)) {
      throw new HttpError(400, 'Can only assign to people the list is shared with');
    }
    f.assigned_to = b.assignedTo || null;
  }
  if (b.listId !== undefined && b.listId !== task.list_id) {
    membership(userId, b.listId);
    f.list_id = b.listId;
    if (task.assigned_to && !db().prepare('SELECT 1 FROM list_members WHERE list_id=? AND user_id=?').get(b.listId, task.assigned_to)) f.assigned_to = null;
    if (typeof b.position !== 'number') f.position = (db().prepare('SELECT MIN(position) p FROM tasks WHERE list_id=?').get(b.listId).p ?? 0) - 1;
  }
  let spawned = null;
  if (b.completed !== undefined) {
    const c = b.completed ? 1 : 0;
    if (c !== task.completed) {
      f.completed = c;
      f.completed_at = c ? now() : null;
      if (c) spawned = completeRecurring(userId, { ...task, ...f }, today);
    }
  }
  const keys = Object.keys(f);
  if (keys.length) {
    f.updated_at = now();
    const ks = Object.keys(f);
    db().prepare(`UPDATE tasks SET ${ks.map((k) => `${k}=?`).join(',')} WHERE id=?`).run(...ks.map((k) => f[k]), task.id);
  }
  return spawned;
}

router.patch('/tasks/:id', (req, res) => {
  const task = getTask(req.user.id, req.params.id);
  const spawned = db().transaction(() => patchTask(req.user.id, task, req.body || {}, localDate(req)))();
  const updated = getTask(req.user.id, task.id);
  touchList(updated.list_id);
  events.notify([...listMembers(task.list_id), ...listMembers(updated.list_id)], clientId(req));
  res.json({ task: taskOut(updated), spawned: spawned ? taskOut(getTask(req.user.id, spawned)) : null });
});

// Bulk update (drag-reorder, "mark all", etc.)
router.post('/tasks/bulk', (req, res) => {
  const items = Array.isArray(req.body) ? req.body.slice(0, 2000) : [];
  const touched = new Set();
  db().transaction(() => {
    for (const it of items) {
      const task = getTask(req.user.id, it.id);
      patchTask(req.user.id, task, it, localDate(req));
      touched.add(task.list_id); if (it.listId) touched.add(it.listId);
    }
  })();
  const users = new Set();
  for (const l of touched) listMembers(l).forEach((u) => users.add(u));
  events.notify([...users], clientId(req));
  res.json({ ok: true });
});

router.delete('/tasks/:id', (req, res) => {
  let task;
  try { task = getTask(req.user.id, req.params.id); } catch { return res.json({ ok: true }); } // idempotent
  const atts = db().prepare('SELECT id FROM attachments WHERE task_id=?').all(task.id).map((r) => r.id);
  db().prepare('DELETE FROM tasks WHERE id=?').run(task.id);
  removeAttachmentFiles(atts);
  changed(req, task.list_id);
  res.json({ ok: true });
});

router.post('/tasks/:id/snooze', (req, res) => {
  const task = getTask(req.user.id, req.params.id);
  const minutes = Math.max(1, Math.min(60 * 24 * 7, parseInt(req.body.minutes, 10) || 10));
  db().prepare('UPDATE tasks SET reminder_at=?, reminder_sent=0, updated_at=? WHERE id=?')
    .run(new Date(Date.now() + minutes * 60000).toISOString(), now(), task.id);
  changed(req, task.list_id);
  res.json({ ok: true });
});

// ---------- steps ----------
router.post('/tasks/:id/steps', (req, res) => {
  const task = getTask(req.user.id, req.params.id);
  const b = req.body || {};
  const id = isId(b.id) ? b.id : uuid();
  if (!db().prepare('SELECT 1 FROM steps WHERE id=?').get(id)) {
    const pos = typeof b.position === 'number' ? b.position : (db().prepare('SELECT MAX(position) p FROM steps WHERE task_id=?').get(task.id).p ?? 0) + 1;
    db().prepare('INSERT INTO steps(id,task_id,title,completed,position,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, task.id, clampStr(b.title, 255).trim() || 'Step', b.completed ? 1 : 0, pos, now());
    db().prepare('UPDATE tasks SET updated_at=? WHERE id=?').run(now(), task.id);
  }
  changed(req, task.list_id);
  res.json(stepOut(db().prepare('SELECT * FROM steps WHERE id=?').get(id)));
});
router.patch('/steps/:id', (req, res) => {
  const s = getStep(req.user.id, req.params.id);
  const b = req.body || {};
  db().prepare('UPDATE steps SET title=?, completed=?, position=? WHERE id=?').run(
    b.title !== undefined ? clampStr(b.title, 255).trim() || s.title : s.title,
    b.completed !== undefined ? (b.completed ? 1 : 0) : s.completed,
    typeof b.position === 'number' ? b.position : s.position, s.id);
  changed(req, s.list_id);
  res.json({ ok: true });
});
router.delete('/steps/:id', (req, res) => {
  let s;
  try { s = getStep(req.user.id, req.params.id); } catch { return res.json({ ok: true }); }
  db().prepare('DELETE FROM steps WHERE id=?').run(s.id);
  changed(req, s.list_id);
  res.json({ ok: true });
});
router.post('/steps/:id/promote', (req, res) => {
  const s = getStep(req.user.id, req.params.id);
  const id = db().transaction(() => {
    const tid = insertTask(req.user.id, { title: s.title, completed: !!s.completed }, s.list_id, localDate(req));
    db().prepare('DELETE FROM steps WHERE id=?').run(s.id);
    return tid;
  })();
  changed(req, s.list_id);
  res.json(taskOut(getTask(req.user.id, id)));
});

// ---------- attachments ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _f, cb) => cb(null, config.attachmentsDir),
    filename: (req, _f, cb) => { req.attId = uuid(); cb(null, req.attId); },
  }),
  limits: { fileSize: config.maxUploadMb * 1024 * 1024 },
});
router.post('/tasks/:id/attachments', (req, res, next) => {
  try { getTask(req.user.id, req.params.id); } catch (e) { return next(e); }
  upload.single('file')(req, res, (err) => {
    if (err) return next(new HttpError(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, err.code === 'LIMIT_FILE_SIZE' ? `Files can be up to ${config.maxUploadMb} MB` : err.message));
    if (!req.file) return next(new HttpError(400, 'No file'));
    const task = getTask(req.user.id, req.params.id);
    const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    db().prepare('INSERT INTO attachments(id,task_id,filename,mime,size,created_at) VALUES(?,?,?,?,?,?)')
      .run(req.attId, task.id, clampStr(name, 255), clampStr(req.file.mimetype, 120) || 'application/octet-stream', req.file.size, now());
    changed(req, task.list_id);
    res.json(attOut(db().prepare('SELECT * FROM attachments WHERE id=?').get(req.attId)));
  });
});
function getAttachment(userId, id) {
  const a = db().prepare(`SELECT a.*, t.list_id FROM attachments a JOIN tasks t ON t.id=a.task_id
    JOIN list_members m ON m.list_id=t.list_id AND m.user_id=? WHERE a.id=?`).get(userId, id);
  if (!a) throw new HttpError(404, 'Attachment not found');
  return a;
}
router.get('/attachments/:id', (req, res) => {
  const a = getAttachment(req.user.id, req.params.id);
  const inline = req.query.inline === '1' && /^(image\/|application\/pdf|text\/plain)/.test(a.mime);
  res.setHeader('Content-Type', a.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
  res.sendFile(path.join(config.attachmentsDir, a.id));
});
router.delete('/attachments/:id', (req, res) => {
  const a = getAttachment(req.user.id, req.params.id);
  db().prepare('DELETE FROM attachments WHERE id=?').run(a.id);
  removeAttachmentFiles([a.id]);
  changed(req, a.list_id);
  res.json({ ok: true });
});

module.exports = { router, snapshot, insertTask, membership };
