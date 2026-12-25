import {esc,icon,bytes,clock,date} from './today-format.mjs';
import {normalizeName} from './device-names.mjs';
import {active,available,button,empty,hint,options,owns,place} from './user-fields.mjs';
import {exclusion} from './user-limits.mjs';
import {isUnlimited} from './limit-policy.mjs';

const typeName = {phone:'Телефон или ноутбук',router:'Роутер',custom:'Особый профиль'};
export function issueReason(data,d) {
  if (!place(data,d).link) return 'Интерфейс в архиве';
  if (!d.canIssue && !d.local) return 'Нет приватного ключа для выдачи';
  return '';
}
export function connection(data,user,d) {
  if (!place(data,d).link) return 'Архив';
  if (d.status==='disabled') return 'Отключено';
  if (!active(user,data.at)) return 'Нет доступа';
  if (d.local) return 'Черновик';
  if (!d.seen) return d.firstSeen||d.lastTraffic||d.allDown||d.allUp||d.down||d.up?'Офлайн':'Не подключалось';
  return data.at-d.seen<=180?'Онлайн':data.at-d.seen<=600?'Недавно':'Офлайн';
}
function card(ctx,d) {
  const {user,data,detail}=ctx;
  const loc=place(data,d),state=connection(data,user,d);
  const issue=issueReason(data,d);
  const managed=loc.link?.mode==='own';
  const restricted=!managed?'Изменения недоступны на этом интерфейсе':user.id===data.system?'Служебный профиль':'';
  const disabled=restricted?'disabled':'';
  const off=d.status==='disabled';
  const why=exclusion(data,detail,user,d);
  const watching=!why && detail.policy.Mode!=='off';
  const unlimited=isUnlimited(data,user,detail.policy);
  const open=ctx.expanded===d.id;
  const label=typeName[d.preset]||'Устройство';
  const last=Math.max(d.seen||0,d.lastTraffic||0,d.firstSeen||0);
  const unavailable=issue?'disabled title="'+esc(issue)+'"':'';
  const own=detail.policy.Device[d.id] && Object.keys(detail.policy.Device[d.id]).length;
  return `<article class="gear-card" data-gear="${d.id}">
    <button type="button" class="gear-main" data-do="open-device">
      <span class="gear-icon">${icon(d.preset==='router'?'router':'device')}</span>
      <span class="gear-title"><b>${esc(d.name)}</b><small>${label}</small></span>
      <span class="gear-state ${state==='Онлайн'?'is-live':''}">${state}<small>${last?date(last)+', '+clock(last,true):''}</small></span>
    </button>
    <div class="gear-info"><span>${esc(loc.label)}</span>
      <span class="gear-address">${esc(d.address || 'IP не назначен')}</span>
      <span title="${esc(why||'Правила трафика')}" class="gear-limit ${watching?'watch':''}">${unlimited?'Безлимит':watching?(own?'Свои правила':detail.policy.Mode==='throttle'?'Общие лимиты':'Наблюдение'):'Вне наблюдения'}</span></div>
    <div class="gear-bottom">
      <div class="gear-traffic" title="За последние 24 часа"><small>За сутки</small><span>↓ ${bytes(d.down||0)}</span><span>↑ ${bytes(d.up||0)}</span></div>
      <div class="gear-tools">
        ${button(icon('qr'),'qr','plain','aria-label="Показать QR-код" '+unavailable)}
        ${button(icon('download'),'download','plain','aria-label="Скачать конфигурацию" '+unavailable)}
        ${button(icon('more'),'more','plain',`aria-label="Дополнительные действия" aria-expanded="${open}"`)}
      </div>
    </div>
    ${issue?hint(issue):''}
    ${open?`<div class="gear-menu">
      ${button('Трафик устройства','device-chart','plain')}
      ${button(off?'Включить':'Отключить','toggle-device','plain',disabled)}
      ${button('Передать','transfer','plain',disabled)}
      ${button('Перевыпустить ключи','rotate','plain',disabled)}
      ${button('Удалить','remove-device','plain danger',disabled)}
      ${button('Настройки устройства','settings-device','plain')}
      ${restricted?hint(restricted):''}
      ${why?hint('Лимиты · '+why):''}
    </div>`:''}
  </article>`;
}

export function deviceRows(ctx) {
  const {data,user,deviceFilter:f}=ctx;
  const q=normalizeName(f.query);
  const items=owns(data,user).filter(d=>
    (!f.node || place(data,d).node?.id===+f.node) && (!q || normalizeName(d.name).includes(q) || d.address?.includes(q)));
  if (!items.length) return empty('Устройства не найдены')+button('Сбросить фильтры','clear-devices','plain');
  const alpha=(a,b)=>a.name.localeCompare(b.name,'ru',{numeric:true});
  const recent=(a,b)=>(b.seen||0)-(a.seen||0)||alpha(a,b);
  const sum=d=>(d.down||0)+(d.up||0);
  if (f.order!=='nodes') return items.sort(f.order==='traffic'?(a,b)=>sum(b)-sum(a)||recent(a,b):recent).map(d=>card(ctx,d)).join('');
  return [...data.nodes,null].map(n=>{
    const list=items.filter(d=>place(data,d).node?.id===n?.id);
    if (!list.length) return '';
    return `<div class="gear-group">${n?`<svg class="flag" aria-hidden="true"><use href="/icons.svg#flag-${esc(['ru','nl','fi'].includes(n.flag)?n.flag:'server')}"/></svg>`:''}
      ${esc(n?.title||'Архив')} <span>${list.length}</span></div>${list.sort(recent).map(d=>card(ctx,d)).join('')}`;
  }).join('');
}

export function devices(ctx) {
  const {data,user,deviceFilter:f}=ctx;
  const gear=owns(data,user),online=gear.filter(d=>connection(data,user,d)==='Онлайн').length;
  const allowed=user.allowed.split(',').filter(Boolean).map(Number);
  const reason=!active(user,data.at)?'Доступ пользователя закрыт':gear.length>=user.max?'Нет свободных мест':
    !available(data).some(i=>!allowed.length || allowed.includes(i.id))?'Нет доступных управляемых интерфейсов':'';
  const add=button(icon('add-device')+(gear.length?'Добавить устройство':'Добавить первое устройство'),
    'add-device','primary',reason?'disabled':'');
  return `<div class="line gear-intro"><b>${gear.length?`Онлайн ${online} из ${gear.length}`:'Пока нет устройств'}</b>${add}</div>
    ${reason?`<div class="advice">${reason} ${button('Условия доступа','to-access','plain')}</div>`:''}
    ${gear.length?`<div class="gear-filters">
      <label class="gear-search">${icon('search')}<input type="search" autocomplete="off" placeholder="Имя или IP" value="${esc(f.query)}" data-filter="query" aria-label="Найти устройство по имени или IP"></label>
      <select data-filter="node" aria-label="Узел">${options([['','Все узлы'],...data.nodes.map(n=>[n.id,n.title])],f.node)}</select>
      <select data-filter="order" aria-label="Порядок устройств">${options([['nodes','По узлам'],['recent','По активности'],['traffic','По трафику']],f.order)}</select>
    </div><div class="gear-list">${deviceRows(ctx)}</div>`:''}`;
}
