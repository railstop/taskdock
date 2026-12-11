// Background jobs: reminder notifications (every 15s) and the daily backup.
const config = require('./config');
const { db } = require('./db');
const push = require('./push');
const backup = require('./backup');
const events = require('./events');

let busy = false;

async function sendDueReminders() {
  if (busy) return;
  busy = true;
  try {
    const nowIso = new Date().toISOString();
    const due = db().prepare(`SELECT t.*, l.name AS list_name FROM tasks t JOIN lists l ON l.id=t.list_id
      WHERE t.reminder_sent=0 AND t.completed=0 AND t.reminder_at IS NOT NULL AND t.reminder_at <= ?`).all(nowIso);
    for (const t of due) {
      db().prepare('UPDATE tasks SET reminder_sent=1 WHERE id=?').run(t.id);
      // Reminders more than 12h stale (server was off) are marked sent quietly.
      if (Date.now() - Date.parse(t.reminder_at) > 12 * 3600000) continue;
      const recipients = new Set([t.created_by, t.assigned_to].filter(Boolean));
      if (!recipients.size) db().prepare('SELECT user_id FROM list_members WHERE list_id=?').all(t.list_id).forEach((r) => recipients.add(r.user_id));
      const payload = {
        title: t.title,
        body: [t.list_name, t.due_date ? `Due ${t.due_date}` : null].filter(Boolean).join(' · '),
        tag: `task-${t.id}`,
        data: { taskId: t.id, listId: t.list_id, url: `/#/task/${t.id}` },
        actions: [{ action: 'complete', title: 'Complete' }, { action: 'snooze', title: 'Snooze 10 min' }],
      };
      for (const uid of recipients) await push.sendToUser(uid, payload);
      events.notify([...recipients]);
    }
  } catch (e) {
    console.error('[scheduler] reminder error', e);
  } finally {
    busy = false;
  }
}

let lastBackupDay = null;
async function maybeBackup() {
  if (!config.backupTime || config.backupTime === 'off') return;
  const d = new Date();
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = d.toDateString();
  if (hhmm === config.backupTime && lastBackupDay !== day) {
    lastBackupDay = day;
    try { await backup.create('scheduled'); backup.prune(); } catch (e) { console.error('[backup] scheduled backup failed', e); }
  }
}

function start() {
  setInterval(sendDueReminders, 15000);
  setInterval(maybeBackup, 30000);
  setInterval(() => {
    // tidy sessions unused for over 400 days
    db().prepare("DELETE FROM sessions WHERE last_seen < datetime('now','-400 days')").run();
  }, 6 * 3600000);
  sendDueReminders();
}

module.exports = { start, sendDueReminders };
