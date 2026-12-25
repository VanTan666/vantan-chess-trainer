import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initialise,record,snapshot,moscowDay,dayISO} from './store.mjs';
import {registration,fetchStats,validStats,consentToCount} from '../visitor-stats.js';
function database(){
 const db=new DatabaseSync(':memory:');
 return {exec:(q,...a)=>db.prepare(q).all(...a)};
}
function storage(){
 const m=new Map();return {getItem:(k)=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k),m};
}
const rnd=()=>new Uint8Array(16).fill(5);
test('Moscow midnight is UTC+3',()=>{
 assert.equal(dayISO(moscowDay(Date.parse('2026-12-25T20:59:59Z'))),'2026-12-25');
 assert.equal(dayISO(moscowDay(Date.parse('2026-12-25T21:00:00Z'))),'2026-12-26');
});
test('cross-browser aggregation, duplicate day, rolling week, lifetime and return',()=>{
 const s=database(),d=moscowDay(Date.parse('2026-12-25T12:00Z'));
 initialise(s,d);
 assert.deepEqual(snapshot(s,d),{today:0,week:0,total:0,since:'2026-12-25',day:'2026-12-25'});
 record(s,d,'a');record(s,d,'a');record(s,d,'b');
 assert.deepEqual(snapshot(s,d),{today:2,week:2,total:2,since:'2026-12-25',day:'2026-12-25'});
 record(s,d+1,'a');
 assert.equal(snapshot(s,d+1).today,1);assert.equal(snapshot(s,d+1).week,2);
 record(s,d+6,'c');assert.equal(snapshot(s,d+6).week,3);
 assert.equal(snapshot(s,d+7).week,2);assert.equal(snapshot(s,d+8).week,1);
 record(s,d+9,'b');assert.equal(snapshot(s,d+9).week,2);assert.equal(snapshot(s,d+9).total,3);
 assert.equal(snapshot(s,d+20).week,0);assert.equal(snapshot(s,d+20).total,3);
});
test('invalid statistics and denied storage are not counted',()=>{
 assert.equal(validStats({today:0,week:0,total:0,since:'2026-12-25',day:'2026-12-25'}),true);
 assert.equal(validStats({today:0,week:3,total:2,since:'2026-12-25',day:'2026-12-25'}),false);
 assert.equal(validStats({error:'unavailable'}),false);
 assert.equal(registration(null,rnd,'2026-12-25',true),null);
 assert.equal(consentToCount({globalPrivacyControl:true}),false);
 assert.equal(consentToCount({doNotTrack:'1'}),false);
});
test('one anonymous POST per UTC+3 day and no referrer or credentials',async()=>{
 const mem=storage(),calls=[];
 const response={today:1,week:1,total:1,since:'2026-12-25',day:new Date(Date.now()+10800000).toISOString().slice(0,10)};
 const env={storage:mem,random:rnd,nav:{},fetchFn:async(url,opt)=>{calls.push(opt);return {ok:true,json:async()=>response}}};
 assert.deepEqual(await fetchStats('https://counter.example/visitors',env),response);
 assert.deepEqual(await fetchStats('https://counter.example/visitors',env),response);
 assert.equal(calls[0].method,'POST');assert.match(calls[0].body,/^[a-f0-9]{32}$/);
 assert.equal(calls[0].credentials,'omit');assert.equal(calls[0].referrerPolicy,'no-referrer');assert.equal(calls[1].method,'GET');
});
test('network/HTTP/malformed responses reject instead of showing invented zeros',async()=>{
 const mem=storage(), nav={globalPrivacyControl:true};
 for(const fetchFn of [async()=>{throw Error('offline')},async()=>({ok:false}),async()=>({ok:true,json:async()=>({today:1})})]) {
  await assert.rejects(fetchStats('https://counter.example/visitors',{storage:mem,random:rnd,nav,fetchFn}));
 }
 assert.equal(mem.m.size,0);
});
