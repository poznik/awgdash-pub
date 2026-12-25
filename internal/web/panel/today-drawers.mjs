// Краткие сведения и быстрые действия. Все черновики живут в памяти вкладки.
import {live,commit} from './runtime.mjs';
import {periods} from './today-model.mjs';
import {esc, icon, date, clock, speed, bytes, dot, directions, rates, trafficPair} from './today-format.mjs';
import {nodeTitle, state, events, eventInfo, taskRows} from './today-view.mjs';
import {normalizeName as norm, suggestDeviceName} from './device-names.mjs';
import {drafts,localAction} from './user-fields.mjs';

const lookup = (list,id) => list.find(item => item.id===id);
const link = (text,attr,primary=false) => `<button class="act ${primary?'primary':''}" ${attr}>${text}</button>`;
const pair = (label,value) => `<div class="fact"><span>${label}</span><b>${esc(value)}</b></div>`;
const item = (attr,name,desc) => `<button class="today-row" ${attr}><span><b>${esc(name)}</b>
  <small>${esc(desc)}</small></span>${icon('right')}</button>`;
const demoURL = user => `https://example.invalid/u/demo-${user.id}`;
const local = live?'Изменения вступят в силу сразу.':'Только на этом стенде. Перезагрузка страницы отменит изменения.';

// Разделы загружаются в разном порядке и сохраняются до перезагрузки страницы.
const subscribers = new Set();

