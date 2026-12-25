import {live,commit,ruleRequest} from './runtime.mjs';
import {attachPolicy,serverRules,directoryFor} from './limit-policy.mjs';
import {limitsState,limitsURL,reviewServer,applyServer,examples,limitDirectory} from './limits-model.mjs';
import {limitsContents,limitResults,ruleDialog} from './limits-view.mjs';
import {button,drafts,localAction} from './user-fields.mjs';
import {inputValue,ruleSummary} from './user-limits.mjs';
import {notifications} from './settings-model.mjs';

export function mountLimits(root) {
  const find=selector=>root.querySelector(selector);
  const snapshot=JSON.parse(find('#limits-data').textContent);
  const data={...snapshot};
  if(!live)data.examples=Object.fromEntries(data.nodes.map(n=>[n.id,examples(snapshot,n)]));
  attachPolicy(data,data.detail);
  const p=data.detail.policy;
  const workspace=document.querySelector('#workspace');
  const sheet=find('.server-rules');
  const positions=new Map();
  let s,ctx,trigger,noticeTimer,selected;
  function render(onlyList=false) {
    if (onlyList) find('.limits-results').innerHTML=limitResults(data,s);
    else find('.limits-content').innerHTML=limitsContents(data,s);
  }
  function update(values,onlyList=false) {
    Object.assign(s,{page:1},values);
    render(onlyList);
    history.replaceState(history.state,'',limitsURL(s));
  }
  function restore() {
    const current=directoryFor(data.at);
    if (current) Object.assign(data,limitDirectory(current,data.interfaces,snapshot.devices));
    else {
      data.users=[...snapshot.users];
      data.devices=[...snapshot.devices];
      for (const {list,item} of drafts) data[list].push(item);
    }
    s=limitsState(data,location.search);
    render();
    const saved=positions.get(limitsURL(s));
    workspace.scrollTop=saved?.top||0;
    if (saved?.row) find(`a[data-limit="${CSS.escape(saved.row)}"]`)?.focus({preventScroll:true});
    selected=null;
  }
  root.addEventListener('restore-view',restore);
  root.addEventListener('before-restore',e=>{
    if (!sheet.open) return;
    e.preventDefault();
    history.pushState(null,'',limitsURL(s));
    requestClose();
  });
  root.addEventListener('leave-view',()=>{
    positions.set(limitsURL(s),{top:workspace.scrollTop,row:selected});
    if (sheet.open) sheet.close();
  });
  if (root.isConnected) restore();

  function edit(check) {
    sheet.innerHTML=ruleDialog(ctx,s.node,check);
    if (!sheet.open) sheet.showModal();
    find(check?'[data-do=edit]':'.rule[open] summary')?.focus({preventScroll:true});
  }
  function close() {
    sheet.close();
    ctx=null;
    find(`[data-edit="${trigger}"]`).focus({preventScroll:true});
  }
  function requestClose() {
    const prompt=find('.profile-prompt');
    if (!prompt.hidden) {
      prompt.hidden=true;
      find('.profile-main').inert=false;
      find('[data-do=close]').focus();
      return;
    }
    const original=serverRules(p,s.node);
    if (ctx.mode===p.Mode && Object.keys(original).every(k=>ctx.rules.server[k]===original[k])) return close();
    const reviewed=!!find('[data-do=save]');
    prompt.innerHTML=`<div role="alertdialog" aria-modal="true" aria-labelledby="discard-title">
      <h3 id="discard-title">Сохранить изменения?</h3>
      <div class="actions">${button(reviewed?'Сохранить':'Проверить изменения',reviewed?'save':'review','primary')}
      ${button('Не сохранять','discard','danger')}${button('Продолжить редактирование','resume')}</div></div>`;
    find('.profile-main').inert=true;
    prompt.hidden=false;
    find('[data-do=resume]').focus();
  }
  function review(save) {
    const check=(save&&!live?applyServer:reviewServer)(data,s.node,ctx.rules.server,ctx.mode);
    if (check.error) {
      if (save) edit();
      const status=find('.profile-status');
      status.textContent=check.error;
      status.hidden=false;
      const field=find(`[data-rule="${check.key}"]`);
      if (field) {
        field.closest('details').open=true;
        field.focus();
      }
      return;
    }
    if (!save) return edit(check);
    if(live)return commit('/panel/rules',ruleRequest(p,'server',s.node.id,{server:ctx.rules.server,mode:ctx.mode}),err=>{
      const status=find('.profile-status');
      status.textContent=err;
      status.hidden=false;
    });
    localAction('server.limits',null,null,s.node.id);
    render();
    close();
    const notice=find('.limits-notice');
    notice.textContent='Общие лимиты '+s.node.slug.toUpperCase()+' сохранены в этой вкладке';
    clearTimeout(noticeTimer);
    noticeTimer=setTimeout(()=>notice.textContent='',4000);
  }
  sheet.addEventListener('cancel',e=>{e.preventDefault();requestClose();});
  sheet.addEventListener('input',e=>{
    const field=e.target;
    const key=field.dataset.rule;
    find('.profile-status').hidden=true;
    if (field.hasAttribute('data-mode')) ctx.mode=field.value;
    if (!key) return;
    ctx.rules.server[key]=field.type==='checkbox'?field.checked:inputValue(key,field.valueAsNumber);
    const rule=field.closest('.rule');
    ctx.expandRule=rule.dataset.group;
    rule.querySelector('summary small').textContent=ruleSummary(ctx.expandRule,'server',ctx);
  });
  sheet.addEventListener('click',e=>{
    if (e.target===sheet) return requestClose();
    switch (e.target.closest('button')?.dataset.do) {
      case 'cancel': case 'close': case 'resume': return requestClose();
      case 'discard': return close();
      case 'review':
        if (!find('.profile-prompt').hidden) requestClose();
        return review(false);
      case 'edit': return edit();
      case 'save': return review(true);
      case 'telegram': {
        const hour=find('[data-rule=warn60]');
        hour.value=ctx.spike;
        hour.dispatchEvent(new Event('input',{bubbles:true}));
        hour.focus();
      }
    }
  });
  root.addEventListener('input',e=>{
    if (e.target.name==='q') update({q:e.target.value},true);
  });
  root.addEventListener('change',e=>{
    const {name,value}=e.target;
    if (name==='kind'||name==='period') update({[name]:value},true);
  });
  root.addEventListener('click',e=>{
    const el=e.target.closest('button,a');
    if (!el || sheet.contains(el) || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const a=el.dataset;
    if (a.limit) {selected=a.limit;return;}
    if (a.edit) {
      trigger=a.edit;
      ctx={detail:data.detail,rules:{server:{...serverRules(p,s.node)}},mode:p.Mode,
        spike:notifications(data.at,data).spike,expandRule:trigger==='all'?'short':trigger};
      return edit();
    }
    if (a.server) {
      if (s.node.slug===a.server) return;
      update({node:data.nodes.find(n=>n.slug===a.server)});
      return find('[data-server][aria-pressed=true]').focus({preventScroll:true});
    }
    if (a.viewList || 'devices' in a) {
      update({devices:a.viewList!=='history'});
      return find(s.devices?'[name=q]':'[data-view-list=history]').focus({preventScroll:true});
    }
    if ('reset' in a) {
      update({q:'',kind:'',period:'all'});
      return find('[name=q]').focus({preventScroll:true});
    }
    if ('example' in a) {
      update({example:!s.example},true);
      find('[data-example]')?.focus({preventScroll:true});
    }
    if (a.page) {
      e.preventDefault();
      update({page:+a.page},true);
      find('.limits-history').scrollIntoView({block:'start'});
      find('a.limits-row')?.focus({preventScroll:true});
    }
  });
}
