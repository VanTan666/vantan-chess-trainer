/** Browser-local personal practice progress. No network or shared archive writes. */
export const REVIEW_INTERVALS = Object.freeze([1, 3, 7, 14]);
export const PROGRESS_VERSION = 1;
export const progressStorageKey = profileId =>
  requireText(profileId, 'profileId', 200) + 'personalTraining.v1';

const MAX_EVENTS = 100000;
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const copy = obj => JSON.parse(JSON.stringify(obj));
function requireText(value, label, max = 500) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new TypeError('Invalid ' + label);
  return value;
}
const optionalText = (value, label, fallback) => value == null || value === '' ? fallback : requireText(value, label);
function getDefaultStorage() {
  try { return globalThis.localStorage; } catch { return undefined; }
}
export function localDay(date = new Date()) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) throw new TypeError('Invalid date');
  return [String(date.getFullYear()).padStart(4,'0'), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
}
function validDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const d = new Date(day + 'T12:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === day;
}
export function addCalendarDays(day, n) {
  if (!validDay(day) || !Number.isInteger(n) || n < 0 || n > 365) throw new TypeError('Invalid calendar interval');
  // Arithmetic on the date label, not a local elapsed duration; DST cannot change the date.
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0,10);
}
function exerciseMeta(exercise) {
  if (!exercise || typeof exercise !== 'object') throw new TypeError('Missing exercise');
  return {
    id: requireText(exercise.id, 'exercise id'),
    category: optionalText(exercise.category, 'category', 'other'),
    theme: optionalText(exercise.theme, 'theme', 'other')
  };
}
function asEvent(input) {
  if (!input || typeof input !== 'object') throw new TypeError('Invalid progress event');
  const attemptId = requireText(input.attemptId, 'attemptId', 200);
  const exerciseId = requireText(input.exerciseId, 'exerciseId');
  const category = optionalText(input.category, 'category', 'other');
  const theme = optionalText(input.theme, 'theme', 'other');
  if (typeof input.correct !== 'boolean' || typeof input.hintUsed !== 'boolean' || typeof input.solutionShown !== 'boolean') throw new TypeError('Invalid attempt outcome');
  if (!validDay(input.date) || typeof input.timestamp !== 'string' || !Number.isFinite(Date.parse(input.timestamp)) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input.timestamp)) throw new TypeError('Invalid attempt date');
  return {attemptId,exerciseId,category,theme,date:input.date,timestamp:input.timestamp,correct:input.correct && !input.hintUsed && !input.solutionShown,hintUsed:input.hintUsed,solutionShown:input.solutionShown};
}
function normalizedPayload(input) {
  if (!input || typeof input !== 'object' || input.version !== PROGRESS_VERSION || !Array.isArray(input.history) || input.history.length > MAX_EVENTS) throw new TypeError('Invalid or incompatible personal progress');
  const seen = new Map(), history = [];
  for (const raw of input.history) {
    const event = asEvent(raw);
    // Duplicate IDs collapse only if exact same normalized event. Conflicting imports fail.
    if (seen.has(event.attemptId)) {
      if (JSON.stringify(seen.get(event.attemptId)) !== JSON.stringify(event)) throw new TypeError('Conflicting attempt id');
      continue;
    }
    seen.set(event.attemptId, event);
    history.push(event);
  }
  return {version: PROGRESS_VERSION, history: history.sort((a,b) => a.timestamp.localeCompare(b.timestamp))};
}
function emptyPayload() {
  return {version:PROGRESS_VERSION,history:[]};
}
function mergePayloads(a,b, {strict=false}={}) {
  const events = new Map(a.history.map(e => [e.attemptId,e]));
  for (const e of b.history) {
    if (!events.has(e.attemptId)) events.set(e.attemptId,e);
    else if (strict && JSON.stringify(events.get(e.attemptId)) !== JSON.stringify(e)) throw new TypeError('Conflicting attempt id');
  }
  if (events.size > MAX_EVENTS) throw new TypeError('Too many practice events');
  return {version:PROGRESS_VERSION,history:[...events.values()].sort((a,b)=>a.timestamp.localeCompare(b.timestamp))};
}
function replay(payload) {
  const records = new Map(), history=[];
  for (const event of payload.history) {
    let r = records.get(event.exerciseId);
    if (!r) {
      r={id:event.exerciseId,category:event.category,theme:event.theme,firstAttempts:0,firstCorrect:0,totalAttempts:0,correctAttempts:0,mistakes:0,stage:0,nextDueDate:null,lastReviewDate:null,lastAttemptDate:null,retryPending:false};
      records.set(r.id,r);
    }
    // Category changes retain history while assigning current aggregate to latest metadata.
    r.category=event.category;r.theme=event.theme;
    const isFirstAttempt=r.lastAttemptDate!==event.date;
    const due = !r.nextDueDate || r.nextDueDate<=event.date;
    r.totalAttempts++;
    if (event.correct) r.correctAttempts++; else r.mistakes++;
    if (isFirstAttempt) {
      r.firstAttempts++;if(event.correct)r.firstCorrect++;
      r.lastReviewDate=event.date;
    }
    if (!event.correct) {
      // Reset the ladder on any real failure; keep a same-day retry and a next-day review.
      r.stage=0;r.nextDueDate=addCalendarDays(event.date,1);r.retryPending=true;
    } else if (isFirstAttempt && due) {
      const interval=REVIEW_INTERVALS[Math.min(r.stage,REVIEW_INTERVALS.length-1)];
      r.stage=Math.min(REVIEW_INTERVALS.length,r.stage+1);
      r.nextDueDate=addCalendarDays(event.date,interval);r.retryPending=false;
    } else {
      // Retry or optional early correct attempt never pushes the due date forward.
      r.retryPending=false;
    }
    r.lastAttemptDate=event.date;
    history.push({...event,isFirstAttempt});
  }
  return {exercises:Object.fromEntries(records),history};
}
function createAttemptId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'-'+Math.random().toString(36).slice(2);
}
export function createProgressStore(profileId, {storage=getDefaultStorage(),now=()=>new Date()}={}) {
  const key=progressStorageKey(profileId);
  let payload=emptyPayload(), storageStatus=storage?'saved':'memory', blocked=false;
  function refresh() {
    if (!storage || blocked) return;
    let raw;
    try {raw=storage.getItem(key);} catch {storageStatus='memory';return;}
    if(raw===null || raw===undefined) return;
    try {
      payload=mergePayloads(payload,normalizedPayload(JSON.parse(raw)));
    } catch { storageStatus='corrupt';blocked=true; }
  }
  function persist() {
    if(!storage || blocked) return false;
    try {storage.setItem(key,JSON.stringify(payload));storageStatus='saved';return true;}
    catch {storageStatus='memory';return false;}
  }
  refresh();
  function getSnapshot() {
    refresh();
    return copy({version:PROGRESS_VERSION,...replay(payload),storageStatus});
  }
  function recordAttempt(exercise,{correct,hintUsed=false,solutionShown=false,attemptId=createAttemptId()}={}) {
    refresh();
    const meta=exerciseMeta(exercise);
    if (typeof correct!=='boolean'||typeof hintUsed!=='boolean'||typeof solutionShown!=='boolean') throw new TypeError('Attempt outcomes must be boolean');
    requireText(attemptId,'attemptId',200);
    const existing=payload.history.find(e=>e.attemptId===attemptId);
    if(existing) {
      if(existing.exerciseId!==meta.id) throw new TypeError('Attempt id reused for another exercise');
      const snapshot=getSnapshot();
      return {recorded:false,duplicate:true,event:snapshot.history.find(e=>e.attemptId===attemptId),record:snapshot.exercises[meta.id],storageStatus};
    }
    if(payload.history.length>=MAX_EVENTS) throw new TypeError('Too many practice events');
    const date=now();
    const event=asEvent({attemptId,exerciseId:meta.id,category:meta.category,theme:meta.theme,date:localDay(date),timestamp:date.toISOString(),correct,hintUsed,solutionShown});
    payload=mergePayloads(payload,{...payload,history:[event]});
    persist();
    const snapshot=getSnapshot();
    return {recorded:true,duplicate:false,event:snapshot.history.find(e=>e.attemptId===attemptId),record:snapshot.exercises[meta.id],storageStatus};
  }
  function queueFor(exercises,snapshot,includeNew=true) {
    const day=localDay(now()), seen=new Set(), queue=[];
    for(const exercise of exercises){
      const {id}=exerciseMeta(exercise);
      if(seen.has(id)) continue;seen.add(id);
      const record=own(snapshot.exercises,id)?snapshot.exercises[id]:null;
      if(record?.retryPending && record.lastAttemptDate===day) queue.push({exercise,dueDate:day,status:'retry',record});
      else if(record?.nextDueDate && record.nextDueDate<=day)queue.push({exercise,dueDate:record.nextDueDate,status:'due',record});
      else if(!record && includeNew)queue.push({exercise,dueDate:day,status:'new',record:null});
    }
    const priority={retry:0,due:1,new:2};
    return queue.sort((a,b)=>priority[a.status]-priority[b.status]||a.dueDate.localeCompare(b.dueDate));
  }
  function getQueue(exercises,{includeNew=true}={}) {return queueFor(exercises,getSnapshot(),includeNew);}
  function getCategoryStats(exercises=[]) {
    const snapshot=getSnapshot(),groups=new Map(),catalog=new Map();
    function row(category) {
      if(!groups.has(category))groups.set(category,{category,totalExercises:0,seenExercises:0,firstAttempts:0,firstCorrect:0,accuracy:null,attempts:0,mistakes:0,due:0,retries:0});
      return groups.get(category);
    }
    for(const e of exercises) {
      const meta=exerciseMeta(e);if(catalog.has(meta.id))continue;
      catalog.set(meta.id,e);row(meta.category).totalExercises++;
    }
    for(const r of Object.values(snapshot.exercises)) {
      const meta=catalog.has(r.id)?exerciseMeta(catalog.get(r.id)):r;
      const g=row(meta.category);
      if(!catalog.has(r.id))g.totalExercises++;
      g.seenExercises++;g.firstAttempts+=r.firstAttempts;g.firstCorrect+=r.firstCorrect;g.attempts+=r.totalAttempts;g.mistakes+=r.mistakes;
      const day=localDay(now());
      if(r.retryPending&&r.lastAttemptDate===day)g.retries++;
      else if(r.nextDueDate&&r.nextDueDate<=day)g.due++;
    }
    return [...groups.values()].map(g=>({...g,accuracy:g.firstAttempts?Math.round(1000*g.firstCorrect/g.firstAttempts)/10:null})).sort((a,b)=>a.category.localeCompare(b.category));
  }
  function getRecommendation(exercises=[]) {
    const available=new Set(exercises.map(e=>exerciseMeta(e).category));
    const stats=getCategoryStats(exercises).filter(g=>g.totalExercises>0&&(!exercises.length||available.has(g.category)));
    if(!stats.length)return null;
    // Prioritize today's retries and scheduled cards before new exercises.
    const recommended=stats.slice().sort((a,b)=>
      (b.retries>0)-(a.retries>0) || (b.due>0)-(a.due>0) ||
      (b.retries+b.due)-(a.retries+a.due) ||
      (a.accuracy??101)-(b.accuracy??101) ||
      (b.totalExercises-b.seenExercises)-(a.totalExercises-a.seenExercises)
    )[0];
    const reason=recommended.retries?'retry':recommended.due?'due':recommended.accuracy!==null&&recommended.accuracy<80?'weakness':recommended.totalExercises>recommended.seenExercises?'new':'maintain';
    return {category:recommended.category,reason,due:recommended.due,retries:recommended.retries,accuracy:recommended.accuracy};
  }
  function exportProgress(){refresh();return copy(payload);}
  function importProgress(data){
    refresh();
    if(typeof data==='string'){if(data.length>32_000_000)throw new TypeError('Progress file too large');data=JSON.parse(data);}
    const incoming=normalizedPayload(data);
    const before=payload.history.length;
    payload=mergePayloads(payload,incoming,{strict:true});
    persist();
    return {imported:payload.history.length-before,storageStatus};
  }
  function clear(){
    payload=emptyPayload();
    if(!storage){storageStatus='memory';return false;}
    try {storage.removeItem(key);blocked=false;storageStatus='saved';return true;}
    catch {blocked=true;storageStatus='memory';return false;}
  }
  return {getSnapshot,recordAttempt,getQueue,getCategoryStats,getRecommendation,exportProgress,importProgress,clear};
}
