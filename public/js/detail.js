// Right-hand task details pane (full-screen sheet on phones).
import { html, useState, useEffect, useRef } from '../vendor/preact-htm.js';
import {
  S, setUI, me, listById, taskById, stepsOf, attachmentsOf, isShared, updateTask, deleteTask, toggleComplete, toggleImportant,
  toggleMyDay, addStep, updateStep, deleteStep, promoteStep, uploadAttachment, deleteAttachment,
} from './store.js';
import { Icon, ymd, today, fmtDay, fmtReminder, fmtRecurrence, fmtSize, fmtDateTimeLong, initials } from './util.js';
import { Check, Star, openMenu, dueItems, reminderItems, repeatItems, categoryItems, moveToItems } from './ui.js';

function AutoText({ value, onSave, class: cls, placeholder, multiline }) {
  const [v, setV] = useState(value);
  const ref = useRef();
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setV(value); }, [value]);
  useEffect(() => { const el = ref.current; if (el) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; } }, [v]);
  const save = () => { focused.current = false; if (v !== value) onSave(v); };
  const props = {
    ref, class: cls, value: v, placeholder,
    onFocus: () => { focused.current = true; },
    onInput: (e) => setV(e.target.value),
    onBlur: save,
    onKeyDown: (e) => { if (!multiline && e.key === 'Enter') { e.preventDefault(); e.target.blur(); } if (e.key === 'Escape') { setV(value); setTimeout(() => e.target.blur()); } },
  };
  return multiline ? html`<textarea rows="3" ...${props} />` : html`<textarea rows="1" class=${cls + ' single'} ...${props} />`;
}

function StepRow({ s }) {
  return html`<div class=${'step' + (s.completed ? ' completed' : '')}>
    <${Check} done=${s.completed} onClick=${() => updateStep(s.id, { completed: !s.completed })} />
    <${AutoText} class="step-title" value=${s.title} onSave=${(v) => v.trim() ? updateStep(s.id, { title: v.trim() }) : deleteStep(s.id)} />
    <button class="icon-btn subtle" aria-label="Step options" onClick=${(e) => openMenu(e, [
      { label: s.completed ? 'Mark as not completed' : 'Mark as completed', icon: 'checkCircle', onClick: () => updateStep(s.id, { completed: !s.completed }) },
      { label: 'Promote to task', icon: 'arrowUp', onClick: () => promoteStep(s.id) },
      { label: 'Delete step', icon: 'trash', danger: true, onClick: () => deleteStep(s.id) },
    ])}><${Icon} name="more" size=${18} /></button>
  </div>`;
}

function Card({ children }) { return html`<div class="card">${children}</div>`; }

function Line({ icon, label, active, sub, onClick, onClear, danger }) {
  return html`<div class=${'line' + (active ? ' active' : '') + (danger ? ' danger' : '')} role="button" tabindex="0" onClick=${onClick} onKeyDown=${(e) => e.key === 'Enter' && onClick(e)}>
    <${Icon} name=${icon} size=${20} />
    <div class="grow"><div>${label}</div>${sub && html`<div class="sub">${sub}</div>`}</div>
    ${onClear && html`<button class="icon-btn subtle" aria-label="Remove" onClick=${(e) => { e.stopPropagation(); onClear(); }}><${Icon} name="close" size=${16} /></button>`}
  </div>`;
}

