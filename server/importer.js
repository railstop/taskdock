// Import from Microsoft To Do.
//  1. Live import through Microsoft Graph (device-code sign-in, read-only Tasks.Read).
//  2. File import: the JSON written by scripts/Export-MSToDo.ps1 or by the Graph
//     import (both Graph-shaped), a TaskDock export, or a simple CSV.
// Re-importing is safe: lists and tasks remember their source id and are skipped.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { db } = require('./db');
const events = require('./events');
const recurrence = require('./recurrence');
const { uuid, now, isDate, isIso, clampStr } = require('./util');

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const THEMES = ['blue', 'red', 'green', 'purple', 'pink', 'orange', 'teal', 'gray', 'indigo', 'brown', 'mint', 'sunset', 'ocean', 'forest', 'night'];

// ---------- helpers ----------
function stripHtml(s) {
  if (!s) return '';
  return String(s)
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n').trim();
}

/** Graph dateTimeTimeZone → ISO UTC string */
function graphInstant(dt) {
  if (!dt) return null;
  if (typeof dt === 'string') return isIso(dt) ? new Date(dt).toISOString() : null;
  if (!dt.dateTime) return null;
  let s = dt.dateTime.replace(/(\.\d{3})\d+$/, '$1');
  if (!/[zZ]|[+-]\d\d:?\d\d$/.test(s) && (!dt.timeZone || /^(UTC|Etc\/UTC|GMT)$/i.test(dt.timeZone))) s += 'Z';
  return isIso(s) ? new Date(s).toISOString() : null;
}
/**
 * Graph due dates are "local midnight" expressed in UTC. For zones behind UTC that
 * lands on the same date (e.g. 07:00Z); for zones ahead of UTC it lands on the
 * previous evening, so we round anything at/after noon up to the next day.
 */
function graphDate(dt) {
  if (!dt) return null;
  if (typeof dt === 'string' && isDate(dt)) return dt;
  const raw = typeof dt === 'string' ? dt : dt.dateTime;
  if (!raw) return null;
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})/);
  if (!m) return null;
  if (parseInt(m[2], 10) >= 12) {
    const d = new Date(m[1] + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }
  return m[1];
}
function graphRecurrence(r) {
  if (!r || !r.pattern) return null;
  const p = r.pattern;
  const interval = p.interval || 1;
  if (p.type === 'daily') return { type: 'daily', interval };
  if (p.type === 'weekly') {
    const days = (p.daysOfWeek || []).map((d) => DAYS.indexOf(String(d).toLowerCase())).filter((d) => d >= 0);
    return { type: 'weekly', interval, daysOfWeek: days };
  }
  if (p.type === 'absoluteMonthly' || p.type === 'relativeMonthly') return { type: 'monthly', interval };
  if (p.type === 'absoluteYearly' || p.type === 'relativeYearly') return { type: 'yearly', interval };
  return null;
}
/** "🛒 Groceries" → { emoji: '🛒', name: 'Groceries' } */
function splitEmoji(name) {
  const m = String(name || '').match(/^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*)\s*(.*)$/u);
  return m && m[2] ? { emoji: m[1], name: m[2] } : { emoji: null, name: String(name || '').trim() };
}

// ---------- core import ----------
function defaultListId(userId) {
  return db().prepare('SELECT id FROM lists WHERE owner_id=? AND is_default=1').get(userId).id;
}

