import {day,hour} from './today-model.mjs';
import {esc,icon,date,clock,decimal,bytes,dot,directions} from './today-format.mjs';
import {scale} from './today-chart.mjs';
import {button,options,iso,place,empty,owns,readLocal} from './user-fields.mjs';

const ranges = {day:'24 часа',week:'7 дней',month:'30 дней',quarter:'90 дней',year:'12 месяцев',custom:'Свои даты'};
const groups = {auto:'Авто',hour:'Час',day:'День',month:'Месяц'};
const modes = {total:'Оба направления',down:'↓ Скачано',up:'↑ Отдано'};
const palette = ['#318d83','#6585cd','#e48759','#8666bf','#dbac45','#b16c91','#4da7b8','#966c59',
  '#6d9d65','#ce6f4f','#7d83bb','#b185bc','#778aa4','#8e994e','#da8058','#5a99b0'];
const midnight = t => Math.floor(t/day)*day;
function month(t,offset=0) {
  const d = new Date(t*1000);
  return Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+offset,1)/1000;
}
const localDate = value => Date.parse(value+'T00:00:00+00:00')/1000;
const amount = () => ({down:0,up:0,total:0});
const add = (target,down,up) => {target.down+=down; target.up+=up; target.total+=down+up;};
const when = ts => date(ts)+' '+iso(ts).slice(0,4);

export function trafficState(at,params=new URLSearchParams()) {
  const get = (key,allowed,fallback) => Object.hasOwn(allowed,params.get(key)) ? params.get(key) : fallback;
  return {range:get('range',ranges,'week'), group:get('group',groups,'auto'),dir:get('dir',modes,'total'),
    from:params.get('from') || iso(at-6*day), to:params.get('to') || iso(at),
    device:Number(params.get('device')) || 0, part:Math.max(0,parseInt(params.get('part'))||0)};
}

export function period(at,s) {
  let start, end=at;
  switch (s.range) {
    case 'day': start=at-day; break;
    case 'month': start=midnight(at)-29*day; break;
    case 'quarter': start=midnight(at)-89*day; break;
    case 'year': start=month(at,-11); break;
    case 'custom': {
      start=localDate(s.from);
      const last=localDate(s.to);
      if (!(start>=0 && last>=start && last<=midnight(at) && last-start<366*day) ||
          iso(start)!==s.from || iso(last)!==s.to) {
        return {error:'Выберите от 1 до 366 дней подряд. Последняя дата не может быть позже снимка.'};
      }
      end=Math.min(last+day-1,at);
      break;
    }
    default: start=midnight(at)-6*day;
  }
  const group = s.group!=='auto' ? s.group : s.range==='day' || midnight(start)===midnight(end) ? 'hour' :
    s.range==='year' || end-start>=91*day ? 'month' : 'day';
  return {start,end,group};
}

// Точное окно 24 ч берём из исходных дельт. Все календарные периоды — из полных часов и хвоста.
export function report(data,user,history,s) {
  const range = period(data.at,s);
  if (range.error) return range;
  const {start,end,group}=range;
  const rows = owns(data,user).map((d,i)=>({...d,...amount(),color:palette[i%palette.length]}));
  const byId = new Map(rows.map(d=>[d.id,d]));
  const selected = byId.get(s.device);
  const first = Math.floor(start/hour)*hour;
  const bars=[], totals=amount(), all=amount();
  const hourly = group==='hour';
  const alive = new Set(history.alive);
  const byHour=new Map();
  for (let t=first;t<=end;t+=hour) {
    const key = hourly ? t : group==='day' ? midnight(t) : month(t);
    if (bars.at(-1)?.key!==key) bars.push({...amount(),key,from:Math.max(t,start),known:false,parts:new Map()});
    const bar=bars.at(-1);
    bar.until=Math.min(t+hour,end);
    byHour.set(t,bar);
  }
  for (const [t,id,down,up] of s.range==='day'?history.day:history.series) {
    const d=byId.get(id),bar=byHour.get(t);
    if (!d || !bar) continue;
    alive.add(t);
    add(d,down,up);
    add(all,down,up);
    if (selected && id!==selected.id) continue;
    add(totals,down,up);
    if (!bar.parts.has(id)) bar.parts.set(id,{...amount(),id,name:d.name,color:d.color});
    add(bar.parts.get(id),down,up);
    add(bar,s.dir==='up'?0:down,s.dir==='down'?0:up);
  }
  for (const [t,bar] of byHour) {
    if (alive.has(t) && !selected?.local) bar.known=true;
    else bar.missing=true;
  }
  const size = hourly ? 25 : group==='day'?31:12;
  const pages = Math.ceil(bars.length/size);
  const part=Math.min(pages-1,s.part);
  const until=bars.length-size*part;
  return {...range,selected,totals,all,part,pages,bars:bars.slice(Math.max(0,until-size),until),
    calendar:group==='day'?bars:undefined,
    known:bars.some(b=>b.known),missing:bars.some(b=>b.missing),
    rows:rows.sort((a,b)=>b[s.dir]-a[s.dir] || a.id-b.id)};
}

export async function loadHistory(data,user,cache) {
  const owners=new Set(owns(data,user).filter(d=>!d.local).map(d=>d.originalOwner ?? d.owner));
  if (!owners.size && !user.local) owners.add(user.id);
  const histories=await Promise.all([...owners].map(async id=>{
    if (!cache.has(id)) cache.set(id,await readLocal('/users/'+id+'/history.json',data.at));
    return cache.get(id);
  }));
  return {alive:histories[0]?.alive || [],series:histories.flatMap(h=>h.series),day:histories.flatMap(h=>h.day)};
}

