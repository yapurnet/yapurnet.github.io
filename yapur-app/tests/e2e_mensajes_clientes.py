# Botón «Mensaje por WhatsApp» en la ficha del cliente: abre WhatsApp con un mensaje cordial ya escrito, según la situación (deuda, suspendido, por instalar, baja, al día),
# con los alias y la oficina de Ajustes; al técnico nunca le sale un monto; en la computadora va a WhatsApp Web (siempre la misma pestaña) y en el celular a wa.me.
import asyncio, json, os, sys, time, urllib.parse, urllib.request, urllib.error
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
async def entrar(br, user, clave, ua=None):
    ctx = await br.new_context(bypass_csp=True, viewport={'width': 420 if ua else 1100, 'height': 900}, user_agent=ua, geolocation={'latitude': -28.46, 'longitude': -62.83, 'accuracy': 10}, permissions=['geolocation'])
    await ctx.add_init_script("window.__abiertas=[];const _o=window.open;window.open=function(u,n){window.__abiertas.push([String(u),n]);return {};}")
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
async def texto(pg, cid):
    await pg.evaluate(f"openClient('{cid}')"); await pg.wait_for_selector('[data-wa-msg]', timeout=8000)
    href = await pg.get_attribute('[data-wa-msg]', 'href')
    await pg.evaluate("closeModal()")
    q = urllib.parse.urlparse(href); return href, urllib.parse.parse_qs(q.query).get('text', [''])[0]
