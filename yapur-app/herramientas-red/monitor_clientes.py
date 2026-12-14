# -*- coding: utf-8 -*-
"""Monitor de clientes de YAPUR.NET: le hace ping a la IP de cada cliente y avisa a la app solo cuando uno CAE o VUELVE (así se gastan pocas escrituras del plan gratis de Cloudflare).
Se ejecuta cada minuto (lo programa un temporizador del contenedor). No cambia nada en ningún equipo: solo hace ping.
Usa el mismo app_token.txt que los demás programas. La lista de clientes e IP se la pide a la app (una vez por hora).
Reglas (para no dar falsas caídas):
  - un cliente se da por caído después de 3 rondas seguidas (3 minutos) sin ninguna respuesta, con la hora de la primera que faltó;
  - solo se anota como caído si antes ya había contestado alguna vez (un equipo que nunca responde ping, o al que no se llega desde acá, no figura como caído);
  - si no contesta el 60 % o más de los clientes QUE YA RESPONDÍAN a la vez, se toma como un problema de esta medición (no de los clientes) y esa ronda no se anota.
Clientes que NUNCA contestaron ping (router con el ping apagado): se mira el tráfico de su cola en ADMIN02, que anota consumo_mikrotik.py en consumo_actividad.json cada 5 minutos.
  Tráfico = lo que el CLIENTE manda (subida): en los últimos 20 minutos = «con tráfico»; 45 minutos sin tráfico = «sin tráfico» (no es una caída confirmada). La bajada no cuenta: nuestros pings pasan por su cola. Si ese archivo tiene más de 20 minutos, no se decide nada por tráfico.
Cuidado del cupo gratis de Cloudflare (límite de escrituras por día):
  - a la app solo viajan los CAMBIOS (cayó / volvió) y un latido cada 5 minutos, nunca un aviso por ping;
  - un cliente que cambia de estado 4 veces o más en una hora («parpadea») no se vuelve a avisar hasta 15 minutos después de su último aviso;
  - si la app contesta que está cerca del cupo (HTTP 429) los cambios quedan guardados acá y se reintenta a los 10 minutos: no se pierde ninguno.
Uso: python3 monitor_clientes.py            (una ronda)
     python3 monitor_clientes.py --probar   (hace los pings y muestra cuántos contestan; no manda nada)"""
import os, re, sys, json, time, subprocess, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor
AQUI = os.path.dirname(os.path.abspath(__file__))
BASE = 'https://yapur.mauroyapur.workers.dev/api/clientes'
FALLAS = 3            # rondas seguidas sin respuesta para dar a un cliente por caído
LISTA_VIDA = 3600     # cada cuántos segundos se vuelve a pedir la lista de IP
PARALELOS = 30        # pings a la vez (la ronda de unos 700 clientes tarda así unos 20 a 30 segundos, sin ráfagas)
FLAP_MAX = 4          # avisos en una hora a partir de los cuales un cliente se considera «parpadeando»
FLAP_ESPERA = 15 * 60e3   # y hasta cuántos ms después de su último aviso no se vuelve a avisar de él
PAUSA = 600           # segundos de espera cuando la app dice que está cerca del cupo (429)
LATIDO = 300          # cada cuántos segundos se avisa «sigo midiendo» aunque no haya cambios
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) YapurClientes/1.0'
ARCH_LISTA = os.path.join(AQUI, 'clientes_lista.json')
ARCH_ESTADO = os.path.join(AQUI, 'clientes_estado.json')
ARCH_ACT = os.path.join(AQUI, 'consumo_actividad.json')   # lo escribe consumo_mikrotik.py cada 5 minutos: {t, a: {ip: última vez que pasó tráfico por su cola}}
TRAFICO_VIVO = 20 * 60    # tráfico en los últimos 20 minutos = «con tráfico»
TRAFICO_SIN = 45 * 60     # 45 minutos sin tráfico = «sin tráfico» (no es una caída confirmada)
ACT_VIDA = 20 * 60        # si consumo_mikrotik.py no escribió en 20 minutos, no se decide nada por tráfico
def leer(n): return open(os.path.join(AQUI, n), encoding='utf-8').read().strip()
def log(txt):
    try:
        ruta = os.path.join(AQUI, 'clientes.log')
        if os.path.exists(ruta) and os.path.getsize(ruta) > 100000: os.remove(ruta)
        with open(ruta, 'a', encoding='utf-8') as f: f.write(time.strftime('%d/%m %H:%M:%S') + ' ' + txt + '\n')
    except Exception: pass
def http(metodo, ruta, cuerpo=None):
    rq = urllib.request.Request(BASE + ruta, data=json.dumps(cuerpo).encode() if cuerpo is not None else None, method=metodo,
                                headers={'Authorization': 'Bearer ' + leer('app_token.txt'), 'Content-Type': 'application/json', 'User-Agent': UA, 'Accept': 'application/json'})
    return json.loads(urllib.request.urlopen(rq, timeout=20).read().decode('utf-8', 'replace') or '{}')
