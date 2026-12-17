import json,chess,chess.engine,concurrent.futures,sys,shutil
def solve(g,e):
 out=[];B=chess.Board()
 for j,m in enumerate(g['moves'][:-2]):
  B.push_uci(m[2])
  if j not in g['errors'] or B.turn==g['w'] or len(out)>=3 or B.legal_moves.count()<2 or j<4:continue
  z=e.analyse(B,chess.engine.Limit(nodes=125000),multipv=2)
  if len(z)<2:continue
  x,y=[r['score'].relative.score(mate_score=10000) for r in z]
  if x<0 or x-y<155 or (y>=9990):continue
  pv=z[0]['pv'];u=pv[0];tag='Мат' if x>=9997 else 'Шах с темпом' if B.gives_check(u) else 'Взятие' if B.is_capture(u) else 'Тихий ход'
  out.append(dict(id='r'+g['url'].split('/')[-1]+'-'+str(j),source='Ответ соперника',theme=tag,level=1 if x==9999 or B.is_capture(u) and not B.is_attacked_by(g['w'],u.to_square) else 2 if B.gives_check(u) or B.is_capture(u) else 3,fen=B.fen(),before=before_fen(g,j),last=m[2],moves=[u.uci()],url=g['url'],name=g['name'],played=g['moves'][j+1][1],line=B.variation_san(pv[:5]),score=x,ply=j+1))
 return out
def before_fen(g,j):
 b=chess.Board()
 for m in g['moves'][:j]:b.push_uci(m[2])
 return b.fen()
