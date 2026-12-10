# Al escribir el DNI en la ficha del cliente, la oficina ve el nombre completo (apellido primero) sacado del padrón de ARCA: lo completa solo si el nombre está vacío,
# ofrece usarlo si ya hay otro y deja elegir si el número es de dos personas. También trae el domicilio fiscal (Av. Belgrano 500) y lo deja corregir (vive en Av. España 150). El técnico no hace esa búsqueda. Chromium real contra workerd con un ARCA de mentira.
import asyncio, json, os, subprocess, sys, tempfile, time, urllib.request, urllib.error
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
ERR = []; PEDIDOS = []
async def entrar(br, user, clave):
    ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 900}, geolocation={'latitude': -28.46, 'longitude': -62.83, 'accuracy': 10}, permissions=['geolocation'])
    await ctx.route('**/fonts.g*/**', lambda r: r.abort())
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: ERR.append('PAGEERROR ' + str(e)))
    pg.on('request', lambda r: PEDIDOS.append(r.url) if '/api/padron' in r.url else None)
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
    api('PATCH', '/api/doc/ajustes/general', {'data': {'recibo': {'leyenda': 'YAPUR.NET', 'razon': 'YAPUR Miguel Matias', 'cuit': '20325478307', 'iibb': '20325478307', 'dom': 'Lavalle 157'}}}, TA)
    st, j = api('POST', '/api/arca/clave', {}, TA)
    d = tempfile.mkdtemp(); open(d + '/r.csr', 'w').write(j['csr'])
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', d + '/ca.key', '-out', d + '/ca.pem', '-subj', '/CN=AC', '-days', '30'], check=True, capture_output=True)
    subprocess.run(['openssl', 'x509', '-req', '-in', d + '/r.csr', '-CA', d + '/ca.pem', '-CAkey', d + '/ca.key', '-CAcreateserial', '-out', d + '/c.pem', '-days', '700'], check=True, capture_output=True)
    api('POST', '/api/arca/certificado', {'pem': open(d + '/c.pem').read()}, TA); api('PUT', '/api/arca', {'pv': 3, 'amb': 'prod'}, TA)
    api('POST', '/api/users', {'usuario': 'juan', 'nombre': 'Juan Tecnico', 'role': 'tecnico', 'clave': 'juan1234'}, TA)
    st, ul = api('GET', '/api/users', token=TA); juan = next(u for u in ul['users'] if u['usuario'] == 'juan')
    api('PATCH', '/api/doc/clientes/' + shard('p1'), {'data': {'items': {'p1': {'nombre': '', 'estado': 'pendiente', 'loc': 'Añatuya', 'dir': 'Calle 1', 'tel': '3844000000', 'creado': 1, 'mod': 1}}}}, TA)
    api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {'o1': {'tipo': 'instalacion', 'clientId': 'p1', 'estado': 'en_curso', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': juan['id'], 'mod': int(time.time() * 1000)}}}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'mauro', 'claveSegura1')
        await pg.evaluate("openClientForm()"); await pg.wait_for_selector('#cf-dni')
        # ---- 1. nombre vacío + DNI: se completa solo ----
        await pg.fill('#cf-dni', '32547831')
        await pg.wait_for_function("document.querySelector('#cf-nombre').value === 'Yapur Mauro Miguel'", timeout=8000)
        t = await pg.inner_text('#cf-dni-nom')
        check('con el DNI, el nombre vacío se completa solo: apellido primero', True)
        await pg.evaluate("document.querySelector('#cf-dni').scrollIntoView({block:'center'})"); await pg.screenshot(path='/tmp/arca_dni_1.png')
        check('con el DNI también se completa el domicilio y la localidad', await pg.input_value('#cf-dir') == 'Av. Belgrano 500' and await pg.input_value('#cf-loc') == 'Añatuya', [await pg.input_value('#cf-dir'), await pg.input_value('#cf-loc')])
        td = await pg.inner_text('#cf-dir-arca')
        check('avisa que es el domicilio fiscal y que se puede cambiar', 'Domicilio completado desde ARCA' in td and 'Av. Belgrano 500, Añatuya' in td and 'cambialo' in td, td)
        await pg.evaluate("document.querySelector('#cf-dir').scrollIntoView({block:'center'})"); await pg.screenshot(path='/tmp/arca_dni_dom.png')
        check('y avisa que vino de ARCA y que hay que revisarlo', 'Nombre completado desde ARCA' in t and 'Revisalo' in t, t)
        # ---- 2. un número de dos personas: hay que elegir ----
        await pg.fill('#cf-dni', '20111222')
        await pg.wait_for_selector('#cf-dni-nom [data-pn]', timeout=8000)
        t = await pg.inner_text('#cf-dni-nom')
        check('si el número es de dos personas, muestra las dos para elegir', 'Hay 2 personas' in t and 'Perez Juan Carlos' in t and 'Perez Maria Elena' in t, t)
        await pg.screenshot(path='/tmp/arca_dni_2.png')
        check('y no cambia el nombre hasta que se elige', await pg.input_value('#cf-nombre') == 'Yapur Mauro Miguel')
        await pg.click('#cf-dni-nom [data-pn="1"]')
        check('al elegir una, se completa el nombre', await pg.input_value('#cf-nombre') == 'Perez Maria Elena', await pg.input_value('#cf-nombre'))
        check('si esa persona no tiene domicilio en ARCA, se saca el de la otra (no es suyo) y avisa que se cargue a mano', await pg.input_value('#cf-dir') == '' and await pg.input_value('#cf-loc') == '' and 'no informa el domicilio' in await pg.inner_text('#cf-dir-arca'), [await pg.input_value('#cf-dir'), await pg.inner_text('#cf-dir-arca')])
        # ---- 3. ya hay un nombre escrito a mano: no se pisa, se ofrece ----
        await pg.fill('#cf-nombre', 'Mauro Yapur')
        await pg.fill('#cf-dni', ''); await pg.fill('#cf-dni', '32547831')
        await pg.wait_for_selector('#cf-dni-nom [data-pn]', timeout=8000)
        check('con un nombre ya escrito no lo pisa', await pg.input_value('#cf-nombre') == 'Mauro Yapur')
        check('ofrece usar el de ARCA', 'Yapur Mauro Miguel' in await pg.inner_text('#cf-dni-nom'))
        await pg.click('#cf-dni-nom [data-pn="0"]')
        check('y lo usa si se toca', await pg.input_value('#cf-nombre') == 'Yapur Mauro Miguel')
        check('al usarlo, el domicilio (vacío) también se completa', await pg.input_value('#cf-dir') == 'Av. Belgrano 500', await pg.input_value('#cf-dir'))
        # ---- 3b. el domicilio de ARCA no es el de hoy: se corrige y no se pisa ----
        await pg.fill('#cf-dir', 'Av. España 150'); await pg.fill('#cf-loc', 'Centro')
        await pg.fill('#cf-dni', ''); await pg.fill('#cf-dni', '32547831')
        await pg.wait_for_selector('#cf-dir-arca [data-pd]', timeout=8000)
        check('lo que corrigió a mano no se pisa (ni dirección ni barrio)', await pg.input_value('#cf-dir') == 'Av. España 150' and await pg.input_value('#cf-loc') == 'Centro', [await pg.input_value('#cf-dir'), await pg.input_value('#cf-loc')])
        td = await pg.inner_text('#cf-dir-arca')
        check('ofrece el de ARCA, aclarando que es el fiscal', 'Av. Belgrano 500, Añatuya' in td and 'fiscal' in td, td)
        await pg.evaluate("document.querySelector('#cf-dir').scrollIntoView({block:'center'})"); await pg.screenshot(path='/tmp/arca_dni_dom2.png')
        await pg.click('#cf-dir-arca [data-pd]')
        check('y se puede usar el de ARCA si se toca (el barrio escrito se respeta)', await pg.input_value('#cf-dir') == 'Av. Belgrano 500' and await pg.input_value('#cf-loc') == 'Centro', [await pg.input_value('#cf-dir'), await pg.input_value('#cf-loc')])
        # ---- 4. un DNI que ARCA no tiene ----
        await pg.fill('#cf-dni', '11111111'); await pg.wait_for_function("document.querySelector('#cf-dni-nom').innerText.includes('no tiene a nadie')", timeout=8000)
        check('un DNI que ARCA no tiene avisa que se cargue a mano', await pg.input_value('#cf-nombre') == 'Yapur Mauro Miguel')
        # ---- 5. con 11 números (CUIL) también ----
        await pg.fill('#cf-nombre', ''); await pg.fill('#cf-dni', '20-32547831-5')
        await pg.wait_for_function("document.querySelector('#cf-nombre').value === 'Yapur Mauro Miguel'", timeout=8000)
        check('un CUIL completo también completa el nombre', True)
        # ---- 5b. se guarda lo que quedó en el campo, no lo de ARCA ----
        await pg.fill('#cf-nombre', ''); await pg.fill('#cf-dir', ''); await pg.fill('#cf-loc', ''); await pg.fill('#cf-dni', ''); await pg.fill('#cf-dni', '32547831')
        await pg.wait_for_function("document.querySelector('#cf-dir').value === 'Av. Belgrano 500'", timeout=8000)
        await pg.fill('#cf-dir', 'Av. España 150'); await pg.fill('#cf-tel', '3844 56-2605')
        await pg.click('[role=dialog] button[type=submit]'); await pg.wait_for_timeout(1500)
        g = await pg.evaluate("(()=>{const c=[...S.clientes.values()].find(c=>c.nombre==='Yapur Mauro Miguel');return c?{dir:c.dir,loc:c.loc}:null})()")
        check('el cliente se guarda con la dirección corregida (Av. España 150), no con la fiscal', g and g['dir'] == 'Av. España 150', g)
        await pg.evaluate("openClientForm()"); await pg.wait_for_selector('#cf-dni')
        # ---- 6. incompleto: no busca ----
        antes = len(PEDIDOS)
        await pg.fill('#cf-dni', '3254'); await pg.wait_for_timeout(1500)
        check('con el DNI incompleto no busca nada', len(PEDIDOS) == antes and await pg.inner_text('#cf-dni-nom') == '', [len(PEDIDOS), antes])
        await pg.screenshot(path='/tmp/arca_dni_oficina.png')
        await br.close()
        # ---- 7. el técnico no hace esta búsqueda ----
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        PEDIDOS.clear()
        pt = await entrar(br, 'juan', 'juan1234')
        await pt.evaluate("openClientForm('p1')"); await pt.wait_for_selector('#cf-dni', timeout=8000)
        await pt.fill('#cf-dni', '32547831'); await pt.wait_for_timeout(1500)
        check('al técnico no se le busca el nombre', not PEDIDOS and await pt.query_selector('#cf-dni-nom') is None, PEDIDOS)
        await br.close()
    print('\nERRORES:', 'ninguno' if not ERR else ERR)
    print(f'{sum(res)} ok, {len(res) - sum(res)} con fallas')
    sys.exit(0 if all(res) and not ERR else 1)
asyncio.run(main())