function ensureList(userId, { externalId, name, emoji, theme, isDefault }, stats) {
  if (isDefault) return defaultListId(userId);
  if (externalId) {
    const ex = db().prepare(`SELECT l.id FROM lists l JOIN list_members m ON m.list_id=l.id AND m.user_id=? WHERE l.external_id=?`).get(userId, externalId);
    if (ex) return ex.id;
  }
  const id = uuid();
  const t = now();
  const pos = (db().prepare('SELECT MAX(position) p FROM list_members WHERE user_id=?').get(userId).p || 0) + 1;
  db().prepare('INSERT INTO lists(id,owner_id,name,emoji,theme,external_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, userId, clampStr(name, 255) || 'Imported list', emoji, THEMES.includes(theme) ? theme : THEMES[stats.lists % THEMES.length], externalId || null, t, t);
  db().prepare(`INSERT INTO list_members(list_id,user_id,role,position,joined_at) VALUES(?,?,'owner',?,?)`).run(id, userId, pos, t);
  stats.lists++;
  return id;
}

/**
 * Normalised task: { externalId, title, notes, completed, completedAt, important, dueDate,
 *   reminderAt, recurrence, categories, createdAt, myDayDate, steps:[{title,completed}], attachments:[{name,mime,base64}] }
 */
function insertTask(userId, listId, t, position, stats) {
  if (t.externalId && db().prepare('SELECT 1 FROM tasks WHERE external_id=? AND list_id IN (SELECT list_id FROM list_members WHERE user_id=?)').get(t.externalId, userId)) {
    stats.skipped++;
    return;
  }
  const id = uuid();
  const ts = now();
  const rec = recurrence.normalize(t.recurrence);
  const reminder = isIso(t.reminderAt) ? new Date(t.reminderAt).toISOString() : null;
  db().prepare(`INSERT INTO tasks(id,list_id,title,notes,completed,completed_at,important,due_date,reminder_at,reminder_sent,recurrence,my_day_date,categories,position,created_by,external_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, listId, clampStr(t.title, 255).trim() || 'Untitled task', clampStr(t.notes || '', 100000),
    t.completed ? 1 : 0, t.completed ? (isIso(t.completedAt) ? new Date(t.completedAt).toISOString() : ts) : null,
    t.important ? 1 : 0, isDate(t.dueDate) ? t.dueDate : null, reminder,
    // don't fire reminders that are already in the past
    reminder && Date.parse(reminder) < Date.now() ? 1 : 0,
    rec ? JSON.stringify(rec) : null, isDate(t.myDayDate) ? t.myDayDate : null,
    JSON.stringify(Array.isArray(t.categories) ? t.categories.map(String).slice(0, 25) : []), position, userId, t.externalId || null,
    isIso(t.createdAt) ? new Date(t.createdAt).toISOString() : ts, ts);
  (t.steps || []).forEach((s, i) => {
    db().prepare('INSERT INTO steps(id,task_id,title,completed,position,created_at) VALUES(?,?,?,?,?,?)')
      .run(uuid(), id, clampStr(s.title, 255) || 'Step', s.completed ? 1 : 0, i, ts);
    stats.steps++;
  });
  for (const a of t.attachments || []) {
    if (!a.base64) continue;
    const aid = uuid();
    const buf = Buffer.from(a.base64, 'base64');
    fs.writeFileSync(path.join(config.attachmentsDir, aid), buf);
    db().prepare('INSERT INTO attachments(id,task_id,filename,mime,size,created_at) VALUES(?,?,?,?,?,?)')
      .run(aid, id, clampStr(a.name, 255) || 'attachment', clampStr(a.mime, 120) || 'application/octet-stream', buf.length, ts);
    stats.attachments++;
  }
  stats.tasks++;
}

function fromGraphTask(t) {
  let notes = t.body && t.body.content ? (t.body.contentType === 'html' ? stripHtml(t.body.content) : t.body.content.trim()) : '';
  const links = (t.linkedResources || []).filter((l) => l.webUrl).map((l) => `${l.displayName || l.applicationName || 'Link'}: ${l.webUrl}`);
  if (links.length) notes = (notes ? notes + '\n\n' : '') + links.join('\n');
  return {
    externalId: t.id ? `ms:${t.id}` : null,
    title: t.title,
    notes,
    completed: t.status === 'completed',
    completedAt: graphInstant(t.completedDateTime),
    important: t.importance === 'high',
    dueDate: graphDate(t.dueDateTime),
    reminderAt: t.isReminderOn === false ? null : graphInstant(t.reminderDateTime),
    recurrence: graphRecurrence(t.recurrence),
    categories: t.categories || [],
    createdAt: t.createdDateTime,
    steps: (t.checklistItems || []).map((c) => ({ title: c.displayName, completed: !!c.isChecked })),
    attachments: (t.attachments || []).map((a) => ({ name: a.name, mime: a.contentType, base64: a.contentBytes })),
  };
}

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

function csvToData(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  if (rows.length < 2) throw Object.assign(new Error('CSV has no rows'), { status: 400 });
  const h = rows[0].map((c) => c.trim().toLowerCase());
  const col = (...names) => h.findIndex((x) => names.includes(x));
  const ci = {
    list: col('list', 'list name', 'folder', 'project'), title: col('title', 'subject', 'task', 'name'),
    notes: col('notes', 'note', 'body', 'description'), due: col('due', 'due date', 'duedate'),
    done: col('completed', 'status', 'done', 'complete'), imp: col('important', 'importance', 'priority', 'starred'),
    rem: col('reminder', 'reminder date', 'reminderdatetime'), cats: col('categories', 'category', 'tags'),
  };
  if (ci.title < 0) throw Object.assign(new Error('CSV needs a Title (or Subject) column'), { status: 400 });
  const lists = new Map();
  const truthy = (v) => /^(1|true|yes|y|x|completed|done|high|important)$/i.test(String(v || '').trim());
  const toDate = (v) => { if (!v) return null; if (isDate(v.trim())) return v.trim(); const d = new Date(v); return Number.isNaN(+d) ? null : d.toISOString().slice(0, 10); };
  for (const r of rows.slice(1)) {
    const name = ci.list >= 0 && r[ci.list] ? r[ci.list].trim() : 'Tasks';
    if (!lists.has(name)) lists.set(name, { name, tasks: [] });
    lists.get(name).tasks.push({
      title: r[ci.title], notes: ci.notes >= 0 ? r[ci.notes] : '', dueDate: ci.due >= 0 ? toDate(r[ci.due]) : null,
      completed: ci.done >= 0 && truthy(r[ci.done]), important: ci.imp >= 0 && truthy(r[ci.imp]),
      reminderAt: ci.rem >= 0 && r[ci.rem] && !Number.isNaN(Date.parse(r[ci.rem])) ? new Date(r[ci.rem]).toISOString() : null,
      categories: ci.cats >= 0 && r[ci.cats] ? r[ci.cats].split(/[;,]/).map((s) => s.trim()).filter(Boolean) : [],
    });
  }
  return { normalized: [...lists.values()].map((l) => ({ ...l, isDefault: l.name === 'Tasks' })) };
}

/** Turn any supported input into [{name, emoji, theme, externalId, isDefault, tasks:[normalised]}] */
function normalize(data) {
  if (data && data.normalized) return data.normalized;
  if (data && data.app === 'taskdock' && Array.isArray(data.lists)) {
    return data.lists.map((l) => ({
      name: l.name, emoji: l.emoji, theme: l.theme, isDefault: !!l.isDefault, externalId: l.id ? `td:${l.id}` : null,
      tasks: (l.tasks || []).map((t) => ({ ...t, externalId: t.id ? `td:${t.id}` : null, attachments: t.attachments || [] })),
    }));
  }
  const lists = Array.isArray(data) ? data : (data && (data.lists || data.value));
  if (!Array.isArray(lists)) throw Object.assign(new Error('Unrecognised file. Expected a To Do export (JSON from Export-MSToDo.ps1), a TaskDock export, or CSV.'), { status: 400 });
  return lists.map((l) => {
    const { emoji, name } = splitEmoji(l.displayName || l.name || 'Imported list');
    return {
      name, emoji, isDefault: l.wellknownListName === 'defaultList', externalId: l.id ? `ms:${l.id}` : null,
      tasks: (l.tasks || []).map(fromGraphTask),
    };
  });
}

function importData(userId, data) {
  const lists = normalize(data);
  const stats = { lists: 0, tasks: 0, steps: 0, attachments: 0, skipped: 0 };
  db().transaction(() => {
    for (const l of lists) {
      const listId = ensureList(userId, l, stats);
      let pos = (db().prepare('SELECT MAX(position) p FROM tasks WHERE list_id=?').get(listId).p ?? 0) + 1;
      for (const t of l.tasks || []) insertTask(userId, listId, t, pos++, stats);
    }
  })();
  events.notify([userId]);
  return stats;
}

// ---------- live Microsoft Graph import ----------
const jobs = new Map(); // userId -> job
const GRAPH = 'https://graph.microsoft.com/v1.0';

function jobStatus(userId) {
  const j = jobs.get(userId);
  if (!j) return { status: 'idle' };
  const { token: _t, ...pub } = j; // never expose the access token
  return pub;
}

async function graphGet(job, url, raw = false) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${job.token}`, Prefer: 'outlook.timezone="UTC"' } });
    if (res.status === 429 || res.status === 503 || res.status === 504) {
      const wait = (parseInt(res.headers.get('retry-after'), 10) || 2 ** attempt) * 1000;
      await new Promise((r) => setTimeout(r, Math.min(wait, 60000)));
      continue;
    }
    if (!res.ok) {
      const body = await res.text();
      const e = new Error(`Graph ${res.status}: ${body.slice(0, 300)}`); e.status = res.status; throw e;
    }
    return raw ? Buffer.from(await res.arrayBuffer()) : res.json();
  }
  throw new Error('Microsoft Graph kept throttling; try again later');
}
async function graphAll(job, url) {
  const out = [];
  let next = url;
  while (next) { const page = await graphGet(job, next); out.push(...(page.value || [])); next = page['@odata.nextLink']; }
  return out;
}

