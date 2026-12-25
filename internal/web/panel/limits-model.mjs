import {live} from './runtime.mjs';
import {active,lookup} from './user-fields.mjs';
import {isUnlimited,serverRules} from './limit-policy.mjs';
import {validate,prediction,groups,names,display,exclusion} from './user-limits.mjs';
import {normalizeName} from './device-names.mjs';

export const limitTypes={short:'Короткое превышение',long:'Суточное превышение',pause:'Пауза доступа'};
export const states={set:'Установлен',removed:'Снят'};
export const limitPageSize=15;
export const periods={day:'Сутки',week:'Неделя',month:'Месяц',all:'Всё время'};

export function limitDirectory(snapshot,interfaces,details) {
  const {system}=snapshot;
  const byId=new Map(details.map(d=>[d.id,d]));
  const users=snapshot.users.filter(u=>u.id!==system).map(({id,name,status,expires})=>({id,name,status,expires}));
  const devices=snapshot.devices.filter(d=>lookup(users,d.owner) && lookup(interfaces,d.interface)).map(d=>{
    const {id,name,address,owner,status}=d;
    return {id,name,address,owner,status,interface:d.interface,host:lookup(interfaces,d.interface).node,
      bound:byId.get(id)?.bound,local:d.local};
  });
  return {users,devices};
}

export function limitsData(snapshot,panel) {
  if (!snapshot || !panel?.policy) return null;
  const {at,system}=snapshot;
  const nodes=snapshot.nodes.map(({id,title,slug,flag,hub})=>({id,title,slug,flag,hub}));
  const interfaces=snapshot.interfaces.filter(i=>i.mode==='own').map(({id,node,name,mode})=>({id,node,name,mode}));
  const {users,devices}=limitDirectory(snapshot,interfaces,panel.devices);
  const {policy,exempt}=panel;
  const observations=panel.observations.filter(o=>o.current && o.scope==='device')
    .map(({id,owner,scope,current,quality,ts,usage})=>({id,owner,scope,current,quality,ts,usage}));
  const history=(panel.speedHistory||[]).map(e=>({...e,reason:e.kind==='removed'?'Ограничение снято':limitTypes[e.group]}));
  return {at,system,nodes,interfaces,devices,users,detail:{policy,exempt,observations,speed:panel.speed},
    spike:snapshot.thresholds?.spike,history};
}

export function limitsState(data,query) {
  const q=new URLSearchParams(query);
  const node=data.nodes.find(n=>n.slug===q.get('server'))||data.nodes.find(n=>n.hub)||data.nodes[0];
  return {node,q:(q.get('q')||'').slice(0,100),devices:q.get('view')==='devices',
    kind:Object.hasOwn(states,q.get('kind'))?q.get('kind'):'',
    period:Object.hasOwn(periods,q.get('period'))?q.get('period'):'all',
    example:!live&&q.get('example')==='1',page:Math.max(1,parseInt(q.get('page'),10)||1)};
}

export function limitsURL(s) {
  const q=new URLSearchParams({server:s.node.slug});
  if (s.devices) q.set('view','devices');
  if (s.example) q.set('example','1');
  if (s.kind) q.set('kind',s.kind);
  if (s.period!=='all') q.set('period',s.period);
  if (s.q) q.set('q',s.q);
  if (s.page>1) q.set('page',s.page);
  return '/settings/traffic?'+q;
}

export function profiles(data,node) {
  return data.devices.filter(d=>d.host===node.id).map(d=>{
    const user=lookup(data.users,d.owner);
    const disabled=!active(user,data.at)||d.status==='disabled';
    return {d,user,disabled,unlimited:isUnlimited(data,user,data.detail.policy),
      custom:Object.keys(data.detail.policy.Device[d.id]||{}).length>0};
  }).sort((a,b)=>a.user.name.localeCompare(b.user.name,'ru')||a.d.name.localeCompare(b.d.name,'ru'));
}

// Отдельный сценарий для проверки клика. Числа примера не зависят от правок.
export function examples(data,node) {
  const devices=profiles(data,node).filter(p=>!p.disabled && p.d.bound);
  if (!devices.length) return [];
  const item=(n,minutes,kind,group,reason,down,up)=>{
    const {d,user}=devices[n%devices.length];
    return {node:node.id,id:minutes,ts:data.at-minutes*60,device:d.id,owner:user.id,
      example:true,kind,group,reason,down,up};
  };
  return [
    item(0,5,'set','long','40 ГБ за сутки',5,1),
    item(1,24,'removed','short','Истекли 60 минут',10,2),
    item(1,84,'set','short','15 ГБ за час',10,2),
    item(2,141,'removed','pause','Расход опустился ниже 60 ГБ'),
    item(2,204,'set','pause','80 ГБ за сутки'),
  ];
}

