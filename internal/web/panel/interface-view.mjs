import {live} from './runtime.mjs';
import {bytes,esc,icon,speed} from './today-format.mjs';
import {active,lookup,options} from './user-fields.mjs';
import {normalizeName} from './device-names.mjs';
import {stamp,cmd,note,fact,periods,titleList} from './node-view.mjs';
import {linkState,mode,isArchive,readiness,flowSeries,isLive} from './node-model.mjs';
import {interfaceChart} from './node-charts.mjs';

const yesNo=flag=>flag?'Включён':'Выключен';
const input=(name,title,value,attr='')=>`<label>${title}<input name="${name}" value="${esc(value??'')}" ${attr}></label>`;

export function general({n,i,range}) {
  const state=linkState(n,i), amount=flowSeries(i,n.at,range);
  return `<section class="panel-block"><h3>Состояние</h3>
    ${fact('Режим',mode(i))}${fact('Устройств онлайн',(state.online??'—')+' из '+state.total)}
    ${fact('Последний опрос',stamp(Math.max(i.seenAt||0,state.sample)))}${fact('Последнее рукопожатие',stamp(Math.max(0,...i.peers.map(p=>p.seen||0))))}
    ${titleList(state.issues)}
    <a class="text-action" href="/events?range=all&amp;interface=${i.id}" data-route>Журнал интерфейса ${icon('arrow')}</a></section>
    <section class="panel-block"><h3>Параметры интерфейса</h3>
      ${fact('Тип',i.amnezia?'AmneziaWG':'WireGuard') }${fact('Подсеть',i.subnet||'Не задана')}
      ${fact('UDP-порт',i.port||'Не задан') }${fact('MTU',i.mtu||'Автоматически')}
      ${fact('Адрес в туннеле',i.address||'Нет данных') }${fact('Конфигурация',i.path)}
      ${fact('Публичный ключ',i.keyHint||'Нет данных') }${fact('PSK',yesNo(i.psk))}
      ${fact('SaveConfig',yesNo(i.save))}</section>
    <section class="panel-block"><h3>Трафик</h3>
      ${fact('За выбранный период',bytes(amount.total,true))}${fact('За всё время',i.lifetime==null?'Нет замеров':bytes(i.lifetime,true))}
      ${cmd('График и список пиров '+icon('arrow'),'show-peers','plain')}</section>`;
}

export function connectionDraft(i) {
  return {endpoints:i.endpoints.map(e=>({...e})),dns:i.dns,keepalive:i.keepalive,allowed:i.allowed};
}
export function connection({draft,i}) {
  const {endpoints,dns,allowed,keepalive}=draft;
  return `<form id="interface-form" autocomplete="off">
    <section class="panel-block"><div class="line"><h3>Адреса входа</h3>${cmd('+ Добавить адрес','new-endpoint','plain')}</div>
      ${note('Порт прослушивания на сервере не изменится.')}
      ${endpoints.map((e,k)=>`<div class="entry-fields">
        <div class="line"><label class="check"><input type="radio" name="primary" value="${k}" ${e.primary?'checked':''}>Основной</label>
        ${cmd('Удалить','drop-endpoint','plain danger',`data-index="${k}" ${endpoints.length<2?'disabled':''}`)}</div>
        ${input('label'+k,'Метка',e.label,'maxlength="32"')}
        <div class="address-fields">${input('host'+k,'Доменное имя или IP',e.host,'required maxlength="120" placeholder="vpn.example.invalid"')}
        ${input('port'+k,'Порт',e.port,'type="number" min="1" max="65535" required')}</div></div>`).join('')}
    </section>
    <section class="panel-block"><h3>По умолчанию для клиентов</h3>
      ${input('dns','DNS',dns,'maxlength="120" placeholder="Без DNS"')}
      ${input('keepalive','Keepalive, с',keepalive,'type="number" min="0" max="65535"')}
      <label>AllowedIPs<textarea name="allowed" maxlength="200" rows="2" required>${esc(allowed||'')}</textarea></label>
      ${note('Новые параметры применяются при следующей выдаче профиля. Устройства со своими настройками сохранят их.')}
    </section></form>`;
}

