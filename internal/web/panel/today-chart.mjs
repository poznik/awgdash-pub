import { activeDevices, periods } from './today-model.mjs';
import { esc, icon, date, clock, decimal, dot, bytes, speed, directions, rates, trafficPair } from './today-format.mjs';

// Одинаковое число байт занимает одинаковую высоту в обоих направлениях.
export function scale(bars) {
  const down = Math.max(...bars.map(b => b.down),1);
  const up = Math.max(...bars.map(b => b.up),1);
  const magnitude = 1000 ** Math.floor(Math.log10(Math.max(down, up))/3);
  const target = Math.max(down,up) / (Math.min(down,up)*2 > Math.max(down,up) ? 3 : 4);
  const base = 10 ** Math.floor(Math.log10(target));
  const step = base * [1,1.5,2,2.5,3,4,5,6,8,10].find(n => n*base >= target);
  const top = Math.ceil(down/step);
  const bottom = Math.ceil(up/step);
  const unit = ['Б','КБ','МБ','ГБ','ТБ','ПБ'][Math.round(Math.log10(magnitude)/3)];
  const marks = Array.from({length:top+bottom+1},(_,i) => top-i);
  const axis = marks.map(n => `<span class="${n===0 ? 'zero' : ''}"><span>${n===0 ? 0 : decimal(n*step/magnitude,2)}</span></span>`).join('');
  return {axis, unit, zero: top/(top+bottom)*300, ratio: 300/((top+bottom)*step)};
}

export function interval(bar, hourly, current) {
  const stamp = hourly ? `${date(bar.from)}, ${clock(bar.from)}–${clock(bar.to)}` :
    date(bar.from)+(current ? ' до '+clock(bar.to) : '');
  return stamp + (current ? ' · не завершён' : '');
}

function column(b, i, report, y) {
  let high = y.zero, low = y.zero;
  const segment = (p,at,height) => `<rect data-segment="${p.id}" fill="${p.color}" width="100" y="${at.toFixed(3)}" height="${height.toFixed(3)}"/>`;
  let downloads = '', uploads = '';
  for (const p of b.parts) {
    const dh = p.down*y.ratio, uh = p.up*y.ratio;
    high -= dh;
    if (dh) downloads += segment(p,high,dh);
    if (uh) uploads += segment(p,low,uh);
    low += uh;
  }
  const last = i===report.bars.length-1;
  const tick = report.hourly ? clock(b.from).slice(0,2) : date(b.from).split(' ')[0];
  const stride = report.hourly ? 3 : report.period==='month' ? 4 : 1;
  const label = interval(b,report.hourly,last) + (b.known ? ' · скачано '+bytes(b.down)+', отдано '+bytes(b.up) : ' · нет данных');
  return `<button data-bar="${i}" class="bar ${b.known ? '' : 'gap'} ${last ? 'partial' : ''}" aria-label="${label}" aria-controls="bar-info">
    <svg class="downloads" viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden="true">${downloads}</svg>
    <svg class="uploads" viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden="true">${uploads}</svg>
    ${i%stride===0 || last ? `<span class="tick ${!last && report.bars.length>10 && report.bars.length-1-i<2 ? 'near-end' : ''}">${tick}</span>` : ''}
  </button>`;
}

function legend(report) {
  return `<div class="legend">
    <div class="legend-title"><span>Пользователи · ${report.rows.length}</span>${directions.map(d=>`<span>${d.arrow} ${d.label}</span>`).join('')}</div>
    <div class="legend-scroll" aria-label="Пользователи по расходу трафика">${report.rows.map(row => `<div class="legend-line ${report.selected?.id===row.id ? 'chosen' : ''}">
      <button data-user="${row.id}" aria-pressed="${report.selected?.id===row.id}" title="${esc(row.name)} · всего ${bytes(row.total)}">
        <span>${dot(row.color)}<span class="truncate">${esc(row.name)}</span></span>
        ${directions.map(d=>`<span>${bytes(row[d.key])}</span>`).join('')}
      </button>
      <button class="small-action" data-report="${row.id}" title="Трафик · ${esc(row.name)}" aria-label="Трафик · ${esc(row.name)}">${icon('chart')}</button>
    </div>`).join('')}</div></div>`;
}

