import {hour,day} from './today-model.mjs';
import {active,lookup} from './user-fields.mjs';
import {validateClient} from './device-config.mjs';

export const ranges={hour:'Час',day:'Сутки',week:'Неделя',month:'Месяц'};
export const tabs={general:'Общее',connection:'Подключение',maintenance:'Обслуживание',obfuscation:'Обфускация',peers:'Пиры'};
export const midnight=t=>Math.floor(t/day)*day;
export const startAt=(at,range)=>({hour:at-hour,day:at-day,week:midnight(at)-6*day,month:midnight(at)-29*day})[range];
export const isLive=(p,at)=>!!p.seen && at-p.seen<=180;
export const isArchive=i=>i.status==='archived';
export const mode=i=>i.mode==='own'?'Управление':'Наблюдение';

// В HTML одного узла нет истории и настроек других узлов.
export function nodeData(data,park,id) {
  const {at}=data, server=lookup(park.nodes,id), summary=lookup(data.nodes,id);
  const metrics=park.metrics.filter(m=>m[0]===id).map(m=>m.slice(1));
  const links=park.links.filter(i=>i.node===id).map(i=>{
    const peers=park.peers.filter(p=>p.link===i.id);
    const endpoints=i.endpoints.map((e,k)=>({...e,label:e.label||'',host:e.host||server.slug+'-'+(k+1)+'.example.invalid'}));
    const flow=rows=>rows.filter(r=>r[0]===i.id).map(r=>r.slice(1));
    return {...i,endpoints,peers,recent:flow(park.recent),hours:flow(park.hours)};
  });
  const devices=data.devices.filter(d=>links.some(i=>i.id===d.interface)).map(({id,owner,name,status,interface:link,address})=>
    ({id,owner,name,status,interface:link,address}));
  const users=data.users.map(({id,name,status,expires,max})=>({id,name,status,expires,max,
    used:data.devices.filter(d=>d.owner===id).length}));
  const n={...server,at,links,metrics,users,devices,system:data.system,thresholds:data.thresholds,
    online:!!summary?.online,issues:summary?.tasks||[],ts:metrics.at(-1)?.[0]};
  // Положение карточек не зависит от периода и изменения скорости.
  const rank=i=>({critical:4,sand:2}[linkState(n,i).tone]||0)+Number(i.mode==='own');
  links.sort((a,b)=>rank(b)-rank(a)||b.peers.length-a.peers.length||a.id-b.id);
  return n;
}

export function timeline(n,range) {
  const start=startAt(n.at,range), end=n.at;
  const step=range==='week'||range==='month'?hour:60;
  let points=n.metrics.filter(m=>m[0]>=start && m[0]<=end);
  // Старые метрики хранятся раз в час. Оставляем один реальный замер и за каждый свежий час.
  if (step===hour) {
    const last=points.at(-1);
    points=points.filter((m,k,list)=>!k||Math.floor(m[0]/hour)!==Math.floor(list[k-1][0]/hour));
    if (last && last!==points.at(-1)) points.push(last);
  }
  return {start,end,step,points};
}

export function flowSeries(i,at,range) {
  const start=startAt(at,range);
  const short=range==='hour'||range==='day';
  const step=range==='hour'?60:range==='day'?hour:day;
  const slot=t=>step===day?midnight(t):Math.floor(t/step)*step;
  const cut=Math.floor(at/hour)*hour-hour;
  const bars=new Map();
  for(let t=slot(start);t<=at;t+=step) bars.set(t,{from:Math.max(start,t),down:0,up:0});
  let down=0,up=0;
  function add([t,d,u]) {
    const b=bars.get(slot(t));
    if (!b || t>at) return;
    b.down+=d;b.up+=u;down+=d;up+=u;
  }
  // Сутки уже обрезаны в SQL до точного момента. У первого неполного часа метка начала часа.
  if (!short) for (const row of i.hours) if (row[0]>=start && row[0]<cut) add(row);
  for (const row of i.recent) if (short?(range==='day'||row[0]>=start):row[0]>=cut) add(row);
  return {bars:[...bars.values()],down,up,total:down+up};
}

