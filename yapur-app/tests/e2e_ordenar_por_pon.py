# «Ordenar cajas» por PON: el administrador elige PON 1, PON 2… y ve solo las cajas de ese PON; sube y baja entre las de ese PON
# sin tocar el lugar de las de otros PON. Chromium real contra workerd.
import asyncio, json, os, sys, time, urllib.request, urllib.error
from playwright.async_api import async_playwright

BASE = os.environ['YAPUR_BASE']; CODE = os.environ['YAPUR_CODE']; OUT = os.environ.get('VIS_OUT', '/tmp')
res = []
def check(n, c, x=''):
    res.append(bool(c)); print(('ok   ' if c else 'FAIL ') + n + ('' if c else f'  -> {x}'))
def api(method, path, body=None, token=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={'Content-Type': 'application/json', **({'Authorization': 'Bearer ' + token} if token else {})})
    try:
        with urllib.request.urlopen(req, timeout=20) as r: return r.status, json.loads(r.read() or b'null')
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b'null')
ERR = []
async def login(ctx, user, clave):
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: ERR.append('PAGEERROR ' + str(e)))
    pg.on('console', lambda m: ERR.append('CONSOLE ' + m.text) if m.type == 'error' and 'fonts.g' not in m.text and 'Failed to load resource' not in m.text and 'ERR_' not in m.text else None)
    await pg.goto(BASE, wait_until='domcontentloaded')
    await pg.wait_for_selector('#lg-form', timeout=8000)
    await pg.fill('#lg-user', user); await pg.fill('#lg-pass', clave)
    await pg.click('#lg-form button[type=submit]')
    await pg.wait_for_selector('#tabs .tab', timeout=10000)
    return pg
fr = lambda x: x.split('Caja ')[1][:3]
async def nombres(pg):
    return await pg.eval_on_selector_all('#rd-list [data-ord] .t', "e=>e.map(x=>x.textContent.trim())")
async def global_orden(pg):
    return await pg.evaluate("redList().filter(p=>p.tipo==='nap').sort(redCmp).map(p=>p.nombre)")

# Cajas de tres PON mezcladas en la lista (así están en la vida real: se cargaron en cualquier orden)
CAJAS = [('a1', 'PON1 N1 · Caja 1/4 pon 41 Primaria'), ('b1', 'PON2 N1 · Caja 1/4 pon 42 Primaria'), ('a2', 'PON1 N1 · Caja 2/4 pon 41 Primaria'),
         ('c1', 'PON3 N1 · Caja 1/4 pon 43 Primaria'), ('b2', 'PON2 N1 · Caja 2/4 pon 42 Primaria'), ('a3', 'PON1 N1 · Caja 3/4 pon 41 Primaria'),
         ('b3', 'PON2 N1 · Caja 3/4 pon 42 Primaria'), ('c2', 'PON3 N1 · Caja 2/4 pon 43 Primaria'), ('x1', 'Caja sin nombre de PON')]

