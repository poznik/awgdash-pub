import {live} from './runtime.mjs';
import {esc,icon,decimal,clock,date} from './today-format.mjs';
import {button,checked,hint,options} from './user-fields.mjs';
import {editor} from './user-limits.mjs';
import {serverRules} from './limit-policy.mjs';
import {periods,profiles,states,limitTypes,limitsState,limitsURL,selectLimits} from './limits-model.mjs';

const gb=n=>decimal(n/1e9,2)+' ГБ';
const speed=(down,up)=>`↓ ${down}  ↑ ${up} Мбит/с`;
const ruleText=p=>({
  short:[speed(p.short_down,p.short_up),`${gb(p.short15)} за 15 мин, ${gb(p.short60)} за час или ${gb(p.short120)} за 2 часа`,`На ${p.short_minutes} мин`],
  long:[speed(p.long_down,p.long_up),gb(p.long_enter)+' за 24 часа','Снять ниже '+gb(p.long_exit)],
  pause:['Только прогноз паузы',gb(p.pause_enter)+' за 24 часа','Вернуть доступ ниже '+gb(p.pause_exit)],
});

function summary(data,node) {
  const p=serverRules(data.detail.policy,node);
  const connected=node.slug==='edge';
  const observed=connected && data.detail.policy.Mode!=='off';
  const speed=data.detail.speed;
  const running=connected && data.detail.policy.Mode==='throttle';
  const status=speed?.ok && data.at-speed.at<=45?'Ограничено устройств · '+Object.keys(speed.active||{}).length:'Нет свежего подтверждения службы скорости';
  const people=profiles(data,node);
  const latest=connected && Math.max(0,...data.detail.observations.filter(o=>!o.quality).map(o=>o.ts));
  const note=running?'Замедление включено · '+status:connected?(observed?'Наблюдение · скорость и доступ не меняются':'Наблюдение выключено'):
    'Наблюдение на сервере не запущено. Пороги сохраняются отдельно.';
  return `<div class="limits-top">
    <div class="limits-nodes" role="group" aria-label="Сервер">
      ${data.nodes.map(n=>`<button data-server="${esc(n.slug)}" aria-pressed="${n.id===node.id}">
        <svg class="flag" aria-hidden="true"><use href="/icons.svg#flag-${['ru','nl','fi'].includes(n.flag)?n.flag:'server'}"/></svg>
        <span>${esc(n.title)}</span><b>${esc(n.slug.toUpperCase())}</b></button>`).join('')}
    </div>
    <span class="snapshot">${icon('clock')}Снимок ${date(data.at)}, ${clock(data.at)}</span>
  </div>
  <section class="limits-common">
    <div class="limits-heading">
      <div><h2>Общие лимиты · ${esc(node.slug.toUpperCase())}</h2>
        <p>${note}</p></div>
      <button class="act" data-edit="all">${icon('filters')}Настроить</button>
    </div>
    <div class="limit-cards">
    ${Object.entries(ruleText(p)).map(([key,[value,reason,end]])=>`<button class="today-box limit-card" data-edit="${key}" aria-haspopup="dialog">
      <span>${key==='pause'?'Суточный максимум':limitTypes[key]}${icon('right')}</span>
      <b>${p[key+'_enabled']?value:'Выключено'}</b>
      <span>${reason}</span><small>${end}</small>
    </button>`).join('')}
    </div>
    <div class="limits-meta">
      <span>Устройств · ${people.length}${observed&&latest?' &nbsp;·&nbsp; Последний замер '+date(latest)+', '+clock(latest,true):''}</span>
      ${connected?`<a class="text-action" data-route href="/settings/traffic/observations">Журнал наблюдения ${icon('arrow')}</a>`:''}
    </div>
  </section>`;
}

