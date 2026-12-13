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
# la lista de IP: se guarda, se reutiliza y sirve si la app no contesta
check('lista: queda guardada para no pedirla cada minuto', M.json_de(M.ARCH_LISTA, {}).get('c') == [list(x) for x in LISTA])
M.http = lambda *a, **k: (_ for _ in ()).throw(RuntimeError('sin conexión'))
g = M.json_de(M.ARCH_LISTA, {}); g['t'] = time.time() - 7200; M.guardar(M.ARCH_LISTA, g)
check('lista: si la app no contesta se sigue con la última (hasta 24 horas)', len(M.lista_ip(time.time())) == 40)
g['t'] = time.time() - 90000; M.guardar(M.ARCH_LISTA, g)
check('lista: pasadas 24 horas sin poder pedirla no se mide con una lista vieja', M.lista_ip(time.time()) == [])
# ping: solo IPv4 válidas (nada de pasar texto raro al programa ping)
check('ping: rechaza lo que no es una IPv4', not M.ping('1.2.3.4; reboot') and not M.ping('') and not M.ping('host.local'))
print('%d ok, %d con fallas' % (ok, fallas)); sys.exit(1 if fallas else 0)