def ping(ip):
    """True si vuelve alguna respuesta. Se manda UN ping; solo si no vuelve se prueba con 2 más antes de darlo por sin respuesta (así el tráfico normal es 1 paquete por cliente por minuto).
    «TTL=» sale en cualquier idioma («host inaccesible» también responde pero no tiene TTL)."""
    if not re.fullmatch(r'(\d{1,3}\.){3}\d{1,3}', ip): return False
    for n in (1, 2):
        cmd = ['ping', '-n', str(n), '-w', '1000', ip] if os.name == 'nt' else ['ping', '-c', str(n), '-W', '1', '-i', '0.3', ip]
        try: out = subprocess.run(cmd, capture_output=True, text=True, timeout=20, errors='replace', creationflags=0x08000000 if os.name == 'nt' else 0).stdout
        except Exception: return False
        if re.search(r'TTL=', out, re.I): return True
    return False
def json_de(ruta, defecto):
    try: return json.load(open(ruta, encoding='utf-8'))
    except Exception: return defecto
def guardar(ruta, dato):
    try:
        with open(ruta + '.tmp', 'w', encoding='utf-8') as f: json.dump(dato, f)
        os.replace(ruta + '.tmp', ruta)
    except Exception as e: log('No se pudo guardar %s: %s' % (os.path.basename(ruta), e))
def lista_ip(ahora):
    """[[id, ip], ...]. Si la app no contesta se sigue con la última lista (hasta 24 horas)."""
    g = json_de(ARCH_LISTA, {})
    if g.get('c') and ahora - g.get('t', 0) < LISTA_VIDA: return g['c']
    try:
        c = [x for x in http('GET', '/ips').get('c', []) if isinstance(x, list) and len(x) == 2]
        guardar(ARCH_LISTA, {'t': ahora, 'c': c}); return c
    except Exception as e:
        log('No se pudo pedir la lista de clientes: %s' % e)
        return g['c'] if g.get('c') and ahora - g.get('t', 0) < 86400 else []
def decidir(est, lista, resp, ahora_ms):
    """Decide qué cambios hay que avisar. est = estado propio por cliente {f: rondas seguidas sin respuesta, t0: hora de la primera, vio: ya contestó alguna vez, rep: lo último que se avisó (1 volvió / 0 cayó / None)};
    resp = {ip: contestó}. Devuelve (cambios, estado nuevo); cambios = [[id, 1], [id, 0, hora de la primera que faltó en ms]]."""
    nuevo, cambios = {}, []
    for id_, ip in lista:
        st = dict(est.get(id_) or {'f': 0, 't0': None, 'vio': False, 'rep': None})
        ch = [t for t in st.get('ch', []) if ahora_ms - t < 3600e3]; st['ch'] = ch
        parpadea = len(ch) >= FLAP_MAX and ahora_ms - max(ch) < FLAP_ESPERA
        if resp.get(ip):
            st.update(f=0, t0=None, vio=True)
            if st['rep'] != 1 and not parpadea: cambios.append([id_, 1])
        else:
            st['f'] += 1
            if st['f'] == 1: st['t0'] = ahora_ms
            if st['f'] >= FALLAS and st['vio'] and st['rep'] != 0 and not parpadea: cambios.append([id_, 0, st['t0']])
        nuevo[id_] = st
    return cambios, nuevo
def decidir_trafico(nuevo, lista, act, ahora):
    """Para los clientes que NUNCA contestaron ping (router con el ping apagado): se mira el tráfico de su cola en ADMIN02. Si hay (últimos 20 min) = con tráfico, si no hubo en 45 min = sin tráfico
    (desde la última vez que pasó). Solo avisa cuando cambia, con el mismo amortiguador de los que parpadean. Cambios = [id, 1|0, hora en ms (solo sin tráfico), 1]; modifica nuevo (estado por cliente)."""
    if not act or not isinstance(act.get('a'), dict) or ahora - act.get('t', 0) > ACT_VIDA: return []
    cambios = []
    t0 = act.get('t0', ahora)
    calentado = ahora - t0 >= TRAFICO_SIN   # hasta que no pasan 45 minutos desde que se empezó a anotar, «no hay tráfico» puede ser solo falta de datos
    for id_, ip in lista:
        st = nuevo.get(id_)
        if st is None: continue
        if st.get('vio'):
            st['tr'] = None   # ya contesta ping: manda el ping
            continue
        ult = act['a'].get(ip)
        if ult is None:
            if st.get('tr') != 1 or not calentado: continue   # nunca se vio tráfico: no se sabe nada; solo se corrige al que figuraba con tráfico
            quiere, desde = 0, t0
        else:
            edad = ahora - ult
            quiere, desde = (1 if edad <= TRAFICO_VIVO else 0 if edad >= TRAFICO_SIN else None), ult
        if quiere is None or quiere == st.get('tr'): continue
        ch = [t for t in st.get('ch', []) if ahora * 1000 - t < 3600e3]
        if len(ch) >= FLAP_MAX and ahora * 1000 - max(ch) < FLAP_ESPERA: continue
        cambios.append([id_, 1, None, 1] if quiere else [id_, 0, int(desde * 1000), 1])
    return cambios
