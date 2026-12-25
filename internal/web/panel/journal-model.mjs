import {bytes,decimal} from './today-format.mjs';
import {iso} from './user-fields.mjs';
import {levels,actors,objects,eventLabels,actionLabels,explanations,reasons,outcomes,visibleChanges} from './journal-labels.mjs';

const day=86400;
export const pageSize=25;
export const periods={day:'Сутки',week:'Неделя',month:'Месяц',all:'Всё время',custom:'Свои даты'};
export const filters={severity:'Важность',kind:'Тип события',node:'Узел',interface:'Интерфейс',user:'Пользователь',
  device:'Устройство',actor:'Исполнитель',object:'Объект',reason:'Причина'};
export const fields={
  events:['severity','kind','node','interface','user','device'],
  actions:['actor','kind','object','node','interface','user','device'],
  observations:['reason','user','device'],
};
export const titleFor=(key,mode)=>key==='kind' && mode==='actions'?'Вид операции':filters[key];
const label=(labels,key,fallback)=>Object.hasOwn(labels,key)?labels[key]:fallback;
const normalize=text=>text.toLowerCase().replaceAll('ё','е');
const dateStart=value=>Date.parse(value+'T00:00:00+00:00')/1000;
const validDate=value=>/^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(dateStart(value)) && iso(dateStart(value))===value;

// Срез для журнала не содержит профилей, настроек и замеров узлов.
export function journalData(data,park,book,panel) {
  if (!book) return null;
  return {at:data.at,events:book.events,actions:book.actions,
    observations:panel.observations.filter(o=>!o.current),
    nodes:park.nodes.map(({id,slug,title,retired})=>({id,slug,title,retired})),
    interfaces:park.links.map(({id,node,name})=>({id,node,name})),
    users:data.users.map(({id,name})=>({id,name})),
    devices:data.devices.map(({id,owner,name,interface:link})=>({id,owner,name,interface:link}))};
}

function forecast(o) {
  const title=o.quality?'Недостаточно данных':o.action?.Pause?'Прогноз паузы доступа':
    o.action?.Down||o.action?.Up?`Прогноз ↓ ${o.action.Down} · ↑ ${o.action.Up} Мбит/с`:
    o.warn||o.anomaly?'Прогноз предупреждения':'Без превышений';
  return {...o,title,amount:!o.quality && o.usage?.H24!=null?bytes(o.usage.H24)+' за сутки':'',
    reason:o.reasons?.length?o.reasons:['normal'],user:o.owner,device:o.scope==='device'?o.id:null};
}
export function journalIndex(data,local=[]) {
  const byId=list=>new Map(list.map(x=>[x.id,x]));
  const nodes=byId(data.nodes),links=byId(data.interfaces),users=byId(data.users),devices=byId(data.devices);
  const choices={};
  function build(mode,list) {
    const audit=mode==='actions',watch=mode==='observations';
    const menus=choices[mode]=Object.fromEntries(fields[mode].map(key=>[key,new Map()]));
    const add=(key,id,name)=>{if (id) menus[key]?.set(String(id),name);};
    const entries=list.map(item=>{
      const e=watch?forecast(item):{...item};
      if (audit) {
        if (e.object==='server') e.node=e.target;
        if (e.object==='interface') e.interface=e.target;
        if (e.object==='device') e.device=e.target;
        if (e.object==='user') e.user=e.target;
        e.user=e.changes?.user_id || e.author || e.user;
      }
      const d=devices.get(e.device);
      e.user ||= d?.owner;
      e.interface ||= d?.interface;
      const u=users.get(e.user),i=links.get(e.interface);
      e.node ||= i?.node;
      const n=nodes.get(e.node);
      const refs=[];
      function ref(key,id,value,text,href,option=text) {
        if (!id) return;
        const fallback=objects[key==='node'?'server':key]+' №'+id;
        add(key,id,value?option:fallback);
        refs.push({key,id,name:value?text:fallback,href:value?href:'',missing:!value});
      }
      const deviceTab=watch||e.kind==='device.limits'?'limits':e.kind==='traffic_spike'?'traffic':'settings';
      const ifaceTab=e.kind?.startsWith('verify_')?'obfuscation':'peers';
      const server=n?'/servers/'+encodeURIComponent(n.slug):'';
      const userName=u?.name||'Пользователь №'+e.user;
      const devicePath=e.device<0?'/users?unit='+e.device:'/devices/'+e.device;
      const userPath=e.user<0?'/users?user='+e.user:'/users/'+e.user;
      ref('device',e.device,d,d?.name,devicePath+'#'+deviceTab,d?.name+(e.user?' · '+userName:''));
      const userLimits=watch || e.kind==='user.limits' || e.kind?.startsWith('user.unlimited_');
      ref('user',e.user,u,userName,userPath+'#'+(userLimits?'limits':'devices'));
      const onNode=n && i?.node===n.id && !n.retired;
      const slug=n?.slug.toUpperCase();
      ref('interface',e.interface,i,i?.name,onNode?`${server}?interface=${i.id}&tab=${ifaceTab}`:'',i?.name+(slug?' · '+slug:''));
      const destination=e.kind==='server.limits' && n?'/settings/traffic?server='+encodeURIComponent(n.slug):server;
      ref('node',e.node,n,n?.title,destination,slug+' · '+n?.title);
      e.refs=refs;
      e.place=[slug||refs.find(r=>r.key==='node')?.name,refs.find(r=>r.key==='interface')?.name].filter(Boolean).join(' · ');
      e.names=refs.filter(r=>r.key==='device'||r.key==='user').map(r=>r.name).join(' · ');
      if (watch) {
        if (e.scope==='budget') e.names='Общий бюджет · '+e.names;
        e.reasonText=e.reason.map(k=>{
          const text=label(reasons,k,k==='normal'?'Замеры подтверждены':'Другая причина');
          add('reason',k,text);
          return text;
        }).join(' · ');
        // Идентификатор объекта повторяется при каждом изменении прогноза.
        e.id=e.scope+'-'+e.id+'-'+e.ts+'-'+(e.ns||0);
      } else if (audit) {
        e.title=label(actionLabels,e.kind,'Другое действие');
        e.who=label(actors,e.actor,'Неизвестно');
        if (e.author) e.who+=' · '+(users.get(e.author)?.name||'№'+e.author);
        add('actor',e.actor,label(actors,e.actor,'Неизвестно'));
        const object=label(objects,e.object,'Другой объект');
        add('object',e.object,object);
        if (!e.names && !e.place) e.names=object+(e.target?' №'+e.target:'');
      } else {
        e.title=label(eventLabels,e.kind,'Другое событие');
        e.amount=e.gb?decimal(e.gb,2)+' ГБ за час':'';
        add('severity',e.severity,label(levels,e.severity,'Другое'));
      }
      add('kind',e.kind,e.title);
      e.description=label(explanations,e.kind,'');
      e.search=normalize([e.title,e.amount,e.place,e.names,n?.title,e.who,e.description,e.reasonText,e.quality,
        e.masked,levels[e.severity],...visibleChanges(e.changes).flat(),...(e.delivery||[]).map(r=>outcomes[r.outcome])].filter(Boolean).join(' '));
      return e;
    });
    for (const key in menus) {
      menus[key]=[...menus[key]].sort((a,b)=>a[1].localeCompare(b[1],'ru',{numeric:true}));
    }
    return entries.sort((a,b)=>b.ts-a.ts || (watch?(b.ns||0)-(a.ns||0):a.local||b.local?0:b.id-a.id));
  }
  return {at:data.at,choices,events:build('events',data.events||[]),actions:build('actions',[...local,...(data.actions||[])]),
    observations:build('observations',data.observations||[])};
}

