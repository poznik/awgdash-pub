import {read,bookOf,commit} from './runtime.mjs';
import {prepare} from './today-model.mjs';

function tree(data) {
  for(const n of data.nodes) {
    const entry=document.querySelector('a.node[data-view="node-'+CSS.escape(n.slug)+'"]');
    if(!entry) continue;
    entry.title=entry.querySelector('.sr').textContent=n.status;
    entry.querySelector('.node-status').className='node-status '+(n.online?'up':'down');
    const count=entry.querySelector('.problems');
    count.hidden=!n.problems;
    count.textContent=n.problems||'';
  }
}

// Обработчики форм и разметку загружаем параллельно с данными экрана.
// Время последнего ответа относится к конкретному дереву, сохранённому во вкладке.
const refreshed=new WeakMap();

export async function screen(key,target,signal,background=false) {
  const priority=background?'low':'auto';
  let markup;
  if (key==='directory') {
    markup=await read(target.pathname+target.search,{signal,headers:{
      'Accept':'text/html','X-Awgdash-View':'panel',
    }},'html');
  } else if (key==='journal'||key==='observations') {
    const root=document.createElement('div');
    root.className='journal';
    root.dataset.watch=String(key==='observations');
    const [book,{journalIndex}]=await Promise.all([
      bookOf(key==='observations',signal,priority),import('./journal-model.mjs'),
    ]);
    signal.throwIfAborted();
    root.initialBook=book;
    root.initialIndex=journalIndex(book);
    return root;
  } else {
    const node=key.startsWith('node-');
    const source=node?'node?slug='+encodeURIComponent(key.slice(5)):key;
    const [s,v,model,info]=await Promise.all([
      read('/panel/data/'+source,{signal,priority}),
      import('./'+(node?'node':key)+'-view.mjs'),
      node?import('./node-model.mjs'):key==='limits'?import('./limits-model.mjs'):key==='settings'?import('./settings-model.mjs'):null,
      key==='settings'?read('/panel/settings',{signal,priority}):null,
    ]);
    signal.throwIfAborted();
    const {panel,park,directory,preferences,...rest}=s;
    const data=prepare(rest);
    if(!background)tree(data);
    if(key==='today') markup=v.today(data);
    if(key==='users') markup=v.users(data,directory);
    if(node) {
      const n=park.nodes.find(n=>n.slug===key.slice(5));
      markup=v.nodePage(model.nodeData(data,park,n.id));
    }
    if(key==='limits') markup=v.limitsPage(model.limitsData(data,panel),target.search);
    if(key==='settings'){
      const base=model.settingsData(data,preferences,null,info.name,info.brand);
      markup=v.settingsPage({...base,...info});
    }
  }
  const fragment=document.createElement('template');
  fragment.innerHTML=markup;
  const el=fragment.content.firstElementChild;
  if(key==='directory'&&!el?.matches('.directory-page'))throw Error('Не удалось открыть список');
  refreshed.set(el,performance.now());
  return el;
}

export function monitor() {
  const area=document.querySelector('#workspace'),status=document.querySelector('.environment');
  let busy=false;
  async function update() {
    if (busy||document.hidden) return;
    busy=true;
    let controller;
    const stop=()=>controller.abort();
    const el=area.firstElementChild,key=area.dataset.view;
    try {
      const data=prepare(await read('/panel/data/pulse'));
      tree(data);
      status.classList.remove('offline');
      status.title='Последний опрос '+new Date(data.at*1000).toLocaleTimeString('ru');
      if(el!==area.firstElementChild || !refreshed.has(el) || el.querySelector('dialog[open]'))return;
      if(performance.now()-refreshed.get(el)<30000)return;
      if(key==='today'||key==='users'||key.startsWith('node-')){
        controller=new AbortController();
        el.addEventListener('leave-view',stop,{once:true});
        const next=await screen(key,location,controller.signal);
        if(el===area.firstElementChild&&!el.querySelector('dialog[open]')){
          el.dispatchEvent(new CustomEvent('refresh-data',{detail:next}));
          refreshed.set(el,performance.now());
        }
      }
    } catch {
      if(controller?.signal.aborted)return;
      status.classList.add('offline');
      status.title='Нет связи с хабом. Показаны последние полученные данные.';
    } finally {
      el.removeEventListener('leave-view',stop);
      busy=false;
    }
  }
  setInterval(update,5000);
  document.addEventListener('visibilitychange',update);
}

export function mountList(el) {
  el.addEventListener('submit',e=>{
    const form=e.target;
    if(form.method!=='post')return;
    e.preventDefault();
    const path=new URL(form.action).pathname;
    if(path==='/users/purge'&&!confirm('Безвозвратно удалить всех пользователей и все устройства из корзины? Восстановить их будет нельзя.'))return;
    commit(path,Object.fromEntries(new FormData(form)),message=>{
      const error=el.querySelector('[role=alert]');
      error.textContent=message;
      error.hidden=false;
      error.scrollIntoView({block:'center'});
    },result=>result.path);
  });
}
