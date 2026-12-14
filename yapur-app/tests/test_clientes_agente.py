# -*- coding: utf-8 -*-
"""Prueba del monitor de clientes (herramientas-red/monitor_clientes.py) sin red ni secretos: decide cuándo un cliente «cayó» o «volvió»,
no da por caído al que nunca contestó, no anota nada si la falla es de la propia medición y reintenta si la app no recibió el aviso."""
import os, sys, tempfile, time
AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(AQUI, '..', 'herramientas-red'))
import monitor_clientes as M

ok = fallas = 0
def check(nombre, cond):
    global ok, fallas
    if cond: ok += 1; print('ok   ' + nombre)
    else: fallas += 1; print('FALLA ' + nombre)

# ---- decidir: una ronda por vez ----
L = [['a', '10.0.0.1'], ['b', '10.0.0.2'], ['n', '10.0.0.3']]   # n = nunca contesta
def ronda(est, resp, t): return M.decidir(est, L, resp, t)
vivo = {'10.0.0.1': True, '10.0.0.2': True, '10.0.0.3': False}
cam, est = ronda({}, vivo, 1000)
check('la primera vuelta avisa en línea a los que contestan y a nadie más', sorted(cam) == [['a', 1], ['b', 1]])
for x in cam: est[x[0]]['rep'] = 1
cam, est = ronda(est, vivo, 2000)
check('si nada cambió no se avisa nada', cam == [])
b_cae = {'10.0.0.1': True, '10.0.0.2': False, '10.0.0.3': False}
cam, est = ronda(est, b_cae, 3000); check('1 ronda sin respuesta no alcanza', cam == [])
cam, est = ronda(est, b_cae, 4000); check('2 rondas sin respuesta tampoco', cam == [])
cam, est = ronda(est, b_cae, 5000)
check('a la 3.ª ronda cae, con la hora de la PRIMERA que faltó', cam == [['b', 0, 3000]])
for x in cam: est[x[0]]['rep'] = 0
cam, est = ronda(est, b_cae, 6000); check('seguir caído no se avisa de nuevo', cam == [])
check('el que nunca contestó no figura caído por más rondas que pasen', all(x[0] != 'n' for x in cam) and est['n']['f'] >= 3 and est['n']['rep'] is None)
cam, est = ronda(est, vivo, 7000); check('cuando vuelve se avisa', cam == [['b', 1]])
for x in cam: est[x[0]]['rep'] = 1
b_corta = dict(vivo, **{'10.0.0.2': False})
cam, est = ronda(est, b_corta, 8000); cam2, est = ronda(est, b_corta, 9000); cam3, est = ronda(est, vivo, 10000)
check('una pérdida de 2 minutos no es caída', cam == [] and cam2 == [] and cam3 == [] and est['b']['f'] == 0)
tres = {'10.0.0.1': False, '10.0.0.2': True, '10.0.0.3': True}
cam1, est = ronda(est, tres, 11000); cam2, est = ronda(est, tres, 12000); cam3, est = ronda(est, tres, 13000)
check('el que nunca había contestado y por fin contesta se avisa en línea', cam1 == [['n', 1]] and cam2 == [['n', 1]])   # se repite mientras no se confirme el aviso (rep)
for x in cam1: est[x[0]]['rep'] = 1
check('el otro cliente sí cae a la 3.ª ronda, con la hora de la primera que faltó', [x for x in cam3 if x[0] == 'a'] == [['a', 0, 11000]])

