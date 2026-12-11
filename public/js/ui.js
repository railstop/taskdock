// Shared UI pieces: menus, task rows, pickers, dialogs.
import { html, useState, useEffect, useRef } from '../vendor/preact-htm.js';
import {
  S, emit, setUI, settings, me, listById, stepsOf, attachmentsOf, isShared, toggleComplete, toggleImportant, toggleMyDay,
  updateTask, deleteTask, openTask, closeDialog, reorderTasks, taskById, updateList,
} from './store.js';
import { Icon, today, addDays, fmtDay, fmtReminder, fmtRecurrence, nextWeekday, atTime, toLocalInput, DOW_SHORT, initials, THEMES } from './util.js';

// ---------- context menu ----------
export function openMenu(e, items, opts = {}) {
  e.preventDefault(); e.stopPropagation();
  let x = e.clientX, y = e.clientY;
  if (opts.anchor || !x) { const r = (opts.anchor || e.currentTarget).getBoundingClientRect(); x = r.left; y = r.bottom + 4; }
  setUI({ menu: { x, y, items, title: opts.title } });
}
export function Menu() {
  const m = S.ui.menu;
  const ref = useRef();
  const [pos, setPos] = useState(null);
  useEffect(() => {
    if (!m) return;
    const el = ref.current; if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(m.x, innerWidth - r.width - 8)), top: Math.max(8, Math.min(m.y, innerHeight - r.height - 8)) });
  }, [m]);
  if (!m) return null;
  const close = () => setUI({ menu: null });
  const click = (it) => (ev) => {
    ev.stopPropagation();
    if (it.children) { setUI({ menu: { x: m.x, y: m.y, items: [{ label: '‹ Back', back: true, onClick: () => setUI({ menu: m }) }, ...it.children], title: it.label } }); return; }
    close(); it.onClick && it.onClick();
  };
  return html`<div class="menu-backdrop" onClick=${close} onContextMenu=${(e) => { e.preventDefault(); close(); }}>
    <div class="menu" ref=${ref} style=${pos ? `left:${pos.left}px;top:${pos.top}px` : `left:${m.x}px;top:${m.y}px;visibility:hidden`} role="menu" onClick=${(e) => e.stopPropagation()}>
      ${m.title && html`<div class="menu-title">${m.title}</div>`}
      ${m.items.filter(Boolean).map((it) => it.divider ? html`<div class="menu-div" />` : html`
        <button role="menuitem" class=${'menu-item' + (it.danger ? ' danger' : '') + (it.checked ? ' checked' : '')} onClick=${click(it)} disabled=${it.disabled}>
          ${it.swatch ? html`<span class="swatch" style=${`background:${it.swatch}`} />` : it.icon ? html`<${Icon} name=${it.icon} size=${18} />` : html`<span class="ic-space" />`}
          <span class="grow">${it.label}</span>
          ${it.checked && html`<${Icon} name="check" size=${16} />`}
          ${it.hint && html`<span class="hint">${it.hint}</span>`}
          ${it.children && html`<${Icon} name="chevronRight" size=${16} />`}
        </button>`)}
    </div></div>`;
}