export function maintenance({n,i,plan}) {
  const keep=n.devices.filter(d=>d.interface===i.id);
  const archive=`<section class="panel-block"><h3>${isArchive(i)?'Интерфейс в архиве':'Архивирование'}</h3>
    ${fact('Устройств',keep.length)}${fact('Пиров',i.peers.length)}${fact('Трафик за всё время',bytes(i.lifetime||0,true))}
    ${isArchive(i)?note('История сохранена. Опрос и выдача конфигураций остановлены.')+cmd('Вернуть из архива','restore','primary'):
      note('Туннель и история сохранятся. Панель прекратит опрос и выдачу конфигураций.')+cmd('В архив','archive')}</section>`;
  if (isArchive(i)) return archive;
  if (i.status==='gone') return `${archive}<section class="panel-block"><h3>Интерфейс исчез с сервера</h3>
    ${note('Окончательное удаление затронет пиры, устройства и всю их историю.')}${cmd('Удалить из панели','remove-link','danger')}</section>`;
  const checks=readiness(n,i),ready=checks.every(([ok])=>ok),own=i.mode==='own';
  return `<section class="panel-block"><h3>Режим · ${mode(i)}</h3>
    ${checks.map(([ok,text])=>`<div class="check-item ${ok?'pass':'fail'}">${icon(ok?'check':'problem')}<span>${esc(text)}</span></div>`).join('')}
    ${note('Проверка по снимку. При реальной смене режима хаб дополнительно проверит файл и отсутствие другого менеджера пиров.')}
    <div class="actions">${own?cmd('Показать план сверки','plan','primary')+cmd('Включить наблюдение','observe'):
      cmd('Передать управление панели','manage','primary',ready?'':'disabled')+(!ready?cmd('К пирам','show-peers','plain'):'')}</div>
    </section>
    ${plan?`<section class="panel-block" data-plan><h3>${plan.length?'План сверки':'Расхождений нет'}</h3>
      ${plan.map(({action,device,peer})=>fact({add:'Добавить',update:'Обновить',remove:'Снять'}[action],device?.name||peer.address||'Пир №'+peer.id)).join('')}
      ${fact('Без изменений',plan.untouched??i.peers.length-plan.filter(p=>p.peer).length)}
      ${note(live?'План получен от узла. Перед применением панель повторит сверку.':'Сравнение устройств, привязок, адресов и наличия пиров в файле по снимку.')}
      ${plan.length?cmd(live?'Применить план':'Применить на стенде','apply-plan','primary'):''}</section>`:''}
    ${archive}`;
}

export function obfuscation({i}) {
  const report=i.ok==null?'Сверки ещё не было':i.ok?'Параметры совпадают':'Есть расхождения';
  const field=v=>v==null||v===''?'—':esc(v);
  return `<section class="panel-block"><h3>${report}</h3>
    ${fact('Последняя сверка',stamp(i.checked))}${i.total?fact('Совпало',i.matched+' из '+i.total):''}
    ${note('Параметры из файла сравниваются с работающим интерфейсом. Только просмотр.')}</section>
    <section class="panel-block"><h3>Параметры AmneziaWG</h3>
      <table class="obf-table"><thead><tr><th>Поле</th><th>В файле</th><th>На узле</th></tr></thead><tbody>
      ${Object.entries(i.fields).map(([key,[a,b,diff]])=>`<tr class="${diff?'mismatch':''}"><th scope="row">${esc(key)}${diff?' ≠':''}</th>
        <td>${field(a)}</td><td>${i.checked?field(b):'—'}</td></tr>`).join('')}</tbody></table>
      ${i.fields.I1?.includes('Скрыто')?note('Длинная сигнатура I1 скрыта в локальной копии.'):''}
      ${!i.amnezia?note('В снимке нет признака AmneziaWG. Показана последняя запись.'):''}</section>`;
}