# ---- cuidado del cupo: un cliente que parpadea no se avisa sin parar ----
HORA = 3600e3
def con_ch(est, id_, ch): e = {k: dict(v) for k, v in est.items()}; e[id_] = dict(e.get(id_) or {'f': 0, 't0': None, 'vio': True, 'rep': 1}); e[id_]['ch'] = ch; return e
base = {'a': {'f': 0, 't0': None, 'vio': True, 'rep': 1}, 'b': {'f': 0, 't0': None, 'vio': True, 'rep': 1}, 'n': {'f': 0, 't0': None, 'vio': True, 'rep': 1}}
ahora = 10 * HORA
cae_a = {'10.0.0.1': False, '10.0.0.2': True, '10.0.0.3': True}
e = con_ch(base, 'a', [ahora - 50 * 60e3, ahora - 40 * 60e3, ahora - 30 * 60e3, ahora - 5 * 60e3]); e['a']['f'] = 2; e['a']['t0'] = ahora - 120e3
cam, _ = M.decidir(e, L, cae_a, ahora)
check('parpadeo: 4 avisos en una hora y el último hace 5 minutos: no se vuelve a avisar', cam == [])
cam, _ = M.decidir(e, L, cae_a, ahora + 11 * 60e3)
check('parpadeo: pasados 15 minutos del último aviso sí se avisa (con la hora de la primera que faltó)', cam == [['a', 0, ahora - 120e3]])
e = con_ch(base, 'a', [ahora - 50 * 60e3, ahora - 40 * 60e3, ahora - 30 * 60e3]); e['a']['f'] = 2; e['a']['t0'] = ahora - 120e3
cam, _ = M.decidir(e, L, cae_a, ahora)
check('parpadeo: con solo 3 avisos en la hora se sigue avisando normal', cam == [['a', 0, ahora - 120e3]])
e = con_ch(base, 'a', [ahora - 3 * HORA, ahora - 2.5 * HORA, ahora - 2 * HORA, ahora - 1.5 * HORA]); e['a']['f'] = 2; e['a']['t0'] = ahora - 120e3
cam, nuevo = M.decidir(e, L, cae_a, ahora)
check('parpadeo: los avisos de hace más de una hora no cuentan (y se olvidan)', cam == [['a', 0, ahora - 120e3]] and nuevo['a']['ch'] == [])

# ---- main: archivos, avisos y la protección contra fallas propias ----
tmp = tempfile.mkdtemp()
M.ARCH_LISTA = os.path.join(tmp, 'lista.json'); M.ARCH_ESTADO = os.path.join(tmp, 'estado.json'); M.AQUI = tmp
enviados, falla_app, tabla = [], [False], {}
def http_falso(metodo, ruta, cuerpo=None):
    if ruta == '/ips': return {'c': [[i, ip] for i, ip in LISTA]}
    if falla_app[0]: raise RuntimeError('sin conexión')
    enviados.append(cuerpo['c']); return {'ok': True}
M.http = http_falso
M.medir = lambda lista: {ip: tabla.get(ip, True) for _, ip in lista}
def corre():
    enviados.clear(); M.main()
LISTA = [['c%02d' % i, '10.1.0.%d' % i] for i in range(40)]
corre()
check('main: la primera ronda manda a los 40 en línea', len(enviados) == 1 and len(enviados[0]) == 40 and all(x[1] == 1 for x in enviados[0]))
corre()
check('main: sin cambios no manda nada (el latido ya se mandó con el aviso)', enviados == [])
est = M.json_de(M.ARCH_ESTADO, {}); est['hb'] = time.time() - 400; M.guardar(M.ARCH_ESTADO, est)
corre()
check('main: pasados 5 minutos manda el latido «sigo midiendo» sin cambios', enviados == [[]])
for i in range(30): tabla['10.1.0.%d' % i] = False
for _ in range(4): corre()
check('main: si no contesta el 60 % a la vez no se anota ninguna caída (falla de la medición)', enviados == [])
est = M.json_de(M.ARCH_ESTADO, {})
check('main: y en esa ronda no se cuentan fallas', all(v['f'] == 0 for v in est['c'].values()))
tabla.clear(); tabla['10.1.0.5'] = False
corre(); corre(); falla_app[0] = True; corre()
est = M.json_de(M.ARCH_ESTADO, {})
check('main: si la app no recibe el aviso de caída, no se da por avisado', est['c']['c05']['rep'] == 1)
falla_app[0] = False; corre()
check('main: y se reintenta en la ronda siguiente', len(enviados) == 1 and enviados[0][0][0] == 'c05' and enviados[0][0][1] == 0)
corre(); check('main: avisado, no se repite', enviados == [])
tabla.clear(); corre()
check('main: vuelve y se avisa', enviados == [[['c05', 1]]])
# la app pide esperar (429): se guardan los cambios, se espera 10 minutos y se reintenta
import urllib.error
llamadas = []
def http_429(metodo, ruta, cuerpo=None):
    if ruta == '/ips': return {'c': [[i, ip] for i, ip in LISTA]}
    llamadas.append(cuerpo['c']); raise urllib.error.HTTPError('http://x', 429, 'cupo', {}, None)
