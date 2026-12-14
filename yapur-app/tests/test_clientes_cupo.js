'use strict';
/* Cuidado del cupo gratis en el monitor de clientes: con el freno del cupo en nivel 2 no se escribe nada, y pasado el tope diario propio los avisos se rechazan (el programa los guarda y reintenta);
   la lista de IP y la de «en línea» siguen sirviendo (solo leen, y salen de la memoria). */
const fs = require('fs'), path = require('path'), os = require('os');
const { start } = require('./harness');
let BASE = '', okN = 0, failN = 0;
const t = (name, cond, extra) => { if (cond) { okN++; console.log('ok   ' + name); } else { failN++; console.log('FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 300) : '')); } };
async function call(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* sin cuerpo */ }
  return { s: r.status, j };
}
const N = 40, ids = Array.from({ length: N }, (_, i) => 'c' + String(i).padStart(2, '0'));
async function preparar(vars) {
  const code = 'TEST-CODE-1234-ABCD', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-clicupo-'));
  const srv = await start({ code, dir, vars });
  BASE = srv.base;
  let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
  const A = r.j.token, items = {};
  for (const [i, id] of ids.entries()) items[id] = { id, nombre: 'Cliente ' + id, estado: 'activo', tec: 'wireless', ip: '10.0.0.' + (i + 1) };
  await call('PATCH', '/api/doc/clientes/c001', { data: { items } }, A);
  const TK = (await call('POST', '/api/olt/token', {}, A)).j.token;
  return { srv, dir, A, TK };
}
(async () => {
  /* 1) freno del cupo en nivel 2: no se escribe nada */
  let c = await preparar({ FRENO_FORZAR: '2' });
  try {
    let r = await call('POST', '/api/clientes/estado', { c: ids.map(id => [id, 1]) }, c.TK);
    t('freno nivel 2: los avisos se rechazan con 429 y no se escribe nada', r.s === 429, r);
    r = await call('GET', '/api/clientes/online', undefined, c.A);
    t('freno nivel 2: la lista «en línea» sigue sirviendo y está vacía (no se guardó nada)', r.s === 200 && r.j.on.length === 0 && r.j.off.length === 0 && r.j.visto === null, r.j);
    r = await call('GET', '/api/clientes/ips', undefined, c.TK);
    t('freno nivel 2: la lista de IP sigue sirviendo (solo lee)', r.s === 200 && r.j.c.length === N, r.j && r.j.c && r.j.c.length);
  } finally { await c.srv.stop(); fs.rmSync(c.dir, { recursive: true, force: true }); }
  /* 2) sin freno, pero con un tope diario propio chico: se acepta hasta pasarlo y después se rechaza */
  c = await preparar({ CLI_TOPE_ESC: '60' });
  try {
    let r = await call('POST', '/api/clientes/estado', { c: ids.map(id => [id, 1]) }, c.TK);
    t('tope: el primer aviso (40 clientes en línea) se acepta', r.s === 200 && r.j.cambios === N, r);
    let corte = -1, aceptados = 0;
    for (let i = 0; i < 40 && corte < 0; i++) {
      const lote = ids.slice(0, 10).map(id => [id, i % 2 === 0 ? 0 : 1, Date.now() - 60e3]);
      r = await call('POST', '/api/clientes/estado', { c: lote }, c.TK);
      if (r.s === 429) corte = i; else { aceptados++; if (r.s !== 200) corte = -2; }
    }
    t('tope: pasado el tope diario los avisos se rechazan con 429 (no se escribe sin límite)', corte >= 1 && aceptados >= 1, { corte, aceptados });
    const antes = (await call('GET', '/api/clientes/online', undefined, c.A)).j;
    r = await call('POST', '/api/clientes/estado', { c: [['c30', 0, Date.now() - 60e3]] }, c.TK);
    const despues = (await call('GET', '/api/clientes/online', undefined, c.A)).j;
    t('tope: y sigue rechazando, sin cambiar nada de lo guardado', r.s === 429 && JSON.stringify(antes.off) === JSON.stringify(despues.off) && despues.on.length + despues.off.length === N, [antes.off.length, despues.off.length]);
    r = await call('POST', '/api/clientes/estado', { c: [] }, c.TK);
    t('tope: tampoco se escribe el latido', r.s === 429, r);
    r = await call('GET', '/api/uso', undefined, c.A);
    t('el consumo del servidor informa lo que escribió el monitor y su tope', r.s === 200 && r.j.clientes && r.j.clientes.tope === 60 && r.j.clientes.escritas >= 60, r.j.clientes);
    r = await call('GET', '/api/clientes/ips', undefined, c.TK);
    t('tope: la lista de IP sigue sirviendo', r.s === 200 && r.j.c.length === N, r);
  } finally { await c.srv.stop(); fs.rmSync(c.dir, { recursive: true, force: true }); }
  /* 3) clientes que no contestan ping pero tienen la ONU vinculada: toman el estado de su ONU */
  c = await preparar({});
  try {
    const items = {};
    for (const [i, id] of ids.entries()) items[id] = { id, nombre: 'Cliente ' + id, estado: 'activo', tec: 'fibra', ip: '10.0.0.' + (i + 1), ...(i < 10 ? { equipo: 'TPLGONU' + String(1001 + i) } : {}) };
    items.c09.equipo = 'zz-' + 'TPLGONU1010'.slice(-8);   /* la serie se compara también por los últimos 8 caracteres, como en el resto de la app */
    items.c10 = { ...items.c10, estado: 'baja', equipo: 'TPLGONU1011' };
    await call('PATCH', '/api/doc/clientes/c001', { data: { items } }, c.A);
    const mp = []; for (let i = 1; i <= 60; i++) mp.push({ sn: 'TPLGONU' + String(1000 + i), port: '2/' + i });
    const ronda = off => call('POST', '/api/olt/ingest', { lect: [], mapa: mp, off }, c.TK);
    let r = await call('GET', '/api/clientes/online', undefined, c.A);
    t('ONU: sin lectura de la OLT no hay clientes por ONU', r.s === 200 && r.j.onu && r.j.onu.on.length === 0 && r.j.onu.off.length === 0 && r.j.onu.visto === null, r.j.onu);
    await ronda([]); await ronda(['TPLGONU1003']);
    r = await call('GET', '/api/clientes/online', undefined, c.A);
    t('ONU: una sola vuelta sin respuesta todavía no es caída (los 10 clientes con ONU, en línea)', r.j.onu.on.length === 10 && r.j.onu.off.length === 0 && typeof r.j.onu.visto === 'number', r.j.onu);
    r = await call('GET', '/api/olt/cliente/c01', undefined, c.A);
    t('ONU: la ficha dice de cuándo es la lectura de la OLT (leido)', r.s === 200 && typeof r.j.leido === 'number' && Math.abs(r.j.leido - Date.now()) < 6e4, r.j && r.j.leido);
    await call('POST', '/api/clientes/estado', { c: [['c04', 1]] }, c.TK);   /* el cliente c05 (ONU1005) contesta ping: se mide por ping, no por ONU */
    await call('POST', '/api/clientes/estado', { c: [['c04', 1]] }, c.TK);
    await ronda(['TPLGONU1003']);
    r = await call('GET', '/api/clientes/online', undefined, c.A);
    const u = r.j.onu;
    t('ONU: dos vueltas seguidas sin respuesta = el cliente figura sin respuesta por su ONU', u.off.length === 1 && u.off[0][0] === 'c02' && Math.abs(u.off[0][1] - Date.now()) < 6e4, u);
    t('ONU: el resto de los clientes con ONU figura en línea; el que tiene ping y el de baja no se repiten', u.on.length === 8 && !u.on.includes('c04') && !u.on.includes('c10') && u.on.includes('c09') && !u.on.includes('c20'), u.on);
    t('ONU: los clientes sin ONU vinculada no figuran en ninguna lista', !u.on.includes('c11') && !u.off.some(x => x[0] === 'c11') && r.j.on.includes('c04'), r.j.on);
    await ronda([]);
    r = await call('GET', '/api/clientes/online', undefined, c.A);
    t('ONU: cuando la ONU vuelve, el cliente pasa a en línea', r.j.onu.off.length === 0 && r.j.onu.on.includes('c02') && r.j.onu.on.length === 9, r.j.onu);
    r = await call('GET', '/api/uso', undefined, c.A);
    t('ONU: el estado por ONU no escribe nada en la base (solo lo que ya escribía la OLT)', r.s === 200 && !((r.j.porTipo || r.j.f || {})['GET /api/clientes/online'] || [0, 0])[1], r.j && (r.j.f || r.j.porTipo));
  } finally { await c.srv.stop(); fs.rmSync(c.dir, { recursive: true, force: true }); }
  /* 4) clientes sin ping medidos por el tráfico de su cola (cuarto dato de cada aviso = 1): listas aparte, sin mezclarse con las del ping */
  c = await preparar({});
  try {
    const hace = Date.now() - 3600e3;
    let r = await call('POST', '/api/clientes/estado', { c: [['c00', 1], ['c01', 0, hace], ['c02', 1, null, 1], ['c03', 0, hace, 1], ['c04', 1, null, 1]] }, c.TK);
    t('tráfico: el aviso se acepta (5 cambios)', r.s === 200 && r.j.cambios === 5, r);
    r = await call('GET', '/api/clientes/online', undefined, c.A);
    const j = r.j;
    t('tráfico: los medidos por tráfico van en su propia lista, aparte de los de ping', JSON.stringify(j.on) === '["c00"]' && j.off.length === 1 && j.off[0][0] === 'c01' && j.tr && JSON.stringify(j.tr.on.sort()) === '["c02","c04"]' && j.tr.off.length === 1 && j.tr.off[0][0] === 'c03' && Math.abs(j.tr.off[0][1] - hace) < 1500, j);
    const ayer = Date.now() - 864e5;
    r = await call('POST', '/api/clientes/estado', { c: [['c05', 0, ayer, 1], ['c06', 0, ayer]] }, c.TK);
    r = await call('GET', '/api/clientes/online', undefined, c.A);
    t('tráfico: «sin tráfico» conserva la hora de hace un día (la del ping se recorta a 1 hora)', r.j.tr.off.some(x => x[0] === 'c05' && Math.abs(x[1] - ayer) < 1500) && r.j.off.some(x => x[0] === 'c06' && Math.abs(x[1] - (Date.now() - 36e5)) < 2e4), r.j);
    await call('POST', '/api/clientes/estado', { c: [['c05', 1], ['c06', 1]] }, c.TK);
    r = await call('POST', '/api/clientes/estado', { c: [['c02', 1]] }, c.TK);
    t('tráfico: si el cliente empieza a contestar ping, pasa a la lista del ping (el cambio de forma de medir se guarda)', r.s === 200 && r.j.cambios === 1, r);
    r = await call('POST', '/api/clientes/estado', { c: [['c03', 1]] }, c.TK);
    r = await call('GET', '/api/clientes/online', undefined, c.A);
    t('tráfico: y el que volvió a tener ping deja la lista de tráfico', r.j.on.includes('c02') && r.j.on.includes('c03') && !r.j.tr.on.includes('c02') && r.j.tr.off.length === 0 && r.j.tr.on.join() === 'c04', r.j);
    r = await call('POST', '/api/clientes/estado', { c: [['c04', 1, null, 1]] }, c.TK);
    t('tráfico: repetir el mismo aviso no escribe nada', r.s === 200 && r.j.cambios === 0, r);
    r = await call('GET', '/api/olt/cliente/c04', undefined, c.A);
    t('tráfico: la ficha del cliente dice que se lo mide por tráfico y la de uno con ping, por ping', r.s === 200 && r.j.cli && r.j.cli.via === 'trafico' && r.j.cli.on === 1, r.j);
    r = await call('GET', '/api/olt/cliente/c00', undefined, c.A);
    t('tráfico: y la de uno con ping, por ping', r.s === 200 && r.j.cli && r.j.cli.via === 'ping', r.j && r.j.cli);
    r = await call('GET', '/api/caidas', undefined, c.A);
    t('tráfico: «Clientes sin respuesta ahora» (Señal) cuenta solo los del ping', r.j.clientes.caidos.length === 1 && r.j.clientes.caidos[0].id === 'c01', r.j.clientes);
  } finally { await c.srv.stop(); fs.rmSync(c.dir, { recursive: true, force: true }); }
  console.log(okN + ' ok, ' + failN + ' con fallas'); process.exit(failN ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
