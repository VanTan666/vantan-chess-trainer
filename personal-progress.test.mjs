import test from 'node:test';
import assert from 'node:assert/strict';
import {createProgressStore, progressStorageKey, addCalendarDays} from './personal-progress.js';

class MemoryStorage {
  constructor(){this.data=new Map();}
  getItem(k){return this.data.get(k)??null;}
  setItem(k,v){this.data.set(k,String(v));}
  removeItem(k){this.data.delete(k);}
}
const ex=(id='x',category='tactics',theme='fork')=>({id,category,theme,acceptedMoves:['e2e4']});
function setup(storage=new MemoryStorage(),profile='test.profile.') {
  let today='2026-03-26';
  const now=()=>new Date(today+'T12:00:00');
  return {storage,profile,setDate(d){today=d;},store:createProgressStore(profile,{storage,now}),now};
}
function submit(s,e,id,correct=true,other={}) {return s.recordAttempt(e,{attemptId:id,correct,...other});}

test('calendar labels handle DST/month/year/leap transitions without elapsed-day ambiguity',()=>{
  assert.equal(addCalendarDays('2026-03-28',3),'2026-03-31');
  assert.equal(addCalendarDays('2026-10-24',3),'2026-10-27');
  assert.equal(addCalendarDays('2026-12-31',1),'2027-01-01');
  assert.equal(addCalendarDays('2028-02-28',1),'2028-02-29');
  assert.throws(()=>addCalendarDays('2027-02-29',1));
});
test('clean due reviews use exact 1/3/7/14-day ladder and stay capped',()=>{
  const {store:s,setDate}=setup();const e=ex();
  assert.equal(s.getQueue([e])[0].status,'new');
  const dates=['2026-03-26','2026-03-27','2026-03-30','2026-04-06','2026-04-20'];
  const due=['2026-03-27','2026-03-30','2026-04-06','2026-04-20','2026-05-04'];
  dates.forEach((d,i)=>{setDate(d);assert.ok(s.getQueue([e]).length);const {record}=submit(s,e,'a'+i);assert.equal(record.nextDueDate,due[i]);assert.equal(s.getQueue([e]).length,0)});
  assert.equal(s.getSnapshot().exercises.x.stage,4);
  assert.equal(s.getSnapshot().exercises.x.firstCorrect,5);
});
test('wrong first attempt, hints and shown solutions count as errors; same-day retry never advances stage',()=>{
  const {store:s,setDate}=setup();const e=ex();
  submit(s,e,'wrong',false);
  assert.equal(s.getQueue([e])[0].status,'retry');
  submit(s,e,'hint',true,{hintUsed:true});
  submit(s,e,'solution',true,{solutionShown:true});
  assert.equal(s.getQueue([e])[0].status,'retry');
  submit(s,e,'retry',true);
  assert.equal(s.getQueue([e]).length,0);
  let r=s.getSnapshot().exercises.x;
  assert.deepEqual([r.firstAttempts,r.firstCorrect,r.totalAttempts,r.correctAttempts,r.mistakes,r.stage,r.nextDueDate],[1,0,4,1,3,0,'2026-03-27']);
  setDate('2026-03-27');
  assert.equal(s.getQueue([e])[0].status,'due');
  submit(s,e,'next',true);r=s.getSnapshot().exercises.x;
  assert.deepEqual([r.firstAttempts,r.firstCorrect,r.stage,r.nextDueDate],[2,1,1,'2026-03-28']);
});
test('stable attempt IDs deduplicate repeated callbacks and reloads',()=>{
  const {store:s,storage,profile,now}=setup(),e=ex();
  submit(s,e,'once',false);
  assert.equal(submit(s,e,'once',true).duplicate,true);
  const reopened=createProgressStore(profile,{storage,now});
  assert.equal(submit(reopened,e,'once',true).duplicate,true);
  assert.equal(reopened.getSnapshot().exercises.x.totalAttempts,1);
  assert.throws(()=>submit(s,ex('a'),'once'),/reused/);
});
test('optional early successful practice does not accelerate future review; failure resets ladder',()=>{
  const {store:s,setDate}=setup(),e=ex();
  submit(s,e,'d1');setDate('2026-03-27');submit(s,e,'d2');
  setDate('2026-03-28');submit(s,e,'optional');
  assert.equal(s.getSnapshot().exercises.x.nextDueDate,'2026-03-30');
  assert.equal(s.getSnapshot().exercises.x.stage,2);
  submit(s,e,'earlyFail',false);
  assert.equal(s.getSnapshot().exercises.x.nextDueDate,'2026-03-29');
  assert.equal(s.getSnapshot().exercises.x.stage,0);
  assert.equal(s.getQueue([e])[0].status,'retry');
});
test('queue prioritizes same-day retry, overdue, then new and excludes future cards',()=>{
  const {store:s,setDate}=setup();
  submit(s,ex('overdue'),'a');setDate('2026-03-27');submit(s,ex('future'),'b');submit(s,ex('retry'),'c',false);
  const arr=[ex('new'),ex('future'),ex('overdue'),ex('retry'),ex('new')];
  assert.deepEqual(s.getQueue(arr).map(q=>[q.exercise.id,q.status]),[['retry','retry'],['overdue','due'],['new','new']]);
  assert.equal(s.getQueue(arr,{includeNew:false}).length,2);
});
test('category statistics are first-attempt based and recommendation prioritizes retries',()=>{
  const {store:s}=setup(),a=ex('a','pins'),b=ex('b','mate'),c=ex('c','pins');
  submit(s,a,'firstA',false);submit(s,a,'retryA');submit(s,b,'firstB',true,{solutionShown:true});
  let pins=s.getCategoryStats([a,b,c]).find(g=>g.category==='pins');
  assert.deepEqual([pins.totalExercises,pins.seenExercises,pins.firstAttempts,pins.firstCorrect,pins.accuracy,pins.attempts,pins.mistakes],[2,1,1,0,0,2,1]);
  assert.equal(s.getRecommendation([a,b,c]).category,'mate');
  assert.equal(s.getRecommendation([a,b,c]).reason,'retry');
});
test('profile keys are app migration-compatible, isolated, and never leak in portable export or snapshot',()=>{
  const storage=new MemoryStorage();
  const a=setup(storage,'profiles3.secret-placeholder.p1.'),b=setup(storage,'profiles3.other.p2.');
  storage.setItem('legacy.unrelated','keep');
  submit(a.store,ex(),'a1');
  const key=progressStorageKey(a.profile);
  assert.equal(key,a.profile+'personalTraining.v1');
  assert.ok(storage.getItem(key));
  assert.ok(!storage.getItem(key).includes('secret-placeholder'));
  assert.ok(!JSON.stringify(a.store.exportProgress()).includes('secret-placeholder'));
  assert.ok(!JSON.stringify(a.store.getSnapshot()).includes('secret-placeholder'));
  assert.equal(b.store.getSnapshot().history.length,0);
  b.store.importProgress(JSON.stringify(a.store.exportProgress()));
  assert.equal(b.store.getSnapshot().history.length,1);
  assert.equal(b.store.importProgress(a.store.exportProgress()).imported,0);
  assert.equal(b.store.clear(),true);
  assert.equal(a.store.getSnapshot().history.length,1);
  assert.equal(storage.getItem('legacy.unrelated'),'keep');
});
test('invalid/colliding import is atomic and unknown fields including identity are omitted',()=>{
  const {store:s}=setup();submit(s,ex(),'same');const initial=s.exportProgress();
  assert.throws(()=>s.importProgress({version:2,history:[]}));
  assert.throws(()=>s.importProgress({version:1,history:[{...initial.history[0],date:'2027-02-29'}]}));
  assert.throws(()=>s.importProgress({version:1,history:[{...initial.history[0],correct:false}]}));
  assert.deepEqual(s.exportProgress(),initial);
  s.importProgress({...initial,profileId:'identity-placeholder',history:[{...initial.history[0],token:'token-placeholder'}]});
  assert.ok(!JSON.stringify(s.exportProgress()).includes('placeholder'));
});
test('corrupt local value never silently overwritten; continue in memory until explicit reset',()=>{
  const storage=new MemoryStorage(),profile='corrupt.profile.',key=progressStorageKey(profile);
  storage.setItem(key,'{broken-json');
  const {store:s}=setup(storage,profile);
  assert.equal(s.getSnapshot().storageStatus,'corrupt');
  submit(s,ex(),'first');
  assert.equal(s.getSnapshot().history.length,1);
  assert.equal(storage.getItem(key),'{broken-json');
  assert.equal(s.clear(),true);submit(s,ex(),'fresh');
  assert.equal(s.getSnapshot().storageStatus,'saved');
  assert.equal(JSON.parse(storage.getItem(key)).history[0].attemptId,'fresh');
});
test('storage quota/read failure keeps usable memory progress and retries save on next attempt',()=>{
  const backing=new MemoryStorage();let quota=true;const storage={getItem:k=>backing.getItem(k),setItem(k,v){if(quota)throw Error('quota');backing.setItem(k,v)},removeItem:k=>backing.removeItem(k)};
  const {store:s}=setup(storage);submit(s,ex(),'a',false);
  assert.equal(s.getSnapshot().storageStatus,'memory');assert.equal(s.getSnapshot().history.length,1);
  quota=false;submit(s,ex(),'b',true);assert.equal(s.getSnapshot().storageStatus,'saved');assert.equal(s.getSnapshot().history.length,2);
  const bad={getItem(){throw Error('denied')},setItem(){throw Error('denied')},removeItem(){throw Error('denied')}};
  const b=setup(bad).store;submit(b,ex(),'z');
  assert.equal(b.getSnapshot().history.length,1);
  assert.equal(b.getSnapshot().storageStatus,'memory');
});
test('exercise IDs resembling object properties do not pollute prototypes',()=>{
  const {store:s}=setup();
  submit(s,ex('__proto__'),'a');submit(s,ex('constructor'),'b');
  assert.equal(Object.prototype.hasOwnProperty.call(s.getSnapshot().exercises,'__proto__'),true);
  assert.equal(s.getSnapshot().exercises.constructor.totalAttempts,1);
  assert.equal({}.totalAttempts,undefined);
});
test('sequential sessions merge newly persisted attempts instead of overwriting them',()=>{
  const storage=new MemoryStorage(),profile='shared.p.';
  const a=setup(storage,profile),b=setup(storage,profile);
  submit(a.store,ex('a'),'first');
  submit(b.store,ex('b'),'second');
  assert.equal(a.store.getSnapshot().history.length,2);
  assert.equal(b.store.getSnapshot().history.length,2);
});
test('existing guest-to-linked namespace migration clones progress without leaking key in portable JSON',()=>{
  const storage=new MemoryStorage(),a=setup(storage,'profiles3.guest.p.');
  submit(a.store,ex(),'a');
  storage.setItem('profiles3.linked.p.personalTraining.v1',storage.getItem(progressStorageKey(a.profile)));
  const linked=setup(storage,'profiles3.linked.p.');
  assert.equal(linked.store.getSnapshot().history.length,1);
  assert.ok(!JSON.stringify(linked.store.exportProgress()).includes('profiles3'));
});
