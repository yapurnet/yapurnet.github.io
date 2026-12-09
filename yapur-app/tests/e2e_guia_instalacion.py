# Guía de instalación para el técnico: según sea fibra o antena le pregunta por la caja (fibra) o por el nodo (antena),
# le dice qué red de IP corresponde (PON 1 → 10.20.41.X … Central 192.168.100.X, FM .101, Bomberos .102, Leo .103) y le sugiere la IP libre.
import asyncio, json, os, sys, time, urllib.request, urllib.error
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
async def guia(pg): return await pg.inner_text('#cf-guia')
async def guia_ip(pg):
    if await pg.query_selector('#cf-guia [data-g=ver-ip]'): await pg.click('#cf-guia [data-g=ver-ip]')
    await pg.wait_for_selector('#cf-guia [data-g=ip]', timeout=8000)
    return await pg.inner_text('#cf-guia')

async def main():
    hoy = time.strftime('%Y-%m-%d'); cur = time.strftime('%Y-%m')
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'pedro', 'nombre': 'Pedro', 'role': 'tecnico', 'clave': 'pedro123', 'permisos': {'clientesTodos': True}}, TA)
    api('POST', '/api/users', {'usuario': 'juan', 'nombre': 'Juan', 'role': 'tecnico', 'clave': 'juan1234'}, TA)
    st, ul = api('GET', '/api/users', token=TA)
    pedro = next(u for u in ul['users'] if u['usuario'] == 'pedro'); juan = next(u for u in ul['users'] if u['usuario'] == 'juan')
    # una caja NAP con dos clientes del PON 3, y clientes de antena en Leo y FM (uno de baja: su IP queda libre)
    api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'n1': {'tipo': 'nap', 'nombre': 'N3 · Caja 1/4 pon 43', 'puertos': 8, 'lat': -28.4601, 'lng': -62.8301, 'creado': 1, 'mod': 1},
        'n2': {'tipo': 'nap', 'nombre': 'N9 · Caja lejana', 'puertos': 8, 'lat': -28.50, 'lng': -62.90, 'creado': 1, 'mod': 1},
        'n3': {'tipo': 'nap', 'nombre': 'N5 · Caja sin ubicación', 'puertos': 8, 'creado': 1, 'mod': 1}}}}, TA)
    def cli(cid, nombre, **kw):
        d = {'nombre': nombre, 'estado': 'activo', 'dir': 'Calle ' + cid, 'loc': 'Añatuya', 'tel': '3844000000', 'creado': 1, 'mod': 1}; d.update(kw)
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: d}}}, TA)
    cli('a1', 'Fibra Uno', tec='fibra', ip='10.20.43.2', nodo='PON_3_OLT_1', nap='n1', napPuerto=1)
    cli('a2', 'Fibra Dos', tec='fibra', ip='10.20.43.3', nodo='PON_3_OLT_1', nap='n1', napPuerto=2)
    cli('w1', 'Antena Uno', tec='wireless', ip='192.168.103.2', nodo='NODO LEO')
    cli('w2', 'Antena Dos', tec='wireless', ip='192.168.103.3', nodo='NODO LEO')
    cli('w3', 'Antena Baja', tec='wireless', ip='192.168.103.4', nodo='NODO LEO', estado='baja')
    cli('w4', 'Antena FM', tec='wireless', ip='192.168.101.3', nodo='FM')
    cli('w5', 'Antena Central', tec='wireless', ip='192.168.100.2', nodo='Central')
    cli('g', 'Rosa Gómez', estado='pendiente', lat=-28.4602, lng=-62.8302)
    cli('h', 'Ana Herrera', estado='pendiente')
    # un router que ve la IP 192.168.103.4 en una cola, aunque ninguna ficha la tenga (el cliente de baja ya no está, pero la cola sigue)
    st, rj = api('POST', '/api/routers', {'nombre': 'LEO06', 'kinds': ['q']}, TA)
    ing = urllib.request.Request(BASE + '/api/router/ingest?run=r1&part=1&fin=1', method='POST', data=b'#\tLEO06\t7.15\nQ\tConexion sin ficha\t192.168.103.4/32\t10M/10M\tfalse\tnone\t\n#\tfin\n', headers={'Content-Type': 'text/plain', 'Authorization': 'Bearer ' + rj['token']})
    urllib.request.urlopen(ing, timeout=20).read()
    api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {
        'o1': {'tipo': 'instalacion', 'clientId': 'g', 'estado': 'pendiente', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': pedro['id']},
        'o2': {'tipo': 'instalacion', 'clientId': 'h', 'estado': 'pendiente', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': juan['id']}}}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'pedro', 'pedro123')
        await pg.click('#tabs [data-tab=ordenes]'); await pg.wait_for_selector('[data-oid="o1"]')
        av = await pg.inner_text('[data-oid="o1"] [data-guia-orden]')
        check('la orden de instalación avisa antes de instalar qué falta cargar', 'Antes de instalar' in av and 'definir si es por fibra o por antena' in av and 'caja NAP' not in av, av)
        await pg.click('[data-oid="o1"] [data-guia-orden] [data-oact=guia]'); await pg.wait_for_selector('#cf-guia', timeout=5000)
        t = await guia(pg)
        check('al abrir pregunta si es por fibra o por antena', 'fibra o por antena' in t and 'Fibra óptica' in t and 'Antena wireless' in t, t)

        # ---- antena ----
        await pg.click('#cf-guia [data-g=tec][data-v=wireless]')
        check('al elegir antena se completa la tecnología', await pg.input_value('#cf-tec') == 'wireless')
        t = await guia(pg)
        check('pregunta a qué nodo apunta, con los 4 nodos', 'nodo apunta la antena' in t and all(x in t for x in ['Central', 'Leo', 'FM', 'Bomberos']), t)
        await pg.click('#cf-guia [data-g=zona][data-v=leo]')
        check('al elegir Leo pone el nodo que ya usan los clientes de Leo', await pg.input_value('#cf-nodo') == 'NODO LEO', await pg.input_value('#cf-nodo'))
        t = await guia(pg)
        check('antes de llegar a la casa no pide la IP: avisa que va con la antena conectada', 'con la antena conectada' in t and 'cargar la IP' not in t and await pg.query_selector('#cf-guia [data-g=ip]') is None, t)
        check('y no la cuenta entre lo que falta', 'Por ahora no falta nada' in t, t)
        t = await guia_ip(pg)
        check('muestra la red de Leo (192.168.103.X)', '192.168.103.X' in t, t)
        check('sugiere la primera libre mirando también al router: la .4 la ve una cola del router sin ficha, así que ofrece la .5', 'Usar la IP libre 192.168.103.5' in t and 'lista del router' in t, t)
        await pg.click('#cf-guia [data-g=ip]')
        check('al tocarla la carga en el campo IP', await pg.input_value('#cf-ip') == '192.168.103.5', await pg.input_value('#cf-ip'))
        t = await guia(pg)
        check('con nodo e IP de antena queda «datos técnicos completos»', 'Datos técnicos completos' in t, t)
        await pg.click('#cf-guia [data-g=zona][data-v=fm]')
        t = await guia_ip(pg)
        check('si cambia de nodo avisa que la IP es de otro y ofrece la libre del nodo elegido (FM: la .2, hay un hueco)', 'el nodo dice FM y la IP es de Leo' in t and 'Usar la IP libre 192.168.101.2' in t, t)
        await pg.select_option('#cf-nodo-sel', 'NODO LEO'); await pg.fill('#cf-ip', '192.168.100.9')
        t = await guia(pg)
        check('si el nodo dice una cosa y la IP otra, lo marca', 'Ojo' in t and 'Leo' in t and 'Central' in t, t)

        # ---- fibra ----
        await pg.select_option('#cf-tec', 'fibra')
        t = await guia(pg)
        check('al pasar a fibra, sin caja, sugiere designar una', 'todavía no tiene caja NAP' in t and 'Designá una' in t and 'Elegir de la lista' in t, t)
        check('ya no le manda a preguntar a la oficina', 'Pedile a la oficina' not in t, t)
        check('el sistema mira solo cuál es la más cercana con lugar (la lejana y la que no tiene ubicación no)', 'N3 · Caja 1/4 pon 43' in t and 'N9' not in t and 'N5' not in t and 'Usar la más cercana' in t, t)
        check('y avisa que esa IP es de antena', 'es de una antena' in t, t)
        await pg.fill('#cf-geo', '-28.60, -62.95')
        t = await guia(pg)
        check('si la caja más cercana queda lejos, avisa que puede faltar la de esa zona', 'Queda lejos' in t and 'falte cargar la caja de esta zona' in t, t)
        await pg.fill('#cf-geo', '-28.4602, -62.8302')
        # una caja sin ubicación: el sistema lo detecta y deja geolocalizarla ahí mismo
        await pg.select_option('#cf-nap', 'n3')
        t = await guia(pg)
        check('con una caja sin ubicación lo detecta y ofrece geolocalizarla', 'Caja: N5' in t and 'no está geolocalizada' in t and 'Estoy frente a la caja' in t, t)
        check('y el aviso lo cuenta entre lo que falta', 'geolocalizar la caja' in t, t)
        await pg.click('#cf-guia [data-g=caja-geo]')
        await pg.wait_for_timeout(300); await pg.context.set_geolocation({'latitude': -28.46, 'longitude': -62.83, 'accuracy': 8})   # el GPS de mentira entrega la lectura
        await pg.wait_for_selector('#cf-guia [data-g=caja-geo-ok]', timeout=15000)
        t = await guia(pg)
        check('toma el GPS y muestra la precisión y la distancia a la casa antes de guardar', 'Tomé tu ubicación' in t and 'de la casa del cliente' in t and 'Guardar como ubicación de la caja' in t, t)
        check('todavía no la guardó', not await pg.evaluate("hasGeo(S.red.get('n3'))"))
        await pg.click('#cf-guia [data-g=caja-geo-ok]')
        await pg.wait_for_function("hasGeo(S.red.get('n3'))", timeout=8000)
        t = await guia(pg)
        check('al guardar queda geolocalizada y la advertencia desaparece', 'Caja: N5' in t and 'no está geolocalizada' not in t, t)
        await pg.select_option('#cf-nap', '')
        t = await guia(pg)
        check('sin caja vuelve a sugerir designar una (ahora el sistema ve las dos cajas con ubicación)', 'todavía no tiene caja NAP' in t and 'Usar la más cercana' in t, t)
        await pg.click('#cf-guia [data-g=caja-usar]')
        check('«Usar esa caja» la elige en el campo', await pg.input_value('#cf-nap') == 'n1', await pg.input_value('#cf-nap'))
        t = await guia(pg)
        check('muestra la caja elegida, dice que falta el puerto y de qué PON es', 'Caja: N3' in t and 'Falta el puerto' in t and 'PON 3' in t, t)
        await pg.click('#cf-guia [data-g=zona][data-v=pon3]')
        check('«Usar PON 3» pone el nodo de ese PON', await pg.input_value('#cf-nodo') == 'PON_3_OLT_1', await pg.input_value('#cf-nodo'))
        t = await guia_ip(pg)
        check('sugiere la IP libre de 10.20.43.X (la .2 y la .3 están usadas)', '10.20.43.X' in t and 'Usar la IP libre 10.20.43.4' in t, t)
        await pg.click('#cf-guia [data-g=ip]')
        await pg.fill('#cf-nap-puerto', '5')
        t = await guia(pg)
        check('con caja, puerto, PON e IP queda completo', 'Datos técnicos completos' in t and 'puerto 5' in t, t)
        await pg.click('#cform button[type=submit]')
        await pg.wait_for_function("S.clientes.get('g').tec==='fibra'", timeout=8000)
        c = await pg.evaluate("(()=>{const c=S.clientes.get('g');return {tec:c.tec,nodo:c.nodo,ip:c.ip,nap:c.nap,p:c.napPuerto}})()")
        check('se guardó lo que la guía fue completando', c == {'tec': 'fibra', 'nodo': 'PON_3_OLT_1', 'ip': '10.20.43.4', 'nap': 'n1', 'p': 5}, c)
        try: await pg.wait_for_function("!document.querySelector('[data-oid=\"o1\"] [data-guia-orden]')", timeout=5000)
        except Exception: pass
        check('la orden ya no avisa que falta nada', await pg.query_selector('[data-oid="o1"] [data-guia-orden]') is None, await pg.inner_text('[data-oid="o1"]'))
        await pg.close()

        # ---- un técnico que no ve todos los clientes: no se le inventa una IP ----
        pj = await entrar(br, 'juan', 'juan1234')
        await pj.click('#tabs [data-tab=ordenes]'); await pj.wait_for_selector('[data-oid="o2"]')
        await pj.click('[data-oid="o2"] [data-guia-orden] [data-oact=guia]'); await pj.wait_for_selector('#cf-guia', timeout=5000)
        await pj.click('#cf-guia [data-g=tec][data-v=wireless]'); await pj.click('#cf-guia [data-g=zona][data-v=central]')
        t = await guia_ip(pj)
        check('aunque no vea todos los clientes, el servidor le sugiere la IP libre (la .2 está usada)', '192.168.100.X' in t and 'Usar la IP libre 192.168.100.3' in t, t)

        await pj.click('#cf-guia [data-g=tec][data-v=fibra]') if False else await pj.select_option('#cf-tec', 'fibra')
        t = await guia(pj)
        check('si el cliente no tiene ubicación, le pide cargarla para sugerir la caja más cercana', 'Cargá la ubicación del cliente' in t, t)

        # ---- en la casa del cliente («Llegué, empiezo») y al terminar: ahí sí se pide la IP ----
        cli('k', 'Julio Kramer', estado='pendiente', tec='fibra', nodo='PON_3_OLT_1', nap='n1', napPuerto=6, lat=-28.4603, lng=-62.8303)
        api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {'o3': {'tipo': 'instalacion', 'clientId': 'k', 'estado': 'en_camino', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': juan['id']}}}}, TA)
        await pj.evaluate("closeModal()")
        await pj.click('#tabs [data-tab=ordenes]'); await pj.wait_for_selector('[data-oid="o3"] [data-oact=next]', timeout=10000)
        check('en camino y con lo demás cargado, la tarjeta no pide nada', await pj.query_selector('[data-oid="o3"] [data-guia-orden]') is None)
        await pj.click('[data-oid="o3"] [data-oact=next]')
        await pj.wait_for_selector('[data-oid="o3"] [data-pasos]', timeout=8000)
        av = await pj.inner_text('[data-oid="o3"] [data-pasos]')
        check('al tocar «Llegué, empiezo» la tarjeta pasa a las etapas (la casa y la caja ya están)', 'paso 3 de 6' in av and 'El tendido de la fibra' in av, av)
        check('y ya no muestra la lista larga de lo que falta', await pj.query_selector('[data-oid="o3"] [data-guia-orden]') is None)
        await pj.evaluate("GUIA_FORZAR='k';openClientForm('k');guiaMostrar()"); await pj.wait_for_selector('#cf-guia [data-g=pasos]', timeout=8000)
        g = await guia(pj)
        check('la ficha no se salta las etapas: dice que va paso a paso y en cuál está', 'va paso a paso' in g and 'paso 3 de 6' in g and 'El tendido de la fibra' in g, g)
        check('no deja elegir el PON ni ofrece la IP libre en la ficha', await pj.query_selector('#cf-guia [data-g=ver-ip]') is None and await pj.query_selector('#cf-guia [data-g=ip]') is None and await pj.query_selector('#cf-guia [data-g=zona]') is None and 'IP libre' not in g, g)
        await pj.click('#cf-guia [data-g=pasos]'); await pj.wait_for_selector('#ps-panel', timeout=8000)
        check('«Seguir los pasos» abre las etapas de la orden', await pj.query_selector('#cform') is None and 'tendido' in (await pj.inner_text('#ps-panel')).lower(), await pj.inner_text('#ps-panel'))
        await pj.evaluate("closeModal()")
        await pj.click('[data-oid="o3"] [data-oact=next]'); await pj.wait_for_selector('#fform #ff-ip')
        await pj.wait_for_timeout(400)
        sug = await pj.inner_text('#ff-ip-sug')
        check('al terminar la orden de fibra no se sugiere ninguna IP: la toma la ONU y la oficina la ve al levantarla', await pj.query_selector('#ff-ip-sug [data-g=ip]') is None and 'la toma la ONU' in sug, sug)
        await pj.fill('#ff-ip', '10.20.43')
        await pj.click('#fform button[type=submit]'); await pj.wait_for_timeout(500)
        check('una IP mal escrita no deja cerrar', await pj.query_selector('#fform') is not None)
        sug = '10.20.43.9'
        await pj.fill('#ff-ip', sug)
        if await pj.query_selector('#ff-motivo'): await pj.select_option('#ff-motivo', index=1)
        await pj.click('#fform button[type=submit]'); await pj.wait_for_selector('#fform', state='detached', timeout=10000)
        guardada = ''
        for _ in range(40):
            st, d = api('GET', '/api/doc/clientes/' + shard('k'), token=TA)
            guardada = (d.get('data', d).get('items', {}).get('k', {})).get('ip', '')
            if guardada: break
            time.sleep(0.2)
        check('la IP queda guardada en la ficha (aun para un técnico que no ve todos los clientes)', guardada == sug, guardada)

        # ---- la oficina, con un cliente activo, no ve la guía ----
        po = await entrar(br, 'mauro', 'claveSegura1')
        await po.evaluate("openClientForm('a1')"); await po.wait_for_selector('#cform')
        check('al editar un cliente ya instalado no aparece la guía', await po.query_selector('#cf-guia') is None)
        await po.evaluate("closeModal(); openClientForm('h')"); await po.wait_for_selector('#cform')
        check('al editar uno por instalar sí', await po.query_selector('#cf-guia') is not None)

        # ---- datos del cliente: ubicación, teléfono, calle, plan, DNI y (en la casa) la serie de la ONU ----
        cli('m', 'Mara Sin Datos', estado='pendiente', tel='', dir='', tec='fibra', nodo='PON_3_OLT_1', nap='n1', napPuerto=7)
        api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {'o4': {'tipo': 'instalacion', 'clientId': 'm', 'estado': 'pendiente', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': juan['id']}}}}, TA)
        pj = await entrar(br, 'juan', 'juan1234')
        await pj.click('#tabs [data-tab=ordenes]'); await pj.wait_for_selector('[data-oid="o4"] [data-guia-orden]', timeout=10000)
        av = await pj.inner_text('[data-oid="o4"] [data-guia-orden]')
        check('la tarjeta avisa que falta geolocalizar al cliente', 'geolocalizar al cliente' in av and 'Antes de instalar' in av, av)
        check('al técnico no le pide el DNI ni el plan, que no carga', 'DNI' not in av and 'plan' not in av.lower(), av)
        await pj.click('[data-oid="o4"] [data-guia-orden] [data-oact=guia]'); await pj.wait_for_selector('#cf-guia', timeout=5000)
        t = await guia(pj)
        check('la guía tiene un bloque «Datos del cliente» con lo que falta', 'Datos del cliente' in t and 'Falta: geolocalizar al cliente' in t and 'Estoy en la casa: tomar la ubicación' in t, t)
        check('no pide la serie de la ONU antes de llegar', 'serie de la ONU' not in t, t)
        await pj.click('#cf-guia [data-g=cli-gps]')
        await pj.wait_for_timeout(300); await pj.context.set_geolocation({'latitude': -28.4601, 'longitude': -62.8301, 'accuracy': 8})
        await pj.wait_for_function("(document.querySelector('#cf-geo')||{}).value", timeout=15000)
        await pj.wait_for_function("!document.querySelector('#cf-guia').innerText.includes('geolocalizar al cliente')", timeout=5000)
        t = await guia(pj)
        check('con el botón del GPS carga la ubicación en la ficha y deja de faltar', await pj.input_value('#cf-geo') != '' and 'geolocalizar al cliente' not in t and 'Estoy en la casa' not in t, t)
        check('lo demás que le falta (la calle) sigue marcado', 'cargar la calle y el número' in t, t)
        await pj.fill('#cf-dir', 'San Martín 100')
        if await pj.query_selector('#cf-tel'): await pj.fill('#cf-tel', '3844123456')
        t = await guia(pj)
        check('al completar la calle (y el teléfono, si lo ve) queda «Datos del cliente completos»', 'Datos del cliente completos' in t, t)
        await pj.evaluate("closeModal()")

        po = await entrar(br, 'mauro', 'claveSegura1')
        await po.evaluate("openClientForm('m')"); await po.wait_for_selector('#cf-guia', timeout=5000)
        t = await guia(po)
        check('la oficina ve todo lo que falta: ubicación, teléfono, calle, plan y DNI', all(x in t for x in ['geolocalizar al cliente', 'cargar el teléfono', 'cargar la calle y el número', 'elegir el plan', 'cargar el DNI']), t)
        await po.click('#cf-guia [data-g=ir][data-v=cf-tel]')
        check('«Teléfono» lleva al campo', await po.evaluate("document.activeElement && document.activeElement.id") == 'cf-tel')
        await po.fill('#cf-tel', '3844123456')
        t = await guia(po)
        check('al cargar el teléfono deja de faltar', 'cargar el teléfono' not in t and 'cargar la calle y el número' in t, t)
        await po.fill('#cf-dir', 'San Martín 100'); await po.fill('#cf-dni', '28354900'); await po.select_option('#cf-plan', index=1) if await po.eval_on_selector('#cf-plan', 'e=>e.options.length') > 1 else None
        t = await guia(po)
        check('y lo mismo con la calle y el DNI', 'cargar la calle y el número' not in t and 'cargar el DNI' not in t, t)
        await po.evaluate("closeModal()")
        await br.close()
    check('sin errores de página', not ERR, ERR)
    sys.exit(0 if all(res) else 1)
asyncio.run(main())
