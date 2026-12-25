import {esc,icon,clock,date,bytes} from './today-format.mjs';
import {iso,options} from './user-fields.mjs';
import {fields,periods,titleFor,journalURL,journalState,selectJournal} from './journal-model.mjs';
import {levels,objects,outcomes,visibleChanges} from './journal-labels.mjs';

const fullDate=t=>iso(t).split('-').reverse().join('.');
const stamp=t=>fullDate(t)+', '+clock(t,true);
const fact=(key,value)=>`<div class="fact"><span>${esc(key)}</span><b>${esc(value)}</b></div>`;
const href=state=>esc(journalURL(state));
const level=e=>`<span class="log-level ${esc(e.severity)}">${levels[e.severity]||'Событие'}</span>`;
const objectNames={...objects,node:'Узел'};
const typeNames={events:'событий',actions:'действий',observations:'записей'};

function toolbar(index,s,open) {
  const watch=s.mode==='observations', custom=s.range==='custom';
  const modes=watch?'<h2>Журнал наблюдения</h2>':`<div class="user-modes" role="group" aria-label="Вид журнала">
    ${[['events','События'],['actions','Действия']].map(([key,title])=>`<button data-mode="${key}" aria-pressed="${s.mode===key}">${title}</button>`).join('')}
  </div>`;
  return `<noscript><div class="log-info">
    ${watch?'<h2>Журнал наблюдения</h2>':'<a class="text-action" href="/events">События</a><a class="text-action" href="/events?mode=actions&amp;range=all">Действия</a>'}
    ${Object.entries(periods).filter(([key])=>key!=='custom').map(([range,text])=>
      `<a class="text-action" href="${href({...s,range,entry:'',page:1})}">${text}</a>`).join('')}
  </div></noscript><div class="log-tools">
    ${modes}
    <label class="users-search">${icon('search')}<input type="search" name="q" aria-label="Поиск по журналу" autocomplete="off"
      placeholder="Поиск по тексту или объекту" maxlength="120" value="${esc(s.q)}"></label>
    <select name="range" aria-label="Период">${options(Object.entries(periods),s.range)}</select>
    <button class="act more-filters" data-filters aria-expanded="${open}" aria-controls="log-fields">${icon('filters')}Фильтры<span hidden></span></button>
  </div>
  <div class="log-dates" ${custom?'':'hidden'}>
    <label>С <input name="from" type="date" value="${s.from||''}" required></label>
    <label>По <input name="to" type="date" value="${s.to||''}" required></label>
    <span class="quiet">Включительно, по UTC</span>
  </div>
  <div id="log-fields" ${open?'':'hidden'}>
    ${fields[s.mode].map(key=>{
      const choices=index.choices[s.mode][key];
      const extra=s[key] && !choices.some(([id])=>id===s[key])?[[s[key],'№'+s[key]]]:[];
      return `<label>${titleFor(key,s.mode)}
        <select name="${key}">${options([['','Все'],...extra,...choices],s[key])}</select></label>`;
    }).join('')}
  </div>`;
}

function chips(index,s,result) {
  const list=result.active.map(key=>{
    const name=index.choices[s.mode][key].find(([id])=>id===s[key])?.[1]||'№'+s[key];
    return [key,titleFor(key,s.mode)+' · '+name];
  });
  if (s.q.trim()) list.unshift(['q','Поиск «'+s.q.trim()+'»']);
  if (!list.length) return '';
  return `<div class="log-chips">${list.map(([key,text])=>
    `<button data-remove="${key}" aria-label="Снять фильтр ${esc(text)}"><span>${esc(text)}</span>${icon('close')}</button>`).join('')}
    <button class="text-action" data-clear>Сбросить фильтры</button></div>`;
}

function row(e,s) {
  const watch=s.mode==='observations', audit=s.mode==='actions';
  const group=audit?esc(e.who):watch?esc(e.reasonText):level(e);
  return `<a class="log-row" data-entry="${esc(e.id)}" href="${href({...s,entry:e.id})}" aria-haspopup="dialog">
    <time datetime="${new Date(e.ts*1000).toISOString()}" title="${stamp(e.ts)} по UTC">${clock(e.ts,true)}<small>${date(e.ts)}</small></time>
    <span class="log-group">${group}</span>
    <span class="log-title">${esc(e.title)}${e.amount?`<span>${esc(e.amount)}</span>`:''}</span>
    <span class="log-target">${esc(e.names||e.place||'Панель')}${e.names&&e.place?`<small>${esc(e.place)}</small>`:''}</span>
    ${icon('right')}</a>`;
}

function pager(s,result) {
  const {page,pages}=result;
  if (pages<=1) return '';
  const link=(n,text,desc)=>`<a class="act" href="${href({...s,page:n,entry:''})}" data-page="${n}" aria-label="${desc}">${text}</a>`;
  return `<nav class="log-pages" aria-label="Страницы журнала">
    ${page>1?link(page-1,icon('back'),'Предыдущая страница'):''}
    <span>${page} из ${pages}</span>
    ${page<pages?link(page+1,icon('arrow'),'Следующая страница'):''}</nav>`;
}

function empty(s,r) {
  if (r.invalid) return '<div class="no-users" role="alert"><h2>Проверьте даты</h2><p>Начало периода позже окончания.</p></div>';
  if (r.period) return `<div class="no-users">${icon('search')}<h2>Нет совпадений по фильтрам</h2>
    <button class="act" data-clear>Сбросить фильтры</button></div>`;
  return `<div class="no-users">${icon('clock')}<h2>За этот период ${typeNames[s.mode]} нет</h2>
    ${r.latest?`<p>Последняя запись · ${stamp(r.latest)}</p><button class="act" data-all>Показать за всё время</button>`:''}</div>`;
}

