import {esc,bytes,decimal,icon} from './today-format.mjs';
import {active,button,checked,empty,hint,lookup,owns,place,stamp} from './user-fields.mjs';
import {reasons} from './journal-labels.mjs';
import {defaultsFor,serverSource,isUnlimited} from './limit-policy.mjs';

const gb=1e9;
export const groups=[
  ['warn','Предупреждение',['warn15','warn60']],
  ['short','Короткое превышение',['short15','short60','short120','short_down','short_up','short_minutes']],
  ['long','Суточное превышение',['long_enter','long_exit','long_down','long_up']],
  ['pause','Пауза · только прогноз',['pause_enter','pause_exit']],
  ['anomaly','Расход выше обычного',['anomaly_min','anomaly_factor']],
];
export const names={warn15:'За 15 минут',warn60:'За час',short15:'За 15 минут',short60:'За час',short120:'За 2 часа',
  short_down:'↓ Скачивание',short_up:'↑ Отдача',short_minutes:'Срок',long_enter:'За сутки',long_exit:'Снять при расходе ниже',
  long_down:'↓ Скачивание',long_up:'↑ Отдача',pause_enter:'За сутки',pause_exit:'Снять при расходе ниже',
  anomaly_min:'С полуночи',anomaly_factor:'Рост относительно нормы'};
const unit = key => /_(down|up)$/.test(key)?'Мбит/с':key==='short_minutes'?'мин':key==='anomaly_factor'?'раз':'ГБ';
const factor = key => unit(key)==='ГБ'?gb:1;
export const inputValue = (key,n) => factor(key)===gb?Math.round(n*gb):n;
export const display=(key,v)=>typeof v==='boolean'?(v?'Вкл.':'Выкл.'):decimal(v/factor(key),2)+' '+unit(key);

export function exclusion(data,detail,u,d,scope='device') {
  const {link,node}=place(data,d);
  if (u.id===data.system) return 'Служебная запись';
  if (scope!=='usage' && isUnlimited(data,u,detail.policy)) return 'Безлимит пользователя';
  if (!link) return 'Архивный интерфейс';
  if (node.slug!=='edge' || link.name!=='awg-edge' || link.mode!=='own') return 'Вне управляемого входа хаба';
  if (!active(u,data.at) || d.status==='disabled') return 'Нет доступа';
  if (!d.bound) return d.local?'Локальный черновик':'Нет подтверждённой привязки';
  const exception=detail.exempt[d.id];
  // Исключение снимает действие правила с устройства. Его расход остаётся в сумме владельца.
  if (scope==='device' && exception && (exception.always || exception.until>data.at)) return 'Временное исключение';
  return '';
}

export function validate(p) {
  for (const [key,value] of Object.entries(p)) {
    if (typeof value==='boolean') continue;
    const max = key==='short_minutes'?1440:factor(key)===1?1e6:Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(value) || value<=0 || value>max) return [key,'Укажите положительное значение в допустимом диапазоне.'];
  }
  for (const [low,high,strict] of [['warn15','warn60'],['warn15','short15'],['warn60','short60'],
    ['short15','short60'],['short60','short120'],['long_exit','long_enter',true],['pause_exit','pause_enter',true],
    ['long_enter','pause_enter',true],['long_exit','pause_exit']]) {
    if (strict?p[low]>=p[high]:p[low]>p[high]) {
      const label=k=>groups.find(g=>g[2].includes(k))[1]+' · '+names[k];
      return [low,`«${label(low)}» должно быть ${strict?'меньше':'не больше'} «${label(high)}».`];
    }
  }
}

export function conflict(policy,user,d) {
  const err=validate({...defaultsFor(policy,d),...policy.User[user.id],...policy.Device[d.id]});
  return err?d.name+' · '+err[1]:'';
}

export function initialLimits({data,detail,user}) {
  const p=detail.policy;
  return {personal:{...p.User[user.id]},budget:{...p.Budget[user.id]},enabled:!!p.BudgetEnabled[user.id],
    excluded:Object.fromEntries(owns(data,user).map(d=>[d.id,!!p.BudgetExcluded[d.id]]))};
}

