# El código de la ONU (serie o MAC) ya no se puede escribir de cualquier manera: los técnicos cargaban el nombre del equipo («MERCUSYS MF30G») o «0».
# Se valida al escribir (ficha, guía, comodato) y el servidor lo frena para quien no es de la oficina. Chromium real contra workerd.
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
    ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 900})
    await ctx.route('**/fonts.g*/**', lambda r: r.abort())
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: ERR.append('PAGEERROR ' + str(e)))
    await pg.goto(BASE, wait_until='domcontentloaded'); await pg.wait_for_selector('#lg-form', timeout=8000)
    await pg.fill('#lg-user', user); await pg.fill('#lg-pass', clave); await pg.click('#lg-form button[type=submit]')
    await pg.wait_for_selector('#tabs .tab', timeout=10000)
    await pg.wait_for_function('S.loaded.clientes', timeout=15000)
    try:
        await pg.wait_for_selector('[role=dialog] [data-act=si]', timeout=3000)
        await pg.click('[role=dialog] [data-act=si]'); await pg.wait_for_selector('[role=dialog]', state='detached', timeout=4000)
    except Exception: pass
    b = pg.get_by_text('Entendido, aceptar')
    if await b.count(): await b.click(); await pg.wait_for_timeout(300)
    return pg

async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'juan', 'nombre': 'Juan Tecnico', 'role': 'tecnico', 'clave': 'juan1234'}, TA)
    hoy = time.strftime('%Y-%m-%d')
    for cid, nom, eq in (('a', 'Cliente Viejo', 'Reyee'), ('b', 'Cliente Nuevo', '')):
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: {'nombre': nom, 'estado': 'activo', 'tec': 'fibra', 'nodo': 'PON_1_OLT_1', 'dir': 'Calle ' + cid, 'alta': hoy, 'equipo': eq, 'creado': 1, 'mod': 1}}}}, TA)
    cl = lambda cid: (api('GET', '/api/doc/clientes/' + shard(cid), token=TA)[1].get('data') or {}).get('items', {}).get(cid, {})
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'mauro', 'claveSegura1')
        await pg.wait_for_function("S.clientes.size >= 2", timeout=10000)

        # 1) la regla: serie (4 letras + 8 hexadecimales), MAC (12 hexadecimales), nada de nombres ni cosas cortas
        r = await pg.evaluate("""(()=>{const f=v=>{const k=onuIdCheck(v);return [k.ok,k.val||'',k.msg||'']};return {
          serie:f('tplg c70a-d1b2'), mac:f('088af1c6e640'), mac2:f('08-8a-f1-c6-e6-40'), mac3:f('08:8A:F1:C6:E6:40'), hex16:f('48575443 1A2B3C4D'),
          modelo:f('MERCUSYS MF30G'), cero:f('0'), marca:f('Reyee'), corto:f('TPLG1234'), largo:f('TPLGC70AD1B2X'), letraO:f('TPLGC70AD1BO'), simbolo:f('TPLG#C70AD1B'), vacio:f('')}})()""")
        check('una serie con espacios y guiones se ordena (TPLGC70AD1B2)', r['serie'][0] and r['serie'][1] == 'TPLGC70AD1B2', r['serie'])
        check('una MAC pegada, con guiones o con dos puntos queda con dos puntos', all(r[k][0] and r[k][1] == '08:8A:F1:C6:E6:40' for k in ('mac', 'mac2', 'mac3')), [r['mac'], r['mac2'], r['mac3']])
        check('una serie de 16 caracteres hexadecimales también vale', r['hex16'][0], r['hex16'])
        check('el nombre o modelo del equipo no vale y se lo dice', not r['modelo'][0] and 'nombre o el modelo' in r['modelo'][2], r['modelo'])
        check('«0» y una marca suelta no valen', not r['cero'][0] and not r['marca'][0], [r['cero'], r['marca']])
        m = await pg.evaluate("(()=>{const f=v=>{const k=onuIdCheck(v,true);return [k.ok,k.val||'',k.msg||'']};return {serie:f('TPLGC70AD1B2'),mac:f('6c 5a c7:0a-d1b2'),modelo:f('MERCUSYS MF30G'),corto:f('6C5AC70A'),vacio:f('')}})()")
        check('en la carga del técnico solo vale la MAC: la serie se rechaza y la MAC se ordena', not m['serie'][0] and 'MAC' in m['serie'][2] and m['mac'] == [True, '6C:5A:C7:0A:D1:B2', ''], m)
        check('y los mensajes hablan de la MAC', 'MAC' in m['modelo'][2] and 'la MAC tiene 12' in m['corto'][2] and 'MAC' in m['vacio'][2], m)
        check('dice cuántos caracteres faltan o sobran', 'Faltan 4' in r['corto'][2] and 'Sobra 1' in r['largo'][2], [r['corto'], r['largo']])
        check('una O en lugar de un 0 se marca', not r['letraO'][0] and 'O en lugar de un 0' in r['letraO'][2], r['letraO'])
        check('los símbolos no valen y vacío no es válido', not r['simbolo'][0] and not r['vacio'][0], [r['simbolo'], r['vacio']])

        # 2) la ficha: el nombre del equipo no se guarda; lo que ya estaba no molesta; una MAC se guarda ordenada
        await pg.evaluate("openClientForm('a')"); await pg.wait_for_selector('#cform', timeout=8000)
        await pg.fill('#cf-tel', '3844000000')
        await pg.evaluate("document.querySelector('#cform').requestSubmit()")
        await pg.wait_for_function("S.clientes.get('a').tel === '3844000000'", timeout=8000)
        check('un código viejo que ya estaba («Reyee») no impide guardar otros datos y queda igual', cl('a').get('equipo') == 'Reyee' and cl('a').get('tel') == '3844000000', cl('a'))
        await pg.evaluate("openClientForm('a')"); await pg.wait_for_selector('#cform', timeout=8000)
        await pg.fill('#cf-equipo', 'MERCUSYS MF30G'); await pg.wait_for_timeout(150)
        check('al escribir el modelo, el campo lo marca enseguida', 'nombre o el modelo' in await pg.inner_text('#cf-equipo-st'), await pg.inner_text('#cf-equipo-st'))
        await pg.evaluate("document.querySelector('#cform').requestSubmit()"); await pg.wait_for_timeout(700)
        tt = await pg.evaluate("[...document.querySelectorAll('.toast')].map(t=>t.textContent).join(' | ')")
        check('no lo guarda: avisa «Equipo: …»', 'Equipo:' in tt and cl('a').get('equipo') == 'Reyee', [tt, cl('a')])
        await pg.fill('#cf-equipo', '088af1c6e640')
        await pg.evaluate("document.querySelector('#cform').requestSubmit()")
        await pg.wait_for_function("S.clientes.get('a').equipo === '08:8A:F1:C6:E6:40'", timeout=8000)
        check('una MAC válida se guarda ordenada', cl('a').get('equipo') == '08:8A:F1:C6:E6:40', cl('a'))

        # 3) el comodato: la ONU no lleva el nombre del modelo como serie, y no copia un equipo inválido de la ficha
        ini = await pg.evaluate("(()=>{const c=Object.assign({},S.clientes.get('a'),{equipo:'MERCUSYS MF30G',comodato:null});return cmInicial(c).map(r=>r.s)})()")
        check('el comodato nuevo no copia un nombre de equipo como serie', ini[0] == '', ini)
        await pg.evaluate("openComodatoEditor('b')"); await pg.wait_for_selector('#cmform', timeout=8000)
        await pg.fill('#cm-s0', 'MERCUSYS MF30G')
        await pg.evaluate("document.querySelector('#cmform').requestSubmit()"); await pg.wait_for_timeout(700)
        tt = await pg.evaluate("[...document.querySelectorAll('.toast')].map(t=>t.textContent).join(' | ')")
        check('el comodato no guarda el modelo como serie de la ONU', 'ONU' in tt and not cl('b').get('comodato'), [tt, cl('b').get('comodato')])
        await pg.fill('#cm-s0', '08-8a-f1-c6-e6-41')
        await pg.evaluate("document.querySelector('#cmform').requestSubmit()")
        await pg.wait_for_function("(S.clientes.get('b').comodato||[]).length > 0", timeout=8000)
        check('con una MAC válida lo guarda ordenado', (cl('b').get('comodato') or [{}])[0].get('s') == '08:8A:F1:C6:E6:41', cl('b').get('comodato'))
        await pg.evaluate("closeModal()")

        # 4) el servidor: un técnico no puede escribir el nombre del equipo (aunque tenga la app vieja)
        pt = await entrar(br, 'juan', 'juan1234')
        await pt.wait_for_function("S.clientes.size >= 2", timeout=10000)
        mal = await pt.evaluate("async()=>{try{await putItem('clientes',clientShard('b'),'b',{equipo:'MERCUSYS MF30G',mod:Date.now()});return 'ok'}catch(e){return String((e&&e.message)||e)}}")
        check('el servidor frena al técnico que escribe el modelo como código', mal != 'ok' and 'código de la etiqueta' in mal and cl('b').get('equipo') != 'MERCUSYS MF30G', [mal, cl('b').get('equipo')])
        bien = await pt.evaluate("async()=>{try{await putItem('clientes',clientShard('b'),'b',{equipo:'TPLGAB000001',mod:Date.now()});return 'ok'}catch(e){return String((e&&e.message)||e)}}")
        check('y le deja cargar un código válido', bien == 'ok' and cl('b').get('equipo') == 'TPLGAB000001', [bien, cl('b').get('equipo')])
        otro = await pt.evaluate("async()=>{try{await putItem('clientes',clientShard('a'),'a',{ref:'Frente a la plaza',mod:Date.now()});return 'ok'}catch(e){return String((e&&e.message)||e)}}")
        check('lo que ya estaba cargado no le impide guardar otros datos', otro == 'ok' and cl('a').get('ref') == 'Frente a la plaza', [otro, cl('a')])
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
