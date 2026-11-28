# Al cargar la ubicación se completa la dirección (calle y barrio) con lo que dice el mapa, contra un OpenStreetMap de mentira (geo_mock.js):
# - cliente que se mudó (la ubicación nueva queda lejos de la vieja): se completa la dirección nueva, también para un técnico en «Ubicación de…»
# - si solo se corrigió el punto (mismo lugar), la dirección cargada no se toca
# - lo que la persona escribió a mano en esa pantalla no se pisa
# - si el mapa no contesta o no conoce el lugar, se avisa y se escribe a mano
import asyncio, json, os, sys, urllib.request, urllib.error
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
def fnv(s):
    h = 2166136261
    for ch in s: h = ((h ^ ord(ch)) * 16777619) & 0xffffffff
    return h
def shard(cid): return 'c%02d' % (fnv(cid) % 16)
ERR = []
async def sin_aviso(pg):
    if await pg.evaluate("S.realRole") != 'tecnico': return
    try:
        await pg.wait_for_selector('[role=dialog] [data-act=si]', timeout=4000)
        await pg.click('[role=dialog] [data-act=si]')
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
def nuevo_ctx(br):
    return br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}, geolocation={'latitude': -28.46, 'longitude': -62.83, 'accuracy': 10}, permissions=['geolocation'])
async def poner_ubic(pg, texto):
    await pg.fill('#cf-geo', texto)   # dispara «input»: el mapa se consulta a los 0,7 s
async def esperar_hint(pg, texto, t=9000):
    await pg.wait_for_function("t => document.querySelector('#cf-geo-dir').textContent.includes(t)", arg=texto, timeout=t)

