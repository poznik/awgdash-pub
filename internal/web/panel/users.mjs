import {drawers} from './today-drawers.mjs';
import {summarize, selectUsers, defaults} from './users-model.mjs';
import {cards, sortTitle} from './users-view.mjs';
import {trackDirectory} from './limit-policy.mjs';

export function mountUsers(root) {
  const find = selector => root.querySelector(selector);
  const data = JSON.parse(find('#users-data').textContent);
  trackDirectory(data);
  const search = find('[name=query]');
  const grid = find('.user-grid');
  const more = find('.more-filters');
  const filters = find('#user-filters');
  const state = {...defaults};
  const sheet = find('dialog');
  const panel = drawers(root,data,null,rebuild);
  let profile, pending;
  let selectedId;
  let rows = summarize(data);

  function rebuild() {
    rows = summarize(data);
    refresh();
  }
  root.addEventListener('refresh-data',event=>{
    if (grid.contains(document.activeElement)||pending) return;
    const next=JSON.parse(event.detail.querySelector('#users-data').textContent);
    for (const key of ['users','devices','interfaces','nodes']) {
      data[key].splice(0,data[key].length,...next[key]);
      next[key]=data[key];
    }
    Object.assign(data,next);
    profile?.invalidate();
    rebuild();
  });
  function closed() {
    const card = find('.user-card.selected');
    card?.classList.remove('selected');
    if (root.isConnected && selectedId) (card || search).focus({preventScroll:true});
    selectedId=null;
  }
  const host={
    closed,
    updated() {
      find('[data-action=reset]').hidden=false;
      rebuild();
    },
    addDevice(id,done) {
      const existing = new Set(data.devices.map(d=>d.id));
      // Форма быстрого добавления остаётся общей. После успеха сразу показываем профиль.
      const added=()=>data.devices.find(d=>d.owner===id&&!existing.has(d.id));
      const onSubmit=()=>{if (added()) sheet.close();};
      sheet.addEventListener('submit',onSubmit);
      sheet.addEventListener('close',()=>{
        sheet.removeEventListener('submit',onSubmit);
        done(added());
      },{once:true});
      panel.open('new',id);
    },
  };
  async function openUser(person,direct=false,unit) {
    if (pending) return;
    const card = find(`[data-person="${person}"]`);
    selectedId=person;
    card?.classList.add('selected');
    pending=true;
    try {
      if (!profile) {
        const {userPanel}=await import('./user-panel.mjs');
        profile=userPanel(root,data,host);
      }
      if (root.isConnected && selectedId) await profile.open(+person,direct,unit);
    } catch {
      closed();
      document.querySelector('.navigation-error').hidden=false;
    } finally { pending=false; }
  }
  function restore() {
    const query=new URLSearchParams(location.search);
    if(query.has('new') && data.users.some(u=>u.id===+query.get('new'))){
      history.replaceState(null,'','/users');
      return panel.open('new',+query.get('new'));
    }
    const device=location.pathname.match(/^\/devices\/(\d+)/)?.[1] || query.get('unit');
    const unit=data.devices.find(d=>d.id===Number(device));
    const user=unit?.owner || location.pathname.match(/^\/users\/(\d+)/)?.[1] || query.get('user');
    if (!unit && profile?.returnToUser(+user)) return;
    if (user && /^-?\d+$/.test(user)) openUser(String(user),true,unit);
    else profile?.restore();
  }
  function refresh() {
    const {results, counts} = selectUsers(rows,state,data.at);
    for (const button of root.querySelectorAll('[data-mode]')) {
      const key = button.dataset.mode;
      button.setAttribute('aria-pressed', String(key===state.mode));
      button.querySelector('span').textContent = counts[key];
    }
    for (const button of root.querySelectorAll('[data-sort]')) {
      const key = button.dataset.sort;
      const selected = key===state.sort;
      const descending = selected ? state.descending : key!=='name';
      button.setAttribute('aria-pressed',String(selected));
      button.title = sortTitle(key,descending) + (selected ? '. Нажмите, чтобы изменить порядок' : '');
      button.querySelector('span').hidden = !selected;
      button.querySelector('use').setAttribute('href','/today-icons.svg#'+(descending?'down':'up'));
    }
    const amount = [state.node,state.self,state.inactive,state.expiring].filter(Boolean).length;
    const count = more.querySelector('span');
    count.hidden = amount===0;
    count.textContent = amount;
    find('.user-counter [role=status]').textContent = `Показано ${results.length} из ${rows.length}`;
    find('.user-counter [data-clear]').hidden = !results.length || !(amount || state.query || state.mode!=='all');
    grid.innerHTML = cards(results,data,state.query);
    if (selectedId) find(`[data-person="${selectedId}"]`)?.classList.add('selected');
  }

  search.addEventListener('input',()=>{
    state.query = search.value;
    refresh();
  });
  filters.addEventListener('change',e=>{
    const field = e.target;
    state[field.name] = field.type==='checkbox' ? field.checked : field.value;
    refresh();
  });
  more.addEventListener('click',()=>{
    filters.hidden = !filters.hidden;
    more.setAttribute('aria-expanded',String(!filters.hidden));
  });
  root.addEventListener('click',e=>{
    const button = e.target.closest('button');
    if (!button || button.closest('dialog')) return;
    const {mode,sort,action,person,clear} = button.dataset;
    if (action) return panel.open(action);
    if (person) return openUser(person);
    if (mode) state.mode = mode;
    else if (sort) {
      state.descending = state.sort===sort ? !state.descending : sort!=='name';
      state.sort = sort;
    } else if (clear!=null) {
      Object.assign(state,defaults,{sort:state.sort,descending:state.descending});
      search.value = '';
      find('[name=node]').value = '';
      for (const field of filters.querySelectorAll('input')) field.checked = false;
      search.focus();
    } else return;
    refresh();
  });
  root.addEventListener('leave-view',()=>{sheet.close();profile?.leave();closed();});
  root.addEventListener('restore-view',restore);
  if (root.isConnected) restore();
  // Могут существовать черновики, добавленные на «Сегодня» до первого перехода.
  if (data.users.some(u=>u.local) || data.devices.some(d=>d.local)) refresh();
}
