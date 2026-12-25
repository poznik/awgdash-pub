import {esc,icon,clock} from './today-format.mjs';
import {button,active,accessLabel,options,hint,iso,lookup,owns,place} from './user-fields.mjs';
import {normalizeName} from './device-names.mjs';
import {presets,inherited,validateClient} from './device-config.mjs';

export const fullTime=t=>t?iso(t).split('-').reverse().join('.')+', '+clock(t,true):'Нет данных';
export const fact=(name,value)=>`<div class="device-fact"><span>${esc(name)}</span><b>${esc(value)}</b></div>`;

export function deviceStatus(ctx) {
  const {data,user,unit:d}=ctx;
  const {link,node}=place(data,d);
  if (ctx.sub==='removed') return 'В корзине';
  if (!link) return 'Архив';
  if (d.status==='disabled') return 'Отключено';
  if (!active(user,data.at)) return 'Нет доступа';
  if (d.local) return 'Черновик';
  if (!link.active) return 'Интерфейс выключен';
  if (!node?.online || !d.sample || data.at-d.sample>180) return 'Нет свежих замеров';
  if (d.seen && data.at-d.seen<=180) return 'Онлайн';
  if (d.seen && data.at-d.seen<=600) return 'Недавно';
  if (!d.seen && !d.firstSeen && !d.allUp && !d.allDown && !d.lastTraffic && !d.up && !d.down) return 'Ещё не подключалось';
  return d.growth>0 && d.growth<2048?'Нет рукопожатия':'Офлайн';
}

export function deviceHead(ctx) {
  const {data,user,unit:d,parent}=ctx;
  const state=deviceStatus(ctx);
  const source={traffic:'К сравнению устройств',limits:'К лимитам пользователя',settings:'К действиям пользователя'};
  return `<div class="unit-head">
    <div class="line">${button(icon('back')+(ctx.fromLimits?'К лимитам сервера':ctx.fromJournal?'К журналу':parent.fromPeer?'К пирам':source[parent.tab]||'К устройствам пользователя'),'unit-back','plain')}
      ${button(icon('close'),'close','plain','aria-label="Закрыть панель"')}</div>
    <div class="unit-who">
      <div><h2 id="profile-name">${esc(d.name)}</h2>
        <div class="profile-statusline"><span class="${state==='Онлайн'?'allowed':state==='Отключено'?'denied':''}">${state}</span>
          <span class="unit-ip">${esc(d.address||'IP не назначен')}</span><span>${esc(place(data,d).label)}</span></div></div>
      ${button(esc(user.name),'unit-owner','plain','title="К устройствам владельца"')}
    </div></div>`;
}

export function settingsView(ctx) {
  const {data,user,unit:d,detail}=ctx;
  const {node,link,label}=place(data,d);
  const base=inherited(data,detail,d);
  const restricted=user.id===data.system?'Служебный профиль':link?.mode!=='own'?'На этом интерфейсе управление профилями недоступно.':'';
  const disabled=restricted?'disabled':'';
  const input=(key,title,attrs='')=>`<label>${title}<input name="${key}" value="${esc(d[key]||'')}" placeholder="${esc(base[key]||'Не задано')}" ${attrs}></label>`;
  return `<form class="panel-block" id="device-settings" autocomplete="off">
    <label>Имя устройства<input name="name" required maxlength="32" value="${esc(d.name)}"></label>
    <label>Тип устройства<select name="preset">${options(Object.entries(presets),d.preset)}</select></label>
    <h4>Индивидуальные параметры</h4>
    ${input('dns','DNS','maxlength="256"')}
    <div class="access-inputs">${input('mtu','MTU','type="number" min="576" max="65535"')}
      ${input('keepalive','Keepalive, с','type="number" min="0" max="65535"')}</div>
    <label>AllowedIPs<textarea name="allowed" rows="2" maxlength="4096" placeholder="${esc(base.allowed||'Укажите подсети')}">${esc(d.allowed||'')}</textarea></label>
    ${hint('Очистите поле, чтобы вернуть настройку интерфейса или выбранного типа устройства.')}
    <details data-section="defaults"><summary>Значения по умолчанию</summary><div class="client-defaults">${defaultsText(base)}</div></details>
    <p class="advice">После изменений скачайте конфигурацию заново и импортируйте её в клиент.</p>
  </form>
  <section class="panel-block"><h3>Сведения об устройстве</h3>
    <div class="device-fact"><span>Владелец</span>${button(esc(user.name),'unit-owner','plain')}</div>
    ${fact('Узел',node?.title||'Архив')}
    <details class="interface-info" data-section="interface"><summary>Интерфейс · ${esc(label)}</summary>
      ${fact('Состояние',!link?'Архив':link.active?'Включён':'Отключён')}
      ${link?fact('Режим',link.mode==='own'?'Управление':'Наблюдение'):''}
      ${fact('Подсеть',link?.subnet||'Нет данных')}
      ${fact('Порт',lookup(detail.defaults||[],d.interface)?.port||'Нет данных')}</details>
    ${fact('Создано',fullTime(d.created))}
    ${fact('Выдач конфигурации',d.issues||0)}
    ${fact('Последняя выдача',d.issued?fullTime(d.issued):'Не выдавалась')}
    ${d.demoIssues?hint('Демо-выдач на стенде · '+d.demoIssues+'. В статистику сервера они не входят.'):''}
  </section>
  <section class="panel-block">
    <h3>Управление устройством</h3>
    ${!active(user,data.at)?hint(accessLabel(user,data.at)+' у владельца. Включение профиля не восстановит подключение.'):''}
    ${restricted?hint(restricted):''}
    <div class="actions">
      ${button(d.status==='disabled'?'Включить':'Отключить','toggle-device','',disabled)}
      ${button('Передать другому','transfer','',disabled)}
      ${button('Перевыпустить ключи','rotate','',disabled)}
      ${button('Удалить','remove-device','danger',disabled)}
    </div>
  </section>`;
}

function defaultsText(base) {
  return ['dns','mtu','keepalive','allowed'].map((key,i)=>fact(['DNS','MTU','Keepalive','AllowedIPs'][i],base[key]||'Не задано')).join('');
}
export function updateDefaults(ctx,form) {
  const base=inherited(ctx.data,ctx.detail,ctx.unit,form.elements.preset.value);
  for (const [key,value] of Object.entries(base)) form.elements[key].placeholder=value || 'Не задано';
  form.querySelector('.client-defaults').innerHTML=defaultsText(base);
}
export function validateSettings(ctx,fields) {
  const {data,user,unit:d,detail}=ctx;
  if (!/^[\p{L}\p{N} ._-]{1,32}$/u.test(fields.name)) return ['name','Допустимы буквы, цифры, пробелы, точка, дефис и подчёркивание. До 32 символов.'];
  if (owns(data,user).some(v=>v!==d && normalizeName(v.name)===normalizeName(fields.name))) {
    return ['name','У владельца уже есть устройство с таким именем.'];
  }
  if (!Object.hasOwn(presets,fields.preset)) return ['preset','Выберите тип устройства.'];
  if (fields.preset==='custom' && !fields.allowed && !inherited(data,detail,d,'custom').allowed) {
    return ['allowed','Для ручной настройки укажите AllowedIPs.'];
  }
  return validateClient(fields);
}
