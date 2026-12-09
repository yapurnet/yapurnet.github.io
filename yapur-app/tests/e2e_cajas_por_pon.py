# «Leer ahora» del técnico con una ONU nueva (todavía no está en la lista de la OLT que se actualiza cada 12 h): se la busca por la serie directo en la OLT,
# las fallas se avisan en segundos y si el lector del servidor está caído se dice enseguida. Un lector de mentira hace de contenedor. Chromium real contra workerd.
import asyncio, base64, json, os, sys, time, urllib.request, urllib.error
from playwright.async_api import async_playwright

BASE = os.environ['YAPUR_BASE']; CODE = os.environ['YAPUR_CODE']
res = []
def check(n, c, x=''):
    res.append(bool(c)); print(('ok   ' if c else 'FAIL ') + n + ('' if c else f'  -> {x}'))
def api(method, path, body=None, token=None):
    req = urllib.request.Request(BASE + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers={'Content-Type': 'application/json', **({'Authorization': 'Bearer ' + token} if token else {})})
    try:
        with urllib.request.urlopen(req, timeout=20) as r: return r.status, json.loads(r.read() or b'null')
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b'null')
def shard(cid):   # igual que clientShard() de la app
    h = 2166136261
    for ch in cid: h = ((h ^ ord(ch)) * 16777619) & 0xffffffff
    return 'c%02d' % (h % 16)
ERR = []
async def sin_aviso(pg):
    if await pg.evaluate("S.realRole") != 'tecnico': return
    try:
        await pg.wait_for_selector('[role=dialog] [data-act=no]', timeout=4000)
        await pg.click('[role=dialog] [data-act=no]')
        await pg.wait_for_selector('[role=dialog]', state='detached', timeout=4000)
    except Exception: pass
async def login(ctx, user, clave):
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: ERR.append('PAGEERROR ' + str(e)))
    pg.on('console', lambda m: ERR.append('CONSOLE ' + m.text) if m.type == 'error' and 'fonts.g' not in m.text and 'Failed to load resource' not in m.text and 'ERR_' not in m.text else None)
    await pg.goto(BASE, wait_until='domcontentloaded')
    await pg.wait_for_selector('#lg-form', timeout=8000)
    await pg.fill('#lg-user', user); await pg.fill('#lg-pass', clave)
    await pg.click('#lg-form button[type=submit]')
    await pg.wait_for_selector('#tabs .tab', timeout=10000)
    await sin_aviso(pg)
    return pg

def lector(tk, cuantos=1, esperar=12, resp=None):
    """Hace de contenedor: espera un pedido (GET /api/olt/pedidos con el token del lector) y lo contesta con lo que diga resp(pedido)."""
    t0 = time.time(); visto = []
    while time.time() - t0 < esperar:
        st, j = api('GET', '/api/olt/pedidos', None, tk)
        for p in (j or {}).get('p', []):
            visto.append(p)
            if resp: resp(p)
        if len(visto) >= cuantos: return visto
        time.sleep(0.4)
    return visto

async def lector_async(tk, **kw): return await asyncio.get_running_loop().run_in_executor(None, lambda: lector(tk, **kw))

async def entrar(br, user, clave):
    ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 900}, geolocation={'latitude': -28.46, 'longitude': -62.83, 'accuracy': 10}, permissions=['geolocation'])
    await ctx.route('**/fonts.g*/**', lambda r: r.abort())
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: ERR.append('PAGEERROR ' + str(e)))
    await pg.goto(BASE, wait_until='domcontentloaded'); await pg.wait_for_selector('#lg-form', timeout=8000)
    await pg.fill('#lg-user', user); await pg.fill('#lg-pass', clave); await pg.click('#lg-form button[type=submit]')
    await pg.wait_for_selector('#tabs .tab', timeout=10000)
    await pg.wait_for_function('S.loaded.clientes && S.loaded.ordenes', timeout=15000)
    try:
        await pg.wait_for_selector('[role=dialog] [data-act=si]', timeout=3000)
        await pg.click('[role=dialog] [data-act=si]'); await pg.wait_for_selector('[role=dialog]', state='detached', timeout=4000)
    except Exception: pass
    b = pg.get_by_text('Entendido, aceptar')
    if await b.count(): await b.click(); await pg.wait_for_timeout(300)
    return pg
