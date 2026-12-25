import {createProgressStore} from './personal-progress.js';

const REASONS={retry:'В этой теме есть ошибки, которые стоит повторить сегодня.',due:'Для этой темы наступил срок повторения.',weakness:'Первые ответы здесь чаще требуют улучшения.',new:'Есть новые упражнения.',maintain:'Освежи уже знакомые позиции.'};
const CATEGORIES={tactics:'Тактика',blunder:'Грубые ошибки',material:'Потеря материала',defense:'Защита',opening:'Дебют',endgame:'Эндшпиль',conversion:'Реализация преимущества',middlegame:'Миттельшпиль',calculation:'Расчёт',time:'Распределение времени'};
const label=x=>CATEGORIES[x]||String(x??'Без категории');
const num=(x,d=0)=>typeof x==='number'&&Number.isFinite(x)?x.toLocaleString('ru-RU',{maximumFractionDigits:d}):'—';
const signed=x=>typeof x==='number'&&Number.isFinite(x)?(x>0?'+':'')+num(x,2):'—';
const pct=x=>typeof x==='number'&&Number.isFinite(x)?num(x,1)+'%':'—';
const uci=/^[a-h][1-8][a-h][1-8][qrbn]?$/;
function el(tag,attrs={},...children){
  const n=document.createElement(tag);
  for(const [k,v] of Object.entries(attrs)){
    if(v===null||v===undefined||v===false)continue;
    if(k==='class')n.className=v;
    else if(k==='text')n.textContent=String(v);
    else if(k==='onClick')n.addEventListener('click',v);
    else if(k==='onChange')n.addEventListener('change',v);
    else if(k==='onSubmit')n.addEventListener('submit',v);
    else if(k==='disabled')n.disabled=Boolean(v);
    else n.setAttribute(k,v===true?'':String(v));
  }
  for(const c of children.flat(Infinity))if(c!=null)n.append(c instanceof Node?c:document.createTextNode(String(c)));
  return n;
}
const button=(text,fn,opts={})=>el('button',{type:'button',onClick:fn,...opts},text);
const text=(tag,value,attrs={})=>el(tag,{...attrs,text:value});
function getLink(raw){
  try{const u=new URL(raw);return u.protocol==='https:'&&['chess.com','www.chess.com'].includes(u.hostname)&&/^\/(game\/(live|daily)\/|analysis\/game\/)/.test(u.pathname)?u.href:null}catch{return null}
}
function moveSAN(Chess,fen,m){
  if(!uci.test(m||''))return '—';
  try{return new Chess(fen).move({from:m.slice(0,2),to:m.slice(2,4),promotion:m[4]}).san}catch{return m}
}
function buildExercise(Chess,x){
  if(!x||typeof x.id!=='string'||typeof x.fen!=='string')return null;
  try{
    const ch=new Chess(x.fen);
    const legal=ch.moves({verbose:true});
    const ucis=new Set(legal.map(m=>m.from+m.to+(m.promotion||'')));
    const accepted=[...new Set((Array.isArray(x.acceptedMoves)?x.acceptedMoves:[]).filter(m=>typeof m==='string'&&uci.test(m)&&ucis.has(m)))];
    if(!accepted.length||!legal.length)return null;
    const bestMove=accepted.includes(x.bestMove)?x.bestMove:accepted[0];
    return {...x,acceptedMoves:accepted,bestMove};
  }catch{return null}
}

