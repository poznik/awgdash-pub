import {live} from './runtime.mjs';
import {esc,icon,bytes,clock,date,speed,decimal} from './today-format.mjs';
import {lookup} from './user-fields.mjs';
import {nodeTitle} from './today-view.mjs';
import {isArchive,linkState,flowSeries,ranges,mode} from './node-model.mjs';
import {charts} from './node-charts.mjs';
import {notifications} from './settings-model.mjs';

export const stamp=t=>t?date(t)+', '+clock(t,true):'Нет данных';
export const fact=(name,value)=>`<div class="fact"><span>${esc(name)}</span><b>${esc(value)}</b></div>`;
export const cmd=(text,key,kind='',attr='')=>`<button type="button" class="act ${kind}" data-cmd="${key}" ${attr}>${text}</button>`;
export const note=text=>`<p class="hint">${esc(text)}</p>`;
export const periods=(range,scope='range')=>`<div class="period-pick" role="group" aria-label="Период">
  ${Object.entries(ranges).map(([key,title])=>`<button type="button" data-${scope}="${key}" aria-pressed="${range===key}">${title}</button>`).join('')}</div>`;
export const titleList=list=>list.map(t=>`<div class="notice ${t.critical?'bad':''}">${icon(t.critical?'problem':'task')}<div>
  <b>${esc(t.title)}</b><small>${esc(t.reason)}</small></div></div>`).join('');

export function card(n,i,range) {
  const {issues,label,total,online,rates,tone}=linkState(n,i);
  const traffic=flowSeries(i,n.at,range);
  const archived=isArchive(i);
  const subtitle=issues.map(t=>t.title).join(' · ');
  return `<button type="button" class="node-card link-card ${tone}" data-link="${i.id}" aria-haspopup="dialog">
    <span class="node-header">${icon('router')}<strong>${esc(i.name)}</strong>
      <span class="health ${archived?'inactive':tone}">${label}</span>${icon('right')}</span>
    <span class="link-sub"><span>${mode(i)}</span><span>${esc(i.subnet||'Нет подсети')}</span><span>${i.port?'UDP '+i.port:'Нет порта'}</span></span>
    <span class="link-vol"><span>${icon('device')}<b>${online??'—'} из ${total}</b> онлайн</span>
      <span>${archived?'За всё время':ranges[range]} <b>${bytes(archived?i.lifetime||0:traffic.total,true)}</b></span></span>
    ${archived?`<span class="link-speeds">Последний опрос · ${stamp(i.seenAt)}</span>`:
    `<span class="link-speeds"><span>↓ Скачивание <b>${rates?speed(rates.down):'—'}</b></span>
      <span>↑ Отдача <b>${rates?speed(rates.up):'—'}</b></span></span>`}
    ${subtitle?`<span class="link-alert">${icon(tone==='critical'?'problem':'task')}${esc(subtitle)}</span>`:''}
  </button>`;
}

export function affected(n) {
  const owners=n.users.filter(u=>n.devices.some(d=>d.owner===u.id));
  return `${fact('Пользователей',owners.length)}${fact('Устройств',n.devices.length)}
    ${fact('В корзине',n.trashed)}${fact('Интерфейсов',n.links.length)}${fact('Пиров с историей',n.peerCount)}`;
}

function retired(n) {
  const grouped=n.users.map(u=>{
    const units=n.devices.filter(d=>d.owner===u.id);
    if (!units.length) return '';
    return `<div class="handoff"><b>${esc(u.name)}</b>
      <span>${units.map(d=>esc(d.name)+' · '+esc(lookup(n.links,d.interface)?.name||'Архив')).join('<br>')}</span>
      ${cmd('К устройствам','owner','plain',`data-id="${u.id}"`)}</div>`;
  }).join('');
  return `<section class="today-box"><h2>Кому нужен новый доступ</h2>
    ${note('Узел выведен из парка. Выдайте замену вручную на действующем узле.')}
    ${grouped||note('Активных привязок нет.')}</section>`;
}

