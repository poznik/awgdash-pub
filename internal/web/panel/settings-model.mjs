import {eventLabels} from './journal-labels.mjs';

export const sections={login:'Вход и безопасность',notify:'Оповещения',backup:'Резервные копии',about:'О панели'};
export const kinds=['device_first_online','self_service_device','self_service_rename','self_service_delete',
  'device_created','device_deleted','user_created','user_deleted','traffic_spike','speed_set','speed_removed','sample_gap','counters_reset','panel_started','purge'];
export const thresholds={
  disk:['Диск, %',1,100],mem:['Память, %',1,100],load:['Нагрузка за минуту',0,null],
  spike:['Трафик за час, ГБ',0,null],drought:['Активные устройства за сутки',1,10000],
};
const defaults={enabled:true,quiet:false,from:23,to:8,disk:85,mem:90,load:2,spike:5,drought:3,off:[]};
const edits=new Map();
export const notifications=(at,original)=>edits.get(at)||original;
export function saveNotifications(at,values) { edits.set(at,values); }

export function backupInventory(text) {
  const files=[];
  for (const line of text.trim().split(/\r?\n/)) {
    if (!line) continue;
    const match=line.match(/^(\d+)(?:\.\d+)? (\d+) (awgdash-(config|full)-\d{8}-\d{4}\.tar\.zst\.age)$/);
    if (!match) throw Error('Неизвестный формат каталога копий');
    const [,ts,size,name,kind]=match;
    files.push({ts:+ts,size:+size,name,kind});
  }
  return files.sort((a,b)=>b.ts-a.ts);
}

export function deliveryReport(events) {
  if (!events) return null;
  const report={pending:0,oldest:0,sent:0,retry:0,code:0};
  for (const event of events) {
    if (event.processed==null) {
      report.pending++;
      report.oldest=Math.min(report.oldest||event.ts,event.ts);
    }
    for (const d of event.delivery||[]) {
      if (d.outcome==='sent') report.sent=Math.max(report.sent,d.ts);
      if (event.processed==null && d.outcome==='retry' && (!report.retry || d.retry<report.retry)) {
        report.retry=d.retry;
        report.code=d.code;
      }
    }
  }
  return report;
}

// Сюда попадают только поля четырёх карточек. Адреса, сеансы и содержимое
// журнала в HTML настроек не нужны.
export function settingsData(snapshot,preferences,book,name,brand) {
  if (!snapshot) return null;
  const {at}=snapshot;
  const {login,notify,backup,scpError,files}=preferences||{};
  const config={...defaults};
  for (const key of Object.keys(thresholds)) config[key]=snapshot.thresholds?.[key]??defaults[key];
  if (notify) {
    for (const key of ['enabled','quiet']) config[key]=!!(notify[key]??defaults[key]);
    for (const key of ['from','to']) config[key]=notify[key]??defaults[key];
    config.off=kinds.filter(k=>notify.off?.includes(k));
  }
  const latest=book?.events.filter(e=>['backup_ok','backup_failed'].includes(e.kind)).sort((a,b)=>b.ts-a.ts)[0];
  const state=backup || (latest?{ts:latest.ts,ok:latest.kind==='backup_ok'}:null);
  return {at,brand,name,version:snapshot.nodes.find(n=>n.hub)?.version,config,defaults:!notify,
    last:login?.last,second:login?!!login.second:null,keys:(login?.keys||[]).map(({created,used},i)=>({
      name:'Ключ №'+(i+1),created,used})),delivery:deliveryReport(book?.events),
    backup:state && {ts:state.ts,kind:state.kind,ok:!!state.ok},scpError,files};
}

export function checkBrand(input) {
  const name=input.trim();
  if ([...name].length>32) return {error:'Введите не больше 32 символов.'};
  if (/[\x00-\x1f\x7f]/.test(name)) return {error:'Уберите управляющие символы.'};
  return {value:name||'awgdash'};
}
const hour=n=>String(n).padStart(2,'0')+':00';
export const quietText=c=>!c.quiet||c.from===c.to?'Выключены':hour(c.from)+' – '+hour(c.to);

export function checkNotifications(old,form) {
  const changes=[];
  const value={enabled:form.has('enabled'),quiet:form.has('quiet'),off:kinds.filter(k=>!form.has(k))};
  const change=(title,a,b)=>{if (a!==b) changes.push(`${title} · ${a} → ${b}`);};
  const status=on=>on?'Вкл.':'Выкл.';
  change('Сообщать о событиях',status(old.enabled),status(value.enabled));
  for (const key of ['from','to']) {
    const n=value.quiet?Number(form.get(key)??old[key]):old[key];
    if (!Number.isInteger(n)||n<0||n>23) return {key,error:'Выберите час от 00 до 23.'};
    value[key]=n;
  }
  if (value.quiet && value.from===value.to) return {key:'to',error:'Выберите разные часы начала и окончания тишины.'};
  change('Тихие часы',quietText(old),quietText(value));
  for (const [key,[title,min,max]] of Object.entries(thresholds)) {
    const raw=String(form.get(key)??'').trim().replace(',','.');
    const n=raw===''?old[key]:Number(raw);
    if (!Number.isFinite(n)||n<min||key==='load'&&n===0||max && (n>max||!Number.isInteger(n))) {
      return {key,error:`${title} · ${max?'укажите целое число от '+min+' до '+max:key==='load'?'укажите число больше нуля':'укажите число от нуля'}.`};
    }
    value[key]=n;
    change(title,old[key],n);
  }
  for (const k of kinds) change(eventLabels[k],status(!old.off.includes(k)),status(!value.off.includes(k)));
  return changes.length?{value,changes}:{error:'Настройки не изменились.'};
}

export function testDelivery(data,example) {
  if (example==='missing') return {missing:true};
  if (example==='failure') return {pending:3,oldest:data.at-780,sent:data.at-840,poll:data.at-31,retry:data.at+50,code:429};
  return data.delivery;
}

export function demoBackup(data,scenario,now) {
  if (scenario==='no-key') return {error:'Не задан ключ шифрования age.'};
  if (scenario==='failure') return {error:'Пример ошибки. В каталоге копий недостаточно места.'};
  const stamp=new Date(now*1000).toISOString().slice(0,16).replaceAll('-','').replace('T','-').replace(':','');
  return {name:'awgdash-config-'+stamp+'.tar.zst.age',ts:now,kind:'config',example:true,ok:true,
    size:data.files?.find(f=>f.kind==='config')?.size||128000};
}
