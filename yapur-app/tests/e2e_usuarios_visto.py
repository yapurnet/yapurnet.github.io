# Ajustes → Usuarios: debajo del «Último ingreso» (cuando puso la clave) aparece «Última conexión de la app» (cuando la app habló por última vez con el servidor).
# Caso Fernando Paz: entró con clave hace un mes pero trabaja todos los días con la sesión abierta. Chromium real contra workerd.
import asyncio, sys, os
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'e2e_caidas.py'), encoding='utf-8').read().split('async def main')[0]
exec(src)
async def main():
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'milton', 'nombre': 'Fernando Paz', 'role': 'tecnico', 'clave': 'fer12345'}, TA)
    api('POST', '/api/users', {'usuario': 'ivanss', 'nombre': 'Ivan', 'role': 'tecnico', 'clave': 'ivan1234'}, TA)
    api('POST', '/api/login', {'usuario': 'milton', 'clave': 'fer12345'})
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 1200}, device_scale_factor=2); await ctx.route('**/fonts.g*/**', lambda r: r.abort())
        pg = await login(ctx, 'mauro', 'claveSegura1')
        await pg.click('#tabs [data-tab=ajustes]'); await pg.wait_for_selector('#aj-users .item', timeout=10000); await pg.wait_for_timeout(600)
        h = await pg.evaluate("[...document.querySelectorAll('#aj-users .item')].map(x=>x.innerText.replace(/\\n+/g,' | '))")
        fer = next((x for x in h if 'Fernando Paz' in x), ''); iv = next((x for x in h if x.startswith('Ivan')), '')
        check('el que ya entró muestra «Último ingreso» y «Última conexión de la app» con la hora de hoy', 'Último ingreso:' in fer and 'Última conexión de la app: hoy ' in fer, fer)
        check('el que todavía no entró dice «Todavía no entró» y no inventa conexión', 'Todavía no entró' in iv and 'Última conexión' not in iv, iv)
        await pg.locator('#aj-users .item', has_text='Fernando Paz').scroll_into_view_if_needed()
        await pg.locator('#aj-users .item', has_text='Fernando Paz').screenshot(path='/tmp/shots/s7_usuario_ultima_conexion.png')
        await br.close()
    print(f'{sum(res)} ok, {len(res) - sum(res)} con fallas'); sys.exit(0 if all(res) else 1)
asyncio.run(main())