export function overview(n,range,dirty) {
  if (n.deleted) return `<section class="today-box"><h2>Узел удалён из локальной копии</h2>
    ${note('Учетные записи пользователей сохранены.')}${cmd('Вернуть снимок','reset')}</section>`;
  const live=n.links.filter(i=>!isArchive(i)),archive=n.links.filter(isArchive);
  const state=n.retired?'Выведен из парка':n.online?'На связи':'Нет связи';
  const time=stamp(n.ts);
  const issues=n.issues.filter(t=>!t.link);
  const notice=issues.length&&!n.retired?`<span class="host-issues" title="${esc(issues.map(t=>t.title).join(' · '))}">${issues.length}</span>`:'';
  return `<div class="host-top">
      <div class="host-summary"><span class="health ${n.retired?'inactive':n.online?'':'critical'}">${state}</span>
        <span class="measured">${icon('clock')}${n.retired?'Выведен':n.online?'Замер':'Последняя связь'} ${n.retired?stamp(n.retired):time}</span>
      </div>
      ${n.retired?'':periods(range)}
      <div class="host-buttons">${dirty?cmd(icon('refresh')+'Сбросить правки','reset'):''}
        ${cmd('Об узле'+notice+icon('right'),'about')}</div>
    </div>
    ${n.retired?retired(n):`${!n.online?`<div class="urgent">${icon('problem')}Нет свежих данных. Показаны последние доступные замеры.</div>`:''}
      <section aria-label="Метрики узла">${charts(n,range)}</section>
      <section class="links-group"><div class="block-title"><h2>Интерфейсы</h2><span class="link-count">${live.length}</span>
        <span class="hint">Скорость за минуту · трафик за период</span></div>
        <div class="link-grid">${live.map(i=>card(n,i,range)).join('')||note('Рабочих интерфейсов нет.')}</div></section>
      ${archive.length?`<details class="links-group archive-links"><summary>Архив <span class="link-count">${archive.length}</span></summary>
        <div class="link-grid">${archive.map(i=>card(n,i,range)).join('')}</div></details>`:''}`}`;
}

export function nodePage(n) {
  if (!n) return '<div class="empty"><p>Для просмотра узла обновите локальный снимок.</p></div>';
  return `<div class="node-screen">
    <div class="node-overview">${overview(n,'day',false)}</div>
    <dialog class="user-sheet interface-panel" aria-labelledby="interface-title"></dialog>
    <script type="application/json" id="node-data">${JSON.stringify(n).replaceAll('<','\\u003c')}</script>
  </div>`;
}

export function about(n) {
  const t=notifications(n.at,n.thresholds||{}), issues=n.issues.filter(t=>!t.link);
  const limit=(v,suffix='')=>v>0?decimal(v,2)+suffix:'Выключен';
  return `<section class="panel-block">
    <div class="node-header"><strong>${nodeTitle(n)}</strong></div>
    ${fact('Связь с хабом',n.hub?'Локальный хаб':n.retired?'Опрос остановлен':n.online?'На связи':'Недоступен')}
    ${fact('Последний опрос',stamp(Math.max(n.contact||0,n.ts||0,...n.links.map(i=>linkState(n,i).sample))))}${fact('Замер метрик',stamp(n.ts))}
    ${fact('Версия панели',n.version||'Нет данных')}${fact('Ядро',n.kernel||'Нет данных')}
    ${fact('AmneziaWG',n.awg||'Нет данных')}${fact('Перезагрузка',n.reboot?'Требуется':'Не требуется')}
    ${fact('База панели',n.hub?bytes(n.db,true):'Хранится на хабе')}
    <a class="text-action" href="/events?range=all&amp;node=${n.id}" data-route>Журнал узла ${icon('arrow')}</a></section>
    ${issues.length && !n.retired?`<section class="panel-block"><h3>Требует внимания</h3>${titleList(issues)}</section>`:''}
    <section class="panel-block"><h3>Пороги оповещений</h3>
      ${fact('Нагрузка за минуту',limit(t.load??2))}${fact('Память',limit(t.mem??90,' %'))}
      ${fact('Диск',limit(t.disk??85,' %'))}
      <a class="text-action" data-route href="/settings#notify">Настройки → Оповещения ${icon('arrow')}</a>
      ${note('Список проблем отражает состояние на момент снимка.')}</section>
    <section class="panel-block"><h3>Обслуживание узла</h3>${affected(n)}
      ${n.hub?note('Хаб обслуживает панель и остаётся в парке.'):
       `<div class="actions">${n.retired?cmd('Вернуть в парк','return','primary')+cmd('Удалить из панели','purge','danger'):cmd('Вывести из парка','retire','danger')}</div>
        ${live?'':note('Действия изменяют только локальную копию в этой вкладке.') }`}
    </section>`;
}
