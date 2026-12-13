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
  console.log(okN + ' ok, ' + failN + ' con fallas'); process.exit(failN ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
