// Подготавливаем только данные, разметку и модули. Навигация сама привяжет
// обработчики к экрану при первом показе, с актуальными параметрами адреса.
export function prepareSections(routes, load, busy) {
  const queue=new Map(routes.map(route=>[route.key,route]));
  const jobs=new Map();
  let running, scheduled=false;

  function schedule() {
    if(scheduled || running || !queue.size || document.hidden)return;
    scheduled=true;
    // Даём текущему экрану отрисоваться, в том числе при быстром ответе из кэша.
    requestAnimationFrame(()=>setTimeout(start,0));
  }

  function start() {
    scheduled=false;
    if(document.hidden || busy() || running || !queue.size)return;
    const [key,route]=queue.entries().next().value;
    queue.delete(key);
    const controller=new AbortController();
    // Даже если завис импорт модуля, после тайм-аута очередь идёт дальше.
    const {signal}=controller;
    const promise=Promise.race([
      load(route,signal),
      new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true})),
    ]);
    const job={controller,promise};
    jobs.set(key,job);
    running=job;
    job.timeout=setTimeout(()=>controller.abort(),15000);
    job.promise.then(()=>{
      if(jobs.get(key)!==job)return;
      job.loaded=performance.now();
      job.expiry=setTimeout(()=>jobs.delete(key),30000);
    },()=>{
      // Ошибка невидимого раздела не меняет текущую страницу.
      // При переходе пользователь сможет заново запросить этот раздел.
      if(jobs.get(key)===job)jobs.delete(key);
    }).finally(()=>{
      clearTimeout(job.timeout);
      running=null;
      schedule();
    });
  }

  function take(key) {
    queue.delete(key);
    const job=jobs.get(key);
    if(!job)return;
    jobs.delete(key);
    clearTimeout(job.timeout);
    clearTimeout(job.expiry);
    if(job.controller.signal.aborted || (job.loaded!=null && performance.now()-job.loaded>=30000))return;
    return job;
  }

  function invalidate() {
    for(const job of jobs.values()) {
      clearTimeout(job.expiry);
      job.controller.abort();
    }
    jobs.clear();
  }

  document.addEventListener('visibilitychange',schedule);
  document.addEventListener('panel-changed',invalidate);
  window.addEventListener('pagehide',invalidate);
  schedule();
  return {take,schedule};
}