M.http = http_429
tabla.clear(); tabla['10.1.0.7'] = False
corre(); corre(); llamadas.clear(); corre()   # 3.ª ronda sin respuesta: debería avisar y la app contesta 429
est = M.json_de(M.ARCH_ESTADO, {})
check('429: no se da por avisado y queda anotada la pausa de unos 10 minutos', len(llamadas) == 1 and est['c']['c07']['rep'] == 1 and 500 < est['pausa'] - time.time() <= 600)
llamadas.clear(); corre(); corre()
check('429: durante la pausa no se vuelve a llamar a la app (ni siquiera el latido)', llamadas == [])
est = M.json_de(M.ARCH_ESTADO, {}); est['pausa'] = time.time() - 1; M.guardar(M.ARCH_ESTADO, est)
M.http = http_falso; falla_app[0] = False; corre()
check('429: pasada la pausa se reintenta y el cambio llega (no se perdió)', enviados == [[['c07', 0, enviados[0][0][2]]]] and M.json_de(M.ARCH_ESTADO, {})['c']['c07']['rep'] == 0)
tabla.clear(); corre(); M.http = http_falso
# la lista de IP: se guarda, se reutiliza y sirve si la app no contesta
check('lista: queda guardada para no pedirla cada minuto', M.json_de(M.ARCH_LISTA, {}).get('c') == [list(x) for x in LISTA])
M.http = lambda *a, **k: (_ for _ in ()).throw(RuntimeError('sin conexión'))
g = M.json_de(M.ARCH_LISTA, {}); g['t'] = time.time() - 7200; M.guardar(M.ARCH_LISTA, g)
check('lista: si la app no contesta se sigue con la última (hasta 24 horas)', len(M.lista_ip(time.time())) == 40)
g['t'] = time.time() - 90000; M.guardar(M.ARCH_LISTA, g)
check('lista: pasadas 24 horas sin poder pedirla no se mide con una lista vieja', M.lista_ip(time.time()) == [])
# ping: solo IPv4 válidas (nada de pasar texto raro al programa ping)
check('ping: rechaza lo que no es una IPv4', not M.ping('1.2.3.4; reboot') and not M.ping('') and not M.ping('host.local'))
# la protección contra fallas propias mira solo a los que ya respondían (muchos routers tienen el ping apagado y no deben acercarla al límite)
LISTA = [['p%03d' % i, '10.2.0.%d' % i] for i in range(100)]   # 100 clientes: los primeros 60 nunca contestan ping, los últimos 40 sí
tabla.clear()
for i in range(60): tabla['10.2.0.%d' % i] = False
M.http = http_falso; falla_app[0] = False
os.remove(M.ARCH_ESTADO); os.remove(M.ARCH_LISTA)
corre()
check('guarda: los 40 que contestan quedan en línea y los 60 que nunca contestan no figuran', len(enviados) == 1 and len(enviados[0]) == 40 and all(x[1] == 1 for x in enviados[0]))
for i in range(60, 70): tabla['10.2.0.%d' % i] = False       # 10 de los 40 (25 %) dejan de contestar: 70 de 100 sin respuesta en total
corre(); corre(); corre()
check('guarda: 10 clientes que respondían caen y SE AVISAN aunque en total no contesten 70 de 100', len(enviados) == 1 and sorted(x[0] for x in enviados[0]) == ['p%03d' % i for i in range(60, 70)] and all(x[1] == 0 for x in enviados[0]))
for i in range(70, 95): tabla['10.2.0.%d' % i] = False       # ahora 35 de los 40 que respondían (87 %) fallan a la vez
corre(); corre(); corre(); corre()
check('guarda: si fallan casi todos los que respondían, a la vez, no se anota nada (falla de la medición)', enviados == [])
tabla.clear(); tabla.update({'10.2.0.%d' % i: False for i in range(60)})
corre()
check('guarda: al normalizarse vuelven los que habían caído', sorted(x[0] for x in enviados[0]) == ['p%03d' % i for i in range(60, 70)] and all(x[1] == 1 for x in enviados[0]))

print('%d ok, %d con fallas' % (ok, fallas)); sys.exit(1 if fallas else 0)
