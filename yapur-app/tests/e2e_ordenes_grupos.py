# La lista de órdenes separada en grupos (por tipo de trabajo, o por técnico para la oficina), con tarjetas compactas que se abren al tocarlas.
# Chromium real contra workerd.
import asyncio, datetime, json, os, sys, urllib.request, urllib.error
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
def shard(cid):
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
    await pg.evaluate("(()=>{const b=document.querySelector('#tabs [data-tab=ordenes]');if(b&&b.getAttribute('aria-selected')!=='true')b.click();})()")
    await pg.wait_for_selector('#or-list', timeout=10000)
    return pg
heads = lambda pg: pg.eval_on_selector_all('.ogh', "o => o.map(x => x.querySelector('.ogt').textContent + '|' + x.querySelector('.on').textContent + '|' + ((x.querySelector('.osub')||{}).textContent||''))")
ids = lambda pg, sel='#or-list [data-oid]': pg.eval_on_selector_all(sel, 'o => o.map(x => x.dataset.oid)')
async def main():
    hoy = datetime.date.today(); H = lambda d: (hoy + datetime.timedelta(days=d)).isoformat(); cur = hoy.strftime('%Y-%m')
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    for u, n in (('lucas', 'Lucas Cisneros'), ('pedro', 'Pedro Gómez')): api('POST', '/api/users', {'usuario': u, 'nombre': n, 'role': 'tecnico', 'clave': u + '1234'}, TA)
    st, ul = api('GET', '/api/users', token=TA); uid = {u['usuario']: u['id'] for u in ul['users']}
    # (id, tipo, días desde hoy, técnico, urgente, estado)
    plan = [('i1', 'instalacion', 0, 'lucas', 0, 'en_curso'), ('i2', 'instalacion', -3, 'lucas', 0, 'pendiente'), ('i3', 'instalacion', 2, '', 0, 'pendiente'), ('i4', 'instalacion', 0, 'pedro', 0, 'pendiente'),
            ('f1', 'falla', 0, '', 1, 'pendiente'), ('f2', 'falla', -2, 'pedro', 0, 'pendiente'), ('f3', 'falla', 0, 'lucas', 0, 'pendiente'), ('f4', 'falla', 1, 'pedro', 0, 'en_camino'),
            ('f5', 'falla', 0, 'pedro', 0, 'pendiente'), ('f6', 'falla', 0, 'pedro', 0, 'pendiente'), ('f7', 'falla', 3, 'pedro', 0, 'pendiente'), ('f8', 'falla', -1, 'pedro', 0, 'pendiente'),
            ('r1', 'reconexion', 0, 'lucas', 0, 'pendiente'), ('v1', 'visita', 1, 'pedro', 0, 'pendiente'), ('h1', 'falla', -4, 'lucas', 0, 'hecha')]
    items = {}
    for i, (oid, t, d, tec, urg, est) in enumerate(plan):
        cid = 'c_' + oid
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: {'nombre': 'Cliente ' + oid.upper(), 'estado': 'activo', 'dir': 'Calle ' + str(100 + i), 'loc': 'Añatuya', 'tel': '3844000000', 'creado': 1, 'mod': 1}}}}, TA)
        items[oid] = {'tipo': t, 'clientId': cid, 'estado': est, 'prioridad': 'urgente' if urg else 'normal', 'fecha': H(d), 'creado': H(-5) + ' 08:00', 'tecnico': uid[tec] if tec else ''}
        if est == 'hecha': items[oid]['cierre'] = H(-3) + ' 10:00'
    api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': items}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'mauro', 'claveSegura1')
        await pg.wait_for_selector('.ogh', timeout=10000)
        h = await heads(pg)
        check('la oficina ve las órdenes abiertas en grupos por tipo de trabajo, con la cantidad de cada uno (las cerradas no entran)', [x.split('|')[0] + '|' + x.split('|')[1] for x in h] == ['Instalaciones|4', 'Fallas o reparaciones|8', 'Reconexiones|1', 'Visitas técnicas|1'], h)
        check('cada grupo resume lo urgente, lo atrasado y lo de hoy', h[0].endswith('|1 atrasada · 2 hoy') and h[1].endswith('|1 urgente · 2 atrasadas · 4 hoy'), h)
        check('con más de 12 órdenes los dos primeros grupos vienen abiertos y el resto plegado', await pg.eval_on_selector_all('.ogh', "o => o.map(x => x.getAttribute('aria-expanded'))") == ['true', 'true', 'false', 'false'])
        check('dentro de un grupo, lo que se está haciendo va primero, después lo urgente y después lo más atrasado', (await ids(pg, '[data-gk="t:instalacion"] [data-oid]')) == ['i1', 'i2', 'i4', 'i3'] and (await ids(pg, '[data-gk="t:falla"] [data-oid]'))[:3] == ['f4', 'f1', 'f2'], await ids(pg))
        check('una tarjeta compacta es una sola línea: sin botones de acción hasta que se la abre', await pg.locator('[data-oid="i2"] [data-oact]').count() == 0 and 'Cliente I2' in await pg.inner_text('[data-oid="i2"]') and 'hace 3 días' in await pg.inner_text('[data-oid="i2"]'))
        check('la oficina ve compacta también la que está en curso (con su estado)', await pg.locator('[data-oid="i1"] [data-oact]').count() == 0 and 'En curso' in await pg.inner_text('[data-oid="i1"]'))
        check('un grupo con más de 6 órdenes muestra las primeras y un botón para ver el resto', len(await ids(pg, '[data-gk="t:falla"] [data-oid]')) == 6 and 'Ver las 2 que faltan' in await pg.inner_text('[data-gk="t:falla"]'))
        await pg.click('[data-gmas="t:falla"]')
        check('«Ver las que faltan» las muestra todas', len(await ids(pg, '[data-gk="t:falla"] [data-oid]')) == 8)
        await pg.click('[data-oid="i2"] [data-otoggle]')
        check('al tocar una tarjeta compacta se abre la completa, con sus botones', await pg.locator('[data-oid="i2"] [data-oact=next]').count() == 1 and await pg.locator('[data-oid="i2"] [data-otoggle]').count() == 1)
        await pg.click('[data-oid="i2"] [data-otoggle]')
        check('y «Plegar» la vuelve a dejar compacta', await pg.locator('[data-oid="i2"] [data-oact]').count() == 0)
        await pg.click('.ogh[data-grp="t:instalacion"]')
        check('tocar el encabezado pliega el grupo y recuerda que se plegó', await ids(pg, '[data-gk="t:instalacion"] [data-oid]') == [] and (await pg.get_attribute('.ogh[data-grp="t:instalacion"]', 'aria-expanded')) == 'false')
        await pg.click('.ogh[data-grp="t:reconexion"]')
        check('y se puede abrir uno plegado', await ids(pg, '[data-gk="t:reconexion"] [data-oid]') == ['r1'])
        # por técnico
        await pg.click('#or-vista [data-v=tecnico]')
        h = await heads(pg)
        check('«Agrupar por técnico»: primero lo que no tiene dueño y después cada técnico, con su cantidad', [x.split('|')[0] + '|' + x.split('|')[1] for x in h] == ['Sin asignar|2', 'Lucas Cisneros|4', 'Pedro Gómez|8'] and h[0].endswith('sin dueño todavía') and h[1].endswith('|2 instalaciones · 1 falla') and h[2].endswith('|6 fallas · 1 instalación'), h)
        check('y en esa vista cada orden dice de qué tipo es', 'Falla o reparación' in await pg.inner_text('[data-oid="f1"]'))
        await pg.click('#or-vista [data-v=tipo]')
        # cerradas
        await pg.click('#or-seg [data-f=hechas]')
        h = await heads(pg)
        check('las cerradas también se separan por tipo', [x.split('|')[0] + '|' + x.split('|')[1] for x in h] == ['Fallas o reparaciones|1'] and await ids(pg) == ['h1'], h)
        await pg.click('#or-seg [data-f=abiertas]')
        # tarjetas completas
        await pg.click('.ogh[data-grp="t:instalacion"]')   # estaba plegado
        await pg.click('#or-tarj [data-d="1"]')
        check('«Tarjetas completas» muestra todas con sus botones y sin el botón de plegar', await pg.locator('[data-oid="i2"] [data-oact=next]').count() == 1 and await pg.locator('[data-oid="i2"] [data-otoggle]').count() == 0)
        check('y queda guardado para la próxima vez', await pg.evaluate("localStorage.getItem('ordDet')") == '1')
        await pg.click('#or-tarj [data-d="0"]')
        # técnico
        pt = await entrar(br, 'lucas', 'lucas1234')
        await pt.wait_for_selector('.ogh', timeout=10000)
        h = await heads(pt)
        check('el técnico ve solo las suyas, separadas por tipo (sin elegir cómo agrupar)', [x.split('|')[0] + '|' + x.split('|')[1] for x in h] == ['Instalaciones|2', 'Fallas o reparaciones|1', 'Reconexiones|1'] and await pt.query_selector('#or-vista [data-v]') is None, h)
        check('la orden que está haciendo viene abierta, con sus botones; las demás, compactas', await pt.locator('[data-oid="i1"] [data-oact=next]').count() == 1 and await pt.locator('[data-oid="i2"] [data-oact]').count() == 0)
        await pt.click('[data-oid="i2"] [data-otoggle]')
        check('y se abre al tocarla', await pt.locator('[data-oid="i2"] [data-oact=next]').count() == 1)
        await br.close()
    check('sin errores de página', not [e for e in ERR if e.startswith('PAGEERROR')], ERR)
    sys.exit(0 if all(res) else 1)
asyncio.run(main())
