'use strict';
/* Al terminar la instalación de un abonado «por instalar», el servidor lo deja ACTIVO (el técnico no puede cambiar el estado y la oficina no tiene que acordarse),
   con su renglón «Servicio activado» en el historial. Y el técnico, que no recibe el DNI de los clientes, sí sabe si ya está cargado (dniOk) para no pedírselo de nuevo. */
const fs = require('fs'), path = require('path'), os = require('os');
const { start } = require('./harness');
let BASE = '', okN = 0, failN = 0;
const t = (name, cond, extra) => { if (cond) { okN++; console.log('ok   ' + name); } else { failN++; console.log('FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 300) : '')); } };
async function call(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* sin cuerpo */ }
  return { s: r.status, j };
}
const ar = ms => new Date(ms - 3 * 3600e3).toISOString().slice(0, 10);
(async () => {
  const code = 'TEST-CODE-1234-ABCD', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-activar-'));
  const srv = await start({ code, dir, vars: { DISP_APROBAR: '0' } });
  BASE = srv.base;
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A = r.j.token;
    await call('POST', '/api/users', { usuario: 'tec1', nombre: 'Pedro', role: 'tecnico', clave: 'pedro1', permisos: {} }, A);
    const T = (await call('POST', '/api/login', { usuario: 'tec1', clave: 'pedro1' })).j.token;
    const hoy = ar(Date.now()), hace8 = ar(Date.now() - 8 * 864e5), hace60 = ar(Date.now() - 60 * 864e5), mes = hace8.slice(0, 7);
    const base = { estado: 'pendiente', dir: 'Calle 1', loc: 'Añatuya', mod: Date.now() };
    const clientes = {
      cNuevo: Object.assign({ nombre: 'Luciana Nueva', alta: hace8, desde: '2027-01', creado: Date.now() - 8 * 864e5, dni: '48409567' }, base),
      cViejo: Object.assign({ nombre: 'Pendiente Viejo', alta: hace60, creado: Date.now() - 60 * 864e5 }, base),
      cSin: Object.assign({ nombre: 'Sin Cargo', alta: hace8, creado: Date.now() - 8 * 864e5, sinCargo: true }, base),
      cAct: Object.assign({ nombre: 'Ya Activo', alta: hace60, creado: Date.now() - 60 * 864e5, hist: [{ f: hace60, t: 'activacion' }] }, base, { estado: 'activo' })
    };
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: clientes } }, A);
    t('la oficina carga los clientes', r.s === 200, r);
    const ord = (cid, extra) => Object.assign({ estado: 'en_curso', creado: hace8, mod: Date.now(), clientId: cid, tipo: 'instalacion', tecnico: 'x', fecha: hace8 }, extra || {});
    const cierre = cid => Object.assign(ord(cid), { estado: 'hecha', cierre: hoy + ' 10:00', resultado: 'Listo' });
    for (const id of ['cNuevo', 'cViejo', 'cSin', 'cAct']) await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { ['o_' + id]: ord(id) } } }, T);

    /* ---- el técnico termina la instalación ---- */
    r = await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o_cNuevo: cierre('cNuevo') } } }, T);
    t('el técnico cierra la instalación', r.s === 200, r);
    let cs = (await call('GET', '/api/doc/clientes/c01', undefined, A)).j.data.items;
    t('el abonado queda ACTIVO', cs.cNuevo.estado === 'activo', cs.cNuevo.estado);
    t('con el renglón «Servicio activado» de hoy en el historial', (cs.cNuevo.hist || []).some(h => h.t === 'activacion' && h.f === hoy), cs.cNuevo.hist);
    t('y el alta es la de hoy', cs.cNuevo.alta === hoy, cs.cNuevo.alta);
    const o = (await call('GET', '/api/doc/ordenes/' + mes, undefined, A)).j.data.items.o_cNuevo;
    t('la orden anota que el cliente pasó a activo', o.auto && o.auto.activado === true, o.auto);

    /* un «por instalar» cargado hace mucho también se activa: lo que no cambia es la facturación de quien ya era activo */
    await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o_cViejo: cierre('cViejo') } } }, T);
    cs = (await call('GET', '/api/doc/clientes/c01', undefined, A)).j.data.items;
    t('un «por instalar» cargado hace 60 días también se activa', cs.cViejo.estado === 'activo' && cs.cViejo.alta === hoy, [cs.cViejo.estado, cs.cViejo.alta]);

    await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o_cSin: cierre('cSin') } } }, T);
    cs = (await call('GET', '/api/doc/clientes/c01', undefined, A)).j.data.items;
    t('un servicio «sin cargo» no se toca', cs.cSin.estado === 'pendiente', cs.cSin.estado);
    await call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { o_cAct: cierre('cAct') } } }, T);
    cs = (await call('GET', '/api/doc/clientes/c01', undefined, A)).j.data.items;
    t('quien ya estaba activo no suma otro renglón de activación', cs.cAct.hist.length === 1, cs.cAct.hist);

    /* ---- el técnico no ve el DNI, pero sí si ya está cargado ---- */
    const vt = (await call('GET', '/api/doc/clientes/c01', undefined, T)).j.data.items;
    t('el técnico no recibe el DNI', !('dni' in vt.cNuevo), vt.cNuevo);
    t('pero sabe que ya está cargado', vt.cNuevo.dniOk === true, vt.cNuevo.dniOk);
    t('y que a otro cliente le falta', !vt.cViejo.dniOk, vt.cViejo.dniOk);
    t('la oficina ve el DNI y no el aviso', cs.cNuevo.dni === '48409567' && !('dniOk' in cs.cNuevo), cs.cNuevo);
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: { cViejo: { dni: '30111222', dniOk: true, mod: Date.now() } } } }, T);
    t('el técnico puede cargar el DNI de un cliente', r.s === 200, r);
    cs = (await call('GET', '/api/doc/clientes/c01', undefined, A)).j.data.items;
    t('queda guardado para la oficina', cs.cViejo.dni === '30111222', cs.cViejo.dni);
    t('y el aviso nunca se guarda en la ficha', !('dniOk' in cs.cViejo), cs.cViejo);
    const vt2 = (await call('GET', '/api/doc/clientes/c01', undefined, T)).j.data.items;
    t('ahora el técnico ve que está cargado', vt2.cViejo.dniOk === true && !('dni' in vt2.cViejo), vt2.cViejo);
  } catch (e) { failN++; console.log('FAIL error', e); }
  finally { await srv.stop(); }
  console.log('\n' + okN + ' ok, ' + failN + ' con fallas');
  process.exit(failN ? 1 : 0);
})();
