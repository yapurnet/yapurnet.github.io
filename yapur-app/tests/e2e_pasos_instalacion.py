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
    await ctx.add_init_script("try{localStorage.setItem('ordDet','1')}catch(e){}")   # estas pruebas trabajan con las tarjetas completas de las órdenes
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
    st, lg = api('POST', '/api/login', {'usuario': 'juan', 'clave': 'juan1234'}); TJ = lg.get('token')
    api('PATCH', '/api/doc/red/puntos', {'data': {'items': {
        'n3': {'tipo': 'nap', 'nombre': 'N3 · Caja del PON 3', 'ref': 'Poste frente a la plaza', 'puertos': 8, 'lat': -28.4601, 'lng': -62.8301, 'creado': 1, 'mod': 1},
        'n4': {'tipo': 'nap', 'nombre': 'N4 · Caja del PON 4', 'puertos': 8, 'lat': -28.4602, 'lng': -62.8302, 'creado': 1, 'mod': 1},
        'n9': {'tipo': 'nap', 'nombre': 'N9 · Caja sin ubicar', 'puertos': 2, 'creado': 1, 'mod': 1}}}}, TA)
    def cli(cid, nombre, **kw):
        d = {'nombre': nombre, 'estado': 'activo', 'loc': 'Añatuya', 'dir': 'Calle ' + cid, 'tel': '3844000000', 'creado': 1, 'mod': 1}; d.update(kw)
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: d}}}, TA)
    cli('a1', 'Vecino Tres', tec='fibra', ip='10.20.43.2', nodo='PON_3_OLT_1', nap='n3', napPuerto=1, lat=-28.46, lng=-62.83)
    cli('a2', 'Vecino Dos', tec='fibra', ip='10.20.43.3', nodo='PON_3_OLT_1', nap='n3', napPuerto=2, lat=-28.46, lng=-62.83)
    cli('b1', 'Vecino Cuatro', tec='fibra', ip='10.20.44.2', nodo='PON_4_OLT_1', nap='n4', napPuerto=1, lat=-28.46, lng=-62.83)
    cli('k1', 'Instalar Uno', estado='pendiente', tec='fibra', dni='30111222')
    cli('w1', 'Antena Uno', estado='pendiente', tec='wireless')
    def orden(oid, cid, tipo, estado): api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {oid: {'tipo': tipo, 'clientId': cid, 'estado': estado, 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': juan['id']}}}}, TA)
    orden('o1', 'k1', 'instalacion', 'en_curso'); orden('o2', 'w1', 'instalacion', 'en_curso')
    def cl(cid):
        st, d = api('GET', '/api/doc/clientes/' + shard(cid), token=TA); return d.get('data', d).get('items', {}).get(cid, {})
    def od(oid):
        st, d = api('GET', '/api/doc/ordenes/' + cur, token=TA); return d.get('data', d).get('items', {}).get(oid, {})
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctxm = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 900}, geolocation={'latitude': -28.46001, 'longitude': -62.83001, 'accuracy': 8}, permissions=['geolocation'])
        await ctxm.add_init_script("try{localStorage.setItem('ordDet','1')}catch(e){}")   # estas pruebas trabajan con las tarjetas completas de las órdenes
        pg = await entrar(br, 'juan', 'juan1234')
        await pg.click('#tabs [data-tab=ordenes]'); await pg.wait_for_selector('[data-oid="o1"]')
        # ---- la tarjeta ----
        card = await pg.inner_text('[data-oid="o1"] [data-pasos]')
        check('la tarjeta de la instalación dice en qué paso va', 'paso 1 de 6' in card and 'La casa del cliente' in card and 'Empezar la instalación' in card, card)
        check('y ya no muestra la lista larga de lo que falta', await pg.query_selector('[data-oid="o1"] [data-guia-orden]') is None)
        check('una antena sigue con la guía de antes', await pg.query_selector('[data-oid="o2"] [data-pasos]') is None and await pg.query_selector('[data-oid="o2"] [data-guia-orden]') is not None)
        await pg.click('[data-oid="o1"] [data-oact=pasos]'); await pg.wait_for_selector('#ps-panel')
        t = await pg.inner_text('#ps-panel')
        check('se abre en la etapa 1: la casa, con el botón de la ubicación', 'Paso 1 de 6' in t and 'encontraste la casa' in t and 'Estoy en la casa: tomar la ubicación' in t, t)
        strip = await pg.inner_text('#ps-root')
        check('muestra las seis etapas', all(x in strip for x in ['Casa', 'Caja', 'Tendido', 'Potencia', 'ONU', 'IP']), strip)
        # ---- 1. la casa ----
        await pg.click('#ps-panel [data-ps=gps-casa]')
        await pg.context.set_geolocation({'latitude': -28.46001, 'longitude': -62.83001, 'accuracy': 8})
        await pg.wait_for_selector('#ps-panel [data-ps=guardar-casa]', timeout=30000)
        check('toma la ubicación y pide confirmarla', 'Tomé tu ubicación' in await pg.inner_text('#ps-panel'))
        await pg.click('#ps-panel [data-ps=guardar-casa]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('Paso 2 de 6')", timeout=8000)
        c = cl('k1')
        check('guarda la ubicación del cliente y pasa a la caja', abs(float(c.get('lat', 0)) + 28.46001) < 1e-4 and abs(float(c.get('lng', 0)) + 62.83001) < 1e-4, c)
        # ---- 2. la caja: primero el PON, después la caja de ese PON, después el puerto ----
        t = await pg.inner_text('#ps-panel')
        check('pregunta de qué PON sale', '¿De qué PON sale?' in t and await pg.locator('#ps-panel [data-ps=pon]').count() == 8, t)
        await pg.click('#ps-panel [data-ps=pon][data-v=pon3]')
        await pg.wait_for_selector('#ps-panel .gcaja')
        check('guarda el PON en el cliente', cl('k1').get('nodo') == 'PON_3_OLT_1', cl('k1'))
        nombres = await pg.eval_on_selector_all('#ps-panel .gcaja .gc-n', 'o => o.map(x => x.textContent)'); txt = ' | '.join(nombres)
        t = await pg.inner_text('#ps-panel')
        check('la lista de cajas es solo la del PON 3 (y la que no tiene PON), cada una con su referencia', 'N3 · Caja del PON 3' in txt and 'N9 · Caja sin ubicar' in txt and 'N4 · Caja del PON 4' not in txt and 'Poste frente a la plaza' in t, nombres)
        check('ya no hay lista desplegable ni forma de ver las cajas de todos los PON', await pg.query_selector('#ps-nap') is None and await pg.query_selector('[data-nap-pon]') is None and 'Ver las' not in t, t)
        rec = await pg.inner_text('#ps-panel .gcaja.rec')
        check('marca la más cercana con lugar', 'N3 · Caja del PON 3' in rec and 'La más cercana' in rec, rec)
        await pg.click('#ps-panel .gcaja.rec')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('¿Qué puerto usaste?')", timeout=8000)
        t = await pg.inner_text('#ps-panel')
        check('con la caja elegida muestra los 8 puertos: el 1 y el 2 ocupados y del 3 al 8 libres', 'Tocá el número' in t and await pg.locator('#ps-panel .gpuerto').count() == 8 and await pg.locator('#ps-panel .gpuerto.usado[disabled]').count() == 2 and await pg.locator('#ps-panel .gpuerto:not(.usado)').count() == 6, t)
        await pg.evaluate("document.querySelector('#ps-panel .gpuerto.usado').click()")   # un puerto ocupado está apagado: tocarlo no hace nada
        await pg.wait_for_timeout(500)
        check('no deja usar un puerto que ya tiene otro cliente', cl('k1').get('napPuerto') in (None, ''), cl('k1'))
        await pg.click('#ps-panel [data-ps=puerto][data-v="3"]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('Paso 3 de 6')", timeout=8000)
        c = cl('k1')
        check('guarda caja y puerto y pasa al tendido', c.get('nap') == 'n3' and str(c.get('napPuerto')) == '3', c)
        # ---- 3. el tendido ----
        t = await pg.inner_text('#ps-panel')
        check('el tendido pide hacerlo y confirmarlo', 'Hacé el tendido' in t and 'N3 · Caja del PON 3' in t and 'puerto 3' in t and 'Tendido hecho' in t, t)
        await pg.click('#ps-panel [data-ps=tendido]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('Paso 4 de 6')", timeout=8000)
        check('lo anota en la orden', bool(od('o1').get('etpTend')), od('o1'))
        # ---- 4. la potencia ----
        await pg.fill('#ps-pot', '5'); await pg.click('#ps-panel [data-ps=potencia]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('en negativo')", timeout=5000)
        check('una potencia que no es negativa no se guarda', not od('o1').get('etpPot'))
        await pg.fill('#ps-pot', '-29,5')
        await pg.wait_for_function("document.querySelector('#ps-pot-st').textContent.includes('peor que')", timeout=8000)
        check('si es peor que el límite avisa que revise conectores y fibra', 'revisá los conectores' in await pg.inner_text('#ps-pot-st'))
        await pg.fill('#ps-pot', '-19,5'); await pg.click('#ps-panel [data-ps=potencia]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('Paso 5 de 6')", timeout=8000)
        h = [x for x in (cl('k1').get('hist') or []) if x.get('t') == 'potencia']
        check('la medida queda en el historial del cliente, con quién la tomó', len(h) == 1 and h[0]['f'] == await pg.evaluate('todayStr()') and '-19,5 dBm' in h[0]['d'] and 'medida con medidor' in h[0]['d'] and 'Juan Tecnico' in h[0]['d'], h)
        check('y en la orden', od('o1').get('etpPot') and od('o1').get('etpPotRx') == -19.5, od('o1'))
        # ---- 5. la ONU ----
        t = await pg.inner_text('#ps-panel')
        check('pide directamente la MAC de la ONU, antes de conectarla (instrucción corta)', 'MAC de la ONU' in t and '12 letras y números' in t and 'Paso 1' not in t and await pg.locator('#ps-sn').count() == 1, t)
        if os.environ.get('VIS_OUT'): await pg.evaluate("document.querySelector('#ps-panel').scrollIntoView({block:'start'})"); await pg.wait_for_timeout(400); await pg.screenshot(path=os.path.join(os.environ['VIS_OUT'], 'onu_paso1.png'))
        await pg.fill('#ps-sn', 'abc'); await pg.wait_for_timeout(150)
        check('mientras escribe dice cuántos caracteres faltan', 'Faltan 9 caracteres' in await pg.inner_text('#ps-sn-st'), await pg.inner_text('#ps-sn-st'))
        await pg.click('#ps-panel [data-ps=serie]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('Faltan 9 caracteres')", timeout=5000)
        await pg.fill('#ps-sn', 'Mercusys MF30G'); await pg.click('#ps-panel [data-ps=serie]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('nombre o el modelo')", timeout=5000)
        if os.environ.get('VIS_OUT'): await pg.evaluate("document.querySelector('#ps-panel').scrollIntoView({block:'start'})"); await pg.wait_for_timeout(400); await pg.screenshot(path=os.path.join(os.environ['VIS_OUT'], 'onu_error.png'))
        check('el nombre del equipo no se guarda como serie', not cl('k1').get('equipo'), cl('k1'))
        await pg.fill('#ps-sn', 'tplg c70a-d1b2'); await pg.click('#ps-panel [data-ps=serie]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('Esa es la serie')", timeout=5000)
        check('la serie no se acepta: pide la MAC', not cl('k1').get('equipo'), cl('k1'))
        await pg.fill('#ps-sn', '6c 5a-c7:0a d1b2'); await pg.wait_for_timeout(150)
        check('una MAC buena se ve como correcta mientras escribe', '✔' in await pg.inner_text('#ps-sn-st'), await pg.inner_text('#ps-sn-st'))
        await pg.click('#ps-panel [data-ps=serie]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('¿Es esta la MAC')", timeout=8000)
        t4 = await pg.inner_text('#ps-panel')
        if os.environ.get('VIS_OUT'): await pg.evaluate("document.querySelector('#ps-panel').scrollIntoView({block:'start'})"); await pg.wait_for_timeout(400); await pg.screenshot(path=os.path.join(os.environ['VIS_OUT'], 'onu_paso4.png'))
        check('lo muestra grande ordenado (con dos puntos) para compararlo con la etiqueta y todavía no lo guardó', '6C:5A:C7:0A:D1:B2' in t4 and not cl('k1').get('equipo'), [t4, cl('k1')])
        await pg.click('#ps-panel [data-ps=serie-corregir]'); await pg.wait_for_selector('#ps-sn', timeout=5000)
        check('«No: corregir» vuelve a escribir el código', await pg.locator('#ps-sn').count() == 1 and not cl('k1').get('equipo'))
        await pg.fill('#ps-sn', '6c5ac70ad1b2'); await pg.click('#ps-panel [data-ps=serie]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('¿Es esta la MAC')", timeout=8000)
        await pg.click('#ps-panel [data-ps=serie-ok]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('Conectá la ONU')", timeout=8000)
        check('guarda la MAC en mayúsculas y con dos puntos', cl('k1').get('equipo') == '6C:5A:C7:0A:D1:B2', cl('k1'))
        check('pregunta si ya está conectada', '¿Ya está conectada?' in await pg.inner_text('#ps-panel'))
        await pg.click('#ps-panel [data-ps=onu]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('Esperando que la oficina levante la ONU')", timeout=8000)
        o = od('o1')
        check('avisa en la orden que la ONU está conectada y queda esperando', bool(o.get('etpOnu')) and not o.get('etpLev'), o)
        check('el técnico no puede marcar la ONU como levantada (solo la oficina)', api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {'o1': {'etpLev': 123}}}}, TJ)[0] == 403 and not od('o1').get('etpLev'))
        check('ni tiene el botón', await pg.locator('#ps-panel [data-ps=lev]').count() == 0)
        # ---- la oficina levanta la ONU ----
        pm = await entrar(br, 'mauro', 'claveSegura1')
        await pm.click('#tabs [data-tab=ordenes]'); await pm.wait_for_selector('[data-oid="o1"] [data-lev]')
        lv = await pm.inner_text('[data-oid="o1"] [data-lev]')
        check('la oficina ve el aviso con el cliente, la serie, el PON y la caja', 'falta levantarla' in lv and 'Instalar Uno' in lv and '6C:5A:C7:0A:D1:B2' in lv and 'PON_3_OLT_1' in lv and 'N3 · Caja del PON 3' in lv, lv)
        await pm.click('[data-oid="o1"] [data-oact=lev]')
        await pm.wait_for_function("!document.querySelector('[data-oid=\"o1\"] [data-lev]')", timeout=8000)
        check('al levantarla queda anotado', bool(od('o1').get('etpLev')), od('o1'))
        # ---- el técnico lo ve solo, sin tocar nada ----
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('La ONU ya está levantada')", timeout=15000)
        t = await pg.inner_text('#ps-panel')
        check('la pantalla del técnico sigue sola y pasa a la IP', 'Paso 6 de 6' in t and 'Todavía no hay una IP' in t and 'Terminar la orden igual' in t, t)
        # ---- 6. la IP: la oficina la carga ----
        await pm.evaluate("abrirPasos('o1')"); await pm.wait_for_selector('#ps-ip')
        await pm.fill('#ps-ip', '10.20.43.2'); await pm.click('#ps-panel [data-ps=ip]')
        await pm.wait_for_function("document.querySelector('#ps-panel').innerText.includes('ya figura en Vecino Tres')", timeout=5000)
        await pm.fill('#ps-ip', '10.20.43.57'); await pm.click('#ps-panel [data-ps=ip]')
        await pm.wait_for_function("document.querySelector('#ps-panel').innerText.includes('Instalación completa')", timeout=8000)
        check('la IP queda en la ficha y la instalación está completa', cl('k1').get('ip') == '10.20.43.57', cl('k1'))
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('Instalación completa')", timeout=15000)
        t = await pg.inner_text('#ps-panel')
        check('el técnico lo ve y puede terminar la orden', 'Terminar la orden' in t, t)
        await pg.click('#ps-panel [data-ps=terminar]'); await pg.wait_for_selector('#fform', timeout=8000)
        check('«Terminar la orden» abre el cierre de siempre', True)
        # ---- la tarjeta cuando está todo ----
        await pg.evaluate("closeModal()")
        card = await pg.inner_text('[data-oid="o1"] [data-pasos]')
        check('la tarjeta dice que está todo listo', 'todo listo' in card, card)
        await br.close()
    check('sin errores de página', not [e for e in ERR if e.startswith('PAGEERROR')], ERR)
    sys.exit(0 if all(res) else 1)
asyncio.run(main())
