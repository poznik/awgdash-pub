import {live,bookOf} from './runtime.mjs';
import {journalIndex,journalState,journalURL,selectJournal,newRows} from './journal-model.mjs';
import {journalContents,results,details} from './journal-view.mjs';
import {drafts,localActions} from './user-fields.mjs';

function indexWithDrafts(book) {
  const data={...book,users:[...book.users],devices:[...book.devices]};
  for (const {list,item} of drafts) data[list].push(item);
  return journalIndex(data,localActions);
}

export function mountJournal(root) {
  const workspace=document.querySelector('#workspace');
  const watch=root.dataset.watch==='true';
  const find=selector=>root.querySelector(selector);
  // В истории браузера могут чередоваться разные выборки одного журнала.
  const positions=new Map();
  const listKey=s=>journalURL({...s,entry:''});
  let book=root.initialBook,index,state,next,waiting=false,expanded=false,localCount=0;
  delete root.initialBook;
  const read=q=>journalState(index.at,q,watch);
  const row=id=>find(`[data-entry="${CSS.escape(String(id))}"]`);
  const focus=el=>el?.focus({preventScroll:true});
  const dialog=()=>find('dialog');
  const updateURL=()=>history.replaceState(history.state,'',journalURL(state));

  function notify() {
    const update=find('[data-new]');
    update.hidden=!next;
    if (!next) return;
    const count=newRows(index,next.index,state);
    if(live && !count){update.hidden=true;return;}
    const title={events:'Новых событий',actions:'Новых действий',observations:'Новых записей'}[state.mode];
    update.textContent=count?title+' · '+count:'Обновить снимок журнала';
  }
  function counts(r) {
    const count=find('[data-filters] span');
    count.textContent=r.active.length;
    count.hidden=!r.active.length;
    notify();
  }
  function refresh() {
    state.page=1;
    state.entry='';
    const r=selectJournal(index,state);
    find('.log-results').innerHTML=results(index,state,r);
    counts(r);
    updateURL();
  }
  function display(e) {
    const sheet=dialog();
    row(e.id)?.classList.add('selected');
    sheet.innerHTML=details(e,state);
    sheet.showModal();
    focus(find('[data-close]'));
  }
  function close() {
    if (history.state?.logDetail) return history.back();
    const item=row(state.entry);
    dialog().close();
    item?.classList.remove('selected');
    state.entry='';
    updateURL();
    item?.scrollIntoView({block:'nearest'});
    focus(item);
  }
  function render(focusTarget) {
    const top=workspace.scrollTop;
    if (dialog()?.open) dialog().close();
    root.innerHTML=journalContents(index,state,expanded);
    const r=selectJournal(index,state);
    counts(r);
    workspace.scrollTop=top;
    if (r.selected) {
      dialog().close();
      display(r.selected);
    } else if (focusTarget) focus(find(focusTarget));
  }
  function restore() {
    if (!book || !root.isConnected) return;
    if (localCount!==localActions.length) {
      localCount=localActions.length;
      index=indexWithDrafts(book);
      if (next) next.index=indexWithDrafts(next.book);
    }
    const previous=state;
    state=read(location.search);
    const saved=positions.get(listKey(state));
    const same=previous && listKey(previous)===listKey(state);
    if (!same) expanded=saved?.expanded||false;
    render();
    if (!same) workspace.scrollTop=saved?.top||0;
    if (dialog().open && saved?.entry===state.entry) find('.profile-body').scrollTop=saved.detail;
    if (same && previous.entry && !state.entry) focus(row(previous.entry));
  }

  // Проверяем только файл на этом ПК. Пока читают старую запись, не меняем
  // ни её содержимое, ни положение строк, даже когда снимок уже заменили.
  async function check() {
    if (waiting || book && (!root.isConnected || document.hidden)) return;
    waiting=true;
    try {
      const since=next?.book.at || book?.at;
      const query=new URLSearchParams();
      if (watch) query.set('mode','observations');
      if (since) query.set('since',since);
      const response=live?null:await fetch('/events/history.json'+(query.size?'?'+query:''),{redirect:'error'});
      if (!live && !response.ok) throw Error();
      find('.log-error').hidden=true;
      if (response?.status===204) return;
      const fresh=live?await bookOf(watch):await response.json();
      const prepared=indexWithDrafts(fresh);
      if (book) {
        next={book:fresh,index:prepared};
        notify();
      } else {
        book=fresh;
        index=prepared;
        localCount=localActions.length;
        restore();
      }
    } catch {
      find('.log-error').hidden=false;
    } finally {waiting=false;}
  }

  root.addEventListener('input',e=>{
    if (!state || e.target.name!=='q') return;
    state.q=e.target.value;
    refresh();
  });
  root.addEventListener('change',e=>{
    const field=e.target;
    if (!state || !field.name || field.name==='q') return;
    if (!field.value && field.type==='date') {field.value=state[field.name];return;}
    state[field.name]=field.value;
    if (field.name==='range') {
      if (field.value==='custom') {
        state=read(new URL(journalURL(state),location.origin).search);
        find('[name=from]').value=state.from;
        find('[name=to]').value=state.to;
      }
      find('.log-dates').hidden=field.value!=='custom';
    }
    refresh();
  });
  root.addEventListener('click',e=>{
    if (e.button!==0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const b=e.target.closest('button,a');
    if (b?.hasAttribute('data-retry')) return check();
    if (!state) return;
    if (e.target===dialog() && e.clientX<dialog().getBoundingClientRect().left) return close();
    if (!b || b.hasAttribute('data-route')) return;
    e.preventDefault();
    const a=b.dataset;
    if ('close' in a) return close();
    if (a.entry) {
      const selected=selectJournal(index,state).entries.find(x=>String(x.id)===a.entry);
      if (!selected) return;
      state.entry=a.entry;
      history.pushState({logDetail:true},'',journalURL(state));
      display(selected);
      return;
    }
    if ('filters' in a) {
      expanded=!expanded;
      b.setAttribute('aria-expanded',String(expanded));
      find('#log-fields').hidden=!expanded;
      return;
    }
    if (a.remove) {
      state[a.remove]='';
      find('[name='+a.remove+']').value='';
      refresh();
      focus(find(a.remove==='q'?'[name=q]':'[data-filters]'));
      return;
    }
    let target='[name=q]';
    if (a.mode) {
      if (state.mode===a.mode) return;
      const {q,range,from,to,node,interface:link,user,device}=state;
      state={q,range,from,to,node,interface:link,user,device,mode:a.mode,page:1};
      target='[data-mode='+a.mode+']';
    } else if ('clear' in a) {
      const {mode,range,from,to}=state;
      state={mode,range,from,to,q:'',page:1};
    } else if ('all' in a) {
      state.range='all';state.page=1;target='[name=range]';
    } else if (a.page) {
      state.page=Number(a.page);
      target='[data-entry]';
    } else if ('new' in a && next) {
      ({book,index}=next);
      next=null;
      state.page=1;
      target='[data-entry]';
    } else return;
    state.entry='';
    render(target);
    workspace.scrollTop=0;
    updateURL();
  });
  root.addEventListener('cancel',e=>{e.preventDefault();close();},true);
  root.addEventListener('leave-view',()=>{
    if (state) positions.set(listKey(state),{top:workspace.scrollTop,expanded,
      entry:state.entry,detail:find('.profile-body')?.scrollTop});
    if (dialog().open) dialog().close();
  });
  root.addEventListener('restore-view',restore);
  document.addEventListener('visibilitychange',()=>{if (!document.hidden && root.isConnected) check();});
  setInterval(()=>{if (root.isConnected && !document.hidden) check();},live?30000:5000);
  if (book) {
    index=root.initialIndex||indexWithDrafts(book);
    delete root.initialIndex;
    localCount=localActions.length;
    return restore();
  }
  return check();
}
