import {live,commit,post} from './runtime.mjs';
import {esc,icon} from './today-format.mjs';
import {active,lookup} from './user-fields.mjs';
import {normalizeName,suggestDeviceName} from './device-names.mjs';
import {tabs,ranges,checkConnection,linkState,readiness,reconcile,applyPlan} from './node-model.mjs';
import {about,affected,cmd,fact,note} from './node-view.mjs';
import {binding,connectionDraft,contents,peerRows} from './interface-view.mjs';

export function interfacePanel(dialog,n,host) {
  const find=s=>dialog.querySelector(s);
  const body=()=>find('.profile-body');
  let ctx,accept,discard,returnFocus;
  function message(text,error=false) {
    const status=find('.profile-status');
    status.hidden=false;
    status.textContent=text;
    status.classList.toggle('error',error);
  }
  function ask(title,info,label,then,danger=false,skip) {
    returnFocus=document.activeElement;
    accept=then;discard=skip;
    find('.profile-main').inert=true;
    const box=find('.profile-prompt');
    box.innerHTML=`<div role="alertdialog" aria-modal="true" aria-labelledby="park-question">
      <h3 id="park-question">${esc(title)}</h3>${info}${live?'':note('Только в этой вкладке. На сервере ничего не изменится.')}
      <div class="actions">${cmd(label,'confirm',danger?'danger':'primary')}
      ${skip?cmd('Не сохранять','discard','danger'):''}${cmd(skip?'Продолжить редактирование':'Отмена','cancel')}</div></div>`;
    box.hidden=false;
    find('[data-cmd=cancel]').focus();
  }
  function dismiss() {
    find('.profile-main').inert=false;
    find('.profile-prompt').hidden=true;
    returnFocus?.focus({preventScroll:true});
  }
  function guard(next) {
    if (!ctx?.dirty) return next();
    ask('Сохранить настройки подключения?','','Сохранить',()=>save(next),false,()=>{
      ctx.dirty=false;ctx.draft=connectionDraft(ctx.i);next();
    });
  }
  function draw(focus,top) {
    const {i,tab,bind}=ctx;
    const selected=i?linkState(n,i):null;
    dialog.innerHTML=`<div class="profile-main">
      <div class="profile-head"><div>
        <h2 id="interface-title">${esc(i?i.name:'Об узле')}</h2>
        ${i?`<div class="profile-statusline"><span>${esc(n.title)}</span>
          <span class="${selected.tone==='critical'?'denied':''}">${selected.label}</span></div>`:''}
      </div>${cmd(icon('close'),'close','plain','aria-label="Закрыть панель"')}</div>
      ${i?`<div class="profile-tabs" role="tablist" aria-label="Разделы интерфейса">${Object.entries(tabs).map(([key,title])=>
        `<button id="link-tab-${key}" type="button" role="tab" tabindex="${tab===key?0:-1}" aria-selected="${tab===key}" aria-controls="link-content" data-tab="${key}">${title}</button>`).join('')}</div>`:''}
      <div class="profile-body" id="link-content" ${i?`role="tabpanel" aria-labelledby="link-tab-${tab}"`:''}>
        ${!i?about(n):bind?binding(ctx):contents[tab](ctx)}
      </div>
      <div class="profile-status" role="status" hidden></div>
      <div class="profile-footer" ${tab==='connection'?'':'hidden'}><span>${live?'Настройки подключения':'Только на стенде'}</span>
        ${cmd('Отмена','undo')+cmd('Сохранить','save','primary')}</div>
      </div><div class="profile-prompt" hidden></div>`;
    const chart=find('.peer-chart');
    if (chart) {
      chart.style.setProperty('--baseline',chart.dataset.zero+'%');
      for (const segment of chart.querySelectorAll('i')) segment.style.height=segment.dataset.size+'%';
    }
    if (!dialog.open) dialog.showModal();
    body().scrollTop=top??ctx.scroll[tab]??0;
    const target=focus && find(focus);
    target?.focus({preventScroll:true});
    if (target?.hasAttribute('data-tab')) target.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function open(i,range,key,peerRange) {
    const tab=i&&Object.hasOwn(tabs,key)?key:'general';
    ctx={n,i,range,tab,scroll:{},filter:{query:'',free:false},
      peerRange:Object.hasOwn(ranges,peerRange)?peerRange:range,draft:i&&connectionDraft(i)};
    draw(i?'[data-tab="'+tab+'"]':'[data-cmd=close]');
  }
  function navigate(key) {
    guard(()=>{
      if (!ctx.bind) ctx.scroll[ctx.tab]=body().scrollTop;
      ctx.tab=key;ctx.bind=null;ctx.plan=null;
      host.address(ctx);
      draw('[data-tab="'+key+'"]');
    });
  }
  function readForm() {
    const form=find('form');
    const fields=new FormData(form);
    const read=k=>String(fields.get(k)||'').trim();
    const endpoints=ctx.draft.endpoints.map((_,k)=>({label:read('label'+k),host:read('host'+k),
      primary:read('primary')===String(k),port:Number(read('port'+k))}));
    ctx.draft={endpoints,dns:read('dns'),keepalive:Number(read('keepalive')),allowed:read('allowed')};
    ctx.dirty=true;
  }
  function save(next) {
    if (!find('form').reportValidity()) return;
    readForm();
    const error=checkConnection(ctx.draft);
    if (error) {
      find('[name="'+error[0]+'"]')?.focus();
      return message(error[1],true);
    }
    if(live)return commit('/panel/interfaces/'+ctx.i.id+'/connection',{connection:JSON.stringify(ctx.draft)},message);
    Object.assign(ctx.i,structuredClone(ctx.draft));
    ctx.dirty=false;
    host.changed();
    draw(null,body().scrollTop);
    message('Настройки сохранены на стенде.');
    next?.();
  }
  function changed(text,close=false) {
    ctx.plan=null;
    host.changed();
    if (close) return host.close();
    draw(null,body().scrollTop);
    message(text);
  }
  async function maintain(action) {
    const {i}=ctx;
    if (action==='plan') {
      if(live) {
        const current=ctx;
        try{
          const plan=await post('/panel/interfaces/'+i.id+'/plan');
          if(current!==ctx||ctx.tab!=='maintenance')return;
          ctx.plan=[];
          for(const [key,action] of [['added','add'],['removed','remove'],['updated','update']]){
            for(const pub of plan[key]||[])ctx.plan.push({action,peer:{address:pub.slice(0,8)+'…'+pub.slice(-5)}});
          }
          ctx.plan.untouched=plan.untouched?.length||0;
        }catch(err){return message(err.message,true);}
      } else ctx.plan=reconcile(n,i);
      draw();
      find('[data-plan]').scrollIntoView({block:'nearest'});
      return;
    }
    if (action==='apply-plan' && ctx.plan?.length) {
      return ask('Применить план сверки?',fact('Изменений',ctx.plan.length),'Применить',()=>{
        if(live)return commit('/interfaces/'+i.id+'/reconcile',{},message);
        applyPlan(i,ctx.plan);
        changed('План применён на стенде.');
      },true);
    }
    if (action==='manage' || action==='observe') {
      const own=action==='manage';
      if (own&&!readiness(n,i).every(([ok])=>ok)) return;
      return ask(own?'Передать управление панели?':'Включить наблюдение?',
        note(own?'Панель сможет менять состав пиров.':'Панель перестанет изменять пиры. Опрос продолжится.'),'Подтвердить',()=>{
          if(live)return commit('/interfaces/'+i.id+'/mode',{mode:own?'own':'observe'},message);
          i.mode=own?'own':'observe';
          changed('Режим изменён на стенде.');
        });
    }
    if (action==='archive'||action==='restore') {
      const archive=action==='archive';
      return ask(archive?'Переместить интерфейс в архив?':'Вернуть интерфейс из архива?',
        note(archive?'Туннель и история сохранятся. Опрос и выдача конфигураций остановятся.':'Интерфейс вернётся в список. Свежие замеры появятся после нового опроса.'),
        archive?'В архив':'Вернуть',()=>{
          if(live)return commit('/interfaces/'+i.id+'/'+action,{},message,'/servers/'+n.slug);
          if (archive) {i.before=i.status;i.status='archived';}
          else i.status=i.before||'ok';
          changed('',true);
        },archive);
    }
    if (action==='remove-link' && i.status==='gone') {
      const count=n.devices.filter(d=>d.interface===i.id).length;
      ask('Удалить исчезнувший интерфейс?',fact('Устройств',count)+fact('Пиров',i.peers.length)+
        note('Устройства и история трафика этого интерфейса будут удалены. Владельцы сохранятся.'),'Удалить',()=>{
          if(live)return commit('/interfaces/'+i.id+'/forget',{},message,'/servers/'+n.slug);
          n.links.splice(n.links.indexOf(i),1);
          n.devices=n.devices.filter(d=>d.interface!==i.id);
          n.issues=n.issues.filter(t=>t.link!==i.id);
          changed('',true);
        },true);
    }
  }
  function service(action) {
    if (n.hub) return;
    const retire=action==='retire',remove=action==='purge';
    if (remove&&!n.retired) return;
    const label=remove?'Удалить из панели':retire?'Вывести из парка':'Вернуть в парк';
    ask(label+'?',affected(n)+note(remove?'Интерфейсы, пиры, устройства и их история исчезнут. Пользователи останутся.':
      retire?'Опрос остановится, устройствам потребуется замена.':'Возобновится опрос узла.'),label,()=>{
        if(live)return commit('/servers/'+n.slug+'/'+(remove?'delete':action),{},message,remove?'/':'/servers/'+n.slug);
        if (remove) n.deleted=true;
        else n.retired=retire?n.at:null;
        changed('',true);
      },retire||remove);
  }
  function suggest() {
    const owner=+find('[data-bind-user]').value;
    ctx.suggestion=suggestDeviceName(n.devices.filter(d=>d.owner===owner));
    find('[name=name]').placeholder=ctx.suggestion;
  }
  function bind() {
    const p=ctx.bind,u=lookup(n.users,find('[data-bind-user]').value);
    const name=find('[name=name]').value.trim()||ctx.suggestion;
    if (!u||u.used>=u.max||!active(u,n.at)||p.device) return message('Привязка недоступна.',true);
    if (!/^[\p{L}\p{N} ._-]{1,32}$/u.test(name)) return message('Проверьте имя устройства.',true);
    if (n.devices.some(d=>d.owner===u.id&&normalizeName(d.name)===normalizeName(name))) return message('Имя устройства уже занято.',true);
    if(live)return commit('/interfaces/'+ctx.i.id+'/adopt',{user_id:u.id,public_key:p.pub,name},message);
    p.device=-1000000-p.id;
    u.used++;
    p.sameKey=true;
    n.devices.push({id:p.device,owner:u.id,name,interface:ctx.i.id,address:p.address.replace(/\/32$/,''),status:'active',adopted:true});
    ctx.bind=null;ctx.filter={query:'',free:false};
    changed('Пир привязан на стенде. Приватного ключа для выдачи нет.');
    find('[data-peer="'+p.id+'"]')?.scrollIntoView({block:'nearest'});
  }
  function close() {
    if (!find('.profile-prompt')?.hidden) return dismiss();
    guard(host.close);
  }
  function readBar(el) {
    if (el) find('.bar-readout').textContent=el.getAttribute('aria-label');
  }
  dialog.addEventListener('pointerover',e=>readBar(e.target.closest('[data-bar]')));
  dialog.addEventListener('focusin',e=>readBar(e.target.closest('[data-bar]')));
  dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
  dialog.addEventListener('submit',e=>{e.preventDefault();save();});
  dialog.addEventListener('keydown',e=>{
    const keys=Object.keys(tabs);
    if (!e.target.matches('[data-tab]')) return;
    const k=keys.indexOf(ctx.tab);
    const next={ArrowLeft:(k+keys.length-1)%keys.length,ArrowRight:(k+1)%keys.length,Home:0,End:keys.length-1}[e.key];
    if (next!=null) {e.preventDefault();navigate(keys[next]);}
  });
  dialog.addEventListener('input',e=>{
    const el=e.target;
    if (el.form) readForm();
    if (el.matches('[data-free],[data-peer-search]')) {
      ctx.filter={query:find('[data-peer-search]').value,free:find('[data-free]').checked};
      find('.peer-list').innerHTML=peerRows(ctx);
    }
  });
  dialog.addEventListener('change',e=>{if (e.target.matches('[data-bind-user]')) suggest();});
  dialog.addEventListener('click',e=>{
    if (e.target===dialog && e.clientX<dialog.getBoundingClientRect().left) return close();
    const b=e.target.closest('button');
    if (!b||b.disabled) return;
    const {tab,cmd:action,index,peer,peerRange}=b.dataset;
    if (tab) {if (tab!==ctx.tab||ctx.bind) navigate(tab);return;}
    if (peerRange) {
      ctx.peerRange=peerRange;
      host.address(ctx);
      return draw('[data-peer-range="'+peerRange+'"]',body().scrollTop);
    }
    if (b.hasAttribute('data-bar')) return readBar(b);
    switch (action) {
      case 'close': return close();
      case 'cancel': return dismiss();
      case 'confirm': dismiss();return accept();
      case 'discard': dismiss();return discard();
      case 'undo':
        ctx.dirty=false;ctx.draft=connectionDraft(ctx.i);draw();return;
      case 'save': return save();
      case 'new-endpoint':
        ctx.draft.endpoints.push({label:'',host:'',port:ctx.i.port||'',primary:!ctx.draft.endpoints.length});
        ctx.dirty=true;
        draw();
        find('[name=host'+(ctx.draft.endpoints.length-1)+']').focus();
        return;
      case 'drop-endpoint': {
        const [removed]=ctx.draft.endpoints.splice(+index,1);
        if (removed.primary) ctx.draft.endpoints[0].primary=true;
        ctx.dirty=true;
        draw(null,body().scrollTop);
        return;
      }
      case 'retire':case 'return':case 'purge':return service(action);
      case 'show-peers':return navigate('peers');
      case 'clear-peers':
        ctx.filter={query:'',free:false};
        return draw('[data-peer-search]',body().scrollTop);
      case 'bind':
        ctx.scroll.peers=body().scrollTop;
        ctx.bind=lookup(ctx.i.peers,peer);
        draw(null,0);
        if (find('[data-bind-user]')) suggest();
        return;
      case 'back-peers':
        ctx.bind=null;return draw();
      case 'save-bind': return bind();
      case 'open-unit': return host.device(ctx,lookup(ctx.i.peers,peer),b);
      default: maintain(action);
    }
  });
  return {open,guard,message,get current(){return ctx;},hide(){dialog.close();ctx=null;}};
}
