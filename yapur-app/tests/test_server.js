'use strict';
const fs = require('fs'), path = require('path');
const { start } = require('./harness');
let BASE = '';
let okN = 0, failN = 0;
const t = (name, cond, extra) => { if (cond) { okN++; console.log('ok   ' + name); } else { failN++; console.log('FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function call(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) {}
  return { s: r.status, j };
}
/* conexión en vivo como la usa la app: WebSocket (el servidor se duerme mientras nadie hace nada). Devuelve los mensajes ya separados en {ev,data}. */
async function openStream(token, ticket) {
  const tk = ticket || (await call('POST', '/api/ticket', {}, token)).j.t;
  const events = [];
  const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/api/stream?t=' + tk);
  let status = 0;
  ws.addEventListener('message', m => { if (m.data === 'pong') { events.pong = (events.pong || 0) + 1; return; } try { const j = JSON.parse(m.data); events.push({ ev: j.e, data: j.d }); } catch (e) {} });
  ws.addEventListener('close', () => { events.closed = true; });
  await new Promise(res => { ws.addEventListener('open', () => { status = 200; res(); }); ws.addEventListener('error', () => res()); ws.addEventListener('close', () => res()); });
  return { events, status, ws, close: () => { try { ws.close(); } catch (e) {} } };
}
/* la conexión por SSE que usan las versiones viejas de la app (siguen funcionando) */
async function openSSE(token) {
  const tk = (await call('POST', '/api/ticket', {}, token)).j.t;
  const r = await fetch(BASE + '/api/stream?t=' + tk);
  const events = [];
  const rd = r.body.getReader(), dec = new TextDecoder();
  let buf = '';
  (async () => {
    try {
      for (;;) {
        const { value, done } = await rd.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /event: (\w+)/.exec(chunk), d = /data: (.*)/.exec(chunk);
          if (ev && d) events.push({ ev: ev[1], data: JSON.parse(d[1]) });
        }
      }
    } catch (e) {}
    events.closed = true;
  })();
  return { events, status: r.status, close: () => rd.cancel().catch(() => {}) };
}

(async () => {
  /* Con YAPUR_CODE_FILE se prueba el código real (la huella SETUP_HASH de wrangler.jsonc); si no, un código de prueba por variable. */
  const realFile = process.env.YAPUR_CODE_FILE;
  const code = realFile ? fs.readFileSync(realFile, 'utf8').split('\n')[0].trim() : 'TEST-CODE-1234-ABCD';
  const dataDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'yapur-persist-'));
  const vars = { SNAP_B_MS: '2500' };   // la segunda copia del día, en la prueba, a los 2,5 segundos
  let srv = await start(realFile ? { dir: dataDir, vars } : { code, dir: dataDir, vars });
  BASE = srv.base;
  try {
    /* ---- instalación ---- */
    let r = await call('GET', '/api/status');
    t('estado: necesita instalación', r.s === 200 && r.j.needsSetup === true, r);
    t('hay código de instalación configurado', typeof code === 'string' && code.length >= 16);
    r = await call('POST', '/api/setup', { codigo: 'XXXX-XXXX-XXXX-XXXX', usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    t('setup con código malo rechazado', r.s === 403, r);
    r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'corta', nombre: 'Mauro' });
    t('setup con clave corta rechazado', r.s === 400, r);
    r = await call('POST', '/api/setup', { codigo: code.toLowerCase().replace(/-/g, ' '), usuario: 'Mauro', clave: 'claveSegura1', nombre: 'Mauro', empresa: 'YAPUR.NET' });
    t('setup crea administrador y entra (el código vale en minúsculas y sin guiones)', r.s === 200 && r.j.token && r.j.me.role === 'admin' && r.j.me.perms.cobrar === true, r);
    const A = r.j.token;
    r = await call('POST', '/api/setup', { codigo: code, usuario: 'otro', clave: 'claveSegura1' });
    t('setup no se puede repetir', r.s === 403, r);
    r = await call('GET', '/api/status');
    t('estado: ya instalado', r.j.needsSetup === false);
    r = await call('GET', '/api/sync');
    t('sin token no hay datos', r.s === 401, r);

    /* ---- usuarios ---- */
    r = await call('POST', '/api/users', { usuario: 'ofi', nombre: 'Laura', role: 'oficina', clave: 'laura1' }, A);
    t('admin crea oficina', r.s === 200 && r.j.user.role === 'oficina' && r.j.user.perms.cobrar === true && r.j.user.perms.anular === false, r);
    const OFI_ID = r.j.user.id;
    r = await call('POST', '/api/users', { usuario: 'tec1', nombre: 'Pedro', role: 'tecnico', clave: 'pedro1', tel: '3844111111', permisos: { cobrar: true, dni: true, elegirPlan: false, redSplitters: true } }, A);   /* con «redSplitters» para probar abajo que carga splitters y OLT; más adelante se lo apagamos */
    t('técnico: permisos de dinero siempre apagados', r.s === 200 && r.j.user.perms.cobrar === false && r.j.user.perms.dni === true, r.j);
    const TEC_ID = r.j.user.id;
    r = await call('POST', '/api/users', { usuario: 'tec1', nombre: 'Otro', role: 'tecnico', clave: 'pedro1' }, A);
    t('usuario repetido rechazado', r.s === 409, r);
    r = await call('POST', '/api/users', { usuario: 'con espacio', nombre: 'X', role: 'tecnico', clave: 'pedro1' }, A);
    t('usuario con espacios rechazado', r.s === 400, r);
    r = await call('POST', '/api/login', { usuario: 'ofi', clave: 'mala' });
    t('login con clave mala', r.s === 401, r);
    r = await call('POST', '/api/login', { usuario: 'OFI', clave: 'laura1' });
    t('login (usuario sin importar mayúsculas)', r.s === 200 && r.j.me.id === OFI_ID, r);
    const O = r.j.token;
    r = await call('POST', '/api/login', { usuario: 'tec1', clave: 'pedro1' });
    const T = r.j.token;
    t('login técnico', r.s === 200 && r.j.me.role === 'tecnico', r);
    r = await call('GET', '/api/users', undefined, O);
    t('oficina no lista usuarios', r.s === 403, r);
    r = await call('POST', '/api/users', { usuario: 'x1', nombre: 'X', role: 'admin', clave: 'clave1234' }, T);
    t('técnico no crea usuarios', r.s === 403, r);
    r = await call('GET', '/api/backup', undefined, O);
    t('oficina no descarga la copia', r.s === 403, r);

    /* ---- red: cajas NAP y botellas de empalme ---- */
    const RED = (tok, items) => call('PATCH', '/api/doc/red/puntos', { data: { items } }, tok);
    r = await RED(T, { n1: { tipo: 'nap', nombre: 'NAP-01', lat: -28.4651, lng: -62.8352, puertos: 16, ref: 'Poste frente a la plaza', creado: 1, mod: 1 } });
    t('red: el técnico carga una caja NAP con su ubicación', r.s === 200 && r.j.data.items.n1.lat === -28.4651, r);
    r = await RED(O, { e1: { tipo: 'empalme', nombre: 'BE-01', lat: -28.46, lng: -62.83, puertos: null, padre: null }, n2: { tipo: 'nap', nombre: 'NAP-02', puertos: 8, padre: 'e1' } });
    t('red: la oficina carga una botella de empalme y una caja sin ubicación que sale de ella', r.s === 200 && r.j.data.items.e1.tipo === 'empalme' && r.j.data.items.n2.padre === 'e1', r);
    r = await RED(T, { x1: { tipo: 'torre', nombre: 'Rara' } });
    t('red: un tipo desconocido se rechaza', r.s === 403 && /tipo/i.test(r.j.error), r);
    r = await RED(T, { x1: { tipo: 'nap', nombre: '   ' } });
    t('red: sin nombre se rechaza', r.s === 403 && /nombre/i.test(r.j.error), r);
    r = await RED(T, { n1: { lat: 95, lng: -62 } });
    t('red: latitud fuera de rango se rechaza', r.s === 403 && /ubicaci/i.test(r.j.error), r);
    r = await RED(T, { n1: { lat: -28.4, lng: null } });
    t('red: latitud sin longitud se rechaza', r.s === 403 && /latitud y longitud/i.test(r.j.error), r);
    r = await RED(T, { n1: { lat: '-28.4', lng: '-62.8' } });
    t('red: coordenadas como texto se rechazan', r.s === 403, r);
    r = await RED(T, { n1: { puertos: 0 } });
    t('red: puertos en cero se rechazan', r.s === 403 && /puertos/i.test(r.j.error), r);
    r = await RED(T, { n1: { puertos: 'muchos' } });
    t('red: puertos que no son número se rechazan', r.s === 403, r);
    r = await RED(T, { n1: { inventado: 1 } });
    t('red: datos desconocidos se rechazan', r.s === 403 && /desconocido/i.test(r.j.error), r);
    r = await RED(T, { n1: { padre: 'n1' } });
    t('red: un punto no puede salir de sí mismo', r.s === 403, r);
    r = await RED(A, { n3: { tipo: 'nap', nombre: 'x'.repeat(61) } });
    t('red: ni el administrador se salta las validaciones', r.s === 403, r);
    r = await call('PUT', '/api/doc/red/puntos', { data: { items: {} } }, A);
    t('red: no se pisa todo el lote de una vez', r.s === 400, r);
    r = await RED(T, { n1: null });
    t('red: el técnico no puede eliminar puntos', r.s === 403 && /eliminar/i.test(r.j.error), r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cr1: { nombre: 'Rita Red', estado: 'activo', nap: 'n1', napPuerto: 3 } } } }, O);
    t('red: la oficina conecta un cliente a una caja', r.s === 200 && r.j.data.items.cr1.nap === 'n1', r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cr1: { nap: 'n2', napPuerto: 4 } } } }, T);
    t('red: el técnico puede cambiarle la caja y el puerto a un cliente (no es facturación)', r.s === 200 && r.j.data.items.cr1.nap === 'n2', r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cr1: { nap: 'n1', napPuerto: 3 } } } }, T);
    r = await RED(O, { n1: null });
    t('red: no se elimina una caja con clientes conectados', r.s === 409 && /1 cliente conectado/.test(r.j.error), r);
    r = await RED(O, { e1: null });
    t('red: no se elimina una botella de la que sale otra caja', r.s === 409 && /1 punto/.test(r.j.error), r);
    /* botellas de empalme: fibra, pelos, PON vivos y qué hay que hacer */
    r = await RED(T, { e1: { fibra: 'Fibra de 24 pelos desde ADMIN02', hilos: 24, xtubo: 12, pons: [1, 2], hacer: 'Empalmar el pelo 5 con la caja 3', pelos: { 1: { e: 'empalmado', p: 1, a: 'n1', n: 'Va a la caja primaria' } } } });
    t('empalme: el técnico carga la fibra, los PON vivos, qué hacer y un pelo', r.s === 200 && r.j.data.items.e1.hilos === 24 && r.j.data.items.e1.pons.length === 2 && r.j.data.items.e1.pelos['1'].a === 'n1', r);
    r = await RED(T, { e1: { pelos: { 2: { e: 'reservado', p: null, a: null, n: '' } } } });
    r = await call('GET', '/api/doc/red/puntos', undefined, T);
    t('empalme: cargar otro pelo no pisa los que ya estaban', r.s === 200 && r.j.data.items.e1.pelos['1'].e === 'empalmado' && r.j.data.items.e1.pelos['2'].e === 'reservado' && r.j.data.items.e1.hilos === 24, r);
    r = await RED(T, { e1: { pelos: { 1: null } } });
    t('empalme: un pelo se puede dejar libre', r.s === 200, r);
    r = await call('GET', '/api/doc/red/puntos', undefined, T);
    t('empalme: y queda vacío sin tocar el pelo 2', !r.j.data.items.e1.pelos['1'] && r.j.data.items.e1.pelos['2'].e === 'reservado', r);
    r = await RED(T, { e1: { pons: [1, 2, 3, 4, 5, 6, 7, 8] } });
    t('empalme: se pueden marcar varios PON vivos', r.s === 200 && r.j.data.items.e1.pons.length === 8, r);
    r = await RED(T, { n1: { fibra: 'no va acá' } });
    t('empalme: los datos de pelos no se aceptan en una caja NAP', r.s === 403 && /botellas/i.test(r.j.error), r);
    r = await RED(T, { e1: { pelos: { 0: { e: 'libre' } } } });
    t('empalme: el pelo 0 se rechaza', r.s === 403 && /pelo/i.test(r.j.error), r);
    r = await RED(T, { e1: { pelos: { 289: { e: 'libre' } } } });
    t('empalme: el pelo 289 se rechaza', r.s === 403, r);
    r = await RED(T, { e1: { pelos: { 3: { e: 'roto' } } } });
    t('empalme: un estado desconocido se rechaza', r.s === 403 && /estado/i.test(r.j.error), r);
    r = await RED(T, { e1: { pelos: { 3: { e: 'empalmado', p: 0 } } } });
    t('empalme: un PON en cero se rechaza', r.s === 403 && /PON/.test(r.j.error), r);
    r = await RED(T, { e1: { pelos: { 3: { e: 'empalmado', a: 'e1' } } } });
    t('empalme: un pelo no puede llevar a su propia botella', r.s === 403, r);
    r = await RED(T, { e1: { pelos: { 3: { e: 'empalmado', zz: 1 } } } });
    t('empalme: datos desconocidos en un pelo se rechazan', r.s === 403, r);
    r = await RED(T, { e1: { pelos: { 3: { e: 'empalmado', n: 'x'.repeat(121) } } } });
    t('empalme: una nota demasiado larga se rechaza', r.s === 403 && /larga/i.test(r.j.error), r);
    r = await RED(T, { e1: { pons: [1, 1] } });
    t('empalme: PON repetidos se rechazan', r.s === 403 && /PON/.test(r.j.error), r);
    r = await RED(T, { e1: { hilos: 0 } });
    t('empalme: cero pelos se rechaza', r.s === 403 && /pelos/i.test(r.j.error), r);
    r = await RED(T, { e1: { hacer: 'x'.repeat(501) } });
    t('empalme: «qué hay que hacer» muy largo se rechaza', r.s === 403, r);
    r = await RED(A, { e1: { pelos: { 3: { e: 'empalmado', p: 'uno' } } } });
    t('empalme: ni el administrador se salta las validaciones', r.s === 403, r);
    /* ---- splitters: dividen la señal de un pelo (o de la salida de otro splitter) en varias salidas ----
       Caso real: botella (pelo) -> splitter 1x2 -> splitter 1x4 -> splitter 1x2 (en la NAP primaria) -> NAP primaria + NAP secundaria con el pelo que sobra */
    r = await RED(T, { s1: { tipo: 'splitter', nombre: 'SPL-01', rel: 2, padre: 'e1', lat: -28.461, lng: -62.831 } });
    t('splitter: se carga un splitter 1x2 que sale de la botella', r.s === 200 && r.j.data.items.s1.tipo === 'splitter' && r.j.data.items.s1.rel === 2 && r.j.data.items.s1.padre === 'e1', r);
    r = await RED(T, { e1: { pelos: { 5: { e: 'empalmado', a: 's1', n: 'sigue al splitter' } } } });
    t('splitter: un pelo de la botella puede llevar a un splitter', r.s === 200 && r.j.data.items.e1.pelos['5'].a === 's1', r);
    r = await RED(T, { s2: { tipo: 'splitter', nombre: 'SPL-02', rel: 4, padre: 's1' } });
    t('splitter: un segundo splitter puede salir de otro splitter', r.s === 200 && r.j.data.items.s2.padre === 's1', r);
    r = await RED(T, { s1: { salidas: { 1: { e: 'conectado', a: 's2', n: '' } } } });
    t('splitter: una salida de un splitter puede llevar a otro splitter', r.s === 200 && r.j.data.items.s1.salidas['1'].a === 's2', r);
    r = await RED(T, { s3: { tipo: 'splitter', nombre: 'SPL-03 (en la NAP primaria)', rel: 2, padre: 's2' } });
    r = await RED(T, { s2: { salidas: { 1: { e: 'conectado', a: 's3' } } } });
    r = await RED(T, { n4: { tipo: 'nap', nombre: 'NAP-04 (secundaria)', puertos: 8, padre: 's3' } });
    r = await RED(T, { s3: { salidas: { 1: { e: 'conectado', a: 'n2' }, 2: { e: 'conectado', a: 'n4' } } } });
    t('splitter: la salida que sobra de un 1x2 en la NAP primaria llega a una NAP secundaria', r.s === 200 && r.j.data.items.s3.salidas['1'].a === 'n2' && r.j.data.items.s3.salidas['2'].a === 'n4', r);
    r = await RED(T, { s4: { tipo: 'splitter', nombre: 'Rel inválida', rel: 3 } });
    t('splitter: una relación que no es 1x2/4/8/16/32/64 se rechaza', r.s === 403 && /relaci/i.test(r.j.error), r);
    r = await RED(T, { s1: { rel: 0 } });
    t('splitter: una relación en cero se rechaza', r.s === 403 && /relaci/i.test(r.j.error), r);
    r = await RED(T, { n1: { rel: 2 } });
    t('splitter: la relación no se acepta en una caja NAP', r.s === 403 && /splitter/i.test(r.j.error), r);
    r = await RED(T, { e1: { salidas: { 1: { e: 'conectado' } } } });
    t('splitter: las salidas no se aceptan en una botella', r.s === 403 && /splitter/i.test(r.j.error), r);
    r = await RED(T, { s1: { pelos: { 1: { e: 'empalmado' } } } });
    t('splitter: los pelos no se aceptan en un splitter', r.s === 403 && /botellas/i.test(r.j.error), r);
    r = await RED(T, { s1: { salidas: { 0: { e: 'conectado' } } } });
    t('splitter: la salida 0 se rechaza', r.s === 403 && /salida/i.test(r.j.error), r);
    r = await RED(T, { s1: { salidas: { 65: { e: 'conectado' } } } });
    t('splitter: la salida 65 se rechaza', r.s === 403, r);
    r = await RED(T, { s1: { salidas: { 2: { e: 'roto' } } } });
    t('splitter: un estado desconocido se rechaza', r.s === 403 && /estado/i.test(r.j.error), r);
    r = await RED(T, { s1: { salidas: { 2: { e: 'conectado', a: 's1' } } } });
    t('splitter: una salida no puede llevar al propio splitter', r.s === 403, r);
    r = await RED(T, { s1: { salidas: { 2: { e: 'conectado', p: 1 } } } });
    t('splitter: el PON no es un dato de la salida de un splitter', r.s === 403, r);
    r = await RED(T, { s1: { salidas: { 2: { e: 'conectado', n: 'x'.repeat(121) } } } });
    t('splitter: una nota demasiado larga se rechaza', r.s === 403 && /larga/i.test(r.j.error), r);
    r = await RED(A, { s1: { salidas: { 2: { e: 'conectado', a: 123 } } } });
    t('splitter: ni el administrador se salta las validaciones', r.s === 403, r);
    r = await RED(O, { s1: null });
    t('splitter: no se elimina un splitter del que sale otro punto de la red', r.s === 409 && /1 punto/.test(r.j.error), r);
    /* ---- OLT: el origen de toda la fibra. A diferencia del splitter (relación fija 1x2/1x4…), tiene una cantidad libre de puertos (como una caja NAP).
       Caso real: OLT de 8 puertos -> botella -> splitter 1x2 (ya cargado como s1) -> …, y una botella secundaria que sale de la 2ª salida de ese mismo splitter 1x2, con su propio splitter 1x4 */
    r = await RED(T, { o1: { tipo: 'olt', nombre: 'OLT-01', puertos: 8, lat: -28.460, lng: -62.830 } });
    t('OLT: se carga con una cantidad de puertos (no una relación)', r.s === 200 && r.j.data.items.o1.tipo === 'olt' && r.j.data.items.o1.puertos === 8, r);
    r = await RED(T, { e2: { tipo: 'empalme', nombre: 'BE-02', hilos: 12, padre: 'o1' } });
    t('OLT: una botella puede salir de la OLT', r.s === 200 && r.j.data.items.e2.padre === 'o1', r);
    r = await RED(T, { o1: { salidas: { 1: { e: 'conectado', a: 'e2', n: 'sale a BE-02' } } } });
    t('OLT: un puerto de la OLT puede llevar a una botella', r.s === 200 && r.j.data.items.o1.salidas['1'].a === 'e2', r);
    r = await RED(T, { s5: { tipo: 'splitter', nombre: 'SPL-05', rel: 2, padre: 'e2' } });
    r = await RED(T, { e2: { pelos: { 1: { e: 'empalmado', a: 's5' } } } });
    t('OLT: la botella que sale de la OLT reparte sus pelos igual que cualquier otra', r.s === 200 && r.j.data.items.e2.pelos['1'].a === 's5', r);
    r = await RED(T, { e3: { tipo: 'empalme', nombre: 'BE-01-SEC (secundaria)', hilos: 12, padre: 's1' } });
    r = await RED(T, { s1: { salidas: { 2: { e: 'conectado', a: 'e3', n: 'botella secundaria' } } } });
    t('OLT: una botella secundaria puede salir de la 2ª salida de un splitter 1x2', r.s === 200 && r.j.data.items.s1.salidas['2'].a === 'e3', r);
    r = await RED(T, { s6: { tipo: 'splitter', nombre: 'SPL-06', rel: 4, padre: 'e3' } });
    r = await RED(T, { e3: { pelos: { 1: { e: 'empalmado', a: 's6' } } } });
    t('OLT: la botella secundaria puede tener su propio splitter 1x4 para completar el resto', r.s === 200 && r.j.data.items.e3.pelos['1'].a === 's6', r);
    r = await RED(T, { o2: { tipo: 'olt', nombre: 'Puertos inválidos', puertos: 0 } });
    t('OLT: cero puertos se rechaza', r.s === 403 && /puertos/i.test(r.j.error), r);
    r = await RED(T, { o2: { tipo: 'olt', nombre: 'Puertos inválidos', puertos: 289 } });
    t('OLT: más de 288 puertos se rechaza', r.s === 403 && /puertos/i.test(r.j.error), r);
    r = await RED(T, { o1: { rel: 2 } });
    t('OLT: la relación no se acepta en una OLT (no tiene relación fija)', r.s === 403 && /splitters/i.test(r.j.error), r);
    r = await RED(T, { n1: { salidas: { 1: { e: 'conectado' } } } });
    t('OLT: las salidas no se aceptan en una caja NAP', r.s === 403 && /splitters/i.test(r.j.error), r);
    r = await RED(T, { o1: { pelos: { 1: { e: 'empalmado' } } } });
    t('OLT: los pelos no se aceptan en una OLT', r.s === 403 && /botellas/i.test(r.j.error), r);
    r = await RED(T, { o1: { salidas: { 0: { e: 'conectado' } } } });
    t('OLT: el puerto 0 se rechaza', r.s === 403 && /salida/i.test(r.j.error), r);
    r = await RED(T, { o1: { salidas: { 289: { e: 'conectado' } } } });
    t('OLT: el puerto 289 se rechaza', r.s === 403, r);
    r = await RED(T, { o1: { salidas: { 2: { e: 'conectado', a: 'o1' } } } });
    t('OLT: un puerto no puede llevar a la propia OLT', r.s === 403, r);
    r = await RED(A, { o1: { salidas: { 2: { e: 'conectado', a: 123 } } } });
    t('OLT: ni el administrador se salta las validaciones', r.s === 403, r);
    r = await RED(O, { o1: null });
    t('OLT: no se elimina una OLT de la que sale otro punto de la red', r.s === 409 && /1 punto/.test(r.j.error), r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cr1: { estado: 'baja' } } } }, O);
    r = await RED(O, { n1: null });
    t('red: con el cliente dado de baja la caja se puede eliminar (la oficina puede)', r.s === 200 && r.j.data.items.n1 === null, r);
    r = await RED(T, { n1: { tipo: 'nap', nombre: 'Resucitada' } });
    t('red: se puede volver a cargar un punto con el mismo código luego de eliminarlo', r.s === 200 && r.j.data.items.n1.nombre === 'Resucitada', r);
    r = await call('PATCH', '/api/users/' + TEC_ID, { permisos: { cobrar: true, dni: true, red: false, elegirPlan: false } }, A);
    t('red: el administrador apaga el permiso de red a un técnico', r.s === 200 && r.j.user.perms.red === false, r);
    r = await RED(T, { n9: { tipo: 'nap', nombre: 'Prohibida' } });
    t('red: sin permiso de red no puede escribir', r.s === 403 && /red/i.test(r.j.error), r);
    r = await call('GET', '/api/sync', undefined, T);
    t('red: aun sin permiso de escribir, el técnico ve la red (la usa para llegar)', r.s === 200 && r.j.cols.red && r.j.cols.red[0] && r.j.cols.red[0].data.items.e1.nombre === 'BE-01', r.j && Object.keys(r.j.cols || {}));
    r = await call('PATCH', '/api/users/' + TEC_ID, { permisos: { cobrar: true, dni: true, red: true, elegirPlan: false } }, A);

    /* ---- redPlano: el plano de la red es un permiso aparte del de cargar y editar la red ---- */
    r = await call('GET', '/api/users', undefined, A);
    let ofiU = r.j.users.find(u => u.id === OFI_ID), tecU = r.j.users.find(u => u.id === TEC_ID);
    t('redPlano: una oficina nueva lo tiene activado por defecto', ofiU && ofiU.perms.redPlano === true, ofiU);
    t('redPlano: un técnico nuevo lo tiene apagado por defecto (aunque ya tenga el permiso de red)', tecU && tecU.perms.redPlano === false && tecU.perms.red === true, tecU);
    r = await call('PATCH', '/api/users/' + TEC_ID, { permisos: { cobrar: true, dni: true, red: true, elegirPlan: false, redPlano: true } }, A);
    t('redPlano: el administrador se lo puede activar a un técnico puntual', r.s === 200 && r.j.user.perms.redPlano === true, r);

    /* ---- redSplitters: quien no lo tiene (el técnico) no recibe los splitters ni la OLT, y no los puede cargar, editar ni borrar ---- */
    t('redSplitters: una oficina nueva lo tiene activado por defecto', ofiU && ofiU.perms.redSplitters === true, ofiU);
    t('redSplitters: un técnico (sin pedírselo) lo tiene apagado por defecto', tecU && tecU.perms.redSplitters === false, tecU);
    const itemsRed = j => (j.cols.red || []).reduce((o, d) => Object.assign(o, d.data.items), {});
    const ids = o => Object.keys(o).sort().join(',');
    r = await call('GET', '/api/sync', undefined, T);
    let rojo = itemsRed(r.j);
    t('redSplitters: al técnico le llegan las cajas y las botellas', r.s === 200 && rojo.n1 && rojo.e1 && rojo.e2 && rojo.e3 && rojo.n2, ids(rojo));
    t('redSplitters: pero no le llega ningún splitter ni la OLT', !rojo.s1 && !rojo.s2 && !rojo.s3 && !rojo.s5 && !rojo.s6 && !rojo.o1, ids(rojo));
    t('redSplitters: la botella conserva su pelo que lleva al splitter (el dato sigue ahí, solo no ve a dónde)', rojo.e2.pelos['1'].a === 's5', rojo.e2);
    r = await call('GET', '/api/doc/red/puntos', undefined, T);
    t('redSplitters: tampoco por la lectura de un documento', r.s === 200 && r.j.data.items.e1 && !r.j.data.items.s1 && !r.j.data.items.o1, ids(r.j.data.items));
    r = await call('GET', '/api/sync', undefined, O);
    rojo = itemsRed(r.j);
    t('redSplitters: la oficina sí los recibe', rojo.s1 && rojo.o1 && rojo.e1, ids(rojo));
    r = await call('GET', '/api/sync', undefined, A);
    rojo = itemsRed(r.j);
    t('redSplitters: el administrador recibe todo', rojo.s1 && rojo.o1 && rojo.e1 && rojo.n1, ids(rojo));
    r = await RED(T, { s1: { notas: 'cambio' } });
    t('redSplitters: el técnico sin el permiso no puede editar un splitter', r.s === 403 && /splitters ni la OLT/.test(r.j.error), r);
    r = await RED(T, { o1: { salidas: { 3: { e: 'conectado' } } } });
    t('redSplitters: ni los puertos de la OLT', r.s === 403 && /splitters ni la OLT/.test(r.j.error), r);
    r = await RED(T, { s8: { tipo: 'splitter', nombre: 'SPL-08', rel: 2 } });
    t('redSplitters: ni cargar un splitter nuevo', r.s === 403 && /splitters ni la OLT/.test(r.j.error), r);
    r = await RED(T, { o8: { tipo: 'olt', nombre: 'OLT-08', puertos: 4 } });
    t('redSplitters: ni una OLT nueva', r.s === 403 && /splitters ni la OLT/.test(r.j.error), r);
    r = await RED(T, { n1: { tipo: 'splitter', rel: 2 } });
    t('redSplitters: ni convertir una caja en splitter', r.s === 403, r);
    r = await RED(T, { s1: { tipo: 'nap' } });
    t('redSplitters: ni convertir un splitter en caja', r.s === 403, r);
    r = await RED(T, { n1: { ref: 'Poste nuevo', padre: 's1' } });
    t('redSplitters: pero la caja y la botella las sigue editando (y conserva de qué splitter sale)', r.s === 200 && r.j.data.items.n1.ref === 'Poste nuevo' && r.j.data.items.n1.padre === 's1', r);
    r = await call('GET', '/api/sync', undefined, A);
    t('redSplitters: el administrador ve que el splitter quedó intacto', itemsRed(r.j).s1.notas === undefined && itemsRed(r.j).s1.rel === 2, itemsRed(r.j).s1);
    r = await RED(A, { s9: { tipo: 'splitter', nombre: 'SPL-09 libre', rel: 2 } });
    r = await call('PATCH', '/api/users/' + OFI_ID, { permisos: { redSplitters: false } }, A);
    t('redSplitters: el administrador se lo apaga a la oficina', r.s === 200 && r.j.user.perms.redSplitters === false, r);
    r = await RED(O, { s9: null });
    t('redSplitters: sin el permiso tampoco puede borrar un splitter', r.s === 403 && /splitters ni la OLT/.test(r.j.error), r);
    r = await call('GET', '/api/sync', undefined, O);
    t('redSplitters: y a la oficina sin el permiso tampoco le llegan', r.s === 200 && !itemsRed(r.j).s9 && !itemsRed(r.j).s1 && !itemsRed(r.j).o1 && itemsRed(r.j).e1, ids(itemsRed(r.j)));
    /* en vivo: el parche de un splitter (sin el tipo, solo lo que cambió) tampoco le llega a quien no los ve */
    const rvT = await openStream(T), rvA = await openStream(A);
    await sleep(300);
    r = await RED(A, { s9: { salidas: { 1: { e: 'reservado' } }, mod: 5 }, n1: { mod: 6 } });
    await sleep(500);
    const evRed = ds => ds.events.filter(e => e.ev === 'doc' && e.data.coll === 'red');
    t('redSplitters: en vivo el técnico se entera de la caja pero no del splitter', evRed(rvT).some(e => e.data.data.items.n1) && !evRed(rvT).some(e => e.data.data.items.s9), JSON.stringify(evRed(rvT)));
    t('redSplitters: en vivo el administrador se entera de los dos', evRed(rvA).some(e => e.data.data.items.n1 && e.data.data.items.s9), JSON.stringify(evRed(rvA)));
    rvT.close(); rvA.close();
    r = await call('PATCH', '/api/users/' + OFI_ID, { permisos: { redSplitters: true } }, A);
    t('redSplitters: el administrador se lo vuelve a prender a la oficina', r.s === 200 && r.j.user.perms.redSplitters === true, r);
    r = await call('PATCH', '/api/users/' + TEC_ID, { permisos: { cobrar: true, dni: true, red: true, elegirPlan: false, redPlano: true, redSplitters: true } }, A);
    t('redSplitters: el administrador se lo prende a un técnico puntual', r.s === 200 && r.j.user.perms.redSplitters === true, r);
    r = await call('GET', '/api/sync', undefined, T);
    t('redSplitters: y entonces sí recibe los splitters y la OLT', r.s === 200 && itemsRed(r.j).s1 && itemsRed(r.j).o1, ids(itemsRed(r.j)));
    r = await RED(T, { s9: null });
    t('redSplitters: (borrar sigue siendo de quien edita clientes)', r.s === 403 && /eliminar/i.test(r.j.error), r);
    r = await call('PATCH', '/api/users/' + TEC_ID, { permisos: { cobrar: true, dni: true, red: true, elegirPlan: false, redPlano: true } }, A);
    t('redSplitters: se lo vuelve a apagar al técnico (queda como estaba para las demás pruebas)', r.s === 200 && r.j.user.perms.redSplitters === false && r.j.user.perms.redPlano === true, r);
    r = await call('GET', '/api/backup', undefined, A);
    t('red: la copia de seguridad incluye la red', r.s === 200 && r.j.docs.some(d => d.coll === 'red' && d.data.items.e1), r.j && Object.keys(r.j));

    /* ---- precios con vigencia por mes ---- */
    r = await call('PUT', '/api/doc/planes/pv1', { data: { nombre: 'Con historial', bajada: 50, subida: 20, precio: 25000, hist: [{ d: '0000-00', p: 20000 }, { d: '2099-01', p: 25000 }] } }, A);
    t('vigencia: el administrador guarda un plan con historial de precios', r.s === 200, r);
    r = await call('GET', '/api/doc/planes/pv1', undefined, T);
    t('vigencia: el técnico no recibe el plan (ni su precio ni su historial)', r.s === 200 && r.j.exists === false && r.j.data === null, r);
    r = await call('GET', '/api/doc/planes/pv1', undefined, O);
    t('vigencia: la oficina (con precios) sí ve el historial', r.s === 200 && Array.isArray(r.j.data.hist) && r.j.data.hist.length === 2, r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { nombre: 'Vera Vigencia', estado: 'activo', planId: 'pv1', hp: [{ h: '2026-09', planId: 'pv1', precio: null, extras: [] }] } } } }, O);
    t('vigencia: la oficina guarda un cliente con historial de cambios', r.s === 200 && r.j.data.items.cv1.hp.length === 1, r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { hp: [] } } } }, T);
    t('vigencia: el técnico no puede tocar el historial de facturación del cliente', r.s === 403 && /facturaci/i.test(r.j.error), r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, T);
    t('vigencia: al técnico no le llega el historial de precios del cliente', r.s === 200 && r.j.data.items.cv1 && r.j.data.items.cv1.hp === undefined && r.j.data.items.cv1.nombre === 'Vera Vigencia', r.j);
    /* importe de cada mes de la deuda (mesImp): dato de facturación, igual que hp */
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { mesImp: { '2026-06': 0 } } } } }, T);
    t('importes por mes: el técnico no puede cargarlos (es dato de facturación)', r.s === 403 && /facturaci/i.test(r.j.error), r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { mesImp: { '2026-06': 12000, '2026-07': 0 } } } } }, O);
    t('importes por mes: la oficina (con precios) los guarda', r.s === 200 && r.j.data.items.cv1.mesImp['2026-06'] === 12000 && r.j.data.items.cv1.mesImp['2026-07'] === 0, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, T);
    t('importes por mes: al técnico no le llegan', r.s === 200 && r.j.data.items.cv1 && r.j.data.items.cv1.mesImp === undefined && r.j.data.items.cv1.nombre === 'Vera Vigencia', r.j);
    r = await call('GET', '/api/doc/clientes/c01', undefined, O);
    t('importes por mes: la oficina los ve', r.s === 200 && r.j.data.items.cv1.mesImp && r.j.data.items.cv1.mesImp['2026-06'] === 12000, r.j);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { deudaAnt: { m: 1, det: 'x' } } } } }, T);
    t('deuda anterior: el técnico no puede tocarla (es dato de facturación)', r.s === 403 && /facturaci/i.test(r.j.error), r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { deudaAnt: { m: 20000, det: 'Octubre 2026', f: '2026-10-30' } } } } }, O);
    t('deuda anterior: la oficina la carga', r.s === 200 && r.j.data.items.cv1.deudaAnt.m === 20000, r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { cuenta: 'cv9' } } } }, T);
    t('cuenta unificada: el técnico no puede juntar clientes en una cuenta (es dato de facturación)', r.s === 403 && /facturaci/i.test(r.j.error), r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { cuenta: 'cv9' } } } }, O);
    t('cuenta unificada: la oficina sí puede', r.s === 200 && r.j.data.items.cv1.cuenta === 'cv9', r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, O);
    t('deuda anterior: la oficina la ve', r.s === 200 && r.j.data.items.cv1.deudaAnt && r.j.data.items.cv1.deudaAnt.m === 20000, r.j);
    r = await call('GET', '/api/doc/clientes/c01', undefined, T);
    t('deuda anterior: al técnico (sin permisos de dinero) no le llega', r.s === 200 && r.j.data.items.cv1 && r.j.data.items.cv1.deudaAnt === undefined, r.j);

    /* ---- «sin cargo»: lo marca solo el administrador ---- */
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { sinCargo: true, sinCargoMotivo: 'Casa de Mauro' } } } }, A);
    t('sin cargo: el administrador lo marca', r.s === 200 && r.j.data.items.cv1.sinCargo === true && r.j.data.items.cv1.sinCargoMotivo === 'Casa de Mauro', r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { sinCargo: null } } } }, O);
    t('sin cargo: la oficina no puede sacarlo', r.s === 403 && /administrador/i.test(r.j.error), r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { sinCargoMotivo: 'otro' } } } }, O);
    t('sin cargo: la oficina no puede cambiar el motivo', r.s === 403 && /administrador/i.test(r.j.error), r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cvx: { nombre: 'Nuevo Gratis', estado: 'activo', sinCargo: true } } } }, O);
    t('sin cargo: la oficina no puede dar de alta un cliente ya marcado', r.s === 403 && /administrador/i.test(r.j.error), r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { sinCargo: false } } } }, T);
    t('sin cargo: el técnico tampoco', r.s === 403 && /administrador/i.test(r.j.error), r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { nombre: 'Vera Vigencia', sinCargo: true } } } }, O);
    t('sin cargo: la oficina sí puede guardar la ficha (sin cambiar la marca)', r.s === 200, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('sin cargo: guardar la ficha desde la oficina no pierde la marca ni el motivo', r.s === 200 && r.j.data.items.cv1.sinCargo === true && r.j.data.items.cv1.sinCargoMotivo === 'Casa de Mauro', r.j.data.items.cv1);
    r = await call('GET', '/api/doc/clientes/c01', undefined, O);
    t('sin cargo: la oficina ve la marca pero no el motivo', r.s === 200 && r.j.data.items.cv1.sinCargo === true && r.j.data.items.cv1.sinCargoMotivo === undefined, r.j.data.items.cv1);
    r = await call('GET', '/api/doc/clientes/c01', undefined, T);
    t('sin cargo: al técnico no le llega ni la marca ni el motivo', r.s === 200 && r.j.data.items.cv1.sinCargo === undefined && r.j.data.items.cv1.sinCargoMotivo === undefined, r.j.data.items.cv1);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('sin cargo: el administrador ve todo', r.s === 200 && r.j.data.items.cv1.sinCargo === true && r.j.data.items.cv1.sinCargoMotivo === 'Casa de Mauro', r.j.data.items.cv1);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cv1: { sinCargo: null, sinCargoMotivo: null } } } }, A);
    t('sin cargo: el administrador se lo saca', r.s === 200 && !r.j.data.items.cv1.sinCargo && !r.j.data.items.cv1.sinCargoMotivo, r);

    /* ---- cobros en la calle (técnicos con permiso) ---- */
    const HOY = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10), AYER = new Date(Date.now() - 27 * 3600e3).toISOString().slice(0, 10), PG = HOY.slice(0, 4) + '-s07';
    r = await call('POST', '/api/users', { usuario: 'tec2', nombre: 'Marcos', role: 'tecnico', clave: 'marcos1', permisos: { cobrarCampo: true, elegirPlan: false } }, A);
    t('cobros: el administrador crea un técnico que puede cobrar en la calle', r.s === 200 && r.j.user.perms.cobrarCampo === true && r.j.user.perms.cobrar === false, r);
    const TEC2_ID = r.j.user.id;
    r = await call('POST', '/api/login', { usuario: 'tec2', clave: 'marcos1' });
    const T2 = r.j.token;
    r = await call('GET', '/api/doc/clientes/c01', undefined, T2);
    t('deuda anterior: a quien solo cobra en la calle no le llega', r.s === 200 && r.j.data.items.cv1 && r.j.data.items.cv1.deudaAnt === undefined && r.j.data.items.cv1.nombre === 'Vera Vigencia', r.j);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cp1: { nombre: 'Pablo Pendiente', estado: 'pendiente' }, cinst: { nombre: 'Ines Instalada', estado: 'activo' }, cp2: { nombre: 'Paula Nueva', estado: 'activo' }, cp3: { nombre: 'Pedro Nuevo', estado: 'activo' }, cp4: { nombre: 'Paola Parcial', estado: 'activo' } } } }, O);
    t('cobros: se cargan un cliente por instalar y uno ya instalado', r.s === 200, r);
    const PAGO = (tok, id, o) => call('PATCH', '/api/doc/pagos/' + PG, { data: { items: { [id]: Object.assign({ c: 'cp1', concepto: 'instalacion', monto: 65000, fecha: HOY, hora: '10:00', recibo: 'RT' + id, metodo: 'efectivo' }, o || {}) } } }, tok);
    const PATCH_PAGO = (tok, id, o) => call('PATCH', '/api/doc/pagos/' + PG, { data: { items: { [id]: o } } }, tok);
    r = await PAGO(T2, 'pt1');
    t('cobros: cobra una instalación y queda a su nombre', r.s === 200 && r.j.data === null, r);
    r = await call('GET', '/api/doc/pagos/' + PG, undefined, A);
    t('cobros: el pago quedó registrado con su usuario y la hora del servidor', r.s === 200 && r.j.data.items.pt1.por === TEC2_ID && r.j.data.items.pt1.porNombre === 'Marcos' && r.j.data.items.pt1.srvTs > 0, r.j);
    r = await PAGO(T2, 'pt2', { concepto: 'reclamo', monto: 8000, por: 'otro-usuario', porNombre: 'Falso' });
    t('cobros: también un reclamo o visita técnica', r.s === 200, r);
    r = await PAGO(T2, 'pt3', { concepto: 'mensualidad', per: HOY.slice(0, 7) });
    t('cobros: no puede cobrar mensualidades', r.s === 403 && /mensualidad/i.test(r.j.error), r);
    r = await PAGO(T2, 'pt4', { fecha: AYER });
    t('cobros: no puede cargar cobros con otra fecha', r.s === 403 && /fecha de hoy/i.test(r.j.error), r);
    r = await PAGO(T2, 'pt5', { monto: -500 });
    t('cobros: monto negativo rechazado', r.s === 403 && /monto/i.test(r.j.error), r);
    r = await PAGO(T2, 'pt6', { monto: '30000' });
    t('cobros: monto como texto rechazado', r.s === 403, r);
    r = await PAGO(T2, 'pt7', { c: undefined });
    t('cobros: sin cliente rechazado', r.s === 403, r);
    r = await PAGO(T, 'pt8');
    t('cobros: el técnico sin el permiso no puede cobrar', r.s === 403 && /no puede registrar pagos/i.test(r.j.error), r);
    r = await call('PATCH', '/api/doc/pagos/' + PG, { data: { items: { pt1: { anulado: true, anuladoMotivo: 'x' } } } }, T2);
    t('cobros: tampoco puede anular', r.s === 403, r);
    r = await call('PATCH', '/api/doc/pagos/' + PG, { data: { items: { pt1: { monto: 1 } } } }, T2);
    t('cobros: ni modificar un cobro ya registrado', r.s === 403, r);
    r = await call('GET', '/api/doc/pagos/' + PG, undefined, T2);
    t('cobros: no puede leer la caja', r.s === 200 && r.j.exists === false, r);

    /* instalación: una sola vez por cliente (lo que decide es lo cobrado, no el estado: la oficina carga al abonado nuevo como «activo»); si ya la pagó y vuelve a pedir una, es una mudanza y se cobra reinstalación */
    r = await PAGO(T2, 'pi1', { c: 'cinst' });
    t('instalación: a un abonado nuevo que la oficina dejó como «activo» se le cobra la instalación', r.s === 200, r);
    r = await PAGO(T2, 'pi1b', { c: 'cinst', recibo: 'RTpi1b' });
    t('instalación: a quien ya la pagó no se le cobra otra vez: dice cuándo y que cobre la reinstalación', r.s === 403 && /ya se le cobró la instalación el \d\d\/\d\d\/\d{4}/.test(r.j.error) && /Reinstalación/.test(r.j.error), r);
    r = await PAGO(T2, 'pi2', { c: 'cinst', concepto: 'reinstalacion', monto: 35000 });
    t('instalación: a un cliente ya instalado se le cobra la reinstalación (mudanza)', r.s === 200, r);
    r = await PAGO(T2, 'pi3', { c: 'cp1', concepto: 'reinstalacion', monto: 35000 });
    t('instalación: la reinstalación no se cobra a quien todavía no está instalado', r.s === 403 && /todavía no está instalado/.test(r.j.error), r);
    r = await PATCH_PAGO(O, 'po1', { c: 'cinst', concepto: 'instalacion', monto: 5000, fecha: HOY, hora: '11:00', recibo: 'ROpo1', metodo: 'efectivo' });
    t('instalación: a la oficina (que cobra todo) no se le restringe el concepto', r.s === 200, r);
    r = await PAGO(T2, 'pi6', { c: 'cp2', recibo: 'RTpi6' });
    t('instalación: se cobra a otro abonado nuevo', r.s === 200, r);
    r = await PAGO(T2, 'pi7', { c: 'cp2', recibo: 'RTpi7' });
    t('instalación: y una segunda vez, no', r.s === 403 && /ya se le cobró la instalación/.test(r.j.error), r);
    r = await PATCH_PAGO(A, 'pi6', { anulado: true, anuladoMotivo: 'cobrada por error' });
    t('instalación: el administrador anula ese recibo', r.s === 200, r);
    r = await PAGO(T2, 'pi8', { c: 'cp2', recibo: 'RTpi8' });
    t('instalación: con el recibo anulado se puede volver a cobrar la instalación', r.s === 200, r);

    /* precios fijos: la instalación y la reinstalación se cobran a lo que carga el administrador; la reconexión no se cobra */
    r = await PAGO(T2, 'pf1', { monto: 30000 });
    t('precio fijo: la instalación con otro monto se rechaza y dice cuánto es', r.s === 403 && /instalaci/i.test(r.j.error) && /65\.000/.test(r.j.error) && /administrador/.test(r.j.error), r);
    r = await PAGO(T2, 'pf2', { c: 'cinst', concepto: 'reinstalacion', monto: 20000 });
    t('precio fijo: la reinstalación con otro monto se rechaza y dice cuánto es', r.s === 403 && /reinstalaci/i.test(r.j.error) && /35\.000/.test(r.j.error), r);
    r = await PAGO(T2, 'pf3', { monto: 65000.5 });
    t('precio fijo: tampoco con centavos de diferencia', r.s === 403, r);
    /* pago parcial: el cliente entregó solo una parte; queda anotado el precio de lista */
    r = await PAGO(T2, 'pp1', { c: 'cp4', monto: 35000 });
    t('parcial: sin marcarlo como parcial, otro monto se rechaza', r.s === 403 && /65\.000/.test(r.j.error), r);
    r = await PAGO(T2, 'pp2', { c: 'cp4', monto: 35000, lista: 60000 });
    t('parcial: con un precio de lista que no es el fijo se rechaza', r.s === 403 && /parcial/i.test(r.j.error), r);
    r = await PAGO(T2, 'pp3', { c: 'cp4', monto: 65000, lista: 65000 });
    t('parcial: no puede ser igual al precio completo', r.s === 403 && /menor/i.test(r.j.error), r);
    r = await PAGO(T2, 'pp4', { c: 'cp4', monto: 35000, lista: 65000 });
    t('parcial: el técnico carga lo que le dieron (35.000 de 65.000)', r.s === 200, r);
    r = await PAGO(T2, 'pp5', { c: 'cp4', monto: 30000, recibo: 'RTpp5' });
    t('parcial: el técnico no puede cobrar el resto por su cuenta (lo cobra la oficina)', r.s === 403, r);
    r = await PATCH_PAGO(O, 'pp6', { c: 'cp4', concepto: 'instalacion', monto: 30000, fecha: HOY, hora: '11:10', recibo: 'ROpp6', metodo: 'efectivo' });
    t('parcial: la oficina cobra el saldo', r.s === 200, r);
    r = await PATCH_PAGO(O, 'pp7', { c: 'cp4', concepto: 'instalacion', monto: 70000, lista: 65000, fecha: HOY, hora: '11:11', recibo: 'ROpp7', metodo: 'efectivo' });
    t('parcial: un pago parcial no puede ser mayor que el precio de lista', r.s === 403 && /parcial/i.test(r.j.error), r);
    r = await PAGO(T2, 'pf4', { concepto: 'reconexion', monto: 5000 });
    t('reconexión: el técnico no la cobra', r.s === 403 && /reconexion/i.test(r.j.error), r);
    r = await PAGO(T2, 'pf5', { concepto: 'otro', monto: 1234 });
    t('precio fijo: «Otro» y los reclamos siguen con el monto que corresponda', r.s === 200, r);
    r = await PATCH_PAGO(O, 'pf6', { c: 'cinst', concepto: 'instalacion', monto: 50000, fecha: HOY, hora: '11:05', recibo: 'ROpf6', metodo: 'efectivo' });
    t('precio fijo: la oficina puede cobrar otro importe (descuento, cuotas)', r.s === 200, r);
    r = await call('PUT', '/api/doc/ajustes/general', { data: { empresa: 'YAPUR.NET', diaVenc: 10, precioInstalacion: 70000, precioReinstalacion: 38000 } }, O);
    t('precio fijo: la oficina no puede cambiarlo', r.s === 403 && /administrador/.test(r.j.error), r);
    r = await call('PUT', '/api/doc/ajustes/general', { data: { empresa: 'YAPUR.NET', diaVenc: 10, precioInstalacion: 70000, precioReinstalacion: 38000 } }, T2);
    t('precio fijo: el técnico no puede cambiarlo', r.s === 403 && /administrador/.test(r.j.error), r);
    for (const mal of [0, -5, '70000', 12.5, null, 2e7]) {
      r = await call('PUT', '/api/doc/ajustes/general', { data: { empresa: 'YAPUR.NET', precioInstalacion: mal, precioReinstalacion: 38000 } }, A);
      t('precio fijo: el administrador no puede cargar ' + JSON.stringify(mal), r.s === 403 && /precio no es válido/.test(r.j.error), r);
    }
    r = await call('PUT', '/api/doc/ajustes/general', { data: { empresa: 'YAPUR.NET', diaVenc: 10, precioInstalacion: 70000, precioReinstalacion: 38000 } }, A);
    t('precio fijo: el administrador sí lo cambia', r.s === 200 && r.j.data.precioInstalacion === 70000, r);
    r = await call('GET', '/api/doc/ajustes/general', undefined, T2);
    t('precio fijo: al técnico le llegan los precios para mostrarlos', r.s === 200 && r.j.data.precioInstalacion === 70000 && r.j.data.precioReinstalacion === 38000, r.j);
    r = await PAGO(T2, 'pf7');
    t('precio fijo: con el precio nuevo, el monto viejo ya no sirve', r.s === 403 && /70\.000/.test(r.j.error), r);
    r = await PAGO(T2, 'pf8', { c: 'cp3', monto: 70000 });
    t('precio fijo: y el nuevo sí', r.s === 200, r);
    r = await PAGO(T2, 'pf9', { c: 'cinst', concepto: 'reinstalacion', monto: 38000 });
    t('precio fijo: lo mismo con la reinstalación', r.s === 200, r);
    r = await call('PUT', '/api/doc/ajustes/general', { data: { empresa: 'Otro nombre', diaVenc: 10 } }, A);
    t('precio fijo: una pantalla desactualizada que guarda otros ajustes no borra los precios', r.s === 200 && r.j.data.empresa === 'Otro nombre' && r.j.data.precioInstalacion === 70000 && r.j.data.precioReinstalacion === 38000, r);
    r = await call('PUT', '/api/doc/ajustes/general', { data: { empresa: 'YAPUR.NET', diaVenc: 10, precioInstalacion: 65000, precioReinstalacion: 35000 } }, A);
    t('precio fijo: se vuelve a 65.000 y 35.000', r.s === 200 && r.j.data.precioInstalacion === 65000, r);

    /* el técnico no se entera de si un cliente está activo o suspendido por falta de pago ni de su deuda */
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { csus: { nombre: 'Sara Suspendida', estado: 'suspendido', corteMora: '2026-10-20', reconectado: '2026-09-01', promesas: [{ hasta: '2026-11-05' }], dir: 'Calle 9' }, cbaj: { nombre: 'Bruno Baja', estado: 'baja' } } } }, O);
    t('estado: la oficina carga un cliente suspendido y uno de baja', r.s === 200, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, T2);
    const itT = r.j.data.items;
    t('estado: al técnico no le llega «activo» ni «suspendido»', itT.cinst && !('estado' in itT.cinst) && itT.csus && !('estado' in itT.csus) && itT.csus.nombre === 'Sara Suspendida' && itT.csus.dir === 'Calle 9', itT.csus);
    t('estado: tampoco la fecha de corte, la reconexión ni las promesas de pago', !('corteMora' in itT.csus) && !('reconectado' in itT.csus) && !('promesas' in itT.csus), itT.csus);
    t('estado: sí le llegan «por instalar» y «baja» (las usa para trabajar)', itT.cp1.estado === 'pendiente' && itT.cbaj.estado === 'baja', [itT.cp1, itT.cbaj]);
    r = await call('GET', '/api/sync', undefined, T2);
    const syncC = r.j.cols.clientes.flatMap(d => Object.values(d.data.items || {}));
    t('estado: la sincronización del técnico tampoco lo trae', syncC.length > 0 && !syncC.some(c => c.estado === 'activo' || c.estado === 'suspendido' || 'corteMora' in c), syncC.filter(c => c.estado === 'activo' || c.estado === 'suspendido').length);
    r = await call('GET', '/api/doc/clientes/c01', undefined, O);
    t('estado: la oficina y el administrador sí lo ven', r.j.data.items.csus.estado === 'suspendido' && r.j.data.items.csus.corteMora === '2026-10-20' && r.j.data.items.cinst.estado === 'activo', r.j.data.items.csus);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('estado: el administrador ve todo', r.j.data.items.csus.estado === 'suspendido' && r.j.data.items.csus.promesas.length === 1, r.j.data.items.csus);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { csus: { nombre: 'Sara Suspendida', dir: 'Calle 9 bis', lat: -28.5, lng: -62.9 } } } }, T2);
    t('estado: el técnico guarda la ubicación de un suspendido', r.s === 200 && !('estado' in r.j.data.items.csus), r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('estado: lo que guarda el técnico no pisa el estado real (sigue suspendido, con su corte)', r.j.data.items.csus.estado === 'suspendido' && r.j.data.items.csus.corteMora === '2026-10-20' && r.j.data.items.csus.dir === 'Calle 9 bis', r.j.data.items.csus);
    /* servicios adicionales (Multimedia, Multimedia Net): son de facturación, el técnico no tiene que verlos */
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cmm: { nombre: 'Mabel Multimedia', estado: 'activo', extras: ['multimedia', 'multimedia_net'], dir: 'Calle 7' } } } }, O);
    t('servicios: la oficina carga un cliente con Multimedia y Multimedia Net', r.s === 200 && r.j.data.items.cmm.extras.length === 2, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, T2);
    t('servicios: al técnico no le llegan los servicios del cliente (sí el resto de sus datos)', r.s === 200 && r.j.data.items.cmm && !('extras' in r.j.data.items.cmm) && r.j.data.items.cmm.dir === 'Calle 7', r.j.data.items.cmm);
    r = await call('GET', '/api/doc/clientes/c01', undefined, T);
    t('servicios: tampoco al técnico sin permiso de cobro', r.s === 200 && !('extras' in r.j.data.items.cmm), r.j.data.items.cmm);
    r = await call('GET', '/api/sync', undefined, T2);
    t('servicios: ni en la sincronización', !r.j.cols.clientes.some(d => Object.values(d.data.items || {}).some(c => 'extras' in c)), r.j.cols.clientes.length);
    r = await call('GET', '/api/doc/clientes/c01', undefined, O);
    t('servicios: la oficina los sigue viendo', r.j.data.items.cmm.extras.join() === 'multimedia,multimedia_net', r.j.data.items.cmm);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('servicios: y el administrador', r.j.data.items.cmm.extras.length === 2, r.j.data.items.cmm);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cmm: { nombre: 'Mabel Multimedia', dir: 'Calle 7 bis', lat: -28.4, lng: -62.8 } } } }, T2);
    t('servicios: el técnico guarda la ubicación sin tocar los servicios', r.s === 200 && !('extras' in r.j.data.items.cmm), r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('servicios: lo que guarda el técnico no los borra', r.j.data.items.cmm.extras.join() === 'multimedia,multimedia_net' && r.j.data.items.cmm.dir === 'Calle 7 bis', r.j.data.items.cmm);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cmm: { extras: [] } } } }, T2);
    t('servicios: y no puede quitárselos', r.s === 403, r);
    /* plan contratado: el técnico no se entera de qué plan tiene cada cliente (ni por la lista de planes) */
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpl: { nombre: 'Paula Plan', estado: 'activo', planId: 'pv1', precio: 31000, dir: 'Calle 3' } } } }, O);
    t('plan oculto: la oficina carga un cliente con plan', r.s === 200 && r.j.data.items.cpl.planId === 'pv1', r);
    for (const [nom, tk] of [['técnico', T], ['técnico con cobro en la calle', T2]]) {
      r = await call('GET', '/api/doc/clientes/c01', undefined, tk);
      t('plan oculto: al ' + nom + ' no le llega el plan del cliente (sí el resto)', r.s === 200 && r.j.data.items.cpl && !('planId' in r.j.data.items.cpl) && r.j.data.items.cpl.dir === 'Calle 3', r.j.data.items.cpl);
      r = await call('GET', '/api/doc/planes/pv1', undefined, tk);
      t('plan oculto: ni el plan en sí (' + nom + ')', r.s === 200 && r.j.exists === false, r);
      r = await call('GET', '/api/sync', undefined, tk);
      t('plan oculto: ni en la sincronización (' + nom + ')', !r.j.cols.clientes.some(d => Object.values(d.data.items || {}).some(c => 'planId' in c || 'hp' in c)) && r.j.cols.planes.length === 0, r.j.cols.planes.length);
    }
    r = await call('GET', '/api/sync', undefined, O);
    t('plan oculto: la oficina sí recibe los planes y el plan del cliente', r.j.cols.planes.some(d => d.id === 'pv1') && r.j.cols.clientes.some(d => d.data.items && d.data.items.cpl && d.data.items.cpl.planId === 'pv1'));
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpl: { planId: null } } } }, T2);
    t('plan oculto: el técnico no puede cambiarle el plan al cliente', r.s === 403, r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpl: { nombre: 'Paula Plan', dir: 'Calle 3 bis' } } } }, T2);
    t('plan oculto: el técnico guarda su parte', r.s === 200, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('plan oculto: lo que guarda el técnico no borra el plan ni el precio especial', r.j.data.items.cpl.planId === 'pv1' && r.j.data.items.cpl.precio === 31000 && r.j.data.items.cpl.dir === 'Calle 3 bis', r.j.data.items.cpl);
    r = await call('POST', '/api/users', { usuario: 'tecplan', nombre: 'Tec Plan', role: 'tecnico', clave: 'tecplan1', permisos: { verPlan: true } }, A);
    t('plan oculto: el administrador puede dárselo a un técnico', r.s === 200 && r.j.user.perms.verPlan === true, r.j);
    const TPL = (await call('POST', '/api/login', { usuario: 'tecplan', clave: 'tecplan1' })).j.token;
    r = await call('GET', '/api/doc/clientes/c01', undefined, TPL);
    t('plan oculto: con el permiso ve el plan, pero no el precio especial', r.s === 200 && r.j.data.items.cpl.planId === 'pv1' && !('precio' in r.j.data.items.cpl), r.j.data.items.cpl);
    r = await call('GET', '/api/doc/planes/pv1', undefined, TPL);
    t('plan oculto: ve el plan, sin precio', r.s === 200 && r.j.exists === true && r.j.data.nombre === 'Con historial' && !('precio' in r.j.data), r);
    r = await call('POST', '/api/login', { usuario: 'tec1', clave: 'pedro1' });
    const rOf = await call('POST', '/api/login', { usuario: 'OFI', clave: 'laura1' });
    t('plan oculto: el permiso viene apagado en el técnico y prendido en la oficina', r.s === 200 && r.j.me.perms.verPlan === false && rOf.j.me.perms.verPlan === true, r.j);
    /* elegir el plan de un abonado por instalar: el técnico recibe la lista de planes (sin precios) y el plan solo de los «por instalar» */
    r = await call('POST', '/api/users', { usuario: 'tecelige', nombre: 'Elena Elige', role: 'tecnico', clave: 'elige123' }, A);
    t('elegir plan: el técnico nuevo trae el permiso prendido de fábrica', r.s === 200 && r.j.user.perms.elegirPlan === true && r.j.user.perms.verPlan === false && r.j.user.perms.precios === false, r.j);
    const TE = (await call('POST', '/api/login', { usuario: 'tecelige', clave: 'elige123' })).j.token;
    r = await call('POST', '/api/users', { usuario: 'tecnoelige', nombre: 'No Elige', role: 'tecnico', clave: 'noelige1', permisos: { elegirPlan: false } }, A);
    t('elegir plan: el administrador se lo puede sacar a un técnico', r.s === 200 && r.j.user.perms.elegirPlan === false, r.j);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpen: { nombre: 'Pablo Pendiente', estado: 'pendiente', dir: 'Calle 9' } } } }, O);
    t('elegir plan: la oficina carga un abonado por instalar sin plan', r.s === 200, r);
    r = await call('GET', '/api/doc/planes/pv1', undefined, TE);
    t('elegir plan: el técnico recibe la lista de planes con nombre y velocidad, sin precio ni historial', r.s === 200 && r.j.exists === true && r.j.data.nombre === 'Con historial' && r.j.data.bajada === 50 && !('precio' in r.j.data) && !('hist' in r.j.data), r);
    r = await call('GET', '/api/sync', undefined, TE);
    t('elegir plan: también en la sincronización, sin precios', r.j.cols.planes.some(d => d.id === 'pv1') && !r.j.cols.planes.some(d => 'precio' in d.data || 'hist' in d.data), r.j.cols.planes);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpen: { planId: 'pv1' } } } }, TE);
    t('elegir plan: el técnico indica el plan de un abonado por instalar', r.s === 200, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('elegir plan: queda guardado para la oficina', r.j.data.items.cpen.planId === 'pv1' && r.j.data.items.cpen.estado === 'pendiente', r.j.data.items.cpen);
    r = await call('GET', '/api/doc/clientes/c01', undefined, TE);
    t('elegir plan: el técnico ve el plan de los por instalar', r.j.data.items.cpen.planId === 'pv1', r.j.data.items.cpen);
    t('elegir plan: pero no el de los clientes ya instalados (ni su precio ni su historial)', r.j.data.items.cpl && !('planId' in r.j.data.items.cpl) && !('precio' in r.j.data.items.cpl) && !r.j.data.items.cv1.hp && !('planId' in r.j.data.items.cv1), [r.j.data.items.cpl, r.j.data.items.cv1]);
    r = await call('GET', '/api/sync', undefined, TE);
    t('elegir plan: ni en la sincronización', r.j.cols.clientes.every(d => Object.values(d.data.items || {}).every(c => c.estado === 'pendiente' || !('planId' in c))) && r.j.cols.clientes.some(d => d.data.items && d.data.items.cpen && d.data.items.cpen.planId === 'pv1'));
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpen: { planId: null } } } }, TE);
    t('elegir plan: puede quitarlo (el cliente todavía no decidió)', r.s === 200, r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpen: { planId: 'pv1', nombre: 'Pablo Pendiente', dir: 'Calle 9 bis' } } } }, TE);
    t('elegir plan: junto con los datos del abonado en el mismo guardado', r.s === 200, r);
    for (const [nom, patch] of [['el precio', { precio: 100 }], ['los servicios', { extras: ['multimedia'] }], ['el ciclo', { ciclo: 2 }], ['desde cuándo se cobra', { desde: '2026-01' }], ['la deuda anterior', { deudaAnt: { m: 5000 } }], ['el historial de planes', { hp: [{ h: '2026-01', planId: 'pv1' }] }], ['un plan con un id inválido', { planId: 'plan con espacios' }], ['un plan que no es texto', { planId: 5 }], ['un plan que es un objeto', { planId: { x: 1 } }]]) {
      r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpen: patch } } }, TE);
      t('elegir plan: no puede cambiar ' + nom + ' ni siquiera en un abonado por instalar', r.s === 403, r);
    }
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpl: { planId: 'pv1', precio: 31000 } } } }, TE);
    t('elegir plan: en un cliente ya instalado no cambia el plan (aunque mande el mismo)', r.s === 200, r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpl: { planId: null } } } }, TE);
    t('elegir plan: ni se lo saca a un cliente ya instalado', r.s === 403, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('elegir plan: el plan y el precio especial de los instalados siguen intactos', r.j.data.items.cpl.planId === 'pv1' && r.j.data.items.cpl.precio === 31000, r.j.data.items.cpl);
    const TNE = (await call('POST', '/api/login', { usuario: 'tecnoelige', clave: 'noelige1' })).j.token;
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpen: { planId: null } } } }, TNE);
    t('elegir plan: con el permiso apagado el técnico no puede cambiarlo', r.s === 403, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, TNE);
    t('elegir plan: ni ve el plan de los por instalar', !('planId' in r.j.data.items.cpen), r.j.data.items.cpen);
    r = await call('GET', '/api/doc/planes/pv1', undefined, TNE);
    t('elegir plan: ni la lista de planes', r.j.exists === false, r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpen: { estado: 'activo' } } } }, O);
    t('elegir plan: la oficina activa al abonado', r.s === 200, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, TE);
    t('elegir plan: ya activo, el técnico deja de ver su plan', !('planId' in r.j.data.items.cpen), r.j.data.items.cpen);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cpen: { planId: null } } } }, TE);
    t('elegir plan: y ya no puede cambiarlo', r.s === 403, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('elegir plan: el plan que había elegido queda para la oficina', r.j.data.items.cpen.planId === 'pv1' && r.j.data.items.cpen.estado === 'activo', r.j.data.items.cpen);
    r = await call('POST', '/api/login', { usuario: 'OFI', clave: 'laura1' });
    t('elegir plan: la oficina trae el permiso prendido', r.j.me.perms.elegirPlan === true, r.j.me.perms);
    const sT2 = await openStream(T2);
    await sleep(200);
    await call('PATCH', '/api/doc/clientes/c01', { data: { items: { csus: { estado: 'activo', corteMora: null } } } }, O);
    await sleep(300);
    const evs = sT2.events.filter(e => e.ev === 'doc' && e.data.coll === 'clientes');
    t('estado: en vivo tampoco le llega el cambio de suspendido a activo', evs.length === 1 && !('estado' in evs[0].data.data.items.csus) && !('corteMora' in evs[0].data.data.items.csus), evs.map(e => e.data.data));
    sT2.close();
    r = await call('GET', '/api/doc/pagos/' + PG, undefined, T);
    t('cobros: el técnico sigue sin poder leer la caja', r.s === 200 && r.j.exists === false, r);
    r = await call('GET', '/api/sync', undefined, T2);
    t('cobros: la sincronización del técnico no trae pagos', r.s === 200 && !('pagos' in r.j.cols));
    r = await call('GET', '/api/mis-cobros', undefined, T2);
    t('cobros: «mis cobros» devuelve solo los suyos', r.s === 200 && r.j.docs.length === 1 && Object.keys(r.j.docs[0].data.items).sort().join() === 'pf5,pf8,pf9,pi1,pi2,pi6,pi8,pp4,pt1,pt2' && r.j.hoy === HOY, r);
    r = await call('GET', '/api/mis-cobros', undefined, T);
    t('cobros: otro técnico no ve los de Marcos', r.s === 200 && r.j.docs.length === 0, r);
    r = await call('GET', '/api/mis-cobros', undefined);
    t('cobros: sin sesión no se accede', r.s === 401, r);
    r = await call('GET', '/api/doc/pagos/' + PG, undefined, O);
    t('cobros: la oficina ve los cobros del técnico con su nombre de usuario', r.s === 200 && r.j.data.items.pt2.por === TEC2_ID && r.j.data.items.pt2.porNombre === 'Marcos' && r.j.data.items.pt2.concepto === 'reclamo', r.j);
    r = await call('PATCH', '/api/doc/pagos/' + PG, { data: { items: { pt2: { anulado: true, anuladoMotivo: 'Error de monto' } } } }, A);
    t('cobros: el administrador puede anular un cobro del técnico', r.s === 200 && r.j.data.items.pt2.anuladoPor, r);
    r = await call('GET', '/api/mis-cobros', undefined, T2);
    t('cobros: el técnico ve que quedó anulado', r.j.docs[0].data.items.pt2.anulado === true, r);

    /* ---- comprobante de las transferencias: quien cobra en la calle tiene que adjuntar la foto ---- */
    const jpg = n => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(n, 7)]).toString('base64');
    const getImg = async (id, tok) => { const x = await fetch(BASE + '/api/comprobante/' + id, { headers: tok ? { authorization: 'Bearer ' + tok } : {} }); const b = Buffer.from(await x.arrayBuffer()); return { s: x.status, ct: x.headers.get('content-type'), n: b.length, magic: b.length > 2 ? b[0].toString(16) + b[1].toString(16) : '' }; };
    r = await PAGO(T2, 'pc0', { c: 'cp1', concepto: 'reclamo', monto: 3000, metodo: 'transferencia' });
    t('comprobante: una transferencia sin foto se rechaza y explica por qué', r.s === 403 && /foto del comprobante/i.test(r.j.error), r);
    r = await PAGO(T2, 'pc0', { c: 'cp1', concepto: 'reclamo', monto: 3000, metodo: 'transferencia', comp: 'aaaaaaaaaaaaaaaaaaaa' });
    t('comprobante: con un número de foto que no existe, tampoco', r.s === 403 && /no sirve|ya se us/i.test(r.j.error), r);
    r = await call('POST', '/api/comprobante', { img: jpg(1500) }, T);
    t('comprobante: quien no puede cobrar no sube fotos', r.s === 403, r);
    r = await call('POST', '/api/comprobante', { img: jpg(1500) });
    t('comprobante: sin sesión no se sube nada', r.s === 401, r);
    r = await call('POST', '/api/comprobante', { img: 'data:image/png;base64,iVBORw0KGgo=' }, T2);
    t('comprobante: solo se aceptan JPEG (la app los reduce antes de subir)', r.s === 400, r);
    r = await call('POST', '/api/comprobante', { img: 'data:image/jpeg;base64,' + Buffer.alloc(3000, 1).toString('base64') }, T2);
    t('comprobante: un archivo que dice ser JPEG pero no lo es, se rechaza', r.s === 400, r);
    r = await call('POST', '/api/comprobante', { img: jpg(470e3) }, T2);
    t('comprobante: una foto enorme se rechaza (pide una más chica)', r.s === 413, r);
    r = await call('POST', '/api/comprobante', { img: jpg(40e3) }, T2);
    t('comprobante: el técnico sube la foto y recibe su número', r.s === 200 && /^[a-f0-9]{20}$/.test(r.j.id), r);
    const C1 = r.j.id;
    r = await PAGO(T2, 'pc1', { c: 'cp1', concepto: 'reclamo', monto: 3000, metodo: 'transferencia', comp: C1 });
    t('comprobante: la transferencia con su foto se registra', r.s === 200, r);
    r = await call('GET', '/api/doc/pagos/' + PG, undefined, A);
    t('comprobante: el cobro guarda el número de la foto y el medio', r.j.data.items.pc1.comp === C1 && r.j.data.items.pc1.metodo === 'transferencia', r.j.data.items.pc1);
    r = await PAGO(T2, 'pc2', { c: 'cp1', concepto: 'reclamo', monto: 3000, metodo: 'transferencia', comp: C1 });
    t('comprobante: la misma foto no sirve para otro cobro', r.s === 403 && /ya se us/i.test(r.j.error), r);
    r = await call('POST', '/api/comprobante', { img: jpg(30e3) }, T2); const C2 = r.j.id;
    r = await call('PATCH', '/api/doc/pagos/' + PG, { data: { items: { pc3: { c: 'cp1', concepto: 'reclamo', monto: 100, fecha: HOY, hora: '12:00', recibo: 'RTpc3', metodo: 'transferencia', comp: C2 }, pc4: { c: 'cp1', concepto: 'reclamo', monto: 100, fecha: HOY, hora: '12:01', recibo: 'RTpc4', metodo: 'transferencia', comp: C2 } } } }, T2);
    t('comprobante: ni dos cobros del mismo lote con una sola foto', r.s === 403, r);
    r = await call('POST', '/api/comprobante', { img: jpg(30e3) }, T2); const C3 = r.j.id;
    r = await PAGO(T2, 'pc5', { c: 'cp1', concepto: 'reclamo', monto: 2500, metodo: 'efectivo', comp: C3 });
    t('comprobante: en efectivo no hace falta foto (y si la mandan, se descarta)', r.s === 200, r);
    r = await call('GET', '/api/doc/pagos/' + PG, undefined, A);
    t('comprobante: el cobro en efectivo no guarda la foto', !('comp' in r.j.data.items.pc5), r.j.data.items.pc5);
    r = await PAGO(T2, 'pc6', { c: 'cp1', concepto: 'reclamo', monto: 2500, metodo: 'cheque' });
    t('comprobante: un medio de pago inventado no sirve para esquivar la foto', r.s === 403 && /medio de pago/i.test(r.j.error), r);
    r = await PAGO(T2, 'pc7', { c: 'cp1', concepto: 'reclamo', monto: 2500, metodo: undefined });
    t('comprobante: tampoco dejarlo sin medio de pago', r.s === 403, r);
    r = await PAGO(T2, 'pc8', { c: 'cp1', concepto: 'reclamo', monto: 3000, metodo: 'transferencia', comp: C3 });
    t('comprobante: una foto subida y sin usar puede usarse en una transferencia', r.s === 200, r);
    let g = await getImg(C1, T2);
    t('comprobante: quien lo cobró ve su foto (imagen JPEG)', g.s === 200 && g.ct === 'image/jpeg' && g.magic === 'ffd8' && g.n > 40e3, g);
    g = await getImg(C1, O);
    t('comprobante: la oficina la ve', g.s === 200 && g.ct === 'image/jpeg', g);
    g = await getImg(C1, A);
    t('comprobante: el administrador la ve', g.s === 200, g);
    g = await getImg(C1, T);
    t('comprobante: otro técnico no puede verla', g.s === 403, g);
    g = await getImg(C1, '');
    t('comprobante: sin sesión no se ve', g.s === 401, g);
    g = await getImg('0123456789abcdef0123', O);
    t('comprobante: un número que no existe da «no encontrado»', g.s === 404, g);
    r = await call('GET', '/api/mis-cobros', undefined, T2);
    t('comprobante: «mis cobros» del técnico trae el número de su foto', r.j.docs.some(d => d.data.items.pc1 && d.data.items.pc1.comp === C1), r.j.docs.length);
    r = await PATCH_PAGO(O, 'pc9', { c: 'cinst', concepto: 'otro', monto: 1000, fecha: HOY, hora: '12:30', recibo: 'ROpc9', metodo: 'transferencia' });
    t('comprobante: a la oficina no se le exige la foto (ve el banco)', r.s === 200, r);
    r = await call('PATCH', '/api/doc/pagos/' + PG, { data: { items: { pc1: { comp: 'bbbbbbbbbbbbbbbbbbbb' } } } }, T2);
    t('comprobante: un cobro ya registrado no admite cambiar la foto', r.s === 403, r);
    /* ---- cobro repartido entre varios medios: la instalación de 65.000 = 50.000 por transferencia + 15.000 en efectivo (un recibo, un registro por medio) ---- */
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cdiv1: { nombre: 'Dora Dividida', estado: 'pendiente', dir: 'Calle 21' }, cdiv2: { nombre: 'Delia Dos', estado: 'pendiente', dir: 'Calle 22' }, cdiv3: { nombre: 'Dario Tres', estado: 'pendiente', dir: 'Calle 23' } } } }, A);
    t('varios medios: la oficina carga tres abonados por instalar', r.s === 200, r);
    r = await call('POST', '/api/comprobante', { img: jpg(20e3) }, T2); const D1 = r.j.id;
    r = await call('POST', '/api/comprobante', { img: jpg(20e3) }, T2); const D2 = r.j.id;
    r = await call('POST', '/api/comprobante', { img: jpg(20e3) }, T2); const D3 = r.j.id;
    const REG = (c, o) => Object.assign({ c, concepto: 'instalacion', fecha: HOY, hora: '13:00' }, o);
    const LOTE = (tok, items) => call('PATCH', '/api/doc/pagos/' + PG, { data: { items } }, tok);
    r = await LOTE(T2, { dv1a: REG('cdiv1', { monto: 50000, metodo: 'transferencia', comp: D1, recibo: 'RTdv1' }), dv1b: REG('cdiv1', { monto: 15000, metodo: 'efectivo', recibo: 'RTdv1' }) });
    t('varios medios: la instalación se cobra 50.000 por transferencia + 15.000 en efectivo', r.s === 200, r);
    r = await call('GET', '/api/doc/pagos/' + PG, undefined, A);
    const dv = r.j.data.items;
    t('varios medios: quedan dos registros del mismo recibo, a nombre del técnico', dv.dv1a && dv.dv1b && dv.dv1a.recibo === 'RTdv1' && dv.dv1b.recibo === 'RTdv1' && dv.dv1a.por === dv.dv1b.por && dv.dv1a.porNombre && dv.dv1a.monto + dv.dv1b.monto === 65000, [dv.dv1a, dv.dv1b]);
    t('varios medios: la foto del comprobante queda en la transferencia y no en el efectivo', dv.dv1a.comp === D1 && !('comp' in dv.dv1b), [dv.dv1a, dv.dv1b]);
    r = await PAGO(T2, 'dv1c', { c: 'cdiv1', recibo: 'RTdv1c' });
    t('varios medios: la instalación repartida cuenta como cobrada (no se cobra otra vez)', r.s === 403 && /ya se le cobró la instalación/.test(r.j.error), r);
    r = await LOTE(T2, { dv2a: REG('cdiv2', { monto: 50000, metodo: 'transferencia', comp: D2, recibo: 'RTdv2' }), dv2b: REG('cdiv2', { monto: 10000, metodo: 'efectivo', recibo: 'RTdv2' }) });
    t('varios medios: si no suman el precio fijo se rechaza y lo explica', r.s === 403 && /65\.000/.test(r.j.error) && /varios medios/.test(r.j.error) && /administrador/.test(r.j.error), r);
    r = await LOTE(T2, { dv2a: REG('cdiv2', { monto: 50000, metodo: 'transferencia', comp: D2, recibo: 'RTdv2' }), dv2b: REG('cdiv2', { monto: 16000, metodo: 'efectivo', recibo: 'RTdv2' }) });
    t('varios medios: tampoco si suman de más', r.s === 403 && /65\.000/.test(r.j.error), r);
    r = await LOTE(T2, { dv2a: REG('cdiv2', { monto: 40000, metodo: 'efectivo', recibo: 'RTdv2' }), dv2b: REG('cdiv2', { monto: 25000, metodo: 'efectivo', recibo: 'RTdv2' }) });
    t('varios medios: el mismo medio dos veces se rechaza', r.s === 403 && /no repetir el medio/.test(r.j.error), r);
    r = await LOTE(T2, { dv2a: REG('cdiv2', { monto: 40000, metodo: 'efectivo', recibo: 'RTdv2' }), dv2b: REG('cdiv2', { monto: 25000, metodo: 'mercadopago', recibo: 'RTdv2x' }) });
    t('varios medios: los medios de un cobro van en el mismo recibo', r.s === 403 && /mismo recibo/.test(r.j.error), r);
    r = await LOTE(T2, { dv2a: REG('cdiv2', { monto: 65000, metodo: 'efectivo', recibo: 'RTdv2' }), dv2b: REG('cdiv2', { monto: 65000, metodo: 'mercadopago', recibo: 'RTdv2y' }) });
    t('varios medios: no se puede cobrar dos instalaciones completas en un mismo lote', r.s === 403, r);
    r = await LOTE(T2, { dv2a: REG('cdiv2', { monto: 70000, metodo: 'efectivo', recibo: 'RTdv2' }), dv2b: REG('cdiv2', { monto: -5000, metodo: 'mercadopago', recibo: 'RTdv2' }) });
    t('varios medios: un monto negativo para que cierre la suma se rechaza', r.s === 403 && /monto/i.test(r.j.error), r);
    r = await LOTE(T2, { dv2a: REG('cdiv2', { monto: 64999.999, metodo: 'efectivo', recibo: 'RTdv2' }), dv2b: REG('cdiv2', { monto: 0.001, metodo: 'mercadopago', recibo: 'RTdv2' }) });
    t('varios medios: tampoco con fracciones de centavo', r.s === 403, r);
    r = await LOTE(T2, { dv2a: REG('cdiv2', { monto: 50000, metodo: 'transferencia', recibo: 'RTdv2' }), dv2b: REG('cdiv2', { monto: 15000, metodo: 'efectivo', recibo: 'RTdv2' }) });
    t('varios medios: la parte en transferencia sin foto se rechaza', r.s === 403 && /foto del comprobante/i.test(r.j.error), r);
    r = await call('GET', '/api/doc/pagos/' + PG, undefined, A);
    t('varios medios: lo rechazado no deja nada registrado (todo o nada)', !Object.values(r.j.data.items).some(p => p.c === 'cdiv2'), Object.values(r.j.data.items).filter(p => p.c === 'cdiv2'));
    r = await LOTE(T2, { dv2a: REG('cdiv2', { monto: 30000, metodo: 'efectivo', recibo: 'RTdv2' }), dv2b: REG('cdiv2', { monto: 20000, metodo: 'mercadopago', recibo: 'RTdv2' }), dv2c: REG('cdiv2', { monto: 15000, metodo: 'transferencia', comp: D2, recibo: 'RTdv2' }) });
    t('varios medios: el servidor admite hasta un medio de cada tipo (3 medios que suman 65.000)', r.s === 200, r);
    r = await LOTE(T2, { dv3a: Object.assign(REG('cinst', { monto: 20000, metodo: 'transferencia', comp: D3, recibo: 'RTdv3' }), { concepto: 'reinstalacion' }), dv3b: Object.assign(REG('cinst', { monto: 15000, metodo: 'efectivo', recibo: 'RTdv3' }), { concepto: 'reinstalacion' }) });
    t('varios medios: la reinstalación (35.000) también se reparte', r.s === 200, r);
    r = await LOTE(T2, { dv4a: Object.assign(REG('cinst', { monto: 20000, metodo: 'efectivo', recibo: 'RTdv4' }), { concepto: 'reinstalacion' }), dv4b: Object.assign(REG('cinst', { monto: 10000, metodo: 'mercadopago', recibo: 'RTdv4' }), { concepto: 'reinstalacion' }) });
    t('varios medios: la reinstalación repartida también tiene que sumar su precio', r.s === 403 && /35\.000/.test(r.j.error), r);
    r = await LOTE(T2, { dv5a: REG('cp1', { concepto: 'reclamo', monto: 3000, metodo: 'efectivo', recibo: 'RTdv5' }), dv5b: REG('cp1', { concepto: 'reclamo', monto: 2000, metodo: 'mercadopago', recibo: 'RTdv5' }) });
    t('varios medios: un reclamo (monto libre) también se puede repartir', r.s === 200, r);
    r = await LOTE(O, { dv6a: REG('cdiv3', { monto: 40000, metodo: 'efectivo', recibo: 'ROdv6' }), dv6b: REG('cdiv3', { monto: 25000, metodo: 'transferencia', recibo: 'ROdv6' }) });
    t('varios medios: la oficina reparte como quiera (sin foto) y también sirve para cobrar la instalación', r.s === 200, r);
    r = await call('GET', '/api/mis-cobros', undefined, T2);
    t('varios medios: «mis cobros» del técnico trae los dos registros del recibo', r.j.docs.some(d => d.data.items.dv1a && d.data.items.dv1b), r.j.docs.length);

    let tope = null;
    for (let i = 0; i < 25 && !tope; i++) { const q = await call('POST', '/api/comprobante', { img: jpg(1500) }, T2); if (q.s !== 200) tope = q; }
    t('comprobante: hay un tope de fotos subidas sin usar (no se llena el servidor)', tope && tope.s === 429, tope);

    /* ---- routers MikroTik: el router manda su lista, el sistema nunca se conecta ni corta ---- */
    const ING = (tok, q, body) => fetch(BASE + '/api/router/ingest?' + q, { method: 'POST', headers: Object.assign({ 'content-type': 'text/plain' }, tok ? { authorization: 'Bearer ' + tok } : {}), body }).then(async x => ({ s: x.status, j: await x.json().catch(() => null) }));
    r = await call('POST', '/api/routers', { nombre: 'ADMIN02', kinds: ['q', 'p', 'd', 'x'] }, O);
    t('routers: la oficina no puede dar de alta routers', r.s === 403, r);
    r = await call('POST', '/api/routers', { nombre: 'ADMIN02', kinds: ['q', 'p', 'd', 'x'] }, A);
    t('routers: el administrador da de alta un router y recibe el token una sola vez', r.s === 200 && /^r[0-9a-f]{10}\.[A-Za-z0-9_-]{30,}$/.test(r.j.token) && r.j.router.kinds.join() === 'd,p,q', r);
    const RT = r.j.router.id, RTOK = r.j.token;
    r = await call('POST', '/api/routers', { nombre: 'admin02' }, A);
    t('routers: no deja repetir el nombre (aunque cambien las mayúsculas)', r.s === 409, r);
    r = await call('GET', '/api/routers', undefined, A);
    t('routers: la lista no trae el token ni su huella', r.s === 200 && r.j.routers.length === 1 && !JSON.stringify(r.j).includes(RTOK.split('.')[1]) && !('th' in r.j.routers[0]) && r.j.routers[0].hayDatos === false, r);
    r = await call('GET', '/api/routers', undefined, O);
    t('routers: la oficina no ve la lista', r.s === 403, r);
    r = await ING(null, 'run=a1&part=1&fin=1', 'Q\tx\t10.0.0.1\t');
    t('routers: sin token no se puede mandar nada', r.s === 401, r);
    r = await ING(RT + '.malaclave', 'run=a1&part=1&fin=1', 'Q\tx\t10.0.0.1\t');
    t('routers: con un token equivocado tampoco', r.s === 401, r);
    r = await ING(RTOK, 'run=run1&part=1', '#\tADMIN02\t7.15.1\nQ\tJuan Perez\t10.10.0.5/32\t20000000/20000000\tfalse\tnone\tcalle 1\nQ\tRango\t10.20.0.0/24,10.30.0.0/24\t5M/5M\tfalse\tnone\t\nP\tmaria\tpppoe\tplan20\t10.50.0.7\tfalse\tMaría Gómez\nF\tplan20\t20M/20M\nbasura sin formato\nD\t10.40.0.9\tAA:BB:CC:DD:EE:FF\tdhcp1\tfalse\tPedro Díaz\n');
    t('routers: acepta una tanda y cuenta los registros (ignora la basura)', r.s === 200 && r.j.registros === 5 && r.j.ignorados === 1, r);
    r = await call('GET', '/api/routers/' + RT + '/items', undefined, A);
    t('routers: mientras la corrida no termina no hay lista', r.s === 200 && r.j.lines.length === 0 && r.j.router.hayDatos === false, r);
    r = await ING(RTOK, 'run=run1&part=3&fin=1', '#\tfin\n');
    t('routers: si faltan tandas no da por terminada la corrida', r.s === 409, r);
    r = await ING(RTOK, 'run=run1&part=2&fin=1', 'Q\tOtro\t10.10.0.6\t10M/10M\ttrue\tnone\t' + '\n#\tfin\n');
    t('routers: al cerrar la corrida queda la lista completa', r.s === 200 && r.j.total === 6, r);
    r = await call('GET', '/api/routers/' + RT + '/items', undefined, A);
    t('routers: el administrador lee los registros tal cual', r.s === 200 && r.j.lines.length === 6 && r.j.lines.some(l => l[0] === 'P' && l[1] === 'maria' && l[4] === '10.50.0.7') && r.j.lines.some(l => l[0] === 'D' && l[2] === 'AA:BB:CC:DD:EE:FF'), r.j.lines);
    t('routers: guarda el nombre y la versión del router', r.j.router.ident === 'ADMIN02' && r.j.router.ros === '7.15.1' && r.j.router.hayDatos === true && r.j.router.visto > 0, r.j.router);
    r = await ING(RTOK, 'run=run2&part=1', 'Q\tNuevo\t10.0.0.9\t1M/1M\tfalse\tnone\t\n');
    r = await call('GET', '/api/routers/' + RT + '/items', undefined, A);
    t('routers: una corrida a medio hacer no pisa la lista anterior', r.j.lines.length === 6, r.j.lines.length);
    r = await ING(RTOK, 'run=run2&part=2&fin=1', 'Q\tNuevo2\t10.0.0.10\t1M/1M\tfalse\tnone\t\n#\tfin\n');
    r = await call('GET', '/api/routers/' + RT + '/items', undefined, A);
    t('routers: al terminar la nueva corrida reemplaza la anterior', r.j.lines.length === 2 && r.j.lines[0][1] === 'Nuevo', r.j.lines);
    r = await ING(RTOK, 'run=bad run&part=1', 'Q\tx\t1\t');
    t('routers: rechaza una corrida con datos inválidos', r.s === 400, r);
    r = await ING(RTOK, 'run=r9&part=1', 'Q\t' + 'x'.repeat(50000));
    t('routers: rechaza una tanda enorme', r.s === 413, r.s);
    r = await call('GET', '/api/doc/routers/' + RT, undefined, A);
    t('routers: los datos del router no son un documento más (no salen por la sincronización)', r.s === 400, r);
    r = await call('GET', '/api/sync', undefined, A);
    t('routers: ni aparecen en la sincronización', r.s === 200 && !('routers' in r.j.cols));
    r = await call('POST', '/api/routers/' + RT + '/token', {}, A);
    const RTOK2 = r.j.token;
    t('routers: se puede generar un token nuevo', r.s === 200 && RTOK2 !== RTOK && RTOK2.startsWith(RT + '.'), r);
    {
      const filas = []; for (let i = 0; i < 6000; i++) filas.push('Q\tCliente ' + i + '\t10.' + (i >> 8) + '.' + (i & 255) + '.1/32\t20M/20M\tfalse\tnone\tcomentario ' + i);
      const t0 = Date.now(); let ok = true, n = 0;
      for (let i = 0; i < filas.length; i += 40) { n++; const x = await ING(RTOK2, 'run=grande&part=' + n + (i + 40 >= filas.length ? '&fin=1' : ''), filas.slice(i, i + 40).join('\n') + '\n'); if (x.s !== 200) { ok = false; break; } }
      r = await call('GET', '/api/routers/' + RT + '/items', undefined, A);
      t('routers: una lista grande (6.000 registros en 150 tandas) entra completa y se lee entera', ok && n === 150 && r.s === 200 && r.j.lines.length === 6000 && r.j.router.total === 6000 && r.j.lines[5999][1] === 'Cliente 5999', [ok, n, r.s, r.j && r.j.lines && r.j.lines.length]);
      t('routers: y no tarda una eternidad', Date.now() - t0 < 60000, Date.now() - t0);
    }
    r = await ING(RTOK, 'run=r5&part=1&fin=1', '#\tfin\n');
    t('routers: el token anterior deja de valer', r.s === 401, r);
    r = await ING(RTOK2, 'run=r5&part=1&fin=1', '#\tfin\n');
    t('routers: el nuevo token sí', r.s === 200, r);
    r = await call('PATCH', '/api/routers/' + RT, { nombre: 'ADMIN02 principal', kinds: ['q'] }, A);
    t('routers: se puede renombrar y cambiar qué lee', r.s === 200 && r.j.router.nombre === 'ADMIN02 principal' && r.j.router.kinds.join() === 'q', r);
    r = await call('DELETE', '/api/routers/' + RT, undefined, O);
    t('routers: la oficina no puede borrarlo', r.s === 403, r);
    r = await call('DELETE', '/api/routers/' + RT, undefined, A);
    t('routers: el administrador lo borra', r.s === 200, r);
    r = await ING(RTOK2, 'run=r6&part=1&fin=1', '#\tfin\n');
    t('routers: borrado el router su token ya no sirve', r.s === 401, r);

    /* ---- datos y permisos ---- */
    r = await call('PUT', '/api/doc/planes/p1', { data: { nombre: 'Hogar 100', bajada: 100, subida: 50, precio: 20000 } }, A);
    t('admin crea plan', r.s === 200 && r.j.data.precio === 20000, r);
    r = await call('PUT', '/api/doc/planes/p2', { data: { nombre: 'Hack', precio: 1 } }, O);
    t('oficina no crea planes', r.s === 403, r);
    r = await call('PUT', '/api/doc/ajustes/general', { data: { empresa: 'YAPUR.NET', diaVenc: 10, servicios: [{ id: 'multimedia', nombre: 'Multimedia', precio: 15000, activo: true }], perfiles: [{ id: 'falso' }] } }, A);
    t('admin guarda ajustes', r.s === 200, r);
    r = await call('PUT', '/api/doc/ajustes/general', { data: { empresa: 'Hack' } }, O);
    t('oficina no cambia ajustes', r.s === 403, r);

    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cli1: { nombre: 'Ana', tel: '3844000000', dni: '30111222', planId: 'p1', precio: null, lat: -28.46, lng: -62.83, estado: 'activo' }, cli2: { nombre: 'Beto', planId: 'p1', precio: 15000 } } } }, O);
    t('oficina da de alta clientes', r.s === 200, r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cli3: { nombre: 'Carla' } } } }, T);
    t('técnico no da de alta clientes', r.s === 403, r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cli1: { precio: 1 } } } }, T);
    t('técnico no cambia el precio de un cliente', r.s === 403, r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cli1: { nombre: 'Ana', tel: '3844000000', dni: '30111222', planId: 'p1', precio: null, lat: -28.5, lng: -62.9, estado: 'activo', nodo: 'Torre 2' } } } }, T);
    t('técnico sí actualiza ubicación y datos técnicos (aunque mande el objeto completo)', r.s === 200, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('merge conserva los otros clientes del lote', r.j.data.items.cli2 && r.j.data.items.cli1.lat === -28.5 && r.j.data.items.cli1.nodo === 'Torre 2' && r.j.data.items.cli1.dni === '30111222', r.j);
    r = await call('GET', '/api/doc/clientes/c01', undefined, T);
    t('técnico no recibe el precio especial; el DNI solo si se lo dieron', r.j.data.items.cli1.dni === '30111222' && !('precio' in r.j.data.items.cli2) && r.j.data.items.cli1.tel === '3844000000', r.j);
    r = await call('GET', '/api/doc/planes/p1', undefined, T);
    t('técnico no recibe los planes', r.j.exists === false && r.j.data === null, r.j);
    r = await call('GET', '/api/doc/ajustes/general', undefined, T);
    t('ajustes: perfiles virtuales, sin claves, sin precios de servicios', Array.isArray(r.j.data.perfiles) && r.j.data.perfiles.length === 6 && !r.j.data.perfiles.some(p => p.hash || p.salt || p.pin) && !('precio' in r.j.data.servicios[0]) && !r.j.data.perfiles.some(p => p.id === 'falso'), r.j);
    r = await call('GET', '/api/doc/ajustes/general', undefined, A);
    t('administrador sí ve precios de servicios', r.j.data.servicios[0].precio === 15000);

    /* ---- pagos ---- */
    r = await call('GET', '/api/doc/pagos/2026-s01', undefined, T);
    t('técnico no lee pagos', r.s === 200 && r.j.exists === false && r.j.data === null, r);
    r = await call('PATCH', '/api/doc/pagos/2026-s01', { data: { items: { pg1: { c: 'cli1', concepto: 'mensualidad', per: '2026-10', monto: 20000, fecha: '2026-10-05', recibo: 'R1', por: 'FALSO' } } } }, T);
    t('técnico no registra pagos', r.s === 403, r);
    r = await call('PATCH', '/api/doc/pagos/2026-s01', { data: { items: { pg1: { c: 'cli1', concepto: 'mensualidad', per: '2026-10', monto: 20000, fecha: '2026-10-05', recibo: 'R1', por: 'FALSO' } } } }, O);
    t('oficina registra pago', r.s === 200 && r.j.data.items.pg1.por === OFI_ID, r);
    r = await call('PATCH', '/api/doc/pagos/2026-s01', { data: { items: { pg1: { monto: 1 } } } }, O);
    t('un pago registrado no se edita', r.s === 403, r);
    r = await call('PATCH', '/api/doc/pagos/2026-s01', { data: { items: { pg1: { anulado: true, anuladoMotivo: 'error' } } } }, O);
    t('oficina sin permiso de anular no puede', r.s === 403, r);
    r = await call('PATCH', '/api/doc/pagos/2026-s01', { data: { items: { pg1: { anulado: true, anuladoMotivo: 'error', anuladoFecha: '2026-10-06', anuladoPor: 'FALSO' } } } }, A);
    t('admin anula y queda su nombre', r.s === 200 && r.j.data.items.pg1.anuladoPor !== 'FALSO', r);
    r = await call('PATCH', '/api/doc/pagos/2026-s01', { data: { items: { pg1: { anulado: false } } } }, A);
    t('un recibo anulado no se reactiva', r.s === 403, r);
    r = await call('PUT', '/api/doc/pagos/2026-s01', { data: { items: {} } }, A);
    t('pagos: no se reemplaza un lote entero', r.s === 400, r);

    /* cambiar permisos de la oficina: ahora puede anular */
    r = await call('PATCH', '/api/users/' + OFI_ID, { permisos: { anular: true } }, A);
    t('admin da permiso de anular', r.s === 200 && r.j.user.perms.anular === true, r);
    r = await call('PATCH', '/api/doc/pagos/2026-s01', { data: { items: { pg2: { c: 'cli2', concepto: 'mensualidad', per: '2026-10', monto: 15000, fecha: '2026-10-07', recibo: 'R2' } } } }, O);
    r = await call('PATCH', '/api/doc/pagos/2026-s01', { data: { items: { pg2: { anulado: true, anuladoMotivo: 'prueba', anuladoFecha: '2026-10-07' } } } }, O);
    t('oficina con permiso anula', r.s === 200 && r.j.data.items.pg2.anuladoPor === OFI_ID, r);

    /* ---- sincronización ---- */
    r = await call('GET', '/api/sync', undefined, T);
    t('sync técnico: sin pagos', r.s === 200 && !('pagos' in r.j.cols) && r.j.cols.clientes.length === 1 && r.j.cols.planes.length === 0, Object.keys(r.j.cols || {}));
    r = await call('GET', '/api/sync', undefined, O);
    t('sync oficina: con pagos', r.j.cols.pagos && r.j.cols.pagos[0].data.items.pg1, r.j && Object.keys(r.j.cols || {}));

    /* ---- borrar planes: solo el administrador y solo si ningún cliente lo usa ---- */
    r = await call('PUT', '/api/doc/planes/pdel', { data: { nombre: 'Plan sin uso', bajada: 10, subida: 5, precio: 9000 } }, A);
    t('borrar plan: se crea un plan de prueba sin clientes', r.s === 200, r);
    const dsO = await openStream(O), dsT = await openStream(T);
    await sleep(200);
    r = await call('DELETE', '/api/doc/planes/pdel', undefined, O);
    t('borrar plan: la oficina no puede', r.s === 403 && /administrador/i.test(r.j.error), r);
    r = await call('DELETE', '/api/doc/planes/pdel', undefined, T);
    t('borrar plan: el técnico no puede', r.s === 403, r);
    r = await call('DELETE', '/api/doc/planes/pdel');
    t('borrar plan: sin sesión no puede', r.s === 401, r);
    r = await call('GET', '/api/doc/planes/pdel', undefined, A);
    t('borrar plan: tras los intentos rechazados el plan sigue', r.j.exists === true, r);
    r = await call('DELETE', '/api/doc/planes/p1', undefined, A);
    t('borrar plan: no deja si lo usan clientes activos', r.s === 409 && /Hogar 100/.test(r.j.error) && /2 clientes/.test(r.j.error) && /Desactivalo/.test(r.j.error), r);
    r = await call('GET', '/api/doc/planes/p1', undefined, A);
    t('borrar plan: el plan en uso sigue intacto', r.j.exists === true && r.j.data.precio === 20000, r);
    r = await call('DELETE', '/api/doc/clientes/c01', undefined, A);
    t('borrar: solo se pueden borrar planes (los clientes no)', r.s === 400, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('borrar: los clientes siguen ahí tras el intento', r.j.exists === true && r.j.data.items.cli1, r);
    r = await call('DELETE', '/api/doc/planes/noexiste', undefined, A);
    t('borrar plan: uno que no existe da 404', r.s === 404, r);

    /* un plan que solo figura en un cliente dado de baja */
    await call('PUT', '/api/doc/planes/pbaja', { data: { nombre: 'Plan viejo', bajada: 5, subida: 2, precio: 5000 } }, A);
    await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cliB: { nombre: 'Ex cliente', planId: 'pbaja', estado: 'baja' } } } }, O);
    r = await call('DELETE', '/api/doc/planes/pbaja', undefined, A);
    t('borrar plan: tampoco si lo tiene un cliente dado de baja', r.s === 409 && /1 cliente dado de baja/.test(r.j.error), r);
    await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cliB: { planId: 'p1' } } } }, O);
    r = await call('DELETE', '/api/doc/planes/pbaja', undefined, A);
    t('borrar plan: al quedar sin clientes se puede borrar', r.s === 200 && r.j.ok === true && r.j.op === 'delete', r);

    /* un plan que solo figura en el historial de precios de un cliente (lo que pagó antes) */
    await call('PUT', '/api/doc/planes/phist', { data: { nombre: 'Plan de antes', bajada: 5, subida: 2, precio: 6000 } }, A);
    await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cliH: { nombre: 'Con historial', planId: 'p1', hp: [{ h: '2026-01', planId: 'phist', precio: 6000 }] } } } }, O);
    r = await call('DELETE', '/api/doc/planes/phist', undefined, A);
    t('borrar plan: tampoco si figura en el historial de precios de un cliente', r.s === 409 && /historial de precios de 1 cliente/.test(r.j.error), r);
    await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cliH: { hp: [] } } } }, O);
    r = await call('DELETE', '/api/doc/planes/phist', undefined, A);
    t('borrar plan: sin referencias en el historial se puede borrar', r.s === 200, r);

    r = await call('DELETE', '/api/doc/planes/pdel', undefined, A);
    t('borrar plan: el administrador borra el plan sin uso', r.s === 200 && r.j.ok === true && r.j.op === 'delete' && r.j.seq > 0, r);
    r = await call('GET', '/api/doc/planes/pdel', undefined, A);
    t('borrar plan: ya no existe', r.j.exists === false, r);
    r = await call('DELETE', '/api/doc/planes/pdel', undefined, A);
    t('borrar plan: borrarlo dos veces da 404, no rompe', r.s === 404, r);
    r = await call('GET', '/api/sync', undefined, O);
    t('borrar plan: ya no viaja en la sincronización', r.j.cols.planes.length === 2 && !r.j.cols.planes.some(x => ['pdel', 'pbaja', 'phist'].includes(x.id)), r.j.cols.planes.map(x => x.id));
    await sleep(200);
    const evO = dsO.events.filter(e => e.ev === 'doc' && e.data.coll === 'planes' && e.data.op === 'delete').map(e => e.data.id);
    const evT = dsT.events.filter(e => e.ev === 'doc' && e.data.coll === 'planes' && e.data.op === 'delete').map(e => e.data.id);
    t('borrar plan: el borrado llega en vivo a la oficina (una vez por plan) y no al técnico, que no ve los planes', ['pbaja', 'phist', 'pdel'].every(id => evO.filter(x => x === id).length === 1) && evT.length === 0, [evO, evT]);
    t('borrar plan: ningún intento rechazado se anunció', !dsO.events.some(e => e.ev === 'doc' && e.data.coll === 'planes' && e.data.id === 'p1'), dsO.events.length);
    dsO.close(); dsT.close();

    /* ---- tiempo real ---- */
    const sO = await openStream(O), sT = await openStream(T);
    await sleep(200);
    t('stream abre y saluda', sO.status === 200 && sO.events.some(e => e.ev === 'hello'));
    t('el WebSocket saluda con el número de cambio actual', sO.events.find(e => e.ev === 'hello') && typeof sO.events.find(e => e.ev === 'hello').data.seq === 'number');
    sO.ws.send('ping'); await sleep(200);
    t('el «ping» se contesta «pong» sin pasar por el servidor', sO.events.pong === 1, sO.events.pong);
    const mal = await openStream(O, 'ticket-falso'); await sleep(300);
    t('con un ticket inválido el WebSocket no se abre', mal.status === 0 && mal.ws.readyState !== 1 && !mal.events.length, [mal.status, mal.ws.readyState]);
    const viejo = await openSSE(O); await sleep(200);
    t('las versiones viejas de la app siguen conectando por SSE', viejo.status === 200 && viejo.events.some(e => e.ev === 'hello'));
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cli2: { nombre: 'Beto', planId: 'p1', precio: 15000, nodo: 'Torre 9' } } } }, O);
    await sleep(200);
    const dO = sO.events.filter(e => e.ev === 'doc' && e.data.coll === 'clientes'), dT = sT.events.filter(e => e.ev === 'doc' && e.data.coll === 'clientes');
    t('el cambio llega en vivo a los dos', dO.length === 1 && dT.length === 1 && dO[0].data.data.items.cli2.nodo === 'Torre 9', [dO.length, dT.length]);
    t('en vivo, el técnico no recibe el precio', !('precio' in dT[0].data.data.items.cli2) && dO[0].data.data.items.cli2.precio === 15000, dT);
    t('seq coincide con la respuesta', dO[0].data.seq === r.j.seq, [dO[0].data.seq, r.j.seq]);
    r = await call('PATCH', '/api/doc/pagos/2026-s01', { data: { items: { pg3: { c: 'cli1', concepto: 'mensualidad', per: '2026-11', monto: 20000, fecha: '2026-11-05', recibo: 'R3' } } } }, O);
    await sleep(200);
    t('los pagos en vivo solo llegan a quien puede verlos', sO.events.filter(e => e.ev === 'doc' && e.data.coll === 'pagos').length === 1 && sT.events.filter(e => e.ev === 'doc' && e.data.coll === 'pagos').length === 0);
    r = await call('POST', '/api/stream', {}, T);
    r = await fetch(BASE + '/api/stream?t=reusado');
    t('ticket inválido rechazado', r.status === 401);

    /* permisos en vivo */
    r = await call('PATCH', '/api/users/' + TEC_ID, { permisos: { dni: false, elegirPlan: false } }, A);
    await sleep(200);
    t('cambio de permisos llega al usuario (evento me)', sT.events.some(e => e.ev === 'me' && e.data.perms.dni === false));
    r = await call('GET', '/api/doc/clientes/c01', undefined, T);
    t('sin permiso de DNI, el servidor deja de enviarlo', r.j.data.items.cli1 && !('dni' in r.j.data.items.cli1), r.j);
    t('y la lista de perfiles se actualiza para todos', sO.events.some(e => e.ev === 'doc' && e.data.coll === 'ajustes'));

    /* ---- desactivar ---- */
    r = await call('PATCH', '/api/users/' + TEC_ID, { activo: false }, A);
    await sleep(300);
    t('desactivar expulsa la sesión en vivo', sT.events.some(e => e.ev === 'kick'));
    r = await call('GET', '/api/sync', undefined, T);
    t('token del desactivado deja de funcionar', r.s === 401, r);
    r = await call('POST', '/api/login', { usuario: 'tec1', clave: 'pedro1' });
    t('el desactivado no puede entrar', r.s === 401 && /desactivado/.test(r.j.error), r);
    r = await call('PATCH', '/api/users/' + (await call('GET', '/api/users', undefined, A)).j.users.find(u => u.usuario === 'mauro').id, { activo: false }, A);
    t('no se puede desactivar al único administrador', r.s === 400, r);
    sO.close(); sT.close(); viejo.close();

    /* ---- claves ---- */
    r = await call('POST', '/api/me/clave', { actual: 'incorrecta', nueva: 'nueva123' }, O);
    t('cambio de clave propia exige la actual', r.s === 403, r);
    r = await call('POST', '/api/me/clave', { actual: 'laura1', nueva: 'laura2' }, O);
    t('cambio de clave propia', r.s === 200, r);
    r = await call('POST', '/api/login', { usuario: 'ofi', clave: 'laura2' });
    t('entra con la clave nueva', r.s === 200);
    r = await call('POST', '/api/users/' + OFI_ID + '/clave', { clave: 'laura3' }, A);
    r = await call('GET', '/api/sync', undefined, O);
    t('reset de clave por el admin cierra sus sesiones', r.s === 401, r);

    /* ---- freno de intentos ---- */
    let last;
    for (let i = 0; i < 6; i++) last = await call('POST', '/api/login', { usuario: 'ofi', clave: 'mal' + i });
    t('freno tras varios intentos fallidos', last.s === 429, last);
    r = await call('POST', '/api/login', { usuario: 'ofi', clave: 'laura3' });
    t('aun con la clave buena queda frenado un rato', r.s === 429, r);
    r = await call('POST', '/api/login', { usuario: 'mauro', clave: 'claveSegura1' });
    t('otro usuario no se ve afectado', r.s === 200, r);

    /* ---- copia y restauración (formato propio y formato anterior) ---- */
    r = await call('GET', '/api/backup', undefined, A);
    t('copia completa descargable', r.s === 200 && r.j.docs.length >= 4 && r.j.users.length === 7, r.j && [r.j.docs && r.j.docs.length, r.j.users && r.j.users.length]);
    const backup = r.j;
    const legacy = { app: 'yapur-legacy', v: 1, docs: [
      { coll: 'clientes', id: 'c05', data: { items: { x1: { nombre: 'Legacy 1' }, x2: { nombre: 'Legacy 2' } } } },
      { coll: 'planes', id: 'pz', data: { nombre: 'Plan Z', precio: 1 } },
      { coll: 'ajustes', id: 'general', data: { empresa: 'YAPUR.NET', perfiles: [{ id: 'abc123', nombre: 'Marcos Gómez', base: 'tecnico', activo: true, pin: 'x', salt: 'y', permisos: { dni: true } }, { id: 'def456', nombre: 'Sandra', base: 'oficina', activo: false }] } },
      { coll: 'pagos', id: '2026-s02', data: { items: { q1: { c: 'x1', monto: 5 } } } },
      { coll: 'hack', id: 'z', data: {} }
    ] };
    r = await call('POST', '/api/restore', legacy, A);
    t('restaura copia de la versión anterior', r.s === 200 && r.j.docs === 4 && r.j.usuarios.length === 2 && r.j.usuarios[0].usuario === 'marcos.gomez' && r.j.usuarios[0].clave.length === 8, r);
    const temp = r.j.usuarios[0];
    r = await call('POST', '/api/login', { usuario: 'mauro', clave: 'claveSegura1' });
    t('el administrador sigue entrando después de restaurar', r.s === 200, r);
    const A2 = r.j.token;
    r = await call('GET', '/api/doc/ajustes/general', undefined, A2);
    t('perfiles viejos pasaron a usuarios con el mismo id', r.j.data.perfiles.some(p => p.id === 'abc123' && p.base === 'tecnico' && p.permisos.dni === true) && r.j.data.perfiles.some(p => p.id === 'def456' && p.activo === false), r.j.data.perfiles);
    r = await call('POST', '/api/login', { usuario: temp.usuario, clave: temp.clave });
    t('el técnico migrado entra con su clave provisoria', r.s === 200 && r.j.me.id === 'abc123', r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A2);
    t('restaurar reemplaza los datos anteriores', r.j.exists === false);
    r = await call('POST', '/api/restore', backup, A2);
    t('restaura una copia propia (usuarios y claves incluidos)', r.s === 200 && r.j.usuarios.length === 0, r);
    r = await call('POST', '/api/login', { usuario: 'mauro', clave: 'claveSegura1' });
    t('después de restaurar la copia propia, el admin entra', r.s === 200, r);
    let A3 = r.j.token;
    r = await call('GET', '/api/doc/clientes/c01', undefined, A3);
    t('datos recuperados', r.j.exists && r.j.data.items.cli1.nombre === 'Ana', r.j);
    r = await call('GET', '/api/backups', undefined, A3);
    t('copias guardadas: «antes de restaurar» y la diaria', r.s === 200 && r.j.copias.some(c => c.name.startsWith('antes-de-restaurar')) && r.j.copias.every(c => c.bytes > 100), r.j);
    r = await call('GET', '/api/backups', undefined, O);
    t('oficina no ve las copias', r.s === 403 || r.s === 401, r);
    r = await call('POST', '/api/backups/restore', { name: '../etc' }, A3);
    t('nombre de copia raro rechazado', r.s === 400, r);
    await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cliZ: { nombre: 'Zeta' } } } }, A3);
    await sleep(400);
    r = await call('GET', '/api/backups', undefined, A3);
    const daily = (r.j.copias || []).find(c => /^yapur-\d{4}-\d{2}-\d{2}$/.test(c.name));
    t('copia diaria automática creada', !!daily, r.j);
    await sleep(2600);
    await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cliY: { nombre: 'Y' } } } }, A3);
    await sleep(600);
    r = await call('GET', '/api/backups', undefined, A3);
    t('la segunda copia del día se hace más tarde', (r.j.copias || []).some(c => /^yapur-\d{4}-\d{2}-\d{2}b$/.test(c.name)), r.j);
    r = await call('POST', '/api/backups/restore', { name: (r.j.copias.find(c => /b$/.test(c.name)) || {}).name }, A3);
    t('y se puede restaurar', r.s === 200, r);
    r = await call('POST', '/api/login', { usuario: 'mauro', clave: 'claveSegura1' });
    A3 = r.j.token;
    r = await call('GET', '/api/backups', undefined, A3);
    const antes = (r.j.copias || []).filter(c => c.name.startsWith('antes-de-restaurar')).sort((a, b) => a.name.localeCompare(b.name))[0];
    r = await call('POST', '/api/backups/restore', { name: antes.name }, A3);
    t('restaurar una copia guardada por el servidor', r.s === 200, r);
    r = await call('POST', '/api/login', { usuario: 'mauro', clave: 'claveSegura1' });
    t('después de restaurar desde el servidor, el admin entra', r.s === 200, r);
    const A4 = r.j.token;
    r = await call('GET', '/api/doc/clientes/c01', undefined, A4);
    t('la copia del servidor trae los datos de entonces (sin Zeta)', r.j.exists && r.j.data.items.cli1 && !r.j.data.items.cliZ, r.j);
    r = await call('GET', '/api/backup', undefined, A4);
    t('la copia propia vuelve a bajarse', r.s === 200 && r.j.docs.length >= 4);

    /* ---- seguridad básica ---- */
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cli1: { '__proto__': { polluted: true }, nombre: 'Ana' } } } }, A4);
    t('prototype pollution no afecta al servidor', ({}).polluted === undefined && r.s === 200);
    r = await call('GET', '/api/doc/hack/x', undefined, A4);
    t('colecciones desconocidas rechazadas', r.s === 400, r);
    r = await call('GET', '/api/doc/clientes/..%2f..%2fetc', undefined, A4);
    t('ids raros rechazados', r.s === 400, r);
    const st = await fetch(BASE + '/..%2f..%2fetc%2fpasswd');
    t('no se sale de la carpeta pública', st.status === 403 || st.status === 404, st.status);
    const big = await fetch(BASE + '/api/doc/clientes/c01', { method: 'PATCH', headers: { authorization: 'Bearer ' + A4, 'content-type': 'application/json' }, body: JSON.stringify({ data: { items: { z: { x: 'a'.repeat(2.2e6) } } } }) }).catch(() => ({ status: 0 }));
    t('pedidos enormes rechazados', big.status === 413 || big.status === 0, big.status);
    const pre = await fetch(BASE + '/api/sync', { method: 'OPTIONS' });
    t('CORS preflight para la app Android', pre.status === 204 && pre.headers.get('access-control-allow-origin') === '*');
    const h = await fetch(BASE + '/healthz');
    t('healthz', h.status === 200);

    /* ---- reinicio del servidor: los datos, las sesiones y el orden de cambios sobreviven ---- */
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cliP: { nombre: 'Persistente' } } } }, A4);
    const seqAntes = r.j.seq;
    await srv.stop(true);
    srv = await start(realFile ? { dir: dataDir, vars } : { code, dir: dataDir, vars });
    BASE = srv.base;
    r = await call('GET', '/api/doc/clientes/c01', undefined, A4);
    t('después de reiniciar, la sesión y los datos siguen', r.s === 200 && r.j.exists && r.j.data.items.cliP && r.j.data.items.cliP.nombre === 'Persistente', r);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cliQ: { nombre: 'Después' } } } }, A4);
    t('el número de cambio nunca vuelve atrás tras un reinicio', r.s === 200 && r.j.seq > seqAntes, [seqAntes, r.j.seq]);
    r = await call('POST', '/api/login', { usuario: 'ofi', clave: 'laura3' });
    t('el freno de intentos sobrevive al reinicio (no se esquiva esperando)', r.s === 429, r);
    r = await call('POST', '/api/login', { usuario: 'mauro', clave: 'claveSegura1' });
    t('la clave sigue valiendo tras reiniciar', r.s === 200, r);
    /* consumo del día: qué pidió más (sin ids sueltos en los nombres) y cuánto estuvo encendida la base */
    const TMAURO = (await call('POST', '/api/login', { usuario: 'mauro', clave: 'claveSegura1' })).j.token;
    r = await call('GET', '/api/uso', undefined, TMAURO);
    t('el administrador ve el consumo del día: pedidos por tipo y tiempo encendido', r.s === 200 && r.j.total >= 3 && r.j.pedidos.some(x => x.k === 'POST /api/login' && x.n >= 1) && r.j.despierto >= 0 && r.j.gbs >= 0 && r.j.ws >= 0 && r.j.sse >= 0 && r.j.routersPing >= 0, r.j);
    r = await call('GET', '/api/uso', undefined, TPL);
    t('un técnico no ve el consumo del servidor', r.s === 403 || r.s === 401, r);
    r = await call('GET', '/api/uso');
    t('sin sesión tampoco', r.s === 401, r);
    t('sin errores en el registro del servidor', !/Uncaught|\bERROR\b|✘/.test(srv.log()), srv.log().split('\n').filter(l => /Uncaught|ERROR|✘/.test(l)).slice(0, 5));
  } catch (e) {
    failN++; console.log('FAIL excepción', e);
  } finally {
    await srv.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    console.log(`\n${okN} ok, ${failN} con fallas`);
    if (failN) console.log('--- log del servidor ---\n' + srv.log().slice(-4000));
    process.exit(failN ? 1 : 0);
  }
})();
