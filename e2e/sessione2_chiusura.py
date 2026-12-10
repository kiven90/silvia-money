import json
from playwright.sync_api import sync_playwright
B='http://127.0.0.1:8000'
errs=[]
W=int(__import__('os').environ.get('W','390'))
with sync_playwright() as p:
    b=p.chromium.launch()
    ctx=b.new_context(viewport={'width':W,'height':844},device_scale_factor=2,is_mobile=True,has_touch=True,locale='it-IT',storage_state='state.json')
    pg=ctx.new_page()
    pg.on('console',lambda m: errs.append(m.text) if m.type=='error' else None)
    pg.on('pageerror',lambda e: errs.append(str(e)))
    pg.goto(B); pg.get_by_role('button',name='Chiudi la settimana').first.wait_for()
    res=pg.evaluate("""async()=>{
      const s=await (await fetch('/api/auth/status')).json();
      const boot=await (await fetch('/api/bootstrap')).json();
      const t=Object.fromEntries(boot.service_types.map(x=>[x.code,x.id]));
      const h={'Content-Type':'application/json','X-CSRF-Token':s.csrf};
      const ps=[['Paziente Alfa','STUDIO'],['Paziente Beta','STUDIO'],['Paziente Gamma','STUDIO'],['Paziente Delta','STUDIO'],['Paziente Epsilon','VALUTAZIONE']];
      const out=[];
      for(const [n,c] of ps){const r=await fetch('/api/patients',{method:'POST',headers:h,body:JSON.stringify({name:n,service_type_id:t[c]})});out.push(r.status)}
      return {out, codes:Object.keys(t)};
    }""")
    print(res)
    pg.reload(); pg.wait_for_timeout(800)
    pg.get_by_role('button',name='Chiudi la settimana').first.click(); pg.wait_for_selector('text=Cosa hai fatto')
    days=pg.locator('[role=radio]')
    for i,n in [(0,'Alfa'),(1,'Beta'),(1,'Gamma'),(2,'Delta'),(3,'Epsilon')]:
        days.nth(i).click()
        pg.click(f'[aria-label="Aggiungi seduta a Paziente {n}"]'); pg.wait_for_timeout(400)
    pg.screenshot(path='shots/10-chiusura-1-lavoro.png',full_page=True)
    pg.click('text=Avanti'); pg.wait_for_selector('text=Prestazioni da incassare')
    for n in ['Alfa','Beta','Epsilon']:
        pg.locator(f'[aria-label^="Pagato: Paziente {n}"]').first.click(); pg.wait_for_timeout(200)
    pg.screenshot(path='shots/11-chiusura-2-incassi.png',full_page=True)
    pg.click('text=/Registra .* incassati/'); pg.wait_for_timeout(1200)
    pg.click('text=Avanti'); pg.wait_for_selector('text=In scadenza')
    for n in ['MioDottore','Studio Luce Ostia','Studio Integra Ostia']:
        loc=pg.locator(f'[aria-label="Pagata: {n}"]')
        if loc.count(): loc.first.click(); pg.wait_for_timeout(200)
    pg.screenshot(path='shots/12-chiusura-3-spese.png',full_page=True)
    pg.click('text=/^ *Registra /'); pg.wait_for_timeout(1200)
    pg.click('text=Avanti'); pg.wait_for_selector('text=Conferma e chiudi la settimana')
    pg.wait_for_timeout(500)
    pg.screenshot(path='shots/13-chiusura-4-distribuzione.png',full_page=True)
    r=pg.locator('button:has-text("dei fondi non assegnati")')
    if r.count():
        r.first.click(); pg.wait_for_timeout(1500)
        pg.screenshot(path='shots/13b-chiusura-4-dopo-fondi.png',full_page=True)
        print(pg.inner_text('main')[:700])
    pg.click('text=Conferma e chiudi la settimana'); pg.wait_for_timeout(1500)
    pg.screenshot(path='shots/14-chiusura-5-bonifici.png',full_page=True)
    print(pg.inner_text('main')[:2500])
    fatto=pg.locator('button:has-text("Fatto")')
    print('transfers',fatto.count())
    if fatto.count(): fatto.first.click(); pg.wait_for_timeout(1000)
    pg.screenshot(path='shots/15-chiusura-5-dopo-fatto.png',full_page=True)
    pg.goto(B); pg.wait_for_timeout(1200)
    pg.screenshot(path='shots/16-home-dopo-chiusura.png',full_page=True)
    print('ERR',errs)
    b.close()
