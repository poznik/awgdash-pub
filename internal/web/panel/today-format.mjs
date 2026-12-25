export const esc = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
export const icon = name => `<svg class="icon" aria-hidden="true"><use href="/today-icons.svg#${name}"/></svg>`;

const formatter = options => new Intl.DateTimeFormat('ru', {timeZone:'UTC',...options});
const short = formatter({day:'numeric',month:'short'});
const time = formatter({hour:'2-digit',minute:'2-digit'});
const exact = formatter({hour:'2-digit',minute:'2-digit',second:'2-digit'});
export const clock = (ts,seconds=false) => (seconds ? exact : time).format(ts*1000);
export const date = ts => short.format(ts*1000).replace(/\.$/,'');
const numbers = [0,1,2].map(maximumFractionDigits => new Intl.NumberFormat('ru',{maximumFractionDigits}));
export const decimal = (n,precision=1) => numbers[precision].format(n);

function measure(n, units, precise=false) {
  let order = 0;
  while (n >= 1000 && order < units.length-1) { n /= 1000; order++; }
  return decimal(n, precise ? 2 : n >= 100 ? 0 : n >= 10 ? 1 : 2) + ' ' + units[order];
}
export const bytes = (n, precise=false) => measure(n, ['Б','КБ','МБ','ГБ','ТБ','ПБ'],precise);
export const speed = n => measure(n*8, ['бит/с','Кбит/с','Мбит/с','Гбит/с']);
// Направления задаёт устройство. Знак по вертикали на графике не меняет стрелку.
export const directions = [
  {key:'down', arrow:'↓', label:'Скачано'},
  {key:'up', arrow:'↑', label:'Отдано'},
];
export const rates = d => ({down:d.lastDown/60, up:d.lastUp/60});
export const trafficPair = (amount, format=bytes) =>
  directions.map(({key,arrow}) => arrow+' '+format(amount[key]));
export const dot = color => `<svg class="key-dot" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="5" fill="${color}"/></svg>`;