export function selectLimits(data,s) {
  const people=profiles(data,s.node);
  const words=normalizeName(s.q).split(/\s+/).filter(Boolean);
  function match({user,d,event}) {
    const text=normalizeName([user?.name,d?.name,d?.address,event?.reason,limitTypes[event?.group],
      event&&'№'+event.device].filter(Boolean).join(' '));
    return words.every(word=>text.includes(word));
  }
  const matches=people.filter(match);
  const cutoff=data.at-({day:1,week:7,month:30,all:Infinity}[s.period]*86400);
  const source=s.example?(data.examples?.[s.node.id]||examples(data,s.node)):data.history;
  const records=source.filter(e=>e.node===s.node.id && (s.example?e.example:e.confirmed && !e.example) &&
    Object.hasOwn(states,e.kind) && Object.hasOwn(limitTypes,e.group) && e.ts>=cutoff && (!s.kind||s.kind===e.kind))
    .map(event=>{
      // После передачи устройства нельзя исправлять правила нового владельца по старой жалобе.
      const profile=people.find(p=>p.d.id===event.device && p.user.id===event.owner);
      return {...profile,event};
    }).filter(match).sort((a,b)=>b.event.ts-a.event.ts || b.event.id-a.event.id);
  // При жалобе открываем подходящее устройство прямо из поиска по пустой истории.
  const suggestions=!s.devices && !records.length && !!s.q.trim() && matches.length>0;
  const rows=s.devices || suggestions?matches:records;
  const pages=Math.ceil(rows.length/limitPageSize);
  const page=Math.min(pages||1,s.page);
  const offset=(page-1)*limitPageSize;
  return {entries:rows.slice(offset,offset+limitPageSize),total:rows.length,pages,page,offset,
    devices:matches.length,suggestions};
}

export function reviewServer(data,node,draft,mode) {
  const {policy:p,observations}=data.detail;
  const original=serverRules(p,node);
  const changes=[],predictions=[];
  const keys=[];
  for (const [name,title,fields] of groups) {
    for (const key of [name+'_enabled',...fields]) {
      if (draft[key]===original[key]) continue;
      keys.push(key);
      changes.push(`${title} · ${names[key]||'Статус'} · ${display(key,original[key])} → ${display(key,draft[key])}`);
    }
  }
  if (node.slug==='edge' && mode!==p.Mode) changes.push(mode==='throttle'?'Включить ограничение скорости с новым отсчётом трафика':mode==='observe'?'Включить наблюдение и снять ограничения':'Выключить наблюдение и снять ограничения');
  if (!changes.length) return {error:'Значения не изменились.'};
  if (!keys.length && mode==='off') return {changes,predictions,count:0};
  const invalid=validate(draft);
  if (invalid) return {error:invalid[1],key:invalid[0]};
  const checkedUsers=new Set();
  let count=0,confirmed=0;
  for (const {d,user,unlimited} of profiles(data,node)) {
    const personal={...draft,...p.User[user.id]};
    const effective={...personal,...p.Device[d.id]};
    if (!checkedUsers.has(user.id)) {
      checkedUsers.add(user.id);
      const conflict=validate(personal) || (node.slug==='edge' && validate({...draft,...p.Budget[user.id]}));
      if (conflict) return {error:user.name+' · '+conflict[1],key:conflict[0]};
    }
    const conflict=validate(effective);
    if (conflict) return {error:user.name+' · '+d.name+' · '+conflict[1],key:conflict[0]};
    if (unlimited) continue;
    if (keys.length && keys.every(k=>Object.hasOwn(p.User[user.id]||{},k)||Object.hasOwn(p.Device[d.id]||{},k))
        && !(node.slug==='edge'&&mode!==p.Mode)) continue;
    count++;
    const o=observations.find(o=>o.id===d.id && o.owner===user.id);
    if (node.slug!=='edge' || mode==='off' || (mode==='throttle' && p.Mode!==mode) || !o?.usage || o.quality || data.at-o.ts>45 ||
        exclusion(data,data.detail,user,d)) continue;
    confirmed++;
    const before=prediction({...original,...p.User[user.id],...p.Device[d.id]},o.usage);
    const after=prediction(effective,o.usage);
    if (before!==after) predictions.push(`${user.name} · ${d.name} · ${before} → ${after}`);
  }
  return {changes,predictions,count,confirmed};
}

export function applyServer(data,node,draft,mode) {
  const p=data.detail.policy;
  const check=reviewServer(data,node,draft,mode);
  if (check.error) return check;
  Object.assign(serverRules(p,node),draft);
  if (node.slug==='edge') {
    p.Mode=mode;
    p.edited=true;
  }
  return check;
}
