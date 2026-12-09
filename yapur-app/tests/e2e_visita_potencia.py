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
async def abrir(pg): await pg.evaluate("(()=>{const d=document.getElementById('cf-tecnicos');if(d)d.open=true;})()")   # los datos técnicos vienen plegados
async def main():
    hoy = time.strftime('%Y-%m-%d'); cur = time.strftime('%Y-%m')
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'juan', 'nombre': 'Juan Tecnico', 'role': 'tecnico', 'clave': 'juan1234'}, TA)
    st, ul = api('GET', '/api/users', token=TA); lista = ul['users'] if isinstance(ul, dict) else ul
    juan = next(u for u in lista if u['usuario'] == 'juan')
    st, j = api('POST', '/api/olt/token', {}, TA); TK = j['token']
    mp = [{'sn': 'TPLGMAPA%04d' % (1000 + i), 'port': '2/%d' % i} for i in range(1, 61)] + [{'sn': 'TPLGREC00002', 'port': '3/9'}, {'sn': 'TPLGREC00003', 'port': '3/10'}]
    api('POST', '/api/olt/ingest', {'lect': [], 'mapa': mp, 'off': []}, TK)
    api('PATCH', '/api/doc/red/puntos', {'data': {'items': {
        'n1': {'tipo': 'nap', 'nombre': 'N3 · Caja 1/4 pon 43', 'ref': 'Poste frente a la plaza,   esquina Mitre', 'puertos': 8, 'lat': -28.4601, 'lng': -62.8301, 'creado': 1, 'mod': 1},
        'nf': {'tipo': 'nap', 'nombre': 'N7 · Caja llena', 'puertos': 2, 'lat': -28.4602, 'lng': -62.8302, 'creado': 1, 'mod': 1}}}}, TA)
    def cli(cid, nombre, **kw):
        d = {'nombre': nombre, 'estado': 'activo', 'dir': 'Calle ' + cid, 'loc': 'Añatuya', 'tel': '3844000000', 'creado': 1, 'mod': 1}; d.update(kw)
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: d}}}, TA)
    cli('a1', 'Vecino Uno', tec='fibra', ip='10.20.43.2', nodo='PON_3_OLT_1', nap='n1', napPuerto=1, lat=-28.46, lng=-62.83)
    cli('a2', 'Vecino Dos', tec='fibra', ip='10.20.43.3', nodo='PON_3_OLT_1', nap='n1', napPuerto=2, lat=-28.46, lng=-62.83)
    cli('f1', 'Lleno Uno', tec='fibra', ip='10.20.43.4', nodo='PON_3_OLT_1', nap='nf', napPuerto=1, lat=-28.46, lng=-62.83)
    cli('f2', 'Lleno Dos', tec='fibra', ip='10.20.43.5', nodo='PON_3_OLT_1', nap='nf', napPuerto=2, lat=-28.46, lng=-62.83)
    cli('r1', 'Reclamo Uno', tec='fibra', ip='10.20.43.6', nodo='PON_3_OLT_1', equipo='TPLGREC00001')            # sin ubicación, sin caja
    cli('r2', 'Reclamo Dos', tec='fibra', ip='10.20.43.7', nodo='PON_3_OLT_1', nap='n1', napPuerto=5, lat=-28.46, lng=-62.83, equipo='TPLGREC00002')
    cli('r3', 'Visita Tres', tec='fibra', ip='10.20.43.8', nodo='PON_3_OLT_1', nap='n1', napPuerto=6, lat=-28.46, lng=-62.83, equipo='TPLGREC00003')
    cli('w1', 'Antena Uno', tec='wireless', ip='192.168.103.2', nodo='NODO LEO', lat=-28.46, lng=-62.83)
    cli('r4', 'Visita Cuatro', tec='fibra', ip='10.20.43.9', nodo='PON_3_OLT_1', nap='n1', napPuerto=7, lat=-28.46, lng=-62.83, equipo='TPLGREC00004')
    def orden(oid, cid, tipo, estado): api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {oid: {'tipo': tipo, 'clientId': cid, 'estado': estado, 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': juan['id']}}}}, TA)
    orden('o1', 'r1', 'falla', 'pendiente'); orden('o2', 'r2', 'falla', 'en_curso'); orden('o3', 'r3', 'visita', 'en_curso'); orden('o4', 'w1', 'falla', 'en_curso'); orden('o5', 'r4', 'falla', 'en_curso')
    def hist(cid):
        st, d = api('GET', '/api/doc/clientes/' + shard(cid), token=TA)
        return [h for h in ((d.get('data', d).get('items', {}).get(cid, {})).get('hist') or []) if h.get('t') == 'potencia']
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'juan', 'juan1234')
        await pg.click('#tabs [data-tab=ordenes]'); await pg.wait_for_selector('[data-oid="o1"]')

        # ---- reclamo de un cliente ya instalado: la tarjeta pide lo que falta ----
        av = await pg.inner_text('[data-oid="o1"] [data-guia-orden]')
        check('un reclamo avisa «Aprovechá la visita» con lo que falta del cliente', 'Aprovechá la visita' in av and 'geolocalizar al cliente' in av and 'designar la caja NAP' in av, av)
        check('antes de llegar no pide la potencia', 'potencia' not in av, av)
        await pg.click('[data-oid="o1"] [data-guia-orden] [data-oact=guia]'); await pg.wait_for_selector('#cf-guia', timeout=5000)
        t = await pg.inner_text('#cf-guia')
        check('«Completar» abre la ficha con la guía aunque el cliente ya esté activo, y arranca por la casa', '¿Ya estás en la casa del cliente?' in t and 'Estoy en la casa: tomar la ubicación' in t, t)
        await pg.click('#cf-guia [data-g=saltar-casa]')
        t = await pg.inner_text('#cf-guia')
        check('después sigue con las cajas del PON 3 (la llena, apagada y al final)', '¿De cuál caja sale?' in t and 'N3 · Caja 1/4 pon 43' in t and 'N7 · Caja llena' in t and 'llena (2/2)' in t and t.index('N3 · Caja 1/4 pon 43') < t.index('N7 · Caja llena') and await pg.locator('#cf-guia .gcaja.llena[disabled]').count() == 1, t)

        # ---- puerto libre ----
        await pg.click('#cf-guia [data-g=caja-usar][data-v=n1]')
        await pg.wait_for_function("document.querySelector('#cf-guia').innerText.includes('¿Qué puerto usaste?')", timeout=5000)
        t = await pg.inner_text('#cf-guia')
        check('con la caja elegida muestra los puertos (1 y 2 usados por vecinos; 5, 6 y 7 por otros clientes): quedan libres 3, 4 y 8', await pg.locator('#cf-guia .gpuerto.usado').count() == 5 and await pg.locator('#cf-guia .gpuerto:not(.usado)').count() == 3 and 'Tocá el número' in t, t)
        libres = await pg.eval_on_selector_all('#cf-guia .gpuerto:not(.usado) b', 'o => o.map(x => x.textContent)')
        check('y son justo el 3, el 4 y el 8', libres == ['3', '4', '8'], libres)
        await abrir(pg)
        ops = await pg.eval_on_selector_all('#cf-nap option', 'o => o.map(x => x.textContent)')
        check('la lista de cajas de la ficha muestra la referencia que escribió el técnico (en una línea) y deja igual la que no tiene', any(x.startswith('N3 · Caja 1/4 pon 43 (Poste frente a la plaza, esquina Mitre) · 5/8 puertos') for x in ops) and any(x.startswith('N7 · Caja llena · 2/2 puertos') for x in ops), ops)
        check('y en la guía, al elegirla, también', 'Caja: N3 · Caja 1/4 pon 43 (Poste frente a la plaza, esquina Mitre)' in await pg.inner_text('#cf-guia'), await pg.inner_text('#cf-guia'))
        check('una referencia muy larga se recorta', await pg.evaluate("napRef({ref:'x'.repeat(200)}).length") == 70 and await pg.evaluate("napRef({})") == '')
        await pg.click('#cf-guia [data-g=puerto][data-v="3"]')
        check('al tocarlo lo carga en el campo Puerto', await pg.input_value('#cf-nap-puerto') == '3')
        t = await pg.inner_text('#cf-guia')
        check('y la guía ya no pregunta el puerto: lo muestra hecho', 'Puerto 3' in t and '¿Qué puerto usaste?' not in t, t)
        await pg.select_option('#cf-nap', 'nf'); await pg.fill('#cf-nap-puerto', '')
        await pg.wait_for_function("document.querySelector('#cf-guia').innerText.includes('llena')", timeout=5000)
        check('si la caja está llena lo dice y ofrece otra', 'Esa caja está llena' in await pg.inner_text('#cf-guia'))
        await pg.evaluate("closeModal()")

        # ---- en la casa: la tarjeta recuerda anotar la potencia ----
        await pg.wait_for_selector('[data-oid="o2"] [data-guia-orden]', timeout=8000)
        av = await pg.inner_text('[data-oid="o2"] [data-guia-orden]')
        check('en curso, con la serie cargada, recuerda anotar la potencia de la ONU', 'Antes de terminar' in av and 'anotar la potencia de la ONU' in av and 'serie de la ONU' not in av, av)
        check('una antena no la pide', await pg.query_selector('[data-oid="o4"] [data-guia-orden]') is None)

        # ---- terminar: la potencia leída de la OLT queda anotada en el historial ----
        await pg.click('[data-oid="o2"] [data-oact=next]'); await pg.wait_for_selector('#fform #ff-pot', timeout=8000)
        check('al terminar aparece «Potencia de la ONU» con el botón para leerla', await pg.locator('#ff-pot-leer').count() == 1)
        def resp(ped): api('POST', '/api/olt/ingest', {'lect': [{'sn': ped['sn'], 'rx': -21.5, 'tx': 2.1, 'est': 'online', 'port': '3/9'}]}, TK)
        tarea = asyncio.ensure_future(lector_async(TK, resp=resp))
        await pg.click('#ff-pot-leer')
        await pg.wait_for_function("document.querySelector('#ff-pot').value !== ''", timeout=25000); await tarea
        tx = await pg.inner_text('#ff-pot-st')
        check('la lectura de la OLT llena el campo y lo dice', await pg.input_value('#ff-pot') == '-21,5' and 'Leída de la OLT' in tx and '-21,5' in tx, tx)
        await pg.fill('#ff-res', 'Se cambió el conector.')
        await pg.click('#fform button[type=submit]')
        h = []
        for _ in range(40):
            h = hist('r2')
            if h: break
            time.sleep(0.25)
        check('queda anotada en el historial del cliente, leída de la OLT y con la fecha', len(h) == 1 and h[0]['f'] == await pg.evaluate('todayStr()') and '-21,5 dBm' in h[0]['d'] and 'leída de la OLT' in h[0]['d'], h)
        st, d = api('GET', '/api/olt/cliente/r2', None, TA)
        check('y no pisa la lectura de la OLT con una medida a mano', d.get('rx') == -21.5 and not d.get('manual'), d)

        # ---- terminar: medida a mano mala ----
        await pg.wait_for_selector('[data-oid="o3"] [data-oact=next]', timeout=8000)
        await pg.click('[data-oid="o3"] [data-oact=next]'); await pg.wait_for_selector('#fform #ff-pot', timeout=8000)
        await pg.fill('#ff-pot', '5'); await pg.fill('#ff-res', 'Visita.')
        await pg.click('#fform button[type=submit]'); await pg.wait_for_timeout(600)
        st, o3 = api('GET', '/api/doc/ordenes/' + cur, token=TA)
        check('una potencia que no es negativa no deja cerrar la orden', await pg.query_selector('#fform') is not None and o3['data']['items']['o3']['estado'] == 'en_curso', o3['data']['items']['o3'])
        await pg.fill('#ff-pot', '-29,5')
        await pg.wait_for_function("document.querySelector('#ff-pot-st').textContent.includes('peor que')", timeout=8000)
        check('si es peor que el límite, avisa que revise conectores y fibra', 'revisá los conectores' in await pg.inner_text('#ff-pot-st'))
        await pg.click('#fform button[type=submit]')
        h = []
        for _ in range(40):
            h = hist('r3')
            if h: break
            time.sleep(0.25)
        check('la medida a mano queda en el historial con quién la cargó', len(h) == 1 and '-29,5 dBm' in h[0]['d'] and 'medida a mano' in h[0]['d'] and 'Juan Tecnico' in h[0]['d'], h)
        st, d = api('GET', '/api/olt/cliente/r3', None, TA)
        check('y también queda en Señal como medida a mano (mala señal)', d.get('rx') == -29.5 and d.get('manual') is True, d)

        # ---- sin potencia: no bloquea ----
        await pg.click('[data-oid="o5"] [data-oact=next]'); await pg.wait_for_selector('#fform #ff-pot', timeout=8000)
        await pg.fill('#ff-res', 'Visita sin medir.'); await pg.click('#fform button[type=submit]'); await pg.wait_for_timeout(1500)
        st, o5 = api('GET', '/api/doc/ordenes/' + cur, token=TA)
        check('si no carga la potencia, igual cierra (solo sugiere)', o5['data']['items']['o5']['estado'] == 'hecha' and not hist('r4'), o5['data']['items']['o5'])
        # la antena no pide potencia
        await pg.click('[data-oid="o4"] [data-oact=next]'); await pg.wait_for_selector('#fform', timeout=8000)
        check('en una antena el formulario de terminar no pide potencia', await pg.query_selector('#ff-pot-box') is None)
        await br.close()
    check('sin errores de página', not [e for e in ERR if e.startswith('PAGEERROR')], ERR)
    sys.exit(0 if all(res) else 1)
asyncio.run(main())
