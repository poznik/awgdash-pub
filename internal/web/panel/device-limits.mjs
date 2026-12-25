import {esc,bytes,decimal,clock} from './today-format.mjs';
import {button,checked,options,hint,iso} from './user-fields.mjs';
import {compareOverrides,exclusion,editor,decision,ruleBase,source,observationRows,prediction} from './user-limits.mjs';
import {fact,fullTime} from './device-settings.mjs';
import {auditRows} from './user-settings.mjs';
import {isUnlimited} from './limit-policy.mjs';

const windows=[['M15','15 минут'],['M60','1 час'],['M120','2 часа'],['H24','24 часа'],['Today','С полуночи']];
const thresholds=[
  ['warn','warn15','M15','Предупреждение'],['warn','warn60','M60','Предупреждение'],
  ['short','short15','M15','Короткое превышение'],['short','short60','M60','Короткое превышение'],
  ['short','short120','M120','Короткое превышение'],['long','long_enter','H24','Суточное превышение'],
  ['pause','pause_enter','H24','Пауза'],
];

export function deviceRules(ctx) {
  const {policy}=ctx.detail, id=ctx.unit.id, e=ctx.detail.exempt[id];
  return {device:{...policy.Device[id]},excluded:!!policy.BudgetExcluded[id],
    exception:e && (e.always||e.until>ctx.data.at)?{...e}:null};
}

function measurements(ctx) {
  const {data,user,detail,unit:d}=ctx;
  const obs=detail.observations.find(o=>o.current && o.scope==='device' && o.id===d.id && o.owner===user.id);
  const reason=exclusion(data,detail,user,d,'usage') || (detail.policy.Mode==='off'?'Наблюдение выключено':'');
  const unavailable=reason || (!obs?'Ещё нет подтверждённых замеров':obs.quality || (data.at-obs.ts>45?'Замеры устарели':''));
  return {obs,reason,unavailable};
}

// Ближайший порог — наименьший остаток в байтах среди включённых окон.
export function closest(ctx,usage) {
  const rules={...ruleBase('device',ctx),...ctx.rules.device};
  return thresholds.filter(([group])=>rules[group+'_enabled']).map(([,key,window,name])=>({
    key,name,window:windows.find(([id])=>id===window)[1],threshold:rules[key],
    left:rules[key]-usage[window],source:source(key,ctx.rules.device,'device',ctx),
  })).sort((a,b)=>a.left-b.left)[0];
}
export function exceptionDraft(at) {
  return {draft:true,mode:'hour',end:iso(at+3600)+'T'+clock(at+3600),reason:'',budget:false};
}
function duration(e) {
  return e.always?'До конца текущего превышения':'До '+fullTime(e.until)+' по UTC';
}
function exceptionForm(ctx,reason) {
  const e=ctx.rules.exception;
  if (!e) return reason?hint(reason):button('Временное исключение','add-exception');
  if (!e.draft) return `<h3>Временное исключение</h3>
    ${fact('Срок',duration(e))}${fact('Причина',e.reason || 'Не указана')}
    ${hint(e.budget?'Распространяется и на бюджет владельца.':'На бюджет владельца не распространяется.')}
    ${button('Снять исключение','end-exception')}`;
  return `<h3>Временное исключение</h3>
    <label>Срок<select data-ex="mode">${options([['hour','На час'],['date','До даты и времени'],['clear','До конца текущего превышения']],e.mode)}</select></label>
    <label ${e.mode==='date'?'':'hidden'}>Дата и время по UTC<input type="datetime-local" data-ex="end" value="${esc(e.end)}"></label>
    <label>Причина<textarea rows="2" maxlength="500" required data-ex="reason">${esc(e.reason)}</textarea></label>
    <label class="check"><input type="checkbox" data-ex="budget"${checked(e.budget)}>Распространить на бюджет владельца</label>
    ${button('Отменить исключение','end-exception','plain')}`;
}

