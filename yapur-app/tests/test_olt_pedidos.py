# -*- coding: utf-8 -*-
"""Prueba de «Leer ahora» del contenedor (herramientas-red/olt_pedidos.py) contra una OLT falsa por UDP y una app falsa, sin red ni secretos.
Casos: ONU con puerto conocido; ONU nueva que la app todavía no conoce (se busca por la serie completa o por su final); final ambiguo;
serie que no está en la OLT; ONU apagada; OLT que no contesta. Cada falla se le avisa a la app enseguida."""
import os, sys, socket, threading, time
AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(AQUI, '..', 'herramientas-red'))
import olt_pedidos as P
from olt_walk import tlv, enc_int, enc_oid, dec, dec_oid
B = P.B
ok = fallas = 0
def check(nombre, cond, extra=''):
    global ok, fallas
    if cond: ok += 1; print('ok   ' + nombre)
    else: fallas += 1; print('FALLA ' + nombre + ('  -> %s' % (extra,) if extra != '' else ''))

def idx_de(pon, oid): return 0x01000000 | ((pon + 6) << 8) | oid          # puerto «pon/oid» de la configuración
SERIES = {}                                                                 # índice -> serie (8 bytes: 4 letras y 4 en hexa)
def agregar(pon, oid, ser): SERIES[idx_de(pon, oid)] = ser
for n in range(1, 61): agregar(1 + n % 8, n, b'TPLG' + bytes([0xB0, 0x94, n, 0x10 + n % 7]))
NUEVA = (3, 77, b'TPLG' + bytes([0xB0, 0xA1, 0xB2, 0xC3]))                 # ONU instalada hoy: la app no la conoce
agregar(*NUEVA)
agregar(4, 90, b'TPLG' + bytes([0x11, 0x22, 0x99, 0x77])); agregar(5, 91, b'TPLG' + bytes([0x33, 0x44, 0x99, 0x77]))   # dos que terminan igual (9977)
APAGADA = idx_de(2, 5)                                                       # la OLT la tiene pero no da potencia
SERIES[APAGADA] = SERIES.get(APAGADA, b'TPLG\xb0\x94\x05\x15')
RX = {i: -2000 - (i % 37) * 10 for i in SERIES if i != APAGADA}              # centi-dBm

class OltFalsa:
    def __init__(self, callada=False):
        self.callada = callada; self.preguntas = 0
        self.s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); self.s.bind(('127.0.0.1', 0)); self.s.settimeout(0.2); self.port = self.s.getsockname()[1]; self.stop = False
        self.filas = {tuple(map(int, (B + '6.1.1.2.%d.0.0' % i).split('.'))): ('s', v) for i, v in SERIES.items()}; self.claves = sorted(self.filas)
        threading.Thread(target=self.correr, daemon=True).start()
    def resp(self, com, rid, oid, v):
        val = tlv(0x81, b'') if v is None else (enc_int(v[1]) if v[0] == 'i' else tlv(4, v[1]))
        return tlv(0x30, enc_int(1) + tlv(4, com) + tlv(0xA2, enc_int(rid) + enc_int(0) + enc_int(0) + tlv(0x30, tlv(0x30, enc_oid(oid) + val))))
    def correr(self):
        while not self.stop:
            try: data, dir_ = self.s.recvfrom(65535)
            except socket.timeout: continue
            self.preguntas += 1
            if self.callada: continue
            _, v, _ = dec(data); _, _, i = dec(v); _, com, i = dec(v, i); tipo, p, _ = dec(v, i)
            _, rid, i = dec(p); _, _, i = dec(p, i); _, _, i = dec(p, i); _, vbs, _ = dec(p, i); _, vb, _ = dec(vbs); _, o, _ = dec(vb)
            rid = int.from_bytes(rid, 'big', signed=True); oid = dec_oid(o)
            if tipo == 0xA1:
                t = tuple(map(int, oid.split('.'))); sig = next((k for k in self.claves if k > t), None)
                if sig is None: self.s.sendto(self.resp(com, rid, oid, None).replace(b'\x81\x00', b'\x82\x00'), dir_)
                else: self.s.sendto(self.resp(com, rid, '.'.join(map(str, sig)), self.filas[sig]), dir_)
            else:
                val = None
                for i_, r in RX.items():
                    if oid == B + '4.1.4.%d.0.0' % i_: val = ('i', r)
                    if oid == B + '4.1.5.%d.0.0' % i_: val = ('i', 300)
                self.s.sendto(self.resp(com, rid, oid, val), dir_)

class App:                                   # la app falsa: anota lo que el lector le manda
    def __init__(self): self.enviados = []
    def pedir(self, tok, ruta, cuerpo=None):
        self.enviados.append((ruta, cuerpo)); return {}
    def lecturas(self): return [c['lect'][0] for r, c in self.enviados if r == 'ingest' and c and c.get('lect')]
    def fallos(self): return [c['fallo'][0] for r, c in self.enviados if r == 'ingest' and c and c.get('fallo')]