function referenceDevice(ctx) {
  const devices=owns(ctx.data,ctx.user);
  return devices.every(d=>d.host===devices[0].host)?devices[0]:devices.find(d=>ctx.detail.policy.servers?.[d.host]?.slug==='edge');
}
export function source(key,patch,scope,ctx) {
  if (scope==='device') {
    if (Object.hasOwn(patch,key)) return 'Устройство';
    return Object.hasOwn(ctx.detail.policy.User[ctx.user.id]||{},key)?'Пользователь':serverSource(ctx.detail.policy,ctx.unit);
  }
  if (Object.hasOwn(patch,key)) return scope==='personal'?'Пользователь':'Бюджет';
  return scope==='personal'?serverSource(ctx.detail.policy,referenceDevice(ctx)):'Общие';
}
export function ruleBase(scope,ctx) {
  const p=ctx.detail.policy;
  if (scope==='personal') return defaultsFor(p,referenceDevice(ctx));
  return scope==='device'?{...defaultsFor(p,ctx.unit),...p.User[ctx.user.id]}:p.Global;
}
export function ruleSummary(group,scope,ctx) {
  const [name,,keys]=groups.find(([name])=>name===group);
  const effective={...ruleBase(scope,ctx),...ctx.rules[scope]};
  if (!effective[name+'_enabled']) return 'Выключено';
  return keys.filter(k=>factor(k)===gb&&!k.endsWith('exit'))
    .map(k=>Number.isFinite(effective[k])?display(k,effective[k]):'—').join(' / ');
}
function rule(scope,group,ctx) {
  const [name,title,keys]=group;
  const patch=ctx.rules[scope], base=scope==='server'?{}:ruleBase(scope,ctx);
  const reset=scope==='device'?'Вернуть унаследованное значение':'Вернуть общее значение';
  const toggle=name+'_enabled';
  const field=key=>{
    const value=patch[key]??base[key];
    const attrs=`data-rule="${key}" data-scope="${scope}" aria-label="${title} · ${names[key]||'Включено'}"`;
    return `<div class="rule-field">
      <span>${names[key]||'Включено'}${scope==='server'?'':`<small>${esc(source(key,patch,scope,ctx))}</small>`}</span>
      ${typeof value==='boolean'?`<input type="checkbox" ${attrs}${checked(value)}>`:
        `<input type="number" min="${factor(key)===1?1:0.000000001}" step="${factor(key)===1?1:'any'}" ${attrs} required value="${value/factor(key)}"><span>${unit(key)}</span>`}
      ${scope==='server'?'':button(icon('refresh'),'inherit','plain',`data-scope="${scope}" data-key="${key}" title="${reset}" aria-label="${reset}" ${Object.hasOwn(patch,key)?'':'disabled'}`)}
    </div>`;
  };
  return `<details class="rule" data-group="${name}" data-section="${scope}-${name}" ${ctx.expandRule===name?'open':''}><summary>${title}
    <small>${ruleSummary(name,scope,ctx)}</small>
    </summary>${[toggle,...keys].map(field).join('')}
    ${scope==='server'&&name==='warn'&&ctx.spike>0?button('Взять порог из оповещений Telegram · '+decimal(ctx.spike,2)+' ГБ','telegram','plain'):''}</details>`;
}
export function editor(scope,ctx) {
  const ordered=ctx.expandRule?[...groups].sort(([a],[b])=>(b===ctx.expandRule)-(a===ctx.expandRule)):groups;
  const fields=ordered.map(g=>rule(scope,g,ctx)).join('');
  return scope==='server'?fields:fields+button(scope==='device'?'Вернуть значения пользователя':'Вернуть общие значения','inherit','plain',`data-scope="${scope}"`);
}

export function decision(o) {
  if (o.quality) return o.quality;
  const a=o.action;
  if (a?.Pause) return 'Пауза';
  if (a?.Down || a?.Up) return `Прогноз ↓ ${a.Down} · ↑ ${a.Up} Мбит/с`;
  if (o.warn || o.anomaly) return 'Предупреждение';
  return o.current?'Без превышений':'Замеры подтверждены';
}

