#!/usr/bin/env python3
"""Public Chess.com rapid progress: fixed 50-game blocks, Stockfish 17.1."""
import argparse
import concurrent.futures as cf
import datetime as dt
import hashlib
import io
import json
import os
from pathlib import Path
import re
import statistics
import subprocess
import tempfile
import time
from urllib import request, error

PLAYER = "vantanww"
API = f"https://api.chess.com/pub/player/{PLAYER}/games"
URL_RE = re.compile(r"https://www\.chess\.com/game/live/([0-9]+)\Z")
MONTH_RE = re.compile(rf"{re.escape(API)}/(\d{{4}})/(0[1-9]|1[0-2])\Z")
BASELINE_TIME = 1798186933
BASELINE_URL = "https://www.chess.com/game/live/190739256484"
BASELINE_MONTH = "2026/12"
BASELINE_TIES = (BASELINE_URL,)
BATCH_SIZE = 50
NODES = 40000
ENGINE_VERSION = "Stockfish 17.1"
ENGINE_SHA = "38faa5883b03652f847a87ed168b1bfee81b361db9584dae59a51cb91e69d9d6"
DEB_SHA = "05a3fc698931f7b8c5faf8cdf3e2212e2bb971ce35d468085570d6f025e57ea1"
DEB_URL = "https://deb.debian.org/debian/pool/main/s/stockfish/stockfish_17-1_amd64.deb"
BASELINE = dict(rating=812,endTime=BASELINE_TIME,cutoffUrl=BASELINE_URL,excludedUrlsAtCutoff=list(BASELINE_TIES),
                games=100,ownMoves=3765,acpl=56.16,blunders=269,blundersPer100=7.14,
                winningPositionsGames=74,winningConverted=48,conversionPercent=64.86,
                referenceDate="2026-12-25",engine=ENGINE_VERSION,nodesPerPosition=NODES)
SOURCE = dict(player=PLAYER,mode="rated rapid standard; exclude Pegasonik",
              archive=f"{API}/archives",engine=ENGINE_VERSION,nodesPerPosition=NODES,
              hashMB=16,threadsPerGame=1,scoreClipCp=1000,mateMappingCp=1000,
              blunderThresholdCp=200,winOpportunityThresholdCp=300,winOpportunityMinPly=21,
              batchSize=BATCH_SIZE)
def initial_state():
    return dict(schemaVersion=1,baseline=dict(BASELINE),source=dict(SOURCE),cursor={"endTime":BASELINE_TIME,"urlsAtEndTime":list(BASELINE_TIES)},latestRapid=baseline_latest(),batches=[],pending=0,exercises=[])
def baseline_latest():
    return {"rating":BASELINE["rating"],"endTime":BASELINE_TIME,"sourceUrl":BASELINE_URL}
def observed_latest(previous,games):
    if not games:return previous
    g=games[-1]
    side=g["white"] if g["white"].get("username","").casefold()==PLAYER else g["black"]
    rating=side.get("rating")
    latest={"rating":rating if type(rating) is int else None,"endTime":g["end_time"],"sourceUrl":g["url"]}
    def key(x):return x["endTime"],int(URL_RE.fullmatch(x["sourceUrl"])[1])
    return latest if key(latest)>=key(previous) else previous
def now_iso(t):
    return dt.datetime.fromtimestamp(t,dt.timezone.utc).isoformat()
def sha(path):
    h=hashlib.sha256()
    with Path(path).open("rb") as f:
        for b in iter(lambda:f.read(1024*1024),b""):h.update(b)
    return h.hexdigest()
def verify_engine(path):
    path=Path(path).resolve()
    if not path.is_file() or sha(path)!=ENGINE_SHA:
        raise RuntimeError("Stockfish binary missing or SHA-256 does not match the baseline.")
    result=subprocess.run([str(path)],input="uci\nquit\n",text=True,capture_output=True,check=True,timeout=10)
    if f"id name {ENGINE_VERSION}" not in result.stdout.splitlines():
        raise RuntimeError("Unexpected engine version")
    return str(path)
def atomic_write(path,data):
    path=Path(path)
    path.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(prefix=path.name+".",suffix=".tmp",dir=path.parent)
    try:
        with os.fdopen(fd,"w",encoding="utf-8") as f:
            json.dump(data,f,ensure_ascii=False,indent=2,allow_nan=False);f.write("\n");f.flush();os.fsync(f.fileno())
        os.replace(tmp,path)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