_dormir = time.sleep; time.sleep = lambda s: _dormir(min(s, 0.01))          # sin esperas largas en la prueba
P.log = lambda t: None; P.ESPERA = 0.3
def serie_txt(b): return (b[:4].decode() + b[4:].hex()).upper()
def caso(pedido, callada=False):
    olt = OltFalsa(callada); P.HOST = '127.0.0.1'; P.PORT = olt.port; app = App(); P.pedir = app.pedir
    try: P.atender('prueba', 'tok', pedido)
    finally: olt.stop = True
    return app, olt

# 1) puerto conocido: lee y manda sin buscar
idx1 = sorted(SERIES)[3]; sn = serie_txt(SERIES[idx1]); port1 = P.port_de(idx1)
app, olt = caso({'k': sn, 'sn': sn, 'port': port1})
l = app.lecturas()
check('con el puerto conocido manda la potencia leída (con su puerto, sin buscar)', len(l) == 1 and l[0]['sn'] == sn and l[0]['port'] == port1 and l[0]['rx'] == RX[idx1] / 100.0 and l[0]['tx'] == 3.0 and not app.fallos(), (l, app.fallos()))
check('y no recorre las series de la OLT', olt.preguntas <= 4, olt.preguntas)

# 2) ONU nueva por serie completa
snN = serie_txt(NUEVA[2])
app, olt = caso({'k': snN, 'sn': snN, 'port': ''})
l = app.lecturas()
check('ONU nueva (la app no sabe su puerto): la busca por la serie y manda la lectura con el puerto correcto', len(l) == 1 and l[0]['sn'] == snN and l[0]['port'] == '3/77' and l[0]['rx'] == RX[idx_de(3, 77)] / 100.0 and not app.fallos(), (l, app.fallos()))

# 3) ONU nueva por el final de la serie que escribió el técnico
app, olt = caso({'k': 'QA1B2C3', 'sn': '', 'q': 'A1B2C3', 'port': ''})
l = app.lecturas()
check('por el final de la serie: la encuentra y manda la lectura con la serie completa', len(l) == 1 and l[0]['sn'] == snN and l[0]['port'] == '3/77', (l, app.fallos()))

# 4) final ambiguo
app, olt = caso({'k': 'Q9977', 'sn': '', 'q': '9977', 'port': ''})
check('si el final lo tienen dos ONU avisa «ambigua» y no manda ninguna lectura', app.fallos() == [{'k': 'Q9977', 'motivo': 'ambigua'}] and not app.lecturas(), (app.fallos(), app.lecturas()))

# 5) serie que no está
app, olt = caso({'k': 'TPLG00000000', 'sn': 'TPLG00000000', 'port': ''})
check('una serie que no está en la OLT avisa «no-esta»', app.fallos() == [{'k': 'TPLG00000000', 'motivo': 'no-esta'}] and not app.lecturas(), app.fallos())

# 6) ONU apagada
snA = serie_txt(SERIES[APAGADA])
app, olt = caso({'k': snA, 'sn': snA, 'port': '2/5'})
check('ONU apagada o sin señal: avisa «sin-potencia» enseguida (sin lectura)', app.fallos() == [{'k': snA, 'motivo': 'sin-potencia'}] and not app.lecturas(), (app.fallos(), app.lecturas()))

# 7) la OLT no contesta
t0 = time.time(); app, olt = caso({'k': sn, 'sn': sn, 'port': port1}, callada=True)
check('si la OLT no contesta avisa «olt» (y no se cuelga)', app.fallos() == [{'k': sn, 'motivo': 'olt'}] and not app.lecturas() and time.time() - t0 < 8, (app.fallos(), round(time.time() - t0, 1)))

# 8) un pedido sin serie ni final se ignora; el ciclo completo atiende varios y no se corta si uno falla
app = App(); app.pedir = lambda tok, ruta, cuerpo=None, _a=app: (_a.enviados.append((ruta, cuerpo)), {'p': [{'k': snN, 'sn': snN, 'port': ''}, {'k': 'x', 'sn': '', 'q': '', 'port': ''}, {'k': 'TPLG00000000', 'sn': 'TPLG00000000', 'port': ''}]} if ruta == 'pedidos' else {})[1]
olt = OltFalsa(); P.HOST = '127.0.0.1'; P.PORT = olt.port; P.pedir = app.pedir
P.ciclo('prueba', 'tok'); olt.stop = True
check('el ciclo atiende todos los pedidos de la tanda (uno lee, uno no está, uno vacío se ignora)', len(app.lecturas()) == 1 and app.fallos() == [{'k': 'TPLG00000000', 'motivo': 'no-esta'}], (app.lecturas(), app.fallos()))

print('\n%d ok, %d con fallas' % (ok, fallas)); sys.exit(1 if fallas else 0)
