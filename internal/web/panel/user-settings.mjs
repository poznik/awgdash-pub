import {live} from './runtime.mjs';
import {esc,icon} from './today-format.mjs';
import {normalizeName} from './device-names.mjs';
import {active,accessLabel,available,back,button,checked,empty,hint,iso,lookup,options,owns,stamp,userChoices} from './user-fields.mjs';
import {conflict} from './user-limits.mjs';
import {actionLabels} from './journal-labels.mjs';

export function demoLink(user) {
  if (live) return user.portalURL||"";
  return `https://example.invalid/u/demo-${user.id}${user.revision?'-'+user.revision:''}`;
}
export function message(user) {
  const steps=user.self?'Откройте портал, нажмите «Добавить устройство», укажите имя и импортируйте профиль по QR-коду или из файла.':
    'Откройте портал, выберите своё устройство и импортируйте профиль по QR-коду или из файла. Если устройства нет, обратитесь к администратору.';
  return (live?'':'Демонстрация awgdash. ')+steps+' '+demoLink(user);
}
export function access(ctx) {
  const {user:u,data}=ctx;
  const usable=active(u,data.at), link=u.shared && usable;
  const allowed=u.allowed.split(',').filter(Boolean).map(Number);
  const servers=available(data);
  const extra=allowed.filter(id=>!servers.some(i=>i.id===id));
  const limit=owns(data,u).length;
  return `<div class="access-stats">
    <div>Статус<b>${accessLabel(u,data.at)}</b></div>
    <div>Срок<b>${u.expires?iso(u.expires).split('-').reverse().join('.'):'Бессрочно'}</b></div>
    <div>Самообслуживание<b>${u.self?'Разрешено':'Выключено'}</b></div></div>
    <section class="panel-block"><div class="line"><h3>Личная ссылка</h3>
      ${link?button(ctx.reveal?'Скрыть':'Показать ссылку','reveal','plain'):''}</div>
      ${link?`<div data-link-preview${ctx.reveal?'':' hidden'}>
        <input type="text" readonly aria-label="${live?'Личная ссылка':'Демонстрационная ссылка'}" value="${esc(demoLink(u))}">
        <h4>Сообщение пользователю</h4><p class="message">${esc(message(u))}</p>
        <div class="actions">${button(icon('copy')+'Скопировать сообщение','copy-message','primary')}
          ${button('Только ссылку','copy-link')}</div></div>
        ${hint(live?'Ссылка даёт доступ к конфигурациям. Передайте её только владельцу.':'Ссылка демонстрационная. Сообщение отправляет администратор.')}`:
        hint(!usable?'Доступ закрыт. Ссылка временно недоступна.':'Пользователю ещё не выдавали ссылку.')}
      ${button(u.shared?'Перевыпустить ссылку':'Выдать ссылку','rotate-link','plain',usable?'':'disabled')}
    </section>
    <section class="panel-block"><h3>Условия доступа</h3>
      <form id="access-form" autocomplete="off">
        <div class="access-inputs">
          <label>Окончание доступа<input name="expires" type="date" value="${u.expires?iso(u.expires):''}"></label>
          <label>Число устройств<input name="max" type="number" required min="${Math.max(1,limit)}" max="1000" value="${u.max}"></label>
        </div>
        <label class="check"><input name="self" type="checkbox"${checked(u.self)}>Разрешить самообслуживание</label>
        <div><h4>Серверы в портале</h4>
          <p class="server-hint">${allowed.length?'Доступны только выбранные серверы':'Все доступные серверы'}</p></div>
        ${servers.map(i=>`<label class="check server-choice"><input type="checkbox" name="allowed" value="${i.id}"${checked(allowed.includes(i.id))}>
          ${esc(lookup(data.nodes,i.node).title)}<small>${esc(i.name)}</small></label>`).join('')}
        ${extra.map(id=>`<label class="check server-choice"><input type="checkbox" name="allowed" value="${id}" checked>
          ${esc(data.interfaces.find(i=>i.id===id)?.name||'Интерфейс №'+id)}<small>Сейчас недоступен</small></label>`).join('')}
        ${hint('Оставьте список пустым, чтобы разрешить все доступные серверы.')}
      </form>
    </section>
    <div class="panel-block">${button(u.status==='disabled'?'Включить пользователя':'Отключить пользователя','toggle-user',u.status==='disabled'?'':'danger')}</div>`;
}

