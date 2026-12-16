'use strict';
/* Señal de las ONU: ingreso con token propio, cruce con clientes por serie/MAC, alerta peor que el umbral, permisos. */
const fs = require('fs'), path = require('path'), os = require('os');
const { start } = require('./harness');
let BASE = '', okN = 0, failN = 0;
const t = (name, cond, extra) => { if (cond) { okN++; console.log('ok   ' + name); } else { failN++; console.log('FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 300) : '')); } };
async function call(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* sin cuerpo */ }
  return { s: r.status, j };
}
(async () => {
  const code = 'TEST-CODE-1234-ABCD', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-olt-'));
  const srv = await start({ code, dir, vars: { DISP_APROBAR: '0' } });
  BASE = srv.base;
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A = r.j.token;
    await call('POST', '/api/users', { usuario: 'cobra', nombre: 'Brenda', role: 'oficina', clave: 'brenda12' }, A);
    const O = (await call('POST', '/api/login', { usuario: 'cobra', clave: 'brenda12' })).j.token;
    r = await call('PATCH', '/api/doc/clientes/c001', { data: { items: {
      a: { id: 'a', nombre: 'Perez Hector', dir: 'San Martin 100', loc: 'Añatuya', estado: 'activo', equipo: 'tplg-1234abcd' },
      b: { id: 'b', nombre: 'Gomez Ana', estado: 'activo', comodato: [{ t: 'ONU', d: 'XC220', s: '2C:3A:E8:11:AA:BB', n: 1, e: 'nuevo', o: '' }] },
      c: { id: 'c', nombre: 'Baja Juan', estado: 'baja', equipo: 'TPLG0000FFFF' } } } }, A);
    t('se cargan clientes de prueba', r.s === 200, r);
    r = await call('POST', '/api/olt/ingest', { lect: [] }, undefined);
    t('sin token no se puede mandar lecturas', r.s === 401, r);
    r = await call('POST', '/api/olt/token', {}, O);
    t('la oficina no genera el token', r.s === 403, r);
    r = await call('POST', '/api/olt/token', {}, A);
    const TK = r.j && r.j.token;
    t('el administrador genera el token', r.s === 200 && /^olt\./.test(TK), r);
    r = await call('POST', '/api/olt/ingest', { lect: [] }, 'olt.malo');
    t('un token incorrecto se rechaza', r.s === 401, r);
    r = await call('POST', '/api/olt/ingest', { lect: [
      { sn: 'TPLG-1234ABCD', rx: -29.4, tx: 2.1, est: 'online', port: '1/3' },
      { mac: '2c3ae811aabb', rx: '-26,8', est: 'online', port: '1/4' },
      { sn: 'TPLG0000FFFF', rx: -31, port: '2/1' },
      { sn: 'ZZZZ99998888', rx: -20, port: '2/2' },
      { sn: 'ZZZZ77776666', rx: -33.5, port: '2/3' },
      { sn: 'x', rx: -50 }, { sn: 'ABCDEF123456', rx: 99 }] }, TK);
    t('el lector manda lecturas', r.s === 200 && r.j.guardadas === 6, r);
    r = await call('GET', '/api/olt', undefined, O);
    const L = r.j && r.j.lista || [];
    t('la oficina ve la señal', r.s === 200 && r.j.umbral === -27 && r.j.total === 6, r);
    t('alerta solo peor que -27 (-29.4, -31 y -33.5; no -26.8 ni -20)', L.length === 3 && L.map(o => o.rx).join() === '-33.5,-31,-29.4', L);
    t('cruza con el cliente por la serie (ignora mayúsculas y guiones)', L.find(o => o.rx === -29.4).cn === 'Perez Hector' && L.find(o => o.rx === -29.4).cd === 'San Martin 100, Añatuya', L);
    t('una ONU sin cliente figura sin nombre', L.find(o => o.rx === -33.5).cn === null, L);
    t('un cliente de baja no se cruza', L.find(o => o.rx === -31).cn === null, L);
    t('cuenta las ONU sin cliente', r.j.sinCliente === 4, r.j.sinCliente);
    r = await call('PUT', '/api/olt/config', { umbral: -25 }, O);
    t('la oficina no cambia el límite', r.s === 403, r);
    r = await call('PUT', '/api/olt/config', { umbral: 5 }, A);
    t('un límite positivo no se acepta', r.s === 400, r);
    r = await call('PUT', '/api/olt/config', { umbral: -25 }, A);
    r = await call('GET', '/api/olt', undefined, O);
    t('con límite -25 también alerta la de -26,8', r.j.malas === 4, r.j);
    r = await call('GET', '/api/olt', undefined, undefined);
    t('sin sesión no se ve', r.s === 401, r);
    /* medida a mano del técnico + datos de la ONU del cliente */
    await call('POST', '/api/users', { usuario: 'tec', nombre: 'Tecnico Uno', role: 'tecnico', clave: 'tecnico12' }, A);
    const T = (await call('POST', '/api/login', { usuario: 'tec', clave: 'tecnico12' })).j.token;
    r = await call('PUT', '/api/olt/mapa', { lista: [{ sn: 'TPLG-1234ABCD', port: '1/3' }, { sn: 'TPLGBBBB2222', port: '2/7' }] }, T);
    t('el técnico no carga el mapa de la OLT', r.s === 403, r);
    r = await call('PUT', '/api/olt/mapa', { lista: [{ sn: 'TPLG-1234ABCD', port: '1/3' }, { sn: 'TPLGBBBB2222', port: '2/7' }, { sn: 'x', port: '9/9' }] }, A);
    t('el administrador carga el mapa serie → puerto/ID', r.s === 200 && r.j.onus === 2, r);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'a' }, T);
    t('el técnico puede pedir «Leer ahora» de una ONU vinculada', r.s === 200 && r.j.port === '1/3' && r.j.sn === 'TPLG1234ABCD', r);
    t('recién arrancado el servidor todavía no se sabe si el lector está en línea (no se lo da por caído)', r.j.lector && r.j.lector.en_linea === null, r.j.lector);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'a' }, T);
    t('pedir dos veces seguidas no duplica el pedido', r.s === 200, r);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'zzz' }, T);
    t('«Leer ahora» de un cliente que no existe da 404', r.s === 404, r);
    r = await call('GET', '/api/olt/pedidos', undefined, undefined);
    t('el programa del contenedor necesita el token para ver los pedidos', r.s === 401, r);
    r = await call('GET', '/api/olt/pedidos', undefined, TK);
    t('con el token ve el pedido con serie y puerto', r.s === 200 && r.j.p.length === 1 && r.j.p[0].sn === 'TPLG1234ABCD' && r.j.p[0].port === '1/3', r);
    r = await call('GET', '/api/olt/pedidos', undefined, TK);
    t('el pedido se entrega una sola vez', r.s === 200 && r.j.p.length === 0, r);
    r = await call('PATCH', '/api/doc/clientes/c001', { data: { items: { d: { id: 'd', nombre: 'Sin Equipo Rosa', estado: 'activo' }, e: { id: 'e', nombre: 'Con Mapa Luis', estado: 'activo', equipo: 'TPLGBBBB2222' }, f: { id: 'f', nombre: 'Vinculada Ana', estado: 'activo' }, g: { nombre: 'Sin Id Propio', estado: 'activo', equipo: 'TPLGBBBB2222' }, h: { nombre: 'Juan Pérez', estado: 'activo', nodo: 'PON_3' }, i: { nombre: 'Ana López', estado: 'activo' }, j: { nombre: 'Ana López (local)', estado: 'activo' } } } }, A);
    r = await call('GET', '/api/olt/cliente/e', undefined, T);
    t('el técnico ve la ONU del cliente con su puerto aunque no haya lectura', r.s === 200 && r.j.port === '2/7' && r.j.rx === null && r.j.sn === 'TPLGBBBB2222', r);
    r = await call('POST', '/api/olt/vincular', { cid: 'f', q: 'ab' }, T);
    t('vincular pide al menos 4 caracteres', r.s === 400, r);
    r = await call('POST', '/api/olt/vincular', { cid: 'f', q: 'ZZZZ9' }, T);
    t('una serie que no está en la OLT da 404', r.s === 404, r);
    r = await call('POST', '/api/olt/vincular', { cid: 'f', q: '1234abcd' }, T);
    t('el técnico vincula la ONU por los últimos caracteres', r.s === 200 && r.j.sn === 'TPLG1234ABCD' && r.j.port === '1/3', r);
    r = await call('GET', '/api/olt/cliente/f', undefined, T);
    t('el cliente vinculado muestra su serie y puerto', r.j.sn === 'TPLG1234ABCD' && r.j.port === '1/3', r.j);
    r = await call('POST', '/api/olt/vincular', { cid: 'f', quitar: true }, T);
    t('se puede quitar un vínculo hecho por error', r.s === 200 && r.j.quitada === true, r);
    r = await call('GET', '/api/olt/cliente/f', undefined, T);
    t('sin vínculo el cliente vuelve a no tener serie', r.j.sn === null, r.j);
    r = await call('POST', '/api/olt/vincular', { cid: 'f', q: '1234abcd' }, T);
    r = await call('GET', '/api/olt/cliente/g', undefined, T);
    t('un cliente cuyo registro no trae el campo id también se resuelve', r.s === 200 && r.j.sn === 'TPLGBBBB2222', r);
    r = await call('POST', '/api/olt/ingest', { lect: [{ sn: 'TPLGAUTO0001', rx: -20, port: '3/9', name: 'Pérez Juan (Kiosco)' }, { sn: 'TPLGAUTO0002', rx: -21, port: '1/1', name: 'Lopez Ana' }, { sn: 'TPLGAUTO0003', rx: -22, port: '1/2', name: 'Nadie Conocido' }] }, TK);
    r = await call('POST', '/api/olt/auto', {}, T);
    t('el técnico no vincula en lote', r.s === 403, r);
    r = await call('POST', '/api/olt/auto', {}, A);
    t('la vinculación automática empieza mostrando qué haría y no cambia nada', r.s === 200 && r.j.aplicado === false && r.j.lista.seguras.some(x => x.k === 'TPLGAUTO0001' && x.cid === 'h'), r.j);
    t('un nombre que coincide con dos clientes no se vincula solo', r.j.lista.dudosas.some(x => x.k === 'TPLGAUTO0002'), r.j.lista.dudosas);
    t('un nombre que no existe queda como dudoso', r.j.lista.dudosas.some(x => x.k === 'TPLGAUTO0003' && /ningún cliente/.test(x.motivo)), r.j.lista.dudosas);
    r = await call('GET', '/api/olt/cliente/h', undefined, T);
    t('antes de aplicar el cliente sigue sin serie', r.j.sn === null, r.j);
    r = await call('GET', '/api/olt', undefined, A);
    t('el administrador ve la lista de ONU sin cliente con su nombre en la OLT', (r.j.sin || []).some(x => x.k === 'TPLGAUTO0003' && x.name === 'Nadie Conocido'), r.j.sin);
    r = await call('GET', '/api/olt', undefined, T);
    t('el técnico no recibe esa lista', r.s === 200 && Array.isArray(r.j.sin) && r.j.sin.length === 0, r.j);
    r = await call('POST', '/api/olt/auto', { aplicar: true }, A);
    r = await call('GET', '/api/olt/cliente/h', undefined, T);
    t('al aplicar el cliente queda con su ONU y su lectura', r.j.sn === 'TPLGAUTO0001' && r.j.rx === -20, r.j);
    r = await call('POST', '/api/olt/medida', { cid: 'e', rx: 'abc' }, T);
    t('una potencia que no es número se rechaza', r.s === 400, r);
    r = await call('POST', '/api/olt/medida', { cid: 'e', rx: 5 }, T);
    t('una potencia positiva se rechaza', r.s === 400, r);
    r = await call('POST', '/api/olt/medida', { cid: 'zzz', rx: -20 }, T);
    t('un cliente inexistente da 404', r.s === 404, r);
    r = await call('POST', '/api/olt/medida', { cid: 'e', rx: '-28,5' }, T);
    t('el técnico carga una medida a mano y avisa que es mala señal', r.s === 200 && r.j.rx === -28.5 && r.j.mala === true, r);
    r = await call('GET', '/api/olt/cliente/e', undefined, T);
    t('la medida queda guardada con quién la cargó', r.j.rx === -28.5 && r.j.manual === true && r.j.por === 'Tecnico Uno' && r.j.port === '2/7', r.j);
    r = await call('POST', '/api/olt/medida', { cid: 'd', rx: -31 }, T);
    t('un cliente sin serie también guarda su medida', r.s === 200 && r.j.mala === true, r);
    r = await call('GET', '/api/olt/cliente/d', undefined, T);
    t('...y se la ve de nuevo', r.j.rx === -31 && r.j.sn === null && r.j.manual === true, r.j);
    r = await call('GET', '/api/olt', undefined, O);
    const Lm = r.j.lista || [];
    t('las medidas a mano entran en las alertas y se cruzan con su cliente', Lm.some(o => o.cn === 'Con Mapa Luis' && o.rx === -28.5) && Lm.some(o => o.cn === 'Sin Equipo Rosa' && o.rx === -31), Lm);
    r = await call('POST', '/api/olt/ingest', { lect: [{ sn: 'TPLGBBBB2222', rx: -19, port: '2/7' }] }, TK);
    r = await call('GET', '/api/olt/cliente/e', undefined, T);
    t('una lectura nueva del lector reemplaza la medida a mano', r.j.rx === -19 && r.j.manual === false, r.j);
    r = await call('GET', '/api/olt/cliente/e', undefined, undefined);
    t('sin sesión no se ve la ONU del cliente', r.s === 401, r);
    /* un cliente con dos ONU asociadas (la de su ficha y otra vinculada por nombre): la medida a mano limpia la alerta de la otra */
    await call('PATCH', '/api/doc/clientes/c001', { data: { items: { dos: { id: 'dos', nombre: 'Doble Ona', estado: 'activo', equipo: 'TPLGDOS00001' } } } }, A);
    await call('PUT', '/api/olt/mapa', { lista: [{ sn: 'TPLGDOS00001', port: '5/6' }, { sn: 'TPLGDOS00002', port: '5/90' }, { sn: 'TPLG-1234ABCD', port: '1/3' }, { sn: 'TPLGBBBB2222', port: '2/7' }] }, A);
    await call('POST', '/api/olt/ingest', { lect: [{ sn: 'TPLGDOS00001', rx: -21, tx: 2, est: 'online', port: '5/6' }, { sn: 'TPLGDOS00002', rx: -29.2, tx: 2, est: 'online', port: '5/90' }] }, TK);
    r = await call('POST', '/api/olt/vincular', { cid: 'dos', q: 'TPLGDOS00002' }, A);
    r = await call('GET', '/api/olt', undefined, O);
    t('el cliente con dos ONU aparece con la mala (la vinculada)', (r.j.lista || []).some(o => o.cn === 'Doble Ona' && o.k === 'TPLGDOS00002' && o.rx === -29.2), r.j.lista);
    r = await call('POST', '/api/olt/medida', { cid: 'dos', rx: '-20,5' }, T);
    t('la medida a mano se guarda', r.s === 200 && r.j.rx === -20.5 && r.j.mala === false, r);
    r = await call('GET', '/api/olt', undefined, O);
    t('...y la alerta de la otra ONU del mismo cliente se va', !(r.j.lista || []).some(o => o.cn === 'Doble Ona'), r.j.lista);
    /* la OLT contesta -30 / -30 cuando la ONU no devolvió potencia real: no es mala señal */
    await call('POST', '/api/olt/ingest', { lect: [{ sn: 'TPLGVACIA001', rx: -30, tx: -30, est: 'online', port: '5/91' }, { sn: 'TPLGREAL0001', rx: -30, est: 'online', port: '5/92' }] }, TK);
    await call('PATCH', '/api/doc/clientes/c001', { data: { items: { vac: { id: 'vac', nombre: 'Sin Dato Vera', estado: 'activo', equipo: 'TPLGVACIA001' }, rea: { id: 'rea', nombre: 'Muy Mala Rita', estado: 'activo', equipo: 'TPLGREAL0001' } } } }, A);
    r = await call('GET', '/api/olt', undefined, O);
    t('-30 de Rx y de Tx a la vez es una lectura vacía: no figura como mala señal', !(r.j.lista || []).some(o => o.cn === 'Sin Dato Vera'), r.j.lista);
    t('-30 de Rx sin Tx sigue contando como mala señal', (r.j.lista || []).some(o => o.cn === 'Muy Mala Rita' && o.rx === -30), r.j.lista);
    r = await call('GET', '/api/olt/cliente/vac', undefined, T);
    t('en la ficha del cliente no se muestra ese -30 como potencia', r.s === 200 && r.j.rx === null && r.j.sn === 'TPLGVACIA001', r.j);
    const lista = []; for (let i = 1; i <= 60; i++) lista.push({ sn: 'TPLGMAPA' + String(1000 + i), port: '2/' + i });
    r = await call('POST', '/api/olt/ingest', { lect: [], mapa: lista }, TK);
    t('el lector manda la lista de ONU de la OLT y reemplaza el mapa', r.s === 200 && r.j.mapa === 60, r);
    r = await call('POST', '/api/olt/vincular', { cid: 'f', q: 'MAPA1007' }, T);
    t('una ONU nueva de la OLT se puede vincular sin pasar la configuración', r.s === 200 && r.j.port === '2/7', r);
    r = await call('POST', '/api/olt/vincular', { cid: 'f', q: '1234abcd' }, T);
    t('una ONU dada de baja en la OLT deja de poder vincularse', r.s === 404, r);
    r = await call('POST', '/api/olt/ingest', { lect: [], mapa: lista.slice(0, 5) }, TK);
    t('una lista chica no pisa el mapa (protege ante una lectura incompleta)', r.s === 200 && r.j.mapa === null, r);
    /* ----- historial de caídas ----- */
    const mp = []; for (let i = 1; i <= 60; i++) mp.push({ sn: 'TPLGMAPA' + String(1000 + i), port: '2/' + i });
    const enc = (off) => call('POST', '/api/olt/ingest', { lect: [], mapa: mp, off }, TK);
    await enc([]);
    r = await enc(['TPLGMAPA1005']);
    r = await call('GET', '/api/caidas', undefined, A);
    t('una sola vuelta sin respuesta todavía no es una caída', r.s === 200 && r.j.onus.top.length === 0 && r.j.onus.caidas === 0, r.j && r.j.onus);
    r = await enc(['TPLGMAPA1005']);
    r = await call('GET', '/api/caidas', undefined, A);
    t('dos vueltas seguidas sin respuesta = ONU caída', r.s === 200 && r.j.onus.caidas === 1 && r.j.onus.ahoraCaidas[0].k === 'TPLGMAPA1005', r.j && r.j.onus);
    r = await enc([]);
    r = await call('GET', '/api/caidas', undefined, A);
    t('cuando vuelve queda anotada la caída con su duración', r.j.onus.caidas === 0 && r.j.onus.top.length === 1 && r.j.onus.top[0].caidas === 1 && r.j.onus.dias.reduce((a, d) => a + d.n, 0) === 1, r.j.onus);
    const lista50 = mp.slice(0, 50).map(x => x.sn); r = await enc(lista50.slice(0, 30));
    r = await call('GET', '/api/caidas', undefined, A);
    t('si faltan demasiadas a la vez se toma como lectura fallida y no se anota nada', r.j.onus.caidas === 0 && r.j.onus.top[0].caidas === 1, r.j.onus);
    r = await call('POST', '/api/olt/vincular', { cid: 'f', q: 'MAPA1005' }, T);
    r = await call('GET', '/api/olt/cliente/f', undefined, T);
    t('la ficha del cliente trae sus caídas de 14 días', r.j.hist && r.j.hist.caidas === 1 && r.j.hist.on === true, r.j);
    r = await call('POST', '/api/nodos/ingest', { nodos: [{ n: 'bomberos05', sent: 3, rec: 0 }] }, undefined);
    t('sin token no se puede mandar el estado de los nodos', r.s === 401, r);
    const nd = (n, rec, ms) => call('POST', '/api/nodos/ingest', { nodos: [{ n, sent: 3, rec, ms }] }, TK);
    await nd('BOMBEROS05', 0);
    r = await call('GET', '/api/caidas', undefined, A);
    t('un nodo que nunca contestó queda sin estado (no se lo da por caído)', r.j.nodos.length === 1 && r.j.nodos[0].on === -1 && r.j.nodos[0].caidas7 === 0, r.j.nodos);
    await nd('BOMBEROS05', 3, 12.5); await nd('BOMBEROS05', 3, 10);
    r = await call('GET', '/api/caidas', undefined, A);
    t('cuando contesta pasa a estar activo y se mide el ping', r.j.nodos[0].on === 1 && r.j.nodos[0].ms === 11.3 && r.j.nodos[0].tira.length === 144, r.j.nodos[0]);
    await nd('BOMBEROS05', 0);
    r = await call('GET', '/api/caidas', undefined, A);
    t('una prueba perdida sola no es caída', r.j.nodos[0].on === 1 && r.j.nodos[0].caidas7 === 0, r.j.nodos[0]);
    await nd('BOMBEROS05', 0);
    r = await call('GET', '/api/caidas', undefined, A);
    t('dos pruebas seguidas sin respuesta = nodo caído', r.j.nodos[0].on === 0 && r.j.nodos[0].caidas7 === 1, r.j.nodos[0]);
    await nd('BOMBEROS05', 3, 20);
    r = await call('GET', '/api/caidas', undefined, A);
    t('al volver, la caída queda con su duración y el nodo activo', r.j.nodos[0].on === 1 && r.j.nodos[0].ult[0].dur != null && r.j.nodos[0].disp7 !== null, r.j.nodos[0]);
    r = await call('GET', '/api/caidas', undefined, T);
    t('el técnico ve las caídas de las ONU pero no las de los nodos', r.s === 200 && r.j.nodos.length === 0 && Array.isArray(r.j.onus.dias), r.j);
    const rPrev = r;   /* los controles que siguen leen la respuesta de arriba */
    /* caídas en la ficha del cliente: su ONU y, si cuelga de un nodo medido, el nodo (el técnico no recibe el nodo, es infraestructura) */
    r = await call('PATCH', '/api/doc/clientes/c001', { data: { items: { w: { id: 'w', nombre: 'Antena Fm', estado: 'activo', tec: 'wireless', nodo: 'FM' }, z2: { id: 'z2', nombre: 'Antena Central', estado: 'activo', tec: 'wireless', nodo: 'Central' } } } }, A);
    for (const rec of [3, 0, 0, 3]) await call('POST', '/api/nodos/ingest', { nodos: [{ n: 'FM04', sent: 3, rec, ms: 9 }] }, TK);
    r = await call('GET', '/api/olt/cliente/w', undefined, A);
    t('ficha: un cliente por antena trae su nodo medido (FM → FM04) con la caída ya terminada', r.s === 200 && r.j.nodo && r.j.nodo.n === 'FM04' && r.j.nodo.on === 1 && r.j.nodo.caidas7 === 1 && r.j.nodo.ult.length === 1 && r.j.nodo.ult[0].dur !== null, r.j);
    r = await call('GET', '/api/olt/cliente/z2', undefined, A);
    t('ficha: si el nodo del cliente no está medido (Central) no se inventa uno', r.s === 200 && r.j.nodo === null, r.j);
    r = await call('GET', '/api/olt/cliente/a', undefined, A);
    t('ficha: un cliente de fibra trae su ONU y ningún nodo', r.s === 200 && r.j.nodo === null && r.j.hist === null, r.j);
    r = await call('GET', '/api/olt/cliente/w', undefined, T);
    t('ficha: al técnico no le llega el nodo', r.s === 200 && r.j.nodo === null, r.j);
    /* ----- caídas del propio cliente: un programa le hace ping a su IP y avisa solo los cambios; no se mezcla con las ONU ----- */
    r = await call('PATCH', '/api/doc/clientes/c001', { data: { items: {
      w: { id: 'w', nombre: 'Antena Fm', estado: 'activo', tec: 'wireless', nodo: 'FM', ip: '192.168.100.9' }, z2: { id: 'z2', nombre: 'Antena Central', estado: 'activo', tec: 'wireless', nodo: 'Central', ip: '10.20.41.5' },
      k1: { id: 'k1', nombre: 'Baja Con Ip', estado: 'baja', ip: '192.168.100.50' }, k2: { id: 'k2', nombre: 'Ip Mala', estado: 'activo', ip: '999.1.1.1' }, k3: { id: 'k3', nombre: 'Ip Local', estado: 'activo', ip: '127.0.0.1' } } } }, A);
    t('clientes: se cargan los clientes de prueba con IP', r.s === 200, r);
    const antesO = (await call('GET', '/api/caidas', undefined, A)).j.onus;
    r = await call('GET', '/api/clientes/ips', undefined, undefined);
    t('clientes: sin token no se pide la lista de IP', r.s === 401, r);
    r = await call('GET', '/api/clientes/ips', undefined, A);
    t('clientes: la sesión de un usuario no sirve, hace falta el token del lector', r.s === 401, r);
    r = await call('POST', '/api/clientes/estado', { c: [['w', 0]] }, undefined);
    t('clientes: sin token no se avisan cambios', r.s === 401, r);
    r = await call('GET', '/api/clientes/ips', undefined, TK);
    const ids = new Map((r.j.c || []).map(x => [x[0], x[1]]));
    t('clientes: la lista trae los clientes con IP válida y deja afuera bajas, IP inválidas y locales', r.s === 200 && ids.get('w') === '192.168.100.9' && ids.get('z2') === '10.20.41.5' && !ids.has('k1') && !ids.has('k2') && !ids.has('k3'), r.j);
    r = await call('POST', '/api/clientes/estado', { c: [['w', 1], ['z2', 1]] }, TK);
    t('clientes: la primera vuelta anota a todos en línea', r.s === 200 && r.j.cambios === 2, r.j);
    r = await call('POST', '/api/clientes/estado', { c: [['w', 1], ['z2', 1]] }, TK);
    t('clientes: repetir lo mismo no escribe nada', r.j.cambios === 0, r.j);
    r = await call('GET', '/api/olt/cliente/w', undefined, A);
    t('clientes: la ficha trae su estado en línea y sin caídas', r.j.cli && r.j.cli.on === 1 && r.j.cli.caidas === 0 && r.j.cli.ult.length === 0 && r.j.cli.ip === '192.168.100.9' && typeof r.j.cli.visto === 'number', r.j.cli);
    const t0 = Date.now() - 4 * 60e3;
    r = await call('POST', '/api/clientes/estado', { c: [['w', 0, t0]] }, TK);
    t('clientes: cae con la hora de la primera que faltó', r.j.cambios === 1, r.j);
    r = await call('POST', '/api/clientes/estado', { c: [['w', 0, Date.now()]] }, TK);
    t('clientes: avisar de nuevo que sigue caído no suma otra caída', r.j.cambios === 0, r.j);
    r = await call('GET', '/api/olt/cliente/w', undefined, A);
    t('clientes: la ficha muestra la caída desde esa hora, sin terminar', r.j.cli.on === 0 && Math.abs(r.j.cli.desde - t0) < 1500 && r.j.cli.caidas === 1 && r.j.cli.ult.length === 1 && r.j.cli.ult[0].dur === null, r.j.cli);
    r = await call('GET', '/api/caidas', undefined, A);
    t('clientes: la lista de caídos trae al cliente y cuántos se miden', r.j.clientes.medidos === 2 && r.j.clientes.caidos.length === 1 && r.j.clientes.caidos[0].id === 'w' && typeof r.j.clientes.visto === 'number', r.j.clientes);
    t('clientes: no se mezcla con las ONU (mismo total, mismas caídas, mismos gráficos)', r.j.onus.total === antesO.total && r.j.onus.caidas === antesO.caidas && r.j.onus.ahoraCaidas.length === antesO.ahoraCaidas.length && JSON.stringify(r.j.onus.dias) === JSON.stringify(antesO.dias) && !r.j.onus.top.some(x => String(x.k).startsWith('C:')), r.j.onus);
    r = await call('POST', '/api/clientes/estado', { c: [['w', 1]] }, TK);
    t('clientes: vuelve y la caída queda con su duración', r.j.cambios === 1, r.j);
    r = await call('GET', '/api/olt/cliente/w', undefined, A);
    t('clientes: la duración es de unos 4 minutos y ya no figura caído', r.j.cli.on === 1 && r.j.cli.ult[0].dur >= 230e3 && r.j.cli.ult[0].dur < 300e3 && r.j.cli.caidas === 1, r.j.cli);
    r = await call('GET', '/api/olt/cliente/w', undefined, T);
    t('clientes: al técnico sí le llega la conexión del cliente (es de su cliente, no de la red)', r.s === 200 && r.j.cli && r.j.cli.on === 1, r.j.cli);
    r = await call('POST', '/api/clientes/estado', { c: [['id raro!', 0], ['w', 2], 'x', ['a b', 1], [null, 1]] }, TK);
    t('clientes: se ignoran los avisos mal formados', r.s === 200 && r.j.cambios === 0, r.j);
    r = await call('POST', '/api/clientes/estado', { c: [['k1', 1]] }, TK);
    r = await call('GET', '/api/caidas', undefined, A);
    const med3 = r.j.clientes.medidos;
    await call('GET', '/api/clientes/ips', undefined, TK);
    r = await call('GET', '/api/caidas', undefined, A);
    t('clientes: al pedir la lista se limpia al cliente que ya no se mide (dado de baja)', med3 === 3 && r.j.clientes.medidos === 2, [med3, r.j.clientes]);
    /* quién está en línea y quién no, para las tarjetas de la lista (solo ids, queda en memoria hasta que algo cambia) */
    r = await call('GET', '/api/clientes/online', undefined, undefined);
    t('online: sin sesión no se pide', r.s === 401, r);
    r = await call('GET', '/api/clientes/online', undefined, T);
    t('online: el técnico sí lo ve (solo ids, sin nombres ni IP)', r.s === 200 && Array.isArray(r.j.on) && r.j.on.includes('w') && r.j.on.includes('z2') && r.j.off.length === 0 && typeof r.j.visto === 'number' && !JSON.stringify(r.j).includes('192.168'), r.j);
    await call('POST', '/api/clientes/estado', { c: [['z2', 0, Date.now() - 5 * 60e3]] }, TK);
    r = await call('GET', '/api/clientes/online', undefined, A);
    t('online: apenas cae un cliente la lista lo trae como sin respuesta, con desde cuándo', r.s === 200 && r.j.off.length === 1 && r.j.off[0][0] === 'z2' && Math.abs(r.j.off[0][1] - (Date.now() - 5 * 60e3)) < 5000 && !r.j.on.includes('z2') && r.j.on.includes('w'), r.j);
    await call('POST', '/api/clientes/estado', { c: [['z2', 1]] }, TK);
    r = await call('GET', '/api/clientes/online', undefined, A);
    t('online: y vuelve a figurar en línea cuando responde', r.j.off.length === 0 && r.j.on.includes('z2'), r.j);
    r = rPrev;
    t('al técnico no se le muestra el total de ONU ni las ONU sin cliente', r.j.onus.total === null && r.j.onus.top.every(x => x.cid) && r.j.onus.ahoraCaidas.every(x => x.cid), r.j.onus);
    r = await call('GET', '/api/caidas', undefined, undefined);
    t('sin sesión no se ven las caídas', r.s === 401, r);
    const hoyC = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
    r = await call('POST', '/api/consumo/ingest', { q: [{ ip: '10.20.45.48', n: 'Raúl Santillan', d: hoyC, bi: 5e9, bo: 1e9, pk: 40.5 }] }, undefined);
    t('sin token no se puede mandar el consumo', r.s === 401, r);
    await call('POST', '/api/consumo/ingest', { q: [{ ip: '10.20.45.48', n: 'Raúl Santillan', d: hoyC, bi: 5e9, bo: 1e9, pk: 40.5 }, { ip: 'x', n: '', d: hoyC, bi: 1, bo: 1, pk: 1 }, { ip: '10.20.45.9', n: 'Otro', d: '2999-01-01', bi: 1, bo: 1, pk: 1 }] }, TK);
    r = await call('POST', '/api/consumo/ingest', { q: [{ ip: '10.20.45.48', n: 'Raúl Santillan', d: hoyC, bi: 3e9, bo: 1e9, pk: 12 }] }, TK);
    t('el consumo se acepta con el token del lector', r.s === 200 && r.j.filas === 1, r);
    r = await call('GET', '/api/consumo?dias=30', undefined, A);
    const cc = r.s === 200 && r.j.clientes.find(x => x.ip === '10.20.45.48');
    t('el consumo del día se suma y el pico es el mayor; lo inválido se descarta', cc && cc.bi === 8e9 && cc.bo === 2e9 && cc.pk === 40.5 && cc.hoy === 8e9 && r.j.clientes.length === 1, r.j);
    r = await call('GET', '/api/consumo/cliente?ip=10.20.45.48', undefined, A);
    t('la ficha trae el consumo por día', r.s === 200 && r.j.dias.length === 1 && r.j.dias[0].bi === 8e9, r);
    r = await call('GET', '/api/consumo', undefined, T);
    t('el técnico no ve el consumo', r.s === 403, r);
    /* el resumen se guarda en memoria (cada pedido recorría toda la tabla): repetirlo da lo mismo, y un envío nuevo del lector lo renueva */
    const c1 = await call('GET', '/api/consumo?dias=30', undefined, A), c2 = await call('GET', '/api/consumo?dias=30', undefined, A);
    t('repetir el resumen de consumo da lo mismo (sale de la memoria) y trae la serie por día y desde cuándo hay datos', c1.s === 200 && c2.s === 200 && JSON.stringify(c1.j.clientes) === JSON.stringify(c2.j.clientes) && c2.j.serie.length === 1 && c2.j.serie[0].d === hoyC && c2.j.serie[0].bi === 8e9 && c2.j.serie[0].bo === 2e9 && c2.j.desde === hoyC && c2.j.ahora >= c1.j.ahora, c2.j);
    const c7a = await call('GET', '/api/consumo?dias=7', undefined, A);
    t('el de 7 días es otro resumen (no se mezcla con el de 30) y marca el consumo de hoy', c7a.s === 200 && c7a.j.dias === 7 && c7a.j.clientes.length === 1 && c7a.j.clientes[0].u7[6] === 8e9, c7a.j);
    await call('POST', '/api/consumo/ingest', { q: [{ ip: '10.20.45.77', n: 'Cliente nuevo', d: hoyC, bi: 2e9, bo: 5e8, pk: 7 }, { ip: '10.20.45.48', n: 'Raúl Santillan', d: hoyC, bi: 1e9, bo: 0, pk: 3 }] }, TK);
    const c3 = await call('GET', '/api/consumo?dias=30', undefined, A), c37 = await call('GET', '/api/consumo?dias=7', undefined, A);
    const x48 = c3.j.clientes.find(x => x.ip === '10.20.45.48'), x77 = c3.j.clientes.find(x => x.ip === '10.20.45.77');
    t('un envío nuevo del lector renueva el resumen guardado (30 y 7 días) y la serie por día suma a todos', c3.s === 200 && c3.j.clientes.length === 2 && x48 && x48.bi === 9e9 && x77 && x77.bi === 2e9 && c3.j.serie.length === 1 && c3.j.serie[0].bi === 11e9 && c3.j.serie[0].bo === 25e8 && c37.j.clientes.length === 2, { c3: c3.j, c37: c37.j });
    r = await call('GET', '/api/consumo/cliente?ip=10.20.45.48', undefined, A);
    t('la ficha del cliente también ve el envío nuevo', r.s === 200 && r.j.dias[0].bi === 9e9, r);
    /* ONU del comodato (por la MAC) y sugerencias / vinculación automática de clientes nuevos */
    const relleno = Array.from({ length: 60 }, (_, i) => ({ sn: 'TPLGREL' + String(i).padStart(5, '0'), port: '1/' + (i + 1) }));
    await call('PATCH', '/api/doc/clientes/c002', { data: { items: {
      m1: { id: 'm1', nombre: 'Aveldaño Hector', estado: 'activo', comodato: [{ t: 'ONU', d: 'XN020', s: '6C:5A:B0:94:91:A0', n: 1, e: 'nuevo', o: '' }] },
      m2: { id: 'm2', nombre: 'Isabel Landriel', estado: 'pendiente' },
      m3: { id: 'm3', nombre: 'Avendano Mario', estado: 'pendiente' },
      m4: { id: 'm4', nombre: 'Gonzalez Raul', estado: 'activo' } } } }, A);
    r = await call('POST', '/api/olt/ingest', { lect: [
      { sn: 'TPLGB09491A0', rx: -21.4, port: '3/102', name: '' },
      { sn: 'TPLGNEW00001', rx: -22.7, port: '6/43', name: 'Landriel Isabel' },
      { sn: 'TPLGNEW00002', rx: -23.1, port: '2/9', name: 'Aveldano Mario' },
      { sn: 'TPLGNEW00003', rx: -20.2, port: '2/8', name: 'Gonzales Raul' }] }, TK);
    r = await call('GET', '/api/olt/sugerir/m4', undefined, T);
    t('sugerir: un cliente que no es nuevo solo recibe ONU con nombre parecido', r.s === 200 && r.j.sug.length === 1 && r.j.sug[0].k === 'TPLGNEW00003', r.j);
    r = await call('GET', '/api/olt/sugerir/m2', undefined, T);
    t('sugerir: el técnico recibe la ONU con el mismo nombre (apellido y nombre al revés)', r.s === 200 && r.j.sug[0] && r.j.sug[0].k === 'TPLGNEW00001' && /mismo nombre/.test(r.j.sug[0].motivo), r.j);
    r = await call('GET', '/api/olt/sugerir/m3', undefined, T);
    t('sugerir: una letra distinta («Aveldano» ≈ «Avendano») también aparece', r.j.sug.some(x => x.k === 'TPLGNEW00002' && /parecido/.test(x.motivo)), r.j);
    r = await call('GET', '/api/olt/sugerir/zzz', undefined, T);
    t('sugerir: cliente inexistente da 404', r.s === 404, r);
    r = await call('GET', '/api/olt/sugerir/m2', undefined, undefined);
    t('sugerir: sin sesión no se ve', r.s === 401, r);
    r = await call('POST', '/api/olt/ingest', { lect: [{ sn: 'TPLGB09491A0', rx: -21.4, port: '3/102' }], mapa: relleno.concat([{ sn: 'TPLGB09491A0', port: '3/102' }, { sn: 'TPLGNEW00001', port: '6/43' }, { sn: 'TPLGNEW00002', port: '2/9' }, { sn: 'TPLGNEW00003', port: '2/8' }]) }, TK);
    t('al mandar la lista completa se vinculan solas las ONU seguras', r.s === 200 && r.j.vinculadas >= 2, r.j);
    r = await call('GET', '/api/olt/cliente/m2', undefined, T);
    t('auto: «Landriel Isabel» queda vinculada al cliente nuevo «Isabel Landriel»', r.j.sn === 'TPLGNEW00001' && r.j.port === '6/43', r.j);
    r = await call('GET', '/api/olt/cliente/m3', undefined, T);
    t('auto: con una letra distinta también, pero solo porque el cliente es nuevo', r.j.sn === 'TPLGNEW00002', r.j);
    r = await call('GET', '/api/olt/cliente/m4', undefined, T);
    t('auto: a un cliente que no es nuevo no se le vincula una ONU de nombre solo parecido', r.j.sn === null || r.j.sn === '', r.j);
    r = await call('GET', '/api/olt/cliente/m1', undefined, T);
    t('la ficha encuentra la ONU por la MAC del comodato (TPLGB09491A0 ↔ 6C:5A:B0:94:91:A0)', r.j.sn === 'TPLGB09491A0' && r.j.port === '3/102' && r.j.rx === -21.4, r.j);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'm1' }, T);
    t('«Leer ahora» también la encuentra por el comodato', r.s === 200 && r.j.sn === 'TPLGB09491A0', r);
    /* MAC de la etiqueta ≠ serie de la OLT: la serie es la MAC base (últimos 3 bits en cero), así que 6C:5A:B0:94:91:4F ↔ TPLGB0949148 y 08:8A:F1:C6:B9:1A ↔ MERGF1C6B918 */
    await call('PATCH', '/api/doc/clientes/c002', { data: { items: {
      p1: { id: 'p1', nombre: 'Llarrull Facundo', estado: 'activo', comodato: [{ t: 'ONU', d: 'XN020', s: '6C:5A:B0:94:91:4F', n: 1, e: 'nuevo', o: '' }] },
      p2: { id: 'p2', nombre: 'Martinez Mario', estado: 'activo', equipo: '08:8A:F1:C6:B9:1A' },
      p3: { id: 'p3', nombre: 'Vecino Etiqueta', estado: 'activo', comodato: [{ t: 'ONU', d: 'XN020', s: '6C:5A:B0:94:91:50', n: 1, e: 'nuevo', o: '' }] },
      p4: { id: 'p4', nombre: 'Recien Puesta', estado: 'activo', comodato: [{ t: 'ONU', d: 'XN020', s: '2C:3A:E8:77:00:5B', n: 1, e: 'nuevo', o: '' }] } } } }, A);
    await call('POST', '/api/olt/ingest', { lect: [{ sn: 'TPLGB0949148', rx: -30, port: '1/10' }, { sn: 'MERGF1C6B918', rx: -31, port: '1/111' }] }, TK);
    r = await call('GET', '/api/olt/cliente/p1', undefined, T);
    t('MAC de la etiqueta con otro último byte (…4F): la ficha encuentra la serie …48 de la OLT', r.j.sn === 'TPLGB0949148' && r.j.port === '1/10' && r.j.rx === -30, r.j);
    r = await call('GET', '/api/olt/cliente/p2', undefined, T);
    t('MAC escrita en el campo Equipo (…1A): encuentra la serie …18', r.j.sn === 'MERGF1C6B918' && r.j.port === '1/111', r.j);
    await call('PATCH', '/api/doc/clientes/c002', { data: { items: { p5: { id: 'p5', nombre: 'Cambio De Onu', estado: 'activo', equipo: '08:8A:F1:C6:B9:1A', comodato: [{ t: 'ONU', d: 'XN020', s: '6C:5A:B0:94:91:4F', n: 1, e: 'nuevo', o: '' }] } } } }, A);
    r = await call('GET', '/api/olt/cliente/p5', undefined, T);
    t('si «Equipo» y el comodato son ONU distintas, manda «Equipo» (la que se anotó al cambiarla)', r.j.sn === 'MERGF1C6B918', r.j);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'p1' }, T);
    t('«Leer ahora» pide a la OLT la serie real, no la MAC', r.s === 200 && r.j.sn === 'TPLGB0949148' && r.j.port === '1/10' && r.j.buscando === false, r);
    r = await call('GET', '/api/olt', undefined, O);
    t('la lista de señal cruza esas ONU con su cliente', (r.j.lista.find(o => o.k === 'TPLGB0949148') || {}).cn === 'Llarrull Facundo' && (r.j.lista.find(o => o.k === 'MERGF1C6B918') || {}).cn === 'Martinez Mario', r.j.lista.map(o => [o.k, o.cn]));
    r = await call('GET', '/api/olt/cliente/p3', undefined, T);
    t('una MAC de otra ONU vecina (…50) no se confunde con …48', r.j.sn !== 'TPLGB0949148', r.j);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'p4' }, T);
    t('ONU recién puesta que la app no conoce: se pide con la serie que le corresponde a la MAC (…58)', r.s === 200 && r.j.sn === '2C3AE8770058' && r.j.buscando === true, r);
    r = await call('POST', '/api/olt/ingest', { lect: [{ sn: 'TPLGE8770058', rx: -21.5, port: '4/7' }] }, TK);
    r = await call('GET', '/api/olt/cliente/p4', undefined, T);
    t('cuando el lector la encuentra, la ficha la cruza con la MAC y muestra la potencia', r.j.sn === 'TPLGE8770058' && r.j.port === '4/7' && r.j.rx === -21.5, r.j);
    /* «Leer ahora» de una ONU recién instalada (la lista completa se actualiza cada 12 horas: la app todavía no la conoce) */
    r = await call('PATCH', '/api/doc/clientes/c001', { data: { items: { q1: { id: 'q1', nombre: 'Instalacion Sin Equipo', estado: 'activo' }, q2: { id: 'q2', nombre: 'Instalacion Con Equipo', estado: 'activo', equipo: 'TPLGNUEVA001' } } } }, A);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'q1' }, T);
    t('cliente sin ONU cargada y sin final de serie: no se puede leer (400)', r.s === 400, r);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'q1', q: 'ab' }, T);
    t('un final de serie de menos de 4 caracteres no alcanza', r.s === 400, r);
    r = await call('GET', '/api/olt/pedidos', undefined, TK);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'q1', q: 'eva-001' }, T);
    t('con el final de la serie que escribió el técnico se pide a la OLT que la busque', r.s === 200 && r.j.buscando === true && r.j.port === '' && r.j.sn === null, r);
    t('y el pedido avisa si el programa del contenedor está en línea', r.j.lector && r.j.lector.en_linea === true, r.j.lector);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'q2' }, T);
    t('un cliente con la serie cargada pero ONU nueva (sin puerto conocido) también se puede pedir', r.s === 200 && r.j.sn === 'TPLGNUEVA001' && r.j.port === '' && r.j.buscando === true, r);
    r = await call('GET', '/api/olt/pedidos', undefined, TK);
    const pq = (r.j.p || []).find(x => x.q === 'EVA001'), ps = (r.j.p || []).find(x => x.sn === 'TPLGNUEVA001');
    t('el contenedor recibe los dos pedidos (por final y por serie completa, sin puerto)', pq && pq.k === 'QEVA001' && pq.sn === '' && pq.port === '' && ps && ps.port === '' && ps.k === 'TPLGNUEVA001', r.j);
    r = await call('GET', '/api/olt', undefined, A); const vistoAntes = r.j.visto;
    t('el administrador ve si el lector de «Leer ahora» está en línea', r.j.lector && r.j.lector.en_linea === true, r.j.lector);
    r = await call('POST', '/api/olt/ingest', { fallo: [{ k: 'TPLGNUEVA001', motivo: 'no-esta' }, { k: 'QEVA001', motivo: 'ambigua' }] }, TK);
    t('el contenedor avisa los fallos de lectura', r.s === 200 && r.j.fallos === 2 && r.j.guardadas === 0, r);
    r = await call('GET', '/api/olt', undefined, A);
    t('un aviso de fallo no cuenta como lectura nueva de la OLT', r.j.visto === vistoAntes, [vistoAntes, r.j.visto]);
    r = await call('GET', '/api/olt/cliente/q2', undefined, T);
    t('la app ve el fallo de ese cliente enseguida', r.j.fallo && r.j.fallo.motivo === 'no-esta' && r.j.fallo.ts > 0, r.j);
    r = await call('GET', '/api/olt/cliente/q1?q=EVA001', undefined, T);
    t('y el del final de serie que está buscando', r.j.fallo && r.j.fallo.motivo === 'ambigua' && r.j.hallada === null, r.j);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'q2' }, T);
    r = await call('GET', '/api/olt/cliente/q2', undefined, T);
    t('un pedido nuevo borra el fallo anterior', r.j.fallo === null, r.j);
    r = await call('POST', '/api/olt/ingest', { lect: [{ sn: 'TPLGNUEVA001', rx: -21.5, tx: 2, est: 'online', port: '4/66' }] }, TK);
    t('el contenedor manda la lectura de la ONU que encontró (con su puerto)', r.s === 200 && r.j.guardadas === 1, r);
    r = await call('GET', '/api/olt/cliente/q2', undefined, T);
    t('el cliente ya muestra potencia y puerto de la ONU nueva', r.j.rx === -21.5 && r.j.port === '4/66' && r.j.sn === 'TPLGNUEVA001', r.j);
    r = await call('GET', '/api/olt/cliente/q1?q=eva-001', undefined, T);
    t('quien la busca por el final de la serie ya la ve «hallada»', r.j.hallada && r.j.hallada.sn === 'TPLGNUEVA001' && r.j.hallada.port === '4/66', r.j);
    r = await call('POST', '/api/olt/vincular', { cid: 'q1', q: 'EVA001' }, T);
    t('y la puede vincular sin esperar la lectura completa (el puerto quedó en el mapa)', r.s === 200 && r.j.sn === 'TPLGNUEVA001' && r.j.port === '4/66', r);
    /* una lectura suelta de «Leer ahora» no le borra el nombre que la OLT le dio a la ONU */
    await call('POST', '/api/olt/ingest', { lect: [{ sn: 'TPLGKEEP0001', rx: -20, tx: 2, est: 'online', port: '1/9', name: 'Juan Perez Nombre' }] }, TK);
    await call('POST', '/api/olt/ingest', { lect: [{ sn: 'TPLGKEEP0001', rx: -24, tx: 2, est: 'online', port: '1/9' }] }, TK);
    r = await call('GET', '/api/olt', undefined, A);
    const keep = (r.j.sin || []).find(x => x.k === 'TPLGKEEP0001');
    t('una lectura suelta no borra el nombre de la ONU (y sí actualiza la potencia)', keep && keep.name === 'Juan Perez Nombre' && keep.rx === -24, keep);
  } finally { srv.stop && srv.stop(); }
  /* ONU sin cliente: las vecinas del mismo PON (con cliente) ayudan a ubicar de quién es; solo si se piden y nunca para el técnico */
  {
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-olt3-')), srv3 = await start({ code, dir: dir3, vars: { DISP_APROBAR: '0', ONU_VIEJA_MS: '400' } });
    BASE = srv3.base;
    try {
      let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
      const A3 = r.j.token; r = await call('POST', '/api/olt/token', {}, A3); const TK3 = r.j.token;
      await call('POST', '/api/users', { usuario: 'tec', nombre: 'Tecnico Uno', role: 'tecnico', clave: 'tecnico12' }, A3);
      const T3 = (await call('POST', '/api/login', { usuario: 'tec', clave: 'tecnico12' })).j.token;
      const cl = (id, nombre, dir, equipo) => ({ id, nombre, dir, equipo, estado: 'activo' });
      await call('PATCH', '/api/doc/clientes/c001', { data: { items: Object.fromEntries([cl('a', 'Ana Vecina', 'Calle Uno 10', 'TPLGVEC00019'), cl('b', 'Beto Vecino', 'Calle Dos 20', 'TPLGVEC00022'), cl('c', 'Carla Lejana', 'Calle Tres 30', 'TPLGVEC00030')].map(c => [c.id, c])) } }, A3);
      const lect = [['TPLGVEC00019', '5/19', -20], ['TPLGVEC00022', '5/22', -21], ['TPLGVEC00030', '5/30', -22], ['TPLGHUER0020', '5/20', -31], ['TPLGOTRO0021', '6/21', -29]].map(([sn, port, rx]) => ({ sn, port, rx, name: '' }));
      await call('POST', '/api/olt/ingest', { lect, mapa: lect.map(x => ({ sn: x.sn, port: x.port })), off: [] }, TK3);
      r = await call('GET', '/api/olt?vec=1', undefined, A3);
      const v = r.j.vec || {};
      t('pide las vecinas y vienen las del mismo PON a ±3 con su cliente', Array.isArray(v['5/20']) && v['5/20'].length === 2 && v['5/20'][0][0] === 19 && v['5/20'][0][1] === 'Ana Vecina' && v['5/20'][1][0] === 22 && v['5/20'][1][2].includes('Calle Dos'), v);
      t('no incluye la que está lejos ni las de otro PON', !JSON.stringify(v['5/20']).includes('Carla') && v['6/21'] === undefined, v);
      r = await call('GET', '/api/olt', undefined, A3);
      t('sin pedirlas no se mandan (la lectura de cada 15 minutos no engorda)', r.j.vec === undefined, Object.keys(r.j));
      r = await call('GET', '/api/olt?vec=1', undefined, T3);
      t('el técnico nunca las recibe', r.j.vec === undefined && r.j.sin.length === 0, Object.keys(r.j));
      /* una ONU que dejó de aparecer en las lecturas completas (apagada o retirada) no cuenta como «mala señal» con su última potencia de hace rato */
      await call('POST', '/api/olt/ingest', { lect: [{ sn: 'TPLGFANT0001', port: '5/40', rx: -33, name: '' }] }, TK3);
      await new Promise(res => setTimeout(res, 700));
      const relleno = Array.from({ length: 50 }, (_, i) => ({ sn: 'TPLGRELL' + String(i).padStart(4, '0'), port: '1/' + (i + 1) }));
      await call('POST', '/api/olt/ingest', { lect: lect.map(x => ({ ...x, rx: x.rx + 0.5 })), mapa: [...lect.map(x => ({ sn: x.sn, port: x.port })), { sn: 'TPLGFANT0001', port: '5/40' }, ...relleno], off: ['TPLGFANT0001'] }, TK3);   // la potencia cambió: el servidor la vuelve a guardar
      r = await call('GET', '/api/olt', undefined, A3);
      t('la ONU sin lectura reciente no cuenta como mala señal (ni suma al aviso)', !r.j.lista.some(o => o.k === 'TPLGFANT0001') && r.j.malas === 2 && r.j.lista.map(o => o.k).sort().join() === 'TPLGHUER0020,TPLGOTRO0021', r.j.lista.map(o => o.k));
      const fan = r.j.sin.find(o => o.k === 'TPLGFANT0001'), hu = r.j.sin.find(o => o.k === 'TPLGHUER0020');
      t('en «ONU sin cliente» se marca sin lectura y sin potencia', fan && fan.sinLectura >= 1 && fan.rx === null, fan);
      t('las que sí se leyeron en la última lectura completa quedan como estaban', hu && hu.rx === -30.5 && hu.sinLectura === undefined, hu);
    } finally { srv3.stop && srv3.stop(); }
  }
  /* lector de «Leer ahora» caído: el servidor lo dice en el momento (con otro servidor de prueba que da por caído al lector a los 0,4 s sin consultas) */
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-olt2-')), srv2 = await start({ code, dir: dir2, vars: { DISP_APROBAR: '0', LECTOR_VIVO_MS: '400' } });
  BASE = srv2.base;
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A2 = r.j.token; r = await call('POST', '/api/olt/token', {}, A2); const TK2 = r.j.token;
    await call('PATCH', '/api/doc/clientes/c001', { data: { items: { z: { id: 'z', nombre: 'Zeta Prueba', estado: 'activo', equipo: 'TPLGZETA0001' } } } }, A2);
    await call('PUT', '/api/olt/mapa', { lista: [{ sn: 'TPLGZETA0001', port: '1/1' }] }, A2);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'z' }, A2);
    t('recién arrancado no se da al lector por caído', r.j.lector.en_linea === null, r.j);
    await new Promise(res => setTimeout(res, 600));
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'z' }, A2);
    t('si pasa un rato sin que el lector consulte, el pedido avisa que no está en línea', r.j.lector.en_linea === false && r.j.lector.hace === null, r.j);
    await call('GET', '/api/olt/pedidos', undefined, TK2);
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'z' }, A2);
    t('apenas el lector consulta vuelve a figurar en línea', r.j.lector.en_linea === true, r.j);
    await new Promise(res => setTimeout(res, 600));
    r = await call('POST', '/api/olt/leer-ahora', { cid: 'z' }, A2);
    t('y si deja de consultar se da por caído y dice hace cuánto', r.j.lector.en_linea === false && r.j.lector.hace >= 0, r.j);
    r = await call('GET', '/api/olt', undefined, A2);
    t('el administrador también lo ve en la pantalla de señal', r.j.lector && r.j.lector.en_linea === false, r.j.lector);
  } finally { srv2.stop && srv2.stop(); }
  console.log('\n' + okN + ' ok, ' + failN + ' con fallas'); process.exit(failN ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