function live(data, system) {
  const devices = activeDevices(data,system);
  const sample = Math.max(...data.interfaces.map(i => i.sample || 0),0);
  return `<div class="live">
    <h3>Кто использует канал <small>за минуту</small></h3>
    ${devices.map(d => {
      const user = data.users.find(u => u.id===d.owner);
      const rate = rates(d);
      return `<button data-device="${d.id}" class="live-item" title="${esc(user.name)} · ${esc(d.name)}">
        <span class="truncate">${esc(user.name)} <small>· ${esc(d.name)}</small></span>
        ${directions.map(({key,label})=>`<span title="${label} за секунду">${icon(key)}${speed(rate[key])}</span>`).join('')}</button>`;
    }).join('') || `<p class="quiet">${sample ? 'Нет трафика · замер в '+clock(sample,true) : 'Нет замеров'}</p>`}
  </div>`;
}

function stats(report) {
  const total = report.totals;
  return `<div class="flow-numbers">
    ${directions.map(({key,label})=>`<div><span>${icon(key)}${label}</span><strong>${bytes(total[key],true)}</strong></div>`).join('')}
    <div><span>Всего</span><strong>${bytes(total.total,true)}</strong></div>
    ${report.hourly ? `<div><span>С полуночи</span><strong>${bytes(report.midnight,true)}</strong></div>` : ''}
  </div>`;
}

export function chart(data, report) {
  const {bars,hourly,period,selected,system} = report;
  const y = scale(bars);
  const from = date(report.start)+(hourly ? ', '+clock(report.start) : '');
  const range = `${from} — ${date(data.at)}, ${clock(data.at)}`;
  return `<div class="flow-head">
      <h2>Трафик по пользователям</h2>
      <span class="dates" title="Время по UTC">${range}</span>
      <div class="periods" role="group" aria-label="Период">${Object.entries(periods).map(([value,label])=>
        `<button data-period="${value}" aria-pressed="${value===period}">${label}</button>`).join('')}</div>
    </div>
    <div class="flow-body">
      <div class="plot-area">
        ${selected ? `<div class="filter">${dot(selected.color)}<b class="truncate">${esc(selected.name)}</b>
          <button class="text-action" data-all>Показать всех ${icon('close')}</button></div>` : ''}
        ${stats(report)}
        <div class="plot">
          <span class="unit">${y.unit}</span>
          <svg class="upload-zone" viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden="true">
            <rect width="100" y="${y.zero}" height="${300-y.zero}"/></svg>
          <div class="guides" aria-hidden="true">${y.axis}</div>
          <div class="bars ${period}">${bars.map((b,i)=>column(b,i,report,y)).join('')}</div>
          ${report.totals.total===0 ? `<span class="empty-chart">${bars.some(b=>b.known) ? 'Нет трафика' : 'Нет замеров'}</span>` : ''}
        </div>
        <div class="caption">
          <span>${hourly ? 'По часам' : 'По дням'} · UTC</span>
          ${bars.some(b=>!b.known) ? '<span class="miss">Нет замеров</span>' : ''}
          <span class="pending">${hourly ? 'Текущий час' : 'Сегодня'} до ${clock(data.at)}</span>
        </div>
        ${data.users.some(u=>u.id===data.system) ? `<label class="include" title="У служебной записи есть транзитный трафик. Его объём может повторяться у пользователей.">
          <input type="checkbox" data-system ${system ? 'checked' : ''}>Учитывать служебный трафик</label>` : ''}
      </div>
      <div class="leaders">${legend(report)}${live(data,system)}</div>
    </div>`;
}

export function breakdown(report,index) {
  const b = report.bars[index];
  return `<div class="tip-head"><b>${interval(b,report.hourly,index===report.bars.length-1)}</b>
    <button class="small-action" data-dismiss aria-label="Закрыть подсказку">${icon('close')}</button></div>
    ${!b.known ? '<p>Нет замеров</p>' : `<div class="tip-totals">
      ${directions.map(({key,label,arrow})=>`<span>${arrow} ${label}<b>${bytes(b[key])}</b></span>`).join('')}<span>Всего<b>${bytes(b.total)}</b></span>
    </div><div class="tip-lines">${[...b.parts].sort((a,b)=>b.total-a.total).map(p=>
      `<div><span>${dot(p.color)}<span class="truncate" title="${esc(p.name)}">${esc(p.name)}</span></span>${trafficPair(p).map(v=>`<span>${v}</span>`).join('')}</div>`).join('') || 'Нет трафика'}</div>`}`;
}
