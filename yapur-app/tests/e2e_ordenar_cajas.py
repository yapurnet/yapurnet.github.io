# «Ordenar cajas»: el administrador sube o baja cajas en la lista, de a pares (primaria y secundaria juntas). El orden queda guardado para todos.
# Chromium real contra workerd.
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
NOMBRES = ['1/4 pon 42 Primaria', '1/4 pon 42 Secundaria', '2/4 pon 42 Primaria', '2/4 pon 42 Secundaria', '3/4 pon 42 Primaria', '3/4 pon 42 Secundaria', '4/4 pon 42 Primaria', '4/4 pon 42 Secundaria']
async def orden_visible(pg):
    return await pg.eval_on_selector_all('#rd-list [data-ord] .t', "e=>e.map(x=>x.textContent.replace('PON2 N1 · Caja ','').trim())")

async def main():
    ahora = int(time.time() * 1000)
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'lola', 'nombre': 'Lola Oficina', 'role': 'oficina', 'clave': 'lola1234'}, TA)
    st, j = api('POST', '/api/login', {'usuario': 'lola', 'clave': 'lola1234'}); TL = (j or {}).get('token')
    items = {'n%d' % i: {'tipo': 'nap', 'nombre': 'PON2 N1 · Caja ' + n, 'puertos': 8, 'ref': 'Ref ' + n, 'creado': 1, 'mod': 1} for i, n in enumerate(NOMBRES)}
    items['sp'] = {'tipo': 'splitter', 'nombre': 'PON2 N1 · Splitter 1/4 pon 42', 'rel': 4, 'creado': 1, 'mod': 1}
    items['nueva'] = {'tipo': 'nap', 'nombre': 'PON2 N1 · Caja Aparte', 'puertos': 8, 'creado': 1, 'mod': 1}
    st, j = api('PATCH', '/api/doc/red/puntos', {'data': {'items': items}}, TA)
    check('se cargó la red de prueba', st == 200, (st, j))
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.wait_for_function("S.loaded.red", timeout=10000)
        await pg.click('#tabs [data-tab=red]'); await pg.wait_for_selector('#rd-ord')
        check('el administrador ve «Ordenar cajas»', True)
        tx = await pg.inner_text('#rd-list')
        check('antes de ordenar la lista va por nombre (como siempre)', tx.index('1/4 pon 42 Primaria') < tx.index('2/4 pon 42 Primaria') < tx.index('4/4 pon 42 Secundaria'))

        # 1) entra al modo: solo cajas, con flechas
        await pg.click('#rd-ord'); await pg.wait_for_selector('#rd-ordbar:not([hidden])')
        o = await orden_visible(pg)
        check('en el modo ordenar se ven solo las cajas, ordenadas como estaban', o[:8] == NOMBRES and len(o) == 9 and o[8] == 'Aparte', o)
        check('la primera no se puede subir y la última no se puede bajar', await pg.is_disabled('[data-mup=n0]') and await pg.is_disabled('[data-mdown=nueva]'))
        check('«De a pares» viene tildado', await pg.is_checked('#ob-pares'))
        await pg.screenshot(path=OUT + '/ordenar_modo.png')

        # 2) bajar el par 1/4 de a un lugar: se lleva primaria y secundaria juntas
        await pg.click('[data-mdown=n0]')
        await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord]')[0].textContent.includes('2/4 pon 42 Primaria')", timeout=8000)
        o = await orden_visible(pg)
        check('al bajar la 1/4 primaria baja el par entero', o[:4] == [NOMBRES[2], NOMBRES[3], NOMBRES[0], NOMBRES[1]], o)
        await pg.click('[data-mdown=n0]'); await pg.click('[data-mdown=n0]')
        await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord]')[6].textContent.includes('1/4 pon 42 Primaria')", timeout=8000)
        o = await orden_visible(pg)
        check('«de 1 a 4»: tres toques dejan el par 1/4 al final', o[:8] == [NOMBRES[i] for i in (2, 3, 4, 5, 6, 7, 0, 1)], o)
        await pg.screenshot(path=OUT + '/ordenar_despues.png')

        # 3) subir una sola: desmarcando «De a pares»
        await pg.uncheck('#ob-pares')
        await pg.click('[data-mup=n7]')
        await pg.wait_for_function("document.querySelectorAll('#rd-list [data-ord]')[4].textContent.includes('4/4 pon 42 Secundaria')", timeout=8000)
        o = await orden_visible(pg)
        check('sin «De a pares» sube una sola caja', o[4] == NOMBRES[7] and o[5] == NOMBRES[6] and o[6] == NOMBRES[0], o)
        await pg.check('#ob-pares')
        await pg.click('#ob-listo'); await pg.wait_for_selector('#rd-ordbar', state='hidden')

        # 4) el orden quedó guardado y se ve en la lista normal, también para otro usuario
        tx = await pg.inner_text('#rd-list')
        check('la lista normal respeta el orden nuevo', tx.index('2/4 pon 42 Primaria') < tx.index('3/4 pon 42 Primaria') < tx.index('Caja 1/4 pon 42 Primaria'), tx[:200])
        await pg.reload(); await pg.wait_for_selector('#tabs .tab'); await pg.wait_for_function("S.loaded.red")
        await pg.click('#tabs [data-tab=red]'); await pg.wait_for_selector('#rd-list .item')
        tx = await pg.inner_text('#rd-list')
        check('después de recargar sigue igual', tx.index('2/4 pon 42 Primaria') < tx.index('Caja 1/4 pon 42 Primaria'))
        st, j = api('GET', '/api/doc/red/puntos', None, TL)
        d = (j or {}).get('data', j) if isinstance(j, dict) else {}
        its = d.get('items', d) if isinstance(d, dict) else {}
        ords = {k: v.get('orden') for k, v in its.items() if isinstance(v, dict) and v.get('tipo') == 'nap'}
        check('los números de orden son de 10 en 10 y sin repetir', sorted(x for x in ords.values() if x is not None) == [10 * i for i in range(1, 10)], ords)
        check('el splitter no recibe orden', its.get('sp', {}).get('orden') is None)

        # 5) las demás pantallas que listan cajas siguen el mismo orden
        r = await pg.evaluate("redList().filter(p=>p.tipo==='nap').sort(redCmp).map(p=>p.nombre.replace('PON2 N1 · Caja ',''))")
        check('redCmp (lo que usan los selectores) devuelve el orden nuevo', r[:8] == [NOMBRES[i] for i in (2, 3, 4, 5, 7, 6, 0, 1)] and r[8] == 'Aparte', r)

        # 6) una caja nueva sin orden va después de las ordenadas
        await pg.evaluate("openRedForm(null,'nap')"); await pg.wait_for_selector('#rf-nombre')
        await pg.fill('#rf-nombre', 'PON2 N1 · Caja 0/4 recién cargada'); await pg.fill('#rf-puertos', '8')
        await pg.click('#rform [type=submit]'); await pg.wait_for_selector('#rform', state='detached', timeout=8000)
        r = await pg.evaluate("redList().filter(p=>p.tipo==='nap').sort(redCmp).map(p=>p.nombre)")
        check('una caja nueva queda después de las ya ordenadas (y se puede mover)', 'recién cargada' in r[-1] or 'Aparte' in r[-2], r[-3:])

        # 7) quien no es administrador no ordena
        cl = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await cl.route('**/fonts.g*/**', lambda r: r.abort())
        pl = await login(cl, 'lola', 'lola1234'); await pl.wait_for_function("S.loaded.red", timeout=10000)
        await pl.click('#tabs [data-tab=red]'); await pl.wait_for_selector('#rd-list .item')
        check('la oficina no ve «Ordenar cajas»', await pl.locator('#rd-ord').count() == 0)
        tx = await pl.inner_text('#rd-list')
        check('pero ve las cajas en el orden nuevo', tx.index('2/4 pon 42 Primaria') < tx.index('Caja 1/4 pon 42 Primaria'))
        st, j = api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'n0': {'orden': 5, 'mod': ahora}}}}, TL)
        check('el servidor no la deja cambiar el orden', st >= 400 and 'administrador' in json.dumps(j), (st, j))
        st, j = api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'n0': {'ref': 'Nueva ref', 'mod': ahora}}}}, TL)
        check('pero sí editar otros datos de la caja', st == 200, (st, j))
        st, j = api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'sp': {'orden': 10, 'mod': ahora}}}}, TA)
        check('el servidor rechaza un orden en algo que no es caja', st >= 400, (st, j))
        st, j = api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'n1': {'orden': -3, 'mod': ahora}}}}, TA)
        check('y un orden inválido', st >= 400, (st, j))
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
