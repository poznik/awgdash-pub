import {esc, icon, date, clock, bytes, directions} from './today-format.mjs';
import {day} from './today-model.mjs';
import {isUnlimited} from './limit-policy.mjs';
import {directoryData, summarize, selectUsers, defaults} from './users-model.mjs';

const modes = {all:'Все',online:'Онлайн',disabled:'Отключены'};
const sorts = {name:'По имени',activity:'По активности',traffic:'По трафику'};
const extra = {self:'Самообслуживание',inactive:'Без активности от 30 дней',expiring:'Доступ истекает в ближайшие 7 дней'};

function lastSeen(ts, midnight) {
  if (!ts) return 'Нет подключений';
  const when = ts>=midnight ? 'Сегодня' : ts>=midnight-day ? 'Вчера' : date(ts);
  return `<time datetime="${new Date(ts*1000).toISOString()}" title="${date(ts)}, ${clock(ts,true)} по UTC">${when}, ${clock(ts,ts>=midnight)}</time>`;
}

function avatar(row) {
  const name = row.name.trim().split(/[.\s_-]+/u).filter(Boolean);
  const initials = name.slice(0,2).map(word=>Array.from(word)[0]).join('').toLocaleUpperCase('ru');
  return `<span class="monogram" aria-hidden="true">
    <svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="20" fill="${esc(row.color || '#778aa4')}"/></svg>
    ${esc(initials || '?')}</span>`;
}

function card(row, data) {
  const online = `${row.online} из ${row.devices.length}`;
  const flag = row.disabled ? 'Доступ отключён' : row.expired ? 'Доступ истёк' :
    row.local ? 'Черновик' : row.id===data.system ? 'Служебная запись' : '';
  return `<button type="button" class="user-card${row.online ? ' connected' : ''}" data-person="${row.id}" aria-haspopup="dialog">
    <span class="user-heading">
      ${avatar(row)}
      <span class="user-title">
        <strong>${esc(row.name)}</strong>
        <span class="user-devices">Устройств онлайн <b>${online}</b></span>
      </span>
      ${icon('right')}
    </span>
    ${flag ? `<span class="user-flag${row.disabled || row.expired ? ' restricted' : ''}">${flag}</span>` : ''}
    ${isUnlimited(data,row)?'<span class="user-flag unlimited-badge">Безлимит</span>':''}
    ${row.match ? `<span class="user-match">${icon('search')}${esc(row.match)}</span>` : ''}
    <span class="user-last"><span>Последняя активность</span><b>${lastSeen(row.seen,data.midnight)}</b></span>
    <span class="user-volume">
      <span><span>За сутки</span><b>${bytes(row.total)}</b></span>
      ${directions.map(({key,label,arrow})=>`<span><span><i class="user-${key}">${arrow}</i> ${label}</span><b>${bytes(row[key])}</b></span>`).join('')}
    </span>
    <span class="sr">Открыть пользователя</span>
  </button>`;
}

export function cards(results,data,query) {
  if (results.length) return results.map(row=>card(row,data)).join('');
  if (!data.users.length) return '<div class="no-users"><h2>Пользователей пока нет</h2></div>';
  return `<div class="no-users">
    ${icon('search')}<h2>Пользователи не найдены</h2>
    <p>${query.trim() ? 'По запросу «'+esc(query)+'» нет совпадений.' : 'Нет пользователей с такими параметрами.'}</p>
    <button type="button" class="act" data-clear>Сбросить фильтры</button></div>`;
}

export function sortTitle(key,descending) {
  const title = key==='name' ? ['А → Я','Я → А'] : key==='activity' ?
    ['Сначала давние подключения','Сначала недавние подключения'] :
    ['Сначала меньший расход','Сначала больший расход'];
  return title[Number(descending)];
}

export function users(snapshot,directory) {
  if (!directory) return `<div class="empty"><img src="/horizon.svg" alt="">
    <p>Для списка пользователей обновите локальный снимок хаба</p></div>`;
  const data = directoryData(snapshot,directory);
  const {results,counts} = selectUsers(summarize(data),defaults,data.at);
  return `<div class="users">
    ${typeof document!=='undefined' && document.documentElement.dataset.panel?`<nav class="directory-links">
      <a class="text-action" href="/devices">Все устройства</a>
      <a class="text-action" href="/users/orphans">Пиры без владельца</a>
      <a class="text-action" href="/users?trash=1">Корзина</a>
    </nav>`:''}
    <div class="users-tools">
      <div class="users-search" role="search">
        ${icon('search')}<input type="search" name="query" autocomplete="off" placeholder="Имя, заметка, устройство или IP" aria-label="Поиск по имени, заметке, устройству или внутреннему IP">
      </div>
      <div class="user-modes" role="group" aria-label="Состояние пользователя">
        ${Object.entries(modes).map(([key,label])=>`<button type="button" data-mode="${key}" aria-pressed="${key===defaults.mode}">${label} <span>${counts[key]}</span></button>`).join('')}
      </div>
      <button type="button" class="act more-filters" aria-controls="user-filters" aria-expanded="false">
        ${icon('filters')}Фильтры<span hidden></span></button>
      <button type="button" class="act primary" data-action="add-user">${icon('add-user')}Создать пользователя</button>
    </div>
    <div id="user-filters" hidden>
      <label>Узел <select name="node"><option value="">Все узлы</option>
        ${data.nodes.map(n=>`<option value="${n.id}">${esc(n.title)}</option>`).join('')}</select></label>
      ${Object.entries(extra).map(([name,title])=>`<label><input type="checkbox" name="${name}">${title}</label>`).join('')}
    </div>
    <div class="user-options">
      <div class="user-sort" role="group" aria-label="Сортировка пользователей">
        ${Object.entries(sorts).map(([key,label])=>`<button type="button" data-sort="${key}" aria-pressed="${key===defaults.sort}"
          title="${sortTitle(key,key!=='name')}">${label}<span${key===defaults.sort?'':' hidden'}>${icon('up')}</span></button>`).join('')}
      </div>
      <div class="user-counter">
        <span role="status" aria-live="polite">Показано ${results.length} из ${data.users.length}</span>
        <button type="button" class="text-action" data-clear hidden>Сбросить фильтры</button>
        <button type="button" class="text-action" data-action="reset" hidden>Сбросить правки</button>
      </div>
      <div class="snapshot" title="Данные с хаба на ${clock(data.at,true)} по UTC">${icon('clock')}Снимок ${date(data.at)}, ${clock(data.at)}</div>
    </div>
    <section class="user-grid" aria-label="Список пользователей">${cards(results,data,'')}</section>
    <dialog class="sheet" aria-labelledby="sheet-heading"></dialog>
    <script type="application/json" id="users-data">${JSON.stringify(data).replaceAll('<','\\u003c')}</script>
  </div>`;
}
