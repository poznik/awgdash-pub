// Только каркас, отданный хабом, включает доступ к рабочим действиям.
// У отдельного стенда нет ни этого признака, ни токена, ни обработчиков POST.
export const live=typeof document!=='undefined' && !!document.documentElement.dataset.panel;
export async function read(path,options={},format="json") {
  const response=await fetch(path,{headers:{'X-Awgdash-View':'panel'},...options,cache:'no-store',redirect:'error'});
  if (response.status===401) {
    location.assign('/login?next='+encodeURIComponent(location.pathname+location.search));
    throw Error('Сеанс завершён');
  }
  if (!response.ok) throw Error((await response.text()).trim()||'Не удалось получить ответ хаба');
  return format==='html'?response.text():response.json();
}

let pending=false;
export async function post(path,values={}) {
  const changes=!/^\/panel\/(login|users\/\d+\/link|devices\/\d+\/config|interfaces\/\d+\/plan)$/.test(path);
  if (!live || (changes && pending)) throw Error('Дождитесь завершения операции');
  const body=new URLSearchParams();
  for(const [key,v] of Object.entries(values)) {
    for (const value of Array.isArray(v)?v:[v]) if(value!=null && value!==false) body.append(key,value);
  }
  if(changes) pending=true;
  if(changes) document.documentElement.setAttribute('aria-busy','true');
  try {
    const result=await read(path,{method:'POST',body,headers:{
      'X-CSRF-Token':document.querySelector('meta[name=csrf]').content,
      'X-Awgdash-View':'panel',
    }});
    if(changes)document.dispatchEvent(new Event('panel-changed'));
    return result;
  } catch(err) {
    if (err instanceof TypeError) throw Error('Связь прервалась. Обновите данные перед повтором операции.');
    throw err;
  } finally {
    if(changes) pending=false;
    if(changes) document.documentElement.removeAttribute('aria-busy');
  }
}

export function commit(path,values,error,destination) {
  return post(path,values).then(result=>{
    const url=typeof destination==='function'?destination(result):destination||location.href;
    if(new URL(url,location.origin).href===location.href) location.reload();
    else location.assign(url);
  }).catch(e=>error(e.message,true));
}

export function ruleRequest(policy,scope,id,details) {
  return {version:policy.Version,scope,id,changes:JSON.stringify(details)};
}

export async function directory() {
  const [{directoryData},{prepare},snapshot]=await Promise.all([
    import('./users-model.mjs'),import('./today-model.mjs'),read('/panel/data/users')]);
  return directoryData(prepare(snapshot),snapshot.directory);
}

export async function bookOf(watch,signal,priority='auto') {
  const [{journalData},s]=await Promise.all([import('./journal-model.mjs'),read('/panel/data/'+(watch?'observations':'journal'),{signal,priority})]);
  return journalData(s,s.park,s.logbook||{events:[],actions:[]},s.panel||{observations:[]});
}

export async function readDetail(path) {
  if(path==='/servers/directory.json') return directory();
  if(path==='/users/panel.json') {
    const s=await read('/panel/data/profile');
    const devices=new Map(s.panel.devices.map(d=>[d.id,d]));
    for(const [,id,,,down,up] of s.hours){
      const d=devices.get(id);
      if(d){d.lastDown=(d.lastDown||0)+down;d.lastUp=(d.lastUp||0)+up;}
    }
    return {at:s.at,...s.panel};
  }
  const id=path.match(/^\/users\/(\d+)\/history\.json$/)?.[1];
  if (!id) throw Error('Неизвестный запрос');
  const s=await read('/panel/data/history?id='+id);
  return {at:s.at,alive:s.panel.alive,series:s.panel.series,day:s.hours.map(row=>row.slice(0,4))};
}
