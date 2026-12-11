import { html, render, useState, useEffect, useReducer, useRef, useMemo } from '../vendor/preact-htm.js';
import {
  S, onChange, emit, setUI, toast, request, sync, loadCache, connectEvents, routeFromHash, go, openTask, settings, me, listById, taskById,
  stepsOf, countFor, smartFilter, defaultList, isShared, createTask, updateTask, toggleMyDay, toggleComplete, createList, updateList, deleteList,
  createGroup, updateGroup, deleteGroup, promptDialog, saveSettings, flush,
} from './store.js';
import { Icon, today, addDays, fmtDay, fmtReminder, fmtRecurrence, initials, THEMES, dayDiff } from './util.js';
import { Menu, TaskRow, SimpleDialogs, openMenu, dueItems, reminderItems, repeatItems, getDragTask, ThemePicker, Modal } from './ui.js';
import { Detail } from './detail.js';
import { SettingsDialog, ShareDialog } from './settings.js';

const SMART = {
  myday: { name: 'My Day', icon: 'sun', key: 'myDay', theme: ['#3d6b4f', '#6a9a6e'] },
  important: { name: 'Important', icon: 'star', key: 'important', theme: ['#a0466b', '#c46b8a'] },
  planned: { name: 'Planned', icon: 'calendar', key: 'planned', theme: ['#2a7a77', '#47a09c'] },
  assigned: { name: 'Assigned to me', icon: 'user', key: 'assigned', theme: ['#2b6a54', '#3e8c70'] },
  all: { name: 'All', icon: 'infinity', key: 'all', theme: ['#5b5f97', '#7b7fb8'] },
  completed: { name: 'Completed', icon: 'checkCircle', key: 'completed', theme: ['#5a5a5a', '#7e7e7e'] },
};
const SORTS = [['importance', 'Importance', 'star'], ['dueDate', 'Due date', 'calendar'], ['myDay', 'Added to My Day', 'sun'], ['alpha', 'Alphabetically', 'sort'], ['created', 'Creation date', 'plus']];

// ---------- sorting & view helpers ----------
function viewSort(view) {
  if (view.type === 'list') { const l = listById(view.id); return { by: l?.sortBy || null, dir: l?.sortDir || 'asc' }; }
  const s = (settings().smartSort || {})[view.id] || {};
  return { by: s.by || (view.id === 'planned' ? 'dueDate' : null), dir: s.dir || 'asc' };
}
function setViewSort(view, by, dir) {
  if (view.type === 'list') return updateList(view.id, { sortBy: by, sortDir: dir });
  return saveSettings({ smartSort: { ...(settings().smartSort || {}), [view.id]: { by, dir } } });
}
function sortTasks(tasks, { by, dir }) {
  const mul = dir === 'desc' ? -1 : 1;
  const starred = settings().moveStarredToTop;
  const base = (a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt);
  const cmp = {
    importance: (a, b) => (b.important - a.important) * mul || base(a, b),
    dueDate: (a, b) => (!a.dueDate - !b.dueDate) || ((a.dueDate || '').localeCompare(b.dueDate || '') * mul) || base(a, b),
    myDay: (a, b) => ((b.myDayDate === today()) - (a.myDayDate === today())) * mul || base(a, b),
    alpha: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }) * mul,
    created: (a, b) => b.createdAt.localeCompare(a.createdAt) * mul,
  }[by] || ((a, b) => (starred ? b.important - a.important : 0) || base(a, b));
  return [...tasks].sort(cmp);
}
function viewTasks(view) {
  const all = S.data.tasks;
  if (view.type === 'list') return all.filter((t) => t.listId === view.id);
  if (view.type === 'search') {
    const q = S.ui.search.trim().toLowerCase();
    if (!q) return [];
    const stepHits = new Set(S.data.steps.filter((s) => s.title.toLowerCase().includes(q)).map((s) => s.taskId));
    return all.filter((t) => t.title.toLowerCase().includes(q) || t.notes.toLowerCase().includes(q) || stepHits.has(t.id) || t.categories.some((c) => c.toLowerCase().includes(q)));
  }
  return all.filter(smartFilter(view.id));
}
function viewInfo(view) {
  if (view.type === 'smart') return { ...SMART[view.id], theme: SMART[view.id].theme };
  if (view.type === 'search') return { name: `Searching for “${S.ui.search}”`, icon: 'search', theme: ['#3a3a3a', '#555'] };
  const l = listById(view.id);
  if (!l) return null;
  return { name: l.name, emoji: l.emoji, icon: l.isDefault ? 'home' : 'list', list: l, theme: THEMES[l.theme] || THEMES.blue };
}