async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    items = {k: {'tipo': 'nap', 'nombre': n, 'puertos': 8, 'creado': 1, 'mod': 1, 'orden': (i + 1) * 10} for i, (k, n) in enumerate(CAJAS)}
    st, j = api('PATCH', '/api/doc/red/puntos', {'data': {'items': items}}, TA)
    check('se cargó la red de prueba (9 cajas de 3 PON mezcladas)', st == 200, (st, j))
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.wait_for_function("S.loaded.red", timeout=10000)
        await pg.click('#tabs [data-tab=red]'); await pg.wait_for_selector('#rd-ord')
        await pg.click('#rd-ord'); await pg.wait_for_selector('#rd-ordbar:not([hidden])'); await pg.wait_for_selector('#ob-pon [data-op]')

        # 1) los botones de PON: solo los que tienen cajas, con la cantidad
        bt = await pg.eval_on_selector_all('#ob-pon [data-op]', "e=>e.map(x=>x.dataset.op+'='+x.textContent.trim())")
        check('hay un botón por cada PON que tiene cajas, con su cantidad', bt == ['todos=Todos · 9', '1=PON 1 · 3', '2=PON 2 · 3', '3=PON 3 · 2', 'sin=Sin PON · 1'], bt)
        check('arranca en «Todos» y muestra las 9 cajas', await pg.get_attribute('#ob-pon [data-op=todos]', 'aria-pressed') == 'true' and len(await nombres(pg)) == 9)
        await pg.screenshot(path=OUT + '/pon_todos.png')

        # 2) PON 2: solo sus cajas
        await pg.click('#ob-pon [data-op="2"]')
        await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord]').length===3", timeout=8000)
        n = await nombres(pg)
        check('al elegir PON 2 se ven solo las 3 cajas del PON 2, en su orden', [fr(x) for x in n] == ['1/4', '2/4', '3/4'], n)
        check('el contador dice «3 cajas del PON 2»', (await pg.inner_text('#rd-count')).strip() == '3 cajas del PON 2', await pg.inner_text('#rd-count'))
        check('la primera del PON no se sube y la última no se baja', await pg.is_disabled('[data-mup=b1]') and await pg.is_disabled('[data-mdown=b3]') and not await pg.is_disabled('[data-mdown=b1]'))
        await pg.screenshot(path=OUT + '/pon_2.png')

        # 3) bajar la 1/4 del PON 2: pasa a ser la 2.ª de su PON y no se mueve nada de los otros PON
        antes = await global_orden(pg)
        await pg.click('[data-mdown=b1]')
        await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord]')[0].textContent.includes('2/4 pon 42')", timeout=8000)
        n = await nombres(pg)
        check('al bajar la 1/4 queda 2/4, 1/4, 3/4 dentro del PON 2', [fr(x) for x in n] == ['2/4', '1/4', '3/4'], n)
        desp = await global_orden(pg)
        otros = lambda l: [x for x in l if 'PON2' not in x]
        check('las cajas de los otros PON quedan en el mismo lugar', otros(antes) == otros(desp) and desp.index('PON2 N1 · Caja 1/4 pon 42 Primaria') > desp.index('PON2 N1 · Caja 2/4 pon 42 Primaria'), desp)
        st, j = api('GET', '/api/doc/red/puntos', None, TA)
        d = (j or {}).get('data', j) if isinstance(j, dict) else {}
        its = d.get('items', d) if isinstance(d, dict) else {}
        check('solo se reescribieron las dos cajas que cambiaron de lugar (a1, a2, c1, c2… quedan con su número)', all(its[k]['orden'] == (i + 1) * 10 for i, (k, _) in enumerate(CAJAS) if k not in ('b1', 'b2')) and {its['b1']['orden'], its['b2']['orden']} == {20, 50}, {k: v.get('orden') for k, v in its.items()})

        # 4) subir la 3/4 dos lugares (de 3.ª a 1.ª del PON 2)
        await pg.click('[data-mup=b3]'); await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord]')[1].textContent.includes('3/4 pon 42')", timeout=8000)
        await pg.click('[data-mup=b3]'); await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord]')[0].textContent.includes('3/4 pon 42')", timeout=8000)
        n = await nombres(pg)
        check('subir la 3/4 dos veces la deja primera del PON 2', [fr(x) for x in n] == ['3/4', '2/4', '1/4'], n)
        check('y ahora es la primera: no se puede subir más', await pg.is_disabled('[data-mup=b3]'))

        # 5) otro PON y volver a «Todos»
        await pg.click('#ob-pon [data-op="1"]'); await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord]').length===3 && document.querySelector('#rd-list').textContent.includes('PON1')", timeout=8000)
        n = await nombres(pg)
        check('PON 1 muestra sus 3 cajas y nada de los otros', all('PON1' in x for x in n) and len(n) == 3, n)
        await pg.click('#ob-pon [data-op=sin]'); await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord]').length===1", timeout=8000)
        n = await nombres(pg)
        check('«Sin PON» muestra la caja cuyo nombre no dice el PON (y no se puede subir ni bajar: está sola)', n == ['Caja sin nombre de PON'] and await pg.is_disabled('[data-mup=x1]') and await pg.is_disabled('[data-mdown=x1]'), n)
        await pg.click('#ob-pon [data-op=todos]'); await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord]').length===9", timeout=8000)
        check('«Todos» vuelve a mostrar las 9', len(await nombres(pg)) == 9)

        # 6) en «Todos» y de a pares todo sigue como antes (se mueve de a un lugar de toda la lista)
        g0 = await global_orden(pg)
        primera = g0[0]
        id0 = await pg.evaluate("redList().filter(p=>p.tipo==='nap').sort(redCmp)[0].id")
        await pg.click('[data-mdown="%s"]' % id0)
        await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord] .t')[1].textContent.trim()==='%s'" % primera, timeout=8000)
        g1 = await global_orden(pg)
        check('en «Todos» sigue moviendo un lugar de toda la lista', g1[1] == primera and g1[0] == g0[1], g1[:3])

        # 7) lo elegido se recuerda al volver a entrar, y «Listo» sale del modo
        await pg.click('#ob-pon [data-op="3"]'); await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord]').length===2", timeout=8000)
        await pg.click('#ob-listo'); await pg.wait_for_selector('#rd-ordbar', state='hidden')
        check('al tocar «Listo» vuelve la lista normal con todos los puntos', await pg.locator('#rd-seg').is_visible())
        await pg.click('#rd-ord'); await pg.wait_for_selector('#ob-pon [data-op]')
        check('al volver a «Ordenar cajas» queda el PON que se estaba usando', await pg.get_attribute('#ob-pon [data-op="3"]', 'aria-pressed') == 'true')
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
