# Caídas de nodos y de ONU: gráficas en Señal y resumen en la ficha del cliente. Chromium real contra el servidor de verdad (workerd).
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
async def foto(pg):
    d = await pg.evaluate("""(() => { const c = document.createElement('canvas'); c.width = 1600; c.height = 1200; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, 1600, 1200); x.fillStyle = '#123'; x.font = '28px sans-serif';
      for (let i = 0; i < 30; i++) x.fillText('Transferencia realizada - comprobante ' + i, 20, 40 + i * 38);
      for (let i = 0; i < 4000; i++) { x.fillStyle = 'rgb(' + (i * 7 % 255) + ',' + (i * 13 % 255) + ',' + (i * 29 % 255) + ')'; x.fillRect((i * 37) % 1600, (i * 91) % 1200, 6, 6); }
      return c.toDataURL('image/jpeg', 0.95); })()""")
    return {'name': 'comprobante.jpg', 'mimeType': 'image/jpeg', 'buffer': base64.b64decode(d.split(',')[1])}
async def adjuntar(pg, px):
    await pg.set_input_files('#%s-comp-f' % px, await foto(pg))
    await pg.wait_for_function("document.querySelector('#%s-comp-st').textContent.includes('Foto lista')" % px, timeout=15000)
def pagos(tok, cid):
    st, j = api('GET', '/api/mis-cobros?dias=1', None, tok)
    return [it for d in (j or {}).get('docs', []) for it in d['data']['items'].values() if it.get('c') == cid]
def pagos_admin(tok, cid):
    out = []
    st, j = api('GET', '/api/sync', None, tok)
    for d in ((j or {}).get('cols') or {}).get('pagos', []):
        for it in (d.get('data') or {}).get('items', {}).values():
            if it.get('c') == cid: out.append(it)
    return out

