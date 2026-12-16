# Al cambiar la ONU en «Equipos en comodato», la ONU nueva pasa a ser también el «Equipo» del cliente (el que usa el lector de la OLT).
# Si la ONU que se carga es la misma que ya figuraba en Equipo (la etiqueta trae …4A y la serie de la OLT …48), no se toca. Chromium real contra workerd.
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
    def cli(cid, nombre, equipo, s):
        return {'id': cid, 'nombre': nombre, 'estado': 'activo', 'nodo': 'PON_1_OLT_1', 'dir': 'Alvear 255', 'equipo': equipo, 'creado': 1, 'mod': now,
                'comodato': [{'t': 'ONU', 'd': 'MERCUSYS MF30G', 's': s, 'n': 1, 'e': 'nuevo', 'o': ''}, {'t': 'Fuente o adaptador', 'd': 'Fuente de corriente de la ONU', 's': '', 'n': 1, 'e': 'nuevo', 'o': ''}]}
    for c in (cli('bc', 'Borca Carola', 'TPLGB918B138', 'TPLGB918B138'), cli('bd', 'Llarrull Facundo', 'TPLGB0949148', '6C:5A:B0:94:91:4F'), cli('be', 'Sin Equipo', '', '')):
        api('PATCH', '/api/doc/clientes/' + shard(c['id']), {'data': {'items': {c['id']: c}}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await ctx.new_page()
        pg.on('pageerror', lambda e: ERR.append('PAGEERROR ' + str(e)))
        await pg.goto(BASE, wait_until='domcontentloaded'); await pg.wait_for_selector('#lg-form', timeout=8000)
        await pg.fill('#lg-user', 'mauro'); await pg.fill('#lg-pass', 'claveSegura1'); await pg.click('#lg-form button[type=submit]')
        await pg.wait_for_selector('#tabs .tab', timeout=10000); await pg.wait_for_function("S.loaded.clientes", timeout=10000)

        async def editar(cid, mac):
            await pg.evaluate("openClient('%s')" % cid); await pg.wait_for_selector('.cm-block')
            await pg.click('[data-cm=editar]'); await pg.wait_for_selector('#cmform')
            await pg.fill('#cm-s0', mac); await pg.press('#cm-s0', 'Tab')
            await pg.click('#cmform button[type=submit]'); await pg.wait_for_selector('#cmform', state='detached', timeout=8000)
            return await pg.evaluate("(()=>{const c=S.clientes.get('%s');return {equipo:c.equipo,onu:c.comodato.find(x=>x.t==='ONU').s}})()" % cid)

        r = await editar('bc', '08:8A:F1:C6:C3:E8')
        check('al cambiar la ONU en el comodato, la nueva pasa a ser el «Equipo» del cliente', r == {'equipo': '08:8A:F1:C6:C3:E8', 'onu': '08:8A:F1:C6:C3:E8'}, r)
        st, j = api('GET', '/api/sync', None, TA)
        srv = next(d['data']['items']['bc'] for d in j['cols']['clientes'] if 'bc' in d['data'].get('items', {}))
        check('y queda guardado en el servidor', srv['equipo'] == '08:8A:F1:C6:C3:E8', srv.get('equipo'))
        await pg.screenshot(path='/tmp/vis/onu_cambio.png')

        r = await editar('bd', '6C:5A:B0:94:91:4A')
        check('si la ONU nueva es la misma que ya figuraba (…4A ↔ …48) el «Equipo» no se toca', r['equipo'] == 'TPLGB0949148' and r['onu'] == '6C:5A:B0:94:91:4A', r)

        r = await editar('be', '2C:3A:E8:77:00:5B')
        check('si el cliente no tenía «Equipo», la ONU cargada pasa a serlo', r['equipo'] == '2C:3A:E8:77:00:5B', r)
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
