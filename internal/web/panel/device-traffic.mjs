import {bytes,clock,date,speed,esc} from './today-format.mjs';
import {place,hint,iso} from './user-fields.mjs';
import {graph,report} from './user-traffic.mjs';
import {fullTime,fact} from './device-settings.mjs';

const series=(d,up)=>({down:d,up,total:d+up});

export function deviceRates(data,d) {
  const {node,link}=place(data,d);
  if (!node?.online || !link?.active || !d.sample || data.at-d.sample>60 ||
      d.local || d.status==='disabled' || !d.present) return null;
  return {down:d.lastDown/60,up:d.lastUp/60};
}

export function summaryRows(ctx) {
  const {data,user,unit:d,history,trend}=ctx;
  const period=range=>{
    const r=report(data,user,history,{...trend,device:d.id,range,group:'day',dir:'total',part:0});
    return r.known && !d.local?r.totals:null;
  };
  return [['24 часа',period('day')],['7 дней',period('week')],['30 дней',period('month')],
    ['Всё время',d.allDown==null||d.allUp==null?null:series(d.allDown,d.allUp)]];
}

function table(rows,header) {
  return `<div class="traffic-table"><table><thead><tr><th scope="col">${header}</th>
    <th scope="col">↓ Скачано</th><th scope="col">↑ Отдано</th><th scope="col">Всего</th></tr></thead>
    <tbody>${rows.map(([title,amount])=>`<tr><th scope="row">${esc(title)}</th>
      ${amount?['down','up','total'].map(key=>`<td title="${amount[key]} Б">${bytes(amount[key])}</td>`).join(''):
        '<td colspan="3">Нет замеров</td>'}</tr>`).join('')}</tbody></table></div>`;
}

function diagnosis(ctx) {
  const {data,unit:d}=ctx;
  const {node,link}=place(data,d);
  const availability=!link?'Архив':!node?.online?'Нет связи':!link.active?'Интерфейс выключен':'На связи';
  const ever=d.firstSeen||d.lastTraffic||d.allUp||d.allDown||d.up||d.down;
  const handshake=d.seen?fullTime(d.seen):ever?'В текущем замере отсутствует':'Нет данных';
  const peer=d.local?'Локальный черновик':!link?'В архиве':d.status==='disabled'?'Отключён':d.present?'Присутствует':'Отсутствует';
  return `<section class="panel-block"><h3>Диагностика подключения</h3>
    ${fact('Рукопожатие',handshake)}
    ${fact('Последний трафик',fullTime(d.lastTraffic))}
    ${fact('Пир на интерфейсе',peer)}
    ${fact('Состояние узла',availability)}
    ${fact('Последняя связь с узлом',fullTime(node?.ts))}
    ${(!node?.online || data.at-d.sample>180)?hint('Последнее подтверждённое состояние пира · '+fullTime(d.sample)):''}
    ${!d.seen && ever?hint('История активности сохранилась, даже если время рукопожатия сброшено.'):''}
  </section>`;
}

export function deviceTraffic(ctx) {
  const {data,user,unit:d,history,trend}=ctx;
  const rates=deviceRates(data,d);
  const plot=graph(ctx);
  const activeAt=Math.max(d.seen||0,d.lastTraffic||0,d.firstSeen||0);
  let daily='';
  if (!ctx.report.error) {
    const days=ctx.report.calendar || report(data,user,history,{...trend,group:'day',part:0,dir:'total'}).calendar;
    const rows=days.slice().reverse().map(bar=>[
      date(bar.from)+' '+iso(bar.from).slice(2,4),bar.known&&!d.local?bar.parts.get(d.id)||series(0,0):null]);
    daily=`<section class="panel-block device-table"><h3>По дням</h3>${table(rows,'Дата')}</section>`;
  }
  return `<section class="panel-block device-speed">
    <div class="rate-pair"><div>↓ Скачивание<b>${rates?speed(rates.down):'—'}</b></div>
      <div>↑ Отдача<b>${rates?speed(rates.up):'—'}</b></div></div>
    ${hint(rates?'Средняя скорость за минуту · замер '+date(d.sample)+', '+clock(d.sample,true):'Нет свежего замера скорости · последний замер '+fullTime(d.sample))}
    ${fact('Последняя активность',fullTime(activeAt))}
  </section>
  ${plot}
  <section class="panel-block device-table"><h3>Итоги</h3>${table(summaryRows(ctx),'Период')}</section>
  ${daily}${diagnosis(ctx)}`;
}
