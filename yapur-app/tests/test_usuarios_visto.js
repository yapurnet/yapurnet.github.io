'use strict';
/* La lista de usuarios del administrador trae «visto»: la última vez que alguna sesión del usuario usó la app. «Último ingreso» (last_login) es solo cuando puso la clave,
   y como la sesión queda abierta, un técnico que trabaja todos los días puede figurar con un ingreso de hace un mes (caso Fernando Paz). */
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
  const code = 'TEST-CODE-1234-ABCD', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-visto-'));
  const srv = await start({ code, dir, vars: { DISP_APROBAR: '0' } });
  BASE = srv.base;
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A = r.j.token;
    await call('POST', '/api/users', { usuario: 'tec1', nombre: 'Fernando Paz', role: 'tecnico', clave: 'fer1234' }, A);
    await call('POST', '/api/users', { usuario: 'tec2', nombre: 'Nunca Entró', role: 'tecnico', clave: 'nun1234' }, A);
    const T = (await call('POST', '/api/login', { usuario: 'tec1', clave: 'fer1234' })).j.token;
    let us = (await call('GET', '/api/users', undefined, A)).j.users;
    const f = us.find(u => u.usuario === 'tec1'), n = us.find(u => u.usuario === 'tec2');
    t('el que entró figura con «visto» (la sesión recién abierta)', f && typeof f.visto === 'number' && Math.abs(f.visto - Date.now()) < 60e3, f);
    t('quien nunca entró no tiene «visto»', n && n.visto === null, n);
    t('«Último ingreso» sigue siendo el de la clave', f && typeof f.last_login === 'number', f);
    r = await call('GET', '/api/users', undefined, T);
    t('un técnico no puede ver la lista de usuarios', r.s === 403, r.s);
  } catch (e) { failN++; console.log('FAIL error', e); }
  finally { await srv.stop(); }
  console.log('\n' + okN + ' ok, ' + failN + ' con fallas');
  process.exit(failN ? 1 : 0);
})();
