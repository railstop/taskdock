// App state, server sync, offline outbox and all user actions.
import { uid, today, isIOS, isStandalone, ding } from './util.js';

export const S = {
  data: null,
  ui: {
    view: { type: 'smart', id: 'myday' },
    taskId: null,
    search: '',
    mobileScreen: 'home', // home | list  (phones only)
    dialog: null, // {type, ...}
    menu: null, // {x, y, items}
    toast: null,
    online: navigator.onLine,
    pending: 0,
    updateReady: false,
    authed: null, // null = unknown
    suggestions: false,
  },
};

// ---------- reactivity ----------
const listeners = new Set();
let raf = 0;
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emit() {
  if (raf) return;
  raf = requestAnimationFrame(() => { raf = 0; listeners.forEach((f) => f()); });
  saveCacheSoon();
}
// Persist the latest state (including offline edits) so a reload works without a connection.
let cacheTimer;
function saveCacheSoon() {
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(saveCacheNow, 300);
}
function saveCacheNow() { clearTimeout(cacheTimer); if (S.data) { try { localStorage.setItem('td_cache', JSON.stringify(S.data)); } catch { /* quota */ } } }
addEventListener('pagehide', saveCacheNow);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveCacheNow(); });
export function setUI(patch) { Object.assign(S.ui, patch); emit(); }

let toastTimer;
export function toast(msg, opts = {}) {
  clearTimeout(toastTimer);
  S.ui.toast = { msg, ...opts };
  emit();
  toastTimer = setTimeout(() => { S.ui.toast = null; emit(); }, opts.ms || 4000);
}

// ---------- networking ----------
const CLIENT_ID = sessionStorage.getItem('td_client') || uid();
sessionStorage.setItem('td_client', CLIENT_ID);
const OUTBOX_KEY = 'td_outbox';
const CACHE_KEY = 'td_cache';

function headers(json = true) {
  const h = { 'X-Client-Id': CLIENT_ID, 'X-Local-Date': today() };
  if (json) h['Content-Type'] = 'application/json';
  return h;
}

export class ApiError extends Error {}

export async function request(method, url, body) {
  const res = await fetch('/api' + url, {
    method, headers: headers(!(body instanceof FormData)), credentials: 'same-origin',
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  if (res.status === 401 && !url.startsWith('/auth')) { S.ui.authed = false; emit(); throw new ApiError('Signed out'); }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError((data && data.error) || `Request failed (${res.status})`);
  return data;
}

function loadOutbox() { try { return JSON.parse(localStorage.getItem(OUTBOX_KEY)) || []; } catch { return []; } }
function saveOutbox(q) { try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(q)); } catch { /* full */ } S.ui.pending = q.length; emit(); }
S.ui.pending = loadOutbox().length;

/** Send a change. If offline, it is queued and replayed in order later. */
export async function mutate(method, url, body) {
  const q = loadOutbox();
  if (q.length || !navigator.onLine) { q.push({ method, url, body }); saveOutbox(q); return null; }
  try {
    return await request(method, url, body);
  } catch (e) {
    if (e instanceof ApiError) { toast(e.message, { error: true }); scheduleSync(50); throw e; }
    q.push({ method, url, body }); saveOutbox(q); // network failure → queue
    setUI({ online: false });
    return null;
  }
}

let flushing = false;
export async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    let q = loadOutbox();
    while (q.length) {
      const it = q[0];
      try { await request(it.method, it.url, it.body); }
      catch (e) {
        if (!(e instanceof ApiError)) { setUI({ online: false }); return false; } // still offline
        console.warn('Dropped queued change:', it, e.message); // rejected by server — drop it
      }
      q.shift(); saveOutbox(q);
    }
    setUI({ online: true });
    return true;
  } finally { flushing = false; }
}

export async function sync() {
  if (loadOutbox().length && !(await flush())) return;
  try {
    const snap = await request('GET', '/sync');
    S.data = snap;
    S.ui.authed = true;
    S.ui.online = true;
    applyTheme();
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(snap)); } catch { /* quota */ }
    emit();
  } catch (e) {
    if (!(e instanceof ApiError)) setUI({ online: false });
  }
}
let syncTimer;
export function scheduleSync(ms = 300) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, ms); }