async def main():
    hoy = time.strftime('%Y-%m-%d')
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'pedro', 'nombre': 'Pedro Tecnico', 'role': 'tecnico', 'clave': 'pedro123'}, TA)
    st, j = api('POST', '/api/olt/token', {}, TA); TK = j['token']
    mp = [{'sn': 'TPLGMAPA%04d' % (1000 + i), 'port': '2/%d' % i} for i in range(1, 61)]
    api('PATCH', '/api/doc/clientes/' + shard('a'), {'data': {'items': {'a': {'nombre': 'Fabio Sosa', 'estado': 'activo', 'dir': 'Calle a', 'alta': hoy, 'equipo': 'TPLGMAPA1005', 'nodo': 'PON_2_OLT_1'}}}}, TA)
    api('PATCH', '/api/doc/clientes/' + shard('b'), {'data': {'items': {'b': {'nombre': 'Rosa Bomberos', 'estado': 'activo', 'dir': 'Calle b', 'alta': hoy, 'tec': 'wireless', 'nodo': 'BOMBEROS', 'ip': '192.168.100.9'}}}}, TA)
    api('PATCH', '/api/doc/clientes/' + shard('c'), {'data': {'items': {'c': {'nombre': 'Luis Central', 'estado': 'activo', 'dir': 'Calle c', 'alta': hoy, 'tec': 'wireless', 'nodo': 'Central', 'ip': '192.168.100.10'}}}}, TA)
    api('PATCH', '/api/doc/clientes/' + shard('d'), {'data': {'items': {'d': {'nombre': 'Dora Sin Datos', 'estado': 'activo', 'dir': 'Calle d', 'alta': hoy, 'tec': 'wireless', 'nodo': 'Central'}}}}, TA)
    api('PATCH', '/api/doc/clientes/' + shard('e'), {'data': {'items': {'e': {'nombre': 'Eva Fm', 'estado': 'activo', 'dir': 'Calle e', 'alta': hoy, 'tec': 'wireless', 'nodo': 'FM', 'ip': '192.168.100.11'}}}}, TA)
    ahora = int(time.time() * 1000)
    cl = lambda *c: api('POST', '/api/clientes/estado', {'c': [list(x) for x in c]}, TK)
    cl(('b', 1), ('c', 1), ('e', 1)); cl(('b', 0, ahora - 12 * 60000), ('c', 0, ahora - 50 * 60000), ('e', 0, ahora - 30 * 60000)); cl(('b', 1))   # b cayó 12 min y volvió; c y e siguen sin respuesta
    api('POST', '/api/olt/ingest', {'lect': [], 'mapa': mp, 'off': []}, TK)
    for _ in range(2): api('POST', '/api/olt/ingest', {'lect': [], 'mapa': mp, 'off': ['TPLGMAPA1005', 'TPLGMAPA1009']}, TK)
    api('POST', '/api/olt/ingest', {'lect': [], 'mapa': mp, 'off': ['TPLGMAPA1009']}, TK)
    nd = lambda n, rec, ms=10: api('POST', '/api/nodos/ingest', {'nodos': [{'n': n, 'sent': 3, 'rec': rec, 'ms': ms}]}, TK)
    nd('BOMBEROS05', 3); nd('BOMBEROS05', 0); nd('BOMBEROS05', 0); nd('BOMBEROS05', 3, 22); nd('LEO06', 3, 8); nd('FM04', 0)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.click('#tabs [data-tab=nodos]')
        await pg.wait_for_selector('#nd-cuerpo .sn-nodo', timeout=8000)
        tx = await pg.inner_text('#nd-cuerpo')
        check('muestra los nodos con su estado y las caídas de 7 días', 'BOMBEROS05' in tx and 'LEO06' in tx and 'Caída en 7 d' in tx, tx)
        check('un nodo que nunca contestó no figura como caído', 'Sin respuesta desde que se empezó a medir' in tx and 'FM04' in tx, tx)
        check('muestra la tira de 24 h de cada nodo', await pg.locator('#nd-cuerpo svg[aria-label^="Estado"]').count() == 3)
        await pg.click('#tabs [data-tab=senal]')
        await pg.wait_for_selector('#sn-caidas .card', timeout=8000)
        tx = await pg.inner_text('#sn-caidas')
        check('Señal ya no trae los nodos y sí las barras de ONU', 'BOMBEROS05' not in tx and await pg.locator('#sn-caidas svg[aria-label^="Caídas de ONU por día"]').count() == 1)
        check('lista la ONU que sigue caída y la que más se cayó', 'Caídas ahora' in tx and 'Fabio Sosa' not in tx.split('Caídas ahora')[0] and 'TPLGMAPA1009' in tx and 'Las que más se cayeron' in tx, tx)
        check('Señal lista los clientes sin respuesta ahora, con cuántos son por nodo', 'Clientes sin respuesta ahora' in tx and '2 clientes' in tx and 'Luis Central' in tx and 'Eva Fm' in tx and 'Central · 1' in tx and 'FM · 1' in tx and '3 clientes medidos' in tx and 'Rosa Bomberos' not in tx.split('Caídas de las ONU')[0], tx)
        viejo = await pg.evaluate("cdClientesHtml({medidos:3,visto:Date.now()-36e5,caidos:[]})")
        check('si hace rato que la medición no avisa se dice, y no se afirma que todos responden sin aclararlo', 'no avisa desde hace' in viejo and 'Todos responden' in viejo, viejo)
        await pg.screenshot(path='/tmp/caidas_senal.png', full_page=True)
        vt = await pg.evaluate("(async()=>{const r=S.role;S.role='tecnico';try{const d=document.createElement('div');d.innerHTML=caidasHtml(await NET.api('GET','/api/caidas'));return d.textContent;}finally{S.role=r;}})()")
        check('en «Ver como técnico» (el servidor ve al administrador) tampoco se muestra el total ni las ONU sin cliente ni los nodos', 'ONU controladas' not in vt and 'ONU sin cliente' not in vt and 'BOMBEROS05' not in vt and 'Caídas de las ONU' in vt, vt)
        # lista de Clientes: «En línea» / «Sin respuesta» en cada tarjeta y el filtro
        await pg.click('#tabs [data-tab=clientes]')
        await pg.wait_for_selector('#cl-list [data-open-client="b"]', timeout=8000)
        await pg.wait_for_function("document.querySelector('#cl-list [data-open-client=\"b\"]').innerText.includes('En línea')", timeout=8000)
        card = lambda i: pg.inner_text('#cl-list [data-open-client="%s"]' % i)
        cb2, cc2, ca2 = await card('b'), await card('c'), await card('a')
        check('la tarjeta del cliente que responde dice «En línea»', 'En línea' in cb2 and 'Sin respuesta' not in cb2, cb2)
        check('la del cliente caído dice «Sin respuesta · hace 50 min»', 'Sin respuesta · hace 50 min' in cc2 and 'En línea' not in cc2, cc2)
        check('el cliente sin IP (que no se mide) no muestra nada', 'En línea' not in ca2 and 'Sin respuesta' not in ca2, ca2)
        await pg.screenshot(path='/tmp/shots/lista_online.png')
        check('hay un filtro «Sin respuesta (2)»', await pg.locator('#cl-seg button:has-text("Sin respuesta (2)")').count() == 1)
        await pg.click('#cl-seg button:has-text("Sin respuesta (2)")'); await pg.wait_for_timeout(300)
        lst = await pg.inner_text('#cl-list')
        check('el filtro deja solo a los 2 clientes sin respuesta', 'Luis Central' in lst and 'Eva Fm' in lst and 'Rosa Bomberos' not in lst and 'Fabio Sosa' not in lst, lst)
        await pg.screenshot(path='/tmp/shots/lista_sin_respuesta.png')
        await pg.evaluate("ONL.d.visto = Date.now() - 36e5; ONL.next = Date.now() + 36e5; VIEWS.clientes.update()"); await pg.wait_for_timeout(300)
        tv = await pg.inner_text('#cl-list')
        check('si la medición no avisa hace más de 15 minutos no se muestra ningún estado (sería un dato viejo)', 'En línea' not in tv and 'Sin respuesta' not in tv and await pg.locator('#cl-seg button:has-text("Sin respuesta")').count() == 0, tv)
        await pg.evaluate("ONL.d.visto = Date.now(); CL.estado = 'todos'")
        # clientes que no contestan ping pero tienen ONU: toman el estado de su ONU (a = Fabio Sosa, sin IP, con ONU; d = Dora Sin Datos, sin nada)
        await pg.evaluate("ONL.d.uOff.set('a', Date.now() - 3 * 36e5); ONL.d.uVisto = Date.now(); VIEWS.clientes.update()"); await pg.wait_for_timeout(300)
        ca3, cd3 = await card('a'), await card('d')
        check('el cliente sin ping con la ONU caída dice «ONU caída · hace 3 h»', 'ONU caída · hace 3 h' in ca3 and 'En línea' not in ca3, ca3)
        check('el cliente sin ping y sin ONU no muestra nada', 'ONU' not in cd3 and 'En línea' not in cd3 and 'Sin respuesta' not in cd3, cd3)
        await pg.screenshot(path='/tmp/shots/lista_onu_caida.png')
        check('el filtro «Sin respuesta» ahora cuenta también a la ONU caída (3)', await pg.locator('#cl-seg button:has-text("Sin respuesta (3)")').count() == 1)
        await pg.evaluate("ONL.d.uOff.delete('a'); ONL.d.uOn.add('a'); VIEWS.clientes.update()"); await pg.wait_for_timeout(300)
        ca4 = await card('a')
        check('con la ONU conectada dice «ONU en línea» (no «En línea», porque el router no se mide)', 'ONU en línea' in ca4 and 'ONU caída' not in ca4, ca4)
        await pg.screenshot(path='/tmp/shots/lista_onu_en_linea.png')
        await pg.evaluate("ONL.d.uVisto = Date.now() - 2 * 36e5; VIEWS.clientes.update()"); await pg.wait_for_timeout(300)
        check('si la OLT no se lee hace más de 40 minutos, no se muestra el estado de la ONU', 'ONU' not in await card('a'))
        await pg.evaluate("ONL.d.uOn.delete('a'); ONL.d.uOff.set('a', Date.now() - 3 * 36e5); ONL.d.uVisto = Date.now() - 5 * 36e5; VIEWS.clientes.update()"); await pg.wait_for_timeout(300)
        check('la ONU caída vale hasta 14 horas después de la lectura de la OLT (se hace 2 veces por día) y lo aclara', 'ONU caída' in await card('a'))
        await pg.evaluate("ONL.d.uVisto = Date.now() - 15 * 36e5; VIEWS.clientes.update()"); await pg.wait_for_timeout(300)
        check('pasadas 14 horas ya no se muestra', 'ONU' not in await card('a'))
        # clientes que no contestan ping y se miden por el tráfico de su cola
        await pg.evaluate("ONL.d.uOff.delete('a'); ONL.d.uVisto = Date.now(); ONL.d.tOff.set('d', Date.now() - 2 * 36e5); ONL.d.tOn.add('a'); VIEWS.clientes.update()"); await pg.wait_for_timeout(300)
        cd5, ca5 = await card('d'), await card('a')
        check('el cliente sin ping pero con tráfico dice «En línea» (lo que importa es si está conectado, no cómo se mide)', 'En línea' in ca5 and 'tráfico' not in ca5.lower(), ca5)
        check('el que dejó de tener tráfico dice «Sin respuesta · hace 2 h» (igual que los demás)', 'Sin respuesta · hace 2 h' in cd5 and 'tráfico' not in cd5.lower(), cd5)
        check('el chip del que se mide por tráfico es amarillo (no confirmado) y el del ping, rojo', await pg.locator('#cl-list [data-open-client="d"] .chip.warn:has-text("Sin respuesta")').count() == 1 and await pg.locator('#cl-list [data-open-client="c"] .chip.bad:has-text("Sin respuesta")').count() == 1)
        check('hay un solo filtro «Sin respuesta (3)» (ping + tráfico) y ya no existe «Sin tráfico»', await pg.locator('#cl-seg button:has-text("Sin respuesta (3)")').count() == 1 and await pg.locator('#cl-seg button:has-text("Sin tráfico")').count() == 0)
        await pg.screenshot(path='/tmp/shots/lista_trafico.png')
        await pg.click('#cl-seg button:has-text("Sin respuesta (3)")'); await pg.wait_for_timeout(300)
        lst = await pg.inner_text('#cl-list')
        check('el filtro «Sin respuesta» deja a los 3 sin respuesta (uno de ellos medido por tráfico) y no a los que están en línea', 'Dora Sin Datos' in lst and 'Luis Central' in lst and 'Eva Fm' in lst and 'Fabio Sosa' not in lst, lst)
        d5 = await pg.evaluate("(() => { const x = document.createElement('div'); x.innerHTML = cdFichaHtml({cli: {via: 'trafico', on: 0, desde: Date.now() - 36e5, caidas: 1, min: 60, ult: [{ts: Date.now() - 36e5, dur: null}], ip: '10.0.0.9', visto: Date.now()}}); return x.textContent; })()")
        check('la ficha de un cliente medido por tráfico dice «Conexión del cliente» y «Sin respuesta», explica cómo se sabe y no habla de ping', 'Conexión del cliente' in d5 and 'Sin respuesta' in d5 and 'Sin tráfico desde' in d5 and 'ADMIN02' in d5 and 'no es una caída confirmada' in d5 and 'Ping a' not in d5 and 'durante 3 minutos' not in d5, d5)
        d6 = await pg.evaluate("(() => { const x = document.createElement('div'); x.innerHTML = cdFichaHtml({cli: {via: 'trafico', on: 1, desde: Date.now() - 36e5, caidas: 0, min: 0, ult: [], ip: '10.0.0.9', visto: Date.now()}}); return x.textContent; })()")
        check('la ficha de un cliente medido por tráfico y con tráfico dice «En línea»', 'En línea' in d6 and 'Con tráfico' not in d6 and 'Sin respuesta' not in d6, d6)
        await pg.evaluate("ONL.d.uVisto = Date.now(); ONL.d.tOn.clear(); ONL.d.tOff.clear(); CL.estado = 'todos'; VIEWS.clientes.update()")
        # ficha: el estado de la ONU dice de cuándo es la lectura de la OLT (2 veces por día) y no se pinta de verde si es vieja
        ficha = lambda d, c=None: pg.evaluate("([d, c]) => { const x = document.createElement('div'); x.innerHTML = cdFichaHtml(d, c); return { txt: x.textContent, ok: x.querySelectorAll('.chip.ok').length }; }", [d, c])
        hist = {'on': True, 'desde': 1, 'caidas': 1, 'min': 720, 'ult': [{'ts': 1, 'dur': 43185305}]}
        f1 = await ficha({'hist': hist, 'leido': None})
        f2 = await ficha({'hist': dict(hist), 'leido': int(time.time() * 1000) - 12 * 3600e3})
        f3 = await ficha({'hist': dict(hist), 'leido': int(time.time() * 1000) - 5 * 60e3})
        check('ficha: con la lectura de la OLT de hace 12 h la ONU dice «Lectura: en línea» con la hora de la lectura, y no es un chip verde', 'Lectura: en línea' in f2['txt'] and 'hace 12 h' in f2['txt'] and 'no es el estado de ahora' in f2['txt'] and f2['ok'] == 0, f2)
        check('ficha: con una lectura reciente (5 min) o sin dato de lectura sigue diciendo «En línea» en verde', 'En línea' in f3['txt'] and f3['ok'] == 1 and 'Lectura:' not in f3['txt'] and 'En línea' in f1['txt'] and f1['ok'] == 1, (f1, f3))
        hist_c = {'on': False, 'desde': int(time.time() * 1000) - 23 * 86400e3, 'caidas': 0, 'min': 0, 'ult': []}
        f6 = await ficha({'hist': hist_c, 'leido': int(time.time() * 1000) - 12 * 3600e3, 'cli': {'via': 'trafico', 'on': 1, 'desde': 1, 'caidas': 0, 'min': 0, 'ult': [], 'ip': '10.0.0.9', 'visto': int(time.time() * 1000)}})
        check('ficha: si el cliente está en línea y la ONU (lectura vieja) figura caída, no es un cartel rojo y avisa que puede ser otra ONU', f6['txt'].count('En línea') == 1 and 'Lectura: caída' in f6['txt'] and 'puede que esta ONU no sea la suya' in f6['txt'], f6)
        f4 = await ficha({'hist': None, 'cli': None}, {'id': 'x', 'ip': '10.20.43.201', 'estado': 'activo'})
        f5 = await ficha({'hist': None, 'cli': None}, {'id': 'x', 'ip': '', 'estado': 'activo'})
        check('ficha: un cliente con IP que no contesta ping ni tiene tráfico dice «Sin dato» y lo explica; sin IP no inventa nada', 'Sin dato' in f4['txt'] and 'ADMIN02' in f4['txt'] and f5['txt'] == '', (f4, f5))
        await pg.evaluate("([d, c]) => { const x = document.createElement('div'); x.id = 'tmp-ficha'; x.className = 'card flat'; x.style.cssText = 'position:fixed;top:70px;left:10px;right:10px;z-index:99999;max-height:80vh;overflow:auto'; x.innerHTML = cdFichaHtml(d, c); document.body.appendChild(x); }", [{'hist': {'on': True, 'desde': int(time.time() * 1000) - 12 * 3600e3, 'caidas': 1, 'min': 720, 'ult': [{'ts': int(time.time() * 1000) - 24 * 3600e3, 'dur': 43185305}]}, 'leido': int(time.time() * 1000) - 12 * 3600e3, 'cli': None}, {'id': 'x', 'ip': '10.20.43.201', 'estado': 'activo'}])
        await pg.wait_for_timeout(200); await pg.screenshot(path='/tmp/shots/ficha_onu_vieja.png')
        await pg.evaluate("document.getElementById('tmp-ficha').remove()")
        # Ajustes → Consumo del servidor: cuánto escribió el monitor de clientes y su tope
        await pg.evaluate("openUso()"); await pg.wait_for_selector('.kv', timeout=8000)
        uso = await pg.inner_text('.kv')
        check('el consumo del servidor muestra lo que escribió el monitor de clientes y su tope propio', 'Monitor de clientes (ping)' in uso and 'filas escritas hoy' in uso and 'tope propio 12.000' in uso, uso)
        await pg.evaluate("closeModal()")
        # tarjeta «Caídas» en la ficha: fibra caída ahora, cliente por antena con su nodo, y uno sin nada que mostrar
        await pg.evaluate("openClient('a')"); await pg.wait_for_selector('#cd-ficha h3', timeout=8000)
        ca = await pg.inner_text('#cd-ficha')
        check('la ficha de fibra muestra su ONU (ya volvió): en línea, última caída, cuánto duró y el historial', 'Fibra (ONU)' in ca and 'En línea' in ca and 'Última caída:' in ca and 'duró' in ca and '1 caída en 14 días' in ca and 'Historial (1)' in ca and 'Nodo' not in ca, ca)
        # una ONU caída ahora (la de este cliente ya volvió): aviso rojo con desde cuándo, y la caída anterior si la hubo
        cai = await pg.evaluate("(()=>{const t=Date.now();return cdFichaHtml({hist:{on:0,desde:t-3*36e5,caidas:2,min:200,ult:[{ts:t-3*36e5,dur:null},{ts:t-30*36e5,dur:18e5}]},nodo:null})})()")
        check('una ONU caída ahora muestra «Caída ahora», «Sin servicio desde … (hace 3 h)» y la anterior', 'Caída ahora' in cai and 'Sin servicio desde' in cai and 'hace 3 h' in cai and 'La anterior:' in cai and 'sigue caída' in cai and 'Historial (2)' in cai, cai)
        await pg.locator('#cd-ficha').scroll_into_view_if_needed(); await pg.screenshot(path='/tmp/shots/cd_ficha_onu.png')
        await pg.evaluate("closeModal(); openClient('b')"); await pg.wait_for_selector('#cd-ficha h3', timeout=8000)
        cb = await pg.inner_text('#cd-ficha')
        check('un cliente por antena ve el nodo (BOMBEROS → BOMBEROS05): en línea, última caída e historial', 'Nodo BOMBEROS05' in cb and 'En línea' in cb and 'Última caída:' in cb and 'duró' in cb and 'Historial (1)' in cb and 'Fibra' not in cb and 'Conexión del cliente' in cb and 'Ping a 192.168.100.9 cada minuto' in cb and 'duró 12 min' in cb, cb)
        await pg.locator('#cd-ficha').scroll_into_view_if_needed(); await pg.screenshot(path='/tmp/shots/cd_ficha_nodo.png')
        await pg.evaluate("closeModal(); openClient('c')"); await pg.wait_for_selector('#cd-ficha h3', timeout=8000)
        cc = await pg.inner_text('#cd-ficha')
        check('un cliente sin respuesta ahora: «Sin respuesta», desde cuándo y sin nodo (Central no se mide)', 'Conexión del cliente' in cc and 'Sin respuesta' in cc and 'Caída ahora' not in cc and 'Sin servicio desde' in cc and 'hace 50 min' in cc and 'Nodo' not in cc and 'Fibra' not in cc, cc)
        await pg.locator('#cd-ficha').scroll_into_view_if_needed(); await pg.screenshot(path='/tmp/shots/cd_ficha_cliente.png')
        await pg.evaluate("closeModal(); openClient('d')"); await pg.wait_for_selector('[data-act=editar]'); await pg.wait_for_timeout(1200)
        check('si no hay nada que mostrar (sin IP, nodo Central sin medir) la tarjeta no aparece', not await pg.locator('#cd-ficha').is_visible())
        await pg.evaluate("closeModal()")
        await pg.evaluate("openClient('a')"); await pg.wait_for_selector('[data-act=senal]'); await pg.click('[data-act=senal]')
        await pg.wait_for_selector('#sg-rx')
        d = await pg.inner_text('[role=dialog]')
        check('la ficha del cliente muestra sus caídas de 14 días', 'Caídas en 14 días: 1' in d, d)
        check('la ficha tiene el botón «Leer ahora»', await pg.locator('#sg-ahora').count() == 1)
        await pg.click('#sg-ahora'); await pg.wait_for_function("document.querySelector('#sg-lr').textContent.includes('Leyendo')", timeout=8000)
        check('al tocarlo pide la lectura y espera a la OLT', True)
        await pg.screenshot(path='/tmp/caidas_cliente.png')
        await pg.evaluate("closeModal()")
        ctx2 = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx2.route('**/fonts.g*/**', lambda r: r.abort())
        pt = await login(ctx2, 'pedro', 'pedro123')
        t2 = await pt.evaluate("(async()=>{const d=document.createElement('div');d.innerHTML=caidasHtml(await NET.api('GET','/api/caidas'));return d.innerText||d.textContent;})()")
        check('el técnico ve las caídas de ONU pero no la tarjeta de nodos', 'Caídas de las ONU' in t2 and 'BOMBEROS05' not in t2 and 'Nodos' not in t2, t2)
        check('el técnico no tiene la pestaña Nodos', await pt.locator('#tabs [data-tab=nodos]').count() == 0)
        tn = await pt.evaluate("(async()=>cdFichaHtml(await NET.api('GET','/api/olt/cliente/b')))()")
        check('el técnico no recibe el nodo en la ficha de un cliente por antena, pero sí la conexión del cliente', 'Nodo' not in tn and 'Conexión del cliente' in tn, tn)
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
