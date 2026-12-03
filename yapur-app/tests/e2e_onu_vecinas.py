# ONU sin cliente en Señal: la tarjeta de «Con mala señal» se toca, muestra las ONU vecinas del mismo PON y permite vincular la ONU a la ficha. Chromium real contra workerd.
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

async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    st, j = api('POST', '/api/olt/token', {}, TA); TK = j['token']
    hoy = time.strftime('%Y-%m-%d')
    cli = lambda i, n, d='', **x: api('PATCH', '/api/doc/clientes/' + shard(i), {'data': {'items': {i: dict({'nombre': n, 'estado': 'activo', 'dir': d, 'alta': hoy}, **x)}}}, TA)
    cli('va', 'Ana Vecina', 'Calle Uno 10', equipo='TPLGVEC00019'); cli('vb', 'Beto Vecino', 'Calle Dos 20', equipo='TPLGVEC00022')
    cli('vc', 'Carla Lejana', 'Calle Tres 30', equipo='TPLGVEC00030'); cli('ob', 'Objetivo Cinco', 'Calle Cinco 50')
    lect = [{'sn': sn, 'port': port, 'rx': rx, 'name': ''} for sn, port, rx in [('TPLGVEC00019', '5/19', -20), ('TPLGVEC00022', '5/22', -21), ('TPLGVEC00030', '5/30', -22), ('TPLGHUER0020', '5/20', -31)]]
    # lectura completa como la del lector cada 12 h: lecturas + lista serie→puerto (el servidor la acepta con 50 o más) + ONU apagadas
    mapa = [{'sn': x['sn'], 'port': x['port']} for x in lect] + [{'sn': 'TPLGRELL%04d' % i, 'port': '1/%d' % i} for i in range(1, 51)]
    api('POST', '/api/olt/ingest', {'lect': lect, 'mapa': mapa, 'off': []}, TK)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.click('#tabs [data-tab=senal]'); await pg.wait_for_selector('.sn-row', timeout=8000)
        tx = await pg.inner_text('.sn-row')
        check('la ONU sin cliente con mala señal muestra su puerto y sus serie', 'ONU sin cliente' in tx and '5/20' in tx and 'TPLGHUER0020' in tx, tx)
        check('muestra las vecinas del mismo PON con su cliente y dirección', 'ONU 19 · Ana Vecina (Calle Uno 10)' in tx and 'ONU 22 · Beto Vecino' in tx, tx)
        check('no mezcla a la que está lejos', 'Carla' not in tx, tx)
        check('avisa que se puede tocar', 'Tocá para ver' in tx, tx)
        await pg.screenshot(path='/tmp/onu_vecinas_lista.png')
        await pg.click('.sn-row')
        await pg.wait_for_selector('[role=dialog] .sn-q', timeout=5000)
        m = await pg.inner_text('[role=dialog]')
        check('al tocarla se abre su ficha con PON, ONU, serie y que no tiene nombre en la OLT', 'PON 5 · ONU 20' in m and 'TPLGHUER0020' in m and 'ningún nombre' in m, m)
        check('la ficha también muestra las vecinas', 'Ana Vecina' in m and 'Beto Vecino' in m, m)
        await pg.screenshot(path='/tmp/onu_vecinas_ficha.png')
        await pg.fill('[role=dialog] .sn-q', 'objetivo')
        await pg.click('[role=dialog] .sn-res button')
        await pg.wait_for_selector('[role=dialog]', state='detached', timeout=8000)
        st, j = api('GET', '/api/olt/cliente/ob', None, TA)
        check('desde la ficha se vincula la ONU al cliente elegido', j['sn'] == 'TPLGHUER0020' and j['rx'] == -31 and j['port'] == '5/20', j)
        await pg.wait_for_function("document.querySelector('.sn-row').textContent.includes('Objetivo Cinco')", timeout=8000)
        check('la tarjeta pasa a mostrar al cliente en vez de «ONU sin cliente»', 'ONU sin cliente' not in await pg.inner_text('.sn-row'))
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
