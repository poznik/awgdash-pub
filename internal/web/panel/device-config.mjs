import {live,post} from './runtime.mjs';
import {esc,icon} from './today-format.mjs';
import {button,hint,options,place,lookup} from './user-fields.mjs';
import {issueReason} from './user-devices.mjs';

export const deviceTabs={config:'Конфигурация',traffic:'Трафик',limits:'Лимиты',settings:'Настройки'};
export const presets={phone:'Телефон или ноутбук',router:'Роутер',custom:'Вручную'};

// Та же разбивка на префиксы, что в clientconf.RouterAllowedIPs.
const privateNets=[[10*2**24,8],[(172*256+16)*65536,12],[(192*256+168)*65536,16]];
const excluded=[...privateNets,[224*2**24,3]];
const address=n=>[24,16,8,0].map(bit=>(n>>>bit)&255).join('.');
const number=ip=>ip.split('.').reduce((n,b)=>n*256+Number(b),0);
const contains=(net,bits,n)=>n>=net && n<net+2**(32-bits);
export function routerRoutes(subnet) {
  const routes=[];
  function split(net,bits) {
    if (excluded.some(([n,b])=>contains(n,b,net) && bits>=b)) return;
    if (!excluded.some(([n])=>contains(net,bits,n))) {routes.push([net,bits]);return;}
    split(net,bits+1);
    split(net+2**(31-bits),bits+1);
  }
  split(0,0);
  if (subnet && validPrefix(subnet) && !subnet.includes(':')) {
    const [ip,prefix]=subnet.split('/');
    const size=2**(32-Number(prefix)), net=Math.floor(number(ip)/size)*size;
    if (privateNets.some(([n,b])=>contains(n,b,net) && +prefix>=b)) routes.push([net,+prefix]);
  }
  return routes.sort((a,b)=>a[0]-b[0]).map(([net,bits])=>address(net)+'/'+bits).join(', ');
}

function ipAddress(value) {
  if (value.includes(':')) {
    if (!/^[a-fA-F0-9:.]+$/.test(value)) return false;
    try { return !!new URL('http://['+value+']/').hostname; } catch {return false;}
  }
  return value.split('.').length===4 && value.split('.').every(v=>/^(0|[1-9]\d{0,2})$/.test(v)&&+v<=255);
}

export function validPrefix(value) {
  const [ip,bits,...rest]=value.split('/');
  return !rest.length && ipAddress(ip) && /^\d{1,3}$/.test(bits) && +bits<=(ip.includes(':')?128:32);
}

export function inherited(data,detail,d,preset=d.preset) {
  const config=lookup(detail.defaults||[],d.interface);
  const {link}=place(data,d);
  return {dns:config?.dns||'',mtu:config?.mtu||'',keepalive:preset==='router'?25:config?.keepalive||'',
    allowed:preset==='router'?routerRoutes(link?.subnet):config?.allowed||(preset==='custom'?'':'0.0.0.0/0')};
}

export function endpoints(data,detail,d) {
  const {node}=place(data,d);
  const cfg=lookup(detail.defaults||[],d.interface);
  const entries=cfg?.endpoints?.length?[...cfg.endpoints]:cfg?.port?[{primary:true,port:cfg.port}]:[];
  return entries.sort((a,b)=>Number(!!b.primary)-Number(!!a.primary)).map(({port,label,host},index)=>({
    key:label||'',label:index?label||'Вариант '+(index+1):'Основной',
    address:live?(host||node?.title||'')+':'+port:(host?.endsWith('.invalid')?host:`${node?.slug||'node'}-${index+1}.example.invalid`)+':'+port,
  }));
}

// Рабочих ключей, внешних адресов и обфускации в снимке нет.
// Для всех способов выдачи используется один и тот же текст.
export function variant(data,detail,d,index=0) {
  const choices=endpoints(data,detail,d);
  const ep=choices[index] || choices[0];
  const base=inherited(data,detail,d);
  const dns=d.dns||base.dns, mtu=+d.mtu||base.mtu, keep=+d.keepalive||base.keepalive;
  const allowed=d.allowed||base.allowed;
  const error=issueReason(data,d) || (!ep?'Нет адреса подключения':!allowed?'Укажите AllowedIPs в настройках устройства.':'');
  if (error) return {error,choices};
  if (live) return {ep,choices,device:d.id};
  const ip=d.address || ('192.0.2.'+(1+Math.abs(d.id)%253));
  const lines=['# AWGDASH DEMO - INACTIVE','[Interface]',`PrivateKey = DEMO-${d.id}-${d.revision||0}`,
    'Address = '+ip+'/32'];
  if (dns) lines.push('DNS = '+dns);
  if (mtu) lines.push('MTU = '+mtu);
  lines.push('','[Peer]','PublicKey = DEMO-SERVER','AllowedIPs = '+allowed,'Endpoint = '+ep.address);
  if (keep) lines.push('PersistentKeepalive = '+keep);
  return {choices,ep,text:lines.join('\n')+'\n'};
}

