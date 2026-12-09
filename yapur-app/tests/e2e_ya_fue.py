# «Mauro ya fue»: cuando alguien de la oficina cierra una orden sin técnico, a los técnicos les aparece un aviso arriba de Órdenes con el nombre de quien fue,
# el cliente y lo que se hizo; se va con «Entendido» y no vuelve. La orden y el historial del cliente dicen quién la cerró. Chromium real contra workerd.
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
    await ctx.add_init_script("try{localStorage.setItem('ordDet','1')}catch(e){}")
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
    api('POST', '/api/users', {'usuario': 'brenda', 'nombre': 'Brenda', 'role': 'oficina', 'clave': 'brenda1234'}, TA)
    TB = api('POST', '/api/login', {'usuario': 'brenda', 'clave': 'brenda1234'})[1]['token']
    def cli(cid, nombre, **kw):
        d = {'nombre': nombre, 'estado': 'activo', 'loc': 'Añatuya', 'dir': 'Calle ' + cid, 'tel': '3844000000', 'creado': 1, 'mod': 1}; d.update(kw)
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: d}}}, TA)
    cli('m1', 'Leguizamón Margarita'); cli('m2', 'Vecino Dos')
    base = {'tipo': 'visita', 'estado': 'pendiente', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy}
    def orden(oid, cid, tk, **kw): return api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {oid: dict(base, clientId=cid, mod=int(time.time() * 1000), **kw)}}}, tk)
    orden('v1', 'm1', TA); orden('v2', 'm2', TA)
    def od(oid):
        st, d = api('GET', '/api/doc/ordenes/' + cur, token=TA); return d.get('data', d).get('items', {}).get(oid, {})
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'juan', 'juan1234')
        await pg.click('#tabs [data-tab=ordenes]'); await pg.wait_for_selector('#or-list')
        check('sin nada cerrado por otros, no hay aviso', await pg.query_selector('[data-parte]') is None)
        # ---- Mauro cierra la visita de Margarita sin técnico asignado; el técnico tiene la app abierta ----
        await asyncio.sleep(0.05)
        orden('v1', 'm1', TA, estado='hecha', cierre=hoy + ' 16:42', resultado='Solucionado! Conector', notas='Sin servicio')
        await pg.wait_for_selector('[data-parte]', timeout=10000)
        t = await pg.inner_text('[data-parte]')
        check('al técnico le aparece «Mauro ya fue»', 'Mauro ya fue' in t, t)
        check('con el cliente, el tipo de trabajo, la hora y lo que se hizo', all(x in t for x in ('Leguizamón Margarita', 'Visita técnica', 'hoy 16:42', 'Solucionado! Conector')), t)
        check('no dice «la oficina»', 'oficina' not in t.lower(), t)
        check('la orden dice quién la cerró', od('v1').get('cerroPor') == 'Mauro', od('v1'))
        # ---- Brenda cierra otra: el aviso nombra a los dos ----
        await asyncio.sleep(0.05)
        orden('v2', 'm2', TB, estado='hecha', cierre=hoy + ' 17:05', resultado='Cambió el cable')
        await pg.wait_for_function("document.querySelector('[data-parte]') && document.querySelector('[data-parte]').innerText.includes('Brenda')", timeout=10000)
        t = await pg.inner_text('[data-parte]')
        check('con dos personas dice «Brenda y Mauro ya fueron a 2 lugares»', 'Brenda y Mauro ya fueron a 2 lugares' in t, t)
        # ---- la orden cerrada dice por quién ----
        await pg.click('#or-seg [data-f=hechas]'); await pg.click('#or-seg [data-f=libres]'); await pg.wait_for_selector('.ogh[data-grp]')
        if await pg.query_selector('[data-oid="v1"]') is None: await pg.click('.ogh[data-grp="t:visita"]')
        await pg.wait_for_selector('[data-oid="v1"]')
        t = await pg.inner_text('[data-oid="v1"]')
        check('la tarjeta de la orden cerrada dice «por Mauro»', 'por Mauro' in t, t)
        await pg.click('#or-seg [data-f=abiertas]'); await pg.click('#or-seg [data-f=mias]')
        # ---- «Entendido» lo saca y no vuelve ----
        await pg.click('[data-parte-ok]'); await pg.wait_for_selector('[data-parte]', state='detached', timeout=5000)
        check('«Entendido» saca el aviso', await pg.query_selector('[data-parte]') is None)
        await pg.reload(); await pg.wait_for_selector('#tabs .tab'); await pg.wait_for_function('S.loaded.ordenes', timeout=15000)
        await pg.click('#tabs [data-tab=ordenes]'); await pg.wait_for_selector('#or-list'); await pg.wait_for_timeout(400)
        check('después de recargar no vuelve', await pg.query_selector('[data-parte]') is None)
        # ---- lo que cierra el propio técnico no le avisa a él ----
        orden('v3', 'm1', TA)
        await pg.evaluate("NET.api('PATCH','/api/doc/ordenes/'+todayStr().slice(0,7),{data:{items:{v3:{estado:'hecha',cierre:todayStr()+' 18:00',mod:Date.now()}}}})")
        await pg.wait_for_timeout(800)
        check('lo que cierra el propio técnico no le sale como aviso', await pg.query_selector('[data-parte]') is None)
        # ---- el administrador no ve el aviso: es para el equipo técnico ----
        await br.close()
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pa = await entrar(br, 'mauro', 'claveSegura1')
        await pa.click('#tabs [data-tab=ordenes]'); await pa.wait_for_selector('#or-list'); await pa.wait_for_timeout(300)
        check('la oficina no ve el aviso del equipo', await pa.query_selector('[data-parte]') is None)
        await br.close()
    print('\nERRORES:', 'ninguno' if not ERR else ERR)
    print(f'{sum(res)} ok, {len(res) - sum(res)} con fallas')
    sys.exit(0 if all(res) and not ERR else 1)
asyncio.run(main())
