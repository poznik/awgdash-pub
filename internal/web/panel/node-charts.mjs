import {date,clock,decimal,bytes,speed} from './today-format.mjs';
import {timeline,flowSeries} from './node-model.mjs';

const instant=t=>date(t)+', '+clock(t,true);
const pct=(x,y)=>y>0?100*x/y:null;
const metrics=[
  {name:'Процессор',key:'cpu',value:m=>m[1],detail:m=>'Нагрузка за минуту · '+decimal(m[8],2)},
  {name:'Память',key:'ram',value:m=>pct(m[2],m[3]),size:2},
  {name:'Диск',key:'disk',value:m=>pct(m[4],m[5]),size:4},
  {name:'Сеть узла',key:'net',value:m=>m[6],second:m=>m[7]},
];
const position=(t,model)=>(t-model.start)/(model.end-model.start);
const coord=v=>Number(v.toFixed(2));
const screenY=(v,scale)=>100*(scale.max-v)/(scale.max-scale.min);
const tick=(t,range)=>range==='hour'||range==='day'?clock(t):date(t);
const axis=(range,start,end)=>[0,.25,.5,.75,1].map(x=>`<span>${tick(start+(end-start)*x,range)}</span>`).join('');

function scaleFor(values,network) {
  const hi=Math.max(0,...values), lo=Math.min(100,...values);
  const span=network?Math.max(125,hi):Math.max(4,hi-lo);
  const step=10**Math.floor(Math.log10(span));
  const interval=[1,2,2.5,5,10].map(v=>v*step/5).find(v=>v>=span/5);
  const min=network?0:Math.max(0,Math.floor((lo-span*.1)/interval)*interval);
  const max=Math.ceil(Math.max(hi*1.02,min+span)/interval)*interval;
  return {min,max:network?max:Math.min(100,max)};
}

function readings(spec,m) {
  if (!m || spec.value(m)==null) return '<b>—</b><span>Нет замера</span>';
  if (spec.second) return `<span class="net-in">Вход <b>${speed(m[6])}</b></span>
    <span class="net-out">Выход <b>${speed(m[7])}</b></span>`;
  const k=spec.size;
  const detail=k?`Занято ${bytes(m[k])} · свободно ${bytes(m[k+1]-m[k])}`:spec.detail(m);
  return `<b>${decimal(spec.value(m))} %</b><span>${detail}</span>`;
}
function paths(model,fn,scale,second=false) {
  let group=[],last=0,svg='';
  const end=()=>{
    if (!group.length) return;
    const [firstX,firstY]=group[0];
    const d='M'+group.map(([x,y])=>x+' '+y).join('L');
    if (group.length===1) svg+=`<path d="M${firstX} ${firstY}h0.1"/>`;
    else {
      if (!second) svg+=`<path class="under" d="${d}V100H${firstX}Z"/>`;
      svg+=`<path d="${d}"/>`;
    }
    group=[];
  };
  for (const m of model.points) {
    if (m[0]-last>model.step*1.7 || fn(m)==null) end();
    if (fn(m)!=null) group.push([coord(position(m[0],model)*1000),coord(screenY(fn(m),scale))]);
    last=m[0];
  }
  end();
  return svg;
}

function chart(spec,model,range,online) {
  const {points,start,end}=model, latest=points.at(-1);
  const values=points.flatMap(m=>spec.second?[spec.value(m),spec.second(m)]:[spec.value(m)]).filter(Number.isFinite);
  const scale=scaleFor(values,!!spec.second);
  const label=v=>spec.second?speed(v).replace('бит/с','').trim():decimal(v)+'%';
  const ticks=[scale.max,(scale.max+scale.min)/2,scale.min];
  return `<section class="host-chart today-box ${spec.key}">
    <div class="chart-heading"><h3>${spec.name}</h3><time>${!online && latest?instant(latest[0]):''}</time></div>
    <div class="readings">${readings(spec,latest)}</div>
    <div class="graph-layout">
      <div class="y-marks">${ticks.map(v=>`<span>${label(v)}</span>`).join('')}</div>
      <div class="host-plot" data-min="${scale.min}" data-max="${scale.max}" tabindex="0" role="slider"
        aria-label="${spec.name}, замер по времени" aria-valuemin="0" aria-valuemax="${Math.max(0,points.length-1)}"
        aria-valuenow="${Math.max(0,points.length-1)}" aria-valuetext="${latest?instant(latest[0]):'Нет данных'}">
        ${values.length?`<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
          <g>${paths(model,spec.value,scale)}</g>
          ${spec.second?`<g class="outgoing">${paths(model,spec.second,scale,true)}</g>`:''}</svg>`:'<span class="no-data">Нет замеров</span>'}
        <span class="sight" hidden><i></i>${spec.second?'<i></i>':''}</span>
      </div>
      <div class="x-marks">${axis(range,start,end)}</div>
    </div>
  </section>`;
}

