# Factura ARCA: «Mandar por WhatsApp» manda la factura como imagen (con su QR) y un texto corto, SIN el enlace larguísimo de verificación.
# Mismo camino que el recibo: APK (puente nativo), celular con navegador (menú de compartir) y, si no se puede, el enlace de WhatsApp con el texto.
# La factura se inyecta en memoria (el servidor no deja cargarla a mano: la emite ARCA). Chromium real contra workerd.
import asyncio, sys, os, base64, datetime
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'e2e_caidas.py'), encoding='utf-8').read().split('async def main')[0]
exec(src)
def fnv(s):
    h = 2166136261
    for ch in s: h = ((h ^ ord(ch)) * 16777619) & 0xffffffff
    return h
FE = "({tipo: 6, pv: 6, nro: 187, cuit: '20325478307', fecha: '2026-12-02', cae: '86485677254706', vto: '20261212', total: 18000, iva: 3123.97, neto: 14876.03, docTipo: 99, docNro: '0', nombre: 'Consumidor Final', condIva: 5, amb: 'prod', conc: 1, dom: ''})"
async def main():
    hoy = datetime.date.today(); mes = hoy.strftime('%Y-%m'); hs = hoy.isoformat()
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('PUT', '/api/doc/ajustes/general', {'data': {'recibo': {'leyenda': 'YAPUR.NET', 'razon': 'YAPUR Miguel Matias', 'cuit': '20325478307', 'iibb': '20325478307', 'dom': 'Lavalle 157'}}}, TA)
    for k, nombre, tel in (('a', 'Ana Alonso', '3844562605'), ('b', 'Beto Sin Telefono', '')):
        api('PATCH', '/api/doc/clientes/' + shard(k), {'data': {'items': {k: {'nombre': nombre, 'estado': 'activo', 'dir': 'Calle A', 'loc': 'Añatuya', 'dni': '30123456', 'alta': mes + '-01', **({'tel': tel} if tel else {})}}}}, TA)
        api('PATCH', '/api/doc/pagos/%s-s%02d' % (hs[:4], fnv(k) % 32), {'data': {'items': {'pg' + k: {'c': k, 'concepto': 'mensualidad', 'per': mes, 'monto': 18000, 'fecha': hs, 'hora': '10:00', 'recibo': 'R-0000' + k, 'metodo': 'efectivo'}}}}, TA)
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        async def abrir(ctx, recibo='R-0000a'):
            pg = await login(ctx, 'mauro', 'claveSegura1')
            await pg.wait_for_function("S.loaded.pagos && S.loaded.clientes && S.payByClient.size >= 1", timeout=10000)
            await pg.evaluate("paymentsOfReceipt('%s')[0].fe = %s" % (recibo, FE))
            await pg.evaluate("openFactura('%s')" % recibo)
            await pg.wait_for_selector('#fe-print', timeout=8000)
            return pg
        # 1) APK: el puente nativo recibe la imagen y el número
        c1 = await br.new_context(viewport={'width': 390, 'height': 844}, bypass_csp=True)
        await c1.add_init_script("window.__calls = []; window.__res = 'ok'; window.__png = ''; window.YapurApp = { shareImage: (n, b, t, c) => { window.__png = b; window.__calls.push(['shareImage', n, b.slice(0, 12), b.length, t, c]); return window.__res; }, openUrl: (u) => { window.__calls.push(['openUrl', u]); return true; }, saveFile: () => 'ok', printHtml: () => 'ok' };")
        await c1.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await abrir(c1)
        href = await pg.get_attribute('#fe-wa', 'href')
        import urllib.parse
        texto = urllib.parse.unquote(href.split('text=', 1)[1]) if 'text=' in href else ''
        check('el enlace de texto (si no se puede la imagen) lleva el número y el CAE, pero no el enlace largo de ARCA', href.startswith('https://wa.me/5493844562605?text=') and 'CAE 86485677254706' in texto and 'arca.gob.ar' not in texto and 'fe/qr' not in texto and len(texto) < 160, texto)
        await pg.click('#fe-wa')
        await pg.wait_for_function('window.__calls.length >= 1', timeout=8000)
        calls = await pg.evaluate('window.__calls')
        check('en el APK le da al celular la imagen PNG de la factura con el número del cliente', len(calls) == 1 and calls[0][0] == 'shareImage' and calls[0][1] == 'Factura-B-00006-00000187.png' and calls[0][2].startswith('iVBORw0KGgo') and calls[0][3] > 20000 and calls[0][4] == '5493844562605', calls)
        cap = calls[0][5] if calls else ''
        check('el texto que acompaña dice factura, número, a nombre de quién y el total; sin enlace', 'FACTURA B 00006-00000187' in cap and 'Consumidor Final' in cap and '18.000' in cap and 'arca.gob.ar' not in cap, cap)
        png = await pg.evaluate('window.__png')
        open('/tmp/shots/factura_wa.png', 'wb').write(base64.b64decode(png)) if os.path.isdir('/tmp/shots') else None
        info = await pg.evaluate("""async () => { const im = new Image(); im.src = 'data:image/png;base64,' + window.__png; await im.decode();
            const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0);
            const d = x.getImageData(0, 0, c.width, c.height).data; let osc = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 110 && d[i + 1] < 110 && d[i + 2] < 110) osc++;
            return {w: im.width, h: im.height, oscuros: osc, frac: osc / (c.width * c.height)}; }""")
        check('la imagen tiene el tamaño de una factura (ancho 1560, alto razonable) y no está en blanco (texto y QR dibujados)', info['w'] == 1560 and 700 < info['h'] < 3200 and info['frac'] > 0.01, info)
        await pg.evaluate("window.__calls.length = 0; window.__res = 'No se pudo abrir WhatsApp.'")
        await pg.click('#fe-wa')
        await pg.wait_for_function('window.__calls.length >= 2', timeout=8000)
        calls = await pg.evaluate('window.__calls')
        check('si el celular no puede, se abre el enlace de WhatsApp con el texto corto (no se pierde el envío)', [c[0] for c in calls] == ['shareImage', 'openUrl'] and calls[1][1].startswith('https://wa.me/5493844562605?text=') and 'fe%2Fqr' not in calls[1][1] and 'arca.gob.ar' not in urllib.parse.unquote(calls[1][1]), calls)
        # «Copiar datos» sigue llevando el enlace de verificación completo (para quien lo quiera)
        check('«Copiar datos» sigue existiendo', await pg.locator('#fe-copy').count() == 1)
        await c1.close()

        # 2) celular con navegador (sin APK): menú de compartir con el PNG
        c2 = await br.new_context(viewport={'width': 390, 'height': 844}, bypass_csp=True, user_agent='Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36')
        await c2.add_init_script("window.__share = null; navigator.canShare = () => true; navigator.share = async (o) => { window.__share = {files: o.files.map(f => [f.name, f.type, f.size]), text: o.text}; };")
        await c2.route('**/fonts.g*/**', lambda r: r.abort())
        p2 = await abrir(c2)
        await p2.click('#fe-wa')
        await p2.wait_for_function('window.__share', timeout=8000)
        sh = await p2.evaluate('window.__share')
        check('en el navegador del celular abre el menú de compartir con la factura como imagen PNG', len(sh['files']) == 1 and sh['files'][0][0] == 'Factura-B-00006-00000187.png' and sh['files'][0][1] == 'image/png' and sh['files'][0][2] > 20000 and 'arca.gob.ar' not in sh['text'], sh)
        await c2.close()

        # 3) computadora: copia la imagen de la factura y abre el chat en WhatsApp Web para pegarla
        c5 = await br.new_context(viewport={'width': 1000, 'height': 800}, bypass_csp=True)
        await c5.grant_permissions(['clipboard-read', 'clipboard-write'], origin=BASE)
        await c5.route('**/fonts.g*/**', lambda r: r.abort())
        await c5.route('https://web.whatsapp.com/**', lambda r: r.fulfill(status=200, content_type='text/html', body='<h1>WhatsApp Web</h1>'))
        p5 = await abrir(c5)
        async with c5.expect_page(timeout=10000) as nueva:
            await p5.click('#fe-wa')
        wp = await nueva.value
        await wp.wait_for_url('https://web.whatsapp.com/send**', timeout=8000)
        check('en la computadora abre el chat del cliente en WhatsApp Web con el texto corto (sin el enlace largo)', wp.url.startswith('https://web.whatsapp.com/send?phone=5493844562605&text=') and 'arca.gob.ar' not in urllib.parse.unquote(wp.url) and 'fe%2Fqr' not in wp.url, wp.url[:200])
        tipos = await p5.evaluate("(async () => { const it = await navigator.clipboard.read(); return it.map(i => i.types); })()")
        check('y deja copiada la imagen de la factura para pegarla en el chat', tipos and 'image/png' in tipos[0], tipos)
        await c5.close()

        # 4) sin teléfono en la ficha no hay botón de WhatsApp
        c3 = await br.new_context(viewport={'width': 390, 'height': 844}, bypass_csp=True)
        await c3.route('**/fonts.g*/**', lambda r: r.abort())
        p3 = await abrir(c3, 'R-0000b')
        check('un cliente sin teléfono no muestra «Mandar por WhatsApp»', await p3.locator('#fe-wa').count() == 0)
        await c3.close()
        await br.close()
    check('sin errores de la página', not ERR, ERR[:3])
    print('%d ok, %d con fallas' % (sum(res), len(res) - sum(res))); sys.exit(0 if all(res) else 1)
asyncio.run(main())