async function runGraphExport(job) {
  const lists = await graphAll(job, `${GRAPH}/me/todo/lists`);
  job.progress = { lists: lists.length, listsDone: 0, tasks: 0 };
  for (const l of lists) {
    let tasks;
    try {
      tasks = await graphAll(job, `${GRAPH}/me/todo/lists/${l.id}/tasks?$top=100&$expand=checklistItems,linkedResources`);
    } catch (e) {
      if (e.status !== 400) throw e;
      tasks = await graphAll(job, `${GRAPH}/me/todo/lists/${l.id}/tasks?$top=100`);
      for (const t of tasks) t.checklistItems = await graphAll(job, `${GRAPH}/me/todo/lists/${l.id}/tasks/${t.id}/checklistItems`);
    }
    for (const t of tasks) {
      if (t.hasAttachments) {
        const atts = await graphAll(job, `${GRAPH}/me/todo/lists/${l.id}/tasks/${t.id}/attachments`);
        for (const a of atts) {
          if (!a.contentBytes) {
            const buf = await graphGet(job, `${GRAPH}/me/todo/lists/${l.id}/tasks/${t.id}/attachments/${a.id}/$value`, true);
            a.contentBytes = buf.toString('base64');
          }
        }
        t.attachments = atts;
      }
      job.progress.tasks++;
    }
    l.tasks = tasks;
    job.progress.listsDone++;
  }
  return { source: 'microsoft-todo-graph', exportedAt: new Date().toISOString(), lists };
}

