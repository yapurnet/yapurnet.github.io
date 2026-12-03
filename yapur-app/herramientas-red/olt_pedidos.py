# -*- coding: utf-8 -*-
"""«Leer ahora»: cada pocos segundos le pregunta a la app si algún técnico pidió la potencia de una ONU; si es así, lee solo esa ONU en la OLT
(SNMP, solo lectura) y manda la lectura enseguida. No hace nada más. Usa los mismos archivos que olt_agente.py (olt_comunidad.txt, app_token.txt).
- ONU recién instalada (la app todavía no sabe su puerto porque la lista completa se actualiza cada 12 horas): la busca por su serie
  recorriendo solo la columna de series de la OLT, y manda la lectura con su puerto.
- Si no puede leerla (apagada, sin señal, serie que no está en la OLT, OLT que no contesta) se lo avisa a la app enseguida, para que el técnico
  no espere los 60 segundos."""
import os, sys, re, time, socket, json, urllib.request, urllib.error
from olt_walk import pdu, parse_resp
from olt_agente import serie_de
AQUI = os.path.dirname(os.path.abspath(__file__))
HOST = '192.168.40.2'; PORT = 161; BASE = 'https://yapur.mauroyapur.workers.dev/api/olt/'; CADA = 3
B = '1.3.6.1.4.1.17409.2.8.4.'
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) YapurLector/1.0'
ESPERA = 2          # segundos que se espera cada respuesta de la OLT
BUSCAR_MAX = 25     # segundos como máximo recorriendo las series buscando una ONU nueva
def leer(n): return open(os.path.join(AQUI, n), encoding='utf-8').read().strip()
def log(txt):
    try:
        ruta = os.path.join(AQUI, 'pedidos.log')
        if os.path.exists(ruta) and os.path.getsize(ruta) > 200000: os.remove(ruta)
        with open(ruta, 'a', encoding='utf-8') as f: f.write(txt + '\n')
    except Exception: pass
    try: print(txt, flush=True)
    except Exception: pass
def pedir(tok, ruta, cuerpo=None):
    rq = urllib.request.Request(BASE + ruta, data=None if cuerpo is None else json.dumps(cuerpo).encode(), method='GET' if cuerpo is None else 'POST',
                                headers={'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json', 'User-Agent': UA})
    return json.loads(urllib.request.urlopen(rq, timeout=15).read().decode('utf-8') or '{}')
def idx_de(port):
    pon, oid = [int(x) for x in port.split('/')]
    return 0x01000000 | ((pon + 6) << 8) | oid      # el puerto 1 de la configuración es el 7 de la OLT
def port_de(idx): return '%d/%d' % (((idx >> 8) & 255) - 6, idx & 255)
def get_uno(sock, com, oid, rid, intentos=3):
    """Pide UN valor por su OID exacto. Devuelve la potencia (dBm), False si la OLT contestó pero sin valor (ONU apagada o sin señal) o None si no contestó.
    UDP puede traer una respuesta atrasada de otra pregunta: se la ignora si el OID no es el pedido."""
    for _ in range(intentos):
        try:
            sock.sendto(pdu(0xA0, rid, oid, 1, com), (HOST, PORT))
            for _r in range(4):
                data, _d = sock.recvfrom(65535)
                es, vbs = parse_resp(data)
                if es or not vbs: return False
                o, t, v = vbs[0]
                if o != oid: continue
                return v / 100.0 if (t not in (0x80, 0x81, 0x82) and isinstance(v, int)) else False
        except socket.timeout: pass
    return None