def fetch_json(url):
    for attempt in range(4):
        try:
            q=request.Request(url,headers={"User-Agent":"VantanChessPersonalAnalysis/1.0 (Chess.com user vantanww)","Accept":"application/json"})
            with request.urlopen(q,timeout=30) as f:
                out=json.load(f)
            if not isinstance(out,dict):raise ValueError("Invalid response object")
            return out
        except error.HTTPError as ex:
            if ex.code not in (429,500,502,503,504) or attempt==3:raise
            retry=ex.headers.get("Retry-After","")
            delay=min(60,int(retry)) if retry.isdigit() else 2**attempt
        except (error.URLError,TimeoutError,ValueError):
            if attempt==3:raise
            delay=2**attempt
        time.sleep(delay)
    raise RuntimeError("Unreachable")
def game_key(g):
    return int(g["end_time"]),int(URL_RE.fullmatch(g["url"])[1])
def eligible(g):
    if g.get("rated") is not True or g.get("time_class")!="rapid" or g.get("rules")!="chess":return False
    if not isinstance(g.get("white"),dict) or not isinstance(g.get("black"),dict):
        raise ValueError("Invalid public archive game players")
    names=[g[side].get("username","").casefold() for side in ("white","black")]
    if "pegasonik" in names:return False
    if PLAYER not in names:raise ValueError("Archive game does not belong to selected profile")
    if not isinstance(g.get("end_time"),int) or not URL_RE.fullmatch(g.get("url","")):
        raise ValueError("Invalid eligible game identity")
    t=g["end_time"]
    if t<BASELINE_TIME or (t==BASELINE_TIME and g["url"] in BASELINE_TIES):return False
    if not isinstance(g.get("pgn"),str) or not g["pgn"].strip():
        raise ValueError(f"Eligible completed game missing PGN: {g['url']}")
    return True
def read_public_games(fetch=fetch_json):
    """Rescan every archived month at/after baseline. Dedup by URL, not timestamp.
    A late API backfill after baseline remains discoverable even if earlier than a prior batch.
    Any failed relevant month aborts the scan instead of silently consuming games.
    """
    archive=fetch(API+"/archives")
    urls=archive.get("archives")
    if not isinstance(urls,list):raise ValueError("Missing archive list")
    months={}
    for url in urls:
        if not isinstance(url,str) or not (m:=MONTH_RE.fullmatch(url)):
            raise ValueError("Unexpected archive URL")
        y,mn=m.groups();months[y+"/"+mn]=url
    if BASELINE_MONTH not in months:raise ValueError("Baseline month absent; cannot scan reliably")
    found={}
    for month,url in sorted(months.items()):
        if month<BASELINE_MONTH:continue
        data=fetch(url);games=data.get("games")
        if not isinstance(games,list):raise ValueError("Missing games: "+month)
        for g in games:
            if not isinstance(g,dict):raise ValueError("Invalid game record")
            if eligible(g):
                prev=found.get(g["url"])
                if prev and (prev["end_time"]!=g["end_time"] or prev["pgn"]!=g["pgn"]):
                    raise ValueError("Conflicting duplicate public game")
                found[g["url"]]=g
    return sorted(found.values(),key=game_key)
def consumed_urls(state):
    if state.get("schemaVersion")!=1 or state.get("baseline")!=BASELINE or state.get("source")!=SOURCE:
        raise ValueError("Incorrect state schema / immutable baseline")
    seen=set()
    for b in state["batches"]:
        urls=b["gameUrls"]
        if len(urls)!=BATCH_SIZE or len(set(urls))!=BATCH_SIZE or any(not URL_RE.fullmatch(u) for u in urls) or seen.intersection(urls) or set(urls).intersection(BASELINE_TIES):
            raise ValueError("Corrupt batch identities")
        if b["id"]!=batch_id(urls):raise ValueError("Unexpected batch ID")
        seen.update(urls)
    cursor=state.get("cursor")
    if not isinstance(cursor,dict) or cursor.get("endTime")!=max([BASELINE_TIME]+[b["toEndTime"] for b in state["batches"]]):raise ValueError("Corrupt cursor")
    ties=cursor.get("urlsAtEndTime")
    if not isinstance(ties,list) or not ties or len(set(ties))!=len(ties) or not set(ties).issubset(seen.union(BASELINE_TIES)):raise ValueError("Corrupt cursor ties")
    if len({x["id"] for x in state["exercises"]}) != len(state["exercises"]):raise ValueError("Duplicate exercise IDs")
    return seen
