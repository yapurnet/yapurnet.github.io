# Terminar una instalación: el técnico anota Multimedia (se cobra desde el primer día, junto con la instalación, en un solo recibo) y el servidor
# deja el alta con la fecha del cierre y el «cobrar desde» en el mes siguiente, sin que nadie tenga que editar la ficha.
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
def suma_mes(ym, n):
    y, m = map(int, ym.split('-')); x = y * 12 + (m - 1) + n
    return '%d-%02d' % (x // 12, x % 12 + 1)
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

async def main():
    ar = lambda t: time.strftime('%Y-%m-%d', time.gmtime(t - 3 * 3600))
    hoy = ar(time.time()); cur = hoy[:7]; hace8 = ar(time.time() - 8 * 86400); mes_ord = hace8[:7]
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'pedro', 'nombre': 'Pedro', 'role': 'tecnico', 'clave': 'pedro123', 'permisos': {'cobrarCampo': True}}, TA)
    api('POST', '/api/users', {'usuario': 'laura', 'nombre': 'Laura', 'role': 'oficina', 'clave': 'laura123'}, TA)
    st, ul = api('GET', '/api/users', token=TA)
    pedro = next(u for u in ul['users'] if u['usuario'] == 'pedro')
    api('PUT', '/api/doc/planes/p1', {'data': {'nombre': 'Hogar 50', 'precio': 20000}}, TA)
    # el cliente lo cargó la oficina hace 8 días, ya «activo», con el alta y el «cobrar desde» de ese día
    api('PATCH', '/api/doc/clientes/' + shard('g'), {'data': {'items': {'g': {'nombre': 'Rosa Paz', 'estado': 'activo', 'planId': 'p1', 'dir': 'Calle g', 'loc': 'Añatuya', 'tel': '3844000001', 'tec': 'wireless', 'nodo': 'NODO LEO', 'ip': '192.168.103.9', 'lat': -28.46, 'lng': -62.83, 'dni': '30111222', 'alta': hace8, 'desde': suma_mes(mes_ord, 1), 'creado': int((time.time() - 8 * 86400) * 1000)}}}}, TA)
    api('PATCH', '/api/doc/ordenes/' + mes_ord, {'data': {'items': {'o1': {'tipo': 'instalacion', 'clientId': 'g', 'estado': 'en_curso', 'prioridad': 'normal', 'fecha': hace8, 'creado': hace8, 'tecnico': pedro['id']}}}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        async def nuevo():
            c = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}, geolocation={'latitude': -28.46, 'longitude': -62.83, 'accuracy': 10}, permissions=['geolocation'])
            await c.add_init_script("try{localStorage.setItem('ordDet','1')}catch(e){}")   # estas pruebas trabajan con las tarjetas completas de las órdenes
            await c.route('**/fonts.g*/**', lambda r: r.abort())
            return c
        pg = await login(await nuevo(), 'pedro', 'pedro123')
        await pg.click('#tabs [data-tab=ordenes]'); await pg.wait_for_selector('[data-oid="o1"]')
        await pg.click('[data-oid="o1"] [data-oact=next]'); await pg.wait_for_selector('#fform')
        box = await pg.inner_text('#ff-svc-box') if await pg.query_selector('#ff-svc-box') else ''
        check('el técnico puede anotar Multimedia y Multimedia Net, con su precio', 'Multimedia' in box and 'Multimedia Net' in box and '15.000' in box and '5.000' in box, box)
        check('no le muestra a qué clientes ya se los cargaron (todos sin tildar)', await pg.locator('input[data-svc]:checked').count() == 0)
        await pg.fill('#ff-res', 'Instalada.')
        await pg.check('#ff-cobro')
        await pg.check('input[data-svc=multimedia]')
        tot = await pg.inner_text('#ff-svc-tot')
        check('dice cuánto cobra hoy: instalación + Multimedia, en un solo recibo', '80.000' in tot and '65.000' in tot and '15.000' in tot and 'un solo recibo' in tot, tot)
        check('con servicios no se parte el cobro en 2 medios', not await pg.is_visible('#ff-dv-box'))
        await pg.uncheck('input[data-svc=multimedia]')
        check('al destildar vuelve el cobro en 2 medios', await pg.is_visible('#ff-dv-box'))
        await pg.check('input[data-svc=multimedia]')
        await pg.click('#fform button[type=submit]')
        await pg.wait_for_selector('.rc', timeout=8000)
        rc = await pg.inner_text('.rc')
        check('el recibo es uno solo con la instalación y Multimedia: $80.000', '80.000' in rc and 'Instalación' in rc and 'Multimedia' in rc, rc)
        tok = api('POST', '/api/login', {'usuario': 'pedro', 'clave': 'pedro123'})[1]['token']
        docs = api('GET', '/api/mis-cobros?dias=1', None, tok)[1]['docs']
        pagos = sorted([x for d in docs for x in d['data']['items'].values()], key=lambda x: x['monto'])
        check('se guardaron 2 renglones del mismo recibo: Multimedia 15.000 e Instalación 65.000', len(pagos) == 2 and [x['monto'] for x in pagos] == [15000, 65000] and len({x['recibo'] for x in pagos}) == 1 and pagos[0].get('svc') == 'multimedia' and pagos[0]['concepto'] == 'otro' and pagos[1]['concepto'] == 'instalacion', pagos)
        st, d = api('GET', '/api/doc/clientes/' + shard('g'), None, TA); c = d['data']['items']['g']
        check('el alta quedó con la fecha de hoy y se cobra desde el mes siguiente', c['alta'] == hoy and c['desde'] == suma_mes(cur, 1), [c.get('alta'), c.get('desde')])
        check('el cliente quedó con Multimedia, sin que nadie edite la ficha', c.get('extras') == ['multimedia'], c.get('extras'))
        check('la ficha conserva todo lo demás (plan, teléfono)', c.get('planId') == 'p1' and c.get('tel') == '3844000001', c)
        await pg.click('.sheet [data-close]')
        card = await pg.inner_text('[data-oid="o1"]') if await pg.query_selector('[data-oid="o1"]') else ''
        check('en la tarjeta de la orden el técnico no ve lo que cambió en la facturación', 'cobrar desde' not in card and 'Servicios que pidió' not in card, card)
        og = await login(await nuevo(), 'laura', 'laura123')
        await og.click('#tabs [data-tab=ordenes]'); await og.click('[data-f=hechas]'); await og.wait_for_selector('[data-oid="o1"]')
        cd = await og.inner_text('[data-oid="o1"]')
        check('la oficina ve qué servicios pidió y qué se dejó en la ficha', 'Servicios que pidió' in cd and 'Multimedia' in cd and 'se empieza a cobrar desde' in cd, cd)
        await og.click('#tabs [data-tab=clientes]'); await og.wait_for_selector('#cl-list .item')
        await og.click('#cl-list .item'); await og.wait_for_selector('.sheet')
        fi = await og.inner_text('.sheet')
        check('la ficha muestra el mes de Multimedia (plan + servicio) y no figura con deuda', 'Multimedia' in fi and 'Vencido' not in fi, fi[:400])
    check('sin errores en la consola', not ERR, ERR)
    sys.exit(0 if all(res) else 1)
asyncio.run(main())
