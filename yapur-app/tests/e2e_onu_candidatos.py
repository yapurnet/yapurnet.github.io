# Señal de las ONU → «ONU sin cliente»: el servidor propone qué clientes pueden ser (descartando a los que ya tienen su ONU); se toca, se confirma y queda vinculada.
# Chromium real contra workerd.
import asyncio, sys, os
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'e2e_caidas.py'), encoding='utf-8').read().split('async def main')[0]
exec(src)
async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    st, j = api('POST', '/api/olt/token', {}, TA); TK = j['token']
    cli = {'a': ('Leguizamon Carlos Oscar', '10.20.42.31', ''), 'c': ('Noemi Mercado', '10.20.47.25', ''), 'd': ('Con Equipo Pepe', '10.20.45.12', 'TPLGAAAA1111'),
           'f': ('Chaparro Romina', '10.20.45.8', ''), 'g': ('Chaparro Claudia', '10.20.45.44', '')}
    for k, (n, ip, eq) in cli.items():
        api('PATCH', '/api/doc/clientes/' + shard(k), {'data': {'items': {k: {'nombre': n, 'ip': ip, 'equipo': eq, 'estado': 'activo', 'dir': 'Mitre 1', 'loc': 'Añatuya', 'tec': 'fibra', 'tel': '3844000000'}}}}, TA)
    api('POST', '/api/olt/ingest', {'lect': [
        {'sn': 'TPLGAAAA1111', 'rx': -20, 'est': 'online', 'port': '5/12', 'name': 'Con Equipo Pepe'},
        {'sn': 'TPLGCCCC3333', 'rx': -22, 'est': 'online', 'port': '2/31', 'name': 'Carlitos Leguizamon'},
        {'sn': 'TPLGDDDD4444', 'rx': -23, 'est': 'online', 'port': '7/25', 'name': 'PANADERIA 9 de JULIO'},
        {'sn': 'TPLGEEEE5555', 'rx': -24, 'est': 'online', 'port': '5/90', 'name': 'Chaparro'},
        {'sn': 'TPLGHHHH8888', 'rx': -26, 'est': 'online', 'port': '5/50', 'name': 'Carlitos BAR'}],
        # la lista completa de la OLT (50 o más) es lo que marca «última lectura completa» y habilita vincular por serie
        'mapa': [{'sn': 'TPLGAAAA1111', 'port': '5/12'}, {'sn': 'TPLGCCCC3333', 'port': '2/31'}, {'sn': 'TPLGDDDD4444', 'port': '7/25'}, {'sn': 'TPLGEEEE5555', 'port': '5/90'}, {'sn': 'TPLGHHHH8888', 'port': '5/50'}] + [{'sn': 'RELLENO%04d' % i, 'port': '9/%d' % i} for i in range(60)]}, TK)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 1500}, device_scale_factor=2); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.click('#tabs [data-tab=senal]'); await pg.wait_for_selector('.sn-sin', state='attached', timeout=10000)
        await pg.evaluate("document.querySelector('.sn-sin').closest('details').open=true"); await pg.wait_for_timeout(400)
        card = await pg.inner_text('#sn-cuerpo')
        check('hay 4 ONU sin cliente (la que tiene su equipo cargado ya no figura)', 'ONU sin cliente (4)' in card, card[:300])
        check('resume por descarte cuántas ONU y clientes quedan por PON', 'Por descarte' in card and 'PON 5' in card and 'PON 7' in card, card[:600])
        fila = pg.locator('.sn-sin[data-k=TPLGCCCC3333]')
        check('«Carlitos Leguizamon» propone a «Leguizamon Carlos Oscar» (apellido igual y su IP termina en 31) con el motivo', await fila.locator('[data-cand=a]').count() == 1 and 'termina en 31' in await fila.inner_text(), await fila.inner_text())
        ch = pg.locator('.sn-sin[data-k=TPLGEEEE5555]')
        check('«Chaparro» propone solo a las dos Chaparro sin ONU', await ch.locator('.sn-cand > button[data-cand]').count() == 2, await ch.inner_text())
        bar = pg.locator('.sn-sin[data-k=TPLGHHHH8888]')
        check('«Carlitos BAR» (5/50) no se parece a nadie, pero igual muestra los clientes del PON 5 sin ONU, ya abierto', await bar.locator('.sn-cand > button').count() == 0 and await bar.locator('details[open] button[data-cand]').count() == 2 and 'del PON 5 sin ONU' in await bar.inner_text(), await bar.inner_text())
        orden = await bar.locator('details button[data-cand]').evaluate_all("b=>b.map(x=>x.dataset.cand)")
        check('…los de IP más cerca del número de ONU (50) primero: .44 antes que .8', orden == ['g', 'f'], orden)
        await bar.scroll_into_view_if_needed(); await bar.screenshot(path='/tmp/shots/s9_onu_pon_sin_onu.png')
        await pg.locator('.sn-sin[data-k=TPLGCCCC3333]').scroll_into_view_if_needed()
        await pg.locator('#sn-cuerpo .card:has(.sn-sin)').screenshot(path='/tmp/shots/s8_onu_candidatos.png')
        await fila.locator('[data-cand=a]').click(); await pg.wait_for_selector('[data-act=yes]')
        check('antes de vincular pide confirmar y nombra la ONU y el cliente', 'Carlitos Leguizamon' in await pg.inner_text('#modalRoot') and 'Leguizamon Carlos Oscar' in await pg.inner_text('#modalRoot'))
        await pg.click('[data-act=no]'); await pg.wait_for_timeout(500)
        st, j = api('GET', '/api/olt?vec=1', None, TA)
        check('si cancela no se vincula nada', len(j['sin']) == 4, len(j['sin']))
        await fila.locator('[data-cand=a]').click(); await pg.wait_for_selector('[data-act=yes]'); await pg.click('[data-act=yes]'); await pg.wait_for_timeout(1500)
        st, j = api('GET', '/api/olt?vec=1', None, TA)
        check('al confirmar queda vinculada: ya son 3 sin cliente', len(j['sin']) == 3 and all(o['k'] != 'TPLGCCCC3333' for o in j['sin']), [o['k'] for o in j['sin']])
        await pg.evaluate("(document.querySelector('.sn-sin')||{closest:()=>null}).closest('details')&&(document.querySelector('.sn-sin').closest('details').open=true)")
        check('la pantalla se actualiza sin esa ONU', await pg.locator('.sn-sin[data-k=TPLGCCCC3333]').count() == 0)
        await br.close()
    print(f'{sum(res)} ok, {len(res) - sum(res)} con fallas'); sys.exit(0 if all(res) else 1)
asyncio.run(main())
