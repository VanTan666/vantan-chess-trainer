"""Offline Playwright smoke tests for the real index.html entry point.

Run with python-chess + playwright installed, with playwright's Chromium
(or set CHROMIUM_EXECUTABLE for a pre-installed Chromium).
All network requests outside the temporary localhost fixture are blocked.
Analytics is stubbed before its script runs. No live sync or counter is used.
"""
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from threading import Thread
from urllib.parse import urlparse
import json
import os
import re
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parent
DATA=json.loads((ROOT/'personal-exercises.json').read_text())
ANALYSIS=json.loads((ROOT/'personal-analysis.json').read_text())
STATIC=DATA['exercises']
BY_ID={e['id']:e for e in STATIC}
PROFILE='profiles3.guest.vantanww.'
KEY=PROFILE+'personalTraining.v1'
FIXTURE_AUTO={**STATIC[0], 'id':'personal-fixture-auto-0','sourceUrl':'https://www.chess.com/game/live/999999999999'}
AUTO_ID=FIXTURE_AUTO['id']
AUTO_ANALYSIS={**ANALYSIS,'exercises':[*ANALYSIS.get('exercises',[]),FIXTURE_AUTO]}
EXPECTED=len({*(e['id'] for e in STATIC),*(e['id'] for e in AUTO_ANALYSIS['exercises'])})

class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass

def launch(p):
    options={'headless':True,'args':['--no-sandbox','--disable-dev-shm-usage']}
    if os.getenv('CHROMIUM_EXECUTABLE'):options['executable_path']=os.environ['CHROMIUM_EXECUTABLE']
    return p.chromium.launch(**options)

def get_history(page):
    return page.evaluate("(key)=>JSON.parse(localStorage.getItem(key)||'{\"history\":[]}').history",KEY)

def active_exercise(page):
    expr=page.locator('#pt-view').get_attribute('data-exercise-id')
    if expr in BY_ID:return BY_ID[expr]
    if expr==AUTO_ID:return FIXTURE_AUTO
    # Stable fallback: source link identifies a game, task index gives exact exercise.
    m=re.search(r'Задача (\d+) из',page.locator('.pt-board-card').inner_text())
    assert m,expr
    index=int(m[1])-1
    assert index<len(STATIC),index
    return STATIC[index]

def coordinate_move(page,u):
    inp=page.get_by_role('textbox',name='Ход в координатной нотации')
    inp.fill(u); inp.press('Enter')

def board_move(page,exercise,u,mobile):
    board=page.locator('#pt-board cg-board')
    expect(board).to_be_visible()
    board.scroll_into_view_if_needed()
    box=board.bounding_box()
    assert box and box['width']>=240 and box['height']>=240,box
    assert abs(box['width']-box['height'])<=3,box
    white_to_move=exercise['fen'].split()[1]=='w'
    for s in (u[:2],u[2:4]):
        file=ord(s[0])-ord('a');rank=int(s[1])-1
        col,row=(file,7-rank) if white_to_move else (7-file,rank)
        x=box['x']+(col+.5)*box['width']/8
        y=box['y']+(row+.5)*box['height']/8
        if mobile:page.touchscreen.tap(x,y)
        else:page.mouse.click(x,y)
        page.wait_for_timeout(120)