// ---------- date / reminder / repeat menus (shared by add bar, detail & context menu) ----------
export function dueItems(onPick, current) {
  const t = today();
  return [
    { label: 'Today', icon: 'calendar', hint: fmtDay(t, {}).slice(0, 3) === 'Tod' ? new Date().toLocaleDateString(undefined, { weekday: 'short' }) : '', onClick: () => onPick(t) },
    { label: 'Tomorrow', icon: 'calendar', hint: new Date(Date.now() + 86400000).toLocaleDateString(undefined, { weekday: 'short' }), onClick: () => onPick(addDays(t, 1)) },
    { label: 'Next week', icon: 'calendar', hint: 'Mon', onClick: () => onPick(nextWeekday(1)) },
    { label: 'Pick a date', icon: 'calendar', onClick: () => setUI({ dialog: { type: 'date', value: current || t, onSave: onPick } }) },
    current && { divider: true },
    current && { label: 'Remove due date', icon: 'trash', danger: true, onClick: () => onPick(null) },
  ];
}
export function reminderItems(onPick, current) {
  const t = today();
  const later = new Date(); later.setMinutes(0, 0, 0); later.setHours(later.getHours() + 3);
  return [
    later.getDate() === new Date().getDate() && { label: 'Later today', icon: 'bell', hint: later.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }), onClick: () => onPick(later.toISOString()) },
    { label: 'Tomorrow', icon: 'bell', hint: '9:00', onClick: () => onPick(atTime(addDays(t, 1), 9)) },
    { label: 'Next week', icon: 'bell', hint: 'Mon 9:00', onClick: () => onPick(atTime(nextWeekday(1), 9)) },
    { label: 'Pick a date & time', icon: 'bell', onClick: () => setUI({ dialog: { type: 'datetime', value: current || atTime(addDays(t, 1), 9), onSave: onPick } }) },
    current && { divider: true },
    current && { label: 'Remove reminder', icon: 'trash', danger: true, onClick: () => onPick(null) },
  ];
}
export function repeatItems(onPick, current) {
  return [
    { label: 'Daily', icon: 'repeat', onClick: () => onPick({ type: 'daily', interval: 1 }) },
    { label: 'Weekdays', icon: 'repeat', onClick: () => onPick({ type: 'weekly', interval: 1, daysOfWeek: [1, 2, 3, 4, 5] }) },
    { label: 'Weekly', icon: 'repeat', onClick: () => onPick({ type: 'weekly', interval: 1 }) },
    { label: 'Monthly', icon: 'repeat', onClick: () => onPick({ type: 'monthly', interval: 1 }) },
    { label: 'Yearly', icon: 'repeat', onClick: () => onPick({ type: 'yearly', interval: 1 }) },
    { label: 'Custom', icon: 'repeat', onClick: () => setUI({ dialog: { type: 'repeat', value: current, onSave: onPick } }) },
    current && { divider: true },
    current && { label: 'Never repeat', icon: 'trash', danger: true, onClick: () => onPick(null) },
  ];
}
export function moveToItems(task) {
  return S.data.lists.filter((l) => l.id !== task.listId).sort((a, b) => (b.isDefault - a.isDefault) || a.position - b.position)
    .map((l) => ({ label: `${l.emoji ? l.emoji + ' ' : ''}${l.name}`, icon: l.isDefault ? 'home' : 'list', onClick: () => updateTask(task.id, { listId: l.id }) }));
}

export function taskMenuItems(t) {
  const inMyDay = t.myDayDate === today();
  return [
    { label: inMyDay ? 'Remove from My Day' : 'Add to My Day', icon: 'sun', onClick: () => toggleMyDay(t) },
    { label: t.important ? 'Remove importance' : 'Mark as important', icon: 'star', onClick: () => toggleImportant(t) },
    { label: t.completed ? 'Mark as not completed' : 'Mark as completed', icon: 'checkCircle', onClick: () => toggleComplete(t) },
    { divider: true },
    { label: 'Due today', icon: 'calendar', onClick: () => updateTask(t.id, { dueDate: today() }) },
    { label: 'Due tomorrow', icon: 'calendar', onClick: () => updateTask(t.id, { dueDate: addDays(today(), 1) }) },
    { label: 'Pick a date', icon: 'calendar', onClick: () => setUI({ dialog: { type: 'date', value: t.dueDate || today(), onSave: (v) => updateTask(t.id, { dueDate: v }) } }) },
    t.dueDate && { label: 'Remove due date', icon: 'calendar', onClick: () => updateTask(t.id, { dueDate: null }) },
    { divider: true },
    { label: 'Categories', icon: 'tag', children: categoryItems(t) },
    { label: 'Move task to…', icon: 'move', children: moveToItems(t) },
    { divider: true },
    { label: 'Delete task', icon: 'trash', danger: true, onClick: () => deleteTask(t) },
  ];
}
export function categoryItems(t) {
  return me().categories.map((c) => ({
    label: c.name, swatch: c.color, checked: t.categories.includes(c.name),
    onClick: () => updateTask(t.id, { categories: t.categories.includes(c.name) ? t.categories.filter((x) => x !== c.name) : [...t.categories, c.name] }),
  }));
}