export function linkState(n,i) {
  const archived=isArchive(i), gone=i.status==='gone';
  const sample=Math.max(0,...i.peers.map(p=>p.sample||0));
  const issues=n.issues.filter(t=>t.link===i.id && (!t.title.includes('без владельца')||i.peers.some(p=>!p.device)));
  const add=(title,reason)=>{if (!issues.some(t=>t.title===title)) issues.push({title,reason,critical:true});};
  if (!archived) {
    if (!n.online) add('Нет связи с узлом','Состояние интерфейса не подтверждено.');
    if (gone) add('Интерфейс исчез','На сервере нет файла конфигурации.');
    else if (!i.active) add('Интерфейс выключен','Туннель недоступен для подключений.');
    if (i.ok===0) add('Различаются параметры','Проверьте обфускацию.');
  }
  const current=n.online && !n.retired && !archived && !gone && i.active;
  const fresh=current && sample && n.at-sample<=180;
  if (current && i.peers.length && !fresh) issues.push({title:'Опрос задерживается',reason:'Нет свежих замеров пиров.'});
  const devices=n.devices.filter(d=>d.interface===i.id);
  const online=devices.filter(d=>i.peers.some(p=>p.device===d.id && isLive(p,n.at))).length;
  const sum=key=>i.peers.reduce((total,p)=>total+p[key],0);
  const label=archived?'В архиве':gone?'Исчез':!n.online?'Нет связи':!i.active?'Выключен':'Работает';
  return {label,issues,sample,total:devices.length,online:current?(fresh||!devices.length?online:null):null,
    tone:archived?'':issues.some(t=>t.critical)?'critical':issues.length?'sand':'',
    rates:fresh && n.at-sample<=60?{down:sum('lastDown')/60,up:sum('lastUp')/60}:null};
}

function validHost(host) {
  if (!host || host.length>120 || /[\s/@#?\\]/.test(host)) return false;
  if (host.includes(':') || /^[\d.]+$/.test(host)) return !host.includes(',') && !validateClient({dns:host});
  return host.split('.').every(v=>/^[\p{L}\d](?:[\p{L}\d-]{0,61}[\p{L}\d])?$/u.test(v));
}
export function checkConnection(draft) {
  const seen=new Set();
  if (!draft.endpoints.some(e=>e.primary)) return ['primary','Выберите основной адрес.'];
  for (const [k,e] of draft.endpoints.entries()) {
    if (!validHost(e.host)) return ['host'+k,'Укажите доменное имя или IP без протокола и порта.'];
    if (!Number.isInteger(e.port)||e.port<1||e.port>65535) return ['port'+k,'Укажите UDP-порт от 1 до 65535.'];
    const key=e.host.toLowerCase()+'|'+e.port;
    if (seen.has(key)) return ['host'+k,'Адрес с таким портом уже есть.'];
    seen.add(key);
  }
  if (!draft.allowed) return ['allowed','Укажите хотя бы одну сеть AllowedIPs.'];
  return validateClient(draft);
}

export function readiness(n,i) {
  const free=i.peers.filter(p=>!p.device).length;
  return [[n.online && i.active && i.status==='ok','Узел на связи, интерфейс работает'],
    [!i.save,'SaveConfig выключен'],[!!i.ok,'Параметры обфускации совпадают'],
    [free===0,free?'Пиров без владельца — '+free:'Все пиры привязаны к устройствам']];
}

// Локальное сравнение по безопасным признакам снимка. Ключи и PSK не передаются.
export function reconcile(n,i) {
  const desired=n.devices.filter(d=>d.interface===i.id && d.status!=='disabled' && active(lookup(n.users,d.owner),n.at));
  const changes=[];
  for (const peer of i.peers) {
    const device=lookup(desired,peer.device);
    if (!device) changes.push({action:'remove',peer});
    else if (!peer.inFile || !peer.sameKey || (device.address && peer.address!==device.address+'/32'))
      changes.push({action:'update',peer,device});
  }
  for (const device of desired) {
    if (!i.peers.some(p=>p.device===device.id)) changes.push({action:'add',device});
  }
  return changes;
}

export function applyPlan(i,changes) {
  for (const {action,device,peer} of changes) {
    if (action==='remove') {i.peers.splice(i.peers.indexOf(peer),1);continue;}
    const values={inFile:true,sameKey:true,device:device.id,address:device.address?device.address+'/32':peer?.address||''};
    if (peer) Object.assign(peer,values);
    else i.peers.push({...values,id:-device.id,down:0,up:0,lastDown:0,lastUp:0});
  }
}
