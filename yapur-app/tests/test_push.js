'use strict';
/* Avisos push al celular: alta de celulares, cifrado (RFC 8291) y firma (RFC 8292) comprobados con una implementación independiente, a quién le llega
   el aviso «ONU conectada», que el que hizo el cambio no lo recibe, celulares caídos, límite y direcciones no permitidas. */
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), crypto = require('crypto');
const { start } = require('./harness');
let BASE = '', okN = 0, failN = 0;
const t = (name, cond, extra) => { if (cond) { okN++; console.log('ok   ' + name); } else { failN++; console.log('FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 400) : '')); } };
async function call(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* sin cuerpo */ }
  return { s: r.status, j };
}
const b64u = b => Buffer.from(b).toString('base64url');
/* un «celular»: sus claves y su dirección en el servicio de avisos (acá, un servidor de mentira en esta misma máquina) */
function celular(port, nombre) {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  return { ecdh, auth: crypto.randomBytes(16), ep: 'http://127.0.0.1:' + port + '/' + nombre, recibidos: [], estado: 201 };
}
const sub = c => ({ endpoint: c.ep, keys: { p256dh: b64u(c.ecdh.getPublicKey()), auth: b64u(c.auth) }, ua: 'Chrome de prueba' });
/* descifra con la receta del RFC 8291, escrita aparte de la del servidor */
function descifrar(c, cuerpo) {
  const salt = cuerpo.subarray(0, 16), rs = cuerpo.readUInt32BE(16), idlen = cuerpo[20], asPub = cuerpo.subarray(21, 21 + idlen), cif = cuerpo.subarray(21 + idlen);
  const secreto = c.ecdh.computeSecret(asPub);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secreto, c.auth, Buffer.concat([Buffer.from('WebPush: info\0'), c.ecdh.getPublicKey(), asPub]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(cif.subarray(cif.length - 16));
  const plano = Buffer.concat([d.update(cif.subarray(0, cif.length - 16)), d.final()]);
  let fin = plano.length - 1; while (fin >= 0 && plano[fin] === 0) fin--;   // hasta el delimitador 0x02
  return { rs, idlen, texto: plano.subarray(0, fin).toString('utf8'), delim: plano[fin] };
}
function firmaOk(auth, pubB64) {
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(auth || ''); if (!m || m[2] !== pubB64) return null;
  const [h, p, s] = m[1].split('.'), pub = Buffer.from(pubB64, 'base64url');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
  const ok = crypto.verify('sha256', Buffer.from(h + '.' + p), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  return ok ? JSON.parse(Buffer.from(p, 'base64url').toString()) : null;
}
(async () => {
  const code = 'TEST-CODE-1234-ABCD', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-push-'));
  const cels = {};
  const fake = http.createServer((req, res) => {
    const c = cels[req.url.slice(1)]; const chunks = [];
    req.on('data', d => chunks.push(d)); req.on('end', () => { if (c) c.recibidos.push({ h: req.headers, cuerpo: Buffer.concat(chunks) }); res.statusCode = c ? c.estado : 404; res.end(); });
  });
  await new Promise(r => fake.listen(0, '127.0.0.1', r));
  const port = fake.address().port;
  for (const n of ['mauro', 'brenda', 'juan', 'muerto', 'otro1', 'otro2', 'otro3', 'otro4', 'otro5', 'otro6', 'otro7']) cels[n] = celular(port, n);
  const srv = await start({ code, dir, vars: { DISP_APROBAR: '0', PUSH_PRUEBA: '1' } });
  BASE = srv.base;
  const espera = async (f, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 6000)) { if (f()) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A = r.j.token;
    await call('POST', '/api/users', { usuario: 'brenda', nombre: 'Brenda', role: 'oficina', clave: 'brenda12' }, A);
    await call('POST', '/api/users', { usuario: 'juan', nombre: 'Juan Tecnico', role: 'tecnico', clave: 'juan1234' }, A);
    const B = (await call('POST', '/api/login', { usuario: 'brenda', clave: 'brenda12' })).j.token, J = (await call('POST', '/api/login', { usuario: 'juan', clave: 'juan1234' })).j.token;

    // ---- clave y alta ----
    r = await call('GET', '/api/push/key');
    t('sin sesión no se puede pedir la clave', r.s === 401, r);
    r = await call('GET', '/api/push/key', undefined, A);
    const K = r.j && r.j.key;
    t('la clave del servidor tiene el largo de una clave P-256 sin comprimir', r.s === 200 && Buffer.from(K || '', 'base64url').length === 65 && r.j.mios === 0, r);
    r = await call('GET', '/api/push/key', undefined, J);
    t('la clave es siempre la misma', r.j.key === K, r);
    r = await call('POST', '/api/push/sub', sub(cels.mauro), A);
    t('el administrador activa los avisos en su celular', r.s === 200 && r.j.mios === 1, r);
    r = await call('POST', '/api/push/sub', sub(cels.mauro), A);
    t('volver a activarlos desde el mismo celular no lo duplica', r.s === 200 && r.j.mios === 1, r);
    t('la oficina también', (await call('POST', '/api/push/sub', sub(cels.brenda), B)).s === 200);
    t('y el técnico', (await call('POST', '/api/push/sub', sub(cels.juan), J)).s === 200);
    // direcciones que no son de un servicio de avisos de un navegador
    for (const ep of ['https://evil.example.com/x', 'https://169.254.169.254/latest', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.com/x', 'ftp://fcm.googleapis.com/x', 'no es una url']) {
      r = await call('POST', '/api/push/sub', Object.assign(sub(cels.mauro), { endpoint: ep }), A);
      t('rechaza la dirección ' + ep, r.s === 400, r);
    }
    t('un servicio real de Google sí se acepta', (await call('POST', '/api/push/sub', Object.assign(sub(cels.otro7), { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123' }), A)).s === 200);
    t('y se puede dar de baja', (await call('POST', '/api/push/baja', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123' }, A)).s === 200);
    r = await call('POST', '/api/push/sub', { endpoint: cels.mauro.ep, keys: { p256dh: 'AAAA', auth: 'AAAA' } }, A);
    t('unas claves que no son de un celular se rechazan', r.s === 400, r);
    t('sin claves, también', (await call('POST', '/api/push/sub', { endpoint: cels.mauro.ep }, A)).s === 400);

    // ---- el aviso de prueba: cifrado y firma ----
    r = await call('POST', '/api/push/prueba', {}, A);
    t('la prueba sale solo al celular de quien la pide', r.s === 200 && r.j.ok === 1 && r.j.mal === 0 && cels.mauro.recibidos.length === 1 && !cels.brenda.recibidos.length && !cels.juan.recibidos.length, r);
    const rec = cels.mauro.recibidos[0] || { h: {}, cuerpo: Buffer.alloc(0) };
    t('va con Content-Encoding aes128gcm, TTL y urgencia alta', rec.h['content-encoding'] === 'aes128gcm' && Number(rec.h.ttl) > 0 && rec.h.urgency === 'high', rec.h);
    const claims = firmaOk(rec.h.authorization, K);
    t('lleva la firma del servidor (VAPID) y es válida', !!claims && claims.exp > Date.now() / 1000 && claims.exp < Date.now() / 1000 + 86400 && /^mailto:|^https:/.test(claims.sub), claims);
    t('la firma dice a qué servicio va dirigida', !!claims && claims.aud === 'http://127.0.0.1:' + port, claims);
    let d = null; try { d = descifrar(cels.mauro, rec.cuerpo); } catch (e) { d = { error: e.message }; }
    t('el celular lo descifra con su clave: bloque de 4096 y clave de 65 bytes', d && d.rs === 4096 && d.idlen === 65 && d.delim === 2, d);
    const msg = d && d.texto ? JSON.parse(d.texto) : {};
    t('y el mensaje es el de la prueba', msg.t === 'Avisos activados' && /YAPUR/.test(msg.b), msg);
    t('otro celular no puede leerlo', (() => { try { descifrar(cels.brenda, rec.cuerpo); return false; } catch (e) { return true; } })());

    // ---- el aviso «ONU conectada» ----
    await call('PATCH', '/api/doc/red/puntos', { data: { items: { n1: { tipo: 'nap', nombre: 'N3 · Caja del PON 3', puertos: 8, creado: 1, mod: 1 } } } }, A);
    await call('PATCH', '/api/doc/clientes/c001', { data: { items: { a: { id: 'a', nombre: 'Perez Hector', estado: 'activo', tec: 'fibra', nodo: 'PON_3_OLT_1', nap: 'n1', napPuerto: 3, equipo: 'TPLGC70AD1B2', creado: 1, mod: 1 } } } }, A);
    const mes = new Date().toISOString().slice(0, 7);
    const ju = (await call('GET', '/api/users', undefined, A)).j; const juanId = (ju.users || ju).find(u => u.usuario === 'juan').id;
    r = await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o1: { tipo: 'instalacion', clientId: 'a', estado: 'en_curso', tecnico: juanId, fecha: '2026-12-09', creado: '2026-12-09' } } } }, A);
    t('crear la orden no avisa nada', r.s === 200 && cels.mauro.recibidos.length === 1 && cels.brenda.recibidos.length === 0);
    r = await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o1: { etpOnu: Date.now() } } } }, J);
    t('el técnico avisa que la ONU está conectada', r.s === 200, r);
    t('le llega a la oficina y al administrador', await espera(() => cels.mauro.recibidos.length === 2 && cels.brenda.recibidos.length === 1), [cels.mauro.recibidos.length, cels.brenda.recibidos.length]);
    t('no le llega al técnico que lo hizo', cels.juan.recibidos.length === 0);
    const av = JSON.parse(descifrar(cels.brenda, (cels.brenda.recibidos[0] || { cuerpo: Buffer.alloc(0) }).cuerpo).texto || '{}');
    t('dice qué cliente, qué serie, qué PON, qué caja y quién avisó', av.t === 'ONU conectada: falta levantarla' && av.b === 'Perez Hector · serie TPLGC70AD1B2 · PON_3_OLT_1 · N3 · Caja del PON 3 puerto 3 · avisó Juan Tecnico' && av.g === 'onu-o1', av);
    r = await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o1: { notas: 'otra cosa' } } } }, J);
    await new Promise(r2 => setTimeout(r2, 600));
    t('guardar otra cosa en la orden no vuelve a avisar', cels.mauro.recibidos.length === 2 && cels.brenda.recibidos.length === 1);
    r = await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o1: { etpOnu: Date.now() + 1 } } } }, J);
    await new Promise(r2 => setTimeout(r2, 600));
    t('ni repetir el mismo aviso', cels.mauro.recibidos.length === 2);
    r = await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o1: { etpOnu: null } } } }, J);
    r = await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o1: { etpOnu: Date.now() } } } }, A);
    await new Promise(r2 => setTimeout(r2, 800));
    t('si lo marca el administrador, a él no le llega (ya lo sabe) pero a la oficina sí', cels.mauro.recibidos.length === 2 && await espera(() => cels.brenda.recibidos.length === 2), [cels.mauro.recibidos.length, cels.brenda.recibidos.length]);
    t('solo la oficina marca la ONU como levantada', (await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o1: { etpLev: 1 } } } }, J)).s === 403 && (await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o1: { etpLev: 1 } } } }, B)).s === 200);

    // ---- avisos para el APK: el servicio de la app los pide con el número del último que vio ----
    r = await call('GET', '/api/avisos/pendientes?desde=0');
    t('sin sesión no se pueden pedir los avisos', r.s === 401, r);
    r = await call('GET', '/api/avisos/pendientes', undefined, B);
    const ult0 = r.j && r.j.ultimo;
    t('la primera vez (sin número) solo averigua cuál es el último: no devuelve avisos viejos', r.s === 200 && r.j.aplica === true && Array.isArray(r.j.avisos) && r.j.avisos.length === 0 && ult0 === 2, r);
    t('dice cuánto esperar hasta la próxima consulta (hay movimiento de etapas reciente: 30 s)', r.j.prox === 30, r);
    r = await call('GET', '/api/avisos/pendientes?desde=0', undefined, B);
    t('la oficina recibe los dos avisos de «ONU conectada» (el técnico y el administrador)', r.s === 200 && r.j.avisos.length === 2 && r.j.avisos[0].id === 1 && r.j.avisos[1].id === 2 && r.j.ultimo === 2, r);
    t('el aviso trae el mismo texto que el push', r.j.avisos[0].t === 'ONU conectada: falta levantarla' && /Perez Hector · serie TPLGC70AD1B2/.test(r.j.avisos[0].b) && !r.j.avisos[0].f, r.j.avisos[0]);
    r = await call('GET', '/api/avisos/pendientes?desde=0', undefined, A);
    t('el administrador no recibe el que hizo él (el 2): solo el del técnico', r.s === 200 && r.j.avisos.length === 1 && r.j.avisos[0].id === 1 && r.j.ultimo === 2, r);
    r = await call('GET', '/api/avisos/pendientes?desde=1', undefined, B);
    t('con el número del último que vio, solo recibe lo nuevo', r.j.avisos.length === 1 && r.j.avisos[0].id === 2, r);
    r = await call('GET', '/api/avisos/pendientes?desde=2', undefined, B);
    t('y si ya vio todo, no recibe nada', r.j.avisos.length === 0 && r.j.ultimo === 2, r);
    r = await call('GET', '/api/avisos/pendientes?desde=999', undefined, B);
    t('un número mayor al último (la base se restauró) vuelve a empezar sin avisos viejos', r.j.avisos.length === 0 && r.j.ultimo === 2, r);
    r = await call('GET', '/api/avisos/pendientes?desde=abc', undefined, B);
    t('un número que no es número se toma como la primera vez', r.s === 200 && r.j.avisos.length === 0 && r.j.ultimo === 2, r);
    r = await call('GET', '/api/avisos/pendientes?desde=0', undefined, J);
    t('el técnico no recibe avisos de la oficina: el servicio se apaga solo (aplica = false)', r.s === 200 && r.j.aplica === false && r.j.avisos.length === 0 && r.j.prox >= 600, r);
    r = await call('POST', '/api/avisos/prueba', {}, B);
    t('el aviso de prueba se anota', r.s === 200 && r.j.ok === true, r);
    r = await call('GET', '/api/avisos/pendientes?desde=2', undefined, B);
    t('le llega solo a quien lo pidió y marcado para mostrarse aunque la app esté a la vista', r.j.avisos.length === 1 && r.j.avisos[0].id === 3 && r.j.avisos[0].f === 1 && r.j.avisos[0].t === 'Avisos activados', r);
    r = await call('GET', '/api/avisos/pendientes?desde=2', undefined, A);
    t('a otro (el administrador) no le llega', r.j.avisos.length === 0 && r.j.ultimo === 3, r);
    t('sin sesión no se puede pedir una prueba', (await call('POST', '/api/avisos/prueba', {})).s === 401);
    for (let i = 0; i < 44; i++) await call('POST', '/api/avisos/prueba', {}, B);
    r = await call('GET', '/api/avisos/pendientes?desde=3', undefined, B);
    t('si se acumulan muchos, en cada consulta vienen como mucho los últimos 10 y se da por visto todo', r.j.avisos.length === 10 && r.j.avisos[9].id === 47 && r.j.ultimo === 47, [r.j.avisos.length, r.j.ultimo]);

    // ---- celulares que ya no existen, y el límite por persona ----
    cels.muerto.estado = 410;
    t('suma un celular que después deja de existir', (await call('POST', '/api/push/sub', sub(cels.muerto), B)).s === 200);
    r = await call('POST', '/api/push/prueba', {}, B);
    t('la prueba de la oficina sale a sus dos celulares: uno recibe y el caído se cuenta como falla', r.s === 200 && r.j.ok === 1 && r.j.mal === 1, r);
    const antes = cels.muerto.recibidos.length;
    r = await call('POST', '/api/push/prueba', {}, B);
    t('el celular caído (410) se borra solo: no se vuelve a intentar', cels.muerto.recibidos.length === antes && r.j.ok === 1 && r.j.mal === 0, r);
    for (const n of ['otro1', 'otro2', 'otro3', 'otro4', 'otro5', 'otro6']) r = await call('POST', '/api/push/sub', sub(cels[n]), J);
    t('una persona tiene como mucho 6 celulares (se descarta el más viejo)', r.s === 200 && r.j.mios === 6, r);
    r = await call('POST', '/api/push/prueba', {}, J);
    t('el más viejo (el primer celular de Juan) ya no recibe', r.j.ok === 6 && cels.juan.recibidos.length === 0, r);
    r = await call('POST', '/api/push/baja', { endpoint: cels.otro1.ep }, J);
    r = await call('POST', '/api/push/prueba', {}, J);
    t('dar de baja saca el celular', r.j.ok === 5, r);
    t('nadie puede dar de baja el celular de otro', (await call('POST', '/api/push/baja', { endpoint: cels.otro2.ep }, A)).s === 200 && (await call('POST', '/api/push/prueba', {}, J)).j.ok === 5);
  } catch (e) { failN++; console.log('FAIL excepción -> ' + (e && e.stack || e)); }
  finally { await srv.stop(); fake.close(); }
  console.log('\n' + okN + ' ok, ' + failN + ' con fallas');
  process.exit(failN ? 1 : 0);
})();