def medir(lista):
    ips = sorted({ip for _, ip in lista})
    with ThreadPoolExecutor(max_workers=PARALELOS) as ex: return dict(zip(ips, ex.map(ping, ips)))
def main():
    ahora = time.time(); lista = lista_ip(ahora)
    if not lista: log('No hay clientes con IP para medir (la app no contestó o ninguno tiene IP).'); return
    resp = medir(lista)
    if '--probar' in sys.argv:
        ok = sum(1 for v in resp.values() if v)
        print('IP distintas: %d · contestan: %d · no contestan: %d' % (len(resp), ok, len(resp) - ok))
        por = {}
        for ip, v in resp.items():
            a = por.setdefault('.'.join(ip.split('.')[:3]) + '.x', [0, 0]); a[0] += 1; a[1] += 1 if v else 0
        print('Por red (los que no contestan pueden tener el ping apagado o no alcanzarse desde acá):')
        for red, (n, c) in sorted(por.items()): print('  %-16s contestan %3d de %3d' % (red, c, n))
        act = json_de(ARCH_ACT, {})
        if isinstance(act.get('a'), dict):
            mudos = [ip for ip, v in resp.items() if not v]
            print('Sin ping: %d · con tráfico en los últimos 20 min: %d · con tráfico alguna vez (2 días): %d · sin ninguna cola o sin tráfico: %d' % (
                len(mudos), sum(1 for ip in mudos if ahora - act['a'].get(ip, 0) <= TRAFICO_VIVO), sum(1 for ip in mudos if ip in act['a']), sum(1 for ip in mudos if ip not in act['a'])))
        else: print('Todavía no hay datos de tráfico (consumo_actividad.json lo escribe el programa de consumo cada 5 minutos).')
        return
    est = json_de(ARCH_ESTADO, {})
    # solo cuentan los que ya habían contestado alguna vez: los que nunca responden ping (muchos routers lo tienen apagado) no deben acercar la ronda al límite
    conocidos = [ip for id_, ip in lista if (est.get('c', {}).get(id_) or {}).get('vio')]
    sin = sum(1 for ip in conocidos if not resp.get(ip))
    if len(conocidos) >= 30 and sin >= 0.6 * len(conocidos):
        log('No contestan %d de %d clientes que respondían, todos a la vez: se toma como una falla de la medición y no se anota nada en esta ronda.' % (sin, len(conocidos))); return
    cambios, nuevo = decidir(est.get('c', {}), lista, resp, int(ahora * 1000))
    cambios += decidir_trafico(nuevo, lista, json_de(ARCH_ACT, {}), ahora)
    hb, pausa = est.get('hb', 0), est.get('pausa', 0)
    if cambios and ahora < pausa: cambios_para_enviar = []   # la app pidió esperar: los cambios quedan guardados y se reintentan
    else: cambios_para_enviar = cambios
    def enviar(c):
        nonlocal hb, pausa
        try: http('POST', '/estado', {'c': c}); hb = ahora; return True
        except urllib.error.HTTPError as e:
            if e.code == 429: pausa = ahora + PAUSA; log('La app está cerca del cupo diario: se espera %d minutos y se reintenta (no se pierde ningún cambio).' % (PAUSA // 60))
            else: log('No se pudo avisar a la app (%d cambios): HTTP %d' % (len(c), e.code))
        except Exception as e: log('No se pudo avisar a la app (%d cambios): %s' % (len(c), e))
        return False
    avisados = []
    for i in range(0, len(cambios_para_enviar), 300):
        trozo = cambios_para_enviar[i:i + 300]
        if not enviar(trozo): break
        avisados += trozo
        for x in trozo:
            nuevo[x[0]]['tr' if len(x) > 3 else 'rep'] = x[1]; nuevo[x[0]]['ch'] = (nuevo[x[0]].get('ch') or [])[-9:] + [int(ahora * 1000)]
    if not cambios and ahora - hb >= LATIDO and ahora >= pausa: enviar([])
    guardar(ARCH_ESTADO, {'c': nuevo, 'hb': hb, 'pausa': pausa})
    if avisados: log('%d cambios: %s' % (len(avisados), ', '.join('%s %s' % (x[0], ('con tráfico' if x[1] else 'sin tráfico') if len(x) > 3 else 'volvió' if x[1] else 'cayó') for x in avisados[:12])))
if __name__ == '__main__':
    try: main()
    except Exception as e: log('Error: %s' % e)
