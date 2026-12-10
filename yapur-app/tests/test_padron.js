'use strict';
/* Buscar el nombre completo y el domicilio de una persona por su DNI (o CUIT/CUIL) en el padrón de ARCA, contra un ARCA de mentira.
   Solo la oficina y el administrador; de ARCA se toma únicamente el nombre y el domicilio fiscal; el acceso usa el servicio del padrón y se reutiliza; hay un tope de consultas. */
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const { start } = require('./harness');
const { mockArca } = require('./arca_mock');
let BASE = '', okN = 0, failN = 0;
const t = (name, cond, extra) => { if (cond) { okN++; console.log('ok   ' + name); } else { failN++; console.log('FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 400) : '')); } };
async function call(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* sin cuerpo */ }
  return { s: r.status, j };
}
const sh = (args, o) => execFileSync('openssl', args, Object.assign({ encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }, o));
(async () => {
  const code = 'TEST-CODE-1234-ABCD', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-padron-'));
  const M = mockArca(dir, dir + '/cert.pem'), log = M.log, est = M.est;
  const mockUrl = await M.start();
  const srv = await start({ code, dir, vars: { DISP_APROBAR: '0', ARCA_MOCK: mockUrl } });
  BASE = srv.base;
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A = r.j.token;
    await call('POST', '/api/users', { usuario: 'cobra', nombre: 'Brenda', role: 'oficina', clave: 'brenda12' }, A);
    await call('POST', '/api/users', { usuario: 'tec', nombre: 'Pedro', role: 'tecnico', clave: 'pedro12' }, A);
    const O = (await call('POST', '/api/login', { usuario: 'cobra', clave: 'brenda12' })).j.token;
    const T = (await call('POST', '/api/login', { usuario: 'tec', clave: 'pedro12' })).j.token;
    r = await call('GET', '/api/padron?doc=32547831', undefined, O);
    t('sin certificado de ARCA avisa qué falta', r.s === 400 && /certificado de ARCA/.test(r.j.error || r.j.message || ''), r);
    /* certificado, igual que para facturar */
    await call('PUT', '/api/doc/ajustes/general', { data: { recibo: { leyenda: 'YAPUR.NET', razon: 'YAPUR Miguel Matias', cuit: '20325478307', iibb: '20325478307', dom: 'Lavalle 157' } } }, A);
    r = await call('POST', '/api/arca/clave', {}, A);
    fs.writeFileSync(dir + '/req.csr', r.j.csr);
    sh(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', dir + '/ca.key', '-out', dir + '/ca.pem', '-subj', '/CN=AC Prueba', '-days', '30']);
    sh(['x509', '-req', '-in', dir + '/req.csr', '-CA', dir + '/ca.pem', '-CAkey', dir + '/ca.key', '-CAcreateserial', '-out', dir + '/cert.pem', '-days', '730']);
    await call('POST', '/api/arca/certificado', { pem: fs.readFileSync(dir + '/cert.pem', 'utf8') }, A);
    await call('PUT', '/api/arca', { pv: 3, amb: 'prod' }, A);

    /* ---- ARCA todavía no habilitó el servicio del padrón ---- */
    est.padronSinPermiso = true;
    r = await call('GET', '/api/padron?doc=32547831', undefined, O);
    t('si ARCA no autorizó el servicio, lo dice con el nombre del servicio', r.s === 409 && /ws_sr_constancia_inscripcion/.test(r.j.error || r.j.message || '') && r.j.code === 'padron_sin_permiso', r);
    est.padronSinPermiso = false;

    /* ---- la búsqueda ---- */
    est.padron['20325478315'] = { ape: 'YAPUR', nom: 'MAURO MIGUEL', dir: 'AV BELGRANO 500', loc: 'AÑATUYA', prov: 'SANTIAGO DEL ESTERO' };
    r = await call('GET', '/api/padron?doc=32547831', undefined, O);
    t('con el DNI sale el nombre completo, apellido primero', r.s === 200 && r.j.personas.length === 1 && r.j.personas[0].nombre === 'Yapur Mauro Miguel', r);
    t('con el CUIL que le corresponde', r.j.personas[0].doc === '20-32547831-5', r.j.personas[0]);
    t('se consultó con el servicio del padrón y a nombre de YAPUR.NET', log.servicios.includes('ws_sr_constancia_inscripcion') && log.padron.every(x => x.rep === '20325478307' && x.tok), [log.servicios, log.padron]);
    t('viene el domicilio fiscal, con mayúsculas prolijas (Av. Belgrano 500, Añatuya)', r.j.personas[0].domicilio && r.j.personas[0].domicilio.dir === 'Av. Belgrano 500' && r.j.personas[0].domicilio.loc === 'Añatuya' && r.j.personas[0].domicilio.prov === 'Santiago del Estero', r.j.personas[0]);
    t('y nada más de ARCA (ni situación impositiva ni códigos)', Object.keys(r.j.personas[0]).sort().join() === 'baja,doc,domicilio,nombre,tipo' && Object.keys(r.j.personas[0].domicilio).sort().join() === 'dir,loc,prov', Object.keys(r.j.personas[0]));
    const logins = log.wsaa;
    r = await call('GET', '/api/padron?doc=32547831', undefined, O);
    t('el permiso de acceso se reutiliza: no se pide otro', log.wsaa === logins && r.s === 200, [log.wsaa, logins]);
    est.padron['23325478314'] = { ape: 'YAPUR', nom: 'MARIA' };
    r = await call('GET', '/api/padron?doc=32547831', undefined, O);
    t('si el mismo número es de un varón y de una mujer, devuelve las dos personas', r.j.personas.length === 2 && r.j.personas[1].nombre === 'Yapur Maria', r.j);
    t('«S/N» queda en mayúsculas', r.j.personas.length === 2 && (await call('GET', '/api/padron?doc=20111222', undefined, O)).j.personas[0].domicilio.dir === 'Calle 9 de Julio S/N');
    t('una persona sin domicilio en ARCA viene con domicilio vacío (null)', r.j.personas[1].domicilio === null, r.j.personas[1]);
    r = await call('GET', '/api/padron?doc=11111111', undefined, O);
    t('un DNI que ARCA no tiene devuelve la lista vacía', r.s === 200 && r.j.personas.length === 0, r);
    r = await call('GET', '/api/padron?doc=20-32547831-5', undefined, O);
    t('también con CUIT o CUIL escrito entero', r.s === 200 && r.j.personas.length === 1 && r.j.personas[0].nombre === 'Yapur Mauro Miguel', r);
    est.padron['33693450239'] = { razon: 'DISTRIBUIDORA SUR SRL' };
    r = await call('GET', '/api/padron?doc=33693450239', undefined, A);
    t('una empresa sale con su razón social (el administrador también puede)', r.s === 200 && r.j.personas[0].nombre === 'Distribuidora Sur SRL', r);
    r = await call('GET', '/api/padron?doc=20325478316', undefined, O);
    t('un CUIT con el verificador mal se rechaza', r.s === 400, r);
    r = await call('GET', '/api/padron?doc=123', undefined, O);
    t('un número que no es DNI ni CUIT se rechaza', r.s === 400, r);
    r = await call('GET', '/api/padron?doc=32547831', undefined, T);
    t('un técnico no puede buscar', r.s === 403, r);
    r = await call('GET', '/api/padron?doc=32547831');
    t('sin iniciar sesión tampoco', r.s === 401, r.s);

    /* ---- tope de consultas ---- */
    let ultimo = 0;
    for (let i = 0; i < 45; i++) { r = await call('GET', '/api/padron?doc=3254783' + (i % 10), undefined, O); if (r.s === 429) { ultimo = i; break; } }
    t('después de muchas búsquedas seguidas pide esperar', r.s === 429 && ultimo > 20, [r.s, ultimo]);
  } catch (e) { failN++; console.log('FAIL error', e); }
  finally { await srv.stop(); await M.stop(); }
  console.log('\n' + okN + ' ok, ' + failN + ' con fallas');
  process.exit(failN ? 1 : 0);
})();
