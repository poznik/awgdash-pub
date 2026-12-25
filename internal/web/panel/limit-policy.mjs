import {live} from './runtime.mjs';
// Вкладка браузера хранит одну копию правил на снимок. Оба порядка
// открытия (сначала устройство или сначала сервер) дают те же значения.
const policies=new Map();
// Обновления владельца, имени и состава устройств из «Пользователей»
// должны учитываться и при возврате из открытой карточки.
let directory;
export function trackDirectory(data) { directory=data; }
export function directoryFor(at) { return directory?.at===at?directory:null; }

// Режим владельца имеет приоритет над порогами и бюджетом. Ни сами
// настройки, ни привязки устройств при переключении не меняются.
export function isUnlimited(data,user,policy=policies.get(data.at)?.policy) {
  return user.id===data.system || !!policy?.Unlimited?.[user.id];
}
export function toggleUnlimited({data,detail,user}) {
  const p=detail.policy;
  if (user.id===data.system) return;
  p.Unlimited??={};
  if (p.Unlimited[user.id]) delete p.Unlimited[user.id];
  else p.Unlimited[user.id]=true;
  return isUnlimited(data,user,p);
}

export function attachPolicy(data,detail) {
  if (live || !policies.has(data.at)) {
    const p=detail.policy;
    const initial={...p.Global};
    p.servers={};
    for (const n of data.nodes) {
      p.servers[n.id]={slug:n.slug,rules:n.slug==='edge'?p.Global:{...(p.Servers?.[n.id]||initial)}};
    }
    if(live)policies.clear();
    policies.set(data.at,{policy:p,exempt:detail.exempt});
  }
  Object.assign(detail,policies.get(data.at));
}

export function defaultsFor(policy,d) {
  return policy.servers?.[d?.host]?.rules || policy.Global;
}
export function serverSource(policy,d) {
  const slug=policy.servers?.[d?.host]?.slug;
  return slug?'Сервер '+slug.toUpperCase():'Общие';
}
export function serverRules(policy,node) {
  return policy.servers?.[node.id]?.rules || policy.Global;
}