export function observationRows(ctx,current) {
  const list=ctx.detail.observations.filter(o=>o.owner===ctx.user.id && !!o.current===current &&
    (!ctx.unit || o.scope==='device' && o.id===ctx.unit.id));
  return list.map((o,index)=>{
    const d=o.scope==='device' && lookup(ctx.data.devices,o.id);
    const usage=o.usage;
    const reason=(o.reasons||[]).map(v=>reasons[v] || v).join(' · ');
    return `<details class="observation" data-section="obs-${current}-${index}">
      <summary><span>${esc(d?.name || (o.scope==='budget'?'Общий бюджет':'Устройство №'+o.id))}
        <small>${stamp(o.ts)} · ${esc(decision(o))}</small></span><b>${o.quality?'—':bytes(usage.H24)}</b></summary>
      <p>${esc(reason || decision(o))}</p>
      ${!o.quality?hint('15 мин · '+bytes(usage.M15)+' / 1 ч · '+bytes(usage.M60)+' / 2 ч · '+bytes(usage.M120)+' / 24 ч · '+bytes(usage.H24)):''}
      ${o.review>o.ts?hint('Пересмотр '+stamp(o.review)):''}
      ${!ctx.unit&&d&&d.owner===ctx.user.id?button('Открыть устройство','find-device','plain',`data-id="${d.id}"`):''}
      </details>`;
  }).join('') || empty(current?'Пока нет прогнозов':'Пока нет записей');
}

export function limits(ctx) {
  const {data,detail,user,rules}=ctx;
  const all=owns(data,user), why=d=>exclusion(data,detail,user,d);
  const eligible=all.filter(d=>!why(d));
  const budgetReason=d=>exclusion(data,detail,user,d,'base');
  const members=all.filter(d=>!budgetReason(d)&&!rules.excluded[d.id]);
  const observed=detail.policy.Mode==='observe';
  const unlimited=isUnlimited(data,user,detail.policy);
  const banner=unlimited?`<div class="advice unlimited"><b>${user.id===data.system?'Постоянный безлимит':'Безлимит включён'}</b>
    <small>${user.id===data.system?'Служебная запись всегда исключена из ограничений трафика.':
      'Все текущие и новые устройства на всех серверах работают без ограничений трафика. Правила и суммарный бюджет сохранены.'}</small>
    <small>Учёт трафика продолжается. Срок доступа и число мест не меняются.</small></div>`:
    `<div class="advice"><b>${detail.policy.Mode==='throttle'?'На хабе включено замедление без блокировки':observed?'Наблюдение · без реальных ограничений':'Наблюдение выключено'}</b>
    <small>Подходят ${eligible.length} из ${all.length} устройств${detail.observedSince?' · замеры с '+stamp(detail.observedSince):''}</small></div>`;
  const devices=`<details data-section="members" class="panel-block"><summary>Устройства и исключения · ${all.length}</summary>
      ${all.map(d=>`<div class="line"><b>${esc(d.name)}</b><span>${esc(why(d) || (Object.keys(detail.policy.Device[d.id]||{}).length?'Свои правила':'Участвует'))}</span></div>`).join('')||empty('Устройств нет')}</details>`;
  const history=`<details class="panel-block" data-section="history"><summary>Журнал наблюдения</summary>${observationRows(ctx,false)}</details>`;
  if (unlimited && !ctx.dirty) return banner+devices+history;
  return `${banner}${devices}
    ${unlimited?hint('В форме остались несохранённые правки. Они будут действовать после возврата лимитов.'):''}
    <section class="panel-block"><h3>На каждое устройство</h3>
      ${hint('Каждое устройство наследует пороги своего сервера. Персональные значения устройства имеют приоритет.')}
      ${new Set(all.map(d=>d.host)).size>1?hint('Для сравнения здесь показаны общие значения хаба. Точные пороги видны в карточке устройства.'):''}
      ${editor('personal',ctx)}</section>
    <section class="panel-block"><label class="check"><input type="checkbox" data-budget${checked(rules.enabled)}><b>Суммарный бюджет</b></label>
      ${!rules.enabled?hint('Выключен. Устройства учитываются по отдельности.'):`
        <div class="line">Расход участников за сутки <b>${bytes(members.reduce((a,d)=>a+d.down+d.up,0))}</b></div>
        ${all.map(d=>`<label class="check"><input type="checkbox" data-member="${d.id}" ${budgetReason(d)?'disabled':checked(!rules.excluded[d.id])}>
          <span>${esc(d.name)}<small>${esc(budgetReason(d)||(rules.excluded[d.id]?'Исключено':'Участвует'))}</small></span></label>`).join('')}
        ${hint('Пороги суммы независимы от персональных правил.')}${editor('budget',ctx)}`}
    </section>
    ${unlimited?'':`<div class="panel-block"><h3>Прогнозы на момент снимка</h3>${observationRows(ctx,true)}</div>`}
    ${history}`;
}

