# Una antena no sale de una caja NAP: no se muestran «Caja NAP» ni «Puerto» y, si se pasa a antena a quien tenía puerto, queda libre.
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
    b = pg.get_by_text('Entendido, aceptar')   # en horario de trabajo aparece el aviso de ubicación
    if await b.count(): await b.click(); await pg.wait_for_timeout(300)
    return pg

async def main():
    hoy = time.strftime('%Y-%m-%d'); cur = time.strftime('%Y-%m')
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'pedro', 'nombre': 'Pedro', 'role': 'tecnico', 'clave': 'pedro123', 'permisos': {'clientesTodos': True, 'red': True}}, TA)
    st, ul = api('GET', '/api/users', token=TA); pedro = next(u for u in ul['users'] if u['usuario'] == 'pedro')
    api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'n1': {'tipo': 'nap', 'nombre': 'Caja 1', 'puertos': 8, 'creado': 1, 'mod': 1}}}}, TA)
    def cli(cid, nombre, **kw):
        d = {'nombre': nombre, 'estado': 'activo', 'dir': 'Calle ' + cid, 'loc': 'Añatuya', 'tel': '3844000000', 'creado': 1, 'mod': 1}; d.update(kw)
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: d}}}, TA)
    cli('an', 'Nueva Antena', estado='pendiente', tec='wireless', nodo='NODO LEO', ip='192.168.103.9', lat=-28.46, lng=-62.83, dni='30111222')   # completa: un técnico no cierra una instalación a medias
    cli('fb', 'Fibra Con Puerto', tec='fibra', nap='n1', napPuerto=3)
    cli('av', 'Antena Vieja', tec='wireless')
    cli('rara', 'Antena En Caja', tec='wireless', nap='n1', napPuerto=5)
    api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {'o1': {'tipo': 'instalacion', 'clientId': 'an', 'estado': 'en_curso', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': pedro['id']}}}}, TA)
    def leer(cid):
        st, d = api('GET', '/api/doc/clientes/' + shard(cid), token=TA)
        items = d.get('data', d).get('items', {})
        return items.get(cid, {})
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'pedro', 'pedro123')
        await pg.evaluate("openClientForm('an')"); await pg.wait_for_selector('#cform')
        await pg.evaluate("(()=>{const d=document.getElementById('cf-tecnicos');if(d)d.open=true;})()")   # los datos técnicos vienen plegados
        check('un cliente de antena no muestra Caja NAP ni Puerto', not await pg.is_visible('#cf-nap') and not await pg.is_visible('#cf-nap-puerto'))
        check('y el equipo pide la MAC de la antena', 'MAC de la antena' in await pg.inner_text('label[for=cf-equipo]'))
        await pg.select_option('#cf-tec', 'fibra')
        check('al elegir fibra aparecen', await pg.is_visible('#cf-nap') and await pg.is_visible('#cf-nap-puerto'))
        await pg.select_option('#cf-nap', 'n1'); await pg.fill('#cf-nap-puerto', '2')
        await pg.select_option('#cf-tec', 'wireless'); await pg.click('#cform button[type=submit]'); await pg.wait_for_selector('#cform', state='detached', timeout=8000)
        c = leer('an')
        check('lo que se había elegido de caja no se guarda si queda en antena', c.get('tec') == 'wireless' and not c.get('nap'), c)

        await pg.evaluate("openClientForm('fb')"); await pg.wait_for_selector('#cform')
        await pg.select_option('#cf-tec', 'wireless')
        av = await pg.inner_text('#cf-nap-antena')
        check('al pasar a antena a uno con puerto, avisa que lo libera', 'puerto 3' in av and 'Caja 1' in av, av)
        await pg.click('#cform button[type=submit]'); await pg.wait_for_selector('#cform', state='detached', timeout=8000)
        c = leer('fb')
        check('y al guardar el puerto queda libre', c.get('tec') == 'wireless' and not c.get('nap') and not c.get('napPuerto'), c)

        await pg.wait_for_function("S.clientes.get('rara')")
        await pg.evaluate("openClientForm('rara')"); await pg.wait_for_selector('#cform')
        check('uno que ya era de antena y figura en una caja sí la muestra, para poder sacarlo', await pg.is_visible('#cf-nap'))
        await pg.click('#cform button[type=submit]'); await pg.wait_for_selector('#cform', state='detached', timeout=8000)
        c = leer('rara')
        check('guardar sin tocar nada no le borra la caja', c.get('nap') == 'n1' and c.get('napPuerto') == 5, c)

        await pg.click('#tabs [data-tab=ordenes]'); await pg.wait_for_selector('[data-oid="o1"] [data-oact=next]')
        await pg.click('[data-oid="o1"] [data-oact=next]'); await pg.wait_for_selector('#fform')
        check('al terminar una instalación por antena no pide caja', await pg.query_selector('#fform #cf-nap') is None)
        await pg.click('.sheet [data-close]')

        await pg.evaluate("openAsignarPuerto('n1', 1)"); await pg.wait_for_selector('#as-seg')
        await pg.click('#as-seg [data-t=ya]')
        check('para cargar un puerto no se ofrecen los de antena', await pg.query_selector('#as-list [data-as="av"]') is None)
        await pg.fill('#as-q', 'vieja'); await pg.wait_for_selector('#as-list [data-as="av"]')
        check('buscándolo por nombre aparece marcado «Antena»', 'Antena' in await pg.inner_text('#as-list [data-as="av"] .side'))
        await br.close()
    check('sin errores en la página', not ERR, ERR)
    print(f'\n{sum(res)} ok, {len(res) - sum(res)} con fallas')
    sys.exit(0 if all(res) else 1)
asyncio.run(main())