function row({d,user,event:e,disabled,custom,unlimited}) {
  const title=d?d.name:'Устройство №'+e.device;
  const label=d?user.name+' · '+(d.address||'IP не назначен'):'Пользователь №'+e.owner;
  const profile=`<span class="limits-person"><b>${esc(title)}</b><small>${esc(label)}</small></span>`;
  const status=d?.local?'Черновик':disabled?'Доступ закрыт':'';
  const rules=unlimited?[status,'Безлимит'].filter(Boolean).join(' · '):status||(custom?'Свои правила':'Наследует правила');
  const what=e && (e.group==='pause'?limitTypes.pause:speed(e.down,e.up));
  const message=e?`${e.example?'Пример · ':''}${date(e.ts)}, ${clock(e.ts,true)} · ${states[e.kind]} · ${what} · ${e.reason}`:'';
  const content=e?`<time>${clock(e.ts,true)}<small>${date(e.ts)}</small></time>${profile}
    <span class="limit-event ${e.kind}">${states[e.kind]}</span>
    <span class="limits-what"><b>${esc(what)}</b><small>${esc(e.reason)}</small></span>`:
    `${profile}<span class="limits-what">${rules}</span>`;
  if (!d) return `<div class="limits-row">${content}<small title="Прежняя привязка недоступна">—</small></div>`;
  const path=d.local?'/users?unit='+d.id:'/devices/'+d.id;
  return `<a class="limits-row" data-limit="${e?.id||d.id}" data-route href="${path}#limits"
    data-group="${e?.group||''}" data-message="${esc(message)}" aria-label="${esc([message||rules,title,label,'Лимиты устройства'].filter(Boolean).join(' · '))}">
    ${content}${icon('right')}</a>`;
}

function noResults(s,r) {
  const search=s.q.trim();
  const filtered=search||s.kind||s.period!=='all';
  if (s.devices || filtered) {
    return `<div class="limits-empty"><h3>${s.devices?'Устройства не найдены':'Нет событий по фильтрам'}</h3>
      <div>${!s.devices && r.devices?`<button class="act" data-devices>Найти устройство · ${r.devices}</button>`:''}
      ${filtered?'<button class="text-action" data-reset>Сбросить фильтры</button>':''}</div></div>`;
  }
  return `<div class="limits-empty">
    <h3>${s.example?'Нет устройств для примера':'Подтверждённых установок и снятий лимитов пока нет'}</h3>
    <p>Если пользователь обратился с жалобой, найдите его устройство по имени или IP.</p>
    <div><button class="act" data-devices>${icon('search')}Найти устройство</button>
    ${live||s.example||!r.devices?'':'<button class="text-action" data-example>Показать пример истории</button>'}</div></div>`;
}

export function limitResults(data,s) {
  const r=selectLimits(data,s);
  s.page=r.page;
  const devices=s.devices || r.suggestions;
  const page=(n,text)=>`<a class="act" data-page="${n}" href="${esc(limitsURL({...s,page:n}))}">${text}</a>`;
  return `${!s.devices && s.example?`<div class="limits-example">Пример на устройствах стенда. Лимиты не применялись.
      <button class="text-action" data-example>Закрыть пример</button></div>`:''}
    ${r.suggestions?`<div class="limits-match" role="status">Событий по запросу нет. Подходящие устройства · ${r.devices}</div>`:
      !s.devices && s.q.trim() && r.devices && r.total?`<button class="text-action" data-devices>Подходящие устройства · ${r.devices} ${icon('arrow')}</button>`:''}
    <div class="today-box limits-list ${devices?'device-list':''}">
      ${r.total?`<div class="limits-columns">${devices?'<span>Устройство и пользователь</span><span>Правила</span>':
        '<span>Время</span><span>Устройство и пользователь</span><span>Лимит</span><span>Ограничение и причина</span>'}</div>
        ${r.entries.map(row).join('')}`:noResults(s,r)}
    </div>
    ${r.pages>1?`<nav class="log-pages limit-pages" aria-label="Страницы">
      ${r.page>1?page(r.page-1,'Назад'):''}<span>${r.page} из ${r.pages}</span>
      ${r.page<r.pages?page(r.page+1,'Далее'):''}</nav>`:''}`;
}