// Проверяем пороги на подтверждённых окнах снимка. Это не пересчёт истории переходов.
export function prediction(p,u) {
  if (p.pause_enabled && u.H24>=p.pause_enter) return 'Порог паузы';
  if (p.long_enabled && u.H24>=p.long_enter) return 'Суточное превышение';
  if (p.short_enabled && (u.M15>=p.short15 || u.M60>=p.short60 || u.M120>=p.short120)) return 'Короткое превышение';
  if (p.warn_enabled && (u.M15>=p.warn15 || u.M60>=p.warn60)) return 'Предупреждение';
  return 'Измеренный расход ниже порогов';
}

export function compareOverrides(ctx,scope,before) {
  const changes=[];
  const patch=ctx.rules[scope],base=ruleBase(scope,ctx);
  const err=validate({...base,...patch});
  if (err) return {error:err[1],scope,key:err[0]};
  for (const [name,title,keys] of groups) {
    for (const key of [name+'_enabled',...keys]) {
      if (before[key]===patch[key]) continue;
      const old=before[key]??base[key], value=patch[key]??base[key];
      const subject={budget:'Бюджет',personal:'Устройства',device:ctx.unit?.name}[scope];
      changes.push(`${subject} · ${title} · ${names[key]||'Статус'} · ${display(key,old)} → ${display(key,value)} (${source(key,patch,scope,ctx)})`);
    }
  }
  return {changes};
}

export function checkRules(ctx) {
  const {data,detail,user,rules}=ctx;
  const p=detail.policy;
  const changes=[],predictions=[];
  const before=initialLimits(ctx);
  for (const scope of ['personal','budget']) {
    const result=compareOverrides(ctx,scope,before[scope]);
    if (result.error) return result;
    changes.push(...result.changes);
  }
  if (before.enabled!==rules.enabled) changes.push('Суммарный бюджет · '+(rules.enabled?'включить':'выключить'));
  const budget={M15:0,M60:0,M120:0,H24:0};
  let members=0,confirmed=0;
  for (const d of owns(data,user)) {
    const effective={...defaultsFor(p,d),...rules.personal,...p.Device[d.id]};
    const err=validate(effective);
    if (err) return {error:'Конфликт с правилом устройства «'+d.name+'». '+err[1],scope:'personal',key:err[0]};
    if (before.excluded[d.id]!==rules.excluded[d.id]) changes.push(d.name+(rules.excluded[d.id]?' · исключить из суммы':' · включить в сумму'));
    if (exclusion(data,detail,user,d,'base')) continue;
    const obs=detail.observations.find(o=>o.current && o.scope==='device' && o.id===d.id && o.owner===user.id);
    const fresh=obs && !obs.quality && data.at-obs.ts<=45 && p.Mode!=='off';
    predictions.push(d.name+' · '+(exclusion(data,detail,user,d)||(fresh?prediction(effective,obs.usage):'Нет подтверждённых данных')));
    if (rules.excluded[d.id]) continue;
    members++;
    if (fresh) {
      confirmed++;
      for (const k in budget) budget[k]+=obs.usage[k];
    }
  }
  if (isUnlimited(data,user,p)) predictions.push('Безлимит включён. Ограничения и бюджет не применяются.');
  else if (rules.enabled) predictions.push('Сумма · '+(members && members===confirmed?prediction({...p.Global,...rules.budget},budget):'Недостаточно подтверждённых данных'));
  return {changes,predictions};
}