async def main():
    mes = time.strftime('%Y-%m'); y, m = int(mes[:4]), int(mes[5:])
    ant = '%04d-%02d' % (y if m > 2 else y - 1, m - 2 if m > 2 else m + 10)
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('PATCH', '/api/doc/ajustes/general', {'data': {'recibo': {'leyenda': 'YAPUR.NET', 'razon': 'YAPUR', 'cuit': '20325478307', 'dom': 'Lavalle 157', 'alias': ['yapur.net.mp', 'yapur.net.cbu']}}}, TA)
    api('PUT', '/api/doc/planes/p1', {'data': {'nombre': 'Hogar 50', 'precio': 20000}}, TA)
    api('POST', '/api/users', {'usuario': 'brenda', 'nombre': 'Brenda', 'role': 'oficina', 'clave': 'brenda1234'}, TA)
    api('POST', '/api/users', {'usuario': 'juan', 'nombre': 'Juan Tecnico', 'role': 'tecnico', 'clave': 'juan1234'}, TA)
    base = {'loc': 'Añatuya', 'tel': '3844123456', 'creado': 1, 'mod': 1, 'planId': 'p1'}
    cl = {'deu': dict(nombre='DEUDOR PEPE', estado='activo', desde=ant, dir='Calle 1', **base),
          'sus': dict(nombre='suspendida ana', estado='suspendido', corteMora=ant + '-20', desde=ant, dir='Calle 2', **base),
          'pen': dict(nombre='Por Instalar Luis', estado='pendiente', dir='Calle 3', **base),
          'baj': dict(nombre='Baja Marta', estado='baja', dir='Calle 4', **base),
          'ok': dict(nombre='Al Dia Rosa', estado='activo', desde='%04d-%02d' % (y + (m == 12), m % 12 + 1), dir='Calle 5', **base),
          'sin': dict(nombre='Sin Telefono', estado='activo', desde=mes, dir='Calle 6', loc='Añatuya', creado=1, mod=1, planId='p1')}
    for cid, c in cl.items(): api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: c}}}, TA)
    api('POST', '/api/ordenes/visto', {}, TA)
    st, ul = api('GET', '/api/users', token=TA); juan = {u['usuario']: u['id'] for u in ul['users']}.get('juan', '')
    for cid in ('deu', 'pen'):
        api('PATCH', '/api/doc/ordenes/' + mes, {'data': {'items': {'o_' + cid: {'tipo': 'visita', 'clientId': cid, 'estado': 'pendiente', 'prioridad': 'normal', 'tecnico': juan if cid == 'deu' else '', 'fecha': time.strftime('%Y-%m-%d'), 'creado': time.strftime('%Y-%m-%d'), 'mod': int(time.time() * 1000)}}}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'mauro', 'claveSegura1')
        # ---- en la computadora ----
        href, t = await texto(pg, 'deu')
        check('en la computadora el botón va directo a WhatsApp Web, al número con código de país', href.startswith('https://web.whatsapp.com/send?phone=5493844123456&text='), href[:90])
        check('deuda: saludo cordial con el nombre prolijo', t.startswith('¡Buen') and 'Deudor Pepe!' in t and 'Te escribimos de YAPUR.NET' in t, t)
        check('deuda: dice los meses y el total', 'tenés pendiente el pago del servicio' in t and ('$' in t) and int(__import__('re').search(r'total \$\s*([\d.]+)', t.replace('\xa0', ' ')).group(1).replace('.', '')) >= 40000, t)
        check('deuda: cómo pagar, con los alias y la oficina', 'alias yapur.net.mp o yapur.net.cbu' in t and 'Lavalle 157' in t, t)
        check('deuda: cierra con amabilidad y deja avisar si ya pagó', 'Si ya abonaste, avisanos' in t and t.rstrip().endswith('¡Muchas gracias por elegirnos!'), t)
        href, t = await texto(pg, 'sus')
        check('suspendido: avisa que el servicio está suspendido y que se reactiva apenas pague', 'Suspendida Ana' in t and 'suspendido por falta de pago' in t and 'lo reactivamos enseguida' in t, t)
        href, t = await texto(pg, 'pen')
        check('por instalar: coordina la instalación sin hablar de plata', 'coordinar la instalación' in t and '$' not in t, t)
        href, t = await texto(pg, 'baj')
        check('baja: saludo amable, sin reclamos', 'Baja Marta' in t and 'Si hay algo en lo que podamos ayudarte' in t and '$' not in t, t)
        href, t = await texto(pg, 'ok')
        check('al día: saludo y ofrece ayuda, sin plata', 'saber cómo te viene funcionando el servicio' in t and '$' not in t and 'pendiente' not in t, t)
        await pg.evaluate("openClient('sin')"); await pg.wait_for_selector('#modal, [role=dialog]'); await pg.wait_for_timeout(300)
        check('sin teléfono cargado no hay botón', await pg.query_selector('[data-wa-msg]') is None)
        await pg.evaluate("closeModal()")
        # ---- «Presentarme»: primer contacto firmado por quien está usando la app ----
        await pg.evaluate("openClient('ok')"); await pg.wait_for_selector('[data-wa-pres]')
        hp = await pg.get_attribute('[data-wa-pres]', 'href'); tp = urllib.parse.parse_qs(urllib.parse.urlparse(hp).query).get('text', [''])[0]
        check('la ficha tiene «Presentarme», que va a WhatsApp Web', hp.startswith('https://web.whatsapp.com/send?phone=5493844123456&text='), hp[:80])
        check('el primer contacto lo firma Mauro y dice de qué empresa es', 'Soy Mauro, de YAPUR.NET.' in tp and 'Al Dia Rosa' in tp, tp)
        check('se presenta, deja el medio abierto y avisa que por ahí también va a coordinar', 'presentarme y ponerme a su disposición' in tp and 'escríbame por este medio' in tp and 'si necesito coordinar algo con usted' in tp and 'Un cordial saludo' in tp, tp)
        check('el primer contacto no habla de plata, aunque el cliente deba', '$' not in tp, tp)
        await pg.evaluate("closeModal()")
        await pg.evaluate("openClient('deu')"); await pg.wait_for_selector('[data-wa-pres]')
        tp2 = urllib.parse.parse_qs(urllib.parse.urlparse(await pg.get_attribute('[data-wa-pres]', 'href')).query).get('text', [''])[0]
        check('con un cliente que debe, el primer contacto sigue sin montos', '$' not in tp2 and 'pendiente' not in tp2 and 'Soy Mauro' in tp2, tp2)
        await pg.evaluate("closeModal()")
        await pg.evaluate("localStorage.setItem('ordDet','1')"); await pg.evaluate("document.querySelector('#tabs [data-tab=ordenes]').click()"); await pg.wait_for_selector('#or-list'); await pg.wait_for_timeout(500)
        if await pg.query_selector('[data-oact=presentar]') is None:
            await pg.evaluate("OR.det=true;VIEWS.ordenes.update&&VIEWS.ordenes.update()"); await pg.wait_for_timeout(400)
        n = await pg.evaluate("document.querySelectorAll('[data-oact=presentar]').length")
        check('en las órdenes abiertas también está «Presentarme», junto a Llamar y WhatsApp', n >= 1, n)
        await pg.evaluate("document.querySelector('[data-oact=presentar]').scrollIntoView({block:'center'})"); await pg.screenshot(path='/tmp/msg_orden.png')
        # ---- «Pedir visita»: pregunta cuándo puede pasar el técnico, firmado con el primer nombre ----
        hv = await pg.evaluate("document.querySelector('[data-oact=pedir-visita]')&&document.querySelector('[data-oact=pedir-visita]').href")
        tv = urllib.parse.parse_qs(urllib.parse.urlparse(hv or '').query).get('text', [''])[0]
        check('las órdenes de visita tienen «Pedir visita» que va a WhatsApp Web', (hv or '').startswith('https://web.whatsapp.com/send?phone=5493844123456&text='), hv)
        check('el pedido saluda con el nombre, firma «Soy Mauro» y pregunta si pueden pasar a hacer un mantenimiento', 'Soy Mauro, de YAPUR.NET.' in tv and ('Deudor Pepe' in tv or 'Por Instalar Luis' in tv) and 'si podríamos pasar unos minutos por su domicilio' in tv and 'mantenimiento' in tv, tv)
        check('pregunta día y horario, es cordial y no habla de plata', '¿Qué día y en qué horario le queda más cómodo?' in tv and 'Nos adaptamos a usted' in tv and '$' not in tv, tv)
        await pg.evaluate("document.querySelector('[data-oact=pedir-visita]').scrollIntoView({block:'center'})"); await pg.screenshot(path='/tmp/msg_pedir_visita.png')
        # ---- tocar el botón abre WhatsApp Web siempre en la misma pestaña ----
        await pg.evaluate("openClient('deu')"); await pg.wait_for_selector('[data-wa-msg]')
        await pg.click('[data-wa-msg]'); await pg.wait_for_timeout(300)
        ab = await pg.evaluate("window.__abiertas")
        check('al tocarlo se abre WhatsApp Web en la pestaña «yapur-wa» (se reusa)', len(ab) == 1 and ab[0][1] == 'yapur-wa' and ab[0][0].startswith('https://web.whatsapp.com/send?phone=5493844123456'), ab)
        await pg.evaluate("closeModal()")
        # ---- Cobranzas: el recordatorio de morosos usa el mismo mensaje cordial ----
        await pg.evaluate("document.querySelector('#tabs [data-tab=cobranzas]').click()"); await pg.wait_for_selector('#cb-sub [data-s=morosos]', timeout=8000)
        await pg.click('#cb-sub [data-s=morosos]'); await pg.wait_for_timeout(800)
        h = await pg.evaluate("(()=>{const a=[...document.querySelectorAll('a')].find(x=>/Recordar por WhatsApp/.test(x.textContent));return a&&a.href})()")
        tt = urllib.parse.parse_qs(urllib.parse.urlparse(h or '').query).get('text', [''])[0]
        check('el recordatorio de morosos en Cobranzas dice lo mismo (cordial, con alias)', 'Queremos recordarte, con mucho gusto' in tt and 'alias yapur.net.mp' in tt, [h, tt[:200]])
        await pg.screenshot(path='/tmp/msg_cobranzas.png')
        # ---- vista de la ficha para la captura ----
        await pg.evaluate("openClient('deu')"); await pg.wait_for_selector('[data-wa-msg]'); await pg.wait_for_timeout(300)
        await pg.screenshot(path='/tmp/msg_ficha.png')
        await br.close()
        # ---- en el celular ----
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pm = await entrar(br, 'mauro', 'claveSegura1', ua='Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36')
        href, t = await texto(pm, 'deu')
        check('en el celular el botón usa wa.me (abre la app de WhatsApp)', href.startswith('https://wa.me/5493844123456?text='), href[:80])
        await br.close()
        # ---- la oficina (Brenda) firma con su nombre ----
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pb = await entrar(br, 'brenda', 'brenda1234')
        await pb.evaluate("openClient('ok')"); await pb.wait_for_selector('[data-wa-pres]')
        tb = urllib.parse.parse_qs(urllib.parse.urlparse(await pb.get_attribute('[data-wa-pres]', 'href')).query).get('text', [''])[0]
        check('si lo toca Brenda, firma Brenda', 'Soy Brenda, de YAPUR.NET.' in tb, tb)
        await br.close()
        # ---- el técnico: nunca ve plata en el mensaje ----
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pt = await entrar(br, 'juan', 'juan1234')
        t = ''
        try: href, t = await texto(pt, 'deu')
        except Exception as e: t = 'ERR ' + str(e)[:80]
        check('al técnico, aunque el cliente deba, el mensaje es un saludo sin montos', t and '$' not in t and 'pendiente el pago' not in t and 'Te escribimos de YAPUR.NET' in t, t)
        await pt.evaluate("openClient('deu')"); await pt.wait_for_selector('[data-wa-msg]')
        check('el técnico no tiene «Presentarme» (ya tiene su «Avisar que salgo»)', await pt.query_selector('[data-wa-pres]') is None)
        await pt.evaluate("localStorage.setItem('ordDet','1')"); await pt.evaluate("document.querySelector('#tabs [data-tab=ordenes]').click()"); await pt.wait_for_selector('#or-list'); await pt.wait_for_timeout(600)
        if await pt.query_selector('[data-oact=pedir-visita]') is None:
            await pt.evaluate("OR.det=true;VIEWS.ordenes.update&&VIEWS.ordenes.update()"); await pt.wait_for_timeout(400)
        htv = await pt.evaluate("(()=>{const a=document.querySelector('[data-oact=pedir-visita]');return a&&a.href})()")
        ttv = urllib.parse.parse_qs(urllib.parse.urlparse(htv or '').query).get('text', [''])[0]
        check('si lo manda el técnico (Juan Tecnico), firma solo «Soy Juan»', 'Soy Juan, de YAPUR.NET.' in ttv and 'Tecnico' not in ttv, (ttv or htv) or (await pt.evaluate("document.querySelector('#or-list')&&document.querySelector('#or-list').innerText.slice(0,500)")))
        await br.close()
    print('\nERRORES:', 'ninguno' if not ERR else ERR)
    print(f'{sum(res)} ok, {len(res) - sum(res)} con fallas')
    sys.exit(0 if all(res) and not ERR else 1)
asyncio.run(main())
