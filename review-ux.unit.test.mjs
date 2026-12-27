import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('./index.html',import.meta.url),'utf8');
const scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]);
const app=scripts[1];
function cut(a,b){
  const first=app.indexOf('\n'+a), last=app.indexOf('\n'+b,first+1);
  assert.ok(first>=0&&last>first,[a,b]);
  return app.slice(first,last);
}
// Actual production functions, not a second implementation. Only surrounding
// DOM/board mounting/audio are stubs; the bundled chess.js legal move engine
// runs in this VM, and supplies FEN, SAN and move legality.
const source=[
 cut('function isKeyMove(','let rushTimer='),
 cut('function watchReport(','function freeSetup('),
 cut('function classify(','function scoreText('),
 cut('function scoreText(','function reviewGraph('),
 cut('function rvTab(','function rvPlayer('),
 cut('function bestForReview(','function reviewLab('),
 cut('function paintClocks(','let miniBoard')
].join('\n');
function harness(){
 const nodes=new Map();
 class Element{
   constructor(id=''){this.id=id;this.style={};this.attrs={};this._v='';this.textContent='';this.disabled=false;this.scrollTop=0;this.clientHeight=100;this.offsetTop=0;this.offsetHeight=18;this.children=[];
    const values=new Set();
    this.classList={contains:k=>values.has(k),add:k=>values.add(k),remove:k=>values.delete(k),toggle:(k,on)=>{if(on===undefined? !values.has(k):on)values.add(k);else values.delete(k);return values.has(k)}};
    this.parentElement={after:el=>nodes.set(el.id,el)};
   }
   set innerHTML(v){this._v=v;this.children=[...v.matchAll(/data-ply="(\d+)"/g)].map(m=>{const el=new Element();el.ply=+m[1];el.offsetTop=18*el.ply;return el})}
   get innerHTML(){return this._v}
   querySelector(sel){if(sel==='.on')return this.children.find(x=>x.classList.contains('on'))||null;const m=sel.match(/data-ply="(\d+)"/);if(m)return this.children.find(x=>x.ply===+m[1])||null;return null}
   setAttribute(k,v){this.attrs[k]=String(v)}
   remove(){nodes.delete(this.id)}
 }
 for(const id of ['rvBody','rvBest','rvBestHint','rvCount','rvMark','rvFill','rvMeter','needle','rvPrev','rvNext','coach','statsTab','movesTab','watch','myClock','oppClock'])nodes.set(id,new Element(id));
 const rv=new Element('rv');
 const context={console,$:id=>nodes.get(id),A:{querySelector:()=>rv},document:{createElement:()=>new Element()},
  report:null,j:0,reviewBetter:false,cg:null,config:null,skipTween:false,flipped:false,rushTimer:null,
  phoneLayout:{matches:false},pauseRush(){},sound(){},scrollTo(){},rvSummary:()=>'<div class=rvData>Summary</div>',
  board(fen){context.config={fen,movable:{free:true},draggable:{enabled:true}};return ''},
  mount(){context.cg={fen:context.config.fen,shapes:[],setShapes(shapes){this.shapes=shapes}}},
  syncGround(){context.cg.fen=context.config.fen},
  freeSetup(){context.config.movable.free=true;context.config.draggable.enabled=true},
  chance:v=>50,num:h=>String(Math.floor(h/2)+1)+(h%2?'…':'.'),grades:Array.from({length:11},()=>['Grade']),
  badge:()=>'*',result:()=>'*',labelGame:()=>'',clockName:()=>'',time:t=>String(t),playUntil:target=>context.reviewStep(target,true),theory:new Set(),tempoMoveQuality:()=>100,tempoAccuracy:()=>100,sacrifice:()=>null,tricky:()=>false};
 context.window=context;vm.createContext(context);
 vm.runInContext(scripts[0],context);vm.runInContext(source,context);
 const Chess=context.Chess,c=new Chess();
 const actual=['f2f3','h7h6','g2g4','a7a6'];
 const chosen=['e2e4','e7e5','e2e4','e7e5','e2e4'];
 const list=[],moves=[],extra=[],series=[50,100,-120,200,-250];
 for(let h=0;h<actual.length;h++){
   const before=c.fen(),best=new Chess(before).move(chosen[h]);
   extra.push([[20+h,chosen[h],[chosen[h]]]]);
   const m=c.move(actual[h]);moves.push([before.split(' ')[0],m.san,m.lan,null,600-h,best.san]);
   list.push({k:h===3?2:8,m,best:best.san,own:h%2===0,loss:10,before:20,after:-20,white:h%2===0,h});
 }
 extra.push([[80,chosen.at(-1),[chosen.at(-1)]]]);moves.push([c.fen().split(' ')[0],null,null,null,null,'']);
 context.report={g:{moves,w:true,standalone:true,resultText:'*',tc:'600'},series,extra,list};
 return {ctx:context,nodes};
}
test('real review functions: selected ply survives tabs and summary play; actual move restored from preview',()=>{
 const {ctx:c,nodes:n}=harness();
 for(const ply of [1,2,3,4]){
   c.reviewStep(ply,true);const r=c.report.list[ply-1];const move=new c.Chess(r.m.before).move(c.report.extra[ply-1][0][1]);
   assert.equal(c.cg.fen,r.m.after.split(' ')[0]);assert.equal(n.get('rvCount').textContent,ply+' / 4');
   c.rvTab(0);c.rvTab(1);assert.equal(c.j,ply);assert.ok(n.get('rvBody').querySelector('[data-ply="'+ply+'"]').classList.contains('on'));
   c.rvTab(0);c.watchReport();assert.equal(c.j,ply);
   c.showBetter();assert.equal(c.j,ply);assert.equal(c.reviewBetter,true);assert.equal(c.cg.fen,r.m.before.split(' ')[0]);
   assert.equal(n.get('rvCount').textContent,'До '+ply+' / 4');assert.equal(n.get('rvBest').attrs['aria-pressed'],'true');
   assert.equal(c.cg.shapes.length,1);assert.equal(c.cg.shapes[0].orig,move.from);assert.equal(c.cg.shapes[0].dest,move.to);
   assert.equal(c.config.draggable.enabled,false);
   assert.match(n.get('pvReport').innerHTML,new RegExp('Варианты до хода · ходят '+(r.white?'белые':'чёрные')));
   assert.ok(n.get('pvReport').innerHTML.includes(move.san));
   assert.ok(n.get('pvReport').innerHTML.includes(c.scoreText(c.report.extra[ply-1][0][0]*(r.white?1:-1))));
   c.rvTab(0);c.rvTab(1);assert.equal(c.j,ply);assert.equal(c.cg.fen,r.m.before.split(' ')[0]);
   c.showBetter();assert.equal(c.reviewBetter,false);assert.equal(c.cg.shapes.length,0);assert.equal(c.j,ply);assert.equal(c.cg.fen,r.m.after.split(' ')[0]);
   assert.equal(c.config.draggable.enabled,true);
   assert.match(n.get('pvReport').innerHTML,new RegExp('Варианты после хода · ходят '+(r.white?'чёрные':'белые')));
 }
 assert.equal(n.get('rvNext').disabled,true);
 c.watchReport();assert.equal(c.j,4);assert.ok(n.get('statsTab').classList.contains('on'));c.watchReport();assert.equal(c.j,4);
});
test('real review functions: no result, invalid SAN, initial position and navigation close preview safely',()=>{
 const {ctx:c,nodes:n}=harness();
 c.reviewStep(0,true);assert.equal(c.j,0);assert.equal(n.get('rvBest').disabled,true);
 c.showBetter();assert.equal(c.reviewBetter,false);
 c.rvTab(0);c.watchReport();assert.equal(c.j,0);assert.ok(n.get('movesTab').classList.contains('on'));assert.equal(n.get('movesTab').attrs['aria-pressed'],'true');
 c.report.list[0].best='';c.report.extra=null;c.reviewStep(1,true);
 assert.equal(n.get('rvBest').disabled,true);assert.match(n.get('rvBestHint').textContent,/Нет готового результата/);
 c.showBetter();assert.equal(c.j,1);assert.equal(c.reviewBetter,false);
 c.report.list[0].best='Qh8';assert.equal(c.bestForReview(c.report.list[0]),null);
 c.reviewStep(2,true);c.showBetter();assert.equal(c.reviewBetter,true);c.reviewStep(3,true);assert.equal(c.reviewBetter,false);assert.equal(c.j,3);assert.equal(c.cg.shapes.length,0);
 c.reviewStep(999,true);assert.equal(c.j,4);assert.equal(n.get('rvNext').disabled,true);assert.doesNotThrow(()=>c.showBetter());
});
test('actual classify reads each pre-move PV, not the played move or next ply',()=>{
 const {ctx:c}=harness();
 const played=c.report.list.map(r=>r.m.san);
 // Deliberately stale archive suggestions disagree with the actual cached PV.
 c.report.g.moves.forEach((row,h)=>{row[6]=played[h]??''});
 const result=c.classify(c.report.g,c.report.extra);
 for(let h=0;h<result.list.length;h++){
   const r=result.list[h],best=c.engineSan(new c.Chess(r.m.before),c.report.extra[h][0][1]);
   assert.equal(r.best,best);assert.notEqual(r.best,r.m.san);
   const preview=c.bestForReview(r);
   assert.equal(preview.lan,c.report.extra[h][0][1]);
 }
});
test('removed personal/counter code remains absent',()=>{
 for(const marker of ['visitor-stats.js','personal-trainer.js','personal-analysis.json','personal-exercises.json','personalTraining.v1','localStorage.clear()'])
  assert.ok(!html.includes(marker),marker);
 assert.ok(html.includes('mailto:cubetimeevery@gmail.com'));
 assert.ok(html.includes("localStorage[profileSpace+'vantan135']"));
});
