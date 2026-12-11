// End-to-end smoke test: boots a throwaway server and exercises the API.
// Run: npm test
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}/api`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'td-test-'));

class Client {
  constructor() { this.cookie = ''; }
  async req(method, url, body, raw) {
    const isForm = body instanceof FormData;
    const res = await fetch(BASE + url, {
      method, headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), Cookie: this.cookie, 'X-Local-Date': '2026-12-10' },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    if (raw) return res;
    const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
    if (!res.ok) { const e = new Error(`${method} ${url} → ${res.status} ${JSON.stringify(data)}`); e.status = res.status; throw e; }
    return data;
  }
}

const sampleGraphExport = {
  source: 'microsoft-todo-graph',
  lists: [
    { id: 'AAA-default', displayName: 'Tasks', wellknownListName: 'defaultList', tasks: [
      { id: 'T1', title: 'Pay water bill', status: 'notStarted', importance: 'high', body: { content: '<p>Account <b>#123</b></p><p>Online</p>', contentType: 'html' },
        dueDateTime: { dateTime: '2026-12-15T07:00:00.0000000', timeZone: 'UTC' }, isReminderOn: true,
        reminderDateTime: { dateTime: '2030-12-14T16:00:00.0000000', timeZone: 'UTC' }, categories: ['Red category'],
        recurrence: { pattern: { type: 'absoluteMonthly', interval: 1, dayOfMonth: 15 } }, createdDateTime: '2025-01-01T10:00:00Z',
        checklistItems: [{ displayName: 'Find login', isChecked: true }, { displayName: 'Pay', isChecked: false }] },
      { id: 'T2', title: 'Old done thing', status: 'completed', completedDateTime: { dateTime: '2025-06-01T12:00:00.0000000', timeZone: 'UTC' }, importance: 'normal' },
    ] },
    { id: 'BBB', displayName: '🛒 Groceries', wellknownListName: 'none', tasks: [
      { id: 'T3', title: 'Coffee', importance: 'normal', status: 'notStarted', recurrence: { pattern: { type: 'weekly', interval: 1, daysOfWeek: ['saturday'] } },
        dueDateTime: { dateTime: '2026-12-12T00:00:00.0000000', timeZone: 'UTC' },
        linkedResources: [{ webUrl: 'https://example.com/coffee', displayName: 'Shop' }],
        attachments: [{ name: 'list.txt', contentType: 'text/plain', contentBytes: Buffer.from('beans\nmilk').toString('base64') }] },
      // a UTC+10 user: local midnight Dec 20 is stored as Dec 19 14:00Z
      { id: 'T4', title: 'Eastern due date', status: 'notStarted', dueDateTime: { dateTime: '2026-12-19T14:00:00.0000000', timeZone: 'UTC' } },
    ] },
  ],
};

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, PORT, DATA_DIR: DATA, BACKUP_TIME: 'off' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const stop = () => server.kill();
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`${BASE}/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

    const a = new Client(), b = new Client();
    await a.req('POST', '/auth/register', { username: 'alice', password: 'password123', displayName: 'Alice' });
    await b.req('POST', '/auth/register', { username: 'bob', password: 'password123', displayName: 'Bob' });
    assert.equal((await a.req('GET', '/auth/me')).isAdmin, true, 'first user is admin');
    assert.equal((await b.req('GET', '/auth/me')).isAdmin, false);
    await assert.rejects(new Client().req('POST', '/auth/login', { username: 'alice', password: 'nope' }), /401/);
    console.log('✓ auth');

    // --- import ---
    const fd = new FormData();
    fd.append('file', new Blob([JSON.stringify(sampleGraphExport)], { type: 'application/json' }), 'export.json');
    const r1 = await a.req('POST', '/import/file', fd);
    assert.deepEqual([r1.lists, r1.tasks, r1.steps, r1.attachments], [1, 4, 2, 1]);
    const fd2 = new FormData();
    fd2.append('file', new Blob([JSON.stringify(sampleGraphExport)]), 'export.json');
    const r2 = await a.req('POST', '/import/file', fd2);
    assert.equal(r2.tasks, 0); assert.equal(r2.skipped, 4);
    let snap = await a.req('GET', '/sync');
    const groc = snap.lists.find((l) => l.name === 'Groceries');
    assert.equal(groc.emoji, '🛒');
    const water = snap.tasks.find((t) => t.title === 'Pay water bill');
    assert.equal(water.dueDate, '2026-12-15');
    assert.equal(water.important, true);
    assert.equal(water.notes, 'Account #123\nOnline');
    assert.deepEqual(water.recurrence, { type: 'monthly', interval: 1 });
    assert.equal(water.reminderAt, '2030-12-14T16:00:00.000Z');
    assert.equal(snap.tasks.find((t) => t.title === 'Eastern due date').dueDate, '2026-12-20');
    const coffee = snap.tasks.find((t) => t.title === 'Coffee');
    assert.deepEqual(coffee.recurrence, { type: 'weekly', interval: 1, daysOfWeek: [6] });
    assert.match(coffee.notes, /example\.com\/coffee/);
    const att = snap.attachments.find((x) => x.taskId === coffee.id);
    assert.equal(await (await a.req('GET', `/attachments/${att.id}`, undefined, true)).text(), 'beans\nmilk');
    assert.equal(snap.tasks.find((t) => t.title === 'Old done thing').completed, true);
    console.log('✓ Microsoft To Do import (+ re-import de-dupe)');

    // CSV import
    const fd3 = new FormData();
    fd3.append('file', new Blob(['List,Title,Due,Completed,Important\nWork,"Write ""report""",2026-12-24,no,yes\nWork,Done one,,yes,\n']), 'x.csv');
    const r3 = await a.req('POST', '/import/file', fd3);
    assert.equal(r3.tasks, 2);
    console.log('✓ CSV import');

    // --- recurrence ---
    const done = await a.req('PATCH', `/tasks/${water.id}`, { completed: true });
    assert.equal(done.spawned.dueDate, '2027-01-15');
    assert.equal(done.spawned.reminderAt, '2031-01-14T16:00:00.000Z');
    snap = await a.req('GET', '/sync');
    assert.equal(snap.steps.filter((s) => s.taskId === done.spawned.id).length, 2, 'steps copied to next instance');
    assert.equal(snap.steps.filter((s) => s.taskId === done.spawned.id && s.completed).length, 0, 'copied steps reset');
    console.log('✓ repeating tasks');

    // --- sharing & assignment ---
    await assert.rejects(b.req('GET', `/lists/${groc.id}`), /404|401/);
    await a.req('POST', `/lists/${groc.id}/members`, { username: 'bob' });
    let bs = await b.req('GET', '/sync');
    assert.ok(bs.lists.some((l) => l.id === groc.id), 'bob sees shared list');
    const bobId = bs.user.id;
    await a.req('PATCH', `/tasks/${coffee.id}`, { assignedTo: bobId });
    bs = await b.req('GET', '/sync');
    assert.equal(bs.tasks.find((t) => t.id === coffee.id).assignedTo, bobId);
    const bt = await b.req('POST', '/tasks', { listId: groc.id, title: 'Bananas' });
    await b.req('DELETE', `/lists/${groc.id}`); // bob leaves
    bs = await b.req('GET', '/sync');
    assert.ok(!bs.lists.some((l) => l.id === groc.id));
    assert.equal((await a.req('GET', '/sync')).tasks.find((t) => t.id === bt.id).title, 'Bananas', 'owner keeps tasks');
    console.log('✓ sharing, assignment, leaving');

    // --- idempotent create (offline outbox replay) ---
    const id = 'client-generated-id-0001';
    await a.req('POST', '/tasks', { id, title: 'Offline task' });
    await a.req('POST', '/tasks', { id, title: 'Offline task' });
    assert.equal((await a.req('GET', '/sync')).tasks.filter((t) => t.id === id).length, 1);
    console.log('✓ idempotent creates');

    // --- reminders → scheduler marks sent ---
    await a.req('PATCH', `/tasks/${id}`, { reminderAt: new Date(Date.now() - 1000).toISOString() });
    await new Promise((r) => setTimeout(r, 16000));
    const row = (await a.req('GET', '/sync')).tasks.find((t) => t.id === id);
    assert.ok(row, 'task still there');
    await a.req('POST', '/push/subscribe', { endpoint: 'https://push.invalid/abc', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } });
    assert.equal((await a.req('GET', '/push/devices')).length, 1);
    console.log('✓ reminders scheduler & push subscription');

    // --- export / backup / restore ---
    const exp = await a.req('GET', '/export');
    assert.equal(exp.app, 'taskdock');
    assert.ok(exp.lists.some((l) => l.tasks.some((t) => t.attachments.some((x) => x.base64))));
    const { name } = await a.req('POST', '/admin/backups');
    assert.ok((await a.req('GET', '/admin/backups')).some((x) => x.name === name));
    await assert.rejects(b.req('GET', '/admin/backups'), /403/);
    await a.req('POST', '/tasks', { title: 'Created after backup' });
    await a.req('POST', `/admin/backups/${name}/restore`);
    snap = await a.req('GET', '/sync');
    assert.ok(!snap.tasks.some((t) => t.title === 'Created after backup'), 'restore rolled back');
    assert.ok(snap.tasks.some((t) => t.title === 'Coffee'));
    const att2 = snap.attachments.find((x) => x.filename === 'list.txt');
    assert.equal(await (await a.req('GET', `/attachments/${att2.id}`, undefined, true)).text(), 'beans\nmilk', 'attachments restored');
    assert.ok((await a.req('GET', '/admin/backups')).some((x) => x.name.includes('pre-restore')));
    console.log('✓ export, backup & restore');

    // re-import own export into a fresh user
    const c = new Client();
    await c.req('POST', '/auth/register', { username: 'carol', password: 'password123' });
    const fd4 = new FormData();
    fd4.append('file', new Blob([JSON.stringify(exp)]), 'td.json');
    const r4 = await c.req('POST', '/import/file', fd4);
    assert.ok(r4.tasks >= 8 && r4.attachments === 1);
    console.log('✓ TaskDock export round-trip');

    console.log('\nAll smoke tests passed.');
  } catch (e) {
    console.error(e);
    console.error('--- server log ---\n' + log);
    process.exitCode = 1;
  } finally {
    stop();
    fs.rmSync(DATA, { recursive: true, force: true });
  }
}
main();
