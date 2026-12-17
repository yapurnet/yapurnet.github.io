# El router del cliente detrás de su antena: en la ficha, junto a la IP, salen los enlaces al panel del router (puerto 8080 y 8888, o el puerto guardado
# en Editar → «Puerto del router»). En fibra la IP ya es la del router. Chromium real contra workerd.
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
def shard(cid):
    h = 2166136261
    for ch in cid: h = ((h ^ ord(ch)) * 16777619) & 0xffffffff
    return 'c%02d' % (h % 16)
ERR = []
async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    now = int(time.time() * 1000)
    base = {'estado': 'activo', 'creado': 1, 'mod': now, 'dir': 'Alvear 255', 'tel': '3844111222'}
    cl = {'ca': {**base, 'id': 'ca', 'nombre': 'Zuebas Alcides', 'tec': 'wireless', 'ip': '192.168.100.96'},
          'cf': {**base, 'id': 'cf', 'nombre': 'Borca Carola', 'tec': 'fibra', 'ip': '10.20.41.57'},
          'cp': {**base, 'id': 'cp', 'nombre': 'Con Puerto', 'tec': 'wireless', 'ip': '192.168.100.50', 'rtPuerto': 8888}}
    for k, c in cl.items(): api('PATCH', '/api/doc/clientes/' + shard(k), {'data': {'items': {k: c}}}, TA)
    api('POST', '/api/users', {'usuario': 'laura', 'nombre': 'Laura Oficina', 'role': 'oficina', 'clave': 'laura1'}, TA)
    TL = api('POST', '/api/login', {'usuario': 'laura', 'clave': 'laura1'})[1]['token']
    api('POST', '/api/users', {'usuario': 'pedro', 'nombre': 'Pedro Tecnico', 'role': 'tecnico', 'clave': 'pedro1'}, TA)
    api('POST', '/api/users', {'usuario': 'sofia', 'nombre': 'Sofia Oficina', 'role': 'oficina', 'clave': 'sofia1'}, TA)
    us = api('GET', '/api/users', None, TA)[1]['users']
    pedro = next(u for u in us if u['usuario'] == 'pedro'); sofia = next(u for u in us if u['usuario'] == 'sofia')
    TP = api('POST', '/api/login', {'usuario': 'pedro', 'clave': 'pedro1'})[1]['token']
    hoy = time.strftime('%Y-%m-%d'); cur = time.strftime('%Y-%m')
    api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {'o1': {'tipo': 'falla', 'clientId': 'ca', 'estado': 'pendiente', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': pedro['id']}}}}, TA)
    st, j = api('PATCH', '/api/doc/clientes/' + shard('ca'), {'data': {'items': {'ca': {'rtPuerto': 8080}}}}, TP)
    check('un técnico no puede guardar el puerto del router (el servidor lo rechaza)', st == 403 and 'puerto del router' in json.dumps(j), (st, j))
    st, j = api('PATCH', '/api/doc/clientes/' + shard('ca'), {'data': {'items': {'ca': {'rtPuerto': None}}}}, TP)
    check('si el campo viene sin cambios (vacío como estaba), no lo frena', 'puerto del router' not in json.dumps(j), (st, j))
    st, j = api('PATCH', '/api/doc/clientes/' + shard('ca'), {'data': {'items': {'ca': {'rtPuerto': 99999}}}}, TL)
    check('el servidor no acepta un puerto fuera de 1 a 65535 (usuario de oficina)', st == 403, (st, j))
    st, j = api('PATCH', '/api/doc/clientes/' + shard('ca'), {'data': {'items': {'ca': {'rtPuerto': 'abc'}}}}, TL)
    check('ni un texto', st == 403, (st, j))
    st, j = api('PATCH', '/api/doc/clientes/' + shard('ca'), {'data': {'items': {'ca': {'rtPuerto': 8080}}}}, TL)
    check('y uno válido sí', st == 200, (st, j))
    api('PATCH', '/api/doc/clientes/' + shard('ca'), {'data': {'items': {'ca': {'rtPuerto': None}}}}, TL)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await ctx.new_page()
        pg.on('pageerror', lambda e: ERR.append('PAGEERROR ' + str(e)))
        await pg.goto(BASE, wait_until='domcontentloaded'); await pg.wait_for_selector('#lg-form', timeout=8000)
        await pg.fill('#lg-user', 'mauro'); await pg.fill('#lg-pass', 'claveSegura1'); await pg.click('#lg-form button[type=submit]')
        await pg.wait_for_selector('#tabs .tab', timeout=10000); await pg.wait_for_function("S.clientes.size===3", timeout=10000)

        async def enlaces():
            return await pg.eval_on_selector_all('[role=dialog] a.mono[href^="http://"]', "e=>e.map(x=>x.getAttribute('href'))")
        async def abrir(cid):
            await pg.evaluate("openClient('%s')" % cid); await pg.wait_for_selector('[role=dialog] .kv, [role=dialog] h2')
            await pg.wait_for_timeout(300)

        await abrir('ca')
        check('antena sin puerto guardado: la IP y los dos puertos más usados (8080 y 8888) del router', await enlaces() == ['http://192.168.100.96', 'http://192.168.100.96:8080', 'http://192.168.100.96:8888'], await enlaces())
        await pg.screenshot(path='/tmp/vis/router_puerto.png')
        await pg.evaluate("closeModal()")
        await abrir('cf')
        check('en fibra la IP ya es la del router: un solo enlace', await enlaces() == ['http://10.20.41.57'], await enlaces())
        await pg.evaluate("closeModal()")
        await abrir('cp')
        check('con el puerto guardado sale un solo enlace al router', await enlaces() == ['http://192.168.100.50', 'http://192.168.100.50:8888'], await enlaces())
        await pg.evaluate("closeModal()")

        # guardar el puerto desde Editar
        await pg.evaluate("openClientForm('ca')"); await pg.wait_for_selector('#cform')
        await pg.fill('#cf-rtp', 'abc'); await pg.click('#cform button[type=submit]'); await pg.wait_for_timeout(600)
        check('un puerto que no es número no se guarda y avisa', await pg.query_selector('#cform') is not None and 'Puerto del router' in await pg.inner_text('body'))
        await pg.fill('#cf-rtp', '70000'); await pg.click('#cform button[type=submit]'); await pg.wait_for_timeout(600)
        check('tampoco uno mayor a 65535', await pg.query_selector('#cform') is not None)
        await pg.fill('#cf-rtp', '8080'); await pg.click('#cform button[type=submit]'); await pg.wait_for_timeout(1500); 
        await pg.wait_for_selector('#cform', state='detached', timeout=8000)
        check('con un puerto válido se guarda', await pg.evaluate("S.clientes.get('ca').rtPuerto") == 8080, await pg.evaluate("S.clientes.get('ca').rtPuerto"))
        await abrir('ca')
        check('y la ficha ofrece solo ese puerto', await enlaces() == ['http://192.168.100.96', 'http://192.168.100.96:8080'], await enlaces())
        await pg.evaluate("closeModal()")
        await pg.evaluate("openClientForm('ca')"); await pg.wait_for_selector('#cform')
        await pg.fill('#cf-rtp', ''); await pg.click('#cform button[type=submit]'); await pg.wait_for_selector('#cform', state='detached', timeout=8000)
        await pg.wait_for_function("S.clientes.get('ca').rtPuerto==null", timeout=8000)
        await abrir('ca')
        check('vaciar el campo vuelve a ofrecer el 8080 y el 8888', await enlaces() == ['http://192.168.100.96', 'http://192.168.100.96:8080', 'http://192.168.100.96:8888'], await enlaces())

        async def entrar(user, clave, n):
            c2 = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await c2.route('**/fonts.g*/**', lambda r: r.abort())
            q = await c2.new_page(); q.on('pageerror', lambda e: ERR.append('PAGEERROR ' + str(e)))
            await q.goto(BASE, wait_until='domcontentloaded'); await q.wait_for_selector('#lg-form', timeout=8000)
            await q.fill('#lg-user', user); await q.fill('#lg-pass', clave); await q.click('#lg-form button[type=submit]')
            await q.wait_for_selector('#tabs .tab', timeout=10000); await q.wait_for_function("S.clientes.size>=%d" % n, timeout=10000)
            return q
        async def ficha(q, cid):
            await q.evaluate("closeModal()")   # el aviso de ubicación del técnico
            await q.evaluate("openClient('%s')" % cid); await q.wait_for_selector('[role=dialog] .kv, [role=dialog] h2'); await q.wait_for_timeout(300)
            return await q.eval_on_selector_all('[role=dialog] a.mono[href^="http://"]', "e=>e.map(x=>x.getAttribute('href'))"), await q.inner_text('[role=dialog]')

        tq = await entrar('pedro', 'pedro1', 1)
        check('el técnico no tiene el permiso', await tq.evaluate("can('abrirRouter')") is False)
        hl, txt = await ficha(tq, 'ca')
        check('el técnico ve la IP como texto: sin enlaces ni fila «Router»', hl == [] and '192.168.100.96' in txt and 'Router' not in txt.replace('Probar', '') and ':8080' not in txt, (hl, txt[:300]))
        check('y no le dice «Tocá la IP de arriba»', 'Tocá la IP' not in txt)
        await tq.evaluate("closeModal()")
        await tq.evaluate("openClientForm('ca')"); await tq.wait_for_selector('#cform')
        check('el técnico no ve el campo «Puerto del router» al editar', await tq.query_selector('#cf-rtp') is None)
        await tq.close()

        sq = await entrar('sofia', 'sofia1', 3)
        check('la oficina sí tiene el permiso', await sq.evaluate("can('abrirRouter')") is True)
        hl, txt = await ficha(sq, 'cp')
        check('la oficina ve los enlaces', hl == ['http://192.168.100.50', 'http://192.168.100.50:8888'], hl)
        await sq.close()
        st, j = api('PATCH', '/api/users/' + sofia['id'], {'permisos': {'abrirRouter': False}}, TA)
        sq = await entrar('sofia', 'sofia1', 3)
        hl, txt = await ficha(sq, 'cp')
        check('si se le apaga el permiso a una usuaria de oficina, también vuelve a texto', hl == [] and '192.168.100.50' in txt, (hl, txt[:200]))
        await sq.close()
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