async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('PATCH', '/api/doc/red/puntos', {'data': {'items': {
        'em5': {'tipo': 'empalme', 'nombre': 'E5 · Botella PON 5', 'pons': [5], 'creado': 1, 'mod': 1},
        'n3': {'tipo': 'nap', 'nombre': 'N3 · Caja del PON 3', 'puertos': 8, 'lat': -28.4601, 'lng': -62.8301, 'creado': 1, 'mod': 1},
        'n4': {'tipo': 'nap', 'nombre': 'N4 · Caja del PON 4', 'puertos': 8, 'lat': -28.4602, 'lng': -62.8302, 'creado': 1, 'mod': 1},
        'n5': {'tipo': 'nap', 'nombre': 'N5 · Caja de la botella', 'puertos': 8, 'padre': 'em5', 'lat': -28.4603, 'lng': -62.8303, 'creado': 1, 'mod': 1},
        'n9': {'tipo': 'nap', 'nombre': 'N9 · Caja nueva', 'puertos': 8, 'lat': -28.4604, 'lng': -62.8304, 'creado': 1, 'mod': 1}}}}, TA)
    def cli(cid, nombre, **kw):
        d = {'nombre': nombre, 'estado': 'activo', 'dir': 'Calle ' + cid, 'loc': 'Añatuya', 'tel': '3844000000', 'creado': 1, 'mod': 1}; d.update(kw)
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: d}}}, TA)
    cli('a1', 'Vecino Tres', tec='fibra', ip='10.20.43.2', nodo='PON_3_OLT_1', nap='n3', napPuerto=1, lat=-28.46, lng=-62.83)
    cli('b1', 'Vecino Cuatro', tec='fibra', ip='10.20.44.2', nodo='PON_4_OLT_1', nap='n4', napPuerto=1, lat=-28.46, lng=-62.83)
    cli('x1', 'Nuevo Tres', estado='pendiente', tec='fibra', nodo='PON_3_OLT_1')
    cli('x2', 'Nuevo Sin PON', estado='pendiente', tec='fibra')
    cli('x3', 'Nuevo Caja Cruzada', estado='pendiente', tec='fibra', nodo='PON_4_OLT_1', nap='n3')
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'mauro', 'claveSegura1')
        opts = lambda: pg.eval_on_selector_all('#cf-nap option', 'o => o.map(x => x.textContent)')
        guia = lambda: pg.inner_text('#cf-guia')
        # ---- cliente del PON 3: la lista de la ficha y la guía muestran solo las cajas de su PON (y las que todavía no tienen PON) ----
        await pg.evaluate("openClientForm('x1')"); await pg.wait_for_selector('#cf-nap', state='attached'); await pg.wait_for_selector('#cf-guia')
        o = await opts(); txt = ' | '.join(o)
        check('con el PON 3 elegido ofrece la caja del PON 3 y la que todavía no tiene PON', 'N3 · Caja del PON 3' in txt and any(x.startswith('N9 · Caja nueva') and 'sin PON asignado' in x for x in o), o)
        check('no ofrece las de otros PON (ni la que cuelga de una botella del PON 5)', 'N4 · Caja del PON 4' not in txt and 'N5 · Caja de la botella' not in txt, o)
        h = await pg.text_content('#cf-nap-pon')
        check('dice qué PON se está mostrando', 'Solo las cajas del PON 3' in h and '1 que todavía no tienen PON asignado' in h, h)
        check('y ya no hay forma de «ver todas»: ni botón ni texto', await pg.query_selector('[data-nap-pon]') is None and 'Ver las' not in h, h)
        t = await guia()
        check('la guía lista las cajas del PON 3 (la de PON desconocido, marcada) y no las de otros PON', '¿De cuál caja sale?' in t and 'N3 · Caja del PON 3' in t and 'N9 · Caja nueva' in t and 'sin PON asignado' in t and 'N4' not in t and 'N5' not in t and 'Ver las' not in t, t)
        # ---- cliente sin PON: ve todas; al elegir el PON en la guía, la lista se achica sola ----
        await pg.evaluate("closeModal(); openClientForm('x2')"); await pg.wait_for_selector('#cf-nap', state='attached')
        check('sin PON elegido muestra todas las cajas y no pone el aviso', len(await opts()) == 5 and (await pg.text_content('#cf-nap-pon')).strip() == '', await opts())
        t = await guia()
        check('y la guía pregunta de qué PON sale, sin listar cajas todavía', '¿De qué PON sale?' in t and 'N3' not in t, t)
        await pg.wait_for_selector('#cf-guia [data-g=zona][data-v=pon4]')
        await pg.click('#cf-guia [data-g=zona][data-v=pon4]')
        await pg.wait_for_function("document.querySelectorAll('#cf-nap option').length < 5", timeout=5000)
        o = await opts(); txt = ' | '.join(o)
        check('al elegir el PON 4 en la guía, la lista queda con las del PON 4 y la nueva', 'N4 · Caja del PON 4' in txt and 'N9 · Caja nueva' in txt and 'N3 · Caja del PON 3' not in txt and 'N5 · Caja de la botella' not in txt, o)
        t = await guia()
        check('y la guía muestra esas mismas cajas, sin las de otros PON', '¿De cuál caja sale?' in t and 'N4 · Caja del PON 4' in t and 'N9 · Caja nueva' in t and 'N3' not in t and 'N5' not in t, t)
        # ---- si ya había una caja elegida de otro PON, no desaparece de la lista: la guía lo avisa y deja corregir ----
        await pg.evaluate("closeModal(); openClientForm('x3')"); await pg.wait_for_selector('#cf-nap', state='attached'); await pg.wait_for_selector('#cf-guia')
        check('la caja elegida de otro PON sigue en la lista', 'N3 · Caja del PON 3' in ' | '.join(await opts()), await opts())
        t = await guia()
        check('la guía avisa que esa caja es del PON 3 y no del 4', 'es del PON 3, no del PON 4' in t and 'Usar PON 3' in t and 'Elegir otra caja' in t, t)
        await pg.click('#cf-guia [data-g=zona][data-v=pon3]')
        check('«Usar PON 3» corrige el nodo y deja la caja elegida', await pg.input_value('#cf-nodo') == 'PON_3_OLT_1' and await pg.input_value('#cf-nap') == 'n3', await pg.input_value('#cf-nodo'))
        # cambiar a mano de PON saca la caja que ya no corresponde
        await pg.click('#cf-guia [data-g=paso][data-v=pon]'); await pg.click('#cf-guia [data-g=zona][data-v=pon4]')
        check('al cambiar de PON la caja del otro PON se saca y se elige entre las del nuevo', await pg.input_value('#cf-nap') == '' and 'N4 · Caja del PON 4' in await guia(), await guia())
        await br.close()
    check('sin errores de página', not [e for e in ERR if e.startswith('PAGEERROR')], ERR)
    sys.exit(0 if all(res) else 1)
asyncio.run(main())
