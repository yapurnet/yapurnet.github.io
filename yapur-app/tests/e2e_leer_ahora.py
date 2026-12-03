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

async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'pedro', 'nombre': 'Pedro Tecnico', 'role': 'tecnico', 'clave': 'pedro123'}, TA)
    st, j = api('POST', '/api/olt/token', {}, TA); TK = j['token']
    hoy = time.strftime('%Y-%m-%d')
    mp = [{'sn': 'TPLGMAPA%04d' % (1000 + i), 'port': '2/%d' % i} for i in range(1, 61)]
    api('POST', '/api/olt/ingest', {'lect': [], 'mapa': mp, 'off': []}, TK)
    cli = lambda i, n, **x: api('PATCH', '/api/doc/clientes/' + shard(i), {'data': {'items': {i: dict({'nombre': n, 'estado': 'activo', 'dir': 'Calle ' + i, 'alta': hoy}, **x)}}}, TA)
    cli('nu', 'Nuevo Uno', equipo='TPLGNUEVO0001')      # ONU instalada hoy: no está en la lista de la OLT
    cli('ap', 'Apagada Dos', equipo='TPLGAPAGA0002')    # la OLT la ve pero no recibe señal
    cli('sn', 'Sin Serie Tres')                           # todavía sin ONU cargada
    cli('ex', 'Existente Cuatro', equipo='TPLGMAPA1005')  # ya está en la lista: va directo con su puerto
    cli('s2', 'Sin Serie Cinco')                          # para probar una serie que no existe
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'pedro', 'pedro123')

        # 1) ONU nueva con la serie cargada: el botón está aunque la OLT todavía no la liste, y la encuentra sola
        await pg.evaluate("openSenalCliente('nu')"); await pg.wait_for_selector('#sg-rx')
        check('con la serie cargada se ofrece «Leer ahora» aunque la ONU todavía no figure en la OLT', await pg.locator('#sg-ahora').count() == 1)
        tx = await pg.inner_text('#sg-lr')
        check('y avisa que va a buscarla en la OLT', 'nueva' in tx and 'busca' in tx, tx)
        def resp1(ped): api('POST', '/api/olt/ingest', {'lect': [{'sn': ped['sn'], 'rx': -21.5, 'port': '3/9', 'name': 'Nuevo Uno'}]}, TK)
        tarea = asyncio.ensure_future(lector_async(TK, resp=resp1))
        await pg.click('#sg-ahora')
        await pg.wait_for_function("document.querySelector('#sg-lr').textContent.includes('Lectura nueva')", timeout=20000)
        ped = await tarea
        tx = await pg.inner_text('#sg-lr')
        check('el pedido llega al lector con la serie y sin puerto (lo busca él)', len(ped) == 1 and ped[0]['sn'] == 'TPLGNUEVO0001' and ped[0]['port'] == '', ped)
        check('el técnico ve la potencia recién leída y el puerto donde apareció', '-21.5 dBm' in tx and '3/9' in tx, tx)
        check('el botón vuelve a quedar usable', await pg.locator('#sg-ahora').is_enabled())
        st, j = api('GET', '/api/olt/cliente/nu', None, TA)
        check('la ONU nueva queda con su puerto para las próximas veces', j['port'] == '3/9' and j['rx'] == -21.5, j)
        await pg.evaluate("closeModal()")

        # 2) ONU encontrada pero sin potencia (apagada / sin fibra): el aviso llega en segundos, no a los 60 s
        await pg.evaluate("openSenalCliente('ap')"); await pg.wait_for_selector('#sg-rx')
        def resp2(ped): api('POST', '/api/olt/ingest', {'fallo': [{'k': ped['sn'], 'motivo': 'sin-potencia'}]}, TK)
        tarea = asyncio.ensure_future(lector_async(TK, resp=resp2)); t0 = time.time()
        await pg.click('#sg-ahora')
        await pg.wait_for_function("document.querySelector('#sg-lr').textContent.includes('apagada')", timeout=15000)
        seg = time.time() - t0; await tarea
        check('si la ONU no manda señal se lo dice enseguida (no espera el minuto entero)', seg < 12, seg)
        check('el aviso se ve como falla y el botón queda libre para reintentar', 'aviso' in (await pg.get_attribute('#sg-lr', 'class')) and await pg.locator('#sg-ahora').is_enabled())
        await pg.screenshot(path='/tmp/leer_ahora_falla.png')
        await pg.evaluate("closeModal()")

        # 3) cliente sin serie: «Vincular ONU» con el final de la serie; si no está en la lista, la busca en la OLT y la vincula
        await pg.evaluate("openSenalCliente('sn')"); await pg.wait_for_selector('#sg-vinc')
        check('un cliente sin serie no ofrece «Leer ahora» pero sí vincular', await pg.locator('#sg-ahora').count() == 0)
        await pg.fill('#sg-sn', 'zq7f')
        def resp3(ped):
            if ped.get('q') == 'ZQ7F': api('POST', '/api/olt/ingest', {'lect': [{'sn': 'TPLGHALLA0ZQ7F', 'rx': -23.1, 'port': '4/12', 'name': 'Sin Serie'}]}, TK)
        tarea = asyncio.ensure_future(lector_async(TK, resp=resp3))
        await pg.click('#sg-vinc')
        await pg.wait_for_selector('[role=dialog]', state='detached', timeout=25000)
        ped = await tarea
        check('pide al lector buscar por el final de la serie', len(ped) == 1 and ped[0]['q'] == 'ZQ7F' and ped[0]['sn'] == '', ped)
        st, j = api('GET', '/api/olt/cliente/sn', None, TA)
        check('la ONU encontrada queda vinculada al cliente con su potencia', j['sn'] == 'TPLGHALLA0ZQ7F' and j['rx'] == -23.1 and j['port'] == '4/12', j)

        # 4) la serie que escribió no existe: el lector avisa y el técnico lo ve enseguida
        await pg.evaluate("openSenalCliente('s2')"); await pg.wait_for_selector('#sg-vinc')
        await pg.fill('#sg-sn', 'nada9')
        def resp4(ped):
            if ped.get('q'): api('POST', '/api/olt/ingest', {'fallo': [{'k': 'Q' + ped['q'], 'motivo': 'no-esta'}]}, TK)
        tarea = asyncio.ensure_future(lector_async(TK, resp=resp4))
        await pg.click('#sg-vinc')
        await pg.wait_for_function("document.querySelector('#sg-vs').textContent.includes('ninguna ONU')", timeout=15000); await tarea
        check('si esa serie no existe en la OLT se avisa y el diálogo queda abierto para corregirla', await pg.locator('#sg-sn').count() == 1 and 'aviso' in (await pg.get_attribute('#sg-vs', 'class')))
        await pg.evaluate("closeModal()")

        # 5) el lector del servidor está caído: se avisa al instante en vez de dejar esperando (el servidor lo informa en la respuesta del pedido)
        await pg.route('**/api/olt/leer-ahora', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'ok': True, 'desde': int(time.time() * 1000), 'sn': 'TPLGMAPA1005', 'port': '2/5', 'buscando': False, 'lector': {'en_linea': False, 'hace': 400}})))
        await pg.evaluate("openSenalCliente('ex')"); await pg.wait_for_selector('#sg-ahora')
        t0 = time.time(); await pg.click('#sg-ahora')
        await pg.wait_for_function("document.querySelector('#sg-lr').textContent.includes('lector')", timeout=8000)
        tx = await pg.inner_text('#sg-lr')
        check('con el lector caído lo dice enseguida, con hace cuánto y qué hacer', time.time() - t0 < 5 and '7 min' in tx and 'a mano' in tx, tx)
        await pg.unroute('**/api/olt/leer-ahora')
        await pg.evaluate("closeModal()")

        # 6) el administrador ve en Señal si el lector de «Leer ahora» está conectado
        ctxa = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctxa.route('**/fonts.g*/**', lambda r: r.abort())
        pa = await login(ctxa, 'mauro', 'claveSegura1')
        lector(TK, cuantos=0, esperar=0.1)   # el lector consulta: figura en línea
        await pa.click('#tabs [data-tab=senal]'); await pa.wait_for_selector('#sn-caidas', timeout=8000)
        tx = await pa.inner_text('#screen, main, body')
        check('el administrador ve que el lector está en línea', 'lector del servidor está en línea' in tx, tx[:300])
        await pa.screenshot(path='/tmp/leer_ahora_admin.png', full_page=True)
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
