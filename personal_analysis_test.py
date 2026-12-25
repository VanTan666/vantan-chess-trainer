import copy,json,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
import personal_analysis as pa
def game(n,t=None,**extra):
    g={"url":f"https://www.chess.com/game/live/{900000000000+n}","rated":True,"time_class":"rapid","rules":"chess",
       "end_time":pa.BASELINE_TIME+n if t is None else t,"pgn":"[White \"vantanww\"]\n[Black \"other\"]\n[Result \"1-0\"]\n\n1. e4 e5 1-0",
       "white":{"username":"vantanww","rating":812+n},"black":{"username":"Other","rating":800}}
    g.update(extra);return g
def fake_api(games,other=None):
    urls=[pa.API+"/2026/12"]
    if other is not None:urls.append(pa.API+"/2027/01")
    out={pa.API+"/archives":{"archives":urls},urls[0]:{"games":games}}
    if other is not None:out[urls[1]]={"games":other}
    return out.__getitem__
def analyzer(g):
    return {"url":g["url"],"endTime":g["end_time"],"rating":g["white"]["rating"],"won":True,"draw":False,
            "moves":[{"ply":21,"pre":300,"post":100,"loss":200},{"ply":23,"pre":200,"post":150,"loss":50}]}
class TestPersonal(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/"state.json"
    def run_batch(self,games,**k):
        return pa.run(self.path,fetch=fake_api(games),analyzer=analyzer,**k)
    def test_strict_groups_pending_and_idempotent(self):
        a=[game(i+1) for i in range(49)]
        s=self.run_batch(a);self.assertEqual((s["pending"],len(s["batches"])),(49,0))
        a.append(game(50));s=self.run_batch(a)
        self.assertEqual((s["pending"],len(s["batches"])),(0,1))
        self.assertEqual(s["batches"][0]["ownMoves"],100)
        self.assertEqual(s["batches"][0]["acpl"],125.0)
        self.assertEqual(s["batches"][0]["blundersPer100"],50.0)
        self.assertEqual(s["batches"][0]["conversionPercent"],100.0)
        saved=self.path.read_bytes();self.run_batch(a)
        self.assertEqual(saved,self.path.read_bytes())
        a.extend(game(i) for i in range(51,123))
        s=self.run_batch(a)
        self.assertEqual((s["pending"],len(s["batches"])),(22,2))
    def test_equal_timestamp_including_baseline_and_late_backfill(self):
        games=[game(i+1,t=pa.BASELINE_TIME) for i in range(51)]
        base=game(0,t=pa.BASELINE_TIME,url=pa.BASELINE_URL)
        games.append(base);s=self.run_batch(games)
        self.assertEqual(s["pending"],1)
        self.assertNotIn(pa.BASELINE_URL,s["batches"][0]["gameUrls"])
        self.assertEqual(s["batches"][0]["gameUrls"],[g["url"] for g in games[:50]])
        # Another same-time game with lower ID appears after existing cursor: must not be skipped.
        games.append(game(0,t=pa.BASELINE_TIME))
        games.extend(game(i,t=pa.BASELINE_TIME+10) for i in range(52,100))
        s=self.run_batch(games)
        self.assertEqual(len(s["batches"]),2);self.assertEqual(s["pending"],0)
        self.assertIn(games[51+1]["url"],s["batches"][1]["gameUrls"])
        self.assertEqual(len(pa.consumed_urls(s)),100)
    def test_filter_and_duplicate(self):
        eligible=game(1); same=copy.deepcopy(eligible)
        others=[game(2,rated=False),game(3,time_class="blitz"),game(4,rules="chess960"),
                game(5,black={"username":"Pegasonik"}),game(6,t=pa.BASELINE_TIME-1)]
        got=pa.read_public_games(fake_api([eligible]+others,[same]))
        self.assertEqual(got,[eligible])
    def test_conflicting_duplicate_or_incomplete_pgn_aborts_without_write(self):
        a=game(1);b=copy.deepcopy(a);b["pgn"]="different"
        with self.assertRaises(ValueError):pa.read_public_games(fake_api([a],[b]))
        with self.assertRaises(ValueError):self.run_batch([game(1,pgn="")])
        self.assertFalse(self.path.exists())
    def test_no_partial_on_api_or_engine_failure(self):
        self.run_batch([game(1)]);prev=self.path.read_bytes()
        def missing(url):
            if url.endswith("/archives"):return {"archives":[pa.API+"/2026/12",pa.API+"/2027/01"]}
            if url.endswith("/2026/12"):return {"games":[game(i) for i in range(1,51)]}
            raise OSError("transient error")
        with self.assertRaises(OSError):pa.run(self.path,fetch=missing,analyzer=analyzer)
        self.assertEqual(prev,self.path.read_bytes())
        def bad(g):
            if g["url"]==game(25)["url"]:raise RuntimeError("engine failed")
            return analyzer(g)
        with self.assertRaises(RuntimeError):pa.run(self.path,fetch=fake_api([game(i) for i in range(1,51)]),analyzer=bad)
        self.assertEqual(prev,self.path.read_bytes())
    def test_multiple_batch_and_check_only(self):
        arr=[game(i) for i in range(1,106)]
        p=pa.run(self.path,fetch=fake_api(arr),check_only=True)
        self.assertEqual(p,{"pending":105,"plannedBatches":2});self.assertFalse(self.path.exists())
        s=self.run_batch(arr,max_batches=2)
        self.assertEqual((len(s["batches"]),s["pending"]),(2,5))
    def test_no_winning_opportunity_is_null(self):
        rs=[dict(url=game(i)["url"],endTime=1,rating=900,won=False,draw=False,moves=[dict(ply=21,pre=100,loss=0)]) for i in range(50)]
        m=pa.metrics(rs)
        self.assertIsNone(m["conversionPercent"]);self.assertIsNone(m["comparedToBaseline"]["conversionPercentagePoints"])
    def test_latest_rapid_observed_before_batch_and_idempotent(self):
        arr=[game(1),game(2)]
        s=self.run_batch(arr)
        self.assertEqual(s["latestRapid"],{"rating":814,"endTime":pa.BASELINE_TIME+2,"sourceUrl":game(2)["url"]})
        self.assertFalse(s["batches"])
        body=self.path.read_bytes();self.run_batch(arr)
        self.assertEqual(body,self.path.read_bytes())
        x=game(3);x["white"].pop("rating")
        s=self.run_batch(arr+[x])
        self.assertEqual(s["latestRapid"]["sourceUrl"],x["url"]);self.assertIsNone(s["latestRapid"]["rating"])
        # Temporary API backfill/omission does not regress the last actually observed latest game.
        s=self.run_batch(arr);self.assertEqual(s["latestRapid"]["sourceUrl"],x["url"])
    def test_baseline_latest_default(self):
        s=self.run_batch([]);self.assertEqual(s["latestRapid"],pa.baseline_latest())
    def test_state_guard_baseline_and_batch_hash(self):
        s=self.run_batch([game(i) for i in range(1,51)]);s["batches"][0]["id"]="bad"
        with self.assertRaises(ValueError):pa.consumed_urls(s)
        s=pa.initial_state();s["baseline"]["rating"]=0
        with self.assertRaises(ValueError):pa.consumed_urls(s)
if __name__=="__main__":unittest.main()
