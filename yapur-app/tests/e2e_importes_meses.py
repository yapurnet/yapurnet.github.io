# «Deuda mes por mes»: el administrador cambia el importe de cada mes anterior (y desde qué mes se cobra) desde la ficha y desde «Pagar deuda».
# Chromium real contra el servidor de verdad (workerd).
import asyncio, json, os, sys, time, urllib.request, urllib.error
from playwright.async_api import async_playwright

BASE = os.environ['YAPUR_BASE']; CODE = os.environ['YAPUR_CODE']
SHOTS = os.environ.get('VIS_OUT')
res = []
def check(n, c, x=''):
    res.append(bool(c)); print(('ok   ' if c else 'FAIL ') + n + ('' if c else f'  -> {x}'))
def api(method, path, body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    h = {'Content-Type': 'application/json'}
    if token: h['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(BASE + path, method=method, data=data, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=20) as r: return r.status, json.loads(r.read() or b'null')
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b'null')
def shard(cid):
    h = 2166136261
    for ch in cid: h = ((h ^ ord(ch)) * 16777619) & 0xffffffff
    return 'c%02d' % (h % 16)
def pagos(tok, cid):
    st, j = api('GET', '/api/sync', None, tok)
    return sorted([p for d in j['cols']['pagos'] for p in d['data'].get('items', {}).values() if p.get('c') == cid], key=lambda p: (p.get('per') or '', p['metodo']))
ERR = []
async def sin_aviso(pg):
    if await pg.evaluate("S.realRole") != 'tecnico': return
    try:
        await pg.wait_for_selector('[role=dialog] [data-act=no]', timeout=4000)
        await pg.click('[role=dialog] [data-act=no]')
        await pg.wait_for_selector('[role=dialog]', state='detached', timeout=4000)
    except Exception: pass
async def login(br, user, clave, w=420):
    ctx = await br.new_context(bypass_csp=True, viewport={'width': w, 'height': 900})
    await ctx.route('**/fonts.g*/**', lambda r: r.abort())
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
async def sheet(pg): return await pg.inner_text('.sheet')

def add_months(ym, n):
    y, m = int(ym[:4]), int(ym[5:])
    t = y * 12 + (m - 1) + n
    return '%04d-%02d' % (t // 12, t % 12 + 1)
async def main():
    cur = time.strftime('%Y-%m'); hoy = time.strftime('%Y-%m-%d')
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'tec', 'nombre': 'Fernando Paz', 'role': 'tecnico', 'clave': 'fernando1', 'permisos': {'clientesTodos': True, 'cobrarCampo': True}}, TA)
    api('PUT', '/api/doc/planes/p17', {'data': {'nombre': 'Hogar 150', 'bajada': 15, 'subida': 15, 'precio': 17000}}, TA)
    desde = add_months(cur, -6)           # 6 meses anteriores: desde-6 ... cur-1
    base = {'estado': 'activo', 'planId': 'p17', 'dir': 'Calle 1', 'tel': '3844000001', 'alta': '2026-01-10'}
    api('PATCH', '/api/doc/clientes/' + shard('cA'), {'data': {'items': {'cA': dict(base, nombre='Debe Un Rato', desde=desde)}}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await login(br, 'mauro', 'claveSegura1')
        await pg.wait_for_function("S.clientes.size === 1 && S.loaded.pagos", timeout=15000)
        deuda_ant = "(()=>{const c=S.clientes.get('cA');const cur=curMonth();return billing(c).periods.filter(p=>p.per<cur).reduce((t,p)=>t+p.rest,0);})()"
        check('al principio debe 6 meses a 17.000', await pg.evaluate(deuda_ant) == 6 * 17000, await pg.evaluate(deuda_ant))
        await pg.evaluate("openClient('cA')"); await pg.wait_for_selector('[data-act=importes]')
        check('la ficha tiene el botón «Deuda mes por mes»', True)
        await pg.click('[data-act=importes]'); await pg.wait_for_selector('#im-filas [data-imp]')
        filas = await pg.eval_on_selector_all('#im-filas [data-per]', "l=>l.map(e=>[e.dataset.per,e.querySelector('input').value])")
        check('lista los 6 meses anteriores con el importe del plan', len(filas) == 6 and filas[0][0] == desde and filas[-1][0] == add_months(cur, -1) and all(v == '17000' for _, v in filas), filas)
        check('no incluye el mes en curso', all(per != cur for per, _ in filas), filas)
        check('el resumen dice lo que debe', '102.000' in await pg.inner_text('#im-res'), await pg.inner_text('#im-res'))
        if SHOTS: await pg.screenshot(path=SHOTS + '/im1_editor.png')
        # poner el mismo importe a todos y cambiar dos meses
        await pg.fill('#im-todos', '10000'); await pg.click('#im-aplicar')
        p0, p1 = filas[0][0], filas[1][0]
        await pg.fill('#im-' + p0, '0'); await pg.fill('#im-' + p1, '12500')
        check('el resumen se actualiza al escribir', '52.500' in await pg.inner_text('#im-res'), await pg.inner_text('#im-res'))   # 0 + 12.500 + 4*10.000 = 52.500
        await pg.click('#im-go')
        await pg.wait_for_function("(()=>{const c=S.clientes.get('cA');return c&&c.mesImp&&Object.keys(c.mesImp).length>0;})()", timeout=8000)
        mi = await pg.evaluate("S.clientes.get('cA').mesImp")
        check('se guardan los importes de cada mes', mi.get(p0) == 0 and mi.get(p1) == 12500 and len(mi) == 6, mi)
        check('la deuda de meses anteriores queda en 52.500', await pg.evaluate(deuda_ant) == 52500, await pg.evaluate(deuda_ant))
        hist = await pg.evaluate("(S.clientes.get('cA').hist||[]).filter(h=>h.t==='importes')")
        check('queda anotado en el historial del cliente', len(hist) == 1 and 'importe propio' in hist[0].get('d', ''), hist)
        # «Pagar deuda» muestra los importes nuevos y tiene el botón para volver a cambiarlos
        await pg.evaluate("closeModal(); openPagarDeuda('cA')"); await pg.wait_for_selector('#pd-imp')
        txt = await sheet(pg)
        tot = await pg.evaluate("fmtMoney(deudaDe(S.clientes.get('cA')).total)"); mes0 = await pg.evaluate("monthLabel('%s')" % p0)
        check('«Pagar deuda» muestra el total nuevo, el mes de 12.500 y no el mes en 0', tot in txt and '12.500' in txt and mes0 not in txt, (tot, txt[:300]))
        # desde «Pagar deuda» se cambia un mes y se vuelve al pago
        await pg.click('#pd-imp'); await pg.wait_for_selector('#im-filas [data-imp]')
        await pg.fill('#im-' + p1, '20000'); await pg.click('#im-go')
        await pg.wait_for_selector('#pd-imp', timeout=8000)
        txt = await sheet(pg)
        tot2 = await pg.evaluate("fmtMoney(deudaDe(S.clientes.get('cA')).total)")
        check('al guardar desde «Pagar deuda» se vuelve al pago con el total nuevo', 'Pagar deuda' in await pg.inner_text('.sheet-head') and tot2 != tot and tot2 in txt, (tot, tot2, txt[:300]))
        # mover «Cobrar desde» un mes atrás agrega un mes con el importe del plan
        await pg.evaluate("closeModal(); openImportesMeses('cA')"); await pg.wait_for_selector('#im-filas [data-imp]')
        antes = add_months(desde, -1)
        await pg.fill('#im-desde', antes); await pg.dispatch_event('#im-desde', 'change')
        await pg.wait_for_selector('#im-' + antes)
        v_nuevo = await pg.input_value('#im-' + antes); v_p1 = await pg.input_value('#im-' + p1)
        check('un mes más atrás se suma con el importe del plan y lo escrito antes no se pierde', v_nuevo == '17000' and v_p1 == '20000', (v_nuevo, v_p1))
        await pg.click('#im-go')
        await pg.wait_for_function("S.clientes.get('cA').desde === '%s'" % antes, timeout=8000)
        check('«Cobrar desde» se guarda y la deuda suma el mes nuevo', await pg.evaluate(deuda_ant) == 60000 + 17000, await pg.evaluate(deuda_ant))
        # volver todos los meses al importe del plan quita los importes propios
        await pg.evaluate("openImportesMeses('cA')"); await pg.wait_for_selector('#im-filas [data-imp]')
        await pg.fill('#im-todos', '17000'); await pg.click('#im-aplicar'); await pg.click('#im-go')
        await pg.wait_for_function("!S.clientes.get('cA').mesImp", timeout=8000)
        check('dejar todos al importe del plan borra los importes propios', await pg.evaluate(deuda_ant) == 7 * 17000, await pg.evaluate(deuda_ant))
        # sin cambios no hace nada
        await pg.evaluate("openImportesMeses('cA')"); await pg.wait_for_selector('#im-filas [data-imp]'); await pg.click('#im-go')
        await pg.wait_for_selector('[role=dialog]', state='detached', timeout=4000)
        check('guardar sin cambiar nada solo cierra', True)
        await pg.context.close()
        # el técnico no ve el botón ni el aviso del historial
        pt = await login(br, 'tec', 'fernando1')
        await pt.wait_for_function("S.clientes.size === 1", timeout=15000)
        await pt.evaluate("openClient('cA')"); await pt.wait_for_selector('.sheet')
        check('el técnico no tiene el botón de importes', await pt.query_selector('[data-act=importes]') is None)
        check('el técnico no ve los importes en la línea de tiempo', 'Importes de la deuda' not in await sheet(pt))
        await pt.context.close()
        await br.close()
    bad = [e for e in ERR if 'PAGEERROR' in e]
    check('sin errores de página', not bad, bad[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res)))
    sys.exit(0 if all(res) else 1)
asyncio.run(main())
