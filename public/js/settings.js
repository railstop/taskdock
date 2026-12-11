// Settings, sharing, import/export and admin (users + backups).
import { html, useState, useEffect } from '../vendor/preact-htm.js';
import {
  S, setUI, me, settings, saveSettings, saveCategories, request, toast, sync, pushState, enablePush, disablePush, listById, closeDialog,
} from './store.js';
import { Icon, isIOS, isStandalone, fmtSize, fmtDateTimeLong, initials } from './util.js';
import { Modal } from './ui.js';

let installEvent = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; });
export const canInstall = () => !!installEvent;
export async function promptInstall() { if (installEvent) { installEvent.prompt(); await installEvent.userChoice; installEvent = null; } }

function Toggle({ label, sub, checked, onChange }) {
  return html`<label class="toggle-row"><div class="grow"><div>${label}</div>${sub && html`<div class="sub">${sub}</div>`}</div>
    <input type="checkbox" class="switch" checked=${checked} onChange=${(e) => onChange(e.target.checked)} /></label>`;
}

// ---------- tabs ----------
function General() {
  const s = settings();
  return html`
    <h3>Appearance</h3>
    <div class="seg">${['system', 'light', 'dark'].map((t) => html`<button class=${s.theme === t ? 'on' : ''} onClick=${() => saveSettings({ theme: t })}>${t[0].toUpperCase() + t.slice(1)}</button>`)}</div>
    <h3>Tasks</h3>
    <${Toggle} label="Add new tasks on top" checked=${s.addToTop} onChange=${(v) => saveSettings({ addToTop: v })} />
    <${Toggle} label="Move starred tasks to top" checked=${s.moveStarredToTop} onChange=${(v) => saveSettings({ moveStarredToTop: v })} />
    <${Toggle} label="Play completion sound" checked=${s.completionSound} onChange=${(v) => saveSettings({ completionSound: v })} />
    <${Toggle} label="Confirm before deleting" checked=${s.confirmDelete} onChange=${(v) => saveSettings({ confirmDelete: v })} />
    <${Toggle} label="Show tasks due today in My Day" checked=${s.showDueTodayInMyDay} onChange=${(v) => saveSettings({ showDueTodayInMyDay: v })} />
    <h3>Keyboard shortcuts</h3>
    <p class="muted small">Ctrl/⌘ + N new task · Ctrl/⌘ + F search · Ctrl/⌘ + D add to My Day · Ctrl/⌘ + T mark completed · Esc close</p>`;
}

function SmartLists() {
  const s = settings().smartLists;
  const items = [['myDay', 'My Day'], ['important', 'Important'], ['planned', 'Planned'], ['assigned', 'Assigned to me'], ['all', 'All'], ['completed', 'Completed']];
  return html`<p class="muted">Choose which smart lists show in the sidebar.</p>
    ${items.map(([k, l]) => html`<${Toggle} label=${l} checked=${s[k]} onChange=${(v) => saveSettings({ smartLists: { [k]: v } })} />`)}
    <${Toggle} label="Auto-hide empty smart lists" checked=${settings().autoHideEmptySmartLists} onChange=${(v) => saveSettings({ autoHideEmptySmartLists: v })} />`;
}

