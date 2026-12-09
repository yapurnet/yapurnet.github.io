# Un técnico no puede dar por hecha una instalación a medias (puerto, serie de la ONU, DNI…): se le dice qué falta y se lo lleva a completarlo.
# Al cerrarla, el cliente pasa solo de «por instalar» a «activo». La oficina, en cambio, puede cerrarla igual. Chromium real contra workerd.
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
    st, ul = api('GET', '/api/users', token=TA); juan = next(u for u in ul['users'] if u['usuario'] == 'juan')
    api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'n3': {'tipo': 'nap', 'nombre': 'N3 · Caja del PON 3', 'puertos': 8, 'lat': -28.4601, 'lng': -62.8301, 'creado': 1, 'mod': 1}}}}, TA)
    def cli(cid, nombre, **kw):
        d = {'nombre': nombre, 'estado': 'activo', 'loc': 'Añatuya', 'dir': 'Calle ' + cid, 'tel': '3844000000', 'creado': 1, 'mod': 1}; d.update(kw)
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: d}}}, TA)
    cli('a1', 'Vecino Tres', tec='fibra', ip='10.20.43.2', nodo='PON_3_OLT_1', nap='n3', napPuerto=1, lat=-28.46, lng=-62.83)
    cli('a2', 'Vecino Dos', tec='fibra', ip='10.20.43.3', nodo='PON_3_OLT_1', nap='n3', napPuerto=2, lat=-28.46, lng=-62.83)
    # Luciana: la casa está ubicada y tiene teléfono y calle, pero falta el puerto, la serie de la ONU y el DNI
    cli('l1', 'Luciana Ibáñez', estado='pendiente', tec='fibra', nodo='PON_3_OLT_1', nap='n3', lat=-28.46001, lng=-62.83001)
    cli('k2', 'Incompleto Dos', estado='pendiente', tel='', dir='')
    def orden(oid, cid): api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {oid: {'tipo': 'instalacion', 'clientId': cid, 'estado': 'en_curso', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': juan['id']}}}}, TA)
    orden('o1', 'l1'); orden('o2', 'k2')
    def cl(cid):
        st, d = api('GET', '/api/doc/clientes/' + shard(cid), token=TA); return d.get('data', d).get('items', {}).get(cid, {})
    def od(oid):
        st, d = api('GET', '/api/doc/ordenes/' + cur, token=TA); return d.get('data', d).get('items', {}).get(oid, {})
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'juan', 'juan1234')
        await pg.click('#tabs [data-tab=ordenes]'); await pg.wait_for_selector('[data-oid="o1"]')
        # ---- 1. «Terminar» con la instalación a medias ----
        await pg.click('[data-oid="o1"] [data-oact=next]'); await pg.wait_for_selector('[data-falta]', timeout=8000)
        t = await pg.inner_text('[role=dialog]')
        check('el técnico no puede terminar: dice qué falta (puerto, serie de la ONU y DNI)', 'Todavía no se puede terminar' in t and 'Elegir el puerto de la caja' in t and 'Cargar la serie de la ONU' in t and 'Cargar el DNI' in t, t)
        check('y no pide lo que ya está cargado (ubicación, teléfono, calle)', not any(x in t.lower() for x in ('ubicación', 'teléfono', 'calle')), t)
        check('no se abre el cierre y la orden sigue en curso', await pg.query_selector('#fform') is None and od('o1').get('estado') == 'en_curso' and cl('l1').get('estado') == 'pendiente')
        # ---- 2. «Completar ahora» lleva al paso a paso (falta el puerto y la serie) ----
        await pg.click('#of-falta-go'); await pg.wait_for_selector('#ps-panel', timeout=8000)
        t = await pg.inner_text('#ps-panel')
        check('«Completar ahora» abre el paso a paso, en la caja: pide el puerto', '¿Qué puerto usaste?' in t, t)
        await pg.click('#ps-panel [data-ps=puerto][data-v="5"]')
        await pg.wait_for_function("document.querySelector('#ps-panel').innerText.includes('Paso 3 de 6')", timeout=8000)
        check('el puerto queda en la ficha del cliente', cl('l1').get('napPuerto') == 5, cl('l1'))
        await pg.evaluate("closeModal()")
        # ---- 3. con el puerto y la serie cargados, solo falta el DNI: lo carga en la ficha ----
        api('PATCH', '/api/doc/clientes/' + shard('l1'), {'data': {'items': {'l1': {'equipo': 'TPLGTEST0001', 'mod': int(time.time() * 1000)}}}}, TA)
        await pg.wait_for_function("S.clientes.get('l1').equipo === 'TPLGTEST0001'", timeout=8000)
        await pg.click('[data-oid="o1"] [data-oact=next]'); await pg.wait_for_selector('[data-falta]', timeout=8000)
        t = await pg.inner_text('[data-falta]')
        check('ahora solo falta el DNI', 'Cargar el DNI' in t and 'puerto' not in t and 'serie' not in t, t)
        await pg.click('#of-falta-go'); await pg.wait_for_selector('#cform', timeout=8000)
        check('«Completar ahora» abre la ficha, con el campo del DNI', await pg.query_selector('#cf-dni') is not None and 'Pedíselo al cliente' in await pg.inner_text('#cf-dni-h'))
        await pg.fill('#cf-dni', '30111222'); await pg.click('#cform button[type=submit]')
        await pg.wait_for_function("S.clientes.get('l1').dniOk === true", timeout=8000)
        check('el DNI queda guardado para la oficina y el técnico no lo ve', cl('l1').get('dni') == '30111222' and 'dni' not in await pg.evaluate("S.clientes.get('l1')"), cl('l1'))
        await pg.wait_for_selector('#cform', state='detached', timeout=8000)
        # ---- 4. ya está todo: se abre el cierre y, al hacerlo, el cliente queda activo ----
        await pg.click('[data-oid="o1"] [data-oact=next]'); await pg.wait_for_selector('#fform', timeout=8000)
        check('con todo cargado se abre «Terminar orden»', await pg.query_selector('[data-falta]') is None)
        if await pg.query_selector('#ff-pot'): await pg.fill('#ff-pot', '-19,5')
        await pg.fill('#ff-res', 'Se instaló la ONU, señal -19,5 dBm.')
        await pg.click('#fform button[type=submit]')
        await pg.wait_for_function("(S.ordenes.get('o1')||{}).estado === 'hecha'", timeout=10000)
        c = cl('l1'); o = od('o1')
        check('la orden queda hecha', o.get('estado') == 'hecha', o)
        check('y el cliente pasa solo de «por instalar» a «activo»', c.get('estado') == 'activo' and c.get('alta') == hoy, c)
        check('con «Servicio activado» en su historial', any(h.get('t') == 'activacion' and h.get('f') == hoy for h in c.get('hist', [])), c.get('hist'))
        check('la orden anota que pasó a activo (lo ve la oficina)', (o.get('auto') or {}).get('activado') is True, o.get('auto'))
        check('el técnico ya no ve «Por instalar» en su pantalla (sin recargar)', await pg.evaluate("estLabel(S.clientes.get('l1'))") == '' and not await pg.evaluate("S.clientes.get('l1').estado"), await pg.evaluate("S.clientes.get('l1').estado"))
        check('quedaron el puerto, la serie y el DNI', c.get('napPuerto') == 5 and c.get('equipo') == 'TPLGTEST0001' and c.get('dni') == '30111222', c)
        # ---- 5. la oficina sí puede cerrar una instalación incompleta ----
        pm = await entrar(br, 'mauro', 'claveSegura1')
        await pm.evaluate("openFinishOrder(S.ordenes.get('o2'))"); await pm.wait_for_selector('#fform, [data-falta]', timeout=8000)
        check('la oficina puede terminar una instalación incompleta (no se le bloquea)', await pm.query_selector('#fform') is not None and await pm.query_selector('[data-falta]') is None)
        await pm.click('#fform [data-close]')
        # ---- 6. al técnico, una instalación sin nada cargado le lista todo lo que falta ----
        await pg.evaluate("openFinishOrder(S.ordenes.get('o2'))"); await pg.wait_for_selector('[data-falta]', timeout=8000)
        t = await pg.inner_text('[data-falta]')
        check('una instalación sin nada cargado: pide fibra o antena, ubicación, teléfono, calle y DNI', all(x in t for x in ('Definir si es por fibra o por antena', 'Geolocalizar al cliente', 'Cargar el teléfono', 'Cargar el DNI')), t)
        await br.close()
    print('\nERRORES:', 'ninguno' if not ERR else ERR)
    print(f'{sum(res)} ok, {len(res) - sum(res)} con fallas')
    sys.exit(0 if all(res) and not ERR else 1)
asyncio.run(main())
