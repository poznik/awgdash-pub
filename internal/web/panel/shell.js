// Сохранённый вид применяем до отрисовки меню.
(() => {
  const root = document.documentElement;
  const narrow = matchMedia('(max-width: 760px)');
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const service=root.dataset.panel;
  const prefix = service?'awgdash.':'awgdash.preview.';
  const module = name => import((service||'/')+name+'.mjs');
  function preference(key, value) {
    try {
      if (value === undefined) return localStorage.getItem(prefix + key);
      localStorage.setItem(prefix + key, value);
    } catch { /* Без хранилища настройки действуют до обновления страницы. */ }
  }
  const theme = preference('theme');
  root.dataset.theme = theme || (dark.matches ? 'dark' : 'light');
  root.toggleAttribute('data-compact', preference('compact') === 'yes');
  root.classList.add('js');

  document.addEventListener('DOMContentLoaded', async () => {
    const find = selector => document.querySelector(selector);
    const sidebar = find('#sidebar');
    const park = find('.park');
    const toggle = find('.menu-switch');
    const close = find('.close-menu');
    const themeButton = find('.theme-switch');
    const fullButton = find('.fullscreen');
    const compact = () => root.hasAttribute('data-compact') && !narrow.matches;
    const drawer = () => root.hasAttribute('data-drawer');
    const label = (button, text) => {
      button.title = text;
      button.setAttribute('aria-label', text);
    };

    // Дерево остаётся открытым для прямой ссылки на узел.
    park.open = park.hasAttribute('data-current') || preference('park') !== 'closed';
    park.addEventListener('toggle', () => preference('park', park.open ? 'open' : 'closed'));
    park.querySelector('summary').addEventListener('click', event => {
      if (!compact()) return;
      event.preventDefault();
      setCompact(false);
      park.open = true;
    });
    function setCompact(value) {
      root.toggleAttribute('data-compact', value);
      preference('compact', value ? 'yes' : 'no');
      syncMenu();
    }
    function syncMenu() {
      const expanded = narrow.matches ? drawer() : !compact();
      label(toggle, expanded ? 'Свернуть меню' : 'Открыть меню');
      toggle.setAttribute('aria-expanded', String(expanded));
      sidebar.inert = narrow.matches && !drawer();
      find('.right').inert = drawer();
      find('.skip').inert = drawer();
    }
    function setDrawer(open) {
      root.toggleAttribute('data-drawer', open);
      syncMenu();
      if (open) close.focus();
      else toggle.focus();
    }
    toggle.addEventListener('click', () => {
      if (narrow.matches) setDrawer(true);
      else setCompact(!compact());
    });
    close.addEventListener('click', () => setDrawer(false));
    find('.shade').addEventListener('click', () => setDrawer(false));
    narrow.addEventListener('change', () => {
      if (drawer() || sidebar.contains(document.activeElement)) setDrawer(false);
      else syncMenu();
    });
    document.addEventListener('keydown', event => {
      if (drawer() && event.key === 'Escape') setDrawer(false);
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted && drawer()) setDrawer(false);
    });
    syncMenu();

    // Адреса остаются обычными ссылками. Внутри вкладки у каждого экрана
    // сохраняем его DOM и состояние, не пересоздавая каркас при переходах.
    const workspace = find('#workspace');
    const heading = find('#title');
    let suffix = document.title.slice(heading.textContent.length);
    document.addEventListener('settings-brand',event=>{
      find('.path .root').textContent=event.detail;
      suffix=' · '+event.detail+(service?'':' · Локальный стенд');
      document.title=heading.textContent+suffix;
    });
    const failure = find('.navigation-error');
    const menu = new Map([...sidebar.querySelectorAll('nav a')].map(a => [a.pathname,a]));
    const observations='/settings/traffic/observations';
    menu.set(observations,menu.get('/settings/traffic'));
    const screens = new Map();
    const opened=new Set();
    const modules = {
      today:['today','mountToday'], users:['users','mountUsers'], node:['node','mountNode'],
      journal:['journal','mountJournal'],observations:['journal','mountJournal'],
      settings:['settings','mountSettings'],limits:['limits','mountLimits'],
    };
    const kind = key => key.startsWith('node-')?'node':key;
    const empty = find('#empty-section')?.content.firstElementChild;
    let shown={element:workspace.firstElementChild};
    let pending,app,prefetch,started=false;
    history.scrollRestoration = 'manual';

    // Справочники используют серверные формы, но открываются внутри той же панели.
    function route(url) {
      const path=url.pathname;
      const list=service && (path==='/devices'?'Устройства':path==='/users/orphans'?'Пиры-сироты':
        path==='/users'&&url.searchParams.get('trash')==='1'?'Корзина':'');
      const person=/^\/(users|devices)\/\d+/.test(path);
      const link=menu.get(list||person?'/users':path);
      if(!link)return;
      const key=list?'directory':path===observations?'observations':link.dataset.view||'empty';
      return {key,link,title:list||link.querySelector('.node-name, .label').textContent,
        id:list?path+url.search:key,url};
    }

    function mount(key,element,client) {
      const name=modules[kind(key)]?.[1];
      if(name) return client[name](element);
      if(key==='directory') client.mountList(element);
    }

    function clientFor(key) {
      if(key==='directory')return app;
      const name=modules[kind(key)]?.[0];
      if(name)return module(name);
    }

    function savePosition() {
      shown.top=workspace.scrollTop;
      shown.legendTop=shown.element.querySelector('.legend-scroll')?.scrollTop || 0;
      shown.element.dispatchEvent(new Event('leave-view'));
    }
    function display(next) {
      shown=next;
      workspace.replaceChildren(next.element);
      workspace.scrollTop=next.top||0;
      const legend=next.element.querySelector('.legend-scroll');
      if(legend)legend.scrollTop=next.legendTop||0;
    }
    function select({key,link,title,url}) {
      const node=link.classList.contains('node');
      sidebar.querySelector('[aria-current]')?.removeAttribute('aria-current');
      link.setAttribute('aria-current','page');
      park.toggleAttribute('data-current',node||url.pathname==='/servers');
      if(node||url.pathname==='/servers')park.open=true;
      const group=link.closest('.retired-group');
      if(group)group.open=true;
      find('.parent').hidden=find('.parent + .icon').hidden=!node;
      heading.textContent=title;
      document.title=title+suffix;
      workspace.dataset.view=key;
      if(service)failure.querySelector('a').href=fallback(url);
    }
    function fallback(url) {
      const next=new URL(url);
      if(next.pathname===observations)next.pathname='/settings/traffic';
      next.searchParams.set('classic','1');
      return next.href;
    }

    function restore(key,push,target) {
      if(service || !push || target || shown.element.matches('.journal,.limits-screen,.settings-screen'))
        shown.element.dispatchEvent(new Event('restore-view'));
      else if(key.startsWith('node-')) shown.element.dispatchEvent(new Event('enter-node'));
    }
    function cache(key,screen) {
      if(key!=='directory')screens.set(key,screen);
      if(!service || started)return;
      started=true;
      module('prefetch').then(({prepareSections})=>{
        const routes=[...menu.keys()].map(path=>route(new URL(path,location.origin)))
          .filter(r=>r && !opened.has(r.key) && !screens.has(r.key));
        // Начинаем с обычных рабочих разделов. Архив и наблюдения идут в конце.
        const weight=r=>r.link.closest('.retired-group')?5:
          ({today:0,users:0,limits:1,journal:2,settings:2,observations:4})[r.key]??3;
        routes.sort((a,b)=>weight(a)-weight(b));
        prefetch=prepareSections(routes,
          (r,signal)=>prepare(r,signal,true),()=>!!pending);
      }).catch(()=>{}); // Если модуль недоступен, работает обычная навигация.
    }
    function cached(key) {
      const screen=screens.get(key);
      if(!screen)return;
      // Не оставляем надолго устаревшую версию правил или состояние оповещений.
      if(service && (key==='settings'||key==='limits') && performance.now()-screen.loaded>30000)return;
      return screen;
    }
    document.addEventListener('panel-changed',()=>{
      screens.delete('settings');
      screens.delete('limits');
    });

    function prepare(next,signal,background=false) {
      return Promise.all([load(next,signal,background),clientFor(next.key)]);
    }

    async function load(next,signal,background) {
      const {key,url}=next;
      if(service){
        const api=await app;
        signal.throwIfAborted();
        return api.screen(key,url,signal,background);
      }
      const response=await fetch(url.pathname,{signal,headers:{'X-Awgdash-View':'workspace'},redirect:'error'});
      if(!response.ok) throw Error('Не удалось получить раздел');
      const fragment=document.createElement('template');
      fragment.innerHTML=await response.text();
      return fragment.content.firstElementChild;
    }
    // Сначала меняем адрес и рабочую область. Во время загрузки можно перейти
    // дальше. Только последнему переходу разрешено показать данные или ошибку.
    async function show(next,{push=false,target,initial=false,retry=false}={}) {
      const {key,id,url}=next;
      opened.add(key);
      failure.hidden=true;
      if(drawer())setDrawer(false);
      const same=!initial && !retry && shown.id===id && !shown.failed;
      if(same && push && !target)return;
      const state=key==='settings' && target?.hash ? {setting:true} : target?.hasAttribute('data-limit') ?
        {fromLimits:{group:target.dataset.group,message:target.dataset.message}} :
        target?.closest('.log-sheet') ? {fromJournal:true} : null;
      if(!same && !initial && (service || !pending))savePosition();
      if(push)history.pushState(state,'',url);
      if(same) {
        if(!pending)restore(key,push,target);
        return;
      }
      pending?.abort();
      pending=null;
      select(next);
      if(!initial&&!sidebar.contains(document.activeElement))workspace.focus({preventScroll:true});
      const ready=cached(key);
      if(ready) {
        display(ready);
        restore(key,push,target);
        prefetch?.schedule();
        return;
      }
      const job=prefetch?.take(key);
      const request=job?.controller||new AbortController();
      const timeout=setTimeout(()=>request.abort(),15000);
      pending=request;
      if(service && !initial && job?.loaded==null) {
        display({id,element:find('#pending-section').content.firstElementChild.cloneNode(true)});
      } else if(initial)shown.id=id;
      else shown={id,element:workspace.firstElementChild};
      try {
        const [element,client]=await Promise.race([
          job?.promise||prepare(next,request.signal),
          new Promise((_,reject)=>request.signal.addEventListener('abort',()=>reject(request.signal.reason),{once:true})),
        ]);
        if(request!==pending)return;
        await mount(key,element,client);
        if(request!==pending)return;
        const screen={id,element,loaded:job?.loaded??performance.now()};
        display(screen);
        restore(key,push,target);
        cache(key,screen);
      } catch(err) {
        if(request!==pending)return;
        request.abort();
        if(!service){failure.hidden=false;return;}
        const element=find('#failed-section').content.firstElementChild.cloneNode(true);
        element.querySelector('a').href=fallback(new URL(location.href));
        display({id,element,failed:true});
      } finally {
        clearTimeout(timeout);
        if(request===pending) {
          pending=null;
          prefetch?.schedule();
        }
      }
    }

    document.addEventListener('click',e=>{
      if(e.defaultPrevented || e.button!==0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)return;
      if(e.target.closest('[data-retry]'))return show(route(new URL(location.href)),{retry:true});
      const link=e.target.closest('a[href]');
      if(!link||link.target||link.hasAttribute('download')||link.origin!==location.origin)return;
      const url=new URL(link.href);
      if(url.searchParams.has('classic'))return;
      const next=route(url);
      if(!next)return;
      const target=link.hasAttribute('data-route')?link:null;
      if(!target && next.key!=='directory' && !(service && shown.element.matches('.directory-page')) &&
         (link.search||link.hash||!menu.has(link.pathname)))return;
      e.preventDefault();
      show(next,{push:true,target});
    });
    workspace.addEventListener('submit',e=>{
      if(!service||e.defaultPrevented||!e.target.matches('.directory-form'))return;
      e.preventDefault();
      const url=new URL(e.target.action);
      url.search=new URLSearchParams(new FormData(e.target));
      show(route(url),{push:true});
    });
    window.addEventListener('popstate',()=>{
      if(!shown.element.dispatchEvent(new Event('before-restore',{cancelable:true})))return;
      const next=route(new URL(location.href));
      if(next)show(next);
    });

    const first=workspace.dataset.view;
    const initial=route(new URL(location.href));
    if(service){
      app=module('service');
      app.then(api=>api.monitor()).catch(()=>{failure.hidden=false;});
    }
    if(service && first!=='directory') {
      show(initial,{initial:true});
    } else {
      shown.id=initial?.id||first;
      const entry=shown;
      if(empty && first!=='empty')screens.set('empty',{id:'empty',element:empty});
      Promise.resolve(clientFor(first)).then(client=>mount(first,entry.element,client))
        .then(()=>cache(first,entry)).catch(()=>{failure.hidden=false;});
    }

    function showTheme(value) {
      root.dataset.theme = value;
      const night = value === 'dark';
      label(themeButton, night ? 'Включить светлую тему' : 'Включить тёмную тему');
      themeButton.querySelector('use').setAttribute('href', '/icons.svg#' + (night ? 'today' : 'moon'));
    }
    showTheme(root.dataset.theme);
    themeButton.addEventListener('click', () => {
      showTheme(root.dataset.theme === 'dark' ? 'light' : 'dark');
      preference('theme', root.dataset.theme);
    });
    dark.addEventListener('change', () => {
      if (!preference('theme')) showTheme(dark.matches ? 'dark' : 'light');
    });
    if (document.fullscreenEnabled) {
      fullButton.hidden = false;
      fullButton.title = 'На весь экран';
      fullButton.addEventListener('click', async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen();
          else await root.requestFullscreen();
        } catch { label(fullButton, 'Браузер не разрешил полноэкранный режим'); }
      });
      document.addEventListener('fullscreenchange', () => {
        const full = !!document.fullscreenElement;
        label(fullButton, full ? 'Выйти из полноэкранного режима' : 'На весь экран');
        fullButton.querySelector('use').setAttribute('href', '/icons.svg#' + (full ? 'shrink' : 'expand'));
      });
    }

    const zone = {timeZone: 'UTC'};
    const date = new Intl.DateTimeFormat('ru', {...zone, weekday: 'long', day: 'numeric', month: 'long'});
    const clock = new Intl.DateTimeFormat('ru', {...zone, hour: '2-digit', minute: '2-digit'});
    function refreshTime() {
      const now = new Date();
      const text = date.format(now);
      find('.date span').textContent = text[0].toUpperCase() + text.slice(1);
      find('.date').dateTime = now.toISOString();
      find('.clock').textContent = clock.format(now);
    }
    refreshTime();
    setInterval(refreshTime, 10000);
    document.addEventListener('visibilitychange', refreshTime);
  });
})();