export function loadCache() {
  try { const c = JSON.parse(localStorage.getItem(CACHE_KEY)); if (c) { S.data = c; applyTheme(); } } catch { /* none */ }
}

let es;
export function connectEvents() {
  if (es) es.close();
  es = new EventSource(`/api/events?clientId=${encodeURIComponent(CLIENT_ID)}`);
  es.addEventListener('changed', () => scheduleSync());
  es.addEventListener('reload', () => { toast('Data was restored from a backup'); scheduleSync(10); });
  es.onopen = () => scheduleSync(10);
  es.onerror = () => { if (!navigator.onLine) setUI({ online: false }); };
}

window.addEventListener('online', () => { setUI({ online: true }); sync(); });
window.addEventListener('offline', () => setUI({ online: false }));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.ui.authed) scheduleSync(50); });
setInterval(() => { if (loadOutbox().length && navigator.onLine) sync(); }, 30000);

export function applyTheme() {
  const t = S.data?.user?.settings?.theme || 'system';
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#1f1f1f' : '#f5f5f5');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

// ---------- selectors ----------
export const settings = () => S.data.user.settings;
export const me = () => S.data.user;
export const listById = (id) => S.data.lists.find((l) => l.id === id);
export const taskById = (id) => S.data.tasks.find((t) => t.id === id);
export const stepsOf = (id) => S.data.steps.filter((s) => s.taskId === id).sort((a, b) => a.position - b.position);
export const attachmentsOf = (id) => S.data.attachments.filter((a) => a.taskId === id);
export const defaultList = () => S.data.lists.find((l) => l.isDefault && l.ownerId === me().id) || S.data.lists[0];
export const isShared = (l) => l && l.members && l.members.length > 1;

export function smartFilter(id) {
  const t = today();
  const uidMe = me().id;
  switch (id) {
    case 'myday': return (x) => x.myDayDate === t || (settings().showDueTodayInMyDay && x.dueDate === t && !x.completed);
    case 'important': return (x) => x.important && !x.completed;
    case 'planned': return (x) => (x.dueDate || x.reminderAt) && !x.completed;
    case 'assigned': return (x) => x.assignedTo === uidMe && !x.completed;
    case 'all': return (x) => !x.completed;
    case 'completed': return (x) => x.completed;
    default: return () => false;
  }
}

export function countFor(view) {
  if (!S.data) return 0;
  if (view.type === 'smart') return S.data.tasks.filter((x) => !x.completed && smartFilter(view.id)(x)).length;
  return S.data.tasks.filter((x) => x.listId === view.id && !x.completed).length;
}

// ---------- local optimistic helpers ----------
function localPatchTask(id, patch) {
  const t = taskById(id);
  if (t) Object.assign(t, patch, { updatedAt: new Date().toISOString() });
  emit();
}

// ---------- actions ----------
export async function createTask(fields) {
  const s = settings();
  const listId = fields.listId || defaultList().id;
  const inList = S.data.tasks.filter((t) => t.listId === listId);
  const pos = inList.length ? (s.addToTop ? Math.min(...inList.map((t) => t.position)) - 1 : Math.max(...inList.map((t) => t.position)) + 1) : 0;
  const t = {
    id: uid(), listId, title: fields.title, notes: '', completed: false, completedAt: null, important: !!fields.important,
    dueDate: fields.dueDate || null, reminderAt: fields.reminderAt || null, recurrence: fields.recurrence || null,
    myDayDate: fields.myDayDate || null, categories: [], position: pos, createdBy: me().id, assignedTo: fields.assignedTo || null,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  S.data.tasks.push(t);
  emit();
  const { id, listId: l, title, important, dueDate, reminderAt, recurrence, myDayDate, position } = t;
  const res = await mutate('POST', '/tasks', { id, listId: l, title, important, dueDate, reminderAt, recurrence, myDayDate, position });
  if (res) Object.assign(t, res);
  if (fields.assignedTo) updateTask(t.id, { assignedTo: fields.assignedTo });
  emit();
  return t;
}

export async function updateTask(id, patch) {
  const t = taskById(id);
  if (!t) return;
  const wasDone = t.completed;
  const local = { ...patch };
  if (patch.completed === true && !wasDone) {
    local.completedAt = new Date().toISOString();
    if (settings().completionSound) ding();
  }
  if (patch.completed === false) local.completedAt = null;
  localPatchTask(id, local);
  const res = await mutate('PATCH', `/tasks/${id}`, patch);
  if (res && res.task) Object.assign(t, res.task);
  if (res && res.spawned && !taskById(res.spawned.id)) {
    S.data.tasks.push(res.spawned);
    scheduleSync(100); // pick up the copied steps
  }
  emit();
}

export async function toggleComplete(t) { return updateTask(t.id, { completed: !t.completed }); }
export async function toggleImportant(t) { return updateTask(t.id, { important: !t.important }); }
export async function toggleMyDay(t) { return updateTask(t.id, { myDayDate: t.myDayDate === today() ? null : today() }); }

export async function deleteTask(t, { confirm: ask = true } = {}) {
  if (ask && settings().confirmDelete && !(await confirmDialog(`"${t.title}" will be permanently deleted.`, 'Delete task'))) return false;
  S.data.tasks = S.data.tasks.filter((x) => x.id !== t.id);
  if (S.ui.taskId === t.id) S.ui.taskId = null;
  emit();
  await mutate('DELETE', `/tasks/${t.id}`);
  return true;
}

export async function reorderTasks(items) { // [{id, position, listId?}]
  for (const it of items) { const t = taskById(it.id); if (t) Object.assign(t, it); }
  emit();
  await mutate('POST', '/tasks/bulk', items);
}

// steps
export async function addStep(taskId, title) {
  const steps = stepsOf(taskId);
  const s = { id: uid(), taskId, title, completed: false, position: steps.length ? steps[steps.length - 1].position + 1 : 0, createdAt: new Date().toISOString() };
  S.data.steps.push(s); emit();
  await mutate('POST', `/tasks/${taskId}/steps`, { id: s.id, title, position: s.position });
}
export async function updateStep(id, patch) {
  const s = S.data.steps.find((x) => x.id === id);
  if (s) Object.assign(s, patch);
  if (patch.completed && settings().completionSound) ding();
  emit();
  await mutate('PATCH', `/steps/${id}`, patch);
}
export async function deleteStep(id) {
  S.data.steps = S.data.steps.filter((x) => x.id !== id); emit();
  await mutate('DELETE', `/steps/${id}`);
}
export async function promoteStep(id) {
  await mutate('POST', `/steps/${id}/promote`);
  S.data.steps = S.data.steps.filter((x) => x.id !== id);
  scheduleSync(10);
}

// lists & groups
export async function createList(name, groupId = null) {
  const id = uid();
  const pos = Math.max(0, ...S.data.lists.map((l) => l.position)) + 1;
  S.data.lists.push({ id, ownerId: me().id, name, emoji: null, theme: 'blue', isDefault: false, role: 'owner', groupId, position: pos, sortBy: null, sortDir: 'asc', showCompleted: true, members: [{ id: me().id, username: me().username, displayName: me().displayName, role: 'owner' }] });
  emit();
  await mutate('POST', '/lists', { id, name, groupId, position: pos });
  return id;
}
export async function updateList(id, patch) {
  const l = listById(id); if (l) Object.assign(l, patch); emit();
  await mutate('PATCH', `/lists/${id}`, patch);
}
export async function deleteList(l) {
  const own = l.role === 'owner';
  const msg = own ? `"${l.name}" and all its tasks will be permanently deleted.` : `You'll leave "${l.name}". The owner and other members keep it.`;
  if (!(await confirmDialog(msg, own ? 'Delete list' : 'Leave list'))) return;
  S.data.lists = S.data.lists.filter((x) => x.id !== l.id);
  S.data.tasks = S.data.tasks.filter((x) => x.listId !== l.id);
  S.ui.view = { type: 'smart', id: 'myday' }; S.ui.taskId = null; S.ui.mobileScreen = 'home';
  emit();
  await mutate('DELETE', `/lists/${l.id}`);
}
export async function createGroup(name) {
  const id = uid();
  const pos = Math.max(0, ...S.data.groups.map((g) => g.position), ...S.data.lists.map((l) => l.position)) + 1;
  S.data.groups.push({ id, name, position: pos, collapsed: false }); emit();
  await mutate('POST', '/groups', { id, name, position: pos });
  return id;
}
export async function updateGroup(id, patch) {
  const g = S.data.groups.find((x) => x.id === id); if (g) Object.assign(g, patch); emit();
  await mutate('PATCH', `/groups/${id}`, patch);
}
export async function deleteGroup(id) {
  S.data.groups = S.data.groups.filter((g) => g.id !== id);
  S.data.lists.forEach((l) => { if (l.groupId === id) l.groupId = null; });
  emit();
  await mutate('DELETE', `/groups/${id}`);
}

export async function saveSettings(patch) {
  const s = settings();
  if (patch.smartLists) patch = { ...patch, smartLists: { ...s.smartLists, ...patch.smartLists } };
  Object.assign(s, patch);
  applyTheme(); emit();
  await mutate('PATCH', '/settings', patch);
}
export async function saveCategories(cats) {
  S.data.user.categories = cats; emit();
  await mutate('PUT', '/categories', cats);
}

export async function uploadAttachment(taskId, file) {
  const fd = new FormData(); fd.append('file', file);
  toast(`Uploading ${file.name}…`, { ms: 60000 });
  try {
    const a = await request('POST', `/tasks/${taskId}/attachments`, fd);
    S.data.attachments.push(a);
    toast('File attached');
  } catch (e) { toast(e.message || 'Upload failed (are you offline?)', { error: true }); }
  emit();
}
export async function deleteAttachment(id) {
  S.data.attachments = S.data.attachments.filter((a) => a.id !== id); emit();
  await mutate('DELETE', `/attachments/${id}`);
}

// ---------- dialogs ----------
export function confirmDialog(message, okLabel = 'Delete') {
  return new Promise((resolve) => setUI({ dialog: { type: 'confirm', message, okLabel, resolve } }));
}
export function promptDialog(title, value = '', okLabel = 'Save') {
  return new Promise((resolve) => setUI({ dialog: { type: 'prompt', title, value, okLabel, resolve } }));
}
export function closeDialog() { setUI({ dialog: null }); }

// ---------- navigation ----------
export function go(view, { keepTask = false } = {}) {
  S.ui.view = view;
  if (!keepTask) S.ui.taskId = null;
  S.ui.mobileScreen = 'list';
  S.ui.suggestions = false;
  const hash = view.type === 'list' ? `#/list/${view.id}` : view.type === 'search' ? '#/search' : `#/${view.id}`;
  if (location.hash !== hash) history.replaceState(null, '', hash);
  emit();
}
export function openTask(id) { setUI({ taskId: id }); }
export function routeFromHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [a, b] = h.split('/');
  if (a === 'list' && b) S.ui.view = { type: 'list', id: b };
  else if (a === 'task' && b) {
    const t = S.data && taskById(b);
    if (t) { S.ui.view = { type: 'list', id: t.listId }; S.ui.taskId = b; S.ui.mobileScreen = 'list'; }
  } else if (['myday', 'important', 'planned', 'assigned', 'all', 'completed'].includes(a)) S.ui.view = { type: 'smart', id: a };
  if (h) S.ui.mobileScreen = 'list';
  emit();
}

// ---------- push notifications ----------
function b64ToBytes(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
export async function pushState() {
  if (isIOS() && !isStandalone()) return 'needs-install';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}
export async function enablePush() {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications were not allowed. You can change this in your browser or iOS Settings.');
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await request('GET', '/push/key');
  let sub = await reg.pushManager.getSubscription();
  if (sub) {
    // Re-subscribe if the server key changed
    const cur = sub.options && sub.options.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey)));
    const want = btoa(String.fromCharCode(...b64ToBytes(publicKey)));
    if (cur && cur !== want) { await sub.unsubscribe(); sub = null; }
  }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  await request('POST', '/push/subscribe', sub.toJSON());
}
export async function disablePush() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) { await request('POST', '/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
}
