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
datos['i']['3'] += 5000; datos['o']['5'] += 10    # la cola 3 y la cola 5 (con «/32» en la IP) mueven tráfico; las demás no
import time; time.sleep(0.05)
C.ciclo()
a = lee()['a']
check('las colas que movieron tráfico quedan anotadas con su hora (y la IP sin «/32»)', sorted(a) == ['10.9.0.3', '10.9.0.5'] and all(abs(v - time.time()) < 30 for v in a.values()))
t3 = a['10.9.0.3']; time.sleep(0.05)
datos['i']['7'] += 100
C.ciclo()
a = lee()['a']
check('una cola sin tráfico nuevo conserva la hora de su último tráfico; la nueva se suma', a['10.9.0.3'] == t3 and '10.9.0.7' in a and len(a) == 3)
est = json.load(open(os.path.join(tmp, 'consumo_estado.json')))
est['act']['10.9.0.99'] = time.time() - 3 * 86400
json.dump(est, open(os.path.join(tmp, 'consumo_estado.json'), 'w'))
C.ciclo()
check('lo que no tuvo tráfico en 2 días se olvida (el archivo no crece sin parar)', '10.9.0.99' not in lee()['a'])
print('%d ok, %d con fallas' % (ok, fallas)); sys.exit(1 if fallas else 0)