// ---------- auth ----------
function Auth() {
  const [st, setSt] = useState(null);
  const [mode, setMode] = useState('login');
  const [f, setF] = useState({ username: '', password: '', displayName: '' });
  const [err, setErr] = useState('');
  useEffect(() => { request('GET', '/auth/status').then((s) => { setSt(s); if (s.firstRun) setMode('register'); }).catch(() => setErr('Cannot reach the server.')); }, []);
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    try { await request('POST', `/auth/${mode}`, f); await boot(); } catch (x) { setErr(x.message); }
  };
  return html`<div class="auth">
    <form class="auth-card" onSubmit=${submit}>
      <div class="brand"><img src="/icons/icon-192.png" alt="" width="56" height="56" /><h1>TaskDock</h1></div>
      ${st?.firstRun && html`<p class="muted">Welcome! Create the first account — it becomes the administrator.</p>`}
      ${mode === 'register' && html`<input class="input" placeholder="Your name" value=${f.displayName} onInput=${(e) => setF({ ...f, displayName: e.target.value })} />`}
      <input class="input" placeholder="Username" autocomplete="username" autocapitalize="none" value=${f.username} onInput=${(e) => setF({ ...f, username: e.target.value })} required />
      <input class="input" type="password" placeholder="Password" autocomplete=${mode === 'login' ? 'current-password' : 'new-password'} value=${f.password} onInput=${(e) => setF({ ...f, password: e.target.value })} required />
      ${err && html`<div class="callout warn">${err}</div>`}
      <button class="btn primary block">${mode === 'login' ? 'Sign in' : 'Create account'}</button>
      ${st && !st.firstRun && st.registrationOpen && html`<button type="button" class="link" onClick=${() => setMode(mode === 'login' ? 'register' : 'login')}>
        ${mode === 'login' ? 'Create an account' : 'I already have an account'}</button>`}
    </form></div>`;
}

// ---------- sidebar ----------
function NavItem({ view, icon, emoji, name, count, menu, dropProps }) {
  const active = S.ui.view.type === view.type && S.ui.view.id === view.id;
  return html`<button class=${'nav-item' + (active ? ' active' : '')} onClick=${() => go(view)} onContextMenu=${menu ? (e) => openMenu(e, menu) : undefined} ...${dropProps || {}}>
    ${emoji ? html`<span class="emoji">${emoji}</span>` : html`<${Icon} name=${icon} size=${20} />`}
    <span class="grow ellipsis">${name}</span>
    ${count ? html`<span class="count">${count}</span>` : null}
  </button>`;
}

function listMenu(l) {
  const groups = S.data.groups;
  return [
    { label: 'Rename list', icon: 'rename', disabled: l.isDefault, onClick: async () => { const n = await promptDialog('Rename list', l.name); if (n) updateList(l.id, { name: n }); } },
    !l.isDefault && { label: 'Share list', icon: 'share', onClick: () => setUI({ dialog: { type: 'share', listId: l.id } }) },
    { label: 'Duplicate list', icon: 'copy', onClick: async () => { const r = await request('POST', `/lists/${l.id}/duplicate`); await sync(); go({ type: 'list', id: r.id }); } },
    !l.isDefault && groups.length > 0 && { label: 'Move list to…', icon: 'folder', children: groups.map((g) => ({ label: g.name, icon: 'folder', checked: l.groupId === g.id, onClick: () => updateList(l.id, { groupId: g.id }) })) },
    l.groupId && { label: 'Remove from group', icon: 'folder', onClick: () => updateList(l.id, { groupId: null }) },
    { divider: true },
    !l.isDefault && { label: l.role === 'owner' ? 'Delete list' : 'Leave list', icon: 'trash', danger: true, onClick: () => deleteList(l) },
  ];
}