def run_case(browser,base,mobile):
    viewport={'width':390,'height':844} if mobile else {'width':1280,'height':960}
    ctx=browser.new_context(viewport=viewport,is_mobile=mobile,has_touch=mobile,service_workers='block',reduced_motion='reduce')
    requests=[];errors=[];blocked=[];private=[]
    def intercept(route):
        u=urlparse(route.request.url)
        requests.append(route.request.url)
        if u.scheme in ('http','https') and u.netloc!=urlparse(base).netloc:
            blocked.append(route.request.url)
            if "authorization" in route.request.headers or "/v2/" in u.path or "counter" in route.request.url:private.append(route.request.url)
            return route.abort()
        if u.path.endswith('/visitor-stats.js'):
            return route.fulfill(status=200,content_type='application/javascript',body='/* no analytics in fixture */')
        if u.path.endswith('/personal-analysis.json'):
            return route.fulfill(status=200,content_type='application/json',body=json.dumps(AUTO_ANALYSIS,ensure_ascii=False))
        return route.continue_()
    ctx.route('**/*',intercept)
    ctx.add_init_script("""
    if (!localStorage.getItem('profiles3.guest.names')) {
      localStorage.setItem('profiles3.guest.names', JSON.stringify(['vantanww','fixturefriend']));
      localStorage.setItem('profiles3.guest.active','vantanww');
      localStorage.setItem('vantan135',JSON.stringify({'0':1}));
    }
    """)
    page=ctx.new_page()
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(base+'/index.html',wait_until='domcontentloaded',timeout=30000)
    nav=page.locator('#nav')
    expect(nav.get_by_role('button',name='План',exact=True)).to_be_visible(timeout=15000)
    nav.get_by_role('button',name='План',exact=True).click()
    expect(page.locator('#pt-view')).to_be_visible(timeout=20000)
    expect(page.locator('#pt-board cg-board')).to_be_visible(timeout=10000)
    expect(page.locator('#pt-all')).to_contain_text(str(EXPECTED))
    expect(page.locator('.pt-baseline')).to_contain_text('56,2')
    expect(page.locator('.pt-baseline')).to_contain_text('7,1')
    expect(page.locator('.pt-baseline')).to_contain_text('64,9')
    expect(page.locator('.pt-baseline')).to_contain_text('Следующие серии по '+str(ANALYSIS['source']['batchSize'])+' партий')
    expect(page.locator('.pt-task-list button')).to_have_count(10)
    assert 'nullnull' not in page.locator('#pt-view').inner_text()
    assert page.evaluate("(key)=>JSON.parse(localStorage.getItem(key)||'{}')['0']",PROFILE+'vantan135')==1
    ex=active_exercise(page)
    assert ex['id']==STATIC[0]['id'],ex['id']
    expect(page.locator('.pt-solution')).not_to_be_visible()
    coordinate_move(page,ex['playedMove'])
    expect(page.locator('.pt-feedback')).to_contain_text('Не лучший ход',timeout=5000)
    h=get_history(page)
    assert len(h)==1 and h[0]['exerciseId']==ex['id'] and not h[0]['correct'],h
    # Submit genuine accepted alternative via board, not only the engine's first move.
    alternative=next(m for m in ex['acceptedMoves'] if m!=ex['bestMove'])
    board_move(page,ex,alternative,mobile)
    expect(page.locator('.pt-feedback')).to_contain_text('Ход верный',timeout=6000)
    expect(page.locator('.pt-solution')).to_be_visible()
    expect(page.locator('.pt-solution')).to_contain_text(ex['playedSan'])
    expect(page.locator('.pt-solution')).to_contain_text(ex['bestSan'])
    expect(page.locator('.pt-solution a')).to_have_attribute('href',ex['sourceUrl'])
    # Wrong + correct exactly once per real action.
    h=get_history(page)
    assert len(h)==2 and h[1]['correct'] and h[1]['exerciseId']==ex['id'],h
    page.locator('[data-pt-next]').click()
    ex2=active_exercise(page);assert ex2['id']!=ex['id']
    page.locator('[data-pt-hint]').click()
    expect(page.locator('.pt-feedback')).to_contain_text('Подсказка')
    assert len(get_history(page))==3 and get_history(page)[-1]['hintUsed']
    page.locator('[data-pt-hint]').click()
    assert len(get_history(page))==3,'repeated hint counted twice'
    coordinate_move(page,ex2['bestMove'])
    expect(page.locator('.pt-feedback')).to_contain_text('Верный ход после подсказки')
    h=get_history(page)
    assert len(h)==4 and h[-1]['exerciseId']==ex2['id'],h
    page.locator('[data-pt-next]').click()
    ex3=active_exercise(page)
    page.locator('[data-pt-reveal]').click()
    expect(page.locator('.pt-feedback')).to_contain_text('Решение открыто')
    h=get_history(page)
    assert len(h)==5 and h[-1]['solutionShown'] and not h[-1]['correct'],h
    expect(page.locator('.pt-history')).to_contain_text('Решение')
    page.get_by_role('button',name='Повторить сейчас',exact=True).click()
    assert active_exercise(page)['id']==ex3['id']
    coordinate_move(page,ex3['bestMove'])
    expect(page.locator('.pt-feedback')).to_contain_text('Ход верный')
    assert len(get_history(page))==6
    page.reload(wait_until='domcontentloaded')
    nav.get_by_role('button',name='План',exact=True).click(timeout=15000)
    expect(page.locator('#pt-view')).to_be_visible(timeout=15000)
    assert len(get_history(page))==6 and page.locator('.pt-history').inner_text().count('Ошибка')>=1
    page.locator('#pt-all').click()
    expect(page.locator('.pt-task-list button')).to_have_count(EXPECTED)
    # Select the synthetic per-batch card through normal queue controls.
    page.locator('.pt-task-list button').last.click()
    assert active_exercise(page)['id']==AUTO_ID
    page.locator('[data-pt-reveal]').click()
    expect(page.locator('.pt-solution a')).to_have_attribute('href',FIXTURE_AUTO['sourceUrl'])
    expect(page.locator('.pt-solution')).to_be_visible()
    assert get_history(page)[-1]['exerciseId']==AUTO_ID
    # Existing tabs still reachable and no personal state shown on other profile.
    nav.get_by_role('button',name='Задачи',exact=True).click()
    expect(page.locator('#pt-view')).to_have_count(0)
    nav.get_by_role('button',name='Обзор',exact=True).click()
    expect(page.locator('#pt-view')).to_have_count(0)
    page.locator('#profileBtn').click()
    page.get_by_role('button',name='fixturefriend',exact=True).click()
    page.wait_for_load_state('domcontentloaded')
    expect(page.locator('#profileBtn')).to_contain_text('fixturefriend')
    expect(page.locator('#nav').get_by_role('button',name='План',exact=True)).to_have_count(0)
    expect(page.locator('#pt-view')).to_have_count(0)
    assert not page.evaluate("()=>localStorage.getItem('profiles3.guest.fixturefriend.personalTraining.v1')")
    assert len(get_history(page))==7
    assert not private,private # Public Chess.com archive attempts are allowed, but all blocked.
    assert not errors,errors
    print(('MOBILE' if mobile else 'DESKTOP')+' PASS: real menu, board alternative, wrong+hint+reveal/history, auto fixture, old nav, other profile, analytics/sync blocked.')
    ctx.close()

if __name__=='__main__':
    with ThreadingHTTPServer(('127.0.0.1',0),partial(QuietHandler,directory=str(ROOT))) as srv:
        thread=Thread(target=srv.serve_forever,daemon=True);thread.start()
        base=f'http://127.0.0.1:{srv.server_port}'
        with sync_playwright() as p:
            browser=launch(p)
            try:
                run_case(browser,base,False)
                run_case(browser,base,True)
            finally:browser.close()
        srv.shutdown()
