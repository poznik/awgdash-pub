import {overview} from './node-view.mjs';
import {wireCharts} from './node-charts.mjs';
import {ranges,isArchive} from './node-model.mjs';
import {interfacePanel} from './interface-panel.mjs';
import {lookup,readLocal} from './user-fields.mjs';
import {peerRows} from './interface-view.mjs';

export function mountNode(root) {
  const original=JSON.parse(root.querySelector('#node-data').textContent);
  const n=structuredClone(original);
  const area=root.querySelector('.node-overview');
  const dialog=root.querySelector('.interface-panel');
  const base='/servers/'+n.slug;
  const park=document.querySelector('.park');
  const entry=park.querySelector('a[href="'+CSS.escape(base)+'"]').closest('li');
  const group=park.querySelector('.retired-group');
  const home=park.querySelector(':scope > ul');
  const after=entry.nextElementSibling;
  const panel=interfacePanel(dialog,n,{address,changed,close,device});
  let range='day',dirty=false,source,profile,directory,fromPeer,opening=false;
  root.addEventListener('refresh-data',event=>{
    if(area.contains(document.activeElement))return;
    Object.assign(n,JSON.parse(event.detail.querySelector('#node-data').textContent));
    directory=null;
    profile?.destroy();profile=null;
    paint();
  });
  function paint() {
    const archive=area.querySelector('.archive-links')?.open;
    area.innerHTML=overview(n,range,dirty);
    if (!n.retired&&!n.deleted) wireCharts(area,n,range);
    if (archive && area.querySelector('.archive-links')) area.querySelector('.archive-links').open=true;
    if (source) area.querySelector(source)?.classList.add('selected');
  }
  function updateTree() {
    const list=group.querySelector('ul');
    if (n.retired) {
      if (entry.parentNode!==list) list.append(entry);
      group.open=true;
    } else if (entry.parentNode!==home) home.insertBefore(entry,after?.parentNode===home?after:null);
    entry.hidden=!!n.deleted;
    group.hidden=!list.querySelector('li:not([hidden])');
    entry.querySelector('.node-status').classList.toggle('inactive',!!n.retired);
  }
  function changed() {
    dirty=true;
    updateTree();
    paint();
  }
  function address(ctx,push=false) {
    const url=new URL(base,location.origin);
    if (range!=='day') url.searchParams.set('range',range);
    if (ctx?.i) {
      url.searchParams.set('interface',ctx.i.id);
      url.searchParams.set('tab',ctx.tab);
      if (ctx.tab==='peers' && ctx.peerRange!==range) url.searchParams.set('period',ctx.peerRange);
    } else if (ctx) url.searchParams.set('about','1');
    if (push) history.pushState({nodePanel:n.slug},'',url);
    else history.replaceState(history.state,'',url);
  }
  function show(i,key,period,push=false) {
    source=i?`[data-link="${i.id}"]`:'[data-cmd=about]';
    area.querySelector(source)?.classList.add('selected');
    panel.open(i,range,key,period);
    if (push) address(panel.current,true);
  }
  function hide() {
    panel.hide();
    const focus=source && area.querySelector(source);
    source=null;
    focus?.classList.remove('selected');
    if (focus && root.isConnected) {
      const archive=focus.closest('details');
      if (archive) archive.open=true;
      focus.focus({preventScroll:true});
    }
  }
  function close() {
    if (history.state?.nodePanel===n.slug || history.state?.fromJournal) history.back();
    else {hide();address();}
  }
  function toUser(id,key) {
    history.pushState(null,'','/users/'+id+'#'+key);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
  function backToPeers() {
    if (!fromPeer) return;
    const {target,top}=fromPeer;
    fromPeer=null;
    if (!root.isConnected||!panel.current) return;
    dialog.showModal();
    dialog.querySelector('.profile-body').scrollTop=top;
    dialog.querySelector(target)?.focus({preventScroll:true});
  }
  function prepareDetail(detail) {
    // Подставляем локальные умолчания только в пример профиля этого узла.
    directory.interfaces=directory.interfaces.filter(link=>link.node!==n.id);
    for (const i of n.links) {
      if (isArchive(i)) continue;
      directory.interfaces.push(i);
      const entry=lookup(detail.defaults,i.id)||{id:i.id};
      if (!detail.defaults.includes(entry)) detail.defaults.push(entry);
      Object.assign(entry,{dns:i.dns,mtu:i.mtu,port:i.port,allowed:i.allowed,keepalive:i.keepalive,endpoints:i.endpoints});
    }
  }
  function syncDevice() {
    const ctx=panel.current;
    const id=fromPeer.device;
    const target=lookup(n.devices,id);
    const fresh=lookup(directory.devices,id);
    if (target && fresh) Object.assign(target,{name:fresh.name,status:fresh.status,owner:fresh.owner});
    if (target && !fresh) n.devices.splice(n.devices.indexOf(target),1);
    if (!target && fresh) n.devices.push({...fresh});
    for (const p of ctx.i.peers) {
      if (p.id===fromPeer.id) p.device=fresh?id:null;
    }
    dialog.querySelector('.peer-list').innerHTML=peerRows(ctx);
    changed();
  }
  async function device(ctx,p,b) {
    if (opening) return;
    opening=true;
    try {
      if (!profile) {
        const [{userPanel},data]=await Promise.all([import('./user-panel.mjs'),readLocal('/servers/directory.json',n.at)]);
        directory=data;
        profile=userPanel(root,directory,{fromPeer:true,closed:backToPeers,toUser,prepareDetail,updated:syncDevice});
      }
      if (!dialog.open||panel.current!==ctx||!b.isConnected) return;
      let d=lookup(directory.devices,p.device);
      if (!d && lookup(n.devices,p.device)?.adopted) {
        d={...lookup(n.devices,p.device),preset:'phone',canIssue:false,seen:p.seen,firstSeen:p.first,
          sample:p.sample,present:1,down:p.down,up:p.up,lastDown:p.lastDown,lastUp:p.lastUp};
        directory.devices.push(d);
      }
      if (!d) return panel.message('Устройство отсутствует в снимке.',true);
      fromPeer={device:d.id,id:p.id,target:`[data-peer="${p.id}"]`,top:dialog.querySelector('.profile-body').scrollTop};
      dialog.close();
      await profile.open(d.owner,false,d);
    } catch {
      if (fromPeer) {profile?.leave();backToPeers();}
      if (dialog.open) panel.message('Не удалось открыть устройство. Проверьте, не обновился ли снимок.',true);
    } finally {opening=false;}
  }
  function restore() {
    const q=new URLSearchParams(location.search);
    const target=Object.hasOwn(ranges,q.get('range'))?q.get('range'):'day';
    const i=lookup(n.links,q.get('interface'));
    if (fromPeer) {
      address(panel.current,true);
      profile.requestClose();
      return;
    }
    if (panel.current?.dirty) {
      address(panel.current,true);
      panel.guard(()=>history.back());
      return;
    }
    if (panel.current) hide();
    if (range!==target) {range=target;paint();}
    if (!n.deleted && (q.has('about') || i && !n.retired)) show(i,q.get('tab'),q.get('period'));
  }
  area.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if (!b) return;
    const {range:key,cmd,link,id}=b.dataset;
    if (key) {
      range=key;paint();address();
      area.querySelector('[aria-pressed=true]').focus({preventScroll:true});
    } else if (link || cmd==='about') show(lookup(n.links,link),'general',range,true);
    else if (cmd==='owner') toUser(id,'devices');
    else if (cmd==='reset') {
      delete n.deleted;
      Object.assign(n,structuredClone(original));
      profile?.destroy();
      directory=profile=null;dirty=false;
      updateTree();paint();
      area.querySelector('[data-cmd=about]')?.focus();
    }
  });
  root.addEventListener('leave-view',()=>{
    if (fromPeer) {fromPeer=null;profile.leave();}
    if (panel.current) hide();
  });
  root.addEventListener('restore-view',restore);
  root.addEventListener('enter-node',()=>address());
  wireCharts(area,n,range);
  if (root.isConnected) restore();
}
