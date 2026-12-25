import {live,post,commit,ruleRequest} from './runtime.mjs';
import {esc,icon} from './today-format.mjs';
import {normalizeName} from './device-names.mjs';
import {tabs,button,active,accessLabel,readLocal,lookup,owns,addLog,empty,hint} from './user-fields.mjs';
import {devices,deviceRows} from './user-devices.mjs';
import {trafficState,loadHistory,graph,barInfo} from './user-traffic.mjs';
import {access,settings,moveView,demoLink,message} from './user-settings.mjs';
import {limits,initialLimits,checkRules,inputValue,ruleSummary,source} from './user-limits.mjs';
import {deviceTabs,configView,variant,paintCode,downloadConfig} from './device-config.mjs';
import {deviceHead,settingsView,updateDefaults,validateSettings} from './device-settings.mjs';
import {deviceTraffic} from './device-traffic.mjs';
import {deviceLimits,deviceRules,checkDevice,applyDeviceRules,exceptionDraft} from './device-limits.mjs';
import {attachPolicy,isUnlimited,toggleUnlimited} from './limit-policy.mjs';

const filters=()=>({query:'',node:'',order:'nodes'});
const tabsWithForms=['access','settings','limits'];
const byId=id=>`[data-gear="${id}"] .gear-main`;
const list=items=>`<ul>${items.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`;