def advance_cursor(cursor,results):
    end=max(cursor["endTime"],max(g["endTime"] for g in results))
    urls=set(cursor["urlsAtEndTime"]) if end==cursor["endTime"] else set()
    urls.update(g["url"] for g in results if g["endTime"]==end)
    return {"endTime":end,"urlsAtEndTime":sorted(urls)}
def batch_id(urls):
    return "rapid50-"+hashlib.sha256("\n".join(urls).encode()).hexdigest()[:20]
def cp(info,color):
    v=info["score"].pov(color)
    return max(-1000,min(1000,v.score(mate_score=1000))),v.mate() if v.is_mate() else None
def evaluate(engine,board,color):
    import chess.engine
    if board.is_game_over():
        o=board.outcome()
        return (0,None,[]) if not o or o.winner is None else ((1000,1,[]) if o.winner==color else (-1000,-1,[]))
    info=engine.analyse(board,chess.engine.Limit(nodes=NODES),info=chess.engine.INFO_SCORE|chess.engine.INFO_PV|chess.engine.INFO_BASIC)
    s,m=cp(info,color)
    return s,m,(info.get("pv") or [])[:8]
def open_engine(engine_path):
    import chess.engine
    e=chess.engine.SimpleEngine.popen_uci(engine_path)
    try:
        if e.id.get("name")!=ENGINE_VERSION:raise RuntimeError("Stockfish identity changed")
        e.configure({"Threads":1,"Hash":16})
        return e
    except Exception:
        e.quit();raise
def analyze_game(args):
    import chess
    import chess.pgn
    g,engine_path=args
    pg=chess.pgn.read_game(io.StringIO(g["pgn"]))
    if pg is None or pg.errors or pg.headers.get("Result") not in {"1-0","0-1","1/2-1/2"}:
        raise ValueError("Missing/invalid completed PGN: "+g["url"])
    color=pg.headers.get("White","").casefold()==PLAYER
    if pg.headers.get("White" if color else "Black","").casefold()!=PLAYER:
        raise ValueError("Mismatched PGN player")
    side=g["white" if color else "black"]
    if side.get("username","").casefold()!=PLAYER:raise ValueError("Mismatched archive/PGN colors")
    rating=side.get("rating")
    if not isinstance(rating,int):raise ValueError("Missing postgame rating")
    b=pg.board();moves=[]
    engine=open_engine(engine_path)
    try:
        for i,node in enumerate(pg.mainline(),1):
            m=node.move
            if b.turn==color:
                fen=b.fen();san=b.san(m)
                pre,mb,pv=evaluate(engine,b,color)
                b.push(m)
                post,ma,reply=evaluate(engine,b,color)
                moves.append(dict(ply=i,fen=fen,playedMove=m.uci(),playedSan=san,pre=pre,post=post,mateBefore=mb,mateAfter=ma,
                                  bestMove=pv[0].uci() if pv else None,loss=max(0,pre-post)))
            else:b.push(m)
    finally:engine.quit()
    result=pg.headers["Result"]
    return dict(url=g["url"],endTime=g["end_time"],rating=rating,moves=moves,
                won=result==("1-0" if color else "0-1"),draw=result=="1/2-1/2")
def material(board,color):
    import chess
    return sum((len(board.pieces(p,color))-len(board.pieces(p,not color)))*v for p,v in [(chess.PAWN,1),(chess.KNIGHT,3),(chess.BISHOP,3),(chess.ROOK,5),(chess.QUEEN,9)])
def san_moves(board,pv):
    q=board.copy();out=[]
    for move in pv:
        if move not in q.legal_moves:break
        out.append(q.san(move));q.push(move)
    return out