export function results(index,s,r) {
  const watch=s.mode==='observations',audit=s.mode==='actions';
  const extra={user:s.user,device:s.device,range:s.range,from:s.from,to:s.to};
  const other=watch?{mode:'events',...extra}:{mode:'observations',...extra};
  return `${chips(index,s,r)}
    <div class="log-info">
      <span role="status">${r.total?`${r.offset+1}–${r.offset+r.entries.length} из ${r.total}`:'Записей нет'}</span>
      <span class="snapshot" title="Время снимка по UTC">${icon('clock')}Снимок ${date(index.at)}, ${clock(index.at)}</span>
      <a class="text-action" href="${href(other)}" data-route>${watch?'К событиям':'Журнал наблюдения'}${icon('arrow')}</a>
    </div>
    ${watch?'<p class="log-note">Прогнозы по замерам. Ограничения не применялись.</p>':''}
    <section class="log-list today-box" aria-label="Записи журнала">
      ${r.total?`<div class="log-heading" aria-hidden="true"><span>Время</span>
        <span>${audit?'Исполнитель':watch?'Причина':'Важность'}</span><span>${audit?'Действие':watch?'Прогноз':'Событие'}</span><span>Объект</span></div>
        ${r.entries.map(e=>row(e,s)).join('')}`:empty(s,r)}
    </section>${pager(s,r)}`;
}

function telegram(e) {
  const items=e.delivery||[];
  const fallback=e.processed?'Доставка не подтверждена':'Нет данных об отправке';
  return `<section class="panel-block"><h3>Telegram</h3>
    ${items.length?items.map(item=>`<div class="delivery">
      <b>${outcomes[item.outcome]||fallback}</b>
      <small>${stamp(item.ts)} · Попыток ${item.attempts}${item.code?' · Код '+item.code:''}</small>
      ${item.outcome==='retry' && item.retry?`<small>Следующая попытка после ${stamp(item.retry)}</small>`:''}
    </div>`).join(''):`<b>${fallback}</b>${e.processed?`<small>Отметка об обработке · ${stamp(e.processed)}</small>`:''}`}
  </section>`;
}

export function details(e,s) {
  const watch=s.mode==='observations',audit=s.mode==='actions';
  const changes=visibleChanges(e.changes);
  const objects=e.refs.map(r=>{
    const text=`<span><small>${objectNames[r.key]}</small><b>${esc(r.name)}</b></span>`;
    return r.href?`<a href="${esc(r.href)}" data-route class="log-ref">${text}${icon('arrow')}</a>`:
      `<div class="log-ref">${text}<small>${r.missing?'Нет в снимке':'Недоступен'}</small></div>`;
  }).join('');
  const meta=audit?`${fact('Исполнитель',e.who)}${fact('Адрес запроса',e.local?'Локальный макет':e.masked||'Не записан')}`:
    watch?`${fact('Причина',e.reasonText)}${fact('Замеры',e.quality||'Подтверждены')}
      ${!e.quality && e.usage?fact('За 15 минут',bytes(e.usage.M15))+fact('За час',bytes(e.usage.M60))+fact('За 2 часа',bytes(e.usage.M120)):''}
      ${e.review>e.ts?fact('Пересмотр',stamp(e.review)):''}`:level(e);
  return `<div class="profile-main">
    <div class="profile-head"><div><h2 id="log-title">${esc(e.title)}</h2>
      <div class="profile-statusline">${stamp(e.ts)} по UTC</div></div>
      <a class="act plain" href="${href({...s,entry:''})}" data-close aria-label="Закрыть подробности">${icon('close')}</a>
    </div>
    <div class="profile-body">
      <section class="panel-block">${meta}
        ${e.amount?fact('Трафик',e.amount):''}
        ${e.description?`<p>${esc(e.description)}</p>`:''}
        ${watch?'<p>Ограничения не применялись.</p>':''}
      </section>
      <section class="panel-block"><h3>Связанные объекты</h3>${objects||`<p>${esc(e.names||'Панель')}</p>`}</section>
      ${audit?`<section class="panel-block"><h3>Сохранённые данные</h3>
        ${changes.map(pair=>fact(...pair)).join('')||'<p class="hint">В снимке сохранён только факт операции.</p>'}</section>`:
        watch?'':telegram(e)}
    </div>
  </div>`;
}

export function journalContents(index,s,filtersOpen=false) {
  const r=selectJournal(index,s);
  s.page=r.page;
  return `${toolbar(index,s,filtersOpen)}
    <div class="log-error" role="alert" hidden>Не удалось обновить данные. <button class="text-action" data-retry>Повторить</button></div>
    <div class="log-update" role="status"><button class="act primary" data-new hidden></button></div>
    <div class="log-results">${results(index,s,r)}</div>
    <dialog aria-labelledby="log-title" class="user-sheet log-sheet" ${r.selected?'open':''}>${r.selected?details(r.selected,s):''}</dialog>`;
}

export function journalPage(index,query,watch=false) {
  if (!index) return '<div class="empty"><p>Для просмотра журнала обновите локальный снимок.</p></div>';
  const state=journalState(index.at,query,watch);
  return `<div class="journal" data-watch="${watch}">${journalContents(index,state)}</div>`;
}
