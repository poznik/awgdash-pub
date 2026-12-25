import {traffic} from './today-model.mjs';
import {chart, breakdown} from './today-chart.mjs';
import {drawers} from './today-drawers.mjs';

export function mountToday(root) {
  const data = JSON.parse(root.querySelector('#today-data').textContent);
  const flow = root.querySelector('.flow');
  const tip = root.querySelector('.bar-info');
  let report = traffic(data,'day');
  const panel = drawers(root, data, () => report);
  let pinned = false;
  let activeBar;
  let hideTimer;

  function hide() {
    clearTimeout(hideTimer);
    activeBar?.classList.remove('open');
    activeBar = null;
    tip.hidden = true;
    pinned = false;
  }
  function display(bar, pin) {
    hide();
    pinned = pin;
    activeBar = bar;
    bar.classList.add('open');
    tip.classList.toggle('pinned',pin);
    tip.innerHTML = breakdown(report, Number(bar.dataset.bar));
    tip.hidden = false;
    const r = bar.getBoundingClientRect();
    const x = r.right + 8 + tip.offsetWidth < innerWidth ? r.right + 8 : r.left-tip.offsetWidth-8;
    const mobile = innerWidth < 640;
    const top = mobile ? innerHeight - tip.offsetHeight - 12 : r.top - 25;
    tip.style.left = Math.max(12,Math.min(mobile ? (innerWidth-tip.offsetWidth)/2 : x, innerWidth-tip.offsetWidth-12))+'px';
    tip.style.top = Math.max(12,Math.min(top, innerHeight-tip.offsetHeight-12))+'px';
    tip.scrollTop = 0;
  }
  function refresh(period, selected, system, focus) {
    const scroll = flow.querySelector('.legend-scroll').scrollTop;
    hide();
    report = traffic(data,period,selected,system);
    flow.innerHTML = chart(data,report);
    flow.querySelector('.legend-scroll').scrollTop = focus==='[data-system]' || focus.startsWith('[data-period') ? 0 : scroll;
    flow.querySelector(focus)?.focus({preventScroll:true});
  }
  root.addEventListener('refresh-data',event=>{
    if(activeBar)return;
    const focused=document.activeElement;
    const attr=['period','system','user','back'].find(a=>focused.hasAttribute('data-'+a));
    if(flow.contains(focused)&&!attr)return;
    const target=flow.contains(focused)?`[data-${attr}="${CSS.escape(focused.dataset[attr])}"]`:'.no-focus';
    const next=event.detail;
    const fresh=JSON.parse(next.querySelector('#today-data').textContent);
    for (const key of ['users','devices','interfaces','nodes']) {
      data[key].splice(0,data[key].length,...fresh[key]);
      fresh[key]=data[key];
    }
    Object.assign(data,fresh);
    for(const key of ['.fleet','.below','.snapshot'])root.querySelector(key).replaceWith(next.querySelector(key));
    root.querySelector('.urgent')?.remove();
    const urgent=next.querySelector('.urgent');
    if(urgent)root.querySelector('.fleet').before(urgent);
    refresh(report.period,report.selected?.id,report.system,target);
  });
  function highlight(id) {
    for (const group of flow.querySelectorAll('[data-segment]')) {
      group.classList.toggle('dim',!!id && !report.selected && group.dataset.segment !== id);
    }
  }
  flow.addEventListener('pointerover', e => {
    if (e.pointerType !== 'mouse') return;
    const line = e.target.closest('.legend-line');
    if (line) highlight(line.querySelector('[data-user]').dataset.user);
    const bar = e.target.closest('[data-bar]');
    if (!bar || pinned) return;
    clearTimeout(hideTimer);
    if (bar !== activeBar) display(bar,false);
  });
  function deferHide() {
    if (!pinned) hideTimer = setTimeout(hide,180);
  }
  flow.addEventListener('pointerout', e => {
    const line = e.target.closest('.legend-line');
    if (line && !line.contains(e.relatedTarget)) highlight(null);
    const bar = e.target.closest('[data-bar]');
    if (bar && !bar.contains(e.relatedTarget)) deferHide();
  });
  tip.addEventListener('click',e => { if (e.target.closest('[data-dismiss]')) hide(); });
  flow.addEventListener('focusin',e => {
    if (e.target.matches('[data-user]:focus-visible')) highlight(e.target.dataset.user);
    // Браузер сначала докручивает рабочую область до выбранного столбца.
    if (e.target.matches('[data-bar]:focus-visible')) requestAnimationFrame(() => {
      if (document.activeElement===e.target && !pinned) display(e.target,false);
    });
  });
  flow.addEventListener('focusout',e => {
    if (e.target.matches('[data-user]')) highlight(null);
    if (e.target.matches('[data-bar]') && !pinned) hide();
  });
  document.addEventListener('keydown',e => { if(e.key==='Escape') hide(); });
  document.addEventListener('pointerdown',e => {
    if (!tip.contains(e.target) && !e.target.closest('[data-bar]')) hide();
  });
  window.addEventListener('resize',hide);
  root.addEventListener('leave-view', () => {
    hide();
    highlight(null);
    root.querySelector('dialog[open]')?.close();
  });
  document.querySelector('#workspace').addEventListener('scroll',hide,{passive:true});
  flow.addEventListener('change',e => {
    if (!e.target.matches('[data-system]')) return;
    const selected = report.selected?.id;
    refresh(report.period,selected===data.system ? null : selected,e.target.checked,'[data-system]');
  });
  root.addEventListener('click',e => {
    const button = e.target.closest('button');
    if (!button || !root.contains(button) || button.closest('dialog')) return;
    const {bar, user, all, period, report: owner, node, device, event, action} = button.dataset;
    if (bar != null) {
      if (activeBar===button && pinned) hide();
      else display(button,true);
      return;
    }
    hide();
    const selected = report.selected?.id;
    if (period) refresh(period,selected,report.system,`[data-period="${period}"]`);
    if (user || all!=null) {
      const next = all!=null || selected===Number(user) ? null : Number(user);
      refresh(report.period,next,report.system,`[data-user="${user || selected}"]`);
      if (next && innerWidth<=760) flow.scrollIntoView({block:'start'});
    }
    if (action) panel.open(action);
    if (owner) panel.open('traffic',+owner);
    if (node) panel.open('node',+node);
    if (device) panel.open('device',+device);
    if (event) panel.open('event',+event);
  });
}