async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'pedro', 'nombre': 'Pedro', 'role': 'tecnico', 'clave': 'pedro123', 'permisos': {'clientesTodos': True}}, TA)
    def cli(i, nombre, dir_, loc, lat=None, lng=None):
        it = {'nombre': nombre, 'estado': 'activo', 'dir': dir_, 'loc': loc, 'tel': '03854123456', 'tec': 'x'}
        if lat is not None: it.update({'lat': lat, 'lng': lng})
        st, j = api('PATCH', '/api/doc/clientes/' + shard(i), {'data': {'items': {i: it}}}, TA); assert st == 200, (st, j)
    def punto(i):
        st, j = api('GET', '/api/doc/clientes/' + shard(i), None, TA); return j['data']['items'][i]
    # la casa vieja está en Mitre; la nueva queda en Lugones (más de 1 km)
    cli('m1', 'Mudado Uno', 'Calle Vieja 123', 'Barrio Viejo', -28.4700, -62.8300)
    cli('m2', 'Mudado Dos', 'Calle Vieja 55', 'Barrio Viejo', -28.4700, -62.8300)
    cli('m3', 'Mudado Tres', 'Calle Vieja 7', 'Barrio Viejo', -28.4700, -62.8300)
    cli('m4', 'Mudado Cuatro', 'Calle Vieja 9', 'Barrio Viejo', -28.4700, -62.8300)
    cli('m5', 'Sin Ubicacion', 'Mitre 49', 'Centro')

    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await nuevo_ctx(br); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.wait_for_function("S.loaded.clientes && S.clientes.size >= 5", timeout=10000)

        # 1) administrador, «Editar cliente»: la ubicación nueva queda lejos → se completa la dirección nueva
        await pg.evaluate("openClientForm('m1')"); await pg.wait_for_selector('#cf-geo')
        await poner_ubic(pg, '-28.4603, -62.8411')
        await esperar_hint(pg, 'completada')
        check('mudanza: se completa la calle con lo que dice el mapa', await pg.input_value('#cf-dir') == 'Leopoldo Lugones ', await pg.input_value('#cf-dir'))
        check('mudanza: y el barrio', await pg.input_value('#cf-loc') == 'Santa Rafaela', await pg.input_value('#cf-loc'))
        h = await pg.inner_text('#cf-geo-dir')
        check('el aviso dice qué se completó, que falta el número y la fuente', 'Leopoldo Lugones' in h and 'Santa Rafaela' in h and 'número' in h and 'OpenStreetMap' in h, h)
        await pg.fill('#cf-dir', 'Leopoldo Lugones 1250')
        await pg.click('#cform button[type=submit]')
        await pg.wait_for_function("S.clientes.get('m1').dir === 'Leopoldo Lugones 1250'", timeout=6000)
        c = punto('m1')
        check('se guardó la dirección nueva junto con la ubicación nueva', c['dir'] == 'Leopoldo Lugones 1250' and c['loc'] == 'Santa Rafaela' and abs(c['lat'] + 28.4603) < 1e-6, c)

        # 2) solo se corrigió el punto (mismo lugar, a unos metros): la dirección cargada no se toca
        await pg.evaluate("openClientForm('m1')"); await pg.wait_for_selector('#cf-geo')
        await poner_ubic(pg, '-28.46035, -62.84115')
        await pg.wait_for_timeout(2500)
        check('si es el mismo lugar no se pisa la dirección', await pg.input_value('#cf-dir') == 'Leopoldo Lugones 1250' and await pg.input_value('#cf-loc') == 'Santa Rafaela')
        await pg.evaluate("closeModal()")

        # 3) lo que se escribió a mano en esa pantalla no se pisa
        await pg.evaluate("openClientForm('m2')"); await pg.wait_for_selector('#cf-geo')
        await pg.fill('#cf-dir', 'Mi dirección a mano 99')
        await poner_ubic(pg, '-28.4700, -62.8300')   # el punto sigue en Mitre: es el mismo lugar, no cambia nada
        await pg.fill('#cf-geo', '-28.4603, -62.8411')
        await esperar_hint(pg, 'Santa Rafaela')
        check('lo escrito a mano no se pisa', await pg.input_value('#cf-dir') == 'Mi dirección a mano 99', await pg.input_value('#cf-dir'))
        check('pero el barrio, que no se tocó, sí se completa', await pg.input_value('#cf-loc') == 'Santa Rafaela', await pg.input_value('#cf-loc'))
        await pg.evaluate("closeModal()")

        # 4) el mapa no contesta / no conoce el lugar: se avisa y la dirección queda como estaba
        await pg.evaluate("openClientForm('m3')"); await pg.wait_for_selector('#cf-geo')
        await poner_ubic(pg, '-29.1, -62.9')
        await esperar_hint(pg, 'No se pudo consultar')
        check('si el mapa no contesta se avisa y no se toca nada', await pg.input_value('#cf-dir') == 'Calle Vieja 7' and await pg.input_value('#cf-loc') == 'Barrio Viejo')
        await poner_ubic(pg, '-28.9, -62.9')
        await esperar_hint(pg, 'no conoce la calle')
        check('si el mapa no conoce el lugar tampoco se toca', await pg.input_value('#cf-dir') == 'Calle Vieja 7')
        await poner_ubic(pg, 'esto no son coordenadas')
        await pg.wait_for_timeout(1200)
        check('con coordenadas inválidas no se consulta y se borra el aviso', (await pg.inner_text('#cf-geo-dir')).strip() == '')
        await pg.evaluate("closeModal()")

        # 5) cliente sin ubicación previa y con la dirección cargada: no se pisa, pero se avisa qué dice el mapa
        await pg.evaluate("openClientForm('m5')"); await pg.wait_for_selector('#cf-geo')
        await poner_ubic(pg, '-28.4603, -62.8411')
        await esperar_hint(pg, 'Leopoldo Lugones')
        check('sin ubicación previa la dirección cargada no se pisa', await pg.input_value('#cf-dir') == 'Mitre 49')
        check('y se le dice a la persona qué ubica el mapa', 'No se cambió' in await pg.inner_text('#cf-geo-dir'), await pg.inner_text('#cf-geo-dir'))
        check('con un botón «Usar esta dirección» por si la persona quiere la del mapa', await pg.locator('#cf-geo-dir button').count() == 1 and 'Usar esta dirección' in await pg.inner_text('#cf-geo-dir button'))
        await pg.click('#cf-geo-dir button')
        check('al tocarlo se pone la calle y el barrio del mapa', await pg.input_value('#cf-dir') == 'Leopoldo Lugones ' and await pg.input_value('#cf-loc') == 'Santa Rafaela', [await pg.input_value('#cf-dir'), await pg.input_value('#cf-loc')])
        check('y el aviso lo confirma, sin el botón', 'Dirección puesta' in await pg.inner_text('#cf-geo-dir') and await pg.locator('#cf-geo-dir button').count() == 0, await pg.inner_text('#cf-geo-dir'))
        await pg.evaluate("closeModal()")
        await ctx.close()

        # 6) un técnico en «Ubicación de…» (donde carga la mudanza): se completa la dirección nueva y se guarda junto con la ubicación
        ctx = await nuevo_ctx(br); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'pedro', 'pedro123')
        await pg.wait_for_function("S.loaded.clientes && S.clientes.has('m4')", timeout=10000)
        await pg.evaluate("openGeoQuick('m4')"); await pg.wait_for_selector('#geo-dir')
        check('la ubicación rápida muestra el domicilio actual', await pg.input_value('#geo-dir') == 'Calle Vieja 9' and await pg.input_value('#geo-loc') == 'Barrio Viejo')
        await poner_ubic(pg, '-28.4603, -62.8411')
        await esperar_hint(pg, 'completada')
        check('el técnico ve la dirección nueva completada', await pg.input_value('#geo-dir') == 'Leopoldo Lugones ' and await pg.input_value('#geo-loc') == 'Santa Rafaela', [await pg.input_value('#geo-dir'), await pg.input_value('#geo-loc')])
        await pg.fill('#geo-dir', 'Leopoldo Lugones 840')
        await pg.click('#geo-save')
        await pg.wait_for_function("S.clientes.get('m4').dir === 'Leopoldo Lugones 840'", timeout=6000)
        c = punto('m4')
        check('el técnico guardó ubicación y domicilio nuevos', c['dir'] == 'Leopoldo Lugones 840' and c['loc'] == 'Santa Rafaela' and abs(c['lat'] + 28.4603) < 1e-6 and abs(c['lng'] + 62.8411) < 1e-6, c)
        await ctx.close()
        await br.close()
    check('sin errores de la página', not ERR, ERR)
    print(f'\n{sum(res)} ok, {len(res) - sum(res)} con fallas'); sys.exit(0 if all(res) else 1)

asyncio.run(main())
