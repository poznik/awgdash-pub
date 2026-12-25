import {live,readDetail} from './runtime.mjs';
import {esc, date, clock, icon} from './today-format.mjs';

export const tabs = {devices:'Устройства',traffic:'Трафик',access:'Доступ',limits:'Лимиты',settings:'Настройки'};
export const iso = t => new Date(t*1000).toISOString().slice(0,10);
export const stamp = t => t ? date(t)+', '+clock(t) : 'Нет подключений';
export const active = (u,at) => u.status!=='disabled' && (!u.expires || u.expires>at);
export const accessLabel = (u,at) => u.status==='disabled' ? 'Доступ отключён' :
  u.expires && u.expires<=at ? 'Доступ истёк' : 'Доступ открыт';
export const owns = (data,u) => data.devices.filter(d=>d.owner===u.id);
export const lookup = (list,id) => list.find(item=>item.id===+id);
export function place(data,d) {
  const link = lookup(data.interfaces,d.interface);
  const node = lookup(data.nodes,link?.node ?? d.host);
  return {link,node,title:node?.title || 'Архив',label:[node?.slug.toUpperCase(),link?.name || d.iface].filter(Boolean).join(' · ')};
}
export const available = data => data.interfaces.filter(i=>i.mode==='own' && i.status==='ok' &&
  i.active && lookup(data.nodes,i.node)?.online);
export const button = (text,action,kind='',attrs='') =>
  `<button type="button" class="act ${kind}" data-do="${action}" ${attrs}>${text}</button>`;
export const options = (pairs,value) => pairs.map(([key,label])=>
  `<option value="${esc(key)}"${String(key)===String(value)?' selected':''}>${esc(label)}</option>`).join('');
export const checked = flag => flag ? ' checked' : '';
export const hint = text => `<p class="hint">${esc(text)}</p>`;
export const empty = text => `<p class="panel-empty">${esc(text)}</p>`;
export const back = text => button(icon('back')+text,'back','plain');
export const userChoices = (data,u) => data.users.filter(v=>v.id!==u.id && v.id!==data.system)
  .sort((a,b)=>a.name.localeCompare(b.name,'ru'));
// Как и правки профиля, черновики и записи макета живут только в открытой вкладке.
export const drafts=[];
export const localActions=[];
export function localAction(kind,user,device,server) {
  return recordAction({kind,user,object:server?'server':device?'device':'user',target:server||device||user});
}
export function recordAction(action) {
  const ts=Math.floor(Date.now()/1000);
  localActions.unshift({id:'local-'+localActions.length,ts,local:true,actor:'local',...action});
  return ts;
}
export function addLog(detail,u,action,device) {
  // Создание уже записано общей формой «Сегодня» и «Пользователей».
  const ts=action==='device.create'?Math.floor(Date.now()/1000):localAction(action,u.id,device);
  detail.log.unshift({action,owner:u.id,device,local:true,ts});
}

export async function readLocal(path,at) {
  if(live) return readDetail(path);
  const res = await fetch(path,{redirect:'error'});
  if (!res.ok) throw Error('Для панели пользователя нужен свежий локальный снимок.');
  const data = await res.json();
  if (data.at!==at) throw Error('Снимок обновился. Перезагрузите страницу, чтобы открыть новую версию.');
  return data;
}