function Notifications() {
  const [st, setSt] = useState('…');
  const [devices, setDevices] = useState([]);
  const [busy, setBusy] = useState(false);
  const refresh = async () => { setSt(await pushState().catch(() => 'unsupported')); setDevices(await request('GET', '/push/devices').catch(() => [])); };
  useEffect(() => { refresh(); }, []);
  const run = (fn) => async () => { setBusy(true); try { await fn(); } catch (e) { toast(e.message, { error: true }); } setBusy(false); refresh(); };
  const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
  return html`
    <p class="muted">Reminders arrive as notifications on every device where you turn them on — even when TaskDock is closed.</p>
    ${!secure && html`<div class="callout warn">Notifications and installing need HTTPS. Put TaskDock behind your reverse proxy or a Cloudflare Tunnel (see README).</div>`}
    ${st === 'needs-install' && html`<div class="callout">
      <b>iPhone / iPad:</b> notifications only work from the Home Screen app.
      <ol><li>Tap the <b>Share</b> button in Safari</li><li>Choose <b>Add to Home Screen</b></li><li>Open TaskDock from your Home Screen, come back here and tap <b>Turn on</b>.</li></ol>
      Needs iOS/iPadOS 16.4 or later.</div>`}
    ${st === 'denied' && html`<div class="callout warn">Notifications are blocked for this site. Allow them in your browser's site settings${isIOS() ? ' (iOS: Settings → Notifications → TaskDock)' : ''}, then reload.</div>`}
    ${st === 'unsupported' && html`<div class="callout warn">This browser doesn't support web push notifications.</div>`}
    <div class="row gap wrap">
      ${st === 'off' && html`<button class="btn primary" disabled=${busy} onClick=${run(enablePush)}><${Icon} name="bell" size=${16} /> Turn on for this device</button>`}
      ${st === 'on' && html`<span class="pill ok">On for this device</span>
        <button class="btn" disabled=${busy} onClick=${run(async () => { const r = await request('POST', '/push/test'); toast(`Sent to ${r.sent} of ${r.devices} device(s)`); })}>Send test</button>
        <button class="btn" disabled=${busy} onClick=${run(disablePush)}>Turn off</button>`}
    </div>
    <h3>Devices receiving reminders</h3>
    ${devices.length ? devices.map((d) => html`<div class="list-row"><div class="grow"><div>${deviceName(d.user_agent)}</div><div class="sub">Added ${fmtDateTimeLong(d.created_at)}</div></div>
      <button class="icon-btn" aria-label="Remove device" onClick=${run(() => request('DELETE', `/push/devices/${d.id}`))}><${Icon} name="trash" size=${18} /></button></div>`)
    : html`<p class="muted">None yet.</p>`}`;
}
function deviceName(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return `${os}${br ? ' · ' + br : ''}`;
}

function Categories() {
  const [cats, setCats] = useState(me().categories.map((c) => ({ ...c })));
  const set = (i, k, v) => { const n = cats.map((c, j) => (j === i ? { ...c, [k]: v } : c)); setCats(n); };
  return html`<p class="muted">Categories are colour labels you can add to any task.</p>
    ${cats.map((c, i) => html`<div class="row gap cat-row">
      <input type="color" value=${c.color} onInput=${(e) => set(i, 'color', e.target.value)} onChange=${() => saveCategories(cats)} />
      <input class="input grow" value=${c.name} onInput=${(e) => set(i, 'name', e.target.value)} onBlur=${() => saveCategories(cats.filter((x) => x.name.trim()))} />
      <button class="icon-btn" aria-label="Delete category" onClick=${() => { const n = cats.filter((_, j) => j !== i); setCats(n); saveCategories(n); }}><${Icon} name="trash" size=${18} /></button>
    </div>`)}
    <button class="btn" onClick=${() => { const n = [...cats, { name: 'New category', color: '#0078d4' }]; setCats(n); saveCategories(n); }}><${Icon} name="plus" size=${16} /> Add category</button>`;
}

function Account() {
  const [name, setName] = useState(me().displayName);
  const [pw, setPw] = useState({ current: '', next: '' });
  return html`
    <div class="row gap"><span class="avatar lg">${initials(me().displayName)}</span><div><b>${me().displayName}</b><div class="muted">@${me().username}${me().isAdmin ? ' · admin' : ''}</div></div></div>
    <h3>Display name</h3>
    <div class="row gap"><input class="input grow" value=${name} onInput=${(e) => setName(e.target.value)} />
      <button class="btn" onClick=${() => { saveSettings({ displayName: name }); S.data.user.displayName = name; toast('Saved'); }}>Save</button></div>
    <h3>Change password</h3>
    <input class="input" type="password" placeholder="Current password" autocomplete="current-password" value=${pw.current} onInput=${(e) => setPw({ ...pw, current: e.target.value })} />
    <input class="input" type="password" placeholder="New password (8+ characters)" autocomplete="new-password" value=${pw.next} onInput=${(e) => setPw({ ...pw, next: e.target.value })} />
    <button class="btn" onClick=${async () => { try { await request('POST', '/auth/password', pw); setPw({ current: '', next: '' }); toast('Password changed. Other devices were signed out.'); } catch (e) { toast(e.message, { error: true }); } }}>Change password</button>
    <h3>Session</h3>
    <button class="btn danger-outline" onClick=${async () => { await request('POST', '/auth/logout').catch(() => {}); localStorage.removeItem('td_cache'); location.reload(); }}><${Icon} name="logout" size=${16} /> Sign out</button>`;
}

function ImportExport() {
  const [job, setJob] = useState(null);
  const [clientId, setClientId] = useState(localStorage.getItem('td_ms_client') || '');
  const [tenant, setTenant] = useState('common');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      const j = await request('GET', '/import/graph').catch(() => null);
      if (!alive) return;
      setJob(j);
      if (j && ['waiting', 'fetching', 'importing'].includes(j.status)) setTimeout(poll, 2000);
      if (j && j.status === 'done') sync();
    };
    poll();
    return () => { alive = false; };
  }, [job && job.status === 'waiting' ? job.userCode : null]);

  const startGraph = async () => {
    setBusy(true);
    try { localStorage.setItem('td_ms_client', clientId); setJob(await request('POST', '/import/graph', { clientId, tenant })); }
    catch (e) { toast(e.message, { error: true }); }
    setBusy(false);
  };
  const importFile = async (f) => {
    if (!f) return;
    setBusy(true);
    const fd = new FormData(); fd.append('file', f);
    try { const r = await request('POST', '/import/file', fd); setResult(r); sync(); }
    catch (e) { toast(e.message, { error: true }); }
    setBusy(false);
  };
  const Summary = ({ r }) => html`<div class="callout ok">Imported ${r.lists} new list(s), ${r.tasks} task(s), ${r.steps} step(s), ${r.attachments} file(s).${r.skipped ? ` Skipped ${r.skipped} already-imported task(s).` : ''}</div>`;
  const active = job && ['waiting', 'fetching', 'importing'].includes(job.status);

  return html`
    <h3>Import from Microsoft To Do (live)</h3>
    <p class="muted">Signs in to your Microsoft account with read-only access, copies every list, task, step, note, due date, reminder, repeat rule, category and attached file, then imports it. Safe to run more than once — tasks already imported are skipped.</p>
    ${!(job && job.serverClientId) && html`
      <label class="field"><span>Application (client) ID</span>
        <input class="input" placeholder="00000000-0000-0000-0000-000000000000" value=${clientId} onInput=${(e) => setClientId(e.target.value.trim())} /></label>
      <p class="muted small">Create one free in the Azure / Entra portal — README → "Import from Microsoft To Do" has the 2-minute steps.</p>`}
    <label class="field"><span>Account type</span>
      <select class="input" value=${tenant} onChange=${(e) => setTenant(e.target.value)}>
        <option value="common">Personal or work/school (common)</option>
        <option value="consumers">Personal Microsoft account only</option>
        <option value="organizations">Work or school only</option>
      </select></label>
    ${!active && html`<button class="btn primary" disabled=${busy} onClick=${startGraph}><${Icon} name="download" size=${16} /> Import from Microsoft</button>`}
    ${job && job.status === 'waiting' && html`<div class="callout">
      <div>1. Open <a href=${job.verificationUri} target="_blank" rel="noopener"><b>${job.verificationUri}</b></a></div>
      <div>2. Enter this code: <code class="big-code" onClick=${() => navigator.clipboard?.writeText(job.userCode).then(() => toast('Code copied'))}>${job.userCode}</code></div>
      <div class="muted small">Waiting for you to sign in…</div></div>`}
    ${job && job.status === 'fetching' && html`<div class="callout">Reading from Microsoft… ${job.progress ? `${job.progress.listsDone}/${job.progress.lists} lists, ${job.progress.tasks} tasks` : ''}</div>`}
    ${job && job.status === 'importing' && html`<div class="callout">Importing…</div>`}
    ${job && job.status === 'done' && job.result && html`<${Summary} r=${job.result} />${job.exportFile && html`<p class="muted small">A full copy of the Microsoft data was saved as <code>${job.exportFile}</code> in the backups folder.</p>`}`}
    ${job && job.status === 'error' && html`<div class="callout warn">${job.error}</div>`}

    <h3>Import from a file</h3>
    <p class="muted">JSON from <code>Export-MSToDo.ps1</code>, a TaskDock export, or a CSV with columns like <code>List, Title, Notes, Due, Completed, Important</code>.</p>
    <label class="btn"><${Icon} name="upload" size=${16} /> Choose file…<input type="file" hidden accept=".json,.csv,application/json,text/csv" onChange=${(e) => { importFile(e.target.files[0]); e.target.value = ''; }} /></label>
    ${result && html`<${Summary} r=${result} />`}

    <h3>Export</h3>
    <p class="muted">Download all your lists and tasks (including attached files) as one JSON file. It can be imported back into any TaskDock server.</p>
    <a class="btn" href="/api/export" download><${Icon} name="download" size=${16} /> Export my data</a>`;
}

function Admin() {
  const [ov, setOv] = useState(null);
  const [backups, setBackups] = useState([]);
  const [busy, setBusy] = useState(false);
  const [nu, setNu] = useState({ username: '', password: '', isAdmin: false });
  const load = async () => { setOv(await request('GET', '/admin/overview')); setBackups(await request('GET', '/admin/backups')); };
  useEffect(() => { load().catch((e) => toast(e.message, { error: true })); }, []);
  const run = (fn, ok) => async () => { setBusy(true); try { await fn(); if (ok) toast(ok); } catch (e) { toast(e.message, { error: true }); } setBusy(false); load(); };
  if (!ov) return html`<p class="muted">Loading…</p>`;
  const restore = (name) => run(async () => {
    if (!confirm(`Restore "${name}"?\n\nAll current data on this server will be replaced by the backup. A safety backup of the current data is taken first.`)) return;
    await request('POST', `/admin/backups/${encodeURIComponent(name)}/restore`); await sync();
  }, 'Restored');
  return html`
    <div class="stats">${Object.entries(ov.counts).map(([k, v]) => html`<div><b>${v}</b><span>${k}</span></div>`)}</div>
    <p class="muted small">Version ${ov.version} · database schema v${ov.schema}</p>

    <h3>Backups</h3>
    <p class="muted">Automatic backup daily at <b>${ov.backupTime}</b>, keeping the last ${ov.backupKeep}. Stored in <code>${ov.backupDir}</code> (map it to your NAS in docker-compose).</p>
    <div class="row gap wrap">
      <button class="btn primary" disabled=${busy} onClick=${run(() => request('POST', '/admin/backups'), 'Backup created')}><${Icon} name="download" size=${16} /> Back up now</button>
      <label class="btn"><${Icon} name="upload" size=${16} /> Restore from file…<input type="file" hidden accept=".gz,.tgz,application/gzip" onChange=${(e) => {
        const f = e.target.files[0]; e.target.value = '';
        if (!f || !confirm(`Restore from "${f.name}"?\n\nAll current data will be replaced. A safety backup is taken first.`)) return;
        const fd = new FormData(); fd.append('file', f);
        run(async () => { await request('POST', '/admin/restore', fd); await sync(); }, 'Restored')();
      }} /></label>
    </div>
    <div class="backup-list">${backups.length ? backups.map((b) => html`<div class="list-row">
      <div class="grow"><div class="mono">${b.name}</div><div class="sub">${fmtDateTimeLong(b.createdAt)} · ${fmtSize(b.size)}</div></div>
      <a class="icon-btn" href=${`/api/admin/backups/${encodeURIComponent(b.name)}`} download title="Download"><${Icon} name="download" size=${18} /></a>
      ${b.name.endsWith('.tar.gz') && html`<button class="icon-btn" title="Restore" disabled=${busy} onClick=${restore(b.name)}><${Icon} name="refresh" size=${18} /></button>`}
      <button class="icon-btn" title="Delete" disabled=${busy} onClick=${run(async () => { if (confirm(`Delete ${b.name}?`)) await request('DELETE', `/admin/backups/${encodeURIComponent(b.name)}`); })}><${Icon} name="trash" size=${18} /></button>
    </div>`) : html`<p class="muted">No backups yet.</p>`}</div>

    <h3>Users</h3>
    <${Toggle} label="Allow new sign-ups" sub="Turn off once everyone in your household has an account." checked=${ov.allowRegistration}
      onChange=${(v) => run(() => request('PATCH', '/admin/settings', { allowRegistration: v }))()} />
    ${ov.users.map((u) => html`<div class="list-row"><span class="avatar sm">${initials(u.display_name)}</span>
      <div class="grow"><div>${u.display_name} ${u.is_admin ? html`<span class="pill">admin</span>` : ''}</div><div class="sub">@${u.username}</div></div>
      <button class="btn small" onClick=${run(async () => { const p = prompt(`New password for ${u.username} (8+ characters):`); if (p) await request('PATCH', `/admin/users/${u.id}`, { password: p }); }, 'Password reset')}>Reset password</button>
      ${u.id !== me().id && html`<button class="icon-btn" title="Delete user" onClick=${run(async () => { if (confirm(`Delete ${u.username} and all lists they own?`)) await request('DELETE', `/admin/users/${u.id}`); })}><${Icon} name="trash" size=${18} /></button>`}
    </div>`)}
    <div class="new-user">
      <input class="input" placeholder="Username" value=${nu.username} onInput=${(e) => setNu({ ...nu, username: e.target.value })} />
      <input class="input" type="password" placeholder="Password" value=${nu.password} onInput=${(e) => setNu({ ...nu, password: e.target.value })} />
      <label class="row gap small"><input type="checkbox" checked=${nu.isAdmin} onChange=${(e) => setNu({ ...nu, isAdmin: e.target.checked })} /> Admin</label>
      <button class="btn" disabled=${busy} onClick=${run(async () => { await request('POST', '/admin/users', nu); setNu({ username: '', password: '', isAdmin: false }); }, 'User created')}>Add user</button>
    </div>`;
}

function About() {
  const [checking, setChecking] = useState(false);
  return html`
    <p><b>TaskDock</b> ${S.data.version}</p>
    <p class="muted">A self-hosted home for your tasks — lists, My Day, steps, reminders, repeats, files and sharing, on every device.</p>
    <h3>Updates</h3>
    <p class="muted">The server updates when you pull a new image (see README). Open apps pick up the new version automatically and show a “Reload” banner.</p>
    <button class="btn" disabled=${checking} onClick=${async () => { setChecking(true); const r = await navigator.serviceWorker?.getRegistration(); await r?.update(); setChecking(false); toast(S.ui.updateReady ? 'Update ready — reload to apply' : 'You are on the latest version'); }}>
      <${Icon} name="refresh" size=${16} /> Check for updates</button>
    <h3>Install</h3>
    ${isStandalone() ? html`<p class="muted">Installed ✓</p>`
    : canInstall() ? html`<button class="btn primary" onClick=${promptInstall}>Install TaskDock</button>`
    : isIOS() ? html`<p class="muted">In Safari tap Share → Add to Home Screen.</p>`
    : html`<p class="muted">Use your browser's “Install app” option (address bar or menu).</p>`}`;
}

export function SettingsDialog() {
  const [tab, setTab] = useState(S.ui.dialog.tab || 'general');
  const tabs = [['general', 'General', 'settings'], ['smart', 'Smart lists', 'list'], ['notify', 'Notifications', 'bell'], ['cats', 'Categories', 'tag'],
    ['import', 'Import & export', 'upload'], ['account', 'Account', 'user'], me().isAdmin && ['admin', 'Server & backups', 'folder'], ['about', 'About', 'eye']].filter(Boolean);
  const Body = { general: General, smart: SmartLists, notify: Notifications, cats: Categories, import: ImportExport, account: Account, admin: Admin, about: About }[tab];
  return html`<${Modal} title="Settings" wide onClose=${closeDialog}>
    <div class="settings">
      <nav class="settings-nav">${tabs.map(([k, l, i]) => html`<button class=${tab === k ? 'on' : ''} onClick=${() => setTab(k)}><${Icon} name=${i} size=${18} /><span>${l}</span></button>`)}</nav>
      <div class="settings-body"><${Body} /></div>
    </div>
  </${Modal}>`;
}

export function ShareDialog() {
  const l = listById(S.ui.dialog.listId);
  const [users, setUsers] = useState([]);
  const [name, setName] = useState('');
  useEffect(() => { request('GET', '/users').then(setUsers).catch(() => {}); }, []);
  if (!l) return null;
  const owner = l.role === 'owner';
  const add = async (username) => {
    try { await request('POST', `/lists/${l.id}/members`, { username }); setName(''); await sync(); toast(`Shared with ${username}`); }
    catch (e) { toast(e.message, { error: true }); }
  };
  const remove = async (m) => {
    try { await request('DELETE', `/lists/${l.id}/members/${m.id}`); await sync(); } catch (e) { toast(e.message, { error: true }); }
  };
  const candidates = users.filter((u) => !l.members.some((m) => m.id === u.id));
  return html`<${Modal} title=${`Share “${l.name}”`} onClose=${closeDialog}>
    <p class="muted">People on this TaskDock server can see, add and complete tasks in a shared list, and tasks can be assigned to them.</p>
    ${l.members.map((m) => html`<div class="list-row"><span class="avatar sm">${initials(m.displayName)}</span>
      <div class="grow">${m.displayName}${m.id === me().id ? ' (me)' : ''}<div class="sub">${m.role === 'owner' ? 'Owner' : 'Member'}</div></div>
      ${owner && m.role !== 'owner' && html`<button class="btn small" onClick=${() => remove(m)}>Remove</button>`}
    </div>`)}
    ${owner ? html`<h3>Invite</h3>
      ${candidates.length ? html`<div class="row gap"><select class="input grow" value=${name} onChange=${(e) => setName(e.target.value)}>
        <option value="">Choose a person…</option>${candidates.map((u) => html`<option value=${u.username}>${u.displayName} (@${u.username})</option>`)}</select>
        <button class="btn primary" disabled=${!name} onClick=${() => add(name)}>Share</button></div>`
      : html`<p class="muted">No other users yet. ${me().isAdmin ? 'Add people in Settings → Server & backups.' : 'Ask the admin to create accounts.'}</p>`}`
    : html`<button class="btn danger-outline" onClick=${async () => { await remove(me()); closeDialog(); setUI({ view: { type: 'smart', id: 'myday' } }); }}>Leave list</button>`}
  </${Modal}>`;
}