export function Detail() {
  const t = taskById(S.ui.taskId);
  const [newStep, setNewStep] = useState('');
  const fileRef = useRef();
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape' && !S.ui.dialog && !S.ui.menu && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) setUI({ taskId: null }); };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, []);
  if (!t) return null;
  const list = listById(t.listId);
  const steps = stepsOf(t.id);
  const atts = attachmentsOf(t.id);
  const td = today();
  const inMyDay = t.myDayDate === td;
  const overdue = t.dueDate && !t.completed && t.dueDate < td;
  const cats = me().categories;
  const close = () => setUI({ taskId: null });

  const addStepNow = () => { if (newStep.trim()) { addStep(t.id, newStep.trim()); setNewStep(''); } };

  return html`<aside class="detail" aria-label="Task details">
    <div class="detail-top">
      <button class="icon-btn back-btn" onClick=${close} aria-label="Back"><${Icon} name="back" /></button>
      <span class="detail-list">${list ? `${list.emoji ? list.emoji + ' ' : ''}${list.name}` : ''}</span>
    </div>
    <div class="detail-scroll">
      <${Card}>
        <div class="detail-title-row">
          <${Check} done=${t.completed} onClick=${() => toggleComplete(t)} />
          <${AutoText} class=${'detail-title' + (t.completed ? ' completed' : '')} value=${t.title} onSave=${(v) => v.trim() && updateTask(t.id, { title: v.trim() })} />
          <${Star} on=${t.important} onClick=${() => toggleImportant(t)} />
        </div>
        <div class="steps">${steps.map((s) => html`<${StepRow} key=${s.id} s=${s} />`)}</div>
        <div class="add-step">
          <${Icon} name="plus" size=${18} />
          <input class="plain" placeholder=${steps.length ? 'Next step' : 'Add step'} value=${newStep}
            onInput=${(e) => setNewStep(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && addStepNow()} onBlur=${addStepNow} />
        </div>
      </${Card}>

      <${Card}>
        <${Line} icon="sun" active=${inMyDay} label=${inMyDay ? 'Added to My Day' : 'Add to My Day'} onClick=${() => toggleMyDay(t)} onClear=${inMyDay ? () => toggleMyDay(t) : null} />
      </${Card}>

      <${Card}>
        <${Line} icon="bell" active=${!!t.reminderAt} label=${t.reminderAt ? `Remind me at ${new Date(t.reminderAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : 'Remind me'}
          sub=${t.reminderAt ? fmtDay(ymd(new Date(t.reminderAt))) : null}
          onClick=${(e) => openMenu(e, reminderItems((v) => updateTask(t.id, { reminderAt: v }), t.reminderAt), { anchor: e.currentTarget, title: 'Reminder' })}
          onClear=${t.reminderAt ? () => updateTask(t.id, { reminderAt: null }) : null} />
        <${Line} icon="calendar" active=${!!t.dueDate} danger=${overdue} label=${t.dueDate ? `Due ${fmtDay(t.dueDate, { long: true })}` : 'Add due date'}
          onClick=${(e) => openMenu(e, dueItems((v) => updateTask(t.id, { dueDate: v }), t.dueDate), { anchor: e.currentTarget, title: 'Due' })}
          onClear=${t.dueDate ? () => updateTask(t.id, { dueDate: null }) : null} />
        <${Line} icon="repeat" active=${!!t.recurrence} label=${t.recurrence ? fmtRecurrence(t.recurrence) : 'Repeat'}
          onClick=${(e) => openMenu(e, repeatItems((v) => updateTask(t.id, { recurrence: v }), t.recurrence), { anchor: e.currentTarget, title: 'Repeat' })}
          onClear=${t.recurrence ? () => updateTask(t.id, { recurrence: null }) : null} />
      </${Card}>

      ${isShared(list) && html`<${Card}>
        <${Line} icon="user" active=${!!t.assignedTo}
          label=${t.assignedTo ? `Assigned to ${(list.members.find((m) => m.id === t.assignedTo) || {}).displayName || 'someone'}` : 'Assign to'}
          onClick=${(e) => openMenu(e, list.members.map((m) => ({ label: m.id === me().id ? `${m.displayName} (me)` : m.displayName, checked: t.assignedTo === m.id, onClick: () => updateTask(t.id, { assignedTo: m.id }) })), { anchor: e.currentTarget, title: 'Assign to' })}
          onClear=${t.assignedTo ? () => updateTask(t.id, { assignedTo: null }) : null} />
      </${Card}>`}

      <${Card}>
        <${Line} icon="tag" active=${t.categories.length > 0}
          label=${t.categories.length ? html`<div class="chips">${t.categories.map((c) => {
            const cc = cats.find((x) => x.name === c);
            return html`<span class="chip" style=${`--c:${cc ? cc.color : '#888'}`}>${c}
              <button aria-label="Remove category" onClick=${(e) => { e.stopPropagation(); updateTask(t.id, { categories: t.categories.filter((x) => x !== c) }); }}><${Icon} name="close" size=${12} /></button></span>`;
          })}</div>` : 'Pick a category'}
          onClick=${(e) => openMenu(e, categoryItems(t), { anchor: e.currentTarget, title: 'Categories' })} />
      </${Card}>

      <${Card}>
        ${atts.map((a) => html`<div class="attachment">
          <span class="ext">${(a.filename.split('.').pop() || 'file').slice(0, 4).toUpperCase()}</span>
          <a class="grow" href=${`/api/attachments/${a.id}?inline=1`} target="_blank" rel="noopener">
            <div class="att-name">${a.filename}</div><div class="sub">${fmtSize(a.size)}</div></a>
          <a class="icon-btn subtle" href=${`/api/attachments/${a.id}`} download aria-label="Download"><${Icon} name="download" size=${16} /></a>
          <button class="icon-btn subtle" aria-label="Remove file" onClick=${() => deleteAttachment(a.id)}><${Icon} name="close" size=${16} /></button>
        </div>`)}
        <${Line} icon="clip" label="Add file" onClick=${() => fileRef.current.click()} />
        <input type="file" ref=${fileRef} hidden multiple onChange=${(e) => { [...e.target.files].forEach((f) => uploadAttachment(t.id, f)); e.target.value = ''; }} />
      </${Card}>

      <${Card}>
        <${AutoText} multiline class="notes" placeholder="Add note" value=${t.notes} onSave=${(v) => updateTask(t.id, { notes: v })} />
      </${Card}>
    </div>
    <div class="detail-foot">
      <button class="icon-btn hide-mobile" onClick=${close} aria-label="Hide detail view"><${Icon} name="chevronRight" /></button>
      <span class="muted small">${t.completed && t.completedAt ? `Completed ${fmtDateTimeLong(t.completedAt)}` : `Created ${fmtDay(ymd(new Date(t.createdAt)))}`}</span>
      <div class="row">
        <button class="icon-btn" title="Move task" aria-label="Move task" onClick=${(e) => openMenu(e, moveToItems(t), { anchor: e.currentTarget, title: 'Move task to' })}><${Icon} name="move" /></button>
        <button class="icon-btn" title="Delete task" aria-label="Delete task" onClick=${() => deleteTask(t)}><${Icon} name="trash" /></button>
      </div>
    </div>
  </aside>`;
}
