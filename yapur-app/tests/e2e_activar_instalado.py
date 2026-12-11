# Ficha de un cliente «Por instalar» que ya está instalado: aviso y botón para pasarlo a Activo (el servidor lo hace solo al cerrar la orden, pero los que se cerraron antes quedaron así).
import asyncio, sys, os, datetime
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'e2e_caidas.py'), encoding='utf-8').read().split('async def main')[0]
exec(src)
async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    hoy = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=3)).strftime('%Y-%m-%d'); cur = hoy[:7]
    api('PUT', '/api/doc/planes/p1', {'data': {'nombre': 'Hogar 150', 'precio': 18000, 'bajada': 15}}, TA)
    api('PATCH', '/api/doc/red/puntos', {'data': {'items': {'n1': {'tipo': 'nap', 'nombre': 'Caja pon 47', 'puertos': 8, 'creado': 1, 'mod': 1}}}}, TA)
    for cid, c in {
        'a': {'nombre': 'Sandra Aseguin', 'estado': 'pendiente', 'planId': 'p1', 'dir': 'Avellaneda y Waner', 'tel': '3844402618', 'ip': '10.20.47.45', 'equipo': '08-8A-F1-C6-ED-A0', 'nap': 'n1'},
        'b': {'nombre': 'Nueva Sin Datos', 'estado': 'pendiente', 'planId': 'p1', 'dir': 'Calle 2', 'tel': '3844000002'},
        'c': {'nombre': 'Cerrada Antes', 'estado': 'activo', 'planId': 'p1', 'dir': 'Calle 3', 'tel': '3844000003'},
        'd': {'nombre': 'Ya Activa', 'estado': 'activo', 'planId': 'p1', 'dir': 'Calle 4', 'tel': '3844000004', 'ip': '10.20.47.46', 'equipo': 'AA', 'nap': 'n1', 'desde': cur}}.items():
        api('PATCH', '/api/doc/clientes/' + shard(cid), {'data': {'items': {cid: c}}}, TA)
    api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {'o1': {'tipo': 'instalacion', 'clientId': 'c', 'estado': 'hecha', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'cierre': hoy + ' 10:00'}}}}, TA)
    # una instalación que se cerró antes de que el servidor activara solo: la orden hecha y el cliente todavía «Por instalar»
    api('PATCH', '/api/doc/clientes/' + shard('c'), {'data': {'items': {'c': {'nombre': 'Cerrada Antes', 'estado': 'pendiente', 'planId': 'p1', 'dir': 'Calle 3', 'tel': '3844000003'}}}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 1500}, device_scale_factor=2); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        async def abrir(cid):
            await pg.evaluate("closeModal&&closeModal()"); await pg.evaluate("openClient('%s')" % cid); await pg.wait_for_selector('#modalRoot dl.kv', timeout=8000); await pg.wait_for_timeout(300)
            return await pg.inner_text('#modalRoot')
        t = await abrir('a')
        check('con IP, equipo y caja cargados avisa que parece instalado', 'ya parece instalado' in t and 'Activar y cobrar desde' in t, t[:300])
        await pg.screenshot(path='/tmp/shots/a1_aviso.png')
        check('sin datos de instalación no avisa', 'ya parece instalado' not in await abrir('b'))
        t = await abrir('c')
        check('con la orden de instalación hecha avisa y dice por qué', 'ya parece instalado' in t and 'orden de instalación está hecha' in t, t[:300])
        check('un cliente ya activo no avisa', 'ya parece instalado' not in await abrir('d'))
        await pg.evaluate("S.perms.editarClientes=false")
        check('sin permiso para editar clientes no avisa', 'ya parece instalado' not in await abrir('a'))
        await pg.evaluate("S.perms.editarClientes=true")
        await abrir('a')
        await pg.click('[data-act=activar-inst]'); await pg.wait_for_selector('[data-act=yes]')
        check('pide confirmar y dice desde cuándo paga', 'empieza a pagar desde' in await pg.inner_text('#modalRoot'), await pg.inner_text('#modalRoot'))
        await pg.click('[data-act=yes]'); await pg.wait_for_timeout(1200)
        sig = (datetime.date(int(cur[:4]), int(cur[5:]), 1) + datetime.timedelta(days=32)).strftime('%Y-%m')
        c = await pg.evaluate("(()=>{const c=S.clientes.get('a');return {e:c.estado,a:c.alta,d:c.desde,h:(c.hist||[]).map(x=>x.t)}})()")
        check('pasa a Activo, con alta hoy y paga desde el mes que viene', c['e'] == 'activo' and c['a'] == hoy and c['d'] == sig and 'activacion' in c['h'], c)
        st, j = api('GET', '/api/doc/clientes/' + shard('a'), None, TA); srv = j.get('items', j.get('data', {}).get('items', {})).get('a', {}) if isinstance(j, dict) else {}
        check('queda guardado en el servidor', srv.get('estado') == 'activo' and srv.get('desde') == sig, srv)
        t = await pg.inner_text('#modalRoot')
        check('la ficha se vuelve a abrir como Activo y sin el aviso', 'Activo' in t and 'ya parece instalado' not in t, t[:200])
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
