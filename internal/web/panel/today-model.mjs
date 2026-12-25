// Чистые расчёты общие для начальной страницы и переключателей в браузере.
export const hour = 3600, day = 24 * hour;
export const periods = {day: 'Сутки', week: 'Неделя', month: 'Месяц'};

const palette = [
  '#8666bf','#369889','#da8058','#778aa4','#b79349','#966c59','#cc7692','#4da7b8',
  '#6d9d65','#ce6f4f','#7d83bb','#318d83','#b185bc','#6585cd','#e48759','#b16c91',
  '#dbac45','#5a99b0','#aa815c','#8e994e','#577aa2','#a1726f','#65ab88','#956ec5',
  '#4a94c1','#d65956','#859254','#ab72a9','#609d91','#85868d','#d17484','#5d8dba',
];

export function prepare(snapshot) {
  const {at, interfaces, thresholds: cfg} = snapshot;
  const version = snapshot.nodes.find(n => n.hub)?.version;
  const nodes = snapshot.nodes.map(n => {
    const links = interfaces.filter(i => i.node === n.id);
    const online = !!n.ts && at - n.ts < 600;
    const tasks = [];
    const issue = (title, reason, critical = false, link = null) => {
      tasks.push({node: n.id, title, reason, critical, link});
    };
    if (!online) {
      issue('Нет связи с узлом', 'Метрики не поступали дольше 10 минут. Проверьте узел и туннель до хаба.', true);
    } else {
      if (n.reboot) issue('Нужна перезагрузка', 'После обновления ядра нужна плановая перезагрузка узла.');
      if (!n.hub && n.version && version && n.version !== version) {
        issue('Версия отличается от хаба', `На узле установлена версия ${n.version}, на хабе — ${version}. Результаты проверок могут различаться.`);
      }
      if (n.disk >= (cfg?.disk ?? 85)) issue('Заканчивается место на диске', `Занято ${n.disk} % диска.`, true);
      if (n.mem >= (cfg?.mem ?? 90)) issue('Высокий расход памяти', `Занято ${n.mem} % памяти.`);
      if ((cfg?.load ?? 2) > 0 && n.load > (cfg?.load ?? 2)) issue('Высокая нагрузка', `Средняя нагрузка за минуту — ${n.load}.`);
      for (const i of links) {
        if (i.status === 'gone') {
          issue('Интерфейс исчез', 'На сервере больше нет файла конфигурации.', false, i.id);
          continue;
        }
        if (!i.active) {
          issue('Интерфейс выключен', 'Туннель недоступен для подключений.', true, i.id);
          continue;
        }
        if (i.ok === 0) issue('Различаются параметры', 'Обфускация в конфигурации отличается от работающего интерфейса.', true, i.id);
        if (i.recent >= (cfg?.drought ?? 3) && i.seen && at - i.seen > 900) {
          issue('Нет новых подключений', 'Более 15 минут нет рукопожатий на активном интерфейсе.', true, i.id);
        }
        if (i.missing) issue('Пиры без владельца', `Осталось привязать к пользователям пиров — ${i.missing}.`, false, i.id);
      }
    }
    tasks.sort((a,b) => +b.critical - +a.critical);
    const problems = tasks.filter(t => t.critical).length;
    const status = [online ? 'На связи' : 'Нет связи', ...tasks.map(t => t.title)].join(' · ');
    return {...n, online, problems, tasks, status, links,
      count: online ? links.reduce((v,i) => v + i.online, 0) : null};
  });
  const users = snapshot.users.map(u => ({...u, color: palette[u.id % palette.length]}));
  const devices = snapshot.devices.map(d => ({...d, down: 0, up: 0, lastDown: 0, lastUp: 0}));
  const byId = new Map(devices.map(d => [d.id, d]));
  for (const [, id, down, up, lastDown, lastUp] of snapshot.hours) {
    const d = byId.get(id);
    if (!d) continue;
    d.down += down;
    d.up += up;
    d.lastDown += lastDown;
    d.lastUp += lastUp;
  }
  const tasks = nodes.flatMap(n => n.tasks).sort((a,b) => +b.critical - +a.critical);
  return {...snapshot, nodes, users, devices, tasks};
}

function add(row, down, up) {
  row.down += down;
  row.up += up;
  row.total += down + up;
}
const volume = () => ({down: 0, up: 0, total: 0});
const descending = (a,b) => b.total - a.total || a.id - b.id;

export function traffic(data, period, selected = null, system = false) {
  const hourly = period === 'day';
  const step = hourly ? hour : day;
  const start = hourly ? data.at - day : data.midnight - (period === 'week' ? 6 : 29) * day;
  const first = hourly ? Math.floor(start/hour)*hour : start;
  const users = new Map(data.users.filter(u => (system || u.id !== data.system) && !u.local)
    .map(u => [u.id, {...u, ...volume(), devices: new Map()}]));
  const owners = new Map(data.devices.map(d => [d.id, d.owner]));
  const bars = [];
  for (let t = first; t <= data.at; t += step) {
    bars.push({...volume(), from: Math.max(start,t), to: Math.min(t+step,data.at),
      known: false, parts: new Map()});
  }
  for (const ts of data.heartbeat) {
    if (ts >= first && ts <= data.at) bars[Math.floor((ts-first)/step)].known = true;
  }
  const totals = volume();
  let midnight = 0;
  for (const [at, device, down, up] of hourly ? data.hours : data.days) {
    const user = users.get(owners.get(device));
    if (at < first || at > data.at || !user) continue;
    const bar = bars[Math.floor((at-first)/step)];
    bar.known = true;
    add(user, down, up);
    if (!user.devices.has(device)) user.devices.set(device, {id: device, ...volume()});
    add(user.devices.get(device), down, up);
    if (selected !== null && selected !== user.id) continue;
    if (at >= data.midnight) midnight += down + up;
    add(totals, down, up);
    add(bar, down, up);
    if (!bar.parts.has(user.id)) bar.parts.set(user.id, {id: user.id, name: user.name, color: user.color, ...volume()});
    add(bar.parts.get(user.id), down, up);
  }
  const rows = [...users.values()].sort(descending);
  for (const bar of bars) {
    bar.parts = rows.map(r => bar.parts.get(r.id)).filter(p => p?.total);
  }
  return {bars, rows, totals, start, hourly, midnight, selected: users.get(selected), period, system};
}

export function activeDevices(data, system) {
  return data.devices.filter(d => (system || d.owner !== data.system) && d.lastDown+d.lastUp > 0)
    .sort((a,b) => (b.lastDown+b.lastUp)-(a.lastDown+a.lastUp)).slice(0,5);
}
