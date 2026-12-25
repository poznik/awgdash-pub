import {live} from './runtime.mjs';
import {esc,icon,bytes,clock,date} from './today-format.mjs';
import {button,checked,hint,options,stamp} from './user-fields.mjs';
import {eventLabels} from './journal-labels.mjs';
import {sections,kinds,thresholds,quietText,testDelivery} from './settings-model.mjs';

const marks={
  login:'M12 3 4 6v5c0 5 3 8 8 10 5-2 8-5 8-10V6z M9 12l2 2 4-5',
  notify:'M18 9a6 6 0 0 0-12 0c0 6-3 6-3 8h18c0-2-3-2-3-8 M10 20q2 2 4 0 M12 2v1',
  backup:'M4 4h16v5H4z M5 9v11h14V9 M10 13h4',
  about:'M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0 M12 11v5 M12 7.5v.3',
};
const when=t=>t?stamp(t):'Нет данных';
const type=k=>({full:'Полная копия',config:'Копия настроек'})[k]||'Тип не указан';
const fact=(k,v)=>`<div class="setting-fact"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;
const pill=(text,tone='')=>`<span class="setting-pill ${tone}">${esc(text)}</span>`;
const block=(title,body)=>`<section class="panel-block"><h3>${title}</h3>${body}</section>`;
const check=(key,label,on)=>`<label class="check"><input type="checkbox" name="${key}"${checked(on)}>${esc(label)}</label>`;
const timeText=(at,t)=>{
  const m=Math.floor((at-t)/60);
  if (!t) return 'Нет данных';
  if (m<1) return 'Меньше минуты назад';
  if (m<60) return m+' мин назад';
  if (m<1440) return Math.floor(m/60)+' ч '+m%60+' мин назад';
  return stamp(t);
};
function status(report) {
  if (!report) return ['Нет данных'];
  if (report.missing) return ['Не настроен','warn'];
  if (report.problem||report.retry||report.code) return ['Сбой отправки','warn'];
  if (report.pending) return ['Ожидают отправки','warn'];
  if (report.sent) return ['Отправка подтверждена','ok'];
  if(report.label)return [report.label];
  return ['Нет подтверждений'];
}
const secondLabel=s=>s==null?'Нет данных':s?'Включён':'Выключен';

export function settingCards(d) {
  const cfg=d.config, last=d.backup, report=d.delivery;
  function card(key,subtitle,label,body) {
    return `<a href="/settings#${key}" class="today-box settings-card" data-setting="${key}" aria-haspopup="dialog">
      <div class="settings-heading"><span class="setting-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${marks[key]}"/></svg></span>
        <h2>${sections[key]}</h2>${icon('right')}</div>
      <div class="setting-summary"><strong>${esc(subtitle)}</strong>${label}</div>
      <div class="setting-facts">${body}</div></a>`;
  }
  const backupState=last?pill(last.ok?'Успешно':'Ошибка',last.ok?'ok':'warn'):pill('Нет данных');
  return `<div class="settings-grid">
    ${card('login',d.name,d.signedOut?pill('Пример выхода'):pill('Администратор'),
      fact('Последний вход',when(d.last))+fact('Ключи входа',d.second===null?'Нет данных':d.keys.length)+
      fact('Второй фактор',secondLabel(d.second)))}
    ${card('notify','Telegram',!cfg.enabled?pill('Оповещения выключены'):pill(...status(report)),
      fact('В очереди',report?.pending??'Нет данных')+fact('Последняя отправка',timeText(d.at,report?.sent))+
      fact('Тихие часы',quietText(cfg)))}
    ${card('backup',last?type(last.kind):'Копий в журнале нет',backupState,
      fact('Последняя попытка',when(last?.ts))+fact('Файлы на хабе',d.files?.length??'Нет данных')+
      fact('Ежедневно','03:30 · '+(d.tz||'UTC')))}
    ${card('about',d.brand,pill(d.version||'Версия неизвестна'),
      fact(live?'Админка':'Адрес стенда',live?d.admin:'127.0.0.1:18888')+fact('Часовой пояс',live?d.tz:'UTC')+fact('Интервал опроса',live?d.sample:'15 с по умолчанию'))}
  </div>`;
}

export function settingsPage(d) {
  if (!d) return '<div class="empty"><p>Для настроек обновите локальный снимок.</p></div>';
  return `<div class="settings-screen">
    <div class="settings-top">
      <span class="snapshot">${icon('clock')}Снимок ${date(d.at)}, ${clock(d.at)} по UTC</span>
      <a href="/events?mode=actions&amp;actor=${live?"admin":"local"}&amp;range=all" data-route class="text-action">${live?"Действия администратора":"Действия на стенде"} ${icon('arrow')}</a>
    </div>
    <div class="settings-cards">${settingCards(d)}</div>
    <div class="settings-note" ${live?'hidden':''}>Изменения видны только в этой вкладке до перезагрузки. Рабочие серверы и учётные записи остаются без изменений.</div>
    <dialog class="user-sheet settings-sheet" aria-labelledby="settings-title"></dialog>
    <script type="application/json" id="settings-data">${JSON.stringify(d).replaceAll('<','\\u003c')}</script>
  </div>`;
}

const demo=(text)=>`<div class="advice"><b>Пример на стенде</b><small>${esc(text)}</small></div>`;
function sessions(d) {
  const session=(name,ip,start,active)=>`<div class="demo-session"><b>${name}</b><small>${ip}</small>
    ${fact('Вход',when(start))}${fact('Последняя активность',when(active))}
    ${fact('Действует до',when(start+30*86400))}</div>`;
  return `${hint('Вымышленные сеансы. Рабочие адреса и идентификаторы не загружаются.')}
    ${session('Этот компьютер · текущий','192.0.2.10',d.at-7200,d.at)}
    ${d.revoked?'':session('Телефон','192.0.2.20',d.at-172800,d.at-3100)+button('Закрыть остальные','revoke')}
    ${button('Выйти из примера','logout','plain')}`;
}

function security(d,ctx) {
  const info=ctx.access;
  if(!info) return hint('Загрузка сеансов…');
  const keys=d.keys.map((k,i)=>`<div class="line"><div><b>${esc(k.name)}</b>
    <small>${esc(k.domain)} · ${when(k.created)} · вход ${when(k.used)}</small></div>
    ${button('Удалить','remove-key','danger',`data-index="${i}"`)}</div>`).join('');
  const second=d.second?button('Выключить второй фактор','disable','danger'):info.secret?
    `<div class="setup-qr">${info.qr}</div>${hint('Отсканируйте QR в приложении или введите ключ вручную.')}
    <code>${esc(info.secret)}</code><form data-code-form><label>Код из приложения
    <input name="code" required maxlength="9" inputmode="numeric" autocomplete="one-time-code"></label>
    <button class="act primary" type="submit">Подтвердить</button></form>`:button('Настроить второй фактор','setup');
  const sessions=info.sessions.map(row=>`<div class="session-agent"><strong>${esc(row.ip)}${row.current?' · этот сеанс':''}</strong>
    <small>${esc(row.ua)}</small><small>Вход ${when(row.start)} · до ${when(row.end)}</small></div>`).join('');
  return block('Администратор',fact('Логин',d.name)+fact('Последний вход',when(d.last))+button('Выйти','logout'))+
    block('Ключи входа',keys+`<label>Имя ключа<input id="passkey-name" maxlength="32" placeholder="Например, ноутбук"></label>
    <button type="button" class="act primary" id="passkey-register" hidden>Добавить ключ</button>
    <p class="hint" id="passkey-note" hidden></p>`)+
    block('Второй фактор',fact('Состояние',secondLabel(d.second))+second)+
    block('Открытые сеансы · '+info.sessions.length,sessions+(info.sessions.length>1?button('Закрыть остальные','revoke','danger'):''))+
    block('Пароль',hint('Сменить пароль можно на сервере.')+'<code>awgdash admin passwd '+esc(d.name)+'</code>');
}

function login(d,ctx) {
  if (d.signedOut) return demo('Демонстрационный сеанс завершён. Вход на рабочую панель сохранён.')+button('Вернуться в пример','signin');
  const keys=d.keys.map((k,i)=>`<div class="setting-key">
    <div><b>${esc(k.name)}</b><small>Добавлен ${when(k.created)}</small>
    <small>${k.used?'Последний вход '+when(k.used):'Ещё не использовался'}</small></div>
    ${button('Удалить','remove-key','plain danger',`data-index="${i}" aria-label="Удалить ключ ${esc(k.name)}"`)}</div>`).join('');
  const keyForm=ctx.adding?`<form data-key-form><label>Название ключа
    <input type="text" name="keyName" required maxlength="32" autocomplete="off" placeholder="Например, ноутбук"></label>
    <div class="actions">${button('Отмена','cancel-key')}<button class="act primary" type="submit">Продолжить</button></div></form>`:
    button('Добавить ключ','add-key');
  const setup=ctx.setup?`<div class="setup-code">
    ${hint('Только для проверки формы. Используйте демонстрационный код ниже. Личный код вводить не нужно.')}
    <div class="setup-qr" role="img" aria-label="QR-код примера"></div>
    <small>Ввод вручную · временный ключ примера</small><code data-demo-key></code>
    <p>Код примера · <strong data-demo-code>…</strong></p>
    <form data-code-form><label>Шесть цифр из примера
      <input type="text" name="code" inputmode="numeric" autocomplete="off" maxlength="6" required pattern="[0-9]{6}"></label>
      <div class="actions">${button('Отмена','cancel-code')}<button class="act primary" type="submit">Включить</button></div></form>
    </div>`:d.second?button('Выключить второй фактор','disable','danger'):button('Настроить','setup');
  return `${demo('Действия с ключами и входом моделируются в этой вкладке. Имена ключей заменены.')}
    ${block('Ключи входа',keys+(keys?'':hint(d.second===null?'Список недоступен в снимке.':'Ключей пока нет.'))+keyForm)}
    ${block('Второй фактор',fact('Код из приложения',secondLabel(d.second))+setup)}
    ${block('Открытые сеансы',sessions(d))}
    ${block('Пароль',hint('Пароль меняется на сервере. В команде укажите логин администратора.')+
      '<code>awgdash admin passwd &lt;логин&gt;</code>')}`;
}

export function deliveryView(d,scenario) {
  const r=testDelivery(d,scenario);
  if (!r) return hint('История отправок недоступна.');
  if (r.missing) return `<div class="advice">${live?'Бот не настроен':'Пример · бот не настроен'}
    <small>На сервере не заданы токен и получатели Telegram. Проверьте конфигурацию оповещателя на хабе.</small></div>`;
  if(live)return fact('Telegram',r.label||'Нет данных')+fact('В очереди',r.pending)+fact('Последняя отправка',when(r.sent))+fact('Опрос команд',when(r.poll))+(r.problem?hint(r.problem):'')+(r.retry?fact('Следующая попытка',when(r.retry)):'');
  const error=r.code===429?'Telegram попросил отложить отправку':r.code?'Ошибка Telegram · '+r.code:'Отправка отложена';
  return `<div class="line"><b>Telegram</b>${pill(...status(r))}</div>
    ${r.retry||r.code?`<div class="advice">${esc(error)}<small>Следующая попытка · ${when(r.retry)}</small></div>`:''}
    ${fact('В очереди',r.pending)}${r.pending?fact('Старейшее сообщение',timeText(d.at,r.oldest)):''}
    ${fact('Последняя успешная отправка',when(r.sent))}
    ${fact('Опрос команд',r.poll?when(r.poll):'Нет данных в снимке')}
    ${hint('Пустая очередь означает, что нет ожидающих событий. Связь с ботом здесь не проверяется.')}`;
}
function notify(d,ctx) {
  const cfg=d.config;
  const hours=Array.from({length:24},(_,i)=>[i,String(i).padStart(2,'0')+':00']);
  const delivery=live?deliveryView(d,'snapshot'):`<label>Состояние отправки<select data-delivery>
    ${options([['snapshot','Снимок хаба'],['failure','Пример сбоя'],['missing','Пример без настройки']],ctx.scenario)}</select></label>
    <div class="delivery-report">${deliveryView(d,ctx.scenario)}</div>`;
  const fields=Object.entries(thresholds).map(([key,[label,min,max]])=>`<label>${label}
    <input name="${key}" type="number" min="${min}" ${max?`max="${max}" step="1"`:'step="any"'}
      value="${esc(cfg[key])}" inputmode="${max?'numeric':'decimal'}"></label>`).join('');
  return `${block('Отправка в Telegram',delivery)}
    ${d.defaults?hint('В снимке нет полной настройки. Для примера взяты стандартные значения.'):''}
    <form data-notifications novalidate>
    ${block('Когда сообщать',check('enabled','Сообщать о событиях',cfg.enabled)+check('quiet','Тихие часы',cfg.quiet)+
      `<div class="settings-fields" data-hours ${cfg.quiet?'':'hidden'}>
        <label>С<select name="from">${options(hours,cfg.from)}</select></label>
        <label>До<select name="to">${options(hours,cfg.to)}</select></label></div>
      ${hint('Часовой пояс — '+(d.tz||'UTC')+'. Критические события приходят и в тихие часы.')}`)}
    ${block('Пороги',`<div class="settings-fields">${fields}</div>
      ${hint('Ноль отключает проверку часового всплеска. При отсутствии подключений за 15 минут учитываем число активных устройств за сутки.')}`)}
    ${block('Виды событий',kinds.map(k=>check(k,eventLabels[k],!cfg.off.includes(k))).join(''))}
    </form>`;
}

function backup(d,ctx) {
  const result=ctx.demoResult;
  const files=d.files?.map(f=>`<div class="setting-key"><div><b>${type(f.kind)} · ${when(f.ts)}</b>
    <small>${esc(f.name)}</small></div><b>${bytes(f.size,true)}</b></div>`).join('');
  const key=ctx.scenario!=='no-key';
  return `${block('Копии на хабе',
    fact('Последний результат',d.backup?type(d.backup.kind)+' · '+(d.backup.ok?'Успешно':'Ошибка')+' · '+when(d.backup.ts):'Нет данных')+
    fact('Шифрование файлов',live?(d.encrypted?'age':'Нет ключа'):d.files?.length?'age':'Нет данных')+
    fact('Отправка по SCP',live&&!d.scp?'Выключена':d.scpError?'Последняя ошибка · '+when(d.scpError):'Состояние неизвестно')+
    hint('Каталог · '+(live?d.dir:'/var/lib/awgdash')+'/backups')+
    hint('Настройки ежедневно в 03:30 и через 5 минут после изменений. Полная копия по воскресеньям в 03:40. Часовой пояс — '+(d.tz||'UTC')+'.'))}
    ${live?block('Новая копия',button('Создать копию настроек','create-backup','primary',d.encrypted?'':'disabled')+(d.encrypted?'':hint('На хабе не настроен ключ шифрования age.'))):block('Проверка создания',`<label>Сценарий стенда<select data-backup-case>
      ${options([['success','Ключ задан'],['no-key','Нет ключа шифрования'],['failure','Ошибка записи']],ctx.scenario)}</select></label>
      ${hint(key?'Операция имитируется. Файл не создаётся и никуда не отправляется.':'Для создания копии на сервере нужен публичный ключ age.')}
      ${button('Создать копию настроек','create-backup','primary',key?'':'disabled')}
      ${result?`<div class="advice" role="status">${result.ok?`Пример · ${esc(result.name)}<small>${bytes(result.size,true)} · ${when(result.ts)}</small>`:esc(result.error)}</div>`:''}`)}
    <details class="panel-block" data-files><summary>Файлы на хабе${d.files?' · '+d.files.length:''}</summary>
      ${files||hint(d.files?'Каталог пуст.':'Список файлов недоступен.')}</details>
    <details class="panel-block"><summary>Проверка и восстановление</summary>
      ${hint('Для проверки на сервере без применения копии')}
      <code>awgdash backup verify &lt;файл&gt; --age-key &lt;путь к ключу&gt;</code>
      ${hint('Восстановление выполняется на чистом сервере от root.')}
      <code>awgdash restore &lt;файл&gt;</code></details>`;
}
function about(d) {
  return `${block('Название панели',`<form data-brand><label>Название
    <input name="brand" type="text" maxlength="32" value="${esc(d.brand)}" placeholder="awgdash" autocomplete="off"></label>
    ${hint('Очистите поле, чтобы вернуть название awgdash.')}
    <div class="brand-preview"><span data-preview>${esc(d.brand)}</span>${icon('right')}<b>Настройки</b></div></form>`)}
    ${live?block('Об этой установке',fact('Версия хаба',d.version)+fact('Админка',d.admin)+fact('Портал',d.portal)+fact('Часовой пояс',d.tz)+fact('Опрос',d.sample)+fact('Каталог данных',d.dir)+fact('Другие менеджеры пиров',d.managers||'Не заданы')):block('Об этой установке',fact('Версия хаба',d.version||'Нет данных')+fact('Локальный стенд','127.0.0.1:18888')+
      fact('Рабочая панель и портал','Адреса скрыты')+fact('Часовой пояс','UTC')+
      fact('Опрос по умолчанию','Каждые 15 с')+fact('Каталог данных','/var/lib/awgdash')+
      fact('Другие менеджеры пиров','Нет данных в снимке'))}`;
}

export function settingsDialog(d,ctx) {
  const {key}=ctx;
  const edit=key==='notify'||key==='about';
  const body=live && key==='login'?security(d,ctx):{login,notify,backup,about}[key](d,ctx);
  return `<div class="profile-main"><div class="profile-head"><div><h2 id="settings-title">${sections[key]}</h2>
    <div class="profile-statusline">${esc(key==='login'?d.name:d.brand)}${live?'':' · Только на стенде'}</div></div>
    ${button(icon('close'),'close','plain','aria-label="Закрыть"')}</div>
    <div class="profile-body">${body}</div><div class="profile-status" role="status" hidden></div>
    ${edit?`<div class="profile-footer"><span>${live?'Настройки хаба':'До перезагрузки'}</span>${button('Отмена','close')}
      ${button(key==='notify'?'Проверить изменения':'Сохранить','save','primary')}</div>`:''}
    </div><div class="profile-prompt" hidden></div>`;
}