def refined_exercise(engine,g,m):
    """Separate 120k multipv validation, only publish actionable and unambiguous (within margin) tasks."""
    import chess
    import chess.engine
    b=chess.Board(m["fen"]);color=b.turn
    played=chess.Move.from_uci(m["playedMove"])
    if played not in b.legal_moves or b.legal_moves.count()<2:return None
    leading=engine.analyse(b,chess.engine.Limit(nodes=120000),multipv=min(4,b.legal_moves.count()))
    if not leading or not leading[0].get("pv"):return None
    best=leading[0]["pv"][0]
    def score(i):return i["score"].pov(color).score(mate_score=10000)
    top=score(leading[0]);mate=leading[0]["score"].pov(color).mate()
    if top< -150:return None
    accepted=[]
    for item in leading:
        if not item.get("pv"):continue
        # If best is a forced mate, accept any listed forced win mate within search.
        other_mate=item["score"].pov(color).mate()
        if (mate is not None and mate>0 and other_mate is not None and other_mate>0) or (mate is None and top-score(item)<=50):
            accepted.append(item["pv"][0].uci())
    if not accepted or played.uci() in accepted or best==played:return None
    if played in b.legal_moves:
        played_eval=engine.analyse(b,chess.engine.Limit(nodes=120000),root_moves=[played])
        ps=score(played_eval)
        if top-ps<150 or (mate is not None and mate>0 and (played_eval["score"].pov(color).mate() or 0)>0):return None
    # SAN variations use independent board clones; no original PGN/account info exported.
    pv=leading[0]["pv"][:8]
    pv_san=b.variation_san(pv[:6])
    after=b.copy();after.push(played)
    reply=[];reply_san=""
    if not after.is_game_over():
        ri=engine.analyse(after,chess.engine.Limit(nodes=120000))
        reply=(ri.get("pv") or [])[:6]
        if reply:reply_san=after.variation_san(reply)
    material_loss=0;q=after.copy()
    for r in reply[:2]:
        if r not in q.legal_moves:break
        q.push(r)
    material_loss=material(b,color)-material(q,color)
    if mate is not None and mate>0 and mate<=3:cat="Пропущенный мат"
    elif material_loss>=3:cat="Материальный зевок (фигура)"
    elif m["pre"]>=300 and m["post"]<=100:cat="Срыв реализации преимущества"
    elif b.is_check():cat="Угроза соперника"
    elif b.is_capture(best) or b.gives_check(best) or best.promotion:cat="Расчёт форсированного варианта"
    elif sum(len(b.pieces(p,x))*v for p,v in ((2,3),(3,3),(4,5),(5,9)) for x in (True,False))<=20:cat="Эндшпильная ошибка"
    else:cat="Угроза соперника"
    diff=1 if mate==1 else 2 if b.gives_check(best) or b.is_capture(best) else 3
    gid=URL_RE.fullmatch(g["url"])[1];idx=m["ply"]-1
    explanation=(f"Ты сыграл {b.san(played)}; сильнее {b.san(best)}. В исходном расчёте 40k оценка изменилась с {m['pre']/100:+.2f} до {m['post']/100:+.2f}. "
                 f"Проверенный вариант Stockfish 120k: {pv_san}.")
    if reply_san:explanation+=f" После хода из партии возможен ответ: {reply_san}."
    if len(accepted)>1:explanation+=" Есть несколько принятых ходов из проверенных вариантов."
    return dict(id=f"personal-{gid}-{idx}",originalId=f"p{gid}-{idx}",kind="personal",player=PLAYER,ply=m["ply"],fen=b.fen(),
                acceptedMoves=accepted,bestMove=best.uci(),playedMove=played.uci(),
                bestSan=b.san(best),playedSan=b.san(played),explanation=explanation,
                category=cat,theme=cat,difficulty=diff,sourceUrl=g["url"],link=g["url"],
                sourcePly=m["ply"],moveNumber=(m["ply"]+1)//2,engine=ENGINE_VERSION,
                evaluationBeforeCp=m["pre"],evaluationAfterCp=m["post"],evaluationAfterPlayedCp=m["post"],validationNodes=120000,
                bestPv=[z.uci() for z in pv],bestPvSan=san_moves(b,pv),playedReplyPv=[z.uci() for z in reply],playedReplyPvSan=san_moves(after,reply))
def make_exercises(results,engine_path):
    candidates=sorted([(m["loss"],g["url"],m["ply"],g,m) for g in results for m in g["moves"]
                       if m["loss"]>=200 and m["pre"]>=-150 and m["bestMove"] and m["bestMove"]!=m["playedMove"]],
                      key=lambda x:(-x[0],x[1],x[2]))
    out=[];counts={};attempts=0;engine=open_engine(engine_path)
    try:
        for _,url,_,g,m in candidates:
            if len(out)>=12 or attempts>=36:break
            if counts.get(url,0)>=2:continue
            attempts+=1
            r=refined_exercise(engine,g,m)
            if r:
                out.append(r);counts[url]=counts.get(url,0)+1
    finally:engine.quit()
    return out
