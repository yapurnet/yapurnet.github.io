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
    hoy = time.strftime('%Y-%m-%d'); cur = time.strftime('%Y-%m')
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'juan', 'nombre': 'Juan Tecnico', 'role': 'tecnico', 'clave': 'juan1234'}, TA)
    st, ul = api('GET', '/api/users', token=TA); lista = ul['users'] if isinstance(ul, dict) else ul
    juan = next(u for u in lista if u['usuario'] == 'juan')
    st, j = api('POST', '/api/olt/token', {}, TA); TK = j['token']
    mp = [{'sn': 'TPLGMAPA%04d' % (1000 + i), 'port': '2/%d' % i} for i in range(1, 61)] + [{'sn': 'TPLGREC00002', 'port': '3/9'}, {'sn': 'TPLGREC00003', 'port': '3/10'}]
    api('POST', '/api/olt/ingest', {'lect': [], 'mapa': mp, 'off': []}, TK)
    api('PATCH', '/api/doc/red/puntos', {'data': {'items': {
        'n1': {'tipo': 'nap', 'nombre': 'N3 · Caja 1/4 pon 43', 'puertos': 8, 'lat': -28.4601, 'lng': -62.8301, 'creado': 1, 'mod': 1},
        'nf': {'tipo': 'nap', 'nombre': 'N7 · Caja llena', 'puertos': 2, 'lat': -28.4602, 'lng': -62.8302, 'creado': 1, 'mod': 1}}}}, TA)
    def cli(cid, nombre, **kw):
        d = {'nombre': nombre, 'estado': 'activo', 'dir': 'Calle ' + cid, 'loc': 'Añatuya', 'tel': '3844000000', 'creado': 1, 'mod': 1}; d.update(kw)
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: d}}}, TA)
    cli('a1', 'Vecino Uno', tec='fibra', ip='10.20.43.2', nodo='PON_3_OLT_1', nap='n1', napPuerto=1, lat=-28.46, lng=-62.83)
    cli('a2', 'Vecino Dos', tec='fibra', ip='10.20.43.3', nodo='PON_3_OLT_1', nap='n1', napPuerto=2, lat=-28.46, lng=-62.83)
    cli('f1', 'Lleno Uno', tec='fibra', ip='10.20.43.4', nodo='PON_3_OLT_1', nap='nf', napPuerto=1, lat=-28.46, lng=-62.83)
    cli('f2', 'Lleno Dos', tec='fibra', ip='10.20.43.5', nodo='PON_3_OLT_1', nap='nf', napPuerto=2, lat=-28.46, lng=-62.83)
    cli('r1', 'Reclamo Uno', tec='fibra', ip='10.20.43.6', nodo='PON_3_OLT_1', equipo='TPLGREC00001')            # sin ubicación, sin caja
    cli('r2', 'Reclamo Dos', tec='fibra', ip='10.20.43.7', nodo='PON_3_OLT_1', nap='n1', napPuerto=5, lat=-28.46, lng=-62.83, equipo='TPLGREC00002')
    cli('r3', 'Visita Tres', tec='fibra', ip='10.20.43.8', nodo='PON_3_OLT_1', nap='n1', napPuerto=6, lat=-28.46, lng=-62.83, equipo='TPLGREC00003')
    cli('w1', 'Antena Uno', tec='wireless', ip='192.168.103.2', nodo='NODO LEO', lat=-28.46, lng=-62.83)
    cli('r4', 'Visita Cuatro', tec='fibra', ip='10.20.43.9', nodo='PON_3_OLT_1', nap='n1', napPuerto=7, lat=-28.46, lng=-62.83, equipo='TPLGREC00004')
    def orden(oid, cid, tipo, estado): api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {oid: {'tipo': tipo, 'clientId': cid, 'estado': estado, 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': juan['id']}}}}, TA)
    orden('o1', 'r1', 'falla', 'pendiente'); orden('o2', 'r2', 'falla', 'en_curso'); orden('o3', 'r3', 'visita', 'en_curso'); orden('o4', 'w1', 'falla', 'en_curso'); orden('o5', 'r4', 'falla', 'en_curso')
    def hist(cid):
        st, d = api('GET', '/api/doc/clientes/' + shard(cid), token=TA)
        return [h for h in ((d.get('data', d).get('items', {}).get(cid, {})).get('hist') or []) if h.get('t') == 'potencia']
    import os
    os.makedirs('/tmp/shots_vp', exist_ok=True)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'juan', 'juan1234')
        await pg.click('#tabs [data-tab=ordenes]'); await pg.wait_for_selector('[data-oid="o2"] [data-guia-orden]')
        await pg.wait_for_timeout(600)
        await pg.screenshot(path='/tmp/shots_vp/1_tarjetas.png')
        await pg.click('[data-oid="o1"] [data-guia-orden] [data-oact=guia]'); await pg.wait_for_selector('#cf-guia')
        await pg.select_option('#cf-nap', 'n1')
        await pg.wait_for_function("document.querySelector('#cf-guia').innerText.includes('Puertos libres')")
        await pg.evaluate("document.querySelector('#cf-guia').scrollIntoView({block:'start'})"); await pg.wait_for_timeout(400)
        await pg.screenshot(path='/tmp/shots_vp/2_puerto_libre.png')
        await pg.evaluate("closeModal()")
        await pg.click('[data-oid="o2"] [data-oact=next]'); await pg.wait_for_selector('#fform #ff-pot')
        def resp(ped): api('POST', '/api/olt/ingest', {'lect': [{'sn': ped['sn'], 'rx': -21.5, 'tx': 2.1, 'est': 'online', 'port': '3/9'}]}, TK)
        tarea = asyncio.ensure_future(lector_async(TK, resp=resp))
        await pg.click('#ff-pot-leer'); await pg.wait_for_function("document.querySelector('#ff-pot').value !== ''", timeout=25000); await tarea
        await pg.fill('#ff-res', 'Se cambió el conector.')
        await pg.evaluate("document.querySelector('#ff-pot-box').scrollIntoView({block:'center'})"); await pg.wait_for_timeout(400)
        await pg.screenshot(path='/tmp/shots_vp/3_terminar.png')
        await pg.click('#fform button[type=submit]')
        for _ in range(40):
            if hist('r2'): break
            time.sleep(0.25)
        await pg.wait_for_timeout(800)
        await pg.close()
        pm = await entrar(br, 'mauro', 'claveSegura1')
        await pm.evaluate("openClient('r2')"); await pm.wait_for_selector('details.linea', timeout=8000)
        await pm.click('details.linea summary'); await pm.wait_for_timeout(300)
        await pm.evaluate("document.querySelector('details.linea').scrollIntoView({block:'center'})"); await pm.wait_for_timeout(300)
        print('hist visible:', (await pm.inner_text('details.linea')).replace('\n', ' | '))
        await pm.screenshot(path='/tmp/shots_vp/4_historial.png')
        await br.close()
asyncio.run(main())
