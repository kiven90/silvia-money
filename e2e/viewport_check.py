from playwright.sync_api import sync_playwright
B='http://127.0.0.1:8000'
pages=[('home','/'),('movimenti','/movimenti'),('salvadanai','/salvadanai'),('andamento','/andamento'),('impostazioni','/impostazioni'),('chiusura','/chiusura'),('verifica','/verifica-saldi')]
issues=[]
with sync_playwright() as p:
    b=p.chromium.launch()
    for W,H in [(375,812),(390,844),(430,932),(768,1024),(1366,800),(1920,1080)]:
        mob=W<768
        ctx=b.new_context(viewport={'width':W,'height':H},device_scale_factor=2 if mob else 1,is_mobile=mob,has_touch=mob,locale='it-IT',storage_state='state.json')
        pg=ctx.new_page(); errs=[]
        pg.on('pageerror',lambda e: errs.append(str(e)))
        for name,path in pages:
            pg.goto(B+path); pg.wait_for_timeout(1200)
            ov=pg.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
            if ov>0: issues.append(f'{W} {name} overflow {ov}px')
            if mob:
                small=pg.evaluate("""()=>[...document.querySelectorAll('button,a,select,input,[role=radio]')].filter(e=>{const r=e.getBoundingClientRect();const st=getComputedStyle(e);return r.width>0&&r.height>0&&st.visibility!='hidden'&&(r.height<40||r.width<40)&&e.type!='checkbox'}).map(e=>(e.innerText||e.getAttribute('aria-label')||e.tagName).slice(0,30)+':'+Math.round(e.getBoundingClientRect().width)+'x'+Math.round(e.getBoundingClientRect().height))""")
                if small: issues.append(f'{W} {name} small targets {small[:6]}')
            if W in (390,1366) or name=='home':
                pg.screenshot(path=f'vp/{W}-{name}.png',full_page=(W==390))
        if errs: issues.append(f'{W} errors {errs[:3]}')
        if W==390:
            pg.evaluate("localStorage.setItem('silvia.theme','dark')"); pg.goto(B+'/'); pg.wait_for_timeout(1200)
            pg.screenshot(path='vp/390-home-dark.png',full_page=True)
            pg.goto(B+'/chiusura'); pg.wait_for_timeout(1000); pg.screenshot(path='vp/390-chiusura-dark.png')
            pg.evaluate("localStorage.setItem('silvia.theme','light')")
        ctx.close()
    b.close()
print('\n'.join(issues) or 'nessun problema')