def leer_onu(com, idx, reintentos=3):
    """Potencia de recepción (y de transmisión, si contesta) de una ONU por su índice. Devuelve (rx, tx, motivo): motivo es '' si hay lectura,
    'sin-potencia' si la OLT contestó pero la ONU no da potencia y 'olt' si la OLT no contestó."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(ESPERA)
    try:
        for n in range(reintentos):
            rx = get_uno(s, com, '%s4.1.4.%d.0.0' % (B, idx), 1001 + n)
            if rx is None: return None, None, 'olt'
            if rx is not False and -60 < rx < 30:
                tx = get_uno(s, com, '%s4.1.5.%d.0.0' % (B, idx), 2001 + n, intentos=1)
                return rx, (None if (tx is None or tx is False) else tx), ''
            if n < reintentos - 1: time.sleep(1)       # a veces la primera pregunta a una ONU dormida no trae valor
        return None, None, 'sin-potencia'
    finally: s.close()
def buscar(com, sn='', q=''):
    """Busca una ONU por su serie (completa, o el final que escribió el técnico) recorriendo SOLO la columna de series de la OLT.
    Devuelve [(índice, serie)] con lo que encontró (corta en cuanto hay 2 para no seguir de más). Si la OLT no contesta, lanza un error."""
    raiz = B + '6.1.1.2'; s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(ESPERA)
    cur = raiz; rid = 100; hallas = []; t0 = time.time()
    try:
        while time.time() - t0 < BUSCAR_MAX:
            rid += 1; data = None
            for _ in range(3):
                try: s.sendto(pdu(0xA1, rid, cur, 1, com), (HOST, PORT)); data, _d = s.recvfrom(65535); break
                except socket.timeout: pass
            if data is None: raise RuntimeError('La OLT no respondió al buscar la ONU')
            es, vbs = parse_resp(data)
            if es or not vbs: break
            oid, t, v = vbs[0]
            if t in (0x80, 0x81, 0x82) or not (oid + '.').startswith(raiz + '.') or oid == cur: break
            cur = oid
            try: idx = int(oid[len(raiz) + 1:].split('.')[0])
            except ValueError: continue
            ser = serie_de(v)
            if not ser: continue
            if (sn and (ser == sn or (len(sn) >= 8 and ser.endswith(sn[-8:])))) or (q and ser.endswith(q)):
                hallas.append((idx, ser))
                if sn or len(hallas) > 1: break
            time.sleep(0.005)
    finally: s.close()
    return hallas
def avisar_fallo(tok, k, motivo):
    try: pedir(tok, 'ingest', {'fallo': [{'k': k, 'motivo': motivo}]})
    except Exception as e: log(time.strftime('%d/%m %H:%M:%S') + ' No pude avisar la falla a la app: %s' % e)
def atender(com, tok, x):
    sn = str(x.get('sn') or '').upper(); q = str(x.get('q') or '').upper(); port = str(x.get('port') or ''); k = str(x.get('k') or sn or ('Q' + q))
    if not sn and not q: return
    t0 = time.time(); nombre = sn or ('…' + q)
    if not re.match(r'^\d+/\d+$', port):     # ONU nueva: la OLT sabe su puerto pero la app todavía no (la lista completa se actualiza cada 12 horas)
        hallas = buscar(com, sn, q)
        if not hallas:
            log(time.strftime('%d/%m %H:%M:%S') + ' %s: la serie no está en la OLT' % nombre); avisar_fallo(tok, k, 'no-esta'); return
        if len(hallas) > 1:
            log(time.strftime('%d/%m %H:%M:%S') + ' %s: hay más de una ONU con ese final' % nombre); avisar_fallo(tok, k, 'ambigua'); return
        idx, sn = hallas[0]; port = port_de(idx)
    else: idx = idx_de(port)
    rx, tx, motivo = leer_onu(com, idx)
    if motivo:
        log(time.strftime('%d/%m %H:%M:%S') + ' %s (%s): %s' % (nombre, port, 'la OLT no contestó' if motivo == 'olt' else 'la OLT no devolvió potencia (ONU apagada o sin señal)'))
        avisar_fallo(tok, k, motivo); return
    pedir(tok, 'ingest', {'lect': [{'sn': sn, 'rx': rx, 'tx': tx, 'est': 'online', 'port': port}]})
    log(time.strftime('%d/%m %H:%M:%S') + ' %s (%s): %s dBm (%.1f s)' % (sn, port, rx, time.time() - t0))
def ciclo(com, tok):
    p = pedir(tok, 'pedidos').get('p') or []
    for x in p[:20]:
        try: atender(com, tok, x)
        except Exception as e:
            log(time.strftime('%d/%m %H:%M:%S') + ' Error con un pedido: %s' % e)
            avisar_fallo(tok, str(x.get('k') or x.get('sn') or ''), 'olt')
if __name__ == '__main__':
    err_ant = ''
    while True:
        try:
            ciclo(leer('olt_comunidad.txt'), leer('app_token.txt')); err_ant = ''
        except Exception as e:
            if str(e) != err_ant: log(time.strftime('%d/%m %H:%M:%S') + ' Error: %s' % e)
            err_ant = str(e)
        time.sleep(CADA)
