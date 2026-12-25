import {live,commit,post} from './runtime.mjs';
import {esc} from './today-format.mjs';
import {button,recordAction} from './user-fields.mjs';
import {sections,checkBrand,checkNotifications,saveNotifications,demoBackup} from './settings-model.mjs';
import {settingCards,settingsDialog,deliveryView} from './settings-view.mjs';

export function mountSettings(root) {
  const data=JSON.parse(root.querySelector('#settings-data').textContent);
  const dialog=root.querySelector('.settings-sheet');
  const find=selector=>dialog.querySelector(selector);
  const now=()=>Math.floor(Date.now()/1000);
  let ctx,confirm,backFocus,code,notice;
  function remember(kind,object='admin') {
    recordAction({kind,object});
    root.querySelector('.settings-cards').innerHTML=settingCards(data);
  }
  function message(text,error=false) {
    clearTimeout(notice);
    const status=find('.profile-status');
    status.hidden=false;
    status.classList.toggle('error',error);
    status.textContent=text;
    if (!error) notice=setTimeout(()=>status.hidden=true,4200);
  }
  function stopCode() {
    code?.stop();
    code=null;
  }
  function paint(focus,keep=true) {
    const top=keep?find('.profile-body')?.scrollTop:0;
    stopCode();
    dialog.innerHTML=settingsDialog(data,ctx);
    if (!dialog.open) dialog.showModal();
    if(live && ctx.key==='login')document.dispatchEvent(new Event('panel-login'));
    find('.profile-body').scrollTop=top||0;
    if (focus) find(focus)?.focus();
    else find('[data-do=close]').focus({preventScroll:true});
  }
  function hide() {
    stopCode();
    clearTimeout(notice);
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
    const card=ctx && root.querySelector(`[data-setting="${ctx.key}"]`);
    if (root.isConnected) card?.focus({preventScroll:true});
    ctx=null;
    confirm=null;
  }
  function restore() {
    const key=location.hash.slice(1);
    if (ctx) hide();
    if (!Object.hasOwn(sections,key)) return;
    ctx={key,scenario:key==='backup'?'success':'snapshot'};
    paint(null,false);
    if(live && key==='login'){
      const current=ctx;
      post('/panel/login').then(result=>{
        if(ctx!==current)return;
        ctx.access=result;
        paint(null,false);
      }).catch(err=>{if(ctx===current)message(err.message,true);});
    }
  }
  function dismiss() {
    const box=find('.profile-prompt');
    box.hidden=true;
    box.replaceChildren();
    find('.profile-main').inert=false;
    confirm=null;
    backFocus?.focus({preventScroll:true});
  }
  function ask(title,body,label,accept,danger=false,discard=false) {
    backFocus=document.activeElement;
    confirm=accept;
    const box=find('.profile-prompt');
    box.innerHTML=`<div role="alertdialog" aria-modal="true" aria-labelledby="settings-question">
      <h3 id="settings-question">${esc(title)}</h3>${body}
      <div class="actions">${button(label,'confirm',danger?'danger':'primary')}
        ${discard?button('Не сохранять','discard','danger'):''}
        ${button(discard?'Продолжить редактирование':'Отмена','cancel')}</div></div>`;
    find('.profile-main').inert=true;
    box.hidden=false;
    find('[data-do=cancel]').focus();
  }
  function close() {
    const back=history.state?.setting;
    hide();
    if (back) history.back();
    else history.replaceState(null,'','/settings');
  }
  function requestClose() {
    if (confirm) return dismiss();
    if (!ctx.dirty) return close();
    ask('Сохранить изменения?',live?'<p>Сохранить настройки на хабе?</p>':'<p>Правки останутся в этой вкладке до перезагрузки.</p>',
      ctx.key==='notify'?'Проверить изменения':'Сохранить',()=>save(true),false,true);
  }
  function save(leave=false) {
    const about=ctx.key==='about';
    for (const input of dialog.querySelectorAll('input[type=number]')) {
      if (!input.validity.badInput) continue;
      input.focus();
      return message('Введите число.',true);
    }
    const result=about?checkBrand(find('[name=brand]').value):
      checkNotifications(data.config,new FormData(find('[data-notifications]')));
    if (result.error) {
      message(result.error,true);
      if (result.key||about) find(`[name="${result.key||'brand'}"]`)?.focus();
      return;
    }
    function done() {
      ctx.dirty=false;
      if (leave) return close();
      paint(null,false);
      message('Сохранено в этой вкладке');
    }
    if (about) {
      if(live)return commit('/settings/brand',{brand:result.value},message);
      if (data.brand!==result.value) {
        data.brand=result.value;
        document.dispatchEvent(new CustomEvent('settings-brand',{detail:data.brand}));
        remember('panel.brand','panel');
      }
      done();
      return;
    }
    ask('Изменения оповещений',`<ul>${result.changes.map(text=>`<li>${esc(text)}</li>`).join('')}</ul>
      ${live?'':'<p class="hint">Настройки изменятся только на стенде. Сообщения в Telegram не отправляются.</p>'}`,'Сохранить',()=>{
      if(live){
        const v=result.value;
        return commit('/settings/notify',{enabled:v.enabled,quiet:v.quiet,quiet_from:v.from,quiet_to:v.to,
          disk_high:v.disk,mem_high:v.mem,load_high:v.load,spike_gb:v.spike,drought_min:v.drought,
          ...Object.fromEntries(v.off.map(k=>['off_'+k,true]))},message);
      }
      data.config=result.value;
      data.defaults=false;
      saveNotifications(data.at,data.config);
      remember('settings.notify','settings');
      done();
    });
  }

  function loginAction(kind,text,focus) {
    ctx.adding=false;
    ctx.setup=false;
    remember(kind);
    paint(focus);
    message(text);
  }
  async function setup() {
    ctx.setup=true;
    ctx.adding=false;
    paint('[name=code]');
    const box=find('.setup-code');
    try {
      const {startExample}=await import('./settings-code.mjs');
      if (!box.isConnected) return;
      const running=await startExample(box);
      if (box.isConnected) code=running;
      else running.stop();
    } catch {
      if (box.isConnected) message('Не удалось подготовить пример. Отмените настройку и повторите.',true);
    }
  }
  dialog.addEventListener('submit',async e=>{
    e.preventDefault();
    if (e.target.matches('[data-key-form]')) {
      const name=find('[name=keyName]').value.trim();
      if (!name || data.keys.some(k=>k.name.toLowerCase()===name.toLowerCase())) {
        find('[name=keyName]').focus();
        return message('Укажите уникальное название ключа.',true);
      }
      return ask('Подтверждение на устройстве',`<p>Пример регистрации ключа «${esc(name)}». Системный запрос входа не вызывается.</p>`,'Подтвердить на стенде',()=>{
        data.keys.push({name,created:now()});
        loginAction('admin.passkey_add','Ключ добавлен в пример','[data-do=add-key]');
      });
    }
    if (e.target.matches('[data-code-form]')) {
      if(live)return commit('/settings/totp/enable',{code:find('[name=code]').value},message);
      const current=code;
      if (!current) return message('Дождитесь кода примера.',true);
      const valid=await current.verify(find('[name=code]').value);
      if (code!==current) return;
      if (!valid) {
        find('[name=code]').select();
        return message('Код не совпал. Введите шесть цифр из примера.',true);
      }
      data.second=true;
      loginAction('admin.totp_enabled','Второй фактор включён в примере','[data-do=disable]');
      return;
    }
    save();
  });
  dialog.addEventListener('input',e=>{
    const field=e.target;
    if (!field.closest('[data-notifications],[data-brand]')) return;
    ctx.dirty=true;
    find('.profile-status').hidden=true;
    if (field.name==='brand') find('[data-preview]').textContent=field.value.trim()||'awgdash';
    if (field.name==='quiet') find('[data-hours]').hidden=!field.checked;
  });
  dialog.addEventListener('change',e=>{
    if (e.target.hasAttribute('data-delivery')) {
      ctx.scenario=e.target.value;
      find('.delivery-report').innerHTML=deliveryView(data,ctx.scenario);
    }
    if (e.target.hasAttribute('data-backup-case')) {
      ctx.scenario=e.target.value;
      ctx.demoResult=null;
      paint('[data-backup-case]');
    }
  });
  dialog.addEventListener('cancel',e=>{e.preventDefault();requestClose();});
  dialog.addEventListener('click',e=>{
    if (e.target===dialog && e.clientX<dialog.getBoundingClientRect().left) return requestClose();
    const b=e.target.closest('button[data-do]');
    if (!b || b.disabled) return;
    const index=Number(b.dataset.index);
    if(live){
      switch(b.dataset.do){
        case 'setup':return commit('/settings/totp/new',{},message);
        case 'remove-key':return ask('Удалить ключ «'+data.keys[index].name+'»?','<p>Вход с этим ключом станет недоступен.</p>','Удалить',()=>commit('/settings/passkeys/'+data.keys[index].id+'/delete',{},message),true);
        case 'disable':return ask('Выключить второй фактор?','<p>Для входа будет достаточно пароля.</p>','Выключить',()=>commit('/settings/totp/disable',{},message),true);
        case 'revoke':return ask('Закрыть все сеансы кроме текущего?','','Закрыть остальные',()=>commit('/settings/sessions/revoke',{},message),true);
        case 'logout':return ask('Выйти из панели?','','Выйти',()=>{
          const form=document.createElement('form');
          form.method='post';form.action='/logout';
          const token=document.createElement('input');token.name='csrf';token.type='hidden';
          token.value=document.querySelector('meta[name=csrf]').content;form.append(token);
          document.body.append(form);form.submit();
        });
        case 'create-backup':return commit('/settings/backup/now',{kind:'config'},message);
      }
    }
    switch (b.dataset.do) {
      case 'close':return requestClose();
      case 'cancel':return dismiss();
      case 'discard':return close();
      case 'confirm':{const action=confirm;dismiss();return action();}
      case 'save':return save();
      case 'add-key':ctx.setup=false;ctx.adding=true;return paint('[name=keyName]');
      case 'cancel-key':ctx.adding=false;return paint('[data-do=add-key]');
      case 'remove-key':return ask('Удалить ключ «'+data.keys[index].name+'»?',
        '<p>В примере вход с этим ключом станет недоступен. Ключ на устройстве сохранится.</p>','Удалить',()=>{
          data.keys.splice(index,1);
          loginAction('admin.passkey_delete','Ключ удалён из примера','[data-do=add-key]');
        },true);
      case 'setup':return setup();
      case 'cancel-code':ctx.setup=false;return paint('[data-do=setup]');
      case 'disable':return ask('Выключить второй фактор?',
        '<p>В примере при входе по паролю код из приложения больше не потребуется.</p>','Выключить',()=>{
          data.second=false;
          loginAction('admin.totp_reset','Второй фактор выключен в примере','[data-do=setup]');
        },true);
      case 'revoke':return ask('Закрыть остальные сеансы?',
        '<p>Сеанс телефона в примере завершится. Текущий сеанс останется открытым.</p>','Закрыть остальные',()=>{
          data.revoked=true;
          loginAction('admin.sessions_revoked','Остался только текущий сеанс примера','[data-do=logout]');
        },true);
      case 'logout':return ask('Выйти из примера?','<p>Завершится только сеанс стенда. Изменения в этой вкладке сохранятся.</p>','Выйти',()=>{
        data.signedOut=true;
        loginAction('admin.logout','Вы вышли из примера','[data-do=signin]');
      });
      case 'signin':
        data.signedOut=false;
        loginAction('admin.login','Пример сеанса открыт','[data-do=add-key]');
        return;
      case 'create-backup': {
        const sample=demoBackup(data,ctx.scenario,now());
        ctx.demoResult=sample;
        remember('backup.now','backup');
        paint('[data-do=create-backup]');
        return;
      }
    }
  });
  root.addEventListener('click',e=>{
    const card=e.target.closest('[data-setting]');
    if (!card||e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey) return;
    e.preventDefault();
    history.pushState({setting:true},'',card.href);
    restore();
  });
  root.addEventListener('before-restore',e=>{
    if (!ctx?.dirty) return;
    e.preventDefault();
    history.pushState({setting:true},'','/settings#'+ctx.key);
    requestClose();
  });
  root.addEventListener('leave-view',hide);
  root.addEventListener('restore-view',restore);
  if (root.isConnected) restore();
}
