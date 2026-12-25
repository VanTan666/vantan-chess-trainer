"""Validate the static personal-exercises.json used by the browser trainer.

Run: python personal_exercises_test.py
Optional: python personal_exercises_test.py --archives ../a1-chess/stats/vantanww
Requires python-chess (already a dependency of refresh.py).

The bundled fixtures are exact public Chess.com API PGNs. Supplying an
archive directory (monthly JSON files) also cross-checks the bundled text.
No network, engine, or user account is needed.
"""
import argparse
from collections import Counter
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import chess
import chess.pgn


def parse_pgn(raw):
    game=chess.pgn.read_game(io.StringIO(raw))
    assert game is not None and not game.errors, game.errors if game else "PGN empty"
    return game


def replay_pv(board, uci, san):
    assert isinstance(uci, list) and isinstance(san, list) and len(uci)==len(san)
    position=board.copy()
    for u,s in zip(uci,san):
        move=chess.Move.from_uci(u)
        assert move in position.legal_moves, (u, position.fen())
        assert position.san(move)==s, (u,s,position.san(move))
        position.push(move)


def restore_archives(archive_dir):
    records={}
    for month in sorted(archive_dir.glob("20??-??.json")):
        for record in json.loads(month.read_text())["games"]:
            records[record["url"]]=record
    assert records, f"No archive games in {archive_dir}"
    return records


def validate(data, archives=None):
    assert data["schemaVersion"]==1
    items=data["exercises"]
    fixtures=data["sourceGames"]
    assert isinstance(items,list) and len(items)==40, len(items)
    assert len({x["id"] for x in items})==len(items)
    assert len({x["originalId"] for x in items})==len(items)
    assert len({x["fen"] for x in items})==len(items)
    assert set(fixtures)=={x["sourceUrl"] for x in items}
    parsed={}
    for url, fixture in fixtures.items():
        assert re.fullmatch(r"https://www\.chess\.com/game/live/\d+",url),url
        assert fixture["rated"] and fixture["timeClass"]=="rapid" and fixture["rules"]=="chess"
        assert fixture["timeControl"]=="600",fixture["timeControl"]
        assert fixture["pgnSha256"]==hashlib.sha256(fixture["pgn"].encode()).hexdigest()
        if archives is not None:
            row=archives[url]
            assert row["pgn"]==fixture["pgn"],url
            assert row["rated"] and row["time_class"]=="rapid" and row["rules"]=="chess"
            assert row["time_control"]==fixture["timeControl"]
        game=parse_pgn(fixture["pgn"])
        assert "vantanww" in [game.headers[k].casefold() for k in ("White","Black")],url
        color=chess.WHITE if game.headers["White"].casefold()=="vantanww" else chess.BLACK
        assert fixture["playerColor"]==("white" if color else "black")
        parsed[url]=(game,color)

    count_variants=0
    count_alternative_positions=0
    for p in items:
        url=p["sourceUrl"]
        gid=url.split("/")[-1]
        assert isinstance(p["ply"],int) and p["ply"]>=1
        assert p["id"]==f'personal-{gid}-{p["ply"]-1}'
        assert p["originalId"]==f'p{gid}-{p["ply"]-1}'
        assert p["kind"]=="personal" and p["player"]=="vantanww"
        game,player_color=parsed[url]
        moves=list(game.mainline_moves())
        assert p["ply"]<=len(moves),p["id"]
        b=game.board()
        for m in moves[:p["ply"]-1]:
            assert m in b.legal_moves
            b.push(m)
        assert b.turn==player_color
        assert p["sideToMove"]==("white" if b.turn else "black")
        assert p["fen"]==b.fen(),(p["id"],p["fen"],b.fen())
        assert p["moveNumber"]==b.fullmove_number
        assert p["playedMove"]==moves[p["ply"]-1].uci()
        played=chess.Move.from_uci(p["playedMove"])
        best=chess.Move.from_uci(p["bestMove"])
        assert played in b.legal_moves and best in b.legal_moves
        assert b.san(played)==p["playedSan"] and b.san(best)==p["bestSan"]
        assert played!=best and p["playedMove"] not in p["acceptedMoves"]
        assert p["bestMove"] in p["acceptedMoves"]
        assert len(set(p["acceptedMoves"]))==len(p["acceptedMoves"])
        for alternative in p["acceptedMoves"]:
            assert chess.Move.from_uci(alternative) in b.legal_moves, (p["id"],alternative)
        assert p["bestPv"][0]==p["bestMove"]
        replay_pv(b,p["bestPv"],p["bestPvSan"])
        after=b.copy()
        after.push(played)
        replay_pv(after,p["playedReplyPv"],p["playedReplyPvSan"])
        assert isinstance(p["difficulty"],int) and 1<=p["difficulty"]<=3
        assert p["category"]==p["theme"] and p["category"] in p["tags"]
        assert isinstance(p["explanation"],str) and len(p["explanation"])>20
        v=p["validation"]
        assert v["recommended_move_40k"]==p["bestMove"]
        assert v["initial_recommendation_within_50cp_or_forced_mate"]
        assert not v["played_is_within_50cp_or_forced_mate"]
        assert set(p["acceptedMoves"])==set(v["acceptable_moves_120k"])
        for candidate in v["leading_moves_120k"]:
            m=chess.Move.from_uci(candidate["uci"])
            assert m in b.legal_moves and b.san(m)==candidate["san"]
        original=p["sourceRecord"]
        adapter=p["sourceAdapter"]
        pairs={"source_url":"sourceUrl","ply":"ply","move_number":"moveNumber","fen":"fen",
               "played_uci":"playedMove","best_uci":"bestMove","played_san":"playedSan",
               "best_san":"bestSan","best_pv_uci":"bestPv","best_pv_san":"bestPvSan",
               "played_reply_pv_uci":"playedReplyPv","played_reply_pv_san":"playedReplyPvSan",
               "topic":"category","tags":"tags","difficulty":"difficulty","difficulty_label":"difficultyLabel",
               "explanation_ru":"explanation","validation_120k":"validation",
               "evaluation_before_cp":"evaluationBeforeCp","evaluation_after_played_cp":"evaluationAfterPlayedCp",
               "think_seconds":"thinkSeconds","mate_before":"mateBefore","mate_after_played":"mateAfterPlayed"}
        assert all(original[a]==p[b] for a,b in pairs.items()),p["id"]
        assert original["id"]==p["originalId"] and set(original["acceptable_first_moves_uci"])==set(p["acceptedMoves"])
        assert adapter["fen"]==p["fen"] and adapter["url"]==url and adapter["moves"]==[p["bestMove"]]
        assert set(adapter["acceptedMoves"])==set(p["acceptedMoves"])
        count_variants+=len(p["acceptedMoves"])
        count_alternative_positions+=len(p["acceptedMoves"])>1
    print(f"PASS: {len(items)} exercises from {len(fixtures)} source games; "
          f"{count_variants} accepted legal first moves, {count_alternative_positions} with alternatives; "
          f"FEN, played moves and all PV matched.")
    print("Archive cross-check:", "original published monthly files" if archives is not None else "bundled exact PGN fixtures")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file",type=Path,default=Path(__file__).with_name("personal-exercises.json"))
    parser.add_argument("--archives",type=Path)
    opt=parser.parse_args()
    validate(json.loads(opt.file.read_text()), restore_archives(opt.archives) if opt.archives else None)
