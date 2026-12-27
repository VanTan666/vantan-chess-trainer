"""Offline review UX regression, desktop and touch mobile.

CI:
  python -m pip install playwright==1.62.0
  python -m playwright install --with-deps chromium
  python review-ux.test.py

Uses the actual index.html/archive.json and embedded Stockfish. Route interception
provides both files; every external HTTP request is aborted (including cloud
progress/public-data proxy), with ephemeral browser contexts and fixture PGN.
"""
import json
import os
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent
ORIGIN = "http://localhost:17864"
PGN = """[Event "Offline review UX fixture"]
[Site "Local"]
[Date "2026.12.27"]
[Round "1"]
[White "Fixture White"]
[Black "Fixture Black"]
[Result "*"]

1. f3 h6 2. g4 a6 3. h3 *
"""
def check_viewport(page):
    dimensions = page.evaluate("()=>[document.documentElement.scrollWidth,innerWidth]")
    assert dimensions[0] <= dimensions[1] + 1, dimensions

def board_position(page):
    return page.evaluate("()=>cg.getFen().split(' ')[0]")

def current(page):
    return page.evaluate("()=>j")

def turn_tabs(page, ply, preview=False):
    for tab in ("#statsTab", "#movesTab"):
        page.locator(tab).click()
        assert current(page)==ply
        expect(page.locator("#rvCount")).to_have_text(f"{'До ' if preview else ''}{ply} / 5")
    expect(page.locator(f'#rvBody [data-ply="{ply}"]')).to_have_class("on")

def click_best(page, ply, require_alternative=True):
    row=page.evaluate("""(ply)=>{
      const r=report.list[ply-1],raw=report.extra[r.h][0][1],c=new Chess(r.m.before);
      const m=c.move(raw);
      return {raw,played:r.m.lan,before:r.m.before.split(' ')[0],after:r.m.after.split(' ')[0],from:m.from,to:m.to,score:scoreText(report.extra[r.h][0][0]*(r.white?1:-1)),white:r.white};
    }""",ply)
    if require_alternative: assert row["raw"] != row["played"],row
    page.evaluate("(p)=>reviewStep(p,true)",ply)
    assert board_position(page)==row["after"],(ply,board_position(page),row)
    best=page.locator("#rvBest")
    expect(best).to_be_visible(timeout=5000)
    expect(best).to_be_enabled()
    best.click()
    assert current(page)==ply, "Best preview changed selected game ply"
    assert board_position(page)==row["before"], (ply,board_position(page),row)
    assert page.evaluate("""({from,to})=>cg.state.drawable.shapes.some(s=>s.orig===from&&s.dest===to)""",row), "Wrong pre-move PV arrow"
    expect(page.locator("#rvCount")).to_have_text(f"До {ply} / 5")
    expect(page.locator("#pvReport .pvLabel")).to_have_text("Варианты до хода · ходят "+("белые" if row["white"] else "чёрные"))
    expect(page.locator("#pvReport div b").first).to_have_text(row["score"])
    expect(page.locator("#rvBest")).to_have_attribute("aria-pressed","true")
    turn_tabs(page,ply,preview=True)
    assert board_position(page)==row["before"],"Switching tabs lost preview"
    page.locator("#rvBest").click()
    assert current(page)==ply
    assert board_position(page)==row["after"],"Return did not restore actual position"
    expect(page.locator("#rvCount")).to_have_text(f"{ply} / 5")
    expect(page.locator("#rvBest")).to_have_attribute("aria-pressed","false")
    expect(page.locator("#pvReport .pvLabel")).to_have_text("Варианты после хода · ходят "+("чёрные" if row["white"] else "белые"))