export function drawers(root,data,current,onChange) {
  const sheet = root.querySelector('dialog');
  const {users,devices,nodes,interfaces} = data;
  const stack = [];
  let view;
  const receive = ({list,item}) => {
    data[list].push(item);
    root.querySelector('[data-action=reset]').hidden=false;
  };
  drafts.forEach(receive);
  subscribers.add(draft => {
    receive(draft);
    onChange?.();
  });
  const announce = text => {sheet.querySelector('[role=status]').textContent=text;};
  const owner = d => lookup(users,d.owner);
  const place = d => {
    const i = lookup(interfaces,d.interface);
    return i ? lookup(nodes,i.node).slug.toUpperCase()+' · '+i.name : 'Архив';
  };
  const parts = d => [owner(d)?.name, d.address, place(d)].filter(Boolean).join(' · ');
  const myGear = user => devices.filter(d=>d.owner===user.id);
  const hasAccess = u => u.status==='active' && (!u.expires || u.expires>data.at);

  function nodeInfo(n) {
    const stamp = n.ts ? date(n.ts)+', '+clock(n.ts,true) : 'Нет данных';
    return `<div class="node-header"><strong>${nodeTitle(n)}</strong>${state(n)}</div>
      ${pair('Последняя связь',stamp)}${pair('Устройств онлайн',n.count ?? '—')}
      <a class="act primary" href="/servers/${encodeURIComponent(n.slug)}">Открыть узел ${icon('arrow')}</a>
      <h3>Проблемы и задачи</h3>${taskRows(data,n.tasks,true)}
      <h3>Последние события</h3>${events(data,data.events.filter(e=>e.node===n.id).slice(0,5))}
      <a class="text-action" href="/events?range=all&amp;node=${n.id}" data-route>Журнал узла ${icon('arrow')}</a>`;
  }
  function details(id) {
    const e = lookup(data.events,id);
    const info = eventInfo(data,e);
    return `<h3>${esc(info.title)}</h3>
      ${pair('Время',date(e.ts)+', '+clock(e.ts,true))}${pair('Объект',info.target)}
      ${pair('Уровень',({info:'Информация',warn:'Предупреждение',crit:'Проблема',forecast:'Прогноз'})[e.severity] || e.severity)}
      ${e.severity==='forecast' ? '<p>Режим наблюдения. Ограничения не применялись.</p>' : ''}
      <div class="controls">
        ${info.device ? link('Устройство','data-device="'+info.device.id+'"') : ''}
        ${info.node ? link('К узлу','data-node="'+info.node.id+'"') : ''}
        ${e.severity==='forecast'?'<a class="act" data-route href="/settings/traffic/observations">Журнал наблюдения</a>':
          `<a class="act" href="/events?range=all&amp;entry=${e.id}" data-route>Весь журнал</a>`}
      </div>`;
  }
  function deviceInfo(d) {
    return `<h3>${esc(d.name)}</h3>${pair('Владелец',owner(d).name)}${pair('Узел и интерфейс',place(d))}
      ${pair('Внутренний IP',d.address || 'Не назначен')}
      ${d.local ? '<p class="note">Устройство добавлено в макете. Пир и конфигурация на сервере не создавались.</p>' :
      directions.map(({key,arrow,label})=>pair(arrow+' '+label+' за 24 часа',bytes(d[key]))).join('')+
      pair('Скорость за минуту',trafficPair(rates(d),speed).join(' · '))}
      ${current?.().rows.some(r=>r.id===d.owner) ? link('Трафик владельца','data-report="'+d.owner+'"') : ''}`;
  }
  function userTraffic(id) {
    const report = current(), user = lookup(report.rows,id);
    const rows = [...user.devices.values()].sort((a,b)=>b.total-a.total);
    return `<h3>${dot(user.color)} ${esc(user.name)}</h3>
      <p class="quiet">${periods[report.period]} · ${date(report.start)} ${clock(report.start)} — ${date(data.at)} ${clock(data.at)}</p>
      ${directions.map(({key,arrow,label})=>pair(arrow+' '+label,bytes(user[key]))).join('')}${pair('Всего',bytes(user.total))}
      ${link('Показать на графике','data-plot="'+user.id+'"',true)}
      <h3>По устройствам</h3>
      ${rows.map(row=>item('data-device="'+row.id+'"',lookup(devices,row.id).name,
        trafficPair(row).join(' · '))).join('') || '<p class="quiet">Нет трафика за период</p>'}`;
  }
  function searchResults(type,query) {
    const q = norm(query);
    if (type==='search') {
      const hits = devices.filter(d=>norm(d.name+' '+parts(d)).includes(q));
      return hits.map(d=>item('data-device="'+d.id+'"',d.name,parts(d))).join('') || 'Устройство не найдено';
    }
    const hits = users.filter(u=>u.id!==data.system && norm(u.name).includes(q));
    return hits.map(u=>item('data-owner="'+u.id+'"',u.name,
      type==='link' ? (u.shared ? 'Есть ссылка на портал' : 'Ссылка не выдавалась') :
        `Устройств ${myGear(u).length} из ${u.max}`)).join('') || 'Пользователь не найден';
  }
  function finder(type,query) {
    const caption = type==='search' ? 'Имя устройства, владелец или внутренний IP' : type==='link' ? 'Имя пользователя' : 'Выберите владельца';
    return `<label class="field">${caption}<input data-find type="search" autocomplete="off" placeholder="Поиск" value="${esc(query)}"></label>
      <div class="results">${searchResults(type,query)}</div>`;
  }
  function access(user) {
    const url = demoURL(user);
    const allowed = hasAccess(user) && user.shared;
    return `<h3>${esc(user.name)}</h3>
      ${allowed ? `<p class="note">Демонстрационная ссылка. Она не открывает рабочий портал.</p>
        <input aria-label="Демонстрационная ссылка" readonly value="${url}">
        <div class="controls">${link(icon('copy')+'Скопировать сообщение','data-copy="message"',true)}
          ${link('Только ссылку','data-copy="url"')}</div>` : '<p>Нет действующей ссылки для этого пользователя.</p>'}
      ${user.local && !user.self && !myGear(user).length ? '<p>Самообслуживание выключено. Первое устройство добавляет администратор.</p>' : ''}
      ${link('Добавить устройство','data-add="'+user.id+'"')}`;
  }
  function newUser() {
    return `<form autocomplete="off">
      <label class="field">Имя<input name="name" required maxlength="100" placeholder="Имя пользователя"></label>
      <label class="field">Заметка<textarea name="note" maxlength="500" rows="2"></textarea></label>
      <label class="field">Количество устройств<input name="max" required type="number" min="1" max="1000" value="5"></label>
      <label class="field">Окончание доступа<input name="expires" type="date" min="${new Date(data.midnight*1000).toISOString().slice(0,10)}"></label>
      <label><input type="checkbox" name="self"> Разрешить самообслуживание</label>
      <p class="note">${local}</p>
      <button class="act primary">Создать и выдать ссылку</button>
    </form>`;
  }
  function newDevice(user) {
    const owned = myGear(user);
    const allowed = user.allowed.split(',').filter(Boolean).map(Number);
    const choices = interfaces.filter(i=>i.mode==='own' && i.active && i.status==='ok' &&
      lookup(nodes,i.node).online && (!allowed.length || allowed.includes(i.id)));
    const header = `<h3>${esc(user.name)}</h3><p>Свободно мест — ${Math.max(0,user.max-owned.length)} из ${user.max}</p>`;
    if (!hasAccess(user)) return header+'<p>Доступ пользователя выключен или истёк.</p>';
    if (owned.length>=user.max) return header+'<p>Лимит устройств исчерпан.</p>';
    if (!choices.length) return header+'<p>Нет доступных управляемых интерфейсов.</p>';
    view.suggestion ??= suggestDeviceName(owned);
    return header+`<form autocomplete="off">
      <div class="field">
        <label for="device-name">Имя устройства</label>
        <div class="name-picker">
          <input id="device-name" name="name" maxlength="32" placeholder="${esc(view.suggestion)}" aria-describedby="name-hint">
          <button type="button" class="small-action" data-suggest title="Предложить другое имя" aria-label="Предложить другое имя">${icon('refresh')}</button>
        </div>
        <small id="name-hint">Оставьте поле пустым, чтобы использовать предложенное имя.</small>
      </div>
      <label class="field">Сервер и интерфейс<select name="interface">${choices.map(i=>
        `<option value="${i.id}">${esc(place({interface:i.id}))} · ${esc(i.subnet)}</option>`).join('')}</select></label>
      <label class="field">Тип устройства<select name="preset"><option value="phone">Телефон или ноутбук</option><option value="router">Роутер</option></select></label>
      <details><summary>Дополнительно</summary>
        <label class="field">DNS<input name="dns" placeholder="Как на интерфейсе"></label>
        <label class="field">MTU<input name="mtu" type="number" min="576" max="65535" placeholder="Как на интерфейсе"></label>
        <label class="field">Keepalive, с<input name="keepalive" type="number" min="0" max="65535"></label>
        <label class="field">AllowedIPs<input name="allowed" placeholder="По типу устройства"></label>
      </details>
      <p class="note">${local}</p><button class="act primary">Создать устройство</button></form>`;
  }

  function render() {
    const {type,id,query} = view;
    const titles = {node:'Обзор узла',event:'Событие',device:'Устройство',traffic:'Трафик пользователя',
      search:'Найти устройство',link:'Поделиться доступом','add-user':'Создать пользователя',
      'add-device':'Добавить устройство',access:'Доступ',new:'Добавить устройство',interface:'Интерфейс'};
    let html;
    switch (type) {
      case 'node': html = nodeInfo(lookup(nodes,id)); break;
      case 'event': html = details(id); break;
      case 'device': html = deviceInfo(lookup(devices,id)); break;
      case 'traffic': html = userTraffic(id); break;
      case 'interface': {
        const i=lookup(interfaces,id);
        html = `<h3>${esc(i.name)}</h3>${pair('Узел',lookup(nodes,i.node).title)}${pair('Онлайн',i.online)}
          ${pair('Последняя активность',i.seen ? date(i.seen)+', '+clock(i.seen,true) : 'Нет данных')}
          ${taskRows(data,data.tasks.filter(t=>t.link===i.id).map(t=>({...t,link:null})),true)}`;
        break;
      }
      case 'access': html = access(lookup(users,id)); break;
      case 'add-user': html = newUser(); break;
      case 'new': html = newDevice(lookup(users,id)); break;
      default: html = finder(type,query);
    }
    sheet.innerHTML = `<div class="sheet-top">
      ${stack.length ? '<button class="small-action" data-back aria-label="Назад">'+icon('back')+'</button>' : ''}
      <h2 id="sheet-heading">${titles[type]}</h2>
      <button class="small-action" data-close aria-label="Закрыть">${icon('close')}</button></div>
      <div class="sheet-body">${html}<div role="status"></div></div>`;
    if (!sheet.open) sheet.showModal();
    const target = view.focus && sheet.querySelector(view.focus);
    (target || sheet.querySelector('input:not([readonly])') || sheet.querySelector('[data-close]')).focus({preventScroll:true});
    sheet.querySelector('.sheet-body').scrollTop = view.scroll || 0;
  }
  function open(type,id) {
    if (live && type==='access') {location.assign('/users/'+id+'#access');return;}
    if (live && type==='device') {location.assign('/devices/'+id+'#config');return;}
    if (type==='reset') { location.reload(); return; }
    if (sheet.open) {
      view.scroll = sheet.querySelector('.sheet-body').scrollTop;
      const active = document.activeElement;
      if (active?.dataset) {
        const [key] = Object.keys(active.dataset);
        if (key && /^\d+$/.test(active.dataset[key])) view.focus = `[data-${key}="${active.dataset[key]}"]`;
      }
      stack.push(view);
    } else stack.length=0;
    view = {type,id,query:''};
    render();
  }
  function created(type,list,item) {
    const draft = {list,item};
    drafts.push(draft);
    if (list==='users') localAction('user.create',item.id);
    else localAction('device.create',item.owner,item.id);
    for (const update of subscribers) update(draft);
    view = {type,id:item.id};
    render();
  }
  sheet.addEventListener('input',e=>{
    if (e.target.id==='device-name') {
      sheet.querySelector('[data-suggest]').disabled = !!e.target.value.trim();
      announce('');
    }
    if (e.target.matches('[data-find]')) {
      view.query=e.target.value;
      sheet.querySelector('.results').innerHTML=searchResults(view.type,view.query);
    }
  });
  sheet.addEventListener('submit',e=>{
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.target));
    const name = fields.name.trim();
    if (view.type==='add-user') {
      if (!name) return announce('Введите имя.');
      const existing = users.find(u=>norm(u.name)===norm(name));
      if (existing) {
        announce('Такое имя уже есть. ');
        sheet.querySelector('[role=status]').insertAdjacentHTML('beforeend',link('Открыть запись','data-existing="'+existing.id+'"'));
        return;
      }
      if (live) return commit('/users/new',{name,note:fields.note,self_service:fields.self,
        expires_at:fields.expires,max_devices:fields.max},announce,result=>result.path+'#access');
      const user = {id:-1-drafts.length,local:true,name,max:Number(fields.max),status:'active',self:!!fields.self,
        note:fields.note,expires:fields.expires ? Date.parse(fields.expires+'T23:59:59+00:00')/1000 : null,
        shared:true,allowed:''};
      created('access','users',user);
    } else if (view.type==='new') {
      const label = name || view.suggestion;
      if (!label) return announce('Все предложенные имена заняты. Введите своё имя.');
      if (myGear(lookup(users,view.id)).some(d=>norm(d.name)===norm(label))) return announce('У этого пользователя уже есть такое устройство.');
      if (live) return commit('/users/'+view.id+'/devices/new',{name:label,interface_id:fields.interface,
        dns:fields.dns,preset:fields.preset,allowed_ips:fields.allowed,mtu:fields.mtu,keepalive:fields.keepalive},announce,result=>result.path);
      const d = {...fields,id:-1-drafts.length,local:true,name:label,owner:view.id,interface:Number(fields.interface)};
      d.host=lookup(interfaces,d.interface)?.node;
      created('device','devices',d);
    }
  });
  sheet.addEventListener('click', async e=>{
    if (e.target===sheet && e.clientX<sheet.getBoundingClientRect().left) { sheet.close(); return; }
    const button=e.target.closest('button');
    if (!button) return;
    const attr=button.dataset;
    if ('close' in attr) sheet.close();
    if ('back' in attr) { view=stack.pop(); render(); }
    if ('suggest' in attr) {
      const input = sheet.querySelector('#device-name');
      view.suggestion = suggestDeviceName(myGear(lookup(users,view.id)),view.suggestion);
      input.value = '';
      input.placeholder = view.suggestion;
      input.focus();
      announce('');
    }
    if (attr.owner) open(view.type==='link'?'access':'new',+attr.owner);
    if (attr.add) open('new',+attr.add);
    if (attr.existing) open('access',+attr.existing);
    for (const key of ['device','event','node','interface','report']) {
      if (attr[key]) open(key==='report'?'traffic':key,+attr[key]);
    }
    if (attr.plot) {
      sheet.close();
      const row=root.querySelector(`[data-user="${attr.plot}"]`);
      if (row.getAttribute('aria-pressed')!=='true') row.click();
      root.querySelector('.flow').scrollIntoView({block:'start'});
    }
    if (attr.copy) {
      const url=demoURL(lookup(users,view.id));
      const text = attr.copy==='url' ? url : 'Демо. Откройте портал, выберите устройство и сохраните конфигурацию. '+url;
      try { await navigator.clipboard.writeText(text); announce('Скопировано'); }
      catch { sheet.querySelector('[readonly]').select(); announce('Выделена демонстрационная ссылка. Скопируйте её вручную.'); }
    }
  });
  return {open};
}