let dragList = null;
function listDnd(l, target) {
  if (!matchMedia('(pointer: fine)').matches) return {};
  return {
    draggable: !l.isDefault,
    onDragStart: (e) => { dragList = l; e.dataTransfer.setData('text/plain', l.name); },
    onDragEnd: () => { dragList = null; document.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target')); },
    onDragOver: (e) => { if ((dragList && dragList.id !== l.id && !l.isDefault) || getDragTask()) { e.preventDefault(); e.currentTarget.classList.add('drop-target'); } },
    onDragLeave: (e) => e.currentTarget.classList.remove('drop-target'),
    onDrop: (e) => {
      e.preventDefault(); e.currentTarget.classList.remove('drop-target');
      const t = getDragTask();
      if (t) { if (t.listId !== l.id) { updateTask(t.id, { listId: l.id }); toast(`Moved to ${l.name}`); } return; }
      if (!dragList || dragList.id === l.id) return;
      const sibs = target.filter((x) => x.id !== dragList.id);
      const i = sibs.findIndex((x) => x.id === l.id);
      const prev = sibs[i - 1];
      updateList(dragList.id, { position: prev ? (prev.position + l.position) / 2 : l.position - 1, groupId: l.groupId || null });
    },
  };
}
function smartDrop(id) {
  if (!['myday', 'important'].includes(id)) return {};
  return {
    onDragOver: (e) => { if (getDragTask()) { e.preventDefault(); e.currentTarget.classList.add('drop-target'); } },
    onDragLeave: (e) => e.currentTarget.classList.remove('drop-target'),
    onDrop: (e) => {
      e.preventDefault(); e.currentTarget.classList.remove('drop-target');
      const t = getDragTask(); if (!t) return;
      if (id === 'myday') updateTask(t.id, { myDayDate: today() }); else updateTask(t.id, { important: true });
    },
  };
}

function Sidebar() {
  const s = settings();
  const lists = [...S.data.lists].sort((a, b) => a.position - b.position);
  const defaultL = lists.find((l) => l.isDefault && l.ownerId === me().id);
  const others = lists.filter((l) => l !== defaultL);
  const groups = [...S.data.groups].sort((a, b) => a.position - b.position);
  const ungrouped = others.filter((l) => !l.groupId || !groups.some((g) => g.id === l.groupId));
  // Groups and ungrouped lists are interleaved by position, like To Do.
  const top = [...groups.map((g) => ({ g, position: g.position })), ...ungrouped.map((l) => ({ l, position: l.position }))].sort((a, b) => a.position - b.position);
  const [q, setQ] = useState(S.ui.search);
  const newList = async (groupId = null) => {
    const name = await promptDialog('New list', 'Untitled list', 'Create list');
    if (name) { const id = await createList(name, groupId); go({ type: 'list', id }); }
  };
  const newGroup = async () => { const name = await promptDialog('New group', 'Untitled group', 'Create group'); if (name) createGroup(name); };
  const listItem = (l, sib) => html`<${NavItem} key=${l.id} view=${{ type: 'list', id: l.id }} icon=${isShared(l) ? 'share' : 'list'} emoji=${l.emoji} name=${l.name}
    count=${countFor({ type: 'list', id: l.id })} menu=${listMenu(l)} dropProps=${listDnd(l, sib)} />`;

  return html`<nav class="sidebar" aria-label="Lists">
    <div class="side-head">
      <button class="me" onClick=${() => setUI({ dialog: { type: 'settings', tab: 'account' } })}>
        <span class="avatar">${initials(me().displayName)}</span>
        <span class="grow ellipsis"><b>${me().displayName}</b><span class="sub">@${me().username}</span></span>
      </button>
      <button class="icon-btn" aria-label="Settings" onClick=${() => setUI({ dialog: { type: 'settings' } })}><${Icon} name="settings" /></button>
    </div>
    <div class="search">
      <${Icon} name="search" size=${18} />
      <input id="search" placeholder="Search" value=${q} onInput=${(e) => { setQ(e.target.value); S.ui.search = e.target.value; if (e.target.value) go({ type: 'search', id: 'search' }); else go({ type: 'smart', id: 'myday' }); }} />
      ${q && html`<button class="icon-btn subtle" aria-label="Clear search" onClick=${() => { setQ(''); S.ui.search = ''; go({ type: 'smart', id: 'myday' }); }}><${Icon} name="close" size=${16} /></button>`}
    </div>
    <div class="side-scroll">
      ${Object.entries(SMART).filter(([id, v]) => s.smartLists[v.key] && !(s.autoHideEmptySmartLists && id !== 'myday' && !countFor({ type: 'smart', id }))).map(([id, v]) =>
        html`<${NavItem} key=${id} view=${{ type: 'smart', id }} icon=${v.icon} name=${v.name} count=${id === 'completed' ? 0 : countFor({ type: 'smart', id })} dropProps=${smartDrop(id)} />`)}
      ${defaultL && html`<${NavItem} view=${{ type: 'list', id: defaultL.id }} icon="home" name=${defaultL.name} count=${countFor({ type: 'list', id: defaultL.id })} menu=${listMenu(defaultL)} dropProps=${listDnd(defaultL, [])} />`}
      <div class="side-div" />
      ${top.map((it) => {
        if (it.l) return listItem(it.l, ungrouped);
        const g = it.g;
        const inG = others.filter((l) => l.groupId === g.id);
        return html`<div class="group" key=${g.id}>
          <button class="group-head" onClick=${() => updateGroup(g.id, { collapsed: !g.collapsed })}
            onContextMenu=${(e) => openMenu(e, [
              { label: 'Rename group', icon: 'rename', onClick: async () => { const n = await promptDialog('Rename group', g.name); if (n) updateGroup(g.id, { name: n }); } },
              { label: 'New list', icon: 'plus', onClick: () => newList(g.id) },
              { label: 'Ungroup lists', icon: 'trash', danger: true, onClick: () => deleteGroup(g.id) },
            ])}
            onDragOver=${(e) => { if (dragList) { e.preventDefault(); e.currentTarget.classList.add('drop-target'); } }}
            onDragLeave=${(e) => e.currentTarget.classList.remove('drop-target')}
            onDrop=${(e) => { e.preventDefault(); e.currentTarget.classList.remove('drop-target'); if (dragList) updateList(dragList.id, { groupId: g.id }); }}>
            <${Icon} name="folder" size=${20} /><span class="grow ellipsis">${g.name}</span>
            <${Icon} name=${g.collapsed ? 'chevronRight' : 'chevronDown'} size=${16} />
          </button>
          ${!g.collapsed && html`<div class="group-lists">${inG.length ? inG.map((l) => listItem(l, inG)) : html`<div class="muted small pad">Drag lists here or right-click → Move list to…</div>`}</div>`}
        </div>`;
      })}
    </div>
    <div class="side-foot">
      <button class="new-list" onClick=${() => newList()}><${Icon} name="plus" /><span>New list</span></button>
      <button class="icon-btn" aria-label="New group" title="Create group" onClick=${newGroup}><${Icon} name="folderPlus" /></button>
    </div>
  </nav>`;
}

// ---------- add task bar ----------
function AddTask({ view }) {
  const [title, setTitle] = useState('');
  const [extra, setExtra] = useState({});
  const ref = useRef();
  useEffect(() => { window.__focusAdd = () => ref.current?.focus(); }, []);
  const add = () => {
    const tt = title.trim();
    if (!tt) return;
    const f = { title: tt, ...extra };
    if (view.type === 'list') f.listId = view.id;
    if (view.id === 'myday') f.myDayDate = today();
    if (view.id === 'important') f.important = true;
    if (view.id === 'planned' && !f.dueDate) f.dueDate = today();
    createTask(f);
    setTitle(''); setExtra({});
  };
  const btn = (icon, label, items, key, fmt) => html`<button class=${'add-opt' + (extra[key] ? ' set' : '')} title=${label} aria-label=${label}
    onMouseDown=${(e) => e.preventDefault()}
    onClick=${(e) => openMenu(e, items((v) => setExtra({ ...extra, [key]: v }), extra[key]), { anchor: e.currentTarget, title: label })}>
    <${Icon} name=${icon} size=${18} />${extra[key] ? html`<span>${fmt(extra[key])}</span>` : null}</button>`;
  return html`<div class=${'add-task' + (title ? ' typing' : '')}>
    <div class="add-row">
      <span class="add-icon" onClick=${() => ref.current.focus()}>${title ? html`<span class="circle" />` : html`<${Icon} name="plus" size=${22} />`}</span>
      <input ref=${ref} placeholder="Add a task" value=${title} enterkeyhint="done" onInput=${(e) => setTitle(e.target.value)}
        onKeyDown=${(e) => { if (e.key === 'Enter') add(); if (e.key === 'Escape') { setTitle(''); e.target.blur(); } }} />
      ${title && html`<button class="btn primary small add-btn" onMouseDown=${(e) => e.preventDefault()} onClick=${add}>Add</button>`}
    </div>
    ${(title || Object.keys(extra).some((k) => extra[k])) && html`<div class="add-opts">
      ${btn('calendar', 'Add due date', dueItems, 'dueDate', fmtDay)}
      ${btn('bell', 'Remind me', reminderItems, 'reminderAt', fmtReminder)}
      ${btn('repeat', 'Repeat', repeatItems, 'recurrence', fmtRecurrence)}
    </div>`}
  </div>`;
}

// ---------- My Day suggestions ----------
function Suggestions() {
  const td = today();
  const open = S.data.tasks.filter((t) => !t.completed && t.myDayDate !== td);
  const groups = [
    ['Overdue', open.filter((t) => t.dueDate && t.dueDate < td)],
    ['Due today', open.filter((t) => t.dueDate === td)],
    ['Upcoming', open.filter((t) => t.dueDate && t.dueDate > td && dayDiff(td, t.dueDate) <= 7)],
    ['Earlier in My Day', open.filter((t) => t.myDayDate && t.myDayDate < td).sort((a, b) => b.myDayDate.localeCompare(a.myDayDate))],
    ['Recently added', open.filter((t) => !t.dueDate && !t.myDayDate && Date.now() - Date.parse(t.createdAt) < 7 * 86400000).sort((a, b) => b.createdAt.localeCompare(a.createdAt))],
  ].filter(([, ts]) => ts.length);
  return html`<aside class="suggestions">
    <div class="sugg-head"><h2>Suggestions</h2><button class="icon-btn" aria-label="Close" onClick=${() => setUI({ suggestions: false })}><${Icon} name="close" /></button></div>
    ${groups.length ? groups.map(([name, ts]) => html`<h3>${name}</h3>${ts.slice(0, 15).map((t) => {
      const l = listById(t.listId);
      return html`<div class="sugg"><div class="grow"><div>${t.title}</div><div class="sub">${l ? l.name : ''}${t.dueDate ? ` · ${fmtDay(t.dueDate)}` : ''}</div></div>
        <button class="icon-btn" aria-label="Add to My Day" onClick=${() => toggleMyDay(t)}><${Icon} name="plus" /></button></div>`;
    })}`) : html`<p class="muted pad">You're all caught up! 🎉</p>`}
  </aside>`;
}

// ---------- main pane ----------
function Section({ title, tasks, showList, reorderable, collapsedKey, count }) {
  const [collapsed, setCollapsed] = useState(collapsedKey ? localStorage.getItem(collapsedKey) === '1' : false);
  if (!tasks.length) return null;
  const toggle = () => { const n = !collapsed; setCollapsed(n); if (collapsedKey) localStorage.setItem(collapsedKey, n ? '1' : '0'); };
  return html`<div class="section">
    ${title && html`<button class="section-head" onClick=${toggle}><${Icon} name=${collapsed ? 'chevronRight' : 'chevronDown'} size=${16} /><span>${title}</span><span class="count">${count ?? tasks.length}</span></button>`}
    ${!collapsed && tasks.map((t) => html`<${TaskRow} key=${t.id} t=${t} showList=${showList} reorderable=${reorderable} siblings=${tasks} />`)}
  </div>`;
}

function plannedGroups(tasks) {
  const td = today();
  const g = { Earlier: [], Today: [], Tomorrow: [], 'This week': [], Later: [], 'Reminders only': [] };
  for (const t of tasks) {
    const d = t.dueDate;
    if (!d) g['Reminders only'].push(t);
    else if (d < td) g.Earlier.push(t);
    else if (d === td) g.Today.push(t);
    else if (d === addDays(td, 1)) g.Tomorrow.push(t);
    else if (dayDiff(td, d) <= 7) g['This week'].push(t);
    else g.Later.push(t);
  }
  return Object.entries(g);
}

function Main() {
  const view = S.ui.view;
  const info = viewInfo(view);
  if (!info) { setTimeout(() => go({ type: 'smart', id: 'myday' })); return null; }
  const l = info.list;
  const sort = viewSort(view);
  const all = viewTasks(view);
  const showCompleted = view.type === 'list' ? l.showCompleted : view.type === 'search' || view.id === 'completed' || (settings().smartShowCompleted || {})[view.id] !== false;
  const active = sortTasks(all.filter((t) => !t.completed), sort);
  const done = all.filter((t) => t.completed).sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));
  const showList = view.type !== 'list';
  const reorderable = view.type === 'list' && !sort.by;
  const canAdd = !(view.type === 'search' || ['assigned', 'completed'].includes(view.id));
  const [a, b] = info.theme;

  const sortMenu = SORTS.filter(([k]) => !(view.id === 'myday' && k === 'myDay')).map(([k, label, icon]) => ({
    label, icon, checked: sort.by === k, onClick: () => setViewSort(view, k, sort.by === k ? sort.dir : (k === 'created' ? 'asc' : 'asc')),
  }));
  const moreMenu = [
    l && !l.isDefault && { label: 'Rename list', icon: 'rename', onClick: async () => { const n = await promptDialog('Rename list', l.name); if (n) updateList(l.id, { name: n }); } },
    l && { label: l.emoji ? 'Change emoji' : 'Add emoji', icon: 'palette', onClick: async () => { const n = await promptDialog('List emoji (leave empty to remove)', l.emoji || '', 'Save'); updateList(l.id, { emoji: n ? [...n][0] + ([...n][1] === '️' ? '️' : '') : null }); } },
    l && { label: 'Change theme', icon: 'palette', onClick: () => setUI({ dialog: { type: 'theme', listId: l.id } }) },
    l && !l.isDefault && { label: 'Share list', icon: 'share', onClick: () => setUI({ dialog: { type: 'share', listId: l.id } }) },
    { label: 'Sort by', icon: 'sort', children: sortMenu },
    view.id !== 'completed' && view.type !== 'search' && { label: showCompleted ? 'Hide completed tasks' : 'Show completed tasks', icon: 'checkCircle', onClick: () => {
      if (l) updateList(l.id, { showCompleted: !showCompleted });
      else saveSettings({ smartShowCompleted: { ...(settings().smartShowCompleted || {}), [view.id]: !showCompleted } });
    } },
    { label: 'Print list', icon: 'print', onClick: () => window.print() },
    l && { label: 'Duplicate list', icon: 'copy', onClick: async () => { const r = await request('POST', `/lists/${l.id}/duplicate`); await sync(); go({ type: 'list', id: r.id }); } },
    l && !l.isDefault && { divider: true },
    l && !l.isDefault && { label: l.role === 'owner' ? 'Delete list' : 'Leave list', icon: 'trash', danger: true, onClick: () => deleteList(l) },
  ];

  let body;
  if (view.id === 'planned' && !sort.by || (view.id === 'planned' && sort.by === 'dueDate')) {
    body = plannedGroups(active).map(([name, ts]) => html`<${Section} key=${name} title=${name} tasks=${ts} showList=${true} />`);
  } else if (view.type === 'search') {
    body = html`<${Section} tasks=${active} showList=${true} />${done.length ? html`<${Section} title="Completed" tasks=${done} showList=${true} />` : null}`;
  } else {
    body = html`<${Section} tasks=${active} showList=${showList} reorderable=${reorderable} />`;
  }
  const empty = !active.length && !(showCompleted && done.length);
  const emptyText = {
    myday: ['Focus on your day', 'Get things done with My Day, a list that refreshes every day.'],
    important: ['Try starring some tasks', 'Starred tasks show up here.'],
    planned: ['Tasks with due dates or reminders show up here', ''],
    assigned: ['Tasks assigned to you show up here', 'Share a list and assign tasks from the task details.'],
    completed: ['No completed tasks yet', ''],
  }[view.id] || (view.type === 'search' ? ['Nothing found', 'Try a different word.'] : ['Nothing here yet', 'Add a task below.']);

  return html`<main class="main" style=${`--th-a:${a};--th-b:${b}`}>
    <header class="main-head">
      <button class="icon-btn mobile-only" aria-label="Back to lists" onClick=${() => setUI({ mobileScreen: 'home', taskId: null })}><${Icon} name="back" /></button>
      <div class="title-wrap">
        <h1 onDblClick=${async () => { if (l && !l.isDefault) { const n = await promptDialog('Rename list', l.name); if (n) updateList(l.id, { name: n }); } }}>
          ${info.emoji ? html`<span class="emoji">${info.emoji}</span>` : html`<${Icon} name=${info.icon} size=${26} />`}
          <span class="ellipsis">${info.name}</span>
        </h1>
        ${view.id === 'myday' && html`<div class="date-sub">${new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</div>`}
      </div>
      <div class="head-actions">
        ${l && isShared(l) && html`<button class="members" onClick=${() => setUI({ dialog: { type: 'share', listId: l.id } })} aria-label="Shared with">
          ${l.members.slice(0, 3).map((m) => html`<span class="avatar xs">${initials(m.displayName)}</span>`)}</button>`}
        ${l && !l.isDefault && !isShared(l) && html`<button class="icon-btn" aria-label="Share list" title="Share list" onClick=${() => setUI({ dialog: { type: 'share', listId: l.id } })}><${Icon} name="share" /></button>`}
        <button class="icon-btn" aria-label="Sort" title="Sort" onClick=${(e) => openMenu(e, sortMenu, { anchor: e.currentTarget, title: 'Sort by' })}><${Icon} name="sort" /></button>
        ${view.id === 'myday' && html`<button class=${'icon-btn' + (S.ui.suggestions ? ' on' : '')} aria-label="Suggestions" title="Suggestions" onClick=${() => setUI({ suggestions: !S.ui.suggestions })}><${Icon} name="bulb" /></button>`}
        <button class="icon-btn" aria-label="List options" title="List options" onClick=${(e) => openMenu(e, moreMenu, { anchor: e.currentTarget })}><${Icon} name="more" /></button>
      </div>
    </header>
    ${sort.by && !(view.id === 'planned' && sort.by === 'dueDate') && html`<div class="sort-chip">
      <button onClick=${() => setViewSort(view, sort.by, sort.dir === 'asc' ? 'desc' : 'asc')}>
        Sorted by ${(SORTS.find(([k]) => k === sort.by) || [])[1]?.toLowerCase()} ${sort.dir === 'asc' ? '↑' : '↓'}</button>
      <button aria-label="Remove sort" onClick=${() => setViewSort(view, null, 'asc')}><${Icon} name="close" size=${14} /></button></div>`}
    <div class="task-scroll">
      ${empty ? html`<div class="empty"><div class="empty-art"><${Icon} name=${info.icon} size=${56} /></div><h2>${emptyText[0]}</h2><p>${emptyText[1]}</p></div>` : body}
      ${view.id !== 'completed' && view.type !== 'search' && showCompleted && done.length > 0 && html`<${Section} title="Completed" tasks=${done} showList=${showList} collapsedKey=${'td_cc_' + (view.id)} />`}
    </div>
    ${canAdd && html`<${AddTask} view=${view} />`}
  </main>`;
}

function ThemeDialog() {
  const l = listById(S.ui.dialog.listId);
  if (!l) return null;
  return html`<${Modal} title="Theme" onClose=${() => setUI({ dialog: null })}>
    <${ThemePicker} value=${l.theme} onPick=${(k) => updateList(l.id, { theme: k })} />
  </${Modal}>`;
}

function Dialogs() {
  const d = S.ui.dialog;
  if (!d) return null;
  if (d.type === 'settings') return html`<${SettingsDialog} />`;
  if (d.type === 'share') return html`<${ShareDialog} />`;
  if (d.type === 'theme') return html`<${ThemeDialog} />`;
  return html`<${SimpleDialogs} />`;
}

function Banners() {
  return html`
    ${!S.ui.online && html`<div class="banner offline"><${Icon} name="cloudOff" size=${16} /> Offline — changes are saved on this device${S.ui.pending ? ` (${S.ui.pending} waiting)` : ''} and will sync when you reconnect.</div>`}
    ${S.ui.online && S.ui.pending > 0 && html`<div class="banner"><${Icon} name="refresh" size=${16} /> Syncing ${S.ui.pending} change(s)… <button class="link" onClick=${flush}>Retry</button></div>`}
    ${S.ui.updateReady && html`<div class="banner update">A new version of TaskDock is ready. <button class="btn small primary" onClick=${() => { navigator.serviceWorker.getRegistration().then((r) => r?.waiting?.postMessage('skipWaiting')); }}>Reload</button></div>`}
    ${S.ui.toast && html`<div class=${'toast' + (S.ui.toast.error ? ' error' : '')} role="status">${S.ui.toast.msg}</div>`}`;
}

function App() {
  const [, force] = useReducer((x) => x + 1, 0);
  useEffect(() => { const off = onChange(force); force(); return off; }, []);
  if (S.ui.authed === false && !S.data) return html`<${Auth} />`;
  if (S.ui.authed === false) return html`<${Auth} />`;
  if (!S.data) return html`<div class="splash"><img src="/icons/icon-192.png" alt="" width="72" height="72" /></div>`;
  const cls = ['app', `screen-${S.ui.mobileScreen}`, S.ui.taskId ? 'has-detail' : '', S.ui.suggestions && S.ui.view.id === 'myday' ? 'has-sugg' : ''].join(' ');
  return html`<div class=${cls}>
    <${Sidebar} />
    <${Main} />
    ${S.ui.suggestions && S.ui.view.id === 'myday' && html`<${Suggestions} />`}
    ${S.ui.taskId && html`<${Detail} key=${S.ui.taskId} />`}
    <${Banners} />
    <${Menu} />
    <${Dialogs} />
  </div>`;
}

// ---------- keyboard shortcuts ----------
addEventListener('keydown', (e) => {
  if (!S.data || S.ui.dialog) return;
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  const k = e.key.toLowerCase();
  const t = S.ui.taskId && taskById(S.ui.taskId);
  if (k === 'n') { e.preventDefault(); window.__focusAdd?.(); }
  else if (k === 'f') { e.preventDefault(); setUI({ mobileScreen: 'home' }); setTimeout(() => document.getElementById('search')?.focus()); }
  else if (k === 'd' && t) { e.preventDefault(); toggleMyDay(t); }
  else if (k === 't' && t) { e.preventDefault(); toggleComplete(t); }
});

// ---------- boot ----------
async function boot() {
  await sync();
  if (S.data && S.ui.authed !== false) {
    S.ui.authed = true;
    connectEvents();
    routeFromHash();
    if (innerWidth >= 700 && !location.hash) S.ui.mobileScreen = 'list';
    emit();
  } else if (S.ui.authed === null) {
    // network down & no session info: show cached data if any
    if (S.data) { S.ui.authed = true; routeFromHash(); } else S.ui.authed = false;
    emit();
  }
}
addEventListener('hashchange', routeFromHash);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    const watch = (w) => w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) setUI({ updateReady: true }); });
    if (reg.waiting && navigator.serviceWorker.controller) setUI({ updateReady: true });
    reg.addEventListener('updatefound', () => watch(reg.installing));
    setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
  });
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading && S.ui.updateReady) { reloading = true; location.reload(); } });
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'open-task') { const t = taskById(e.data.taskId); if (t) { go({ type: 'list', id: t.listId }, { keepTask: true }); openTask(t.id); } }
    if (e.data?.type === 'sync') sync();
  });
}

loadCache();
render(html`<${App} />`, document.getElementById('root'));
boot();
