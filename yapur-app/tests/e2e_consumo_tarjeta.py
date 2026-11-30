# Lista de Clientes: cada tarjeta muestra el consumo de 7 días (mini-gráfico + GB por día), avisos («Llega al límite de su plan», «Casi no usa»)
# y la mala señal de la ONU; hay filtros «Al límite del plan» y «Con mala señal». El técnico no ve el consumo (sí la señal, si ve la red). Chromium real contra workerd.
import asyncio, sys, os, datetime
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'e2e_caidas.py'), encoding='utf-8').read().split('async def main')[0]
exec(src)
def dia(atras): return (datetime.datetime.utcnow() - datetime.timedelta(hours=3) - datetime.timedelta(days=atras)).strftime('%Y-%m-%d')
async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'teccli', 'nombre': 'Tecnico con clientes', 'role': 'tecnico', 'clave': 'teccli123', 'permisos': {'red': True, 'clientesTodos': True}}, TA)
    st, j = api('POST', '/api/olt/token', {}, TA); TK = j['token']
    api('PUT', '/api/doc/planes/pl1', {'data': {'nombre': 'Plan 20', 'bajada': 20, 'subida': 20, 'precio': 12000}}, TA)
    cli = {'a': {'nombre': 'Fabio Sosa', 'ip': '10.20.45.7'}, 'b': {'nombre': 'Ana Poca', 'ip': '10.20.45.8'}, 'c': {'nombre': 'Luis Sinip', 'equipo': 'TPLGMAPA0001'}, 'd': {'nombre': 'Bien Normal', 'ip': '10.20.45.9'}, 'e': {'nombre': 'Zeta Sin Datos', 'ip': '10.20.45.99'}}
    for k, v in cli.items():
        api('PATCH', '/api/doc/clientes/' + shard(k), {'data': {'items': {k: {**v, 'estado': 'activo', 'planId': 'pl1', 'dir': 'Mitre 1'}}}}, TA)
    q = [{'ip': '10.20.45.7', 'n': 'Fabio Sosa', 'd': dia(0), 'bi': 30e9, 'bo': 3e9, 'pk': 19.5}, {'ip': '10.20.45.9', 'n': 'Bien Normal', 'd': dia(0), 'bi': 6e9, 'bo': 1e9, 'pk': 8}]
    q += [{'ip': '10.20.45.7', 'n': 'Fabio Sosa', 'd': dia(i), 'bi': 25e9, 'bo': 2e9, 'pk': 19} for i in range(1, 4)]
    q += [{'ip': '10.20.45.9', 'n': 'Bien Normal', 'd': dia(i), 'bi': 5e9, 'bo': 1e9, 'pk': 7} for i in range(1, 4)]
    q += [{'ip': '10.20.45.8', 'n': 'Ana Poca', 'd': dia(i), 'bi': 1e8, 'bo': 1e7, 'pk': 1} for i in range(1, 6)]
    api('POST', '/api/consumo/ingest', {'q': q}, TK)
    api('POST', '/api/olt/ingest', {'lect': [{'sn': 'TPLGMAPA0001', 'rx': -29.53, 'port': '1/1', 'name': 'Luis Sinip'}], 'mapa': [{'sn': 'TPLGMAPA0001', 'port': '1/1'}], 'off': []}, TK)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.click('#tabs [data-tab=clientes]')
        await pg.wait_for_selector('#cl-list .item .cstat', timeout=10000)
        async def tarjeta(nombre): return pg.locator('#cl-list .item', has_text=nombre)
        fa = await tarjeta('Fabio Sosa'); tx = (await fa.inner_text()).replace('\n', ' ')
        check('Fabio: muestra cuánto baja por día', '26,3 GB por día' in tx, tx)
        check('la tarjeta no muestra el pico de velocidad (no hace falta)', 'pico' not in tx and 'Mbps' not in tx.replace('20/20 Mbps', ''), tx)
        check('Fabio: tiene el mini-gráfico de 7 días', await fa.locator('.cstat svg').count() == 1)
        check('Fabio: avisa que llega al límite de su plan', 'Llega al límite de su plan' in tx, tx)
        ana = await tarjeta('Ana Poca'); tx = (await ana.inner_text()).replace('\n', ' ')
        check('Ana: avisa que casi no usa', 'Casi no usa' in tx, tx)
        check('Ana: sin aviso de límite', 'límite' not in tx, tx)
        bn = await tarjeta('Bien Normal'); tx = (await bn.inner_text()).replace('\n', ' ')
        check('Bien Normal: muestra su consumo y ningún aviso', 'por día' in tx and 'límite' not in tx and 'Casi no usa' not in tx and 'Señal' not in tx, tx)
        lu = await tarjeta('Luis Sinip'); tx = (await lu.inner_text()).replace('\n', ' ')
        check('Luis (sin IP): avisa la mala señal de su ONU', 'Señal -29,5 dBm' in tx, tx)
        check('Luis (sin IP): no inventa consumo', await lu.locator('.cstat').count() == 0 and 'por día' not in tx, tx)
        ze = await tarjeta('Zeta Sin Datos')
        check('cliente sin mediciones: tarjeta como siempre', await ze.locator('.cstat').count() == 0 and 'Señal' not in await ze.inner_text())
        await pg.screenshot(path='/tmp/shots/c1_tarjetas.png')
        seg = await pg.inner_text('#cl-seg')
        check('hay filtros «Al límite del plan» y «Con mala señal»', 'Al límite del plan' in seg and 'Con mala señal' in seg, seg)
        await pg.click('#cl-seg [data-f=lim]'); await pg.wait_for_timeout(300)
        nombres = await pg.locator('#cl-list .item .t').all_inner_texts()
        check('el filtro «Al límite del plan» deja solo a Fabio', [n.strip() for n in nombres] == ['Fabio Sosa'], nombres)
        await pg.click('#cl-seg [data-f=msen]'); await pg.wait_for_timeout(300)
        nombres = await pg.locator('#cl-list .item .t').all_inner_texts()
        check('el filtro «Con mala señal» deja solo a Luis', [n.strip() for n in nombres] == ['Luis Sinip'], nombres)
        await pg.click('#cl-seg [data-f=todos]'); await pg.wait_for_timeout(300)
        check('«Todos» los vuelve a mostrar', await pg.locator('#cl-list .item').count() == 5)
        # el técnico (con permiso de red): ve la señal, no el consumo
        pt = await login(await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 844}, geolocation={'latitude': -28.46, 'longitude': -62.83, 'accuracy': 10}, permissions=['geolocation']), 'teccli', 'teccli123')
        try:   # el técnico en horario laboral acepta compartir su ubicación con la oficina
            await pt.wait_for_selector('#gt-ok', timeout=4000); await pt.click('#gt-ok')
        except Exception: pass
        await pt.wait_for_selector('#tabs [data-tab=clientes]', timeout=10000)
        await pt.click('#tabs [data-tab=clientes]')
        await pt.wait_for_selector('#cl-list .item', timeout=10000)
        await pt.wait_for_function("document.querySelector('#cl-list').innerText.includes('Señal -29,5 dBm')", timeout=10000)
        txt = (await pt.inner_text('#cl-list')).replace('\n', ' ')
        check('el técnico ve la mala señal', 'Señal -29,5 dBm' in txt, txt)
        check('el técnico NO ve consumo ni avisos de consumo', await pt.locator('#cl-list .cstat').count() == 0 and 'por día' not in txt and 'límite' not in txt and 'Casi no usa' not in txt, txt)
        seg = await pt.inner_text('#cl-seg')
        check('el técnico no tiene el filtro de límite del plan', 'Al límite del plan' not in seg, seg)
        pedidos = await pt.evaluate("(()=>{const r=performance.getEntriesByType('resource').map(e=>e.name);return r.filter(n=>n.includes('/api/consumo')).length})()")
        check('el técnico ni siquiera pide el consumo', pedidos == 0, pedidos)
        # pedidos del admin: el consumo se pide una sola vez aunque se busque y se filtre
        n = await pg.evaluate("(()=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/api/consumo')).length)()")
        await pg.fill('#cl-q', 'fab'); await pg.wait_for_timeout(300); await pg.fill('#cl-q', ''); await pg.wait_for_timeout(300)
        n2 = await pg.evaluate("(()=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/api/consumo')).length)()")
        check('buscar y filtrar no vuelve a pedir el consumo', n >= 1 and n2 == n, [n, n2])
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