export function limitsContents(data,s) {
  return `${summary(data,s.node)}
    <section class="limits-history">
      <div class="limits-heading"><h2>История лимитов</h2>
        <div class="user-modes" role="group" aria-label="Показать">
          <button data-view-list="history" aria-pressed="${!s.devices}">События</button>
          <button data-view-list="devices" aria-pressed="${s.devices}">Устройства</button>
        </div>
      </div>
      <div class="limits-tools">
        <label class="users-search">${icon('search')}<input type="search" name="q" maxlength="100" autocomplete="off"
          aria-label="Найти пользователя, устройство или IP" placeholder="Пользователь, устройство или IP" value="${esc(s.q)}"></label>
        ${s.devices?'':`<select name="kind" aria-label="Событие">${options([['','Все события'],['set','Установлен'],['removed','Снят']],s.kind)}</select>
          <select name="period" aria-label="Период">${options(Object.entries(periods),s.period)}</select>`}
      </div>
      <div class="limits-results">${limitResults(data,s)}</div>
    </section>`;
}

export function limitsPage(data,query) {
  if (!data?.nodes.length) return '<div class="empty"><p>Для настройки лимитов обновите локальный снимок.</p></div>';
  return `<div class="limits-screen">
    <div class="limits-content">${live?'':limitsContents(data,limitsState(data,query))}</div>
    <div class="limits-notice" role="status"></div>
    <dialog class="user-sheet server-rules" aria-labelledby="server-rules-title"></dialog>
    <script type="application/json" id="limits-data">${JSON.stringify(data).replaceAll('<','\\u003c')}</script>
  </div>`;
}

const list=rows=>`<ul>${rows.map(text=>`<li>${esc(text)}</li>`).join('')}</ul>`;
export function ruleDialog(ctx,node,check) {
  const isEdge=node.slug==='edge';
  const form=()=>`<div class="advice">Правила для каждого устройства на выбранном сервере.
    <small>Персональные значения сохранятся. При включении замедления расход считается заново. Пауза доступа отключена.</small></div>
    ${isEdge?`<section class="panel-block"><label>Режим на хабе
      <select data-mode>${options([['off','Выключено'],['observe','Наблюдение'],['throttle','Замедление без блокировки']],ctx.mode)}</select></label></section>`:''}
    <section class="panel-block"><h3>Пороги и действия</h3>
      ${hint('Сумма скачанного и отданного. Достаточно любого из условий одной ступени.')}
      ${editor('server',ctx)}</section>`;
  const preview=()=>`<section class="panel-block"><h3>Что изменится</h3>${list(check.changes)}</section>
    ${check.confirmed==null?hint('Наблюдение остановится.'):
      `<section class="panel-block"><h3>Проверка по замерам</h3>
        <p>Наследуют изменения · ${check.count}. Подтверждённые замеры · ${check.confirmed}.</p>
        ${check.predictions.length?list(check.predictions):check.confirmed?'<p>На проверенных устройствах ступень не изменится.</p>':''}
        ${check.confirmed<check.count?hint(!isEdge?'На сервере нет наблюдения.':ctx.mode==='off'?'Наблюдение выключено.':
          'Для остальных устройств нет свежих замеров или они исключены из наблюдения.'):''}
        ${hint('Проверяем абсолютные пороги на момент снимка. История не пересчитывается.')}</section>`}`;
  return `<div class="profile-main">
    <div class="profile-head"><div><h2 id="server-rules-title">Общие лимиты · ${esc(node.slug.toUpperCase())}</h2>
      <div class="profile-statusline">${esc(node.title)} · ${live?'Настройки хаба':'Только на стенде'}</div></div>
      ${button(icon('close'),'close','plain','aria-label="Закрыть"')}</div>
    <div class="profile-body">${check?preview():form()}</div>
    <div class="profile-status error" role="alert" hidden></div>
    <div class="profile-footer"><span></span>${check?button('Вернуться','edit')+button('Сохранить','save','primary'):
      button('Отмена','cancel')+button('Проверить изменения','review','primary')}</div>
    </div><div class="profile-prompt" hidden></div>`;
}