export function initPersonalTrainer(deps={}){
  const root=deps.root||document.getElementById('app');
  const Chess=deps.Chess, Chessground=deps.Chessground;
  const fetcher=deps.fetchImpl||fetch;
  let generation=0,active=false,ground=null,view=null,store=null,exercises=[],analysis=null,analysisError=false,
      invalid=0,staticCount=0,autoCount=0,mode='daily',category='',current=null,answered=false,assisted=false,revealed=false,
      feedback='',tone='',skip=new Set(),sessionDone=new Set(),promotion=null,profile='vantanww',pendingLoad=null;
  let boardMount=null,statusNode=null,solutionNode=null,controls=null,metaNode=null,challengePanel=null,overview=null,listNode=null,
      coordInput=null,coordForm=null,promotionBox=null,queueInfo=null;
  let idSeq=0;
  const nextId=()=>globalThis.crypto?.randomUUID?.()||`pt-${Date.now()}-${++idSeq}-${Math.random().toString(36).slice(2)}`;
  function destroyGround(){if(ground){try{ground.destroy()}catch{}ground=null}boardMount=null}
  function close(){active=false;++generation;pendingLoad?.abort();pendingLoad=null;destroyGround();current=null;promotion=null;view=null;store=null}
  function localDate(){
    const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
  }
  function queue(){
    const all=store.getQueue(exercises);
    const filtered=category?all.filter(x=>x.exercise.category===category):all;
    if(mode==='all'){
      const queued=new Map(filtered.map(x=>[x.exercise.id,x]));
      return exercises.filter(x=>!category||x.category===category).map(exercise=>queued.get(exercise.id)||{exercise,status:'practice',record:store.getSnapshot().exercises[exercise.id]})
    }
    const snapshot=store.getSnapshot(),date=localDate();
    // At most ten new exercises, in addition to all scheduled reviews.
    const firstNewToday=new Set(snapshot.history.filter(x=>x.date===date&&x.isFirstAttempt&&snapshot.exercises[x.exerciseId]?.firstAttempts===1).map(x=>x.exerciseId));
    let quota=Math.max(0,10-firstNewToday.size);
    return filtered.filter(e=>e.status!=='new'||quota-->0);
  }
  function appropriateNext(){
    const q=queue();return q.find(x=>!skip.has(x.exercise.id)&&!sessionDone.has(x.exercise.id))?.exercise||null
  }
  function openNext(){
    const next=appropriateNext();if(next){selectExercise(next)}else{
      destroyGround();current=null;promotion=null;renderChallenge()
    }
  }
  function record(correct,flags={}){
    try{store.recordAttempt(current,{correct,hintUsed:!!flags.hintUsed,solutionShown:!!flags.solutionShown,attemptId:nextId()});return true}
    catch(e){feedback='Не удалось записать попытку. Можно продолжить, но результат не будет сохранён.';tone='bad';renderFeedback();return false}
  }
  function resetBoard(lastMove=null,fen=current?.fen){
    if(!boardMount||!fen)return;
    const ch=new Chess(fen);
    const color=new Chess(current.fen).turn()==='w'?'white':'black';
    const legal=ch.moves({verbose:true});
    const movableDests=new Map();
    if(!answered&&!promotion){for(const m of legal){const a=movableDests.get(m.from)||[];if(!a.includes(m.to))a.push(m.to);movableDests.set(m.from,a)}}
    const opts={fen:ch.fen(),orientation:color,turnColor:ch.turn()==='w'?'white':'black',lastMove:lastMove||undefined,check:ch.isCheck()?ch.turn()==='w'?'white':'black':false,coordinates:true,
      movable:{free:false,color:answered||promotion?undefined:color,dests:movableDests,showDests:true,rookCastle:false,events:{after:handleMove}},
      premovable:{enabled:false},draggable:{enabled:!answered,distance:2,showGhost:true},selectable:{enabled:!answered},animation:{enabled:!window.matchMedia('(prefers-reduced-motion: reduce)').matches,duration:145},highlight:{lastMove:true,check:true},
      drawable:{enabled:false,visible:true},disableContextMenu:true};
    if(ground){ground.cancelMove?.();ground.set(opts);if(!answered&&!promotion)ground.setShapes?.([])}
    else ground=Chessground(boardMount,opts)
  }
  function selectExercise(ex){
    destroyGround();current=ex;answered=false;assisted=false;revealed=false;promotion=null;feedback='';tone='';
    renderChallenge()
  }
  function settle(move){
    answered=true;promotion=null;sessionDone.add(current.id);
    const ch=new Chess(current.fen);
    try{ch.move({from:move.slice(0,2),to:move.slice(2,4),promotion:move[4]});resetBoard([move.slice(0,2),move.slice(2,4)],ch.fen())}catch{resetBoard()}
    renderFeedback();renderOverview();renderList();
    const next=controls.querySelector('[data-pt-next]');next?.focus({preventScroll:true})
  }
  function answerMove(move){
    if(!current||answered||!uci.test(move))return;
    promotion=null;promotionBox.hidden=true;
    const ch=new Chess(current.fen);
    try{if(!ch.move({from:move.slice(0,2),to:move.slice(2,4),promotion:move[4]}))throw Error()}catch{feedback='Такой ход невозможен. Попробуй снова.';tone='bad';resetBoard();renderFeedback();coordInput.focus();return}
    const yes=current.acceptedMoves.includes(move);
    record(yes); // An independent attempt after the already-recorded hint does not replace the first outcome.
    if(yes){feedback=assisted?'Верный ход после подсказки. Вернись к задаче на повторении.':'Ход верный!';tone='good';settle(move)}
    else{feedback='Не лучший ход. Попробуй ещё раз или запроси подсказку.';tone='bad';resetBoard();renderFeedback();renderOverview();renderList()}
  }
  function handleMove(from,to){
    if(!active||!current||answered||promotion)return;
    const ch=new Chess(current.fen);
    const legal=ch.moves({verbose:true}).filter(m=>m.from===from&&m.to===to);
    if(!legal.length){feedback='Такой ход невозможен. Попробуй снова.';tone='bad';resetBoard();renderFeedback();return}
    if(legal.some(m=>m.promotion)){
      promotion={from,to};resetBoard();promotionBox.hidden=false;
      promotionBox.querySelector('button')?.focus();return
    }
    answerMove(from+to)
  }
  function hint(){
    if(!current||answered)return;
    if(!assisted){assisted=true;record(false,{hintUsed:true})}
    feedback='Подсказка: начни ход с отмеченной клетки.';tone='hint';
    promotion=null;promotionBox.hidden=true;resetBoard();
    ground?.setShapes?.([{orig:current.bestMove.slice(0,2),brush:'yellow'}]);
    renderFeedback();renderOverview();renderList()
  }
  function reveal(){
    if(!current||answered)return;
    if(!revealed){revealed=true;assisted=true;record(false,{solutionShown:true})}
    feedback='Решение открыто. Задача остаётся на повторение.';tone='hint';
    promotionBox.hidden=true;settle(current.bestMove)
  }
  function renderFeedback(){
    if(!statusNode||!current)return;
    statusNode.textContent=feedback||'Найди лучший ход в этой позиции.';
    statusNode.dataset.tone=tone||'neutral';
    solutionNode.replaceChildren();
    controls.querySelector('[data-pt-hint]').disabled=answered;
    controls.querySelector('[data-pt-reveal]').disabled=answered;
    coordInput.disabled=answered;
    coordForm.querySelector('button').disabled=answered;
    const next=controls.querySelector('[data-pt-next]');
    next.textContent=answered?'Следующая задача':'Пропустить';
    if(answered){
      if(store.getSnapshot().exercises[current.id]?.retryPending)solutionNode.append(button('Повторить сейчас',()=>{sessionDone.delete(current.id);skip.delete(current.id);selectExercise(current);renderOverview();renderList()},{class:'primary'}));
      const best=moveSAN(Chess,current.fen,current.bestMove),played=(current.playedSan||moveSAN(Chess,current.fen,current.playedMove));
      solutionNode.append(el('div',{class:'pt-solution-head'},text('strong','Лучший ход: '+best),text('small',played==='—'?'':('В партии: '+played))));
      if(current.acceptedMoves.length>1)solutionNode.append(text('p','Также принимаются: '+current.acceptedMoves.filter(m=>m!==current.bestMove).map(m=>moveSAN(Chess,current.fen,m)).join(', ')));
      if(current.explanation)solutionNode.append(text('p',current.explanation));
      if(Array.isArray(current.bestPvSan)&&current.bestPvSan.length)solutionNode.append(el('div',{class:'pt-pv'},text('small','Один из вариантов движка'),text('p',current.bestPvSan.join(' '))));
      if(Array.isArray(current.playedReplyPvSan)&&current.playedReplyPvSan.length)solutionNode.append(el('div',{class:'pt-pv'},text('small','Ответ на сыгранный ход'),text('p',current.playedReplyPvSan.join(' '))));
      const link=getLink(current.sourceUrl);
      if(link){solutionNode.append(el('a',{href:link,target:'_blank',rel:'noopener noreferrer'},'Открыть исходную партию ↗'))}
    }
    solutionNode.hidden=!answered
  }
  function renderChallenge(){
    destroyGround();challengePanel.replaceChildren();
    if(!current){
      view?.removeAttribute('data-exercise-id');
      challengePanel.append(el('article',{class:'pt-empty'},
        text('h2','Очередь завершена'),text('p','Задачи на сегодня закончились. Ошибки вернутся на запланированное повторение.'),
        button('Все задачи',()=>{mode='all';view.querySelector('#pt-daily')?.classList.remove('on');view.querySelector('#pt-all')?.classList.add('on');sessionDone.clear();skip.clear();renderOverview();renderList();openNext()},{class:'primary'}),
        button('Начать очередь заново',()=>{skip.clear();sessionDone.clear();openNext();renderOverview();renderList()})));
      return
    }
    view?.setAttribute('data-exercise-id',current.id);
    const turn=new Chess(current.fen).turn()==='w'?'Белые':'Чёрные';
    metaNode=el('div',{class:'pt-task-meta'},text('span',label(current.category),{class:'pt-chip'}),current.theme&&current.theme!==current.category?text('span',label(current.theme),{class:'pt-chip'}):null,current.difficulty?text('span',current.difficultyLabel||('Сложность '+String(current.difficulty)),{class:'pt-chip'}):null);
    boardMount=el('div',{id:'pt-board','aria-label':'Шахматная доска. Для клавиатуры доступен ввод хода в координатах.'});
    let skin='brown';try{const saved=localStorage.vantanSkin;if(['brown','wood','blue'].includes(saved))skin=saved}catch{}
    const boardSkin=el('div',{class:'chessbox '+skin},boardMount);
    statusNode=el('div',{class:'pt-feedback',role:'status','aria-live':'polite'});
    solutionNode=el('div',{class:'pt-solution',hidden:true});
    promotionBox=el('div',{class:'pt-promotion',role:'group','aria-label':'Выбери превращение пешки',hidden:true},text('p','Во что превратить пешку?'),
      [['q','Ферзь'],['r','Ладья'],['b','Слон'],['n','Конь']].map(([key,title])=>button(title,()=>{if(promotion)answerMove(promotion.from+promotion.to+key)})),button('Отмена',()=>{promotion=null;promotionBox.hidden=true;resetBoard();coordInput.focus()}));
    controls=el('div',{class:'pt-controls'},
      button('Подсказка',hint,{'data-pt-hint':true}),button('Показать решение',reveal,{'data-pt-reveal':true}),
      button('Пропустить',()=>{if(!answered)skip.add(current.id);openNext();renderOverview();renderList()},{class:'primary','data-pt-next':true}));
    coordInput=el('input',{type:'text',placeholder:'e2e4 или e7e8q',maxlength:'5',autocapitalize:'off',autocomplete:'off',spellcheck:'false','aria-label':'Ход в координатной нотации'});
    coordForm=el('form',{class:'pt-coord',onSubmit:e=>{e.preventDefault();const n=coordInput.value.trim().toLowerCase();if(n.length===4)handleMove(n.slice(0,2),n.slice(2,4));else answerMove(n);coordInput.value=''}},coordInput,el('button',{type:'submit'},'Ход'));
    const link=getLink(current.sourceUrl);
    const taskIndex=exercises.findIndex(e=>e.id===current.id)+1;
    challengePanel.append(el('div',{class:'pt-board-column'},el('article',{class:'pt-board-card'},text('small','Задача '+taskIndex+' из '+exercises.length),text('h2',turn+' ходят'),metaNode,boardSkin,promotionBox,coordForm)),
      el('article',{class:'pt-task-panel'},text('h3','Проверь позицию'),text('p','Сначала проверь угрозу соперника. Затем сравни шахи, взятия и другие кандидаты.'),statusNode,controls,solutionNode,
      null));
    resetBoard();renderFeedback()
  }
  function statsTile(title,value,sub){
    return el('div',{class:'pt-tile'},text('small',title),text('strong',value),sub?text('small',sub):null)
  }
  function renderOverview(){
    if(!overview||!store)return;
    const snap=store.getSnapshot(),cats=store.getCategoryStats(exercises),hist=snap.history;
    const attempts=cats.reduce((s,c)=>s+c.firstAttempts,0),wins=cats.reduce((s,c)=>s+c.firstCorrect,0),previous=store.getQueue(exercises,{includeNew:false});
    const today=hist.filter(x=>x.date===localDate()),seen=exercises.filter(x=>snap.exercises[x.id]?.totalAttempts>0).length;
    const rec=store.getRecommendation(exercises);
    const trend=category=>{const h=hist.filter(x=>x.isFirstAttempt&&x.category===category);if(h.length<10)return 'Динамика: нужно ≥10 первых ответов';const past=h.slice(-10,-5),latest=h.slice(-5),score=arr=>100*arr.filter(x=>x.correct).length/arr.length;return 'Последние 5: '+pct(score(latest))+' · предыдущие 5: '+pct(score(past))};
    const measured=cats.filter(c=>c.firstAttempts>=3).sort((a,b)=>a.accuracy-b.accuracy);
    const recommend=rec?el('div',{class:'pt-recommend'},text('small','Фокус на сегодня'),text('strong',label(rec.category)),
      text('p',REASONS[rec.reason]||'Начни с задач этой категории.'),button('Тренировать тему',()=>{category=rec.category;mode='daily';const select=view.querySelector('.pt-toolbar select');if(select)select.value=category;view.querySelector('#pt-daily')?.classList.add('on');view.querySelector('#pt-all')?.classList.remove('on');skip.clear();sessionDone.clear();openNext();renderOverview();renderList()})):null;
    overview.replaceChildren(...[el('div',{class:'pt-stats'},statsTile('Доступные задачи',String(exercises.length),seen+' уже открыто'),statsTile('На повторение',String(previous.length)),statsTile('Первые ответы',attempts?pct(100*wins/attempts):'—',attempts?String(attempts)+' попыток':'Нет измерений'),statsTile('Сегодня',String(today.length),'попыток')),
      snap.storageStatus==='memory'?text('p','Локальное сохранение недоступно. Прогресс хранится только до закрытия страницы.',{class:'pt-warning',role:'alert'}):null,
      snap.storageStatus==='corrupt'?text('p','Сохранённые данные повреждены. Проверь прогресс перед продолжением.',{class:'pt-warning',role:'alert'}):null,
      recommend,
      el('article',{class:'pt-category-card'},text('h3','Темы и точность'),text('small','Точность = доля верных первых ответов, включая повторения по расписанию.'),
        cats.length?el('div',{class:'pt-categories'},cats.map(c=>el('div',{class:'pt-category-row'},text('b',label(c.category)),text('span',pct(c.accuracy)),el('div',{class:'pt-meter'},el('span',{style:'width:'+Math.max(0,Math.min(100,c.accuracy||0))+'%'})),text('small',c.firstAttempts+' первых ответов · '+(c.due+c.retries)+' на повторение'),text('small',trend(c.category))))):text('p','Нет задач с категориями.'),
        el('div',{class:'pt-weak-strong'},text('p',measured.length?'Слабее: '+label(measured[0].category)+' · '+pct(measured[0].accuracy):'Слабые темы: данных пока мало (нужно ≥3 первых ответов в теме).'),text('p',measured.length>1?'Сильнее: '+label(measured.at(-1).category)+' · '+pct(measured.at(-1).accuracy):'Сильные темы: недостаточно данных для сравнения.'))),
      el('article',{class:'pt-history'},text('h3','Последние попытки'),hist.length?el('ul',{},[...hist].reverse().slice(0,8).map(x=>el('li',{},text('span',label(x.category)),text('span',x.correct?'✓ Верно':x.solutionShown?'Решение':x.hintUsed?'Подсказка':'Ошибка',{class:x.correct?'pt-good':'pt-bad'}),text('small',x.date)))):text('p','История пока пуста.'))].filter(Boolean));
    queueInfo.textContent='Сегодня: '+queue().filter(q=>!sessionDone.has(q.exercise.id)&&!skip.has(q.exercise.id)).length+' в очереди';
  }
  function renderList(){
    if(!listNode)return;
    const snap=store.getSnapshot(),q=queue();
    listNode.replaceChildren(el('div',{class:'pt-list-top'},text('small',mode==='daily'?'Повторения и до 10 новых задач в день':'Все задачи независимо от расписания'),text('small',String(q.length)+' задач')),
      q.length?el('div',{class:'pt-task-list'},q.map(x=>{
        const i=exercises.indexOf(x.exercise)+1,rec=snap.exercises[x.exercise.id];
        const done=sessionDone.has(x.exercise.id),status=x.status==='retry'?'повторить':done?'сегодня пройдена':x.status==='due'?'срок наступил':x.status==='new'?'новая':'пройдена';
        return button(i+'. '+label(x.exercise.category)+' · '+status,()=>selectExercise(x.exercise),{class:current?.id===x.exercise.id?'on':'','aria-current':current?.id===x.exercise.id?'true':null})
      })):text('p','В выбранной очереди задач нет.'))
  }
  function renderBaseline(){
    const card=el('article',{class:'pt-baseline'},text('h3','Базовая линия по партиям'),text('small','Измерения Stockfish по партиям, а не текущий онлайн-рейтинг или точность решений тренажёра.'));
    if(!analysis){card.append(text('p',analysisError?'Файл измерений недоступен.':'Нет измеренных данных.'));return card}
    const base=analysis.baseline||analysis.initial||null;
    if(!base||base.status==='not_measured'||base.measured===false){card.append(text('p','Базовая линия не измерена.'));}else{
      const m=base.metrics||base;
      card.append(el('div',{class:'pt-stats'},
        statsTile('Рейтинг',num(m.rating),base.referenceDate||''),statsTile('Партий',num(m.games??m.gameCount??m.sampleSize),num(m.ownMoves)+' ходов'),statsTile('ACPL',num(m.ACPL??m.acpl,1)),statsTile('Грубые ошибки /100 ходов',num(m.errors200_per100??m.blundersPer100??m.blundersPer100Moves,1)),
        statsTile('Конверсия преимущества',pct(m.conversionPercent??m.conversionRate??m.conversionPct),num(m.winningConverted)+' из '+num(m.winningPositionsGames))));
    }
    const batches=Array.isArray(analysis.batches)?analysis.batches:[];
    const recent=batches.at(-1),measurement=recent?.metrics||recent||base?.metrics||base;
    if(measurement&&measurement.measured!==false&&measurement.status!=='not_measured'){card.append(text('h4','Цели к рейтингу 1000'),text('small',recent?'Последняя измеренная серия, не текущий рейтинг Chess.com.':'Исходная измеренная линия; новой серии пока нет.'),el('div',{class:'pt-stats'},statsTile('Рейтинг',num(measurement.rating),'Цель 1000'),statsTile('Ошибки ≥200 cp /100',num(measurement.blundersPer100,2),'Цель ≤5,7'),statsTile('Реализация',pct(measurement.conversionPercent),'Цель ≥75%')))}
    const latest=analysis.latestRapid;
    if(latest&&typeof latest.rating==='number'&&Number.isFinite(latest.rating)){const l=getLink(latest.sourceUrl);const dat=Number.isFinite(latest.endTime)?new Date(latest.endTime*1000).toLocaleDateString('ru-RU'):null;card.append(el('div',{class:'pt-latest'},text('strong','Последняя доступная партия: '+num(latest.rating)),dat?text('small',dat):null,l?el('a',{href:l,target:'_blank',rel:'noopener noreferrer'},'Открыть ↗'):null))}
    else card.append(text('p','Рейтинг последней доступной партии не измерен.'));
    const batchSize=Number.isInteger(analysis.source?.batchSize)&&analysis.source.batchSize>0?analysis.source.batchSize:null;
    card.append(text('h4',batchSize?'Следующие серии по '+batchSize+' партий':'Следующие серии'));
    if(Number.isInteger(analysis.pending))card.append(text('small','Ожидают анализа на последнем успешном обновлении: '+analysis.pending+' новых партий'+(batchSize?'; серия — '+batchSize:'')+'. Автоматическая проверка каждые 3 часа.'));
    if(!batches.length)card.append(text('p','Новых измеренных серий пока нет.'));
    for(const b of batches){
      const m=b.metrics||b;
      card.append(el('div',{class:'pt-batch'},text('b',b.label||b.name||b.id||'Серия'),text('small',b.status==='not_measured'||b.measured===false?'Не измерено':('Партий: '+num(m.games??m.gameCount??m.sampleSize)+' · рейтинг '+num(m.rating)+' · ACPL '+num(m.ACPL??m.acpl,1)+' · ≥200 cp /100: '+num(m.errors200_per100??m.blundersPer100??m.blundersPer100Moves,1)+' · реализация '+pct(m.conversionPercent))),b.fromDate?text('small',b.fromDate+' — '+b.toDate):null,b.comparedToBaseline?text('small','К базе: рейтинг '+signed(b.comparedToBaseline.rating)+' · ACPL '+signed(b.comparedToBaseline.acpl)+' · ошибки/100 '+signed(b.comparedToBaseline.blundersPer100)+' · реализация '+signed(b.comparedToBaseline.conversionPercentagePoints)+' п.п.'):null));
    }
    return card
  }
  function renderTransfer(){
    const status=el('p',{class:'pt-transfer-status',role:'status','aria-live':'polite'});
    const input=el('input',{type:'file',accept:'application/json,.json',hidden:true,'aria-label':'Импорт файла прогресса'});
    input.addEventListener('change',async()=>{const file=input.files?.[0];if(!file)return;const epoch=generation;try{if(file.size>32_000_000)throw Error('Файл слишком большой');const raw=await file.text();if(!active||epoch!==generation)return;const result=store.importProgress(raw);status.textContent='Импортировано '+result.imported+' новых попыток.';skip.clear();sessionDone.clear();renderOverview();renderList()}catch(e){if(epoch===generation)status.textContent='Импорт не удался: '+(e.message||'неверный файл')}finally{input.value=''}});
    const exp=button('Экспорт JSON',()=>{try{const blob=new Blob([JSON.stringify(store.exportProgress(),null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=el('a',{href:url,download:'chess-personal-progress.json'});a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);status.textContent='Файл прогресса подготовлен.'}catch(e){status.textContent='Не удалось экспортировать прогресс.'}});
    return el('article',{class:'pt-transfer'},text('h3','Резервная копия прогресса'),text('small','JSON не содержит ключей или идентификатора профиля. При импорте попытки объединятся с текущим профилем без дубликатов.'),el('div',{class:'pt-controls'},exp,button('Импорт JSON',()=>input.click())),input,status)
  }
  function render(){
    root.replaceChildren();
    view=el('div',{class:'pt',id:'pt-view'});
    queueInfo=text('span','',{class:'pt-chip',role:'status'});
    const categorySelect=el('select',{'aria-label':'Категория задач',onChange:e=>{category=e.target.value;skip.clear();sessionDone.clear();openNext();renderOverview();renderList()}},
      el('option',{value:''},'Все темы'),[...new Set(exercises.map(x=>x.category))].map(c=>el('option',{value:c},label(c))));
    const daily=button('Сегодня',()=>switchMode('daily'),{class:'on',id:'pt-daily'}),all=button('Все '+exercises.length,()=>switchMode('all'),{id:'pt-all'});
    function switchMode(m){mode=m;daily.classList.toggle('on',m==='daily');all.classList.toggle('on',m==='all');skip.clear();sessionDone.clear();openNext();renderOverview();renderList()}
    view.append(el('section',{class:'pt-hero'},text('small','ЛИЧНАЯ ТРЕНИРОВКА'),text('h1','Разбирай свои ошибки'),text('p','Решай позиции из сыгранных партий и возвращайся к ошибкам по расписанию.'),text('small',staticCount+' исходных · '+autoCount+' новых уникальных задач'),queueInfo,invalid?text('small','Недоступных упражнений: '+invalid):null,deps.onBack?button('Назад',()=>{close();deps.onBack()},{class:'pt-back'}):null),
      el('div',{class:'pt-toolbar'},el('div',{class:'pt-segments'},daily,all),categorySelect));
    challengePanel=el('div',{class:'pt-play'});
    overview=el('div',{class:'pt-overview'});
    listNode=el('div',{class:'pt-list'});
    view.append(challengePanel,overview,el('article',{class:'pt-list-card'},text('h3','Очередь задач'),listNode),renderBaseline(),renderTransfer(),text('p','Прогресс сохраняется только в браузере для выбранного профиля и не отправляется в облако.',{class:'pt-privacy'}));
    root.append(view);
    openNext();renderOverview();renderList()
  }
  async function open(){
    close();active=true;const epoch=++generation;
    profile=String(deps.getProfileId?.()??deps.profileId??'vantanww');
    root.replaceChildren(el('article',{class:'pt-loading',role:'status'},text('h2','Загрузка личных задач…')));
    if(!Chess||!Chessground){root.replaceChildren(el('article',{role:'alert'},text('h2','Не удалось подключить доску'),text('p','Перезагрузи страницу и попробуй снова.')));return}
    const abort=new AbortController();pendingLoad=abort;
    try{
      const load=async path=>{const r=await fetcher(path,{signal:abort.signal,cache:'no-cache'});if(!r.ok)throw Error('HTTP '+r.status);return r.json()};
      const [a,b]=await Promise.allSettled([load(deps.exerciseUrl||'./personal-exercises.json'),load(deps.analysisUrl||'./personal-analysis.json')]);
      if(!active||epoch!==generation)return;
      if(a.status!=='fulfilled'||a.value?.schemaVersion!==1||!Array.isArray(a.value.exercises))throw Error('Файл упражнений не загружен или повреждён.');
      analysis=b.status==='fulfilled'&&b.value?.schemaVersion===1?b.value:null;analysisError=!analysis;
      const combined=[...a.value.exercises,...(Array.isArray(analysis?.exercises)?analysis.exercises:[])];
      const seen=new Set();invalid=0;staticCount=0;autoCount=0;exercises=[];
      for(const [index,row] of combined.entries()){if(seen.has(row?.id))continue;const x=buildExercise(Chess,row);if(!x){invalid++;continue}seen.add(x.id);exercises.push(x);if(index<a.value.exercises.length)staticCount++;else autoCount++}
      store=createProgressStore(profile);
      mode='daily';category='';skip.clear();sessionDone.clear();
      render();
    }catch(e){if(!active||epoch!==generation)return;root.replaceChildren(el('article',{role:'alert',class:'pt-loading'},text('h2','Не удалось открыть тренировку'),text('p',e.message||'Ошибка загрузки'),button('Повторить',open,{class:'primary'}),deps.onBack?button('Назад',()=>{close();deps.onBack()}):null))}
  }
  return {open,close,isOpen:()=>active}
}