export function configView(ctx) {
  const {unit:d,data,detail}=ctx;
  const cfg=ctx.variant=variant(data,detail,d,ctx.endpoint);
  if (cfg.error) {
    const archived=!place(data,d).link;
    return `<section class="panel-block"><h3>Конфигурация недоступна</h3><p>${esc(cfg.error)}</p>
      ${hint(archived?'История сохранена. Для нового профиля выберите действующий узел.':'Ключи не перевыпускаются автоматически.')}
      <div class="actions">${button('Посмотреть историю','unit-history')}
        ${archived?button('Добавить на другом узле','unit-replace','primary'):button('Настройки устройства','unit-settings','primary')}</div></section>`;
  }
  return `<div class="profile-config">
    <div class="device-qr" aria-live="polite" aria-busy="true">Готовим QR-код…</div>
    <p class="hint">${live?'QR-код и файл дают доступ к VPN. Передайте их только владельцу.':'Демонстрационный профиль. Подключить VPN по нему нельзя.'}</p>
    <label>Адрес подключения (Endpoint)
      <select data-endpoint>${options(cfg.choices.map(({label,address},i)=>[i,label+' · '+address]),ctx.endpoint)}</select>
    </label>
    <div class="actions">${button(icon('download')+'Скачать .conf','unit-file','primary','disabled')}
      ${button(icon('copy')+'Скопировать конфигурацию','unit-copy','','disabled')}</div>
    ${hint('Если камера не считывает QR-код, скачайте файл и импортируйте его в приложении.')}
    <details class="panel-block" data-section="profile-text"><summary>Текст конфигурации</summary>
      <pre tabindex="0">${esc(cfg.text||"")}</pre></details>
    <details class="panel-block" data-section="profile-help"><summary>Как подключить устройство</summary>
      <p>Откройте AmneziaWG и добавьте туннель. На телефоне отсканируйте QR-код, на компьютере выберите импорт файла .conf.</p>
      <p>Для роутера импортируйте файл в настройках поддерживаемого VPN-клиента. После смены параметров замените старый профиль.</p>
      ${live?'':hint('Для подключения нужна рабочая конфигурация. Здесь показан только порядок действий.')}</details>
    ${button(icon('link')+'Личная ссылка владельца','owner-access','plain')}
  </div>`;
}

let library;
export async function paintCode(root,cfg) {
  const box=root.querySelector('.device-qr');
  if (!box) return false;
  if(live){
    try {
      const result=await post('/panel/devices/'+cfg.device+'/config',{ep:cfg.ep.key});
      if(!box.isConnected)return false;
      cfg.text=result.text;
      cfg.name=result.name;
      box.innerHTML=result.svg;
      root.querySelector('.profile-config pre').textContent=result.text;
      for (const b of root.querySelectorAll('.profile-config .actions button')) b.disabled=false;
      return true;
    } catch(err) {
      box.textContent=err.message;
      return false;
    } finally {box.setAttribute('aria-busy','false');}
  }
  let shown=false;
  try {
    const {qrcode}=await (library??=import('/qr.mjs'));
    if (!box.isConnected) return false;
    const bytes=new TextEncoder().encode(cfg.text);
    const compact=box.parentElement.clientWidth<315 && bytes.length>550;
    const qr=qrcode(0,compact?'L':'M');
    qr.addData(String.fromCharCode(...bytes),'Byte');
    qr.make();
    const n=qr.getModuleCount(), size=n+8;
    // Целые пиксели на модуль помогают камере различать длинные профили роутеров.
    box.style.setProperty('--qr-side',size*Math.max(3,Math.round(264/size))+'px');
    let path='';
    for (let y=0;y<n;y++) for (let x=0;x<n;x++) {
      if (qr.isDark(y,x)) path+=`M${x+4} ${y+4}h1v1h-1z`;
    }
    box.innerHTML=`<svg viewBox="0 0 ${size} ${size}" role="img" aria-label="Демонстрационный QR-код конфигурации" shape-rendering="crispEdges">
      <rect width="100%" height="100%" fill="white"/><path fill="black" d="${path}"/></svg>`;
    shown=true;
  } catch {
    box.textContent='QR-код недоступен. Скачайте файл .conf.';
  }
  if (!box.isConnected) return false;
  box.setAttribute('aria-busy','false');
  for (const b of root.querySelectorAll('.profile-config .actions button')) b.disabled=false;
  return shown;
}

export function downloadConfig(user,d,cfg) {
  const link=document.createElement('a');
  const url=URL.createObjectURL(new Blob([cfg.text],{type:'text/plain;charset=utf-8'}));
  link.href=url;
  link.download=cfg.name||`demo-${user.name}-${d.name}.conf`.replace(/[^\p{L}\p{N}._ -]/gu,'_');
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
}

export function validateClient(settings) {
  if (settings.dns && !settings.dns.split(',').every(v=>ipAddress(v.trim()))) return ['dns','Укажите IP-адреса DNS через запятую.'];
  if (settings.mtu && (!Number.isInteger(+settings.mtu)||+settings.mtu<576||+settings.mtu>65535)) return ['mtu','Укажите MTU от 576 до 65535.'];
  if (settings.keepalive && (!Number.isInteger(+settings.keepalive)||+settings.keepalive<0||+settings.keepalive>65535)) return ['keepalive','Укажите интервал от 0 до 65535 секунд.'];
  if (settings.allowed && !settings.allowed.split(',').every(v=>validPrefix(v.trim()))) return ['allowed','Укажите подсети с длиной префикса через запятую.'];
}