function peerState(n,i,p) {
  if (isArchive(i)) return 'В архиве';
  if (!n.online || !i.active || !p.sample || n.at-p.sample>180) return 'Нет замеров';
  if (isLive(p,n.at)) return 'Онлайн';
  if (!p.seen && !p.ever && !p.first && !p.down && !p.up) return 'Ещё не подключалось';
  return p.seen && n.at-p.seen<=600?'Недавно':'Офлайн';
}
export function peerRows({n,i,filter}) {
  const query=normalizeName(filter.query);
  const rows=i.peers.map(p=>{
    const d=lookup(n.devices,p.device),u=d&&lookup(n.users,d.owner);
    return {p,d,u};
  }).filter(({p,d,u})=>(!filter.free || !d) &&
    (!query || normalizeName([u?.name,d?.name,p.address].join(' ')).includes(query)))
    .sort((a,b)=>(b.p.seen||0)-(a.p.seen||0)||a.p.id-b.p.id);
  return `<div class="line peer-count">Найдено ${rows.length} из ${i.peers.length}
    ${filter.free||query?cmd('Сбросить','clear-peers','plain'):''}</div>`+
    (rows.map(({p,d,u})=>{
      const state=peerState(n,i,p),open=d?'open-unit':'bind';
      const disabled=!d&&isArchive(i);
      return `<button type="button" class="peer" data-cmd="${open}" data-peer="${p.id}" ${disabled?'disabled':''}>
        <span class="peer-line"><b>${esc(d?.name||'Пир без владельца')}</b><span class="${state==='Онлайн'?'health':''}">${state}</span></span>
        <span class="peer-line"><span>${esc(u?.name||'Нет привязки')}</span><span class="peer-ip">${esc(p.address||'Нет адреса')}</span></span>
        <span class="peer-line"><span>Рукопожатие · ${stamp(p.seen)}</span><span>${p.inFile?'В файле':'Нет в файле'}</span></span>
        <span class="peer-line peer-amount"><span>За сутки</span><b>↓ ${bytes(p.down)}</b><b>↑ ${bytes(p.up)}</b>
        ${!d&&!disabled?'<strong>Привязать</strong>':''}${disabled?'':icon('right')}</span></button>`;
    }).join('')||'<p class="panel-empty">Пиры не найдены</p>');
}

export function peers(ctx) {
  const {n,i,peerRange,filter}=ctx;
  const rates=linkState(n,i).rates;
  return `<div class="line"><h3>Трафик</h3>${periods(peerRange,'peer-range')}</div>
    ${interfaceChart(i,n,peerRange)}
    ${rates?note('За минуту · ↓ '+speed(rates.down)+' · ↑ '+speed(rates.up)):''}
    <div class="peer-filter"><input type="search" data-peer-search autocomplete="off" placeholder="Устройство, владелец или адрес" aria-label="Поиск пиров" value="${esc(filter.query)}">
      <label class="check"><input type="checkbox" data-free ${filter.free?'checked':''}>Без владельца</label></div>
    <div class="peer-list">${peerRows(ctx)}</div>`;
}

export function binding({n,bind:p,suggestion}) {
  const users=n.users.filter(u=>u.id!==n.system && active(u,n.at)&&u.used<u.max).sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  return `${cmd(icon('back')+'К пирам','back-peers','plain')}
    <section class="panel-block"><h3>Привязать пир</h3>${fact('Адрес',p.address)}
      ${note('При сверке непривязанный пир могут снять. Привязка сохранит адрес. Приватный ключ не создаётся.')}
      ${users.length?`<label>Владелец<select data-bind-user>${options(users.map(u=>[u.id,u.name]),null)}</select></label>
        ${input('name','Имя устройства','',`maxlength="32" placeholder="${esc(suggestion)}"`)}
        ${cmd(live?'Привязать':'Привязать на стенде','save-bind','primary')}`:note('Нет активных пользователей со свободными местами.')}</section>`;
}
export const contents={general,connection,maintenance,obfuscation,peers};
