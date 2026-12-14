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

# ---- clientes que no contestan ping: se miran por el tráfico de su cola en ADMIN02 (lo anota consumo_mikrotik.py) ----
import json
LT = [['t%d' % i, '10.3.0.%d' % i] for i in range(5)]
def act_de(min_por_ip, t=None, desde_min=3 * 24 * 60):
    t = time.time() if t is None else t
    return {'t': t, 't0': t - desde_min * 60, 'a': {ip: t - m * 60 for ip, m in min_por_ip.items()}}
est0 = {i: {'f': 9, 't0': 1, 'vio': False, 'rep': None} for i, _ in LT}
cam = M.decidir_trafico({k: dict(v) for k, v in est0.items()}, LT, act_de({'10.3.0.0': 2, '10.3.0.1': 90, '10.3.0.2': 30, '10.3.0.4': 10}), time.time())
check('tráfico: con tráfico reciente = con tráfico; hace 90 min = sin tráfico (desde la última vez); 30 min no cambia nada; sin cola no figura',
      sorted(x[0] for x in cam) == ['t0', 't1', 't4'] and [x for x in cam if x[0] == 't0'] == [['t0', 1, None, 1]] and [x for x in cam if x[0] == 't1'][0][1] == 0 and len([x for x in cam if x[0] == 't1'][0]) == 4
      and abs([x for x in cam if x[0] == 't1'][0][2] - (time.time() - 90 * 60) * 1000) < 5000)
e = {k: dict(v) for k, v in est0.items()}; e['t0']['tr'] = 1; e['t1']['tr'] = 1
cam = M.decidir_trafico(e, LT, act_de({'10.3.0.1': 5}), time.time())
check('tráfico: el que figuraba con tráfico y ya no manda nada (sin registro) pasa a «sin tráfico»; el que sigue mandando, no', [x[:2] for x in cam if x[0] in ('t0', 't1')] == [['t0', 0]] and cam[0][3] == 1)
e = {k: dict(v) for k, v in est0.items()}; e['t0']['tr'] = 1
cam = M.decidir_trafico(e, LT, act_de({}, desde_min=10), time.time())
check('tráfico: mientras se lleva menos de 45 minutos anotando no se da a nadie por «sin tráfico» (falta de datos)', cam == [])
check('tráfico: si el programa de consumo no escribió hace más de 20 minutos no se decide nada', M.decidir_trafico({k: dict(v) for k, v in est0.items()}, LT, act_de({'10.3.0.0': 2}, time.time() - 30 * 60), time.time()) == [])
check('tráfico: sin archivo de tráfico no se decide nada', M.decidir_trafico({k: dict(v) for k, v in est0.items()}, LT, {}, time.time()) == [])
e = {k: dict(v) for k, v in est0.items()}; e['t0']['vio'] = True; e['t0']['tr'] = 1
cam = M.decidir_trafico(e, LT, act_de({'10.3.0.0': 90}), time.time())
check('tráfico: el que ya contesta ping se mide por ping (no se avisa por tráfico y se limpia su estado)', cam == [] and e['t0']['tr'] is None)
e = {k: dict(v) for k, v in est0.items()}; e['t0']['ch'] = [time.time() * 1000 - 600e3 * i for i in range(1, 5)]
check('tráfico: un cliente que parpadea no se avisa sin parar', M.decidir_trafico(e, LT, act_de({'10.3.0.0': 2}), time.time()) == [])
# main completo: nadie contesta ping
for f in (M.ARCH_LISTA, M.ARCH_ESTADO):
    if os.path.exists(f): os.remove(f)
M.ARCH_ACT = os.path.join(tmp, 'act.json')
LISTA = LT; tabla.clear(); tabla.update({ip: False for _, ip in LT}); M.http = http_falso; falla_app[0] = False
json.dump(act_de({'10.3.0.0': 2, '10.3.0.1': 90, '10.3.0.2': 30, '10.3.0.4': 10}), open(M.ARCH_ACT, 'w'))
corre()
check('tráfico/main: se avisan los de tráfico con el cuarto dato en 1', len(enviados) == 1 and sorted(x[0] for x in enviados[0]) == ['t0', 't1', 't4'] and all(len(x) == 4 and x[3] == 1 for x in enviados[0]))
corre()
check('tráfico/main: avisado, no se repite', enviados == [])
json.dump(act_de({'10.3.0.0': 60, '10.3.0.1': 90, '10.3.0.2': 30, '10.3.0.4': 10}), open(M.ARCH_ACT, 'w'))
corre()
check('tráfico/main: cuando a uno se le corta el tráfico (60 min) se avisa «sin tráfico»', len(enviados) == 1 and len(enviados[0]) == 1 and enviados[0][0][:2] == ['t0', 0] and enviados[0][0][3] == 1)
tabla['10.3.0.1'] = True
corre()
check('tráfico/main: cuando uno empieza a contestar ping se avisa por ping (sin cuarto dato)', [x for x in enviados[0] if x[0] == 't1'] == [['t1', 1]] if enviados else False)
corre()
check('tráfico/main: y de ahí en más no se lo mide por tráfico', enviados == [] or all(x[0] != 't1' for x in enviados[0]))

print('%d ok, %d con fallas' % (ok, fallas)); sys.exit(1 if fallas else 0)