// ---------- task row ----------
let dragTask = null;
export const getDragTask = () => dragTask;

export function Check({ done, onClick, label }) {
  return html`<button class=${'check' + (done ? ' done' : '')} onClick=${(e) => { e.stopPropagation(); onClick(); }} aria-label=${label || (done ? 'Mark as not completed' : 'Mark as completed')}>
    <svg viewBox="0 0 24 24" width="20" height="20"><circle cx="12" cy="12" r="9.5" /><path d="M7.5 12.5l3 3 6-6.5" /></svg>
  </button>`;
}

export function Star({ on, onClick }) {
  return html`<button class=${'star' + (on ? ' on' : '')} onClick=${(e) => { e.stopPropagation(); onClick(); }} aria-label=${on ? 'Remove importance' : 'Mark as important'}>
    <${Icon} name="star" size=${20} fill=${on} />
  </button>`;
}

export function TaskRow({ t, showList, reorderable, siblings }) {
  const [anim, setAnim] = useState(false);
  const steps = stepsOf(t.id);
  const atts = attachmentsOf(t.id).length;
  const list = listById(t.listId);
  const td = today();
  const overdue = t.dueDate && !t.completed && t.dueDate < td;
  const cats = me().categories;
  const assignee = t.assignedTo && list && list.members.find((m) => m.id === t.assignedTo);
  const meta = [];
  if (t.myDayDate === td && S.ui.view.id !== 'myday') meta.push(html`<span class="meta"><${Icon} name="sun" size=${13} />My Day</span>`);
  if (showList && list) meta.push(html`<span class="meta">${list.emoji ? list.emoji + ' ' : ''}${list.name}</span>`);
  if (steps.length) meta.push(html`<span class="meta">${steps.filter((s) => s.completed).length} of ${steps.length}</span>`);
  if (t.dueDate) meta.push(html`<span class=${'meta' + (overdue ? ' overdue' : t.dueDate === td ? ' today' : '')}><${Icon} name="calendar" size=${13} />${overdue ? 'Overdue, ' : ''}${fmtDay(t.dueDate)}</span>`);
  if (t.reminderAt && !t.completed) meta.push(html`<span class="meta"><${Icon} name="bell" size=${13} />${fmtReminder(t.reminderAt)}</span>`);
  if (t.recurrence) meta.push(html`<span class="meta"><${Icon} name="repeat" size=${13} /></span>`);
  if (atts) meta.push(html`<span class="meta"><${Icon} name="clip" size=${13} />Files attached</span>`);
  if (t.notes && t.notes.trim()) meta.push(html`<span class="meta"><${Icon} name="note" size=${13} />Note</span>`);
  for (const c of t.categories) {
    const cc = cats.find((x) => x.name === c);
    meta.push(html`<span class="meta cat"><span class="dot" style=${`background:${cc ? cc.color : '#888'}`} />${c}</span>`);
  }

  const longPress = useRef();
  const onTouchStart = (e) => {
    const touch = e.touches[0];
    longPress.current = setTimeout(() => { navigator.vibrate?.(10); openMenu({ preventDefault() {}, stopPropagation() {}, clientX: touch.clientX, clientY: touch.clientY }, taskMenuItems(t)); longPress.current = 'fired'; }, 550);
  };
  const cancelLong = () => { if (longPress.current && longPress.current !== 'fired') clearTimeout(longPress.current); };

  const complete = () => {
    if (!t.completed) { setAnim(true); setTimeout(() => { setAnim(false); toggleComplete(t); }, 260); }
    else toggleComplete(t);
  };

  const dnd = matchMedia('(pointer: fine)').matches ? {
    draggable: true,
    onDragStart: (e) => { dragTask = t; e.dataTransfer.setData('text/plain', t.title); e.dataTransfer.effectAllowed = 'move'; },
    onDragEnd: () => { dragTask = null; document.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target')); },
    onDragOver: (e) => { if (reorderable && dragTask && dragTask.id !== t.id && dragTask.listId === t.listId) { e.preventDefault(); e.currentTarget.classList.add('drop-target'); } },
    onDragLeave: (e) => e.currentTarget.classList.remove('drop-target'),
    onDrop: (e) => {
      e.preventDefault(); e.currentTarget.classList.remove('drop-target');
      if (!dragTask || dragTask.id === t.id) return;
      const idx = siblings.findIndex((x) => x.id === t.id);
      const prev = siblings[idx - 1] && siblings[idx - 1].id !== dragTask.id ? siblings[idx - 1] : siblings[idx - 2];
      const pos = prev ? (prev.position + t.position) / 2 : t.position - 1;
      const l = listById(t.listId);
      if (l && l.sortBy) { l.sortBy = null; updateList(l.id, { sortBy: null }); }
      reorderTasks([{ id: dragTask.id, position: pos }]);
    },
  } : {};

  return html`<div class=${'task-row' + (t.completed ? ' completed' : '') + (anim ? ' completing' : '') + (S.ui.taskId === t.id ? ' selected' : '')}
      onClick=${() => { if (longPress.current === 'fired') { longPress.current = null; return; } openTask(t.id); }}
      onContextMenu=${(e) => openMenu(e, taskMenuItems(t))}
      onTouchStart=${onTouchStart} onTouchEnd=${cancelLong} onTouchMove=${cancelLong}
      role="button" tabindex="0" onKeyDown=${(e) => e.key === 'Enter' && openTask(t.id)} ...${dnd}>
    <${Check} done=${t.completed || anim} onClick=${complete} />
    <div class="task-main">
      <div class="task-title">${t.title}</div>
      ${meta.length ? html`<div class="task-meta">${meta.map((m, i) => html`${i ? html`<span class="sep">•</span>` : ''}${m}`)}</div>` : null}
    </div>
    ${assignee && html`<span class="avatar xs" title=${`Assigned to ${assignee.displayName}`}>${initials(assignee.displayName)}</span>`}
    <${Star} on=${t.important} onClick=${() => toggleImportant(t)} />
  </div>`;
}

// ---------- dialogs ----------
function Modal({ title, children, onClose, wide, actions }) {
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, []);
  return html`<div class="modal-backdrop" onClick=${onClose}>
    <div class=${'modal' + (wide ? ' wide' : '')} onClick=${(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label=${title}>
      ${title && html`<div class="modal-head"><h2>${title}</h2><button class="icon-btn" onClick=${onClose} aria-label="Close"><${Icon} name="close" /></button></div>`}
      <div class="modal-body">${children}</div>
      ${actions && html`<div class="modal-actions">${actions}</div>`}
    </div></div>`;
}
export { Modal };

