from replies2 import solve
import json,datetime,io,os,time,threading,subprocess,re,traceback
import chess.pgn,chess.engine
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
os.chdir(Path(__file__).resolve().parent)
db=Path('archive.json')
data=json.loads(db.read_text())["items"]
urls={g['url'] for g in json.JSONDecoder().raw_decode(Path('index.html').read_text().split('const [G,P]=')[1])[0][0]}|{d[0]['url'] for d in data}
tz=datetime.timezone(datetime.timedelta(hours=3))
status=dict(busy=False,checked='',error=False)
lock=threading.Lock()
def fetch(s):
 return json.loads(subprocess.check_output(['/usr/bin/curl','-fsS','--max-time','22','--retry','1','-A','VantanChessReview/1.0 (Chess.com user vantanww)','https://api.chess.com/pub/player/vantanww/games/'+s]))
def analyze(g,i):
 p=chess.pgn.read_game(io.StringIO(g['pgn']))
 w=g['white']['username'].lower()=='vantanww'
 a,b=(g['white'],g['black']) if w else (g['black'],g['white'])
 assert a['username'].lower()=='vantanww' and re.fullmatch('[A-Za-z0-9_-]+',b['username'])
 B=p.board();M=[];t,inc=map(int,(g['time_control']+'+0').split('+')[:2]);P=[];errors=[];Q=[]
 e=chess.engine.SimpleEngine.popen_uci('/usr/games/stockfish')
 def score(B,n=8500):
  if B.is_game_over():return (-10000 if B.is_checkmate() else 0)*(1 if B.turn==w else -1),''
  z=e.analyse(B,chess.engine.Limit(nodes=n));return z['score'].pov(w).score(mate_score=10000),B.san(z['pv'][0])
 try:
  for node in p.mainline():
   m=node.move;c=node.clock() if B.turn==w else None
   M.append([B.board_fen(),B.san(m),m.uci(),max(0,round(t+inc-c,1)) if c!=None else None,c,*score(B)])
   if c!=None:t=c
   B.push(m)
  M.append([B.board_fen(),None,None,None,None,*score(B)])
  B=p.board()
  for j,m in enumerate(p.mainline_moves()):
   x,y=M[j][5],M[j+1][5]
   if B.turn==w:
    if x>=-150 and y<=150 and x-y>=250:errors.append(j)
    if j>=4 and B.legal_moves.count()>1 and x>=-140 and (x-y>100 or x>=9997 or y<=-9998 or B.is_check() or B.is_capture(m) or B.gives_check(m)):
     Q.append((int(x>=9997)*1000+min(900,x-y)+int(B.is_check())*80,j,B.copy(),m))
   B.push(m)
  for _,j,B,m in sorted(Q,reverse=True):
   if len(P)>=4:break
   if any(abs(r[1]-j)<5 for r in P):continue
   z=e.analyse(B,chess.engine.Limit(nodes=28000),multipv=2)
   if len(z)<2:continue
   x,y=[u['score'].pov(w).score(mate_score=10000) for u in z]
   if x< -110 or x-y<140 or y>380 and x<9997:continue
   z=e.analyse(B,chess.engine.Limit(nodes=175000),multipv=2)
   x,y=[u['score'].pov(w).score(mate_score=10000) for u in z]
   if x< -110 or x-y<150 or y>380 and x<9997:continue
   pv=z[0]['pv'];u=pv[0];miss=u!=m
   mate=x>=9997;count=(10000-x)*2-1 if mate else 1
   if len(pv)<count:continue
   theme=('Мат в один' if count==1 else 'Мат в несколько ходов') if mate else 'Защита короля' if B.is_check() or M[j+1][5]<=-9997 else 'Шах с темпом' if B.gives_check(u) else 'Эндшпиль' if len(B.piece_map())<=10 else 'Выбор взятия' if B.is_capture(u) else 'Активная защита'
   d=3 if count>3 or theme=='Эндшпиль' else 1 if x==9999 or (B.is_capture(u) and not B.is_attacked_by(not w,u.to_square)) else 2
   C=B.copy();S=[];ev=[]
   for v in pv[:count]:
    legal={r.uci():C.san(r) for r in C.legal_moves}
    S.append([C.board_fen(),v.uci(),C.san(v),list(legal),legal]);C.push(v);ev.append(score(C,120000)[0])
   if mate and not C.is_checkmate():continue
   S.append([C.board_fen()]);D=B.copy();D.push(m)
   actual=score(D,120000)[0] if miss else ev[0]
   if miss and actual>=ev[0]:continue
   hint='Посмотри, куда может пойти фигура с '+chess.square_name(u.from_square)+'.'
   why='Вариант Stockfish — '+B.variation_san(pv[:max(count,4)])+'. '
   if miss and not D.is_game_over():
    ans=e.analyse(D,chess.engine.Limit(nodes=60000))['pv']
    why+='После '+B.san(m)+' возможен ответ '+D.variation_san(ans[:3])+'.'
   elif not miss:why+='В партии ты нашёл этот ход.'
   P.append([i,j,theme,hint,why,S,theme,d,miss,[actual,ev]])
 finally:e.quit()
 return [dict(i=i,w=w,tc=g['time_control'],kind=g['time_class'],name=b['username'],rating=a['rating'],opp=b['rating'],res=a['result'],other=b['result'],url=g['url'],date=str(datetime.datetime.fromtimestamp(g['end_time'],tz))[:16],moves=M,errors=errors,r=1 if a['result']=='win' else -1 if b['result']=='win' else 0),P]
def sync():
 try:
  months=[s[-7:] for s in fetch('archives')['archives'] if re.fullmatch(r'.*/\d{4}/\d{2}',s) and s[-7:]>= (max(r[0]['date'] for r in data)[:7].replace('-','/') if data else '2026/12')]
  for month in months:
   for g in sorted(fetch(month)['games'],key=lambda x:x['end_time']):
    if g['url'] in urls or not re.fullmatch(r'https://www.chess.com/game/live/\d+',g['url']) or not g['rated'] or (g['time_control']!='600' and g['time_class']!='blitz') or g['rules']!='chess' or 'pegasonik' in g['pgn'].lower():continue
    item=analyze(g,135+len(data))
    engine=chess.engine.SimpleEngine.popen_uci('/usr/games/stockfish')
    try:item.append(solve(item[0],engine))
    finally:engine.quit()
    data.append(item);urls.add(g['url'])
  status.update(checked=datetime.datetime.now(tz).strftime('%d.%m %H:%M'),error=False)
 except Exception:
  traceback.print_exc();status.update(error=True)
 finally:status.update(busy=False)

count=len(data)
sync()
if status['error']:raise RuntimeError('Archive sync failed')
if count!=len(data):
 db.write_text(json.dumps(dict(version=json.loads(db.read_text()).get('version'),items=data,checked=status['checked']),ensure_ascii=False))
