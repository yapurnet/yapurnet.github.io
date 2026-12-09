# Avisos push al celular, en la pantalla: la tarjeta de «Mi cuenta» (activar, probar, desactivar), quién la ve, el aviso en pantalla cuando la app está abierta,
# el mensaje de la app instalada (APK) y el service worker. Chromium real contra workerd; el navegador no tiene el servicio de avisos de Google, así que se simula
# la suscripción y un «servicio de avisos» de mentira recibe lo que manda el servidor.
import asyncio, json, os, threading, time, urllib.request, urllib.error
from http.server import BaseHTTPRequestHandler, HTTPServer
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
RECIBIDOS = []
class H(BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0); cuerpo = self.rfile.read(n)
        RECIBIDOS.append({'path': self.path, 'h': dict(self.headers), 'n': len(cuerpo)}); self.send_response(201); self.end_headers()
    def log_message(self, *a): pass
srv = HTTPServer(('127.0.0.1', 0), H); PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

# el navegador de prueba no trae el servicio de avisos: se simula la suscripción (con claves de verdad) y el permiso
FAKE = """
(() => {
  const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  const st = { perm: 'default', sub: null, subs: 0 };
  window.__fp = st;
  try { Object.defineProperty(Notification, 'permission', { get: () => st.perm, configurable: true }); } catch (e) {}
  Notification.requestPermission = async () => { if (st.perm === 'default') st.perm = window.__fpAcepta === false ? 'denied' : 'granted'; return st.perm; };
  const pm = {
    getSubscription: async () => st.sub,
    subscribe: async (o) => {
      const par = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const pub = await crypto.subtle.exportKey('raw', par.publicKey), auth = crypto.getRandomValues(new Uint8Array(16));
      const ep = 'http://127.0.0.1:%PORT%/push/' + Math.random().toString(36).slice(2);
      st.subs++;
      st.sub = { endpoint: ep, options: { applicationServerKey: o.applicationServerKey.buffer || o.applicationServerKey }, toJSON: () => ({ endpoint: ep, keys: { p256dh: b64u(pub), auth: b64u(auth) } }), unsubscribe: async () => { st.sub = null; return true; } };
      return st.sub;
    }
  };
  Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', { get: () => pm, configurable: true });
})();
""".replace('%PORT%', str(PORT))
APK = "window.YapurApp = { }; try { delete window.PushManager; } catch (e) {}"
# el APK nuevo: el puente trae el servicio de avisos (acá, de mentira: anota lo que la página le pide y contesta un estado que se puede cambiar)
APK_NUEVO = """
window.__apk = { calls: [], est: { v: 1, corre: true, activo: true, notif: true, bateria: true, ult: Date.now() - 60000, cod: 200 } };
window.YapurApp = {
  startAvisos: t => { window.__apk.calls.push(['start', t]); return 'ok'; },
  stopAvisos: () => { window.__apk.calls.push(['stop']); },
  avisosAhora: () => { window.__apk.calls.push(['ahora']); },
  avisosEstado: () => JSON.stringify(window.__apk.est),
  avisosBateria: () => { window.__apk.calls.push(['bateria']); return 'ok'; },
  avisosAjustes: () => { window.__apk.calls.push(['ajustes']); return 'ok'; },
  stopLocation: () => {}
};
try { delete window.PushManager; } catch (e) {}
"""

async def entrar(br, user, clave, init=None):
    ctx = await br.new_context(bypass_csp=True, viewport={'width': 390, 'height': 900})
    await ctx.route('**/fonts.g*/**', lambda r: r.abort())
    if init: await ctx.add_init_script(init)
    pg = await ctx.new_page()
    pg.on('pageerror', lambda e: ERR.append('PAGEERROR ' + str(e)))
    await pg.goto(BASE, wait_until='domcontentloaded'); await pg.wait_for_selector('#lg-form', timeout=8000)
    await pg.fill('#lg-user', user); await pg.fill('#lg-pass', clave); await pg.click('#lg-form button[type=submit]')
    await pg.wait_for_selector('#tabs .tab', timeout=10000)
    await pg.wait_for_function('S.loaded.clientes && S.loaded.ordenes', timeout=15000)
    try:
        await pg.wait_for_selector('[role=dialog] [data-act=no]', timeout=2500)
        await pg.click('[role=dialog] [data-act=no]'); await pg.wait_for_selector('[role=dialog]', state='detached', timeout=4000)
    except Exception: pass
    b = pg.get_by_text('Entendido, aceptar')
    if await b.count(): await b.click(); await pg.wait_for_timeout(300)
    return pg

