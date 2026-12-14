# -*- coding: utf-8 -*-
"""Prueba del programa de consumo (herramientas-red/consumo_mikrotik.py) sin red ni secretos: anota cuándo pasó tráfico por la cola de cada IP
(consumo_actividad.json), que usa monitor_clientes.py para los clientes que no contestan ping."""
import os, sys, tempfile, json
AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(AQUI, '..', 'herramientas-red'))
import consumo_mikrotik as C

ok = fallas = 0
def check(nombre, cond):
    global ok, fallas
    if cond: ok += 1; print('ok   ' + nombre)
    else: fallas += 1; print('FALLA ' + nombre)

tmp = tempfile.mkdtemp(); C.AQUI = tmp
for n in ('mikrotik_comunidad.txt', 'app_token.txt'): open(os.path.join(tmp, n), 'w').write('x')
N = 60
datos = {'i': {str(k): 1000 for k in range(N)}, 'o': {str(k): 500 for k in range(N)}}
def columna(com, col):
    if col == 2: return {str(k): 'q%d' % k for k in range(N)}
    if col == 3: return {str(k): '10.9.0.%d' % k + ('/32' if k == 5 else '') for k in range(N)}
    return datos['i'] if col == 8 else datos['o']
C.columna = columna
C.URLS = []   # no manda nada a la app en esta prueba
def lee(): return json.load(open(os.path.join(tmp, 'consumo_actividad.json')))
C.ciclo()
check('la primera lectura no anota tráfico (todavía no hay con qué comparar) pero deja el archivo', lee()['a'] == {} and lee()['t'] > 0)
# columna 8 = entrada de la cola = BAJADA del cliente (incluye nuestros pings); columna 9 = salida = SUBIDA = lo que manda el cliente
datos['i']['3'] += 900000; datos['i']['4'] += 84 * 3   # bajada fuerte (cola 3) y pings nuestros (cola 4): NO cuentan como tráfico del cliente
datos['o']['5'] += 1200; datos['o']['6'] += 84          # cola 5 (con «/32» en la IP) manda 1200 bytes: cuenta; cola 6 manda un solo paquete de 84: no alcanza
import time; time.sleep(0.05)
C.ciclo()
a = lee()['a']
check('solo cuenta lo que el cliente MANDA y con un mínimo: la bajada (nuestros pings) y un paquete suelto no marcan tráfico', sorted(a) == ['10.9.0.5'] and abs(a['10.9.0.5'] - time.time()) < 30)
check('el archivo dice desde cuándo se anota (para no decidir «sin tráfico» sin datos)', abs(lee()['t0'] - time.time()) < 30)
t5 = a['10.9.0.5']; time.sleep(0.05)
datos['o']['7'] += 5000
C.ciclo()
a = lee()['a']
check('una cola sin tráfico nuevo conserva la hora de su último tráfico; la nueva se suma', a['10.9.0.5'] == t5 and '10.9.0.7' in a and len(a) == 2)
est = json.load(open(os.path.join(tmp, 'consumo_estado.json')))
check('la versión anterior (que contaba también la bajada) se descarta', 'act' not in est and 'act2' in est)
est['act2']['10.9.0.99'] = time.time() - 3 * 86400
est['act'] = {'10.9.0.1': time.time()}
json.dump(est, open(os.path.join(tmp, 'consumo_estado.json'), 'w'))
C.ciclo()
check('lo que no tuvo tráfico en 2 días se olvida (el archivo no crece sin parar) y el dato viejo «act» se borra', '10.9.0.99' not in lee()['a'] and '10.9.0.1' not in lee()['a'] and 'act' not in json.load(open(os.path.join(tmp, 'consumo_estado.json'))))
print('%d ok, %d con fallas' % (ok, fallas)); sys.exit(1 if fallas else 0)