function ConfirmDialog({ d }) {
  const done = (v) => { closeDialog(); d.resolve(v); };
  return html`<${Modal} title=${d.okLabel} onClose=${() => done(false)} actions=${html`
    <button class="btn" onClick=${() => done(false)}>Cancel</button>
    <button class="btn danger" onClick=${() => done(true)} autofocus>${d.okLabel}</button>`}>
    <p>${d.message}</p><p class="muted">You won't be able to undo this action.</p>
  </${Modal}>`;
}
function PromptDialog({ d }) {
  const [v, setV] = useState(d.value || '');
  const done = (val) => { closeDialog(); d.resolve(val); };
  return html`<${Modal} title=${d.title} onClose=${() => done(null)} actions=${html`
    <button class="btn" onClick=${() => done(null)}>Cancel</button>
    <button class="btn primary" onClick=${() => done(v.trim() || null)}>${d.okLabel}</button>`}>
    <input class="input" value=${v} onInput=${(e) => setV(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && done(v.trim() || null)} ref=${(el) => el && setTimeout(() => el.focus(), 30)} />
  </${Modal}>`;
}
function DateDialog({ d }) {
  const [v, setV] = useState(d.value);
  return html`<${Modal} title="Pick a date" onClose=${closeDialog} actions=${html`
    <button class="btn" onClick=${closeDialog}>Cancel</button>
    <button class="btn primary" onClick=${() => { closeDialog(); d.onSave(v); }} disabled=${!v}>Save</button>`}>
    <input type="date" class="input" value=${v} onInput=${(e) => setV(e.target.value)} />
  </${Modal}>`;
}
function DateTimeDialog({ d }) {
  const [v, setV] = useState(toLocalInput(d.value));
  return html`<${Modal} title="Pick a date & time" onClose=${closeDialog} actions=${html`
    <button class="btn" onClick=${closeDialog}>Cancel</button>
    <button class="btn primary" onClick=${() => { closeDialog(); d.onSave(new Date(v).toISOString()); }} disabled=${!v}>Save</button>`}>
    <input type="datetime-local" class="input" value=${v} onInput=${(e) => setV(e.target.value)} />
  </${Modal}>`;
}
function RepeatDialog({ d }) {
  const init = d.value || { type: 'weekly', interval: 1, daysOfWeek: [new Date().getDay()] };
  const [r, setR] = useState({ ...init, daysOfWeek: init.daysOfWeek || [] });
  const toggleDay = (i) => setR({ ...r, daysOfWeek: r.daysOfWeek.includes(i) ? r.daysOfWeek.filter((x) => x !== i) : [...r.daysOfWeek, i] });
  return html`<${Modal} title="Repeat" onClose=${closeDialog} actions=${html`
    <button class="btn" onClick=${closeDialog}>Cancel</button>
    <button class="btn primary" onClick=${() => { closeDialog(); d.onSave(r.type === 'weekly' ? r : { type: r.type, interval: r.interval }); }}>Save</button>`}>
    <div class="row gap">
      <span>Every</span>
      <input type="number" min="1" max="999" class="input small" value=${r.interval} onInput=${(e) => setR({ ...r, interval: Math.max(1, parseInt(e.target.value, 10) || 1) })} />
      <select class="input" value=${r.type} onChange=${(e) => setR({ ...r, type: e.target.value })}>
        <option value="daily">${r.interval > 1 ? 'days' : 'day'}</option>
        <option value="weekly">${r.interval > 1 ? 'weeks' : 'week'}</option>
        <option value="monthly">${r.interval > 1 ? 'months' : 'month'}</option>
        <option value="yearly">${r.interval > 1 ? 'years' : 'year'}</option>
      </select>
    </div>
    ${r.type === 'weekly' && html`<div class="dow-picker">${DOW_SHORT.map((n, i) => html`
      <button class=${'dow' + (r.daysOfWeek.includes(i) ? ' on' : '')} onClick=${() => toggleDay(i)}>${n.slice(0, 2)}</button>`)}</div>`}
    <p class="muted">${fmtRecurrence(r)}</p>
  </${Modal}>`;
}

export function ThemePicker({ value, onPick }) {
  return html`<div class="theme-grid">${Object.entries(THEMES).map(([k, [a, b]]) => html`
    <button class=${'theme-swatch' + (value === k ? ' on' : '')} style=${`background:linear-gradient(135deg,${a},${b})`} title=${k} onClick=${() => onPick(k)} />`)}</div>`;
}

export function SimpleDialogs() {
  const d = S.ui.dialog;
  if (!d) return null;
  switch (d.type) {
    case 'confirm': return html`<${ConfirmDialog} d=${d} />`;
    case 'prompt': return html`<${PromptDialog} d=${d} />`;
    case 'date': return html`<${DateDialog} d=${d} />`;
    case 'datetime': return html`<${DateTimeDialog} d=${d} />`;
    case 'repeat': return html`<${RepeatDialog} d=${d} />`;
    default: return null;
  }
}

export { taskById, isShared, settings };