export function journalState(at,query,observation=false) {
  const q=new URLSearchParams(query);
  const mode=observation?'observations':q.get('mode')==='actions'?'actions':'events';
  const range=Object.hasOwn(periods,q.get('range'))?q.get('range'):'day';
  const state={mode,range,q:(q.get('q')||'').slice(0,120),entry:q.get('entry')||'',
    page:Math.max(1,Math.floor(Number(q.get('page'))||1))};
  if (range==='custom') {
    state.from=validDate(q.get('from'))?q.get('from'):iso(at-6*day);
    state.to=validDate(q.get('to'))?q.get('to'):iso(at);
  }
  for (const key of fields[mode]) {
    const value=q.get(key);
    if (value && /^[-a-z0-9_.]{1,60}$/.test(value)) state[key]=value;
  }
  return state;
}

export function journalURL(s) {
  const params=new URLSearchParams();
  if (s.mode==='actions') params.set('mode','actions');
  if (s.range!=='day') params.set('range',s.range);
  if (s.range==='custom') {params.set('from',s.from);params.set('to',s.to);}
  for (const key of ['q',...fields[s.mode]]) if (s[key]) params.set(key,s[key]);
  if (s.page>1) params.set('page',s.page);
  if (s.entry) params.set('entry',s.entry);
  const base=s.mode==='observations'?'/settings/traffic/observations':'/events';
  return base+(params.size?'?'+params:'');
}

export function selectJournal(index,state) {
  const {mode,range,from,to,q,entry}=state;
  const midnight=dateStart(iso(index.at));
  const start={day:index.at-day,week:midnight-6*day,month:midnight-29*day,all:0,custom:dateStart(from)}[range];
  const end=range==='custom'?dateStart(to)+day:Infinity;
  const words=normalize(q.trim()).split(/\s+/).filter(Boolean);
  const active=fields[mode].filter(key=>state[key]);
  const rows=index[mode];
  const inPeriod=rows.filter(e=>e.ts>=start && e.ts<end);
  const matches=inPeriod.filter(e=>words.every(word=>e.search.includes(word)) &&
    active.every(key=>key==='reason'?e.reason.includes(state.reason):String(e[key])===state[key]));
  const position=entry?matches.findIndex(e=>String(e.id)===entry):-1;
  const pages=Math.ceil(matches.length/pageSize);
  const page=position>=0?Math.floor(position/pageSize)+1:Math.min(pages||1,state.page);
  const offset=(page-1)*pageSize;
  return {active,page,pages,offset,total:matches.length,period:inPeriod.length,latest:rows[0]?.ts,
    entries:matches.slice(offset,offset+pageSize),selected:matches[position],invalid:start>=end};
}

export function newRows(previous,next,state) {
  const known=new Set(previous[state.mode].map(e=>e.id));
  const incoming=next[state.mode].filter(e=>!known.has(e.id));
  return selectJournal({at:next.at,[state.mode]:incoming},state).total;
}
