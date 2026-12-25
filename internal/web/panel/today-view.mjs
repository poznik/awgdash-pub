import { traffic } from './today-model.mjs';
import { chart } from './today-chart.mjs';
import { esc, icon, clock, date, decimal, speed } from './today-format.mjs';
import {eventLabels} from './journal-labels.mjs';

export function nodeTitle(n) {
  const flag = ['ru','nl','fi'].includes(n.flag) ? n.flag : 'server';
  return `<svg class="flag" aria-hidden="true"><use href="/icons.svg#flag-${flag}"/></svg>${esc(n.title)}`;
}

export function state(n) {
  return `<span class="health ${!n.online || n.problems ? 'bad' : ''}">${!n.online ? 'Нет связи' : n.problems ? 'Есть проблемы' : 'На связи'}</span>`;
}

function meter(label, value) {
  return `<span class="resource"><span>${label}</span>
    <b>${value == null ? '—' : decimal(value,1)+' %'}</b>
    <meter min="0" max="100" value="${value ?? 0}" aria-label="${label}"></meter></span>`;
}

function card(n) {
  const count = n.tasks.length - n.problems;
  const problem = n.tasks.filter(t => t.critical).map(t => t.title+' · '+t.reason).join('\n');
  return `<button class="node-card ${n.problems ? 'critical' : count ? 'sand' : ''}" data-node="${n.id}" title="${esc(problem || n.status)}">
    <span class="node-header"><strong>${nodeTitle(n)}</strong>${state(n)}${icon('right')}</span>
    <span class="meters">${meter('Процессор',n.online ? n.cpu : null)}${meter('Память',n.online ? n.mem : null)}${meter('Диск',n.online ? n.disk : null)}</span>
    <span class="node-rates">
      <span title="Принято сетевой картой узла"><small>Вход</small> ${n.online ? speed(n.rx) : '—'}</span>
      <span title="Отправлено сетевой картой узла"><small>Выход</small> ${n.online ? speed(n.tx) : '—'}</span>
      <span title="Устройства онлайн">${icon('device')}${n.count ?? '—'} онлайн</span>
    </span>
    <span class="node-issues"><span>${icon('task')}Задачи <b>${count}</b></span>
      <span class="${n.problems ? 'bad' : 'quiet'}">${icon('problem')}Проблемы <b>${n.problems}</b></span></span>
  </button>`;
}

export function eventInfo(data, e) {
  const node = data.nodes.find(n => n.id === e.node);
  const iface = data.interfaces.find(i => i.id === e.interface);
  const device = data.devices.find(d => d.id === e.device);
  const user = data.users.find(u => u.id === (e.user || device?.owner));
  const target = [node?.slug.toUpperCase(),iface?.name,user?.name,device?.name].filter(Boolean).join(' · ');
  const amount = e.gb ? ` · ${decimal(e.gb,2)} ГБ за ${e.severity === 'forecast' ? 'сутки' : 'час'}` : '';
  return {title: (eventLabels[e.kind] || 'Другое событие') + amount, target: target || 'Хаб', device, node};
}

export function events(data, list) {
  return list.map(e => {
    const info = eventInfo(data,e);
    return `<button class="today-row" data-event="${e.id}">
      <span class="moment">${clock(e.ts,true)}<small>${date(e.ts)}</small></span>
      <span><b>${esc(info.title)}</b><small>${esc(info.target)}</small></span>${icon('right')}</button>`;
  }).join('') || '<p class="quiet">Пока нет событий</p>';
}

export function taskRows(data, tasks, details = false) {
  return tasks.map(t => {
    const n = data.nodes.find(n => n.id === t.node);
    const iface = n.links.find(i => i.id === t.link);
    const title = [n.slug.toUpperCase(),iface?.name,t.title].filter(Boolean).join(' · ');
    const measured = n.ts ? date(n.ts)+' в '+clock(n.ts) : 'нет замеров';
    const desc = details ? t.reason : (n.online ? 'Проверено ' : 'Последняя связь ') + measured;
    const content = `<span class="attention-mark ${t.critical ? 'bad' : ''}">${icon(t.critical ? 'problem' : 'task')}</span>
      <span><b>${esc(title)}</b><small>${esc(desc)}</small></span>`;
    if (details && !iface) return `<div class="today-row">${content}</div>`;
    return `<button class="today-row" ${details ? 'data-interface="'+iface.id+'"' : 'data-node="'+n.id+'"'}>
      ${content}${icon('right')}</button>`;
  }).join('') || `<p class="quiet">Всё в порядке · опрос в ${clock(data.at)}</p>`;
}

export function today(data) {
  if (!data) return `<div class="empty"><img src="/horizon.svg" alt=""><p>Снимок парка ещё не загружен</p></div>`;
  const urgent = data.tasks.find(t => t.critical);
  const actions = [['add-user','Создать пользователя'],['add-device','Добавить устройство'],
    ['link','Поделиться доступом'],['search','Найти устройство']];
  return `<div class="today">
    <div class="today-top">
      <div class="quick-actions">${actions.map(([id,title],i) => `<button class="act ${i ? '' : 'primary'}" data-action="${id}">${icon(id)}${title}</button>`).join('')}</div>
      <div class="snapshot" title="Данные с хаба на момент снимка по UTC">${icon('clock')}Снимок ${date(data.at)}, ${clock(data.at)}</div>
      <button class="act" data-action="reset" hidden>${icon('refresh')}Сбросить правки</button>
    </div>
    ${urgent ? `<button class="urgent" data-node="${urgent.node}">${icon('problem')}${esc(data.nodes.find(n=>n.id===urgent.node).title)} · ${esc(urgent.title)}${icon('right')}</button>` : ''}
    <section class="fleet" aria-label="Узлы парка">${data.nodes.map(card).join('')}</section>
    <section class="today-box flow" aria-label="Трафик по пользователям">${chart(data,traffic(data,'day'))}</section>
    <div class="below">
      <section class="today-box"><div class="block-title"><h2>Требует внимания</h2><span class="count">${data.tasks.length}</span></div>
        ${taskRows(data,data.tasks)}</section>
      <section class="today-box"><div class="block-title"><h2>Последние события</h2><a class="text-action" href="/events">Весь журнал ${icon('arrow')}</a></div>
        ${events(data,data.events.slice(0,5))}</section>
    </div>
    <div class="bar-info" id="bar-info" hidden></div>
    <dialog class="sheet" aria-labelledby="sheet-heading"></dialog>
    <script type="application/json" id="today-data">${JSON.stringify(data).replaceAll('<','\\u003c')}</script>
  </div>`;
}