async def main():
    hoy = time.strftime('%Y-%m-%d'); cur = time.strftime('%Y-%m')
    st, j = api('POST', '/api/setup', {'codigo': CODE, 'usuario': 'mauro', 'clave': 'claveSegura1', 'nombre': 'Mauro'}); TA = j['token']
    api('POST', '/api/users', {'usuario': 'juan', 'nombre': 'Juan Tecnico', 'role': 'tecnico', 'clave': 'juan1234'}, TA)
    st, ul = api('GET', '/api/users', token=TA); lista = ul['users'] if isinstance(ul, dict) else ul
    juan = next(u for u in lista if u['usuario'] == 'juan')
    st, lg = api('POST', '/api/login', {'usuario': 'juan', 'clave': 'juan1234'}); TJ = lg.get('token')
    api('PATCH', '/api/doc/clientes/' + shard('k1'), {'data': {'items': {'k1': {'nombre': 'Cliente Nuevo', 'estado': 'pendiente', 'tec': 'fibra', 'nodo': 'PON_2_OLT_1', 'equipo': 'TPLGAAAA1111', 'creado': 1, 'mod': 1}}}}, TA)
    api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {'o1': {'tipo': 'instalacion', 'clientId': 'k1', 'estado': 'en_curso', 'prioridad': 'normal', 'fecha': hoy, 'creado': hoy, 'tecnico': juan['id']}}}}, TA)
    async with async_playwright() as p:
        br = await p.chromium.launch(executable_path='/opt/pw-browsers/chromium', args=['--no-sandbox'])
        pg = await entrar(br, 'mauro', 'claveSegura1', FAKE)
        # ---- la tarjeta de «Mi cuenta» ----
        await pg.click('#roleChip'); await pg.wait_for_selector('#ac-avisos h3', timeout=5000)
        t = await pg.inner_text('#ac-avisos')
        check('el administrador ve «Avisos en este celular» con el botón de activar', 'Avisos en este celular' in t and 'Activar avisos' in t and 'ONU' in t, t)
        await pg.click('#ac-avisos [data-av=on]'); await pg.wait_for_selector('#ac-avisos [data-av=prueba]', timeout=8000)
        t = await pg.inner_text('#ac-avisos')
        check('al activarlos pide permiso, queda suscripto y la tarjeta dice «activados»', 'activados' in t and await pg.evaluate('window.__fp.perm') == 'granted' and await pg.evaluate('window.__fp.subs') == 1, t)
        st, k = api('GET', '/api/push/key', token=TA)
        check('el servidor tiene registrado el celular', k.get('mios') == 1, k)
        await pg.click('#ac-avisos [data-av=prueba]')
        for _ in range(40):
            if RECIBIDOS: break
            await pg.wait_for_timeout(150)
        check('«aviso de prueba» sale hacia la dirección del celular, firmado y cifrado', len(RECIBIDOS) == 1 and RECIBIDOS[0]['h'].get('Content-Encoding') == 'aes128gcm' and RECIBIDOS[0]['h'].get('Authorization', '').startswith('vapid t='), RECIBIDOS)
        await pg.wait_for_function("document.querySelector('#ac-avisos [data-av-msg]').textContent.includes('Salió')", timeout=5000)
        check('y la tarjeta avisa que salió', True)
        # ---- el técnico no ve la tarjeta ----
        pj = await entrar(br, 'juan', 'juan1234', FAKE)
        await pj.click('#roleChip'); await pj.wait_for_selector('#ac-form', timeout=5000)
        check('un técnico no ve la tarjeta de avisos (no recibe los de la oficina)', await pj.query_selector('#ac-avisos') is None)
        # ---- el aviso con la app abierta: sale en pantalla y no hace falta mirar la campanita ----
        await pg.evaluate('closeModal()')
        antes = len(RECIBIDOS)
        st, r = api('PATCH', '/api/doc/ordenes/' + cur, {'data': {'items': {'o1': {'etpOnu': int(time.time() * 1000)}}}}, TJ)
        check('el técnico avisa que la ONU está conectada', st == 200, r)
        await pg.wait_for_function("[...document.querySelectorAll('#toastRoot .toast')].some(t => t.textContent.includes('ONU conectada: falta levantarla'))", timeout=8000)
        tx = await pg.inner_text('#toastRoot')
        check('el administrador lo ve en pantalla con el cliente y la serie', 'Cliente Nuevo' in tx and 'TPLGAAAA1111' in tx and 'avisó Juan Tecnico' in tx, tx)
        for _ in range(40):
            if len(RECIBIDOS) > antes: break
            await pg.wait_for_timeout(150)
        check('y además sale un push al celular (el service worker lo muestra si la app no está a la vista)', len(RECIBIDOS) == antes + 1, len(RECIBIDOS) - antes)
        # ---- desactivar ----
        await pg.click('#roleChip'); await pg.wait_for_selector('#ac-avisos [data-av=off]')
        await pg.click('#ac-avisos [data-av=off]'); await pg.wait_for_selector('#ac-avisos [data-av=on]', timeout=8000)
        st, k = api('GET', '/api/push/key', token=TA)
        check('al desactivarlos el servidor se olvida del celular', k.get('mios') == 0 and await pg.evaluate('window.__fp.sub') is None, k)
        # ---- permiso bloqueado ----
        await pg.evaluate('window.__fp.perm = "denied"; closeModal()')
        await pg.click('#roleChip'); await pg.wait_for_selector('#ac-avisos h3')
        t = await pg.inner_text('#ac-avisos')
        check('con el permiso bloqueado dice cómo desbloquearlo y no ofrece activar', 'bloqueados' in t and await pg.query_selector('#ac-avisos [data-av=on]') is None, t)
        await pg.context.close(); await pj.context.close()
        # ---- la app instalada (APK) ----
        pa = await entrar(br, 'mauro', 'claveSegura1', APK)
        await pa.click('#roleChip'); await pa.wait_for_selector('#ac-avisos h3', timeout=5000)
        t = await pa.inner_text('#ac-avisos')
        check('en la app instalada (APK) explica que no recibe avisos y manda a Chrome', 'APK' in t and 'Chrome' in t and await pa.query_selector('#ac-avisos [data-av]') is None, t)
        await pa.context.close()
        # ---- el APK nuevo: servicio propio de avisos ----
        pn = await entrar(br, 'mauro', 'claveSegura1', APK_NUEVO)
        await pn.wait_for_function('window.__apk.calls.some(c => c[0] === "start")', timeout=8000)
        calls = await pn.evaluate('window.__apk.calls')
        tok = await pn.evaluate('NET.token')
        check('al entrar, la página le pasa la sesión al servicio de la app', any(c[0] == 'start' and c[1] == tok and len(tok) > 20 for c in calls), calls)
        await pn.click('#roleChip'); await pn.wait_for_selector('#ac-avisos h3', timeout=5000)
        t = await pn.inner_text('#ac-avisos')
        check('la tarjeta dice que están activados, cuándo fue la última consulta y no manda a Chrome', 'activados' in t and 'hace 1 min' in t and 'Chrome' not in t, t)
        check('ofrece probar y apagar', await pn.query_selector('#ac-avisos [data-av=prueba]') is not None and await pn.query_selector('#ac-avisos [data-av=off]') is not None)
        check('con la batería sin restricción no muestra el pedido', await pn.query_selector('#ac-avisos [data-av=bateria]') is None, t)
        await pn.click('#ac-avisos [data-av=prueba]'); await pn.wait_for_function('window.__apk.calls.some(c => c[0] === "ahora")', timeout=8000)
        st, r = api('GET', '/api/avisos/pendientes?desde=0', token=TA)
        check('«aviso de prueba»: se anota en el servidor y el servicio de la app pregunta ya mismo', any(a.get('t') == 'Avisos activados' and a.get('f') == 1 for a in r.get('avisos', [])), r)
        await pn.click('#ac-avisos [data-av=off]'); await pn.wait_for_selector('#ac-avisos [data-av=on]', timeout=5000)
        calls = await pn.evaluate('window.__apk.calls')
        check('apagarlos para el servicio de la app y lo recuerda', calls[-1][0] == 'stop' and await pn.evaluate("localStorage.getItem('yr_av_apk')") == '0', calls)
        t = await pn.inner_text('#ac-avisos')
        check('y la tarjeta ofrece volver a activarlos', 'apagados' in t, t)
        await pn.click('#ac-avisos [data-av=on]'); await pn.wait_for_function('window.__apk.calls.filter(c => c[0] === "start").length >= 2', timeout=8000)
        check('al volver a activarlos, el servicio recibe la sesión de nuevo', await pn.evaluate("localStorage.getItem('yr_av_apk')") == '1')
        # estados con problemas
        await pn.evaluate('window.__apk.est.notif = false; window.__apk.est.bateria = false; closeModal()')
        await pn.click('#roleChip'); await pn.wait_for_selector('#ac-avisos h3', timeout=5000)
        t = await pn.inner_text('#ac-avisos')
        check('si Android bloqueó las notificaciones, lo dice y ofrece abrir los ajustes', 'bloqueadas' in t and await pn.query_selector('#ac-avisos [data-av=ajustes]') is not None, t)
        check('si la app tiene restricción de batería, lo dice y ofrece dejarla libre', 'batería' in t and await pn.query_selector('#ac-avisos [data-av=bateria]') is not None, t)
        await pn.click('#ac-avisos [data-av=bateria]'); await pn.click('#ac-avisos [data-av=ajustes]')
        calls = await pn.evaluate('window.__apk.calls')
        check('esos botones abren las pantallas de Android', ['bateria'] in calls and ['ajustes'] in calls, calls)
        await pn.evaluate('window.__apk.est.notif = true; window.__apk.est.corre = false; closeModal()')
        await pn.click('#roleChip'); await pn.wait_for_selector('#ac-avisos h3', timeout=5000)
        t = await pn.inner_text('#ac-avisos')
        check('si el servicio no está andando, lo dice y ofrece ponerlo en marcha', 'no está andando' in t, t)
        # cerrar sesión
        await pn.evaluate('window.__apk.calls.length = 0; closeModal()')
        await pn.evaluate('NET.logout()')
        await pn.wait_for_timeout(500)
        check('al cerrar sesión la app deja de avisar', ['stop'] in await pn.evaluate('window.__apk.calls'), await pn.evaluate('window.__apk.calls'))
        await pn.context.close()
        # el técnico en el APK nuevo no arranca el servicio (no recibe avisos de la oficina)
        pt = await entrar(br, 'juan', 'juan1234', APK_NUEVO)
        await pt.wait_for_timeout(1500)
        callsj = await pt.evaluate('window.__apk.calls')
        check('un técnico no arranca el servicio de avisos de la oficina (lo detiene si estaba)', not any(c[0] == 'start' for c in callsj) and any(c[0] == 'stop' for c in callsj), callsj)
        await pt.context.close()
        # ---- el service worker tiene los manejadores ----
        pw = await entrar(br, 'mauro', 'claveSegura1')
        sw = await pw.evaluate("fetch('sw.js', {cache:'reload'}).then(r => r.text())")
        check('el service worker muestra el aviso y al tocarlo abre la app', "addEventListener('push'" in sw and "addEventListener('notificationclick'" in sw and 'showNotification' in sw and 'openWindow' in sw)
        await br.close()
    check('sin errores de la página', not ERR, ERR)
    srv.shutdown()
    print(f"\n{sum(res)} ok, {len(res) - sum(res)} con fallas"); raise SystemExit(0 if all(res) else 1)
asyncio.run(main())
