'use strict';
/* De qué PON sale cada caja NAP: el servidor lo deduce (de la botella de la que cuelga o de los clientes que ya tiene) y lo deja anotado en la caja,
   para que el técnico (que no ve las botellas ni todos los clientes) vea solo las cajas de su PON. */
const fs = require('fs'), path = require('path'), os = require('os');
const { start } = require('./harness');
let BASE = '', okN = 0, failN = 0;
const t = (name, cond, extra) => { if (cond) { okN++; console.log('ok   ' + name); } else { failN++; console.log('FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 300) : '')); } };
async function call(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* sin cuerpo */ }
  return { s: r.status, j };
}
const items = r => (r.j && (r.j.data || r.j).items) || {};
(async () => {
  const code = 'TEST-CODE-1234-ABCD', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-pon-'));
  const srv = await start({ code, dir, vars: { DISP_APROBAR: '0' } });
  BASE = srv.base;
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A = r.j.token;
    await call('POST', '/api/users', { usuario: 'juan', nombre: 'Juan', role: 'tecnico', clave: 'juan1234' }, A);
    const J = (await call('POST', '/api/login', { usuario: 'juan', clave: 'juan1234' })).j.token;
    const red = async tk => items(await call('GET', '/api/doc/red/puntos', undefined, tk));
    // una botella que lleva solo el PON 2, una caja que cuelga de ella, y dos cajas sueltas
    r = await call('PATCH', '/api/doc/red/puntos', { data: { items: {
      e1: { tipo: 'empalme', nombre: 'Botella 1', pons: [2], creado: 1, mod: 1 },
      e2: { tipo: 'empalme', nombre: 'Botella 2', pons: [1, 2], creado: 1, mod: 1 },
      n1: { tipo: 'nap', nombre: 'Caja de la botella 1', puertos: 8, padre: 'e1', creado: 1, mod: 1 },
      n2: { tipo: 'nap', nombre: 'Caja sin datos', puertos: 8, creado: 1, mod: 1 },
      n3: { tipo: 'nap', nombre: 'Caja por IP', puertos: 8, creado: 1, mod: 1 },
      n4: { tipo: 'nap', nombre: 'Caja de la botella con dos PON', puertos: 8, padre: 'e2', creado: 1, mod: 1 } } } }, A);
    t('se carga la red', r.s === 200, r);
    let R = await red(A);
    t('la caja que cuelga de una botella con un solo PON vivo queda con ese PON', R.n1.pon === 2, R.n1);
    t('una botella con dos PON no define el de sus cajas', R.n4.pon === undefined && R.n2.pon === undefined && R.n3.pon === undefined, [R.n2.pon, R.n3.pon, R.n4.pon]);
    t('las botellas no llevan PON de caja', R.e1.pon === undefined && R.e2.pon === undefined);
    // un cliente en una caja sin PON: lo aprende del nodo; otro, de la IP
    await call('PATCH', '/api/doc/clientes/c00', { data: { items: { a: { nombre: 'Cliente A', estado: 'activo', tec: 'fibra', nap: 'n2', nodo: 'PON_4_OLT_1', creado: 1, mod: 1 } } } }, A);
    R = await red(A);
    t('un cliente con nodo PON_4 en una caja sin PON se la deja anotada', R.n2.pon === 4, R.n2);
    await call('PATCH', '/api/doc/clientes/c01', { data: { items: { b: { nombre: 'Cliente B', estado: 'activo', tec: 'fibra', nap: 'n3', ip: '10.20.45.9', creado: 1, mod: 1 } } } }, A);
    R = await red(A);
    t('si no tiene nodo, la deduce de la IP (10.20.45.X es el PON 5)', R.n3.pon === 5, R.n3);
    // lo que ya tiene PON no se pisa
    await call('PATCH', '/api/doc/clientes/c02', { data: { items: { c: { nombre: 'Cliente C', estado: 'activo', tec: 'fibra', nap: 'n2', nodo: 'PON_7_OLT_1', creado: 1, mod: 1 } } } }, A);
    R = await red(A);
    t('un cliente de otro PON no cambia el PON que la caja ya tiene', R.n2.pon === 4, R.n2);
    // un cliente de baja no cuenta
    await call('PATCH', '/api/doc/red/puntos', { data: { items: { n5: { tipo: 'nap', nombre: 'Caja de bajas', puertos: 8, creado: 1, mod: 1 } } } }, A);
    await call('PATCH', '/api/doc/clientes/c03', { data: { items: { d: { nombre: 'Cliente D', estado: 'baja', tec: 'fibra', nap: 'n5', nodo: 'PON_8_OLT_1', creado: 1, mod: 1 } } } }, A);
    R = await red(A);
    t('un cliente dado de baja no define el PON de la caja', R.n5.pon === undefined, R.n5);
    // la oficina lo corrige a mano
    r = await call('PATCH', '/api/doc/red/puntos', { data: { items: { n2: { pon: 6, mod: 2 } } } }, A);
    R = await red(A);
    t('el administrador puede cambiarlo a mano y se respeta', r.s === 200 && R.n2.pon === 6, [r.s, R.n2]);
    r = await call('PATCH', '/api/doc/clientes/c04', { data: { items: { e: { nombre: 'Cliente E', estado: 'activo', tec: 'fibra', nap: 'n2', nodo: 'PON_3_OLT_1', creado: 1, mod: 1 } } } }, A);
    R = await red(A);
    t('y el sistema no se lo vuelve a pisar', R.n2.pon === 6, R.n2);
    for (const [v, why] of [[99, 'fuera de rango'], ['3', 'texto'], [0, 'cero'], [2.5, 'decimal']]) {
      r = await call('PATCH', '/api/doc/red/puntos', { data: { items: { n2: { pon: v } } } }, A);
      t('rechaza un PON ' + why, r.s === 403 || r.s === 400, r);
    }
    r = await call('PATCH', '/api/doc/red/puntos', { data: { items: { e1: { pon: 3 } } } }, A);
    t('el PON de salida es solo de las cajas', r.s === 403 || r.s === 400, r);
    r = await call('PATCH', '/api/doc/red/puntos', { data: { items: { n2: { pon: null } } } }, A);
    t('se puede dejar sin definir', r.s === 200, r);
    // lo ve el técnico, que no ve las botellas
    const RJ = await red(J);
    t('pero ve el PON de cada caja', RJ.n1 && RJ.n1.pon === 2 && RJ.n3 && RJ.n3.pon === 5, [RJ.n1 && RJ.n1.pon, RJ.n3 && RJ.n3.pon]);
  } catch (e) { failN++; console.log('FAIL excepción -> ' + (e && e.stack || e)); }
  finally { await srv.stop(); }
  console.log('\n' + okN + ' ok, ' + failN + ' con fallas');
  process.exit(failN ? 1 : 0);
})();