def metrics(results):
    if len(results)!=BATCH_SIZE:raise ValueError("Batch must contain 50 games")
    moves=[m for g in results for m in g["moves"]]
    if not moves:raise ValueError("No analyzed own moves")
    opportunity=[g for g in results if any(m["pre"]>=300 and m["ply"]>=21 for m in g["moves"])]
    converted=sum(g["won"] for g in opportunity)
    blunders=sum(m["loss"]>=200 for m in moves)
    pct=round(100*converted/len(opportunity),2) if opportunity else None
    a=round(statistics.mean(m["loss"] for m in moves),2);b=round(100*blunders/len(moves),2)
    urls=[g["url"] for g in results]
    return dict(id=batch_id(urls),gameUrls=urls,games=BATCH_SIZE,fromEndTime=results[0]["endTime"],toEndTime=results[-1]["endTime"],
                fromDate=now_iso(results[0]["endTime"]),toDate=now_iso(results[-1]["endTime"]),rating=results[-1]["rating"],
                ownMoves=len(moves),acpl=a,blunders=blunders,blundersPer100=b,winningPositionsGames=len(opportunity),
                winningConverted=converted,conversionPercent=pct,wins=sum(g["won"] for g in results),draws=sum(g["draw"] for g in results),
                comparedToBaseline=dict(rating=results[-1]["rating"]-BASELINE["rating"],acpl=round(a-BASELINE["acpl"],2),
                    blundersPer100=round(b-BASELINE["blundersPer100"],2),conversionPercentagePoints=round(pct-BASELINE["conversionPercent"],2) if pct is not None else None))
def run(path,engine_path=None,workers=2,max_batches=1,fetch=fetch_json,analyzer=None,exercise_builder=None,check_only=False,install_engine_dir=None):
    path=Path(path);state=json.loads(path.read_text()) if path.exists() else initial_state()
    seen=consumed_urls(state)
    public=read_public_games(fetch)
    previous_latest=state.get("latestRapid",baseline_latest())
    current_latest=observed_latest(previous_latest,public)
    latest_changed=state.get("latestRapid")!=current_latest
    state["latestRapid"]=current_latest
    queue=[g for g in public if g["url"] not in seen]
    print(f"Pending new public rated rapid games: {len(queue)}")
    if check_only:return dict(pending=len(queue),plannedBatches=len(queue)//BATCH_SIZE)
    limit=min(max_batches,len(queue)//BATCH_SIZE)
    if limit and analyzer is None:
        if install_engine_dir is not None:
            dest=Path(install_engine_dir).resolve()
            candidate=dest/"usr/games/stockfish"
            if not candidate.is_file() or sha(candidate)!=ENGINE_SHA:
                installer=Path(__file__).with_name("personal_engine")/"install.sh"
                subprocess.run(["bash",str(installer),str(dest)],check=True,timeout=240)
            engine_path=candidate
        engine_path=verify_engine(engine_path or "")
    for _ in range(limit):
        group=queue[:BATCH_SIZE]
        if analyzer is not None:results=[analyzer(g) for g in group]
        else:
            with cf.ProcessPoolExecutor(max_workers=workers) as e:
                results=list(e.map(analyze_game,[(g,engine_path) for g in group]))
        if [r["url"] for r in results]!=[g["url"] for g in group]:raise ValueError("Analyzed game identities/order changed")
        aggregate=metrics(results)
        exercises=(exercise_builder(results) if exercise_builder else make_exercises(results,engine_path)) if (exercise_builder or analyzer is None) else []
        ids={x["id"] for x in state["exercises"]}
        exercises=[x for x in exercises if x["id"] not in ids]
        state["batches"].append(aggregate);state["exercises"].extend(exercises)
        state["cursor"]=advance_cursor(state["cursor"],results)
        queue=queue[BATCH_SIZE:]
        state["pending"]=len(queue)
        consumed_urls(state);atomic_write(path,state)
        print(f"Published {aggregate['id']}: 50 games, {len(exercises)} exercises")
    if not limit and (state["pending"]!=len(queue) or latest_changed):
        state["pending"]=len(queue);atomic_write(path,state)
    elif not path.exists():atomic_write(path,state)
    return state
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state",type=Path,default=Path(__file__).with_name("personal-analysis.json"))
    parser.add_argument("--stockfish",default=os.getenv("PERSONAL_STOCKFISH",""))
    parser.add_argument("--install-engine",type=Path,help="Install the pinned binary in this directory only when a full batch is ready")
    parser.add_argument("--workers",type=int,default=2)
    parser.add_argument("--max-batches",type=int,default=1)
    parser.add_argument("--check-only",action="store_true",help="Fetch and plan only; never analyze or write state")
    args=parser.parse_args()
    if args.workers<1 or args.max_batches<1:parser.error("workers and max-batches must be positive")
    run(args.state,args.stockfish,args.workers,args.max_batches,check_only=args.check_only,install_engine_dir=args.install_engine)
if __name__=="__main__":main()