export function deviceLimits(ctx) {
  const {data,detail,user,unit:d,rules}=ctx;
  const {obs,reason,unavailable}=measurements(ctx);
  const p=detail.policy, effective={...ruleBase('device',ctx),...rules.device};
  const unlimited=isUnlimited(data,user,p);
  const current=unavailable||unlimited?null:closest(ctx,obs.usage);
  const joined=p.BudgetEnabled[user.id]&&!rules.excluded&&!reason;
  const forecast=unlimited?'Безлимит пользователя':reason || (rules.exception?'Временное исключение':unavailable ||
    (p.edited || Object.keys(rules.device).length || Object.keys(p.User[user.id]||{}).length || ctx.dirty?
      prediction(effective,obs.usage):decision(obs)));
  const origin=ctx.fromLimits;
  const edit=`<section class="panel-block"><h3>Правила устройства</h3>
      ${hint('У каждого поля указан источник. Очистите переопределение кнопкой рядом с полем.')}
      ${editor('device',{...ctx,expandRule:origin?.group})}</section>`;
  const applied=detail.speed?.active?.[d.id];
  const status=detail.policy.Mode!=='throttle'?'Наблюдение · без реальных ограничений':
    !detail.speed?.ok || data.at-detail.speed.at>45?'Нет свежего подтверждения скорости':
    applied?.owner===user.id?'Установлено ↓ '+applied.down+' ↑ '+applied.up+' Мбит/с':'Скорость не ограничена';
  const exception=unlimited?'':`<section class="panel-block">${exceptionForm(ctx,reason)}
      ${hint('Учёт трафика продолжается. Исключение снимает действие правил, но не меняет состав бюджета.')}</section>`;
  return `${origin?.message?`<div class="advice">${esc(origin.message)}</div>`:''}
    ${unlimited?`<div class="advice unlimited"><b>Безлимит пользователя</b>
      <small>${user.id===data.system?'У служебной записи нет ограничений трафика.':'Ограничения и суммарный бюджет приостановлены. Правила будут действовать после возврата лимитов в карточке владельца.'}</small></div>`:''}
    ${origin?edit+exception:''}
    <div class="advice"><b>${esc(reason||status)}</b>
    <small>${obs?'Состояние на '+fullTime(obs.ts):'Нет прогноза для этого профиля'}</small></div>
    <section class="panel-block"><h3>Подтверждённый расход</h3>
      <div class="usage-grid">${windows.map(([key,title])=>`<span>${title}<b>${unavailable?'—':bytes(obs.usage[key],true)}</b></span>`).join('')}</div>
      ${unavailable?hint(unavailable):hint('Скачано и отдано с начала наблюдения '+fullTime(detail.observedSince)+'.')}
      ${current?`<div class="device-next"><b>${current.left<=0?'Порог достигнут':'До порога · '+bytes(current.left,true)}</b>
        <small>${current.name} · ${decimal(current.threshold/1e9,2)} ГБ за ${current.window} · ${esc(current.source)}</small></div>`:''}
      ${fact('Прогноз',forecast)}
      ${obs?.review>obs?.ts?fact('Пересмотр',fullTime(obs.review)):''}
      ${hint('Для оценки роста относительно нормы нужно 7 полных дней истории.')}
    </section>
    <section class="panel-block"><h3>Бюджет владельца</h3>
      ${hint(unlimited?'Суммарный бюджет не применяется.':!p.BudgetEnabled[user.id]?'У владельца общий бюджет выключен.':joined?'Устройство входит в сумму.':'Устройство не входит в сумму.')}
      <label class="check"><input type="checkbox" data-exclude ${checked(rules.excluded)} ${reason||unlimited?'disabled':''}>Исключить из суммарного бюджета</label>
    </section>
    ${origin?'':exception+edit}
    <details class="panel-block" data-section="unit-log"><summary>Журнал устройства</summary>
      <div class="line"><h4>Действия</h4>${button('Весь журнал','all-log','plain')}</div>
      ${auditRows(ctx,detail.log.filter(a=>a.owner===user.id && a.device===d.id))}
      <h4>Наблюдение за трафиком</h4>
      ${observationRows(ctx,false)}</details>`;
}

export function checkDevice(ctx) {
  const before=deviceRules(ctx), {rules,data}=ctx;
  const result=compareOverrides(ctx,'device',before.device);
  if (result.error) return result;
  const {changes}=result;
  if (rules.excluded!==before.excluded) changes.push(rules.excluded?'Исключить из бюджета':'Вернуть в бюджет');
  let exception=rules.exception;
  if (exception?.draft) {
    const e=exception;
    const until=e.mode==='clear'?null:e.mode==='hour'?data.at+3600:Date.parse(e.end+':00+00:00')/1000;
    if (e.mode==='date' && !(until>data.at)) return {error:'Срок должен быть позже времени снимка.',field:'end'};
    if (!e.reason.trim() || new TextEncoder().encode(e.reason.trim()).length>1000) return {error:'Укажите причину исключения до 1000 байт.',field:'reason'};
    exception={until,always:e.mode==='clear',reason:e.reason.trim(),budget:e.budget};
    changes.push(duration(exception)+' · '+exception.reason+(e.budget?' · включая бюджет':''));
  } else if (!exception && before.exception) changes.push('Снять исключение');
  const {obs,unavailable}=measurements(ctx);
  const message=isUnlimited(data,ctx.user,ctx.detail.policy)?'Безлимит пользователя':
    exception?'Временное исключение':unavailable || prediction({...ruleBase('device',ctx),...rules.device},obs.usage);
  return {changes,exception,predictions:[ctx.unit.name+' · '+message]};
}

export function applyDeviceRules(ctx,check) {
  const {detail,rules,unit}=ctx;
  detail.policy.Device[unit.id]={...rules.device};
  detail.policy.BudgetExcluded[unit.id]=rules.excluded;
  if (check.exception) detail.exempt[unit.id]=check.exception;
  else delete detail.exempt[unit.id];
}
