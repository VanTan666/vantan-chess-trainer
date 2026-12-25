"""Fail closed before committing or publishing the public Chess.com game analysis.

This file is NOT personal practice progress: only the signed-off public game
baseline, public game URLs, numerical Stockfish aggregates and validated chess
positions may be included. The browser-only attempt history and profile keys
must never be added here or read by the Actions workflow.
"""
import json, math, re, sys
from pathlib import Path
import chess
from personal_analysis import BASELINE, SOURCE, consumed_urls, URL_RE, PLAYER, ENGINE_VERSION

BATCH_KEYS=set('id gameUrls games fromEndTime toEndTime fromDate toDate rating ownMoves acpl blunders blundersPer100 winningPositionsGames winningConverted conversionPercent wins draws comparedToBaseline'.split())
EXERCISE_KEYS=set('id originalId kind player ply fen acceptedMoves bestMove playedMove bestSan playedSan explanation category theme difficulty sourceUrl link sourcePly moveNumber engine evaluationBeforeCp evaluationAfterCp evaluationAfterPlayedCp validationNodes bestPv bestPvSan playedReplyPv playedReplyPvSan'.split())
NUMERIC_KEYS=BATCH_KEYS-set('id gameUrls fromDate toDate comparedToBaseline'.split())
TOP_KEYS=set('schemaVersion baseline source cursor latestRapid batches pending exercises'.split())
ISO=re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00\Z')
UCI=re.compile(r'[a-h][1-8][a-h][1-8][qrbn]?\Z')

def require(ok,message):
    if not ok: raise ValueError(message)
def number(x):return x is None or type(x) in (int,float) and math.isfinite(x)
def url(x):return isinstance(x,str) and bool(URL_RE.fullmatch(x))
def limited_text(x,maxlen):return isinstance(x,str) and 0<len(x)<=maxlen and not re.search(r'https?://|Bearer\s|#join=|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}',x,re.I)
def legal_pv(board,vs,sans):
    require(isinstance(vs,list) and isinstance(sans,list) and len(vs)==len(sans)<=8,'invalid PV schema')
    b=board.copy()
    for u,san in zip(vs,sans):
        require(isinstance(u,str) and bool(UCI.fullmatch(u)),'invalid PV move')
        m=chess.Move.from_uci(u);require(m in b.legal_moves and b.san(m)==san,'invalid PV legality');b.push(m)
def validate(s):
    require(isinstance(s,dict) and set(s)==TOP_KEYS,'unknown public state fields')
    require(s['baseline']==BASELINE and s['source']==SOURCE,'baseline or public source mismatch')
    require(type(s['pending']) is int and s['pending']>=0,'invalid pending count')
    require(set(s['cursor'])=={'endTime','urlsAtEndTime'},'unexpected cursor fields')
    latest=s['latestRapid'];require(set(latest)=={'rating','endTime','sourceUrl'} and number(latest['rating']) and type(latest['endTime']) is int and url(latest['sourceUrl']),'invalid public latest game')
    known=consumed_urls(s)
    for b in s['batches']:
        require(set(b)==BATCH_KEYS,'unexpected public batch fields')
        require(all(number(b[k]) for k in NUMERIC_KEYS),'invalid public numerical aggregate')
        require(all(isinstance(b[k],str) and ISO.fullmatch(b[k]) for k in ('fromDate','toDate')),'invalid public range')
        require(set(b['comparedToBaseline'])=={'rating','acpl','blundersPer100','conversionPercentagePoints'} and all(number(v) for v in b['comparedToBaseline'].values()),'invalid comparison fields')
    for e in s['exercises']:
        require(set(e)==EXERCISE_KEYS,'unexpected exercise fields')
        require(url(e['sourceUrl']) and e['sourceUrl'] in known and e['link']==e['sourceUrl'],'exercise source must be from analyzed public batch')
        gid=URL_RE.fullmatch(e['sourceUrl'])[1];ply=e['ply']
        require(type(ply) is int and ply>0 and e['id']==f'personal-{gid}-{ply-1}' and e['originalId']==f'p{gid}-{ply-1}' and e['sourcePly']==ply,'invalid public exercise ID')
        require(e['player']==PLAYER and e['kind']=='personal' and e['engine']==ENGINE_VERSION,'invalid exercise source')
        require(all(limited_text(e[k],200) for k in ('category','theme','bestSan','playedSan')) and limited_text(e['explanation'],4000),'invalid public coaching text')
        require(all(number(e[k]) for k in ('difficulty','moveNumber','evaluationBeforeCp','evaluationAfterCp','evaluationAfterPlayedCp','validationNodes')),'invalid public exercise numbers')
        board=chess.Board(e['fen']);require(board.is_valid(),'invalid public FEN');legal={m.uci():m for m in board.legal_moves}
        require(isinstance(e['acceptedMoves'],list) and e['acceptedMoves'] and set(e['acceptedMoves']).issubset(legal) and e['bestMove'] in e['acceptedMoves'] and e['playedMove'] in legal and e['playedMove'] not in e['acceptedMoves'],'invalid exercise answer')
        require(board.san(legal[e['bestMove']])==e['bestSan'] and board.san(legal[e['playedMove']])==e['playedSan'],'invalid public SAN')
        legal_pv(board,e['bestPv'],e['bestPvSan']);board.push(legal[e['playedMove']]);legal_pv(board,e['playedReplyPv'],e['playedReplyPvSan'])
    return len(s['batches']),len(s['exercises'])
if __name__=='__main__':
    path=Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).with_name('personal-analysis.json')
    batches,positions=validate(json.loads(path.read_text()))
    print(f'Public Chess.com-only schema verified: {batches} batches, {positions} generated positions; no practice-history/profile-key fields.')
