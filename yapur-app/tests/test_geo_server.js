'use strict';
/* Dirección a partir de la ubicación (para completar el domicilio de un cliente que se mudó): permisos, validación, qué se le pregunta al mapa,
   qué se devuelve, la memoria de lo ya consultado y qué pasa si el mapa no contesta. Todo contra un Nominatim de mentira. */
const { start } = require('./harness');
const { mockGeo } = require('./geo_mock');
let BASE = '', okN = 0, failN = 0;
const t = (name, cond, extra) => { if (cond) { okN++; console.log('ok   ' + name); } else { failN++; console.log('FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 400) : '')); } };
async function call(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* sin cuerpo */ }
  return { s: r.status, j };
}
(async () => {
  const code = 'TEST-CODE-1234-ABCD', M = mockGeo(), url = await M.start();
  const srv = await start({ code, vars: { GEO_MOCK: url } });
  BASE = srv.base;
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A = r.j.token;
    await call('POST', '/api/users', { usuario: 'pedro', nombre: 'Pedro', role: 'tecnico', clave: 'pedro123', permisos: {} }, A);
    await call('POST', '/api/users', { usuario: 'sinperm', nombre: 'Sin permisos', role: 'tecnico', clave: 'sinperm123', permisos: { ubicacion: false, altaCampo: false, red: false, editarClientes: false } }, A);
    const T = (await call('POST', '/api/login', { usuario: 'pedro', clave: 'pedro123' })).j.token;
    const N = (await call('POST', '/api/login', { usuario: 'sinperm', clave: 'sinperm123' })).j.token;

    r = await call('GET', '/api/geo/direccion?lat=-28.4603&lng=-62.8411');
    t('sin iniciar sesión no se puede consultar', r.s === 401, r.s);
    r = await call('GET', '/api/geo/direccion?lat=-28.4603&lng=-62.8411', undefined, N);
    t('sin permiso para cargar ubicaciones tampoco', r.s === 403, r);
    r = await call('GET', '/api/geo/direccion', undefined, T);
    t('sin coordenadas, error claro', r.s === 400, r);
    r = await call('GET', '/api/geo/direccion?lat=abc&lng=-62.8', undefined, T);
    t('coordenadas que no son números', r.s === 400, r);
    r = await call('GET', '/api/geo/direccion?lat=40.4&lng=-3.7', undefined, T);
    t('un punto fuera de Argentina no se consulta', r.s === 400 && M.log.length === 0, { s: r.s, log: M.log.length });

    r = await call('GET', '/api/geo/direccion?lat=-28.4603&lng=-62.8411', undefined, T);
    t('un técnico con permiso de ubicación consulta: calle y barrio', r.s === 200 && r.j.calle === 'Leopoldo Lugones' && r.j.barrio === 'Santa Rafaela' && r.j.ciudad === 'Añatuya' && r.j.numero === '', r);
    t('devuelve solo lo necesario (nada de lo que trae el mapa de más)', Object.keys(r.j).sort().join(',') === 'barrio,calle,ciudad,numero', Object.keys(r.j));
    const q = M.log[0] || {};
    t('al mapa se le pregunta con las coordenadas, en español y se identifica la aplicación', q.path === '/reverse' && q.q.lat === '-28.4603' && q.q.lon === '-62.8411' && q.q['accept-language'] === 'es' && q.q.format === 'jsonv2' && /YAPUR\.NET/.test(q.ua), q);
    r = await call('GET', '/api/geo/direccion?lat=-28.46031&lng=-62.84112', undefined, A);
    t('el mismo lugar (a pocos metros) sale de la memoria: no se vuelve a preguntar', r.s === 200 && r.j.calle === 'Leopoldo Lugones' && M.log.length === 1, { s: r.s, n: M.log.length });

    r = await call('GET', '/api/geo/direccion?lat=-28.4700&lng=-62.8300', undefined, T);
    t('con número de puerta cuando el mapa lo sabe', r.s === 200 && r.j.calle === 'Mitre' && r.j.numero === '49' && r.j.barrio === 'Centro', r);
    r = await call('GET', '/api/geo/direccion?lat=-28.9&lng=-62.9', undefined, T);
    t('si el mapa no conoce el lugar: vacío', r.s === 200 && r.j.vacio === true && !r.j.calle, r);
    let n = M.log.length;
    r = await call('GET', '/api/geo/direccion?lat=-29.1&lng=-62.9', undefined, T);
    t('si el mapa se cae: «sin» (la app deja escribirla a mano)', r.s === 200 && r.j.sin === true, r);
    r = await call('GET', '/api/geo/direccion?lat=-29.1&lng=-62.9', undefined, T);
    t('y el fallo no se recuerda: se vuelve a intentar', r.s === 200 && r.j.sin === true && M.log.length === n + 2, { n: M.log.length - n });
    const huecos = M.log.slice(1).map((e, i) => e.ts - M.log[i].ts);
    t('entre una consulta al mapa y la siguiente pasa más de un segundo (lo pide Nominatim)', huecos.length >= 4 && huecos.every(h => h >= 950), huecos);
  } finally { if (failN && process.env.VERLOG) console.log(srv.log().split('\n').slice(-12).join('\n')); await srv.stop(); await M.stop(); }
  console.log('\n' + okN + ' ok, ' + failN + ' con fallas');
  process.exit(failN ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
