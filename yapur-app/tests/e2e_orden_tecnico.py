# Un técnico en la calle crea órdenes (con los permisos reales de los técnicos de YAPUR.NET): (a) para una persona nueva, (b) y (c) para un cliente que ya existe,
# (d) escribiendo los datos de la persona nueva y tocando directo «Crear orden» (antes decía «Elegí el cliente» y no hacía nada), (e) con datos incompletos. Chromium real contra workerd.
import asyncio, sys, os, json, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'e2e_caidas.py'), encoding='utf-8').read().split('async def main')[0]
exec(src)
def shard(cid):
    h = 2166136261
    for ch in cid: h = ((h ^ ord(ch)) * 16777619) & 0xffffffff
    return 'c%02d' % (h % 16)
async def main():
    hoy = time.strftime('%Y-%m-%d'); cur = time.strftime('%Y-%m')
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    PERMS = {"clientesTodos":True,"telefono":True,"dni":True,"editarClientes":False,"ubicacion":True,"ordenesTodas":True,"crearOrdenes":True,"operarOrdenes":True,"precios":False,"cobrar":False,"caja":False,"anular":False,"promesas":False,"resumen":False,"red":True,"redPlano":True,"redPlanoCajas":True,"cobrarCampo":True,"verTecnicos":False,"ping":True,"verPlan":False,"elegirPlan":True,"comodato":True,"contratosGestion":False}
    api('POST', '/api/users', {'usuario': 'juan', 'nombre': 'Juan Tecnico', 'role': 'tecnico', 'clave': 'juan1234', 'permisos': PERMS}, TA)
    st, ul = api('GET', '/api/users', token=TA); juan = next(u for u in ul['users'] if u['usuario'] == 'juan')
    for cid, nom in (('k1', 'Cliente Activo Uno'), ('k2', 'Cliente Activo Dos')):
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: {'nombre': nom, 'estado': 'activo', 'loc': 'Añatuya', 'dir': 'Calle ' + cid, 'tel': '3844000000', 'creado': 1, 'mod': 1}}}}, TA)
    api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {'o1': {'tipo': 'falla', 'clientId': 'k1', 'estado': 'pendiente', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': juan['id'], 'mod': int(time.time() * 1000)}}}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}, geolocation={'latitude': -28.46, 'longitude': -62.83, 'accuracy': 10}, permissions=['geolocation']); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'juan', 'juan1234')
        await pg.wait_for_function('S.loaded.clientes && S.loaded.ordenes', timeout=15000)
        print('puede crear:', await pg.evaluate("can('crearOrdenes')"), ' altaCampo:', await pg.evaluate("can('altaCampo')"))
        # (a) persona nueva
        b = pg.get_by_text('Entendido, aceptar')
        if await b.count(): await b.click(); await pg.wait_for_timeout(500)
        print('TABS', await pg.evaluate("[...document.querySelectorAll('#tabs .tab')].map(t=>t.dataset.tab+':'+t.innerText)"))
        await pg.evaluate("location.hash"); await pg.evaluate("(()=>{const t=document.querySelector('#tabs [data-tab=ordenes]');if(t)t.click();})()"); await pg.wait_for_selector('#or-new', timeout=8000)
        await pg.click('#or-new'); await pg.wait_for_selector('#of-nw', timeout=5000)
        await pg.click('#of-nw'); await pg.fill('#of-nw-n', 'Persona Calle'); await pg.fill('#of-nw-t', '3855123456'); await pg.fill('#of-nw-d', 'Belgrano 123')
        await pg.fill('#of-nw-t', '+5493844402616'); await pg.fill('#of-nw-d', 'Avellaneda y Wagner, Barrio Manzione'); await pg.fill('#of-nw-n', 'Sandra Perez')
        await pg.click('#of-nw-ok')
        try:
            await pg.wait_for_selector('#of-chg', timeout=8000); ok = True
        except Exception: ok = False
        d = await pg.inner_text('[role=dialog]')
        check('(a) técnico: cargar persona nueva y seguir con la orden', ok, d[:300])
        if ok:
            await pg.click('#oform button[type=submit]')
            try: await pg.wait_for_selector('[role=dialog]', state='detached', timeout=6000); ok2 = True
            except Exception: ok2 = False
            check('(a) técnico: la orden se crea', ok2, (await pg.inner_text('body'))[:300])
        else:
            pass
        await pg.evaluate("closeModal()")
        # (d) escribe la persona nueva y toca directo «Crear orden»
        await pg.evaluate("openOrderForm({})"); await pg.wait_for_selector('#of-nw', timeout=5000)
        await pg.click('#of-nw'); await pg.fill('#of-nw-n', 'Persona Directa'); await pg.fill('#of-nw-t', '+5493844402616'); await pg.fill('#of-nw-d', 'Avellaneda y Wagner, Barrio Manzione')
        await pg.click('#oform button[type=submit]')
        try: await pg.wait_for_selector('[role=dialog]', state='detached', timeout=10000); okd = True
        except Exception: okd = False
        await pg.wait_for_timeout(500)
        r = await pg.evaluate("(()=>{const c=[...S.clientes.values()].find(x=>x.nombre==='Persona Directa');const o=c&&[...S.ordenes.values()].find(x=>x.clientId===c.id);return c?{e:c.estado,tel:c.tel,o:o&&o.tipo}:null})()")
        check('(d) técnico: escribe la persona nueva y toca «Crear orden»: queda el cliente pendiente y su orden de instalación', okd and r and r['o'] == 'instalacion' and r['e'] == 'pendiente', [okd, r, (await pg.inner_text('body'))[:200]])
        # (e) formulario de persona nueva incompleto: avisa qué falta, no pierde lo escrito
        await pg.evaluate("openOrderForm({})"); await pg.wait_for_selector('#of-nw', timeout=5000)
        await pg.click('#of-nw'); await pg.fill('#of-nw-n', 'Sin Telefono')
        await pg.click('#oform button[type=submit]'); await pg.wait_for_timeout(600)
        tx = await pg.inner_text('body')
        check('(e) con datos incompletos avisa cuáles faltan y la ventana sigue abierta', 'Completá nombre, teléfono y dirección' in tx and await pg.query_selector('#oform') is not None, tx[:200])
        await pg.evaluate("closeModal()")
        # (b) cliente existente sin orden suya
        await pg.evaluate("openOrderForm({})"); await pg.wait_for_selector('#of-pick input', timeout=5000)
        await pg.fill('#of-pick input', 'Cliente Activo Dos'); await pg.wait_for_timeout(800)
        h = await pg.inner_text('#of-pick')
        check('(b) técnico: busca un cliente existente que no tiene orden suya', 'Cliente Activo Dos' in h, h[:300])
        await pg.fill('#of-pick input', 'Cliente Activo Uno'); await pg.wait_for_timeout(800)
        h = await pg.inner_text('#of-pick')
        check('(c) técnico: busca un cliente que sí tiene orden suya', 'Cliente Activo Uno' in h, h[:300])
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
