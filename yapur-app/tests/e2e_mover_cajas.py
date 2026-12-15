# Mover cajas a otro splitter (solo el administrador): la caja cambia de «Sale de», se renombra con el número del destino y la nota de la salida pasa a la nueva.
# Chromium real contra workerd.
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
async def login(ctx, user, clave):
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: ERR.append('PAGEERROR ' + str(e)))
    pg.on('console', lambda m: ERR.append('CONSOLE ' + m.text) if m.type == 'error' and 'fonts.g' not in m.text and 'Failed to load resource' not in m.text and 'ERR_' not in m.text else None)
    await pg.goto(BASE, wait_until='domcontentloaded')
    await pg.wait_for_selector('#lg-form', timeout=8000)
    await pg.fill('#lg-user', user); await pg.fill('#lg-pass', clave)
    await pg.click('#lg-form button[type=submit]')
    await pg.wait_for_selector('#tabs .tab', timeout=10000)
    return pg
nb = lambda s: s.replace('\xa0', ' ')

async def main():
    hoy = time.strftime('%Y-%m-%d'); ahora = int(time.time() * 1000)
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'lola', 'nombre': 'Lola Oficina', 'role': 'oficina', 'clave': 'lola1234'}, TA)
    st, j = api('POST', '/api/login', {'usuario': 'lola', 'clave': 'lola1234'}); TL = (j or {}).get('token')
    sp = lambda n, rel=4, **x: dict({'tipo': 'splitter', 'nombre': 'PON2 N1 · Splitter %d/4 pon 42' % n, 'rel': rel, 'padre': 'olt', 'creado': 1, 'mod': 1}, **x)
    nap = lambda nom, padre, ref: {'tipo': 'nap', 'nombre': 'PON2 N1 · Caja %s' % nom, 'puertos': 8, 'padre': padre, 'ref': ref, 'creado': 1, 'mod': 1}
    items = {
        'olt': {'tipo': 'olt', 'nombre': 'OLT principal', 'puertos': 8, 'creado': 1, 'mod': 1},
        's1': sp(1, salidas={'1': {'e': 'conectado', 'a': 'a1', 'n': 'pigtail verde'}, '2': {'e': 'conectado', 'a': 'a2', 'n': ''}}),
        's2': sp(2, salidas={'1': {'e': 'conectado', 'a': 'b1', 'n': ''}}),
        's3': sp(3), 's4': sp(4),
        'a1': nap('1/4 pon 42 Primaria', 's1', 'Caja Frente a Nene Lopez'),
        'a2': nap('1/4 pon 42 Secundaria', 's1', 'Caja frente a la carnicería'),
        'b1': nap('2/4 pon 42 Primaria', 's2', 'Caja Esquina Gaston'),
        'b2': nap('2/4 pon 42 Secundaria', 's2', 'Caja esquina Daiana'),
        'z1': {'tipo': 'nap', 'nombre': 'Caja suelta', 'puertos': 8, 'creado': 1, 'mod': 1},
    }
    st, j = api('PATCH', '/api/doc/red/puntos', {'data': {'items': items}}, TA)
    check('se cargó la red de prueba', st == 200, (st, j))
    api('PATCH', '/api/doc/clientes/' + shard('c1'), {'data': {'items': {'c1': {'nombre': 'Cliente Uno', 'estado': 'activo', 'dir': 'Calle 1', 'alta': hoy, 'nap': 'a1', 'napPuerto': '3'}}}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.wait_for_function("S.loaded.red", timeout=10000)

        # 1) el botón está para el administrador
        await pg.evaluate("openRed('a1')"); await pg.wait_for_selector('[data-act=mover]')
        check('el administrador ve «Mover caja» en la ficha de una caja', True)
        await pg.evaluate("closeModal()"); await pg.evaluate("openRed('s1')"); await pg.wait_for_selector('[role=dialog] h2')
        check('el splitter no tiene «Mover caja»', await pg.locator('[data-act=mover]').count() == 0)
        await pg.evaluate("closeModal()")

        # 2) abre con la secundaria tildada de entrada y nada elegido
        await pg.evaluate("openRed('a1')"); await pg.click('[data-act=mover]'); await pg.wait_for_selector('#mv-dest')
        check('la gemela (secundaria) viene tildada y la primaria no se puede destildar',
              await pg.is_checked('[data-mv=a2]') and await pg.is_checked('[data-mv=a1]') and await pg.is_disabled('[data-mv=a1]'))
        check('sin destino no se puede confirmar', await pg.is_disabled('#mv-ok'))
        check('hoy sale del splitter 1/4', 'Splitter 1/4 pon 42' in await pg.inner_text('[role=dialog]'))
        opts = await pg.eval_on_selector_all('#mv-dest option', "e=>e.map(o=>o.textContent)")
        check('el destino no ofrece el splitter de donde sale hoy', not any('Splitter 1/4' in o for o in opts), opts)

        # 3) a un destino vacío: nombre nuevo y las salidas siguen el mismo número
        await pg.select_option('#mv-dest', 's3')
        tx = nb(await pg.inner_text('#mv-filas'))
        check('muestra los dos nombres nuevos «Caja 3/4»', 'Caja 3/4 pon 42 Primaria' in tx and 'Caja 3/4 pon 42 Secundaria' in tx, tx)
        check('propone la misma salida que tenía en el origen (1 y 2)', await pg.input_value('[data-mvs=a1]') == '1' and await pg.input_value('[data-mvs=a2]') == '2')
        check('el botón dice «Mover 2 cajas»', await pg.inner_text('#mv-ok') == 'Mover 2 cajas')
        await pg.screenshot(path=OUT + '/mover_dialogo.png')
        await pg.click('#mv-ok')
        await pg.wait_for_selector('[data-act=mover]', timeout=8000)
        d = await pg.evaluate("(()=>{const g=id=>redGet(id);return {a1:g('a1'),a2:g('a2'),s1:g('s1'),s3:g('s3'),n:napClients('a1').length}})()")
        check('las dos cajas ahora salen del splitter 3/4', d['a1']['padre'] == 's3' and d['a2']['padre'] == 's3', d)
        check('y se llaman «Caja 3/4»', d['a1']['nombre'] == 'PON2 N1 · Caja 3/4 pon 42 Primaria' and d['a2']['nombre'] == 'PON2 N1 · Caja 3/4 pon 42 Secundaria', (d['a1']['nombre'], d['a2']['nombre']))
        check('la nota de la salida viajó al splitter nuevo', d['s3']['salidas']['1']['a'] == 'a1' and d['s3']['salidas']['1']['n'] == 'pigtail verde' and d['s3']['salidas']['2']['a'] == 'a2', d['s3'])
        check('el splitter de origen ya no dice que lleva a esas cajas', not any((d['s1'].get('salidas') or {}).values()), d['s1'].get('salidas'))
        check('el cliente sigue en su caja', d['n'] == 1, d['n'])
        check('el resto de los datos de la caja no cambió (referencia, puertos)', d['a1']['ref'] == 'Caja Frente a Nene Lopez' and d['a1']['puertos'] == 8)
        tx = await pg.inner_text('[role=dialog]')
        check('al terminar vuelve a la ficha con el nuevo «Sale de»', 'Splitter 3/4 pon 42' in tx and 'Caja 3/4 pon 42 Primaria' in tx, tx[:300])
        await pg.screenshot(path=OUT + '/mover_ficha.png')
        await pg.evaluate("closeModal()")

        # 4) aviso de nombres repetidos y mover solo una
        await pg.evaluate("openRed('b1')"); await pg.click('[data-act=mover]'); await pg.wait_for_selector('#mv-dest')
        await pg.select_option('#mv-dest', 's3')
        av = await pg.inner_text('#mv-aviso')
        check('avisa si en el destino ya hay una caja con el mismo nombre', 'ya hay' in av and 'Caja 3/4 pon 42 Primaria' in av, av)
        await pg.screenshot(path=OUT + '/mover_aviso.png')
        await pg.uncheck('[data-mv=b2]')
        check('destildando la gemela mueve solo una', await pg.inner_text('#mv-ok') == 'Mover la caja')
        check('la salida 1 del destino ya está tomada por la primaria y no se puede elegir', await pg.eval_on_selector('[data-mvs=b1] option[value="1"]', 'o=>o.disabled'))
        await pg.select_option('[data-mvs=b1]', '3')
        await pg.click('#mv-ok')
        await pg.wait_for_function("redGet('b1').padre==='s3'", timeout=8000)
        await pg.wait_for_selector('[data-act=mover]', timeout=8000)   # vuelve a la ficha
        d = await pg.evaluate("({b2:redGet('b2').padre,s3:redGet('s3').salidas})")
        check('la otra caja se queda donde estaba', d['b2'] == 's2', d)
        check('quedó anotada la salida elegida (la 3)', d['s3']['3']['a'] == 'b1', d['s3'])
        await pg.evaluate("closeModal()")

        # 5) la salida ocupada no se deja elegir y dos cajas no comparten salida
        await pg.evaluate("openRed('z1')"); await pg.click('[data-act=mover]'); await pg.wait_for_selector('#mv-dest')
        await pg.select_option('#mv-dest', 's3')
        dis = await pg.eval_on_selector_all('[data-mvs=z1] option[disabled]', "e=>e.map(o=>o.textContent)")
        check('en el destino, las salidas ocupadas figuran y no se pueden elegir', len(dis) >= 2 and all('ocupada' in x for x in dis), dis)
        check('una caja sin splitter de origen se puede pasar a uno (sin tilde de gemelas)', await pg.locator('[data-mv]').count() == 1)
        await pg.select_option('[data-mvs=z1]', '4'); await pg.click('#mv-ok')
        await pg.wait_for_function("redGet('z1').padre==='s3'", timeout=8000)
        await pg.wait_for_selector('[data-act=mover]', timeout=8000)
        check('queda con el nombre intacto cuando no hay número que cambiar', await pg.evaluate("redGet('z1').nombre") == 'Caja suelta')
        await pg.evaluate("closeModal()")

        # 6) la oficina no puede
        cl = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await cl.route('**/fonts.g*/**', lambda r: r.abort())
        pl = await login(cl, 'lola', 'lola1234'); await pl.wait_for_function("S.loaded.red", timeout=10000)
        await pl.evaluate("openRed('a1')"); await pl.wait_for_selector('[role=dialog] h2')
        check('quien no es administrador no ve «Mover caja»', await pl.locator('[data-act=mover]').count() == 0)
        await pl.click('[data-act=editar]'); await pl.wait_for_selector('#rf-padre')
        check('y en «Editar» el «Sale de» de una caja que ya sale de un splitter está bloqueado', await pl.is_disabled('#rf-padre'))
        st, j = api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'a1': {'padre': 's4', 'mod': ahora}}}}, TL)
        check('el servidor tampoco la deja cambiar el padre de una caja', st >= 400 and 'administrador' in json.dumps(j), (st, j))
        st, j = api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'a1': {'ref': 'Otra referencia', 'padre': 's3', 'mod': ahora}}}}, TL)
        check('pero sí puede editar la referencia dejando el mismo padre', st == 200, (st, j))
        st, j = api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'nueva': {'tipo': 'nap', 'nombre': 'Caja nueva', 'puertos': 8, 'padre': 's4', 'creado': ahora, 'mod': ahora}}}}, TL)
        check('y crear una caja nueva eligiendo de dónde sale', st == 200, (st, j))
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
