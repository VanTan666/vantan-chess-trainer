// Separate from the application, login, and progress sync. No private URLs,
 // nicknames, cookies, fingerprinting, or third-party analytics are sent.
const KEY='vantan-chess-trainer.visitor.v1';
const LAST='vantan-chess-trainer.visitor-day.v1';
const tokenOK=t=>typeof t==='string'&&/^[a-f0-9]{32}$/.test(t);
const dateOK=t=>typeof t==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(t);
export function consentToCount(nav) {
  return !nav.globalPrivacyControl && nav.doNotTrack!=='1' && nav.doNotTrack!=='yes';
}
export function localDay(now=Date.now()) {return new Date(now+10_800_000).toISOString().slice(0,10);}
export function registration(storage, random, day, allowed) {
  if(!allowed) return null;
  try {
    let token=storage.getItem(KEY);
    if(!tokenOK(token)){
      token=Array.from(random(),b=>b.toString(16).padStart(2,'0')).join('');
      if(!tokenOK(token))return null;
      storage.setItem(KEY,token);
      storage.removeItem(LAST);
    }
    if(storage.getItem(LAST)===day)return null;
    return token;
  } catch {return null;}
}
export function validStats(v) {
  return v&&[v.total,v.week,v.today].every(n=>Number.isSafeInteger(n)&&n>=0)&&v.today<=v.week&&v.week<=v.total&&dateOK(v.since)&&dateOK(v.day)&&v.since<=v.day;
}
export async function fetchStats(endpoint, env) {
  const {storage, random, nav, signal, fetchFn}=env;
  const token=registration(storage,random,localDay(),consentToCount(nav));
  const result=await fetchFn(endpoint, {method:token?'POST':'GET',body:token||undefined,credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',signal});
  if(!result.ok)throw Error('unavailable');
  const data=await result.json();
  if(!validStats(data))throw Error('invalid response');
  if(token){try{storage.setItem(LAST,data.day);}catch{}}
  return data;
}
async function boot() {
  const section=document.getElementById('visitorStats');
  if(!section)return;
  const cells=['total','today','week'];
  const status=document.getElementById('vsStatus');
  const fail=()=>{
    for(const key of cells)document.getElementById('vs-'+key).textContent='—';
    status.textContent='Статистика временно недоступна.';
  };
  if(location.origin!=='https://vantan666.github.io'){fail();return;}
  const ac=new AbortController(),timeout=setTimeout(()=>ac.abort(),8000);
  let storage;try{storage=localStorage;}catch{storage=null;}
  try {
    const data=await fetchStats(section.dataset.endpoint,{storage,nav:navigator,random:()=>crypto.getRandomValues(new Uint8Array(16)),signal:ac.signal,fetchFn:fetch});
    const number=new Intl.NumberFormat('ru-RU');
    for(const key of cells)document.getElementById('vs-'+key).textContent=number.format(data[key]);
    const [y,m,d]=data.since.split('-');
    status.textContent='С начала подсчёта: '+d+'.'+m+'.'+y+' · день и последние 7 дней по МСК.';
  } catch {fail();}
  finally{clearTimeout(timeout);}
}
if(typeof document!=='undefined')boot();