export function charts(n,range) {
  const model=timeline(n,range), {points,step,start,end}=model;
  const gaps=!points.length || points[0][0]-start>step*1.7 || end-points.at(-1)[0]>step*1.7 ||
    points.some((m,k)=>k && m[0]-points[k-1][0]>step*1.7);
  return `<div class="host-charts">${metrics.map(s=>chart(s,model,range,n.online)).join('')}</div>
    <div class="chart-caption"><span>${instant(start)} — ${instant(end)} · UTC</span>
      <span>Шаг · ${step===60?'1 мин':'1 ч'}${gaps?' · есть пропуски':''}</span></div>`;
}

// На четырёх графиках один курсор. В пропуске не подставляем старый или нулевой замер.
export function wireCharts(root,n,range) {
  const model=timeline(n,range), {points}=model;
  if (!points.length) return;
  const list=[...root.querySelectorAll('.host-chart')].map(card=>({
    plot:card.querySelector('.host-plot'),cursor:card.querySelector('.sight'),
    time:card.querySelector('time'),out:card.querySelector('.readings'),
  }));
  let current=points.length-1,pinned=false;
  function show(index,at=null,reset=false) {
    current=index;
    const m=points[index], t=at??m[0];
    list.forEach(({plot,cursor,time,out},k)=>{
      const spec=metrics[k];
      time.textContent=reset && n.online?'':instant(t);
      out.innerHTML=readings(spec,m);
      cursor.hidden=reset;
      cursor.style.left=100*position(t,model)+'%';
      for (const [num,mark] of [...cursor.children].entries()) {
        const value=m && (num?spec.second(m):spec.value(m));
        mark.hidden=value==null;
        if (!mark.hidden) mark.style.top=screenY(value,{min:+plot.dataset.min,max:+plot.dataset.max})+'%';
      }
      plot.setAttribute('aria-valuenow',Math.max(0,index));
      plot.setAttribute('aria-valuetext',instant(t)+' · '+out.textContent.trim());
    });
  }
  function pick(e) {
    const rect=e.currentTarget.getBoundingClientRect();
    const t=model.start+Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width))*(model.end-model.start);
    let a=0,b=points.length-1;
    while(a<b) {
      const mid=(a+b)>>1;
      if (points[mid][0]<t) a=mid+1;else b=mid;
    }
    const k=a && t-points[a-1][0]<points[a][0]-t?a-1:a;
    if (Math.abs(t-points[k][0])>model.step) show(-1,t);
    else if (current!==k || list[0].cursor.hidden) show(k);
  }
  const reset=()=>{pinned=false;show(points.length-1,null,true);};
  for(const {plot} of list) {
    plot.onpointermove=e=>{if (!pinned && e.pointerType!=='touch') pick(e);};
    plot.onpointerleave=()=>{if (!pinned) reset();};
    plot.onclick=e=>{
      const old=current,locked=pinned;
      pick(e);
      if (locked&&current===old) reset();else pinned=true;
    };
    plot.onkeydown=e=>{
      const index={ArrowLeft:current-1,ArrowRight:current+1,End:points.length-1,Home:0}[e.key];
      if (e.key==='Escape') reset();
      if (index==null) return;
      e.preventDefault();
      pinned=true;
      show(Math.min(points.length-1,Math.max(0,index)));
    };
    plot.onblur=reset;
  }
}

export function interfaceChart(i,n,range) {
  const {bars,down,up,total}=flowSeries(i,n.at,range);
  const peak=Math.max(...bars.map(b=>b.down),1), floor=Math.max(...bars.map(b=>b.up),1);
  const sum=peak+floor, zero=Math.min(82,Math.max(18,100*peak/sum));
  const unit=Math.min(zero/peak,(100-zero)/floor);
  return `<div class="trend-totals"><span>↓ Скачано<b>${bytes(down,true)}</b></span>
    <span>↑ Отдано<b>${bytes(up,true)}</b></span><span>Всего<b>${bytes(total,true)}</b></span></div>
    <div class="peer-chart" data-zero="${zero}">
      ${bars.map((b,k)=>`<button type="button" data-bar="${k}" aria-label="${date(b.from)} ${clock(b.from)} · ↓ ${bytes(b.down)} · ↑ ${bytes(b.up)}">
        <i data-size="${b.down*unit}"></i><i data-size="${b.up*unit}"></i></button>`).join('')}
      ${!total?'<span class="no-data">Нет трафика</span>':''}
    </div>
    <div class="x-marks">${axis(range,bars[0].from,n.at)}</div>
    <div class="bar-readout" role="status">Суммарный трафик всех пиров интерфейса</div>`;
}
