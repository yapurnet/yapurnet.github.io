# La instalación que se cerró «sin cobrar» es plata que el cliente debe: aparece en la lista de clientes, en la ficha, en Cobranzas > Instalaciones y en el Resumen,
# y se va sola cuando se cobra. No entra en lo mensual (no es moroso ni se corta). Chromium real contra workerd.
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
    hoy = time.strftime('%Y-%m-%d'); cur = time.strftime('%Y-%m')
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'pedro', 'nombre': 'Pedro', 'role': 'tecnico', 'clave': 'pedro123'}, TA)
    api('PUT', '/api/doc/planes/p1', {'data': {'nombre': 'Hogar 150', 'precio': 25000}}, TA)
    for cid, nombre in (('a', 'Aballay Carlos'), ('i', 'Ibañez Cristian'), ('p', 'Parcial Pablo'), ('z', 'Pagada Zulema'), ('n', 'Normal Nora')):
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: {'nombre': nombre, 'estado': 'activo', 'planId': 'p1', 'dir': 'Calle ' + cid, 'tel': '3844000' + str(ord(cid)), 'alta': hoy, 'tec': 'fibra'}}}}, TA)
    ords = {
        'o1': {'tipo': 'instalacion', 'clientId': 'a', 'estado': 'hecha', 'sinCobro': 'otro_dia', 'cierre': hoy, 'creado': hoy, 'fecha': hoy, 'prioridad': 'normal'},
        'o2': {'tipo': 'instalacion', 'clientId': 'i', 'estado': 'hecha', 'sinCobro': 'oficina', 'cierre': hoy, 'creado': hoy, 'fecha': hoy, 'prioridad': 'normal'},
        'o3': {'tipo': 'instalacion', 'clientId': 'z', 'estado': 'hecha', 'sinCobro': 'oficina', 'cierre': hoy, 'creado': hoy, 'fecha': hoy, 'prioridad': 'normal'},   # la pagó después
        'o5': {'tipo': 'instalacion', 'clientId': 'p', 'estado': 'hecha', 'cierre': hoy, 'creado': hoy, 'fecha': hoy, 'prioridad': 'normal'},                          # cobrada en parte
        'o4': {'tipo': 'instalacion', 'clientId': 'n', 'estado': 'hecha', 'cierre': hoy, 'creado': hoy, 'fecha': hoy, 'prioridad': 'normal'},                          # se cobró en el momento
    }
    api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': ords}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.wait_for_function("S.loaded.pagos&&S.loaded.ordenes&&S.loaded.clientes", timeout=10000)
        # cobros ya hechos: Zulema pagó la instalación completa, Pablo pagó una parte (30.000 de 65.000)
        await pg.evaluate("""async()=>{
          const hoy=todayStr();
          const mk=(c,monto,lista)=>({id:'pg_'+c,c,concepto:'instalacion',monto,metodo:'efectivo',fecha:hoy,hora:'10:00',recibo:'R'+c,por:'Mauro',...(lista?{lista}:{})});
          S.pagos.set('pg_z',mk('z',65000));S.pagos.set('pg_p',mk('p',30000,65000));rebuildDerived();dataChanged('pagos');}""")
        # 1) la plata que se debe
        d = await pg.evaluate("({a:instDeuda(S.clientes.get('a')),i:instDeuda(S.clientes.get('i')),p:instDeuda(S.clientes.get('p')),z:instDeuda(S.clientes.get('z')),n:instDeuda(S.clientes.get('n'))})")
        check('la instalación cerrada sin cobrar se debe entera (precio de la instalación)', d['a'] == 65000 and d['i'] == 65000, d)
        check('la cobrada en parte debe lo que falta', d['p'] == 35000, d)
        check('la que se pagó después y la que se cobró en el momento no deben nada', d['z'] == 0 and d['n'] == 0, d)
        mm = await pg.evaluate("['a','i','p','z','n'].map(k=>{const b=billing(S.clientes.get(k));return k+':'+b.vencidos+'|'+b.deuda})"); check('no es deuda mensual: lo que se le factura por mes es igual que a quien no debe instalación', len(set(x.split(':')[1] for x in mm)) == 1, mm)

        # 2) lista de clientes: el chip y el filtro
        await pg.click('#tabs [data-tab=clientes]'); await pg.wait_for_selector('#cl-seg [data-f=instsaldo]')
        await pg.fill('#cl-q, input.search', 'Aball')
        await pg.wait_for_selector('#cl-list .card, #cl-list .item', timeout=5000)
        tx = nb(await pg.inner_text('#cl-list'))
        check('en la lista, Aballay muestra que debe la instalación', 'Debe $ 65.000 de instalación' in tx, tx)
        await pg.screenshot(path=OUT + '/deuda_inst_lista.png')
        await pg.fill('#cl-q, input.search', '')
        await pg.click('#cl-seg [data-f=instsaldo]')
        tx = nb(await pg.inner_text('#cl-list'))
        check('el filtro «Instalación sin cobrar» trae a los 3 que deben y a nadie más', all(n in tx for n in ('Aballay', 'Ibañez', 'Parcial')) and 'Pagada Zulema' not in tx and 'Normal Nora' not in tx, tx)

        # 3) la ficha avisa y ofrece cobrar
        await pg.evaluate("openClient('a')"); await pg.wait_for_selector('[data-act=cobrar-saldo]')
        tx = nb(await pg.inner_text('[role=dialog]'))
        check('la ficha dice «Instalación sin cobrar», el monto y el motivo', 'Instalación sin cobrar' in tx and '65.000' in tx and 'otro día' in tx, tx[:400])
        await pg.screenshot(path=OUT + '/deuda_inst_ficha.png')
        await pg.evaluate("closeModal()")

        # 4) Cobranzas > Instalaciones: la planilla de lo que falta cobrar
        await pg.click('#tabs [data-tab=cobranzas]'); await pg.wait_for_selector('#cb-sub [data-s=inst]')
        await pg.click('#cb-sub [data-s=inst]'); await pg.wait_for_selector('#cb-ilist')
        tx = nb(await pg.inner_text('#cb-body'))
        check('la pestaña «Instalaciones» lista a los 3 con el total', 'Aballay' in tx and 'Ibañez' in tx and 'Parcial' in tx and 'Zulema' not in tx and '3 clientes' in tx and '165.000' in tx, tx)
        check('cada uno con su monto y el motivo', 'Va a pagar otro día' in tx and 'Va a pagar en la oficina' in tx and '35.000' in tx, tx)
        await pg.screenshot(path=OUT + '/deuda_inst_cobranzas.png')

        # 5) el Resumen
        await pg.click('#tabs [data-tab=resumen]'); await pg.wait_for_selector('#rs .kpi')
        tx = nb(await pg.inner_text('#rs'))
        check('el Resumen muestra el total de instalaciones sin cobrar', 'Instalaciones sin cobrar · 3 clientes' in tx and '165.000' in tx, tx[:500])
        await pg.screenshot(path=OUT + '/deuda_inst_resumen.png')
        await pg.click('#rs [data-sub=inst]'); await pg.wait_for_selector('#cb-ilist')
        check('tocarlo lleva a la lista de Cobranzas', 'Aballay' in await pg.inner_text('#cb-ilist'))

        # 6) al cobrar desde la lista, desaparece de todos lados
        await pg.click('[data-cobrar-inst="a"]'); await pg.wait_for_selector('#cb-monto')
        check('«Cobrar» abre el cobro de la instalación con el precio', await pg.input_value('#cb-monto') == '65000', await pg.input_value('#cb-monto'))
        await pg.evaluate("closeModal()")
        await pg.evaluate("""()=>{S.pagos.set('pg_a',{id:'pg_a',c:'a',concepto:'instalacion',monto:65000,metodo:'efectivo',fecha:todayStr(),hora:'11:00',recibo:'Ra',por:'Mauro'});rebuildDerived();dataChanged('pagos');}""")
        check('apenas se cobra deja de deberse', await pg.evaluate("instDeuda(S.clientes.get('a'))") == 0)
        await pg.wait_for_function("!document.querySelector('#cb-ilist').textContent.includes('Aballay')", timeout=4000)
        check('y sale de la lista de Cobranzas', True)

        # 7) el técnico no ve plata
        ct = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ct.route('**/fonts.g*/**', lambda r: r.abort())
        pt = await login(ct, 'pedro', 'pedro123')
        await pt.wait_for_timeout(1500)
        check('el técnico no tiene la pestaña de Cobranzas ni ve deuda de instalación', await pt.locator('#tabs [data-tab=cobranzas]').count() == 0 and 'de instalación' not in nb(await pt.inner_text('body')))
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
