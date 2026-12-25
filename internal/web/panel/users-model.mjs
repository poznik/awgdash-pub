import {day} from './today-model.mjs';
import {normalizeName} from './device-names.mjs';

// Список и быстрые действия не получают события, историю и замеры узлов.
export function directoryData(data, directory) {
  const {at, midnight, system} = data;
  const profiles = new Map(directory.profiles.map(p=>[p.id,p]));
  return {
    at, midnight, system,
    nodes: data.nodes.map(({id,title,slug,online,ts})=>({id,title,slug,online,ts})),
    interfaces: data.interfaces.map(({id,node,name,mode,active,status,subnet})=>
      ({id,node,name,mode,active,status,subnet})),
    users: data.users.map(u=>({...u,...profiles.get(u.id)})),
    devices: data.devices.map(({id,owner,name,address,status,interface:link,down,up})=>
      ({id,owner,name,address,status,interface:link,down,up,seen:directory.seen[id] || 0})),
  };
}

export const defaults = {query:'', mode:'all', node:'', self:false, inactive:false, expiring:false,
  sort:'name', descending:false};

export function summarize(data) {
  const nodes = new Map(data.interfaces.map(i=>[i.id,i.node]));
  const rows = new Map(data.users.map(u=>[u.id,{
    ...u, devices:[], online:0, seen:0, down:0, up:0, total:0,
    disabled:u.status==='disabled', expired:!!u.expires && u.expires<=data.at,
  }]));
  for (const d of data.devices) {
    const row = rows.get(d.owner);
    if (!row) continue;
    const node = nodes.get(d.interface);
    row.devices.push({...d,node});
    if (node != null && d.seen && d.seen>=data.at-180 && d.status!=='disabled' && !row.disabled && !row.expired) row.online++;
    row.seen = Math.max(row.seen,d.seen || 0);
    row.down += d.down || 0;
    row.up += d.up || 0;
    row.total = row.down + row.up;
  }
  return [...rows.values()];
}

const alphabetical = new Intl.Collator('ru',{numeric:true,sensitivity:'base'});
const byName = (a,b) => alphabetical.compare(a.name,b.name) || a.id-b.id;
const matches = (text,q) => {
  const value = normalizeName(text || '');
  return value.includes(q) || value.replace(/[._-]+/g,' ').includes(q);
};

export function selectUsers(rows, filters, at) {
  const {query,mode,node,self,inactive,expiring,sort,descending} = filters;
  const q = normalizeName(query);
  const counts = {all:0,online:0,disabled:0};
  const results = [];
  for (const row of rows) {
    if (self && !row.self) continue;
    if (inactive && (!row.created || row.created>at-30*day || row.seen>at-30*day)) continue;
    if (expiring && !(row.expires>at && row.expires<=at+7*day)) continue;
    const devices = node ? row.devices.filter(d=>d.node===Number(node)) : row.devices;
    if (node && !devices.length) continue;
    let match = '';
    if (q && !matches(row.name,q)) {
      const hit = devices.find(d=>matches(d.name,q) || d.address?.includes(q));
      if (hit) match = [hit.name,hit.address].filter(Boolean).join(' · ');
      else if (matches(row.note,q)) match = 'Совпадение в заметке';
      else continue;
    }
    counts.all++;
    if (row.online) counts.online++;
    if (row.disabled) counts.disabled++;
    if (mode==='online' && !row.online || mode==='disabled' && !row.disabled) continue;
    results.push({...row,match});
  }
  results.sort((a,b)=>{
    const comparison = sort==='name' ? byName(a,b) : sort==='activity' ? a.seen-b.seen : a.total-b.total;
    return (descending ? -comparison : comparison) || byName(a,b);
  });
  return {results,counts};
}
