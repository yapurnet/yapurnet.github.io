# Consumo: «conexiones del router sin cliente». Crear el cliente con la IP y el nombre ya puestos, decir de qué ficha es (sugerencias por parecido de nombre
# o buscando otra), ocultar lo que no es un cliente. Chromium real contra workerd.
import asyncio, sys, os, datetime
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'e2e_caidas.py'), encoding='utf-8').read().split('async def main')[0]
exec(src)
def dia(atras): return (datetime.datetime.utcnow() - datetime.timedelta(hours=3) - datetime.timedelta(days=atras)).strftime('%Y-%m-%d')
async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    st, j = api('POST', '/api/olt/token', {}, TA); TK = j['token']
    cli = {'a': {'nombre': 'Micaela Carolina Avila Suarez'}, 'b': {'nombre': 'Paz Ana Ester'}, 'c': {'nombre': 'Persona Distinta'}, 'd': {'nombre': 'Con Ip', 'ip': '10.20.45.5'}, 'e': {'nombre': 'Palavecino Mariana'}, 'f': {'nombre': 'Jose Viajante'}}
    for k, v in cli.items():
        api('PATCH', '/api/doc/clientes/' + shard(k), {'data': {'items': {k: {**v, 'estado': 'activo', 'dir': 'Mitre 1', 'tel': '3844000000'}}}}, TA)
    q = []
    for ip, n, gb in (('10.20.41.23', 'Micaela Avila-279', 120e9), ('10.20.47.14', 'Casita de Tucuman - MUNICIPALIDAD', 80e9), ('192.168.100.78', 'MATADERO MUNICIPAL', 8e9), ('172.16.10.2', 'NetV', 423e9), ('10.20.46.9', 'antena libre', 0), ('10.20.45.5', 'Con Ip', 30e9), ('10.20.43.9', 'Ana Ester Paz', 260e9), ('192.168.100.144', 'Mariana Arce-532', 5e9), ('10.20.43.103', 'Jose-328', 3e9)):
        for i in range(1, 6): q.append({'ip': ip, 'n': n, 'd': dia(i), 'bi': gb / 5, 'bo': gb / 50, 'pk': 5})
    api('POST', '/api/consumo/ingest', {'q': q}, TK)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 1500}, device_scale_factor=2); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.click('#tabs [data-tab=consumo]')
        await pg.wait_for_selector('#cn-sc-card', timeout=10000)
        resumen = lambda: pg.inner_text('#cn-sc-card summary')
        check('muestra cuántas conexiones del router no tienen cliente', '8 conexiones del router sin cliente' in await resumen(), await resumen())
        card = await pg.inner_text('#cn-sc-card')
        check('no lista la que ya tiene ficha con su IP', 'Con Ip' not in card, card)
        check('lista el nombre limpio (sin el número de la cola ni todo en mayúsculas)', 'Matadero Municipal' in card and 'MATADERO' not in card and '-279' not in card, card)
        check('la que no consume dice «casi sin uso»', 'casi sin uso' in card)
        micaela = pg.locator('.cn-sc[data-ip="10.20.41.23"]')
        check('sugiere la ficha parecida (Micaela Avila → Micaela Carolina Avila Suarez)', await micaela.locator('[data-sc=pone]').count() == 1 and 'Micaela Carolina Avila Suarez' in await micaela.inner_text())
        ana = pg.locator('.cn-sc[data-ip="10.20.43.9"]')
        check('sugiere también con el nombre al revés (Ana Ester Paz → Paz Ana Ester)', 'Paz Ana Ester' in await ana.inner_text())
        check('no sugiere por una sola palabra (Mariana Arce ≠ Palavecino Mariana)', await pg.locator('.cn-sc[data-ip="192.168.100.144"] [data-sc=pone]').count() == 0)
        check('ni por un nombre corto y común (Jose ≠ Jose Viajante)', await pg.locator('.cn-sc[data-ip="10.20.43.103"] [data-sc=pone]').count() == 0)
        casita = pg.locator('.cn-sc[data-ip="10.20.47.14"]')
        check('sin parecidas no sugiere nada', await casita.locator('[data-sc=pone]').count() == 0)
        await pg.screenshot(path='/tmp/shots/s1_lista.png')
        # 1) «Es …» con confirmación
        await micaela.locator('[data-sc=pone]').click()
        await pg.wait_for_selector('[data-act=yes]')
        check('pide confirmar antes de poner la IP', '10.20.41.23' in await pg.inner_text('.modal, [role=dialog], #modalRoot'), await pg.inner_text('#modalRoot'))
        await pg.click('[data-act=yes]'); await pg.wait_for_timeout(800)
        ip_a = await pg.evaluate("S.clientes.get('a').ip")
        check('la ficha se queda con la IP (y la tecnología por la red)', ip_a == '10.20.41.23' and await pg.evaluate("S.clientes.get('a').tec") == 'fibra', ip_a)
        check('y sale de la lista', '7 conexiones del router sin cliente' in await resumen(), await resumen())
        st, j = api('GET', '/api/doc/clientes/' + shard('a'), None, TA); srv = j.get('items', j.get('data', {}).get('items', {})).get('a', {}) if isinstance(j, dict) else {}
        check('queda guardado en el servidor', srv.get('ip') == '10.20.41.23', srv)
        # 2) crear cliente
        mat = pg.locator('.cn-sc[data-ip="192.168.100.78"]')
        await mat.locator('[data-sc=crear]').click()
        await pg.wait_for_selector('#cform')
        check('«Crear cliente» abre la ficha con el nombre, la IP y la tecnología puestos', await pg.input_value('#cf-nombre') == 'Matadero Municipal' and await pg.input_value('#cf-ip') == '192.168.100.78' and await pg.input_value('#cf-tec') == 'wireless', [await pg.input_value('#cf-nombre'), await pg.input_value('#cf-ip'), await pg.input_value('#cf-tec')])
        check('y una nota de dónde salió', 'MATADERO MUNICIPAL' in await pg.input_value('#cf-notas') or 'MATADERO MUNICIPAL' in await pg.evaluate("document.querySelector('#cf-notas').value"))
        await pg.fill('#cf-dir', 'Ruta 34'); await pg.fill('#cf-tel', '3844111222')
        await pg.click('#cform button[type=submit]'); await pg.wait_for_timeout(1500)
        await pg.evaluate("closeModal&&closeModal()"); await pg.wait_for_timeout(500)
        check('el cliente nuevo existe con esa IP', await pg.evaluate("[...S.clientes.values()].some(c=>c.nombre==='Matadero Municipal'&&c.ip==='192.168.100.78')"))
        await pg.click('#tabs [data-tab=consumo]'); await pg.wait_for_selector('#cn-sc-card')
        check('y ya no figura sin cliente', '6 conexiones del router sin cliente' in await resumen(), await resumen())
        # 3) otra ficha, buscando
        await pg.locator('.cn-sc[data-ip="10.20.47.14"] [data-sc=otra]').click()
        await pg.wait_for_selector('.cp-in'); await pg.fill('.cp-in', 'persona')
        await pg.wait_for_selector('[data-pick]')
        check('buscar otra ficha: aparece la buscada', await pg.locator('[data-pick]').count() == 1, await pg.inner_text('.cp-list'))
        await pg.click('[data-pick]'); await pg.wait_for_selector('[data-act=yes]'); await pg.click('[data-act=yes]'); await pg.wait_for_timeout(800)
        check('la ficha elegida se queda con la IP', await pg.evaluate("S.clientes.get('c').ip") == '10.20.47.14')
        # 4) ocultar lo que no es un cliente
        await pg.locator('.cn-sc[data-ip="172.16.10.2"] [data-sc=ocultar]').click(); await pg.wait_for_timeout(400)
        check('«No es un cliente» lo saca de la lista', 'NetV' not in await pg.inner_text('#cn-sc-card') and '4 conexiones' in await resumen(), await pg.inner_text('#cn-sc-card'))
        check('avisa que hay una oculta', '1 oculta' in await pg.inner_text('#cn-sc-card'))
        # clientes que ya tienen ficha con OTRA IP (pasaron de antena a fibra): la cola vieja del router no es un cliente nuevo
        for k, v in {'g': {'nombre': 'Landriel Daniel', 'ip': '10.20.47.47'}, 'h': {'nombre': 'Castillo Roberto Alfredo', 'ip': '10.20.47.44'}}.items():
            api('PATCH', '/api/doc/clientes/' + shard(k), {'data': {'items': {k: {**v, 'estado': 'activo', 'dir': 'Alvear 419', 'tel': '3844000000'}}}}, TA)
        q2 = []
        for ip, n, gb in (('192.168.100.148', 'Landriel Daniel_Libre', 40e9), ('192.168.100.67', 'Castillo Roberto-88 libre', 30e9)):
            for i in range(1, 6): q2.append({'ip': ip, 'n': n, 'd': dia(i), 'bi': gb / 5, 'bo': gb / 50, 'pk': 5})
        api('POST', '/api/consumo/ingest', {'q': q2}, TK)
        await pg.reload(); await pg.wait_for_selector('#tabs [data-tab=consumo]'); await pg.click('#tabs [data-tab=consumo]'); await pg.wait_for_selector('#cn-sc-card')
        lan = pg.locator('.cn-sc[data-ip="192.168.100.148"]')
        await lan.locator('[data-sc=mismo]').wait_for(timeout=10000)
        check('una conexión que se parece a una ficha con otra IP ofrece «Ya es cliente» con su IP y si está al día', await lan.locator('[data-sc=mismo]').count() == 1 and '10.20.47.47' in await lan.inner_text() and 'al día' in await lan.inner_text(), await lan.inner_text())
        check('y no ofrece «Es …» (esa ficha ya tiene IP)', await lan.locator('[data-sc=pone]').count() == 0)
        await pg.screenshot(path='/tmp/shots/s3_lista_ya_es_cliente.png')
        await lan.locator('[data-sc=mismo]').click(); await pg.wait_for_selector('#cn-mm-suma')
        mod = await pg.inner_text('#modalRoot')
        check('abre la ficha: nombre, domicilio y «Al día»', 'Landriel Daniel' in mod and 'Alvear 419' in mod and 'Al día' in mod, mod)
        await pg.screenshot(path='/tmp/shots/s3_ya_es_cliente.png')
        await pg.click('#cn-mm-suma'); await pg.wait_for_timeout(800)
        check('«Es el mismo» le suma la IP a la ficha (tiene las dos)', await pg.evaluate("S.clientes.get('g').ip") == '10.20.47.47, 192.168.100.148', await pg.evaluate("S.clientes.get('g').ip"))
        check('y la conexión sale de la lista', await pg.locator('.cn-sc[data-ip="192.168.100.148"]').count() == 0)
        st, j = api('GET', '/api/doc/clientes/' + shard('g'), None, TA); srv = j.get('items', j.get('data', {}).get('items', {})).get('g', {}) if isinstance(j, dict) else {}
        check('queda guardado en el servidor', srv.get('ip') == '10.20.47.47, 192.168.100.148', srv)
        await pg.locator('.cn-sc[data-ip="192.168.100.67"] [data-sc=otra]').click()
        await pg.wait_for_selector('.cp-in'); await pg.fill('.cp-in', 'castillo'); await pg.wait_for_selector('[data-pick]')
        await pg.click('[data-pick]'); await pg.wait_for_selector('#cn-mm-cambia')
        check('«Es otra ficha…» también encuentra una ficha que ya tiene IP y muestra lo que tiene', 'Castillo Roberto Alfredo' in await pg.inner_text('#modalRoot') and '10.20.47.44' in await pg.inner_text('#modalRoot'))
        await pg.click('#cn-mm-cambia'); await pg.wait_for_selector('[data-act=yes]'); await pg.click('[data-act=yes]'); await pg.wait_for_timeout(800)
        check('«Cambiarle la IP» deja la IP nueva (con confirmación)', await pg.evaluate("S.clientes.get('h').ip") == '192.168.100.67', await pg.evaluate("S.clientes.get('h').ip"))
        await pg.reload(); await pg.wait_for_selector('#tabs [data-tab=consumo]'); await pg.click('#tabs [data-tab=consumo]'); await pg.wait_for_selector('#cn-sc-card')
        check('sigue oculta después de recargar', 'NetV' not in await pg.inner_text('#cn-sc-card'))
        await pg.click('[data-sc=mostrar]'); await pg.wait_for_timeout(400)
        check('«Mostrarlas» la trae de vuelta', 'NetV' in await pg.inner_text('#cn-sc-card'))
        await pg.screenshot(path='/tmp/shots/s2_final.png')
        # 5) sin permiso de editar: se ve la lista pero no los botones
        await pg.evaluate("S.perms.editarClientes=false"); await pg.evaluate("VIEWS.consumo.pintar()")
        check('sin permiso para editar clientes no hay botones', await pg.locator('#cn-sc-card [data-sc]').count() == 0 or await pg.locator('#cn-sc-card .cn-sc [data-sc]').count() == 0)
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