export function auditRows({data,user},records,links=false) {
  return records.map(a=>{
    const device=lookup(data.devices,a.device);
    const label=esc(device?.name||'Устройство №'+a.device);
    const target=links && device?.owner===user.id
      ? button(label,'journal-device','plain',`data-id="${device.id}"`) : label;
    return `<div class="audit-row"><span>${esc(actionLabels[a.action]||'Другое действие')}
      ${links&&a.device?`<small>${target}</small>`:''}</span>
      <small>${a.local?'Макет · ':''}${stamp(a.ts)}</small></div>`;
  }).join('') || empty('Действий пока нет');
}
export function settings({data,user,detail}) {
  const log=detail.log.filter(a=>a.owner===user.id);
  const system=user.id===data.system;
  return `<section class="panel-block"><h3>Данные пользователя</h3>
    <form id="settings-form" autocomplete="off">
      <label>Имя<input name="name" maxlength="100" required value="${esc(user.name)}"></label>
      <label>Заметка<textarea name="note" rows="3" maxlength="500">${esc(user.note||'')}</textarea></label>
    </form>
    ${button('Срок и число устройств → Доступ','to-access','plain')}</section>
    <section class="panel-block"><div class="line"><h3>Последние действия</h3>
      ${button('Весь журнал','all-log','plain')}</div>
      ${auditRows({data,user},log.slice(0,5),true)}</section>
    <section class="panel-block"><h3>Управление записью</h3>
      ${system?hint('Служебную запись нельзя объединить или удалить.'):`<div class="actions">
        ${button('Объединить с другим пользователем','merge')+button('Удалить пользователя','delete-user','danger')}</div>`}
    </section>`;
}

export function planMove(data,detail,from,to,devices) {
  const existing=owns(data,to);
  const used=new Set(existing.map(d=>normalizeName(d.name)));
  const allowed=to.allowed.split(',').filter(Boolean).map(Number);
  const list=devices.slice().sort((a,b)=>a.id-b.id).map(d=>{
    let name=d.name;
    for (let n=2;used.has(normalizeName(name));n++) {
      const end=' '+n;
      name=Array.from(d.name).slice(0,32-end.length).join('')+end;
    }
    used.add(normalizeName(name));
    return {d,name,foreign:!!allowed.length&&!allowed.includes(d.interface)};
  });
  return {from,to,list,needed:list.length+existing.length,error:devices.map(d=>conflict(detail.policy,to,d)).find(Boolean)};
}

export function moveView(ctx) {
  const {data,detail,user,device,target,sub}=ctx;
  const merge=sub==='merge', gear=merge?owns(data,user):[device];
  const choices=userChoices(data,user);
  const to=lookup(choices,target);
  const plan=ctx.plan=to && planMove(data,detail,user,to,gear);
  const title=merge?'Объединить пользователей':'Передать устройство';
  return `${back(merge||ctx.unit?'К настройкам':'К устройствам пользователя')}
    <div class="panel-block"><h3>${title}</h3>
      <label>Получатель<select data-recipient>${options([['','Выберите пользователя'],...choices.map(u=>[u.id,u.name])],target)}</select></label>
      ${plan?`<div class="advice">${esc(to.name)} · ${accessLabel(to,data.at)}
        <small>После переноса занято ${plan.needed} из ${to.max} мест. ${active(to,data.at)?'Будут действовать правила получателя.':'Устройства не смогут подключиться.'}</small></div>
        <h4>К переносу · ${gear.length}</h4>
        ${plan.list.map(({d,name,foreign})=>`<div class="audit-row"><span>${esc(d.name)}
          ${name!==d.name?' → '+esc(name):''}${foreign?'<small>Сервер недоступен в портале получателя</small>':''}</span></div>`).join('')}
        ${plan.needed>to.max?`<label class="check"><input type="checkbox" data-raise>Увеличить число мест до ${plan.needed}</label>`:''}
        ${merge?`<label class="check"><input type="checkbox" data-retire>Отправить опустевшую запись в корзину</label>
          ${hint('Ранее удалённые устройства остаются у прежнего владельца.')}`:''}
        ${plan.error?hint(plan.error):''}
        ${button(merge?'Объединить':'Передать','apply-move','primary',plan.error?'disabled':'')}`:''}
    </div>`;
}
