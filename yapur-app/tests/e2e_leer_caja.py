# «Leer potencia de la caja»: un solo botón en la ficha de la caja pide a la OLT la potencia de todas las ONU de sus clientes y las muestra por puerto.
# Un lector de mentira hace de contenedor. Chromium real contra workerd.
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
def shard(cid):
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
def lector(tk, cuantos=1, esperar=20, resp=None):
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
    api('POST', '/api/users', {'usuario': 'pedro', 'nombre': 'Pedro Tecnico', 'role': 'tecnico', 'clave': 'pedro123', 'permisos': {'red': True, 'clientesTodos': True}}, TA)
    api('POST', '/api/users', {'usuario': 'lola', 'nombre': 'Lola Oficina', 'role': 'operador', 'clave': 'lola1234'}, TA)
    st, j = api('POST', '/api/olt/token', {}, TA); TK = j['token']
    hoy = time.strftime('%Y-%m-%d')
    mp = [{'sn': 'TPLGMAPA%04d' % (1000 + i), 'port': '2/%d' % i} for i in range(1, 21)]
    api('POST', '/api/olt/ingest', {'lect': [], 'mapa': mp, 'off': []}, TK)
    api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'n1': {'tipo': 'nap', 'nombre': 'PON2 N2 · Caja 1/4', 'puertos': 8, 'creado': 1, 'mod': 1}, 'n2': {'tipo': 'nap', 'nombre': 'Caja vacía', 'puertos': 8, 'creado': 1, 'mod': 1}}}}, TA)
    cli = lambda i, n, pu, **x: api('PATCH', '/api/doc/clientes/' + shard(i), {'data': {'items': {i: dict({'nombre': n, 'estado': 'activo', 'dir': 'Calle ' + i, 'alta': hoy, 'nap': 'n1', 'napPuerto': pu}, **x)}}}, TA)
    cli('a1', 'Aballay Carlos', '1', equipo='TPLGMAPA1001')
    cli('b2', 'Benítez Rosa', '2', equipo='TPLGMAPA1002')     # señal mala (peor que -27)
    cli('c3', 'Cejas Juan', '4', equipo='TPLGAPAGA0003')       # la OLT la ve pero no recibe señal
    cli('d4', 'Díaz Marta', '5')                                # sin la ONU cargada
    cli('e5', 'Escudero Pablo', '6', equipo='TPLGMAPA1005')    # no contesta nunca
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'pedro', 'pedro123')

        # 1) el botón está en la ficha de la caja con clientes
        await pg.evaluate("openRed('n1')"); await pg.wait_for_selector('[data-act=potencia]')
        tx = await pg.inner_text('[data-act=potencia]')
        check('la ficha de la caja tiene el botón «Leer potencia de la caja»', 'Leer potencia de la caja' in tx, tx)
        await pg.screenshot(path=OUT + '/caja_boton.png')

        # 2) un toque pide todas: llega un pedido por cada ONU cargada y cada una se contesta distinto
        def resp(ped):
            sn = ped['sn']
            if sn == 'TPLGMAPA1001': api('POST', '/api/olt/ingest', {'lect': [{'sn': sn, 'rx': -20.5, 'port': '2/1', 'name': 'Aballay'}]}, TK)
            elif sn == 'TPLGMAPA1002': api('POST', '/api/olt/ingest', {'lect': [{'sn': sn, 'rx': -28.4, 'port': '2/2', 'name': 'Benitez'}]}, TK)
            elif sn == 'TPLGAPAGA0003': api('POST', '/api/olt/ingest', {'fallo': [{'k': sn, 'motivo': 'sin-potencia'}]}, TK)
            # TPLGMAPA1005 no se contesta
        tarea = asyncio.ensure_future(lector_async(TK, cuantos=4, resp=resp))
        await pg.click('[data-act=potencia]')
        await pg.wait_for_selector('#sc-l')
        await pg.wait_for_function("document.querySelector('#sc-r').textContent.includes('leída')", timeout=90000)
        ped = await tarea
        sns = sorted(x['sn'] for x in ped)
        check('el lector recibe un pedido por cada ONU de la caja y ninguno por la que no tiene serie', sns == ['TPLGAPAGA0003', 'TPLGMAPA1001', 'TPLGMAPA1002', 'TPLGMAPA1005'], sns)
        fila = lambda cid: pg.inner_text('[data-sc="%s"]' % cid)
        a, b, c, d, e = [await fila(x) for x in ('a1', 'b2', 'c3', 'd4', 'e5')]
        check('muestra la potencia del primero, con su puerto', 'Puerto 1' in a and 'Aballay' in a and '-20.5 dBm' in a, a)
        check('marca la potencia mala', '-28.4 dBm' in b, b)
        cls_b = await pg.get_attribute('[data-sc="b2"] .chip', 'class'); cls_a = await pg.get_attribute('[data-sc="a1"] .chip', 'class')
        check('la mala se pinta en rojo y la buena no', 'bad' in cls_b and 'bad' not in cls_a, (cls_a, cls_b))
        check('la ONU apagada dice que no hay señal', 'Sin señal' in c, c)
        check('el cliente sin ONU cargada lo dice y no se queda esperando', 'MAC' in d, d)
        check('la que no contestó dice que no llegó', 'No llegó' in e, e)
        resu = await pg.inner_text('#sc-r')
        check('el resumen cuenta las leídas y las malas', resu.startswith('2 de 5') and '1 con mala señal' in resu, resu)
        check('«Leer de nuevo» queda disponible', await pg.locator('#sc-de').is_enabled())
        await pg.screenshot(path=OUT + '/caja_resultado.png')
        st, j = api('GET', '/api/olt/cliente/a1', None, TA)
        check('la lectura quedó guardada como cualquier otra', j['rx'] == -20.5, j)

        # 3) al cerrar vuelve a la ficha de la caja
        await pg.evaluate("closeModal()")
        await pg.wait_for_selector('[data-act=potencia]', timeout=4000)
        check('al cerrar vuelve a la ficha de la caja', True)
        await pg.evaluate("closeModal()")

        # 4) caja sin clientes: no hay botón
        await pg.evaluate("openRed('n2')"); await pg.wait_for_selector('[role=dialog] h2')
        check('una caja sin clientes no ofrece el botón', await pg.locator('[data-act=potencia]').count() == 0)
        await pg.evaluate("closeModal()")

        # 5) lector desconectado: se dice enseguida
        await pg.route('**/api/olt/leer-ahora', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'ok': True, 'desde': int(time.time() * 1000), 'sn': 'X', 'port': '2/1', 'buscando': False, 'lector': {'en_linea': False, 'hace': 420}})))
        await pg.evaluate("openRed('n1')"); await pg.wait_for_selector('[data-act=potencia]')
        t0 = time.time(); await pg.click('[data-act=potencia]')
        await pg.wait_for_function("document.querySelector('#sc-r').textContent.includes('lector')", timeout=15000)
        tx = await pg.inner_text('#sc-r')
        check('con el lector caído lo dice enseguida y con hace cuánto', time.time() - t0 < 12 and '7 min' in tx, tx)
        await pg.unroute('**/api/olt/leer-ahora')
        await pg.evaluate("closeModal()")
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