def case(browser,mobile):
    ctx=browser.new_context(viewport={"width":390,"height":844} if mobile else {"width":1280,"height":960},
        is_mobile=mobile,has_touch=mobile,reduced_motion="reduce",service_workers="block")
    errors=[];blocked=[];requests=[]
    def intercept(route):
        u=urlparse(route.request.url)
        requests.append(route.request.url)
        if u.scheme in ("http","https") and u.netloc==urlparse(ORIGIN).netloc:
            f=u.path.lstrip("/") or "index.html"
            if f in ("index.html","archive.json"):
                return route.fulfill(status=200,content_type="text/html; charset=utf-8" if f.endswith(".html") else "application/json",
                    body=(ROOT/f).read_bytes())
            return route.fulfill(status=404,body="")
        blocked.append(route.request.url)
        return route.abort()
    ctx.route("**/*",intercept)
    ctx.add_init_script("""if(!localStorage.getItem('profiles3.guest.names')){
        localStorage.setItem('profiles3.guest.names',JSON.stringify(['vantanww']));
        localStorage.setItem('profiles3.guest.active','vantanww');
        localStorage.setItem('vantan135',JSON.stringify({'0':1}));
        localStorage.setItem('profiles3.guest.vantanww.personalTraining.v1',JSON.stringify({sentinel:1}));
    }""")
    page=ctx.new_page();page.on("pageerror",lambda e: errors.append(str(e)))
    mode="mobile" if mobile else "desktop"
    try:
        page.goto(ORIGIN+"/index.html",wait_until="domcontentloaded",timeout=30000)
        nav=page.locator("#nav")
        expect(nav.get_by_role("button",name="Обзор",exact=True)).to_be_visible(timeout=15000)
        assert nav.get_by_role("button").all_inner_texts()==["Обзор","Задачи","Партии","Ответы","Анализ"],nav.inner_text()
        assert page.locator('a[href="mailto:cubetimeevery@gmail.com"]').count()==1
        assert page.locator("#pt-view").count()==0
        check_viewport(page)
        nav.get_by_role("button",name="Анализ",exact=True).click()
        page.locator("#sourceGame").fill(PGN);page.locator("#runSingle").click()
        expect(page.locator("#fullReport")).to_be_visible(timeout=15000)
        # Import preview has no engine result. Force review rendering without a cached
        # analysis to exercise the actual no-PV guard, not a fictional engine fixture.
        page.evaluate("()=>game(-1,1,false,true)")
        expect(page.locator("#rvCount")).to_have_text("1 / 5")
        assert page.evaluate("()=>!report.extra")
        assert page.evaluate("()=>!bestForReview(report.list[0])")
        page.evaluate("()=>showBetter()")
        assert current(page)==1
        assert page.evaluate("()=>!reviewBetter")
        # Return to the genuine preview and run inline Stockfish; no mock PV.
        page.evaluate("()=>previewGame(single)")
        page.locator("#reportDepth").select_option("100000")
        page.locator("#fullReport").click()
        expect(page.locator("#rvCount")).to_have_text("5 / 5",timeout=90000)
        assert page.evaluate("()=>report.extra.length===6 && report.extra[0][0][3]===100000")
        check_viewport(page)
        # Choose a mistake from each side by actual pre-move result, not a guessed SAN.
        alternatives=page.evaluate("""()=>[0,1].map(side=>report.list.find(r=>r.h%2===side&&report.extra[r.h]?.[0]?.[1]&&report.extra[r.h][0][1]!==r.m.lan)?.h+1)""")
        assert all(alternatives),alternatives
        for ply in alternatives:
            page.locator("#movesTab").click();page.locator(f'#rvBody [data-ply="{ply}"]').click()
            assert current(page)==ply
            turn_tabs(page,ply)
            page.locator("#statsTab").click();page.locator("#watch").click()
            assert current(page)==ply,"Return to moves from summary changed selected ply"
            click_best(page,ply)
            check_viewport(page)
        # Boundary: initial position and final ply, no off-by-one or out-of-range.
        page.evaluate("()=>reviewStep(0,true)")
        expect(page.locator("#rvCount")).to_have_text("0 / 5")
        page.evaluate("()=>showBetter()")
        assert current(page)==0 and not page.evaluate("()=>reviewBetter")
        page.locator("#statsTab").click();page.locator("#watch").click()
        assert current(page)==0
        expect(page.locator("#movesTab")).to_have_attribute("aria-pressed","true")
        page.evaluate("()=>reviewStep(5,true)")
        expect(page.locator("#rvCount")).to_have_text("5 / 5")
        page.locator("#statsTab").click();page.locator("#movesTab").click()
        assert current(page)==5
        expect(page.locator("#rvNext")).to_be_disabled()
        assert page.evaluate("()=>!!bestForReview(report.list[4])")
        click_best(page,5,require_alternative=False)
        check_viewport(page)
        assert page.evaluate("()=>JSON.parse(localStorage['profiles3.guest.vantanww.vantan135'])['0']")==1
        assert page.evaluate("()=>JSON.parse(localStorage['profiles3.guest.vantanww.personalTraining.v1']).sentinel")==1
        assert not any(any(s in u for s in ("visitor-stats","/counter","/personal-trainer","/personal-analysis","/personal-exercises")) for u in requests),requests
        assert not errors,errors
        print(f"PASS {mode}: actual Stockfish pre-move PV, both colors, no-result, tabs/preview/return, final ply, preserved progress, no removed modules; {len(blocked)} external requests blocked",flush=True)
    finally:
        ctx.close()

if __name__=="__main__":
    with sync_playwright() as p:
        args={"headless":True,"args":["--no-sandbox","--disable-dev-shm-usage"]}
        if os.getenv("CHROMIUM_EXECUTABLE"):args["executable_path"]=os.environ["CHROMIUM_EXECUTABLE"]
        browser=p.chromium.launch(**args)
        try:
            case(browser,False);case(browser,True)
        finally:browser.close()