export function userPanel(root,data,host) {
  const dialog=document.createElement('dialog');
  dialog.className='user-sheet';
  dialog.setAttribute('aria-labelledby','profile-name');
  root.append(dialog);
  const find=sel=>dialog.querySelector(sel);
  const cache=new Map();
  const rulesFor=view=>view.unit?deviceRules(view):initialLimits(view);
  let ctx,detail,returnFocus,confirmAction,discardAction,timer,sequence=0,pinned;
  const dirty=()=>{ctx.dirty=true;find('.profile-footer')?.removeAttribute('hidden');};
  function notify(text,error=false) {
    clearTimeout(timer);
    const status=find('.profile-status');
    if (!status) return;
    status.hidden=false;
    status.textContent=text;
    status.classList.toggle('error',error);
    if (!error) timer=setTimeout(()=>status.hidden=true,4000);
  }
  function ask(title,body,label,accept,danger=false,discard=null) {
    const box=find('.profile-prompt');
    returnFocus=document.activeElement;
    confirmAction=accept;
    discardAction=discard;
    box.innerHTML=`<div role="alertdialog" aria-modal="true" aria-labelledby="prompt-title">
      <h3 id="prompt-title">${esc(title)}</h3>${body}
      <div class="actions">${button(label,'confirm',danger?'danger':'primary')}
        ${discard?button('Не сохранять','discard','danger'):''}
        ${button(discard?'Продолжить редактирование':'Отмена','cancel')}</div></div>`;
    find('.profile-main').inert=true;
    box.hidden=false;
    box.querySelector('[data-do=cancel]').focus();
  }
  function dismiss() {
    find('.profile-prompt').hidden=true;
    find('.profile-main').inert=false;
    returnFocus?.focus({preventScroll:true});
  }
  function guard(next) {
    if (!ctx.dirty) return next();
    ask('Сохранить изменения?',hint(live?'Сохранить введённые данные на хабе?':'Правки останутся только в этой вкладке.'),'Сохранить',
      ()=>save(next),false,()=>{ctx.dirty=false;ctx.rules=rulesFor(ctx);draw(true);next();});
  }
  function address(push=false) {
    if (host.fromPeer) return;
    const {tab,user,unit,trend}=ctx;
    const url=new URL(unit?'/devices/'+unit.id:'/users/'+user.id,location.origin);
    if (tab==='traffic') {
      for (const key of ['range','group','dir','from','to','device','part']) {
        if ((key==='from'||key==='to') && trend.range!=='custom') continue;
        if (unit && key==='device') continue;
        if (trend[key]) url.searchParams.set(key,trend[key]);
      }
    }
    url.hash=tab;
    if (unit && ctx.endpoint) url.searchParams.set('ep',ctx.endpoint);
    if (user.local || unit?.local) {
      url.pathname='/users';
      url.searchParams.set('user',user.id);
      if (unit) url.searchParams.set('unit',unit.id);
    }
    if (push) history.pushState(unit?{unit:true,fromProfile:!!history.state?.profile}:{profile:true},'',url);
    else history.replaceState(history.state,'',url);
  }
  function close(skipHistory=false) {
    sequence++;
    if (dialog.open) dialog.close();
    if(live){dialog.replaceChildren();if(ctx)delete ctx.user.portalURL;}
    ctx=null;
    host.closed();
    if (!skipHistory && !host.fromPeer) {
      if (history.state?.unit && history.state.fromProfile) history.go(-2);
      else if (history.state?.profile || history.state?.fromJournal || history.state?.fromLimits) history.back();
      else history.replaceState(null,'','/users');
    }
  }
  function navigate(tab,id) {
    guard(()=>{
      ctx.scroll[ctx.tab]=find('.profile-body').scrollTop;
      ctx.tab=tab;
      ctx.sub=null;
      if (tab==='traffic' && id) {ctx.trend.device=id;ctx.trend.part=0;}
      address();
      draw(false,`[data-tab="${tab}"]`);
    });
  }
  function enterDevice(d,tab='config',direct=false) {
    if (!d || d.owner!==ctx.user.id || ctx.unit) return;
    const parent=ctx;
    if (!direct) {
      parent.scroll[parent.tab]=find('.profile-body').scrollTop;
      const focused=document.activeElement;
      const action=focused?.dataset.do;
      const gear=focused?.closest('[data-gear]');
      parent.from=gear&&action?`[data-gear="${d.id}"] [data-do="${action}"]`:
        action==='journal-device'||action==='find-device'?`[data-do="${action}"][data-id="${d.id}"]`:
        parent.tab==='traffic'?'[data-do=open-traffic]':byId(d.id);
      parent.openSections=[...dialog.querySelectorAll('details[open]')].map(el=>el.dataset.section);
    }
    const query=new URLSearchParams(location.search);
    if (direct && !host.fromPeer) {
      const part=location.pathname.split('/')[3];
      tab=location.hash.slice(1)||query.get('tab')||part;
      if (part==='traffic-policy') tab='limits';
      else if (!tab && query.has('range')) tab='traffic';
      if (!Object.hasOwn(deviceTabs,tab)) tab='config';
    }
    const trend=direct && tab==='traffic'?trafficState(data.at,query):
      parent.tab==='traffic'?{...parent.trend}:{...trafficState(data.at),range:'day'};
    trend.device=d.id;
    ctx={data,detail,user:parent.user,unit:d,parent,tab,trend,scroll:{},history:parent.history,
      fromJournal:direct && !host.fromPeer && history.state?.fromJournal,
      fromLimits:direct && !host.fromPeer && history.state?.fromLimits,
      endpoint:direct?Number(query.get('ep'))||0:0};
    ctx.rules=deviceRules(ctx);
    if (!direct) address(true);
    draw(false,`[data-tab="${tab}"]`);
  }
  function restoreParent() {
    const child=ctx;
    ctx=child.parent;
    ctx.rules=initialLimits(ctx);
    ctx.history=child.history;
    if (child.destination) ctx.tab=child.destination;
    if (ctx.tab==='access') ctx.reveal=true;
    if (ctx.trend.device && !owns(data,ctx.user).some(d=>d.id===ctx.trend.device)) ctx.trend.device=0;
    address();
    const focus=child.destination?'[aria-selected=true]':ctx.from;
    draw();
    for (const section of dialog.querySelectorAll('details')) {
      if (ctx.openSections?.includes(section.dataset.section)) section.open=true;
    }
    if (focus) find(focus)?.focus({preventScroll:true});
    find('.profile-body').scrollTop=ctx.scroll[ctx.tab]||0;
    if (ctx.tab==='devices' && (!ctx.from || child.destination)) {
      find(byId(child.unit.id))?.scrollIntoView({block:'nearest'});
    }
    if (child.afterReturn) child.afterReturn();
  }
  function leaveDevice(destination,afterReturn) {
    guard(()=>{
      if (host.fromPeer) {
        const id=ctx.user.id;
        close(true);
        if (destination) host.toUser(id,destination);
        return;
      }
      if ((ctx.fromJournal || ctx.fromLimits) && !destination) return history.back();
      ctx.destination=destination;
      ctx.afterReturn=afterReturn;
      if (history.state?.unit) history.back();
      else restoreParent();
    });
  }
  function issue(d) {
    if(live)return;
    d.demoIssues=(d.demoIssues||0)+1;
    addLog(detail,ctx.user,'device.config_issued',d.id);
  }
  function addDevice() {
    ctx.deviceFilter=filters();
    const parent=ctx;
    host.addDevice(ctx.user.id,d=>{
      if (ctx!==parent) return;
      ctx.history=null;ctx.rules=initialLimits(ctx);
      if (d) {
        d.created=Math.floor(Date.now()/1000);
        addLog(detail,ctx.user,'device.create',d.id);
      }
      draw(true,'[data-do=add-device]');
      if (d) enterDevice(d);
    });
  }
  function changed(action,device,owner=ctx.user) {
    addLog(detail,owner,action,device);
    ctx.dirty=false;
    ctx.rules=rulesFor(ctx);
    ctx.history=null;
    host.updated();
  }
  function body() {
    if (ctx.sub==='transfer'||ctx.sub==='merge') return moveView(ctx);
    if (ctx.sub==='removed') return `<div class="panel-block"><h3>Устройство в корзине</h3>
      ${hint('Срок восстановления — 30 дней. После восстановления устройство останется отключённым до включения.')}
      ${button('Восстановить','restore-device')}</div>`;
    if (ctx.sub==='deleted') return `<div class="panel-block"><h3>В корзине · ${esc(ctx.user.name)}</h3>
      ${hint('На стенде запись можно вернуть до перезагрузки. В рабочей панели срок восстановления — 30 дней.')}
      ${button('Восстановить','restore-user')}</div>`;
    if (ctx.unit) {
      if (ctx.tab==='config') return configView(ctx);
      if (ctx.tab==='settings') return settingsView(ctx);
      if (ctx.tab==='limits') return deviceLimits(ctx);
    }
    if (ctx.tab==='devices') return devices(ctx);
    if (ctx.tab==='access') return access(ctx);
    if (ctx.tab==='settings') return settings(ctx);
    if (ctx.tab==='limits') return limits(ctx);
    if (ctx.history) return ctx.unit?deviceTraffic(ctx):graph(ctx);
    const current=ctx;
    const rev=sequence;
    loadHistory(data,ctx.user,cache).then(history=>{
      if (current!==ctx || sequence!==rev) return;
      ctx.history=history;
      draw(true);
    }).catch(e=>{
      if (current===ctx && rev===sequence) find('.profile-body').innerHTML=empty(e.message)+button('Повторить','retry');
    });
    return empty('Загружаем историю…');
  }

  function userHead() {
    const {user,sub}=ctx;
    const unlimited=isUnlimited(data,user,detail.policy);
    const action=unlimited?'Вернуть лимиты':'Включить безлимит';
    return `<div class="profile-head user-head">
      <div><h2 id="profile-name">${esc(user.name)}</h2>
        <div class="profile-statusline">${sub==='deleted'?'В корзине':`<span class="${active(user,data.at)?'allowed':'denied'}">${accessLabel(user,data.at)}</span>
          <span>Занято ${owns(data,user).length} из ${user.max} мест</span>
          ${unlimited?'<span class="unlimited-badge">Безлимит</span>':''}`}</div></div>
      ${sub||user.id===data.system?'':button((unlimited?'':'<span aria-hidden="true">∞</span>')+action,
        'unlimited','unlimited-toggle',`title="${action} для всех устройств пользователя на всех серверах"`)}
      ${button(icon('close'),'close','plain','aria-label="Закрыть панель"')}
    </div>`;
  }
  async function switchUnlimited() {
    if (ctx.unit || ctx.sub || ctx.user.id===data.system) return;
    if(live){
      const current=ctx;
      try{
        const p=detail.policy;
        const value=!isUnlimited(data,ctx.user,p);
        const result=await post('/panel/rules',ruleRequest(p,'unlimited',ctx.user.id,{value}));
        p.Version=result.version;
        if(ctx!==current)return;
      }catch(err){return notify(err.message,true);}
    }
    const enabled=toggleUnlimited(ctx);
    if(!live)addLog(detail,ctx.user,enabled?'user.unlimited_on':'user.unlimited_off');
    if(!live)host.updated();
    // Переключатель действует сразу и не сбрасывает черновики в формах.
    const focus='[data-do=unlimited]';
    if (ctx.tab==='access' || ctx.tab==='settings' && ctx.dirty) {
      find('.user-head').outerHTML=userHead();
      find(focus).focus({preventScroll:true});
    } else draw(true,focus);
    if(live)return notify(enabled?'Безлимит включён для всех устройств':'Лимиты восстановлены');
    notify(enabled?'Безлимит включён для всех устройств на стенде':'Лимиты на стенде восстановлены');
  }

  function draw(keep=false,focus) {
    sequence++;
    pinned=null;
    const {tab,user,sub,unit}=ctx;
    // При догрузке истории не теряем фокус клавиатуры на активной вкладке.
    if (!focus && find('[role=tab]:focus')) focus=`[data-tab="${tab}"]`;
    const top=keep?find('.profile-body')?.scrollTop:ctx.scroll[tab];
    const sections=keep?[...dialog.querySelectorAll('details[open]')].map(el=>el.dataset.section):[];
    const paused=tab==='limits' && !unit && isUnlimited(data,user,detail.policy) && !ctx.dirty;
    const editable=!sub && !paused && tabsWithForms.includes(tab);
    const deleted=sub==='deleted'||sub==='removed';
    dialog.classList.toggle('unit-view',!!unit);
    dialog.innerHTML=`<div class="profile-main">
      ${unit?deviceHead(ctx):userHead()}
      ${deleted?'':`<div class="profile-tabs" role="tablist" aria-label="Разделы ${unit?'устройства':'пользователя'}">
        ${Object.entries(unit?deviceTabs:tabs).map(([key,label])=>`<button type="button" role="tab" id="user-tab-${key}" data-tab="${key}"
          aria-selected="${key===tab}" aria-controls="profile-content" tabindex="${key===tab?0:-1}">${label}</button>`).join('')}</div>`}
      <div class="profile-body" id="profile-content" role="tabpanel" ${deleted?'':`aria-labelledby="user-tab-${tab}"`}>${body()}</div>
      <div role="status" class="profile-status" hidden></div>
      <div class="profile-footer" ${editable?'':'hidden'}><span>${live?'Изменения на хабе':'Только на стенде'}</span>
        ${button('Отмена','undo')+button(tab==='limits'?'Проверить изменения':'Сохранить','save','primary')}</div>
      </div><div class="profile-prompt" hidden></div>`;
    for (const el of dialog.querySelectorAll('details')) if (sections.includes(el.dataset.section)) el.open=true;
    const area=find('.profile-body');
    area.scrollTop=top||0;
    if (!dialog.open) dialog.showModal();
    if (unit && tab==='config' && !sub && (ctx.variant.text || live && !ctx.variant.error)) {
      const rev=sequence;
      paintCode(dialog,ctx.variant).then(shown=>{if (shown && rev===sequence) issue(unit);});
    }
    const target=focus && find(focus);
    if (target) target.focus({preventScroll:true});
    const current=find('[aria-selected=true]');
    if (current && current.parentElement.scrollWidth>current.parentElement.clientWidth) current.scrollIntoView({block:'nearest',inline:'nearest'});
    if (ctx.tab==='limits' && ctx.budgetLink) {
      ctx.budgetLink=false;
      find('[data-budget]')?.scrollIntoView({block:'center'});
    }
  }

  async function open(id,direct=false,unit) {
    const user=lookup(data.users,id);
    if (!user) {host.closed();return;}
    if (direct && unit && ctx?.user===user && !ctx.unit && ctx.detail) {
      return enterDevice(unit,'config',true);
    }
    const params=direct?new URLSearchParams(location.search):new URLSearchParams();
    let tab=direct?location.hash.slice(1)||params.get('tab'):'devices';
    if (direct && /traffic-(policy|budget)$/.test(location.pathname)) tab='limits';
    else if (direct && (params.has('range') || params.has('device'))) tab='traffic';
    if (unit || !Object.hasOwn(tabs,tab)) tab='devices';
    ctx={user,data,tab,fromPeer:host.fromPeer,trend:trafficState(data.at,params),deviceFilter:filters(),scroll:{},
      budgetLink:direct && location.pathname.endsWith('/traffic-budget')};
    if (!owns(data,user).some(d=>d.id===ctx.trend.device)) ctx.trend.device=0;
    const rev=++sequence;
    if (!direct) address(true);
    if (!detail) {
      dialog.innerHTML=`<div class="profile-head"><h2 id="profile-name">${esc(user.name)}</h2>${button(icon('close'),'close','plain','aria-label="Закрыть"')}</div>
        <div class="profile-body">${empty('Открываем данные пользователя…')}</div>`;
      dialog.showModal();
      try {
        const info=await readLocal('/users/panel.json',data.at);
        if (sequence!==rev) return;
        detail=info;
        attachPolicy(data,detail);
        const byId=new Map(detail.devices.map(d=>[d.id,d]));
        for (const d of data.devices) Object.assign(d,byId.get(d.id));
      } catch (e) {
        if (rev===sequence) find('.profile-body').innerHTML=empty(e.message);
        return;
      }
    }
    host.prepareDetail?.(detail);
    ctx.detail=detail;
    ctx.rules=initialLimits(ctx);
    if (unit) return enterDevice(unit,'config',true);
    draw(false,`[data-tab="${tab}"]`);
  }

  function save(next) {
    const {user,rules,tab}=ctx;
    const done=(action)=>{
      changed(action,ctx.unit?.id);
      draw(true);
      notify('Сохранено на стенде');
      next?.();
    };
    if (tab==='limits') {
      const check=ctx.unit?checkDevice(ctx):checkRules(ctx);
      if (check.error) {
        const input=find(`[data-rule="${check.key}"][data-scope="${check.scope}"]`);
        if (input) {input.closest('details').open=true;input.focus();}
        if (check.field) find(`[data-ex="${check.field}"]`)?.focus();
        return notify(check.error,true);
      }
      const changes=check.changes.length?list(check.changes):hint('Нет изменений.');
      const predictions=check.predictions.length?list(check.predictions):hint('Нет подходящих устройств.');
      const info=`${changes}<h4>Сравнение с текущими замерами</h4>${predictions}
        ${hint('Проверка сравнивает расход на момент снимка с новыми порогами. Для оценки обычного расхода нужно 7 полных дней. Ограничения не применяются.')}`;
      ask('Проверка изменений',info,'Сохранить',()=>{
        if(live){
          const changes=ctx.unit?{device:rules.device,excluded:rules.excluded,owner:user.id}:{personal:rules.personal,budget:rules.budget,enabled:rules.enabled,members:rules.excluded};
          if(ctx.unit && (rules.exception?.draft || !rules.exception && detail.exempt[ctx.unit.id])) {
            changes.exception=check.exception||{};
          }
          return commit('/panel/rules',ruleRequest(detail.policy,ctx.unit?'device':'user',ctx.unit?.id||user.id,changes),notify);
        }
        if (ctx.unit) {
          applyDeviceRules(ctx,check);
          return done('device.limits');
        }
        const p=detail.policy;
        p.User[user.id]=rules.personal;
        p.Budget[user.id]=rules.budget;
        p.BudgetEnabled[user.id]=rules.enabled;
        Object.assign(p.BudgetExcluded,rules.excluded);
        done('user.limits');
      });
      return;
    }
    const form=find('form');
    if (!form.reportValidity()) return;
    const fields=new FormData(form);
    if (ctx.unit) {
      const values=Object.fromEntries([...fields].map(([k,v])=>[k,v.trim()]));
      const error=validateSettings(ctx,values);
      if (error) {
        form.elements[error[0]].focus();
        return notify(error[1],true);
      }
      if(live) return commit('/devices/'+ctx.unit.id+'/update',{...values,allowed_ips:values.allowed},notify);
      Object.assign(ctx.unit,values);
      return done('device.update');
    }
    if (tab==='settings') {
      const name=fields.get('name').trim();
      if (!name || data.users.some(u=>u.id!==user.id && normalizeName(u.name)===normalizeName(name))) {
        form.elements.name.focus();
        return notify(name?'Пользователь с таким именем уже есть.':'Введите имя пользователя.',true);
      }
      if(live) return commit('/users/'+user.id+'/update',{section:'identity',name,note:fields.get('note')},notify);
      user.name=name;
      user.note=fields.get('note').trim();
      done('user.update');
    } else {
      const value=fields.get('expires');
      const expires=value?Date.parse(value+'T23:59:59+00:00')/1000:null;
      const apply=()=>{
        if(live) return commit('/users/'+user.id+'/update',{section:'access',expires_at:value,max_devices:fields.get('max'),
          self_service:fields.has('self'),allowed_iface_present:true,allowed_iface:fields.getAll('allowed')},notify);
        Object.assign(user,{expires,max:+fields.get('max'),self:fields.has('self'),allowed:fields.getAll('allowed').join(',')});
        done('user.access');
      };
      if (expires && expires<data.at && active(user,data.at)) {
        ask('Срок уже истёк',hint('Пользователь потеряет доступ на всех устройствах.'),'Сохранить',apply,true);
      } else apply();
    }
  }
  function removeUser(user) {
    if(live)return commit('/users/'+user.id+'/delete',{},notify,'/users?trash=1');
    // Запись и устройства храним только для локальной отмены удаления.
    ctx.removed=owns(data,user);
    for (const d of ctx.removed) data.devices.splice(data.devices.indexOf(d),1);
    data.users.splice(data.users.indexOf(user),1);
    ctx.sub='deleted';
    changed('user.delete');
    draw();
  }
  function performMove() {
    const {plan,user}=ctx;
    if (!plan || plan.error) return;
    if (plan.needed>plan.to.max && !find('[data-raise]')?.checked) return notify('Подтвердите увеличение числа мест.',true);
    const retire=find('[data-retire]')?.checked;
    ask('Подтвердите перенос',hint(`Кому — ${plan.to.name}. Устройств — ${plan.list.length}. ${live?'Права определит новый владелец.':'Изменения действуют только в этой вкладке.'}`),'Подтвердить',()=>{
      if(live) return commit(ctx.sub==='merge'?'/users/'+user.id+'/merge':'/devices/'+ctx.device.id+'/move',
        {user_id:plan.to.id,raise_limit:plan.needed>plan.to.max,delete_emptied:retire},notify,'/users/'+plan.to.id);
      plan.to.max=Math.max(plan.to.max,plan.needed);
      for (const {d,name} of plan.list) {
        d.originalOwner??=d.owner;
        d.owner=plan.to.id;
        d.name=name;
        addLog(detail,plan.to,'device.move',d.id);
      }
      changed(ctx.sub==='merge'?'user.merge':'device.move',ctx.device?.id);
      if (retire) return removeUser(user);
      if (ctx.unit) return leaveDevice('devices',()=>notify('Устройство передано на стенде'));
      ctx.sub=null;
      ctx.expanded=null;
      draw();
      notify('Устройства переданы на стенде');
    });
  }

  function accountAction(action) {
    const u=ctx.user,gear=owns(data,u);
    const apply=(type,text)=>{
      changed(type);
      draw(true);
      notify(text);
    };
    if (action==='rotate-link') {
      ask(u.shared?'Перевыпустить ссылку?':'Выдать ссылку?',hint('Прежняя ссылка перестанет работать. Выданные VPN-конфигурации сохранятся.'),'Подтвердить',()=>{
        if(live)return commit('/users/'+u.id+'/link',{},notify);
        u.shared=true;
        u.revision=(u.revision||0)+1;
        ctx.reveal=true;
        apply('user.link','Ссылка обновлена');
      });
    } else if (action==='toggle-user') {
      const enable=u.status==='disabled';
      const usable=d=>d.status!=='disabled' && (!u.expires||u.expires>data.at) && lookup(data.interfaces,d.interface);
      const names=list=>list.map(d=>d.name).join(', ')||'нет';
      const info=enable?hint('Вернутся в работу — '+names(gear.filter(usable)))+
        hint('Останутся отключёнными — '+names(gear.filter(d=>!usable(d)))):
        hint(`Устройств с активным профилем — ${gear.filter(usable).length} из ${gear.length}. Доступ прекратится, ключи сохранятся.`);
      ask(enable?'Включить пользователя?':'Отключить пользователя?',info+(live?'':hint('Только в локальной копии.')),enable?'Включить':'Отключить',()=>{
        if(live)return commit('/users/'+u.id+'/status',{status:enable?'active':'disabled'},notify);
        u.status=enable?'active':'disabled';
        ctx.reveal=false;
        apply('user.'+u.status,accessLabel(u,data.at));
      },!enable);
    } else if (action==='delete-user' && u.id!==data.system) {
      ask('Удалить пользователя?',hint(`«${u.name}» и устройства (${gear.length}) будут перемещены в корзину. Срок восстановления — 30 дней.`),
        'Удалить',()=>removeUser(u),true);
    } else if (action==='merge' && u.id!==data.system) {
      ctx.sub='merge';ctx.target='';ctx.device=null;
      draw();
    }
  }
  function deviceAction(action,d) {
    const {user}=ctx;
    if (!d || d.owner!==user.id) return;
    if (action==='download' || action==='unit-file') {
      if(live&&!ctx.unit){location.assign('/devices/'+d.id+'/conf');return;}
      const cfg=ctx.unit?ctx.variant:variant(data,detail,d);
      if (cfg.error) return notify(cfg.error,true);
      downloadConfig(user,d,cfg);
      issue(d);
      return;
    }
    if (action==='transfer') {
      ctx.sub='transfer';ctx.device=d;ctx.target='';draw();return;
    }
    const enable=d.status==='disabled';
    const [title,desc]={
      'toggle-device':[enable?'Включить':'Отключить',enable?'Включение профиля зависит от условий доступа пользователя.':'Профиль потеряет доступ. Ключи сохранятся.'],
      rotate:['Перевыпустить ключи','Старый профиль перестанет подключаться. Потребуется выдать новую конфигурацию.'],
      'remove-device':['Удалить','Устройство переместится в корзину. Восстановление возможно в течение 30 дней.'],
    }[action];
    ask(title+' «'+d.name+'»?',hint(desc)+(live?'':hint('Изменится только локальная копия.')),title,()=>{
      if(live){
        const op={'toggle-device':'status',rotate:'rotate','remove-device':'delete'}[action];
        return commit('/devices/'+d.id+'/'+op,op==='status'?{status:enable?'active':'disabled'}:{},notify,
          op==='rotate'?'/devices/'+d.id+'/config':op==='delete'?'/users/'+user.id:location.href);
      }
      if (action==='toggle-device') d.status=enable?'active':'disabled';
      if (action==='remove-device') {
        data.devices.splice(data.devices.indexOf(d),1);
        if (ctx.unit) ctx.sub='removed';
      }
      if (action==='rotate') {
        d.canIssue=true;
        d.revision=(d.revision||0)+1;
      }
      changed(action==='rotate'?'device.rotate_keys':action==='remove-device'?'device.delete':'device.'+d.status,d.id);
      ctx.expanded=null;
      if (action==='rotate') {
        if (ctx.unit) navigate('config');
        else enterDevice(d);
      } else draw(true,byId(d.id));
      notify(action==='rotate'?'Перевыпуск смоделирован. Реальные ключи не создавались.':'Сохранено на стенде');
    },true);
  }

  function point(b,lock) {
    if (!b || !ctx?.report || (pinned!=null && !lock)) return;
    const index=+b.dataset.point;
    const tip=find('.point-tip');
    if (lock && pinned===index) return hidePoint();
    if (lock) pinned=index;
    tip.classList.toggle('pinned',lock);
    tip.innerHTML=barInfo(ctx.report,ctx.trend,index);
    tip.hidden=false;
    const box=b.getBoundingClientRect(),body=find('.profile-body').getBoundingClientRect();
    const start=box.left+box.width/2-tip.offsetWidth/2;
    tip.style.left=Math.max(body.left+10,Math.min(start,body.right-tip.offsetWidth-10))+'px';
    tip.style.top=Math.max(body.top+5,Math.min(box.top+25,body.bottom-tip.offsetHeight-8))+'px';
    tip.scrollTop=0;
  }
  function hidePoint() {
    pinned=null;
    const tip=find('.point-tip');
    if (tip) tip.hidden=true;
  }
  dialog.addEventListener('pointerover',e=>{if (e.pointerType==='mouse') point(e.target.closest('[data-point]'));});
  dialog.addEventListener('pointerout',e=>{
    if (pinned==null && e.target.closest('[data-point]') && !e.relatedTarget?.closest?.('.bars')) hidePoint();
  });
  dialog.addEventListener('focusin',e=>point(e.target.closest('[data-point]:focus-visible')));
  dialog.addEventListener('scroll',e=>{if (e.target.matches('.profile-body')) hidePoint();},true);
  window.addEventListener('resize',hidePoint);
  dialog.addEventListener('keydown',e=>{
    if (!e.target.matches('[role=tab]') || !['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
    e.preventDefault();
    const keys=Object.keys(ctx.unit?deviceTabs:tabs);
    const index=keys.indexOf(ctx.tab)+(e.key==='ArrowLeft'?-1:1);
    navigate(e.key==='Home'?keys[0]:e.key==='End'?keys.at(-1):keys[(index+keys.length)%keys.length]);
  });
  function requestClose() {
    if (pinned!=null) return hidePoint();
    if (find('.profile-prompt:not([hidden])')) return dismiss();
    guard(()=>close());
  }
  dialog.addEventListener('cancel',e=>{e.preventDefault();requestClose();});
  root.addEventListener('before-restore',e=>{
    if (!ctx?.fromLimits || !ctx.dirty) return;
    e.preventDefault();
    history.pushState({fromLimits:ctx.fromLimits},'');
    address();
    requestClose();
  });
  dialog.addEventListener('submit',e=>{e.preventDefault();save();});
  dialog.addEventListener('input',e=>{
    const el=e.target;
    if (el.dataset.filter==='query') {
      ctx.deviceFilter.query=el.value;
      find('.gear-list').innerHTML=deviceRows(ctx);
    }
    if (el.form) {
      dirty();
      if (!ctx.unit && el.name==='allowed') find('.server-hint').textContent=find('[name=allowed]:checked')?
        'Доступны только выбранные серверы':'Все доступные серверы';
    }
    if (el.dataset.ex) {
      ctx.rules.exception[el.dataset.ex]=el.type==='checkbox'?el.checked:el.value;
      dirty();
    }
    if (el.dataset.rule) {
      const {scope,rule}=el.dataset;
      ctx.rules[scope][rule]=el.type==='checkbox'?el.checked:inputValue(rule,el.valueAsNumber);
      const group=el.closest('.rule');
      group.querySelector('summary small').textContent=ruleSummary(group.dataset.group,scope,ctx);
      el.closest('.rule-field').querySelector('small').textContent=source(rule,ctx.rules[scope],scope,ctx);
      el.closest('.rule-field').querySelector('button').disabled=false;
      dirty();
    }
  });
  dialog.addEventListener('change',e=>{
    const el=e.target;
    const {filter,trend,member}=el.dataset;
    if (el.matches('[data-endpoint]')) {
      ctx.endpoint=Number(el.value);
      address();
      draw(true,'[data-endpoint]');
    }
    if (ctx.unit && el.name==='preset') updateDefaults(ctx,el.form);
    if (el.dataset.ex==='mode') find('[data-ex=end]').closest('label').hidden=el.value!=='date';
    if (el.matches('[data-exclude]')) {
      ctx.rules.excluded=el.checked;
      dirty();
      draw(true,'[data-exclude]');
    }
    if (filter && filter!=='query') {
      ctx.deviceFilter[filter]=el.value;
      find('.gear-list').innerHTML=deviceRows(ctx);
    }
    if (trend) {
      ctx.trend[trend]=el.value;
      ctx.trend.part=0;
      address();
      draw(true,`[data-trend="${trend}"]`);
    }
    if (el.matches('[data-recipient]')) {ctx.target=el.value;draw(true,'[data-recipient]');}
    if (member || el.matches('[data-budget]')) {
      if (member) ctx.rules.excluded[member]=!el.checked;
      else ctx.rules.enabled=el.checked;
      dirty();
      draw(true,member?`[data-member="${member}"]`:'[data-budget]');
    }
  });

  dialog.addEventListener('click',async e=>{
    if (!ctx) return;
    if (e.target===dialog && e.clientX<dialog.getBoundingClientRect().left) return requestClose();
    const b=e.target.closest('button');
    if (!b && !ctx.unit && e.target.closest('.gear-card') && !e.target.closest('.gear-menu,.gear-tools')
        && window.getSelection().isCollapsed) return enterDevice(lookup(data.devices,e.target.closest('[data-gear]').dataset.gear));
    if (!b || b.disabled) return;
    if (b.hasAttribute('data-point')) return point(b,true);
    hidePoint();
    const {tab,do:action,scope,key,id}=b.dataset;
    const {user,trend}=ctx;
    const d=lookup(data.devices,b.closest('[data-gear]')?.dataset.gear);
    if (tab) {
      if (tab!==ctx.tab || ctx.sub) navigate(tab);
      return;
    }
    switch (action) {
      case 'unlimited': switchUnlimited();break;
      case 'close': requestClose(); break;
      case 'cancel': dismiss(); break;
      case 'discard': dismiss();discardAction();break;
      case 'confirm': dismiss();confirmAction();break;
      case 'save': save();break;
      case 'undo':
        if (ctx.dirty) {ctx.dirty=false;ctx.rules=rulesFor(ctx);draw(true);notify('Правки отменены');}
        else close();
        break;
      case 'retry': draw();break;
      case 'back':
        ctx.sub=null;
        draw(false,ctx.tab==='devices'&&ctx.device?byId(ctx.device.id):null);
        break;
      case 'more':
        ctx.expanded=ctx.expanded===d.id?null:d.id;
        find('.gear-list').innerHTML=deviceRows(ctx);
        find(byId(d.id))?.focus({preventScroll:true});
        find(`[data-gear="${d.id}"] .gear-menu`)?.scrollIntoView({block:'nearest'});
        break;
      case 'clear-devices': ctx.deviceFilter=filters();draw(false,'[data-filter=query]');break;
      case 'add-device': addDevice();break;
      case 'qr':case 'open-device': enterDevice(d);break;
      case 'device-chart': enterDevice(d,'traffic');break;
      case 'settings-device': enterDevice(d,'settings');break;
      case 'unit-back': leaveDevice();break;
      case 'unit-owner': leaveDevice('devices');break;
      case 'owner-access': leaveDevice('access');break;
      case 'unit-history': navigate('traffic');break;
      case 'unit-settings': navigate('settings');break;
      case 'unit-replace': leaveDevice('devices',()=>{if (!find('[data-do=add-device]').disabled) addDevice();});break;
      case 'unit-copy': {
        const current=ctx.variant;
        try {
          await navigator.clipboard.writeText(current.text);
          if (ctx?.variant===current) {issue(ctx.unit);notify('Конфигурация скопирована');}
        } catch {
          if (ctx?.variant!==current) return;
          const pre=find('.profile-config pre');
          pre.closest('details').open=true;
          pre.focus();window.getSelection().selectAllChildren(pre);
          notify('Скопируйте выделенный текст вручную.',true);
        }
        break;
      }
      case 'unit-file':case 'download':case 'rotate':case 'toggle-device':case 'remove-device':case 'transfer':
        guard(()=>{
          ctx.scroll[ctx.tab]=find('.profile-body').scrollTop;
          deviceAction(action,d||ctx.unit);
        });break;
      case 'restore-device':
        data.devices.push(ctx.unit);
        ctx.unit.status='disabled';
        ctx.sub=null;
        changed('device.restore',ctx.unit.id);
        navigate('settings');
        notify('Устройство восстановлено. Доступ отключён.');
        break;
      case 'add-exception':case 'end-exception':
        ctx.rules.exception=action==='add-exception'?exceptionDraft(data.at):null;
        dirty();draw(true,ctx.rules.exception?'[data-ex=mode]':'[data-do=add-exception]');break;
      case 'to-access': navigate('access');break;
      case 'journal-device': guard(()=>enterDevice(lookup(data.devices,id)));break;
      case 'find-device':
        guard(()=>enterDevice(lookup(data.devices,id),'limits'));break;
      case 'compare':case 'earlier':case 'later':
        if (action==='compare') trend.device=trend.device===+id?0:+id||0;
        else trend.part=ctx.report.part+(action==='earlier'?1:-1);
        address();draw(true);
        if (action==='compare') find('.plot').scrollIntoView({block:'nearest'});
        break;
      case 'open-traffic': enterDevice(lookup(data.devices,trend.device),'traffic');break;
      case 'reveal':
        if(live&&!ctx.reveal){
          const current=ctx;
          try{
            const result=await post('/panel/users/'+user.id+'/link');
            if(ctx!==current||ctx.tab!=='access')return;
            user.portalURL=result.url;
            find('[data-link-preview] input').value=result.url;
            find('[data-link-preview] .message').textContent=message(user);
          }catch(err){return notify(err.message,true);}
        }
        ctx.reveal=!ctx.reveal;
        find('[data-link-preview]').hidden=!ctx.reveal;
        b.textContent=ctx.reveal?'Скрыть':'Показать ссылку';
        break;
      case 'copy-message':case 'copy-link':
        try {await navigator.clipboard.writeText(action==='copy-link'?demoLink(user):message(user));notify('Скопировано');}
        catch {find('[readonly]').select();notify('Скопируйте выделенную ссылку вручную.',true);}
        break;
      case 'rotate-link':case 'toggle-user':case 'delete-user':case 'merge':
        guard(()=>accountAction(action));break;
      case 'apply-move': performMove();break;
      case 'restore-user':
        data.users.push(user);data.devices.push(...ctx.removed);
        user.status='disabled';
        for (const device of ctx.removed) device.status='disabled';
        ctx.sub=null;ctx.tab='devices';changed('user.restore');address();draw();break;
      case 'all-log':
        guard(()=>{
          const target=ctx.unit?'device='+ctx.unit.id:'user='+user.id;
          history.pushState(null,'','/events?mode=actions&range=all&'+target);
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        break;
      case 'inherit':
        if (key) delete ctx.rules[scope][key];
        else ctx.rules[scope]={};
        dirty();draw(true);break;
    }
  });
  return {
    open,
    requestClose,
    invalidate(){detail=null;cache.clear();},
    destroy() {clearTimeout(timer);window.removeEventListener('resize',hidePoint);dialog.remove();},
    returnToUser(id) {
      if (!ctx?.unit || ctx.user.id!==id) return false;
      if (ctx.dirty) {address(true);guard(()=>history.back());}
      else restoreParent();
      return true;
    },
    leave(){if (ctx) close(true);},
    restore() {
      if (!ctx) return;
      if (ctx.dirty) {address(true);guard(()=>close());}
      else close(true);
    },
  };
}
