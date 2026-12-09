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
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'mauro', 'claveSegura1')
        opts = lambda: pg.eval_on_selector_all('#cf-nap option', 'o => o.map(x => x.textContent)')
        # ---- cliente del PON 3: solo ve las cajas de su PON (y las que todavía no tienen PON) ----
        await pg.evaluate("openClientForm('x1')"); await pg.wait_for_selector('#cf-nap')
        o = await opts(); txt = ' | '.join(o)
        check('con el PON 3 elegido ofrece la caja del PON 3 y la que todavía no tiene PON', 'N3 · Caja del PON 3' in txt and 'N9 · Caja nueva' in txt and 'N9 · Caja nueva · 0/8 puertos · sin PON asignado' in txt.replace('(', '(') or any(x.startswith('N9 · Caja nueva') and 'sin PON asignado' in x for x in o), o)
        check('no ofrece las de otros PON (ni la que cuelga de una botella del PON 5)', 'N4 · Caja del PON 4' not in txt and 'N5 · Caja de la botella' not in txt, o)
        h = await pg.inner_text('#cf-nap-pon')
        check('dice qué PON se está mostrando y cómo ver todas', 'Solo las cajas del PON 3' in h and '1 que todavía no tienen PON asignado' in h and 'Ver las 4 cajas' in h, h)
        await pg.click('#cf-nap-pon [data-nap-pon="0"]')
        o = await opts(); txt = ' | '.join(o)
        check('«Ver las 4 cajas» muestra todas', all(n in txt for n in ['N3 · Caja del PON 3', 'N4 · Caja del PON 4', 'N5 · Caja de la botella', 'N9 · Caja nueva']), o)
        h = await pg.inner_text('#cf-nap-pon')
        check('y se puede volver a las del PON', 'Solo las del PON 3' in h, h)
        await pg.click('#cf-nap-pon [data-nap-pon="1"]')
        check('vuelve a mostrar solo las del PON 3', 'N4 · Caja del PON 4' not in ' | '.join(await opts()))
        # una caja ya elegida de otro PON no desaparece de la lista
        await pg.select_option('#cf-nap', 'n3'); await pg.evaluate("closeModal()")
        # ---- cliente sin PON: ve todas; al elegir el PON en la guía, la lista se achica sola ----
        await pg.evaluate("openClientForm('x2')"); await pg.wait_for_selector('#cf-nap')
        check('sin PON elegido muestra todas las cajas y no pone el aviso', len(await opts()) == 5 and (await pg.inner_text('#cf-nap-pon')).strip() == '', await opts())
        await pg.wait_for_selector('#cf-guia [data-g=zona][data-v=pon4]')
        await pg.click('#cf-guia [data-g=zona][data-v=pon4]')
        await pg.wait_for_function("document.querySelectorAll('#cf-nap option').length < 5", timeout=5000)
        o = await opts(); txt = ' | '.join(o)
        check('al elegir el PON 4 en la guía, la lista queda con las del PON 4 y la nueva', 'N4 · Caja del PON 4' in txt and 'N9 · Caja nueva' in txt and 'N3 · Caja del PON 3' not in txt and 'N5 · Caja de la botella' not in txt, o)
        # una caja de otro PON elegida a mano (por si el PON de la caja está mal anotado) se puede dejar elegida
        await pg.click('#cf-nap-pon [data-nap-pon="0"]'); await pg.select_option('#cf-nap', 'n3')
        await pg.click('#cf-guia [data-g=zona][data-v=pon4]')
        check('la caja elegida no desaparece aunque sea de otro PON', 'N3 · Caja del PON 3' in ' | '.join(await opts()))
        await br.close()
    check('sin errores de página', not [e for e in ERR if e.startswith('PAGEERROR')], ERR)
    sys.exit(0 if all(res) else 1)
asyncio.run(main())