function label(b,group) {
  if (group==='hour') return date(b.from)+', '+clock(b.from)+'–'+clock(b.until);
  if (group==='month') return iso(b.key).slice(0,7).split('-').reverse().join('.');
  return when(b.from);
}

export function barInfo(r,s,index) {
  const b=r.bars[index];
  if (!b) return '';
  const parts=[...b.parts.values()].filter(p=>p[s.dir]).sort((a,b)=>b[s.dir]-a[s.dir]);
  const line = p => directions.filter(d=>s.dir==='total'||d.key===s.dir).map(d=>d.arrow+' '+bytes(p[d.key])).join(' · ');
  return `<strong>${label(b,r.group)}</strong>
    <div>${!b.known?'Нет замеров':b.total?line(b):'Нет трафика'}</div>
    ${parts.map(p=>`<div>${dot(p.color)} <span>${esc(p.name)}</span><b>${line(p)}</b></div>`).join('')}
    ${b.known&&b.missing?'<small>Часть замеров отсутствует</small>':''}`;
}

function plot(r,s) {
  const y=scale(r.bars);
  const bars=r.bars.map((b,i)=>{
    let high=y.zero,low=y.zero,up='',down='';
    const rect=(color,y,h)=>`<rect width="100" fill="${color}" height="${h}" y="${y}"/>`;
    for (const p of b.parts.values()) {
      if (s.dir!=='up' && p.down) {high-=p.down*y.ratio;down+=rect(p.color,high,p.down*y.ratio);}
      if (s.dir!=='down' && p.up) {up+=rect(p.color,low,p.up*y.ratio);low+=p.up*y.ratio;}
    }
    const tick=r.group==='hour'?clock(b.from).slice(0,2):r.group==='day'?iso(b.from).slice(-2):iso(b.from).slice(5,7);
    const stride=Math.ceil(r.bars.length/8);
    const desc=b.known?directions.filter(d=>s.dir==='total'||s.dir===d.key).map(d=>d.label+' '+bytes(b[d.key])).join(', '):'нет замеров';
    return `<button type="button" data-point="${i}" class="bar ${b.known?'':'gap'}" aria-label="${label(b,r.group)}, ${desc}">
      <svg class="downloads" viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden="true">${down}</svg>
      <svg class="uploads" viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden="true">${up}</svg>
      ${i%stride===0?`<span class="tick">${tick}</span>`:''}</button>`;
  }).join('');
  return `<div class="plot"><span class="unit">${y.unit}</span>
    <svg class="upload-zone" viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden="true">
      <rect width="100" y="${y.zero}" height="${300-y.zero}"/></svg>
    <div class="guides" aria-hidden="true">${y.axis}</div>
    <div class="bars ${r.bars.length<=8?'week':''}">${bars}</div>
    ${!r.bars.some(b=>b.total)?`<span class="empty-chart">${r.bars.some(b=>b.known)?'Нет трафика':'Нет замеров'}</span>`:''}
    <div class="point-tip" hidden></div></div>`;
}

export function graph(ctx) {
  const {data,user,trend:s,history}=ctx;
  const r=ctx.report=report(data,user,history,s);
  const select=(name,label,choices)=>`<label>${label}<select data-trend="${name}">${options(Object.entries(choices),s[name])}</select></label>`;
  const dateField=(key,title)=>`<label>${title}<input type="date" data-trend="${key}" value="${esc(s[key])}" max="${iso(data.at)}"></label>`;
  const controls=`<div class="trend-fields">${select('range','Период',ranges)}${select('group','Шаг',groups)}${select('dir','Направление',modes)}</div>
    ${s.range==='custom'?`<div class="trend-dates">${dateField('from','С')+dateField('to','По')}</div>`:''}`;
  if (r.error) return controls+empty(r.error);
  const selected=r.selected;
  const amount=n=>r.known?bytes(n,true):'—';
  return `${controls}
    ${selected&&!ctx.unit?`<div class="line"><b>${dot(selected.color)} ${esc(selected.name)}</b>
      ${button('Все устройства','compare','plain')+button('Открыть устройство','open-traffic')}</div>`:''}
    <div class="trend-totals">${directions.map(d=>`<div>${d.arrow} ${d.label}<b>${amount(r.totals[d.key])}</b></div>`).join('')}
      <div>Всего<b>${amount(r.totals.total)}</b></div></div>
    <div class="line muted">${when(r.start)} ${clock(r.start)} — ${when(r.end)} ${clock(r.end)}</div>
    ${plot(r,s)}
    ${r.pages>1?`<div class="line pager">${button('← Раньше','earlier','plain',r.part+1>=r.pages?'disabled':'')}
      <span>${label(r.bars[0],r.group)} · ${r.pages-r.part} из ${r.pages}</span>
      ${button('Позже →','later','plain',r.part===0?'disabled':'')}</div>`:''}
    ${r.missing?'<small class="gap-note">Штриховка — нет замеров. Итог по доступным данным.</small>':''}
    ${ctx.unit?'':`<div class="trend-list"><div class="legend-head"><span>Устройства</span><span>↓ Скачано</span><span>↑ Отдано</span><span>Доля</span></div>
      ${r.rows.map(row=>`<button type="button" data-do="compare" data-id="${row.id}" aria-pressed="${selected?.id===row.id}">
        <span>${dot(row.color)}<span>${esc(row.name)}<small>${esc(place(data,row).label)}</small></span></span>
        <span>${r.known?bytes(row.down):'—'}</span><span>${r.known?bytes(row.up):'—'}</span>
        <span>${r.all[s.dir]?decimal(row[s.dir]*100/r.all[s.dir],1)+' %':'—'}</span></button>`).join('')}</div>
      ${!r.rows.length?empty('У пользователя нет устройств'):''}`}`;
}
