// Repeat rules, modelled on To Do / Microsoft Graph "patternedRecurrence".
// rule = { type: 'daily'|'weekly'|'monthly'|'yearly', interval: n>=1, daysOfWeek?: [0..6] (0=Sun) }

const DAY = 86400000;

function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function fmtDate(dt) {
  return dt.toISOString().slice(0, 10);
}
function daysInMonth(y, m) { // m 0-based
  return new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
}
function addMonths(dt, n) {
  const y = dt.getUTCFullYear(), m = dt.getUTCMonth() + n, d = dt.getUTCDate();
  const ty = y + Math.floor(m / 12), tm = ((m % 12) + 12) % 12;
  return new Date(Date.UTC(ty, tm, Math.min(d, daysInMonth(ty, tm))));
}
function startOfWeek(dt) { // Sunday-based
  return new Date(dt.getTime() - dt.getUTCDay() * DAY);
}

function normalize(rule) {
  if (!rule || typeof rule !== 'object') return null;
  const types = ['daily', 'weekly', 'monthly', 'yearly'];
  if (!types.includes(rule.type)) return null;
  const interval = Math.max(1, Math.min(999, parseInt(rule.interval, 10) || 1));
  const out = { type: rule.type, interval };
  if (rule.type === 'weekly') {
    const days = Array.isArray(rule.daysOfWeek) ? [...new Set(rule.daysOfWeek.map(Number).filter((d) => d >= 0 && d <= 6))].sort() : [];
    if (days.length) out.daysOfWeek = days;
  }
  return out;
}

/** Next occurrence strictly after `from` (YYYY-MM-DD). */
function nextDate(rule, from) {
  const base = parseDate(from);
  switch (rule.type) {
    case 'daily':
      return fmtDate(new Date(base.getTime() + rule.interval * DAY));
    case 'weekly': {
      const days = rule.daysOfWeek && rule.daysOfWeek.length ? rule.daysOfWeek : [base.getUTCDay()];
      const baseWeek = startOfWeek(base).getTime();
      for (let i = 1; i <= 7 * rule.interval + 7; i++) {
        const d = new Date(base.getTime() + i * DAY);
        const weeks = Math.round((startOfWeek(d).getTime() - baseWeek) / (7 * DAY));
        if (weeks % rule.interval === 0 && days.includes(d.getUTCDay())) return fmtDate(d);
      }
      return fmtDate(new Date(base.getTime() + 7 * rule.interval * DAY));
    }
    case 'monthly':
      return fmtDate(addMonths(base, rule.interval));
    case 'yearly':
      return fmtDate(addMonths(base, 12 * rule.interval));
    default:
      return null;
  }
}

function dayDiff(a, b) {
  return Math.round((parseDate(b) - parseDate(a)) / DAY);
}

/**
 * Given a task being completed, compute due/reminder for the next instance.
 * todayLocal: YYYY-MM-DD used when the task has no due date.
 */
function nextInstance(task, rule, todayLocal) {
  const anchor = task.due_date || (task.reminder_at ? task.reminder_at.slice(0, 10) : todayLocal);
  const nextDue = nextDate(rule, anchor);
  const shift = dayDiff(anchor, nextDue);
  let reminder = null;
  if (task.reminder_at) {
    reminder = new Date(Date.parse(task.reminder_at) + shift * DAY).toISOString();
  }
  return { due_date: task.due_date || !task.reminder_at ? nextDue : null, reminder_at: reminder };
}

module.exports = { normalize, nextDate, nextInstance };
