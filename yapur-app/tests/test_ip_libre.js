'use strict';
/* La primera IP libre de una red la calcula el servidor mirando las fichas Y las IP que ven los routers: hay clientes que ya andan con una IP
   y todavía no la tienen anotada en la ficha. Solo devuelve esa IP (no la lista de las usadas) y la pide quien carga o completa clientes. */
const fs = require('fs'), path = require('path'), os = require('os');
const { start } = require('./harness');
let BASE = '', okN = 0, failN = 0;
const t = (name, cond, extra) => { if (cond) { okN++; console.log('ok   ' + name); } else { failN++; console.log('FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 300) : '')); } };
async function call(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* sin cuerpo */ }
  return { s: r.status, j };
}
const ING = (tok, q, body) => fetch(BASE + '/api/router/ingest?' + q, { method: 'POST', headers: { 'content-type': 'text/plain', authorization: 'Bearer ' + tok }, body }).then(async x => ({ s: x.status, j: await x.json().catch(() => null) }));
(async () => {
  const code = 'TEST-CODE-1234-ABCD', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-iplibre-'));
  const srv = await start({ code, dir, vars: { DISP_APROBAR: '0' } });
  BASE = srv.base;
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A = r.j.token;
    await call('POST', '/api/users', { usuario: 'tec1', nombre: 'Pedro', role: 'tecnico', clave: 'pedro1' }, A);
    await call('POST', '/api/users', { usuario: 'sinperm', nombre: 'Sin permisos', role: 'tecnico', clave: 'sinperm1', permisos: { altaCampo: false, ubicacion: false, editarClientes: false } }, A);
    const T = (await call('POST', '/api/login', { usuario: 'tec1', clave: 'pedro1' })).j.token;
    const N = (await call('POST', '/api/login', { usuario: 'sinperm', clave: 'sinperm1' })).j.token;
    const cl = (extra) => Object.assign({ estado: 'activo', dir: 'Calle 1', loc: 'Añatuya', creado: 1, mod: 1 }, extra);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: {
      a: cl({ nombre: 'Uno', ip: '10.20.43.2' }), b: cl({ nombre: 'Dos', ip: '10.20.43.3' }), c: cl({ nombre: 'Baja', ip: '10.20.43.4', estado: 'baja' }),
      self: cl({ nombre: 'El de la ficha', ip: '10.20.43.5' }), d: cl({ nombre: 'Varias IP', ip: '192.168.103.2, 192.168.103.3' }), e: cl({ nombre: 'Sin IP' }) } } }, A);
    t('la oficina carga los clientes', r.s === 200, r);
    const libre = (red, id, tok) => call('POST', '/api/ip-libre', Object.assign({ red }, id ? { id } : {}), tok || T);

    r = await libre('10.20.43.');
    t('sin listas de routers: la primera libre según las fichas (la de un cliente dado de baja queda libre)', r.s === 200 && r.j.ip === '10.20.43.4' && r.j.routers === 0, r);
    r = await libre('10.20.43.', 'self');
    t('la IP de la ficha que se está completando no cuenta como usada', r.s === 200 && r.j.ip === '10.20.43.4', r);
    r = await libre('192.168.103.');
    t('una ficha con varias IP las ocupa todas', r.j.ip === '192.168.103.4', r);
    r = await libre('172.20.5.');
    t('una red sin nada empieza en la .2 (la .1 es el router)', r.j.ip === '172.20.5.2', r);

    /* un router que ve IP que no están en ninguna ficha */
    r = await call('POST', '/api/routers', { nombre: 'ADMIN02', kinds: ['q', 'p', 'd', 'x'] }, A);
    const RTOK = r.j.token;
    r = await ING(RTOK, 'run=run1&part=1&fin=1', '#\tADMIN02\t7.15.1\nQ\tSin ficha\t10.20.43.4/32\t20M/20M\tfalse\tnone\t\nQ\tRango\t10.20.43.0/24,10.30.0.0/24\t5M/5M\tfalse\tnone\t\nP\tmaria\tpppoe\tplan20\t10.20.43.6\tfalse\t\nD\t10.20.43.7\tAA:BB:CC:DD:EE:FF\tdhcp1\tfalse\t\n#\tfin\n');
    t('el router manda su lista', r.s === 200, r);
    r = await libre('10.20.43.');
    t('con la lista del router: la IP del cliente dado de baja que sigue en el router ya no se ofrece, ni las de secretos PPP y leases', r.s === 200 && r.j.ip === '10.20.43.8' && r.j.routers === 1, r);
    r = await libre('10.20.43.', 'self');
    t('y al completar una ficha, su propia IP (que el router no ve) queda libre', r.j.ip === '10.20.43.5', r);
    r = await libre('10.30.0.');
    t('una cola con rangos no ocupa IP sueltas', r.j.ip === '10.30.0.2', r);
    t('la respuesta es solo la IP: no filtra cuáles están usadas', Object.keys(r.j).sort().join() === 'ip,routers', r.j);

    /* quién puede pedirla y qué se acepta */
    r = await call('POST', '/api/ip-libre', { red: '10.20.43.' });
    t('sin sesión no responde', r.s === 401, r);
    r = await libre('10.20.43.', null, N);
    t('un usuario que no carga ni completa clientes no la puede pedir', r.s === 403, r);
    r = await libre('10.20.43.', null, A);
    t('el administrador sí', r.s === 200 && r.j.ip === '10.20.43.8', r);
    for (const mala of ['', '10.20.43', '10.20.43.5', 'abc.', '300.1.1.', '10.20.43./x', '1.2.3.4.']) {
      r = await libre(mala);
      t('rechaza una red inválida: «' + mala + '»', r.s === 400, r);
    }
    /* una red llena */
    const llenas = {}; for (let n = 2; n <= 254; n++) llenas['x' + n] = cl({ nombre: 'C' + n, ip: '10.99.1.' + n });
    r = await call('PATCH', '/api/doc/clientes/c02', { data: { items: llenas } }, A);
    r = await libre('10.99.1.');
    t('si no queda ninguna libre devuelve vacío', r.s === 200 && r.j.ip === '', r);
  } catch (e) { failN++; console.log('FAIL excepción', e); }
  finally { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); console.log(`\n${okN} ok, ${failN} con fallas`); process.exit(failN ? 1 : 0); }
})();