async function startGraph(userId, clientId, tenant) {
  clientId = clientId || config.msClientId;
  tenant = tenant || config.msTenant;
  if (!/^[0-9a-f-]{36}$/i.test(clientId || '')) throw Object.assign(new Error('An Application (client) ID is required — see the README section "Import from Microsoft To Do".'), { status: 400 });
  if (!/^[A-Za-z0-9.-]+$/.test(tenant)) throw Object.assign(new Error('Bad tenant'), { status: 400 });
  const cur = jobs.get(userId);
  if (cur && ['waiting', 'fetching', 'importing'].includes(cur.status)) return jobStatus(userId);

  const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/devicecode`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, scope: 'Tasks.Read offline_access' }),
  });
  const dc = await res.json();
  if (!res.ok) throw Object.assign(new Error(dc.error_description || 'Could not start Microsoft sign-in'), { status: 400 });
  const job = { status: 'waiting', userCode: dc.user_code, verificationUri: dc.verification_uri, message: dc.message, startedAt: now() };
  jobs.set(userId, job);

  (async () => {
    try {
      let interval = (dc.interval || 5) * 1000;
      const deadline = Date.now() + (dc.expires_in || 900) * 1000;
      while (!job.token) {
        if (Date.now() > deadline) throw new Error('Sign-in code expired. Start again.');
        await new Promise((r) => setTimeout(r, interval));
        const tr = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: clientId, device_code: dc.device_code }),
        });
        const tj = await tr.json();
        if (tj.access_token) job.token = tj.access_token;
        else if (tj.error === 'slow_down') interval += 5000;
        else if (tj.error !== 'authorization_pending') throw new Error(tj.error_description || tj.error);
      }
      job.status = 'fetching';
      const exp = await runGraphExport(job);
      job.token = null;
      // Keep the raw export next to the backups — it is the most complete copy of your To Do data.
      fs.mkdirSync(config.backupDir, { recursive: true });
      const file = path.join(config.backupDir, `ms-todo-export-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
      fs.writeFileSync(file, JSON.stringify(exp));
      job.exportFile = path.basename(file);
      job.status = 'importing';
      job.result = importData(userId, exp);
      job.status = 'done';
      job.finishedAt = now();
    } catch (e) {
      job.token = null;
      job.status = 'error';
      job.error = e.message;
      console.warn('[import] graph import failed:', e.message);
    }
  })();
  return jobStatus(userId);
}

module.exports = { importData, csvToData, startGraph, jobStatus, _test: { graphDate, graphInstant, splitEmoji, stripHtml, normalize } };
