'use strict';
/* Al terminar una instalación de un abonado nuevo, el servidor deja el alta con la fecha del cierre y el «cobrar desde» en el mes siguiente
   (antes quedaban con la fecha en que se cargó el cliente y figuraba debiendo el mes de la instalación), y suma los servicios que el técnico anotó
   (Multimedia…). Un cliente que ya existía, que se muda o que ya pagó mensualidades no se toca. El técnico cobra el servicio a su precio de lista. */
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
const sumaMes = (ym, n) => { const [y, m] = ym.split('-').map(Number), x = y * 12 + (m - 1) + n; return Math.floor(x / 12) + '-' + String(x % 12 + 1).padStart(2, '0'); };
(async () => {
  const code = 'TEST-CODE-1234-ABCD', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-cierre-'));
  const srv = await start({ code, dir, vars: { DISP_APROBAR: '0' } });
  BASE = srv.base;
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A = r.j.token;
    await call('POST', '/api/users', { usuario: 'tec1', nombre: 'Pedro', role: 'tecnico', clave: 'pedro1', permisos: { cobrarCampo: true } }, A);
    const T = (await call('POST', '/api/login', { usuario: 'tec1', clave: 'pedro1' })).j.token;
    const hoy = ar(Date.now()), mes = hoy.slice(0, 7), sig = sumaMes(mes, 1), hace8 = ar(Date.now() - 8 * 864e5), hace60 = ar(Date.now() - 60 * 864e5);
    const base = { estado: 'activo', dir: 'Calle 1', loc: 'Añatuya', mod: Date.now() };
    /* clientes: nuevo (cargado hace 8 días con la orden), mudanza (ya tuvo una instalación), con mensualidad paga, viejo (cargado hace 60 días) y «sin cargo» */
    const clientes = {
      cNuevo: Object.assign({ nombre: 'Nuevo Uno', alta: hace8, desde: sumaMes(hace8.slice(0, 7), 1), creado: Date.now() - 8 * 864e5 }, base),
      cMudo: Object.assign({ nombre: 'Se Muda', alta: hace8, desde: sumaMes(hace8.slice(0, 7), 1), creado: Date.now() - 8 * 864e5 }, base),
      cPaga: Object.assign({ nombre: 'Ya Paga', alta: hace8, desde: mes, creado: Date.now() - 8 * 864e5 }, base),
      cViejo: Object.assign({ nombre: 'Cliente Viejo', alta: hace60, desde: sumaMes(hace60.slice(0, 7), 1), creado: Date.now() - 60 * 864e5 }, base),
      cSin: Object.assign({ nombre: 'Sin Cargo', alta: hace8, desde: sumaMes(hace8.slice(0, 7), 1), creado: Date.now() - 8 * 864e5, sinCargo: true }, base),
      cFuturo: Object.assign({ nombre: 'Desde Más Adelante', alta: hace8, desde: sumaMes(mes, 3), creado: Date.now() - 8 * 864e5 }, base)
    };
    r = await call('PATCH', '/api/doc/clientes/c01', { data: { items: clientes } }, A);
    t('la oficina carga los clientes', r.s === 200, r);
    const ord = (cid, extra) => Object.assign({ estado: 'en_curso', creado: hace8, mod: Date.now(), clientId: cid, tipo: 'instalacion', tecnico: 'x', fecha: hace8 }, extra || {});
    const cierre = (cid, extra) => Object.assign(ord(cid), { estado: 'hecha', cierre: hoy + ' 10:00', resultado: 'Listo' }, extra || {});
    const mesOrd = hace8.slice(0, 7);
    /* una instalación terminada antes de la de «Se Muda» y un pago de mensualidad de «Ya Paga» */
    await call('PATCH', '/api/doc/ordenes/' + mesOrd, { data: { items: { oPrev: Object.assign(ord('cMudo'), { estado: 'hecha', cierre: hace8 + ' 09:00' }) } } }, A);
    await call('PATCH', '/api/doc/pagos/' + mes + '-s01', { data: { items: { pm1: { c: 'cPaga', concepto: 'mensualidad', per: mes, monto: 18000, fecha: hoy, hora: '09:00', recibo: 'R-1', metodo: 'efectivo' } } } }, A);
    for (const id of ['cNuevo', 'cMudo', 'cPaga', 'cViejo', 'cSin', 'cFuturo']) await call('PATCH', '/api/doc/ordenes/' + mesOrd, { data: { items: { ['o_' + id]: ord(id) } } }, T);

    /* ---- el técnico termina la instalación del abonado nuevo y anota Multimedia ---- */
    r = await call('PATCH', '/api/doc/ordenes/' + mesOrd, { data: { items: { o_cNuevo: cierre('cNuevo', { extrasPedidos: ['multimedia', 'multimedia', 'inventado!', 'multimedia_net'] }) } } }, T);
    t('el técnico cierra la instalación', r.s === 200, r);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    const n = r.j.data.items.cNuevo;
    t('el alta queda con el día del cierre, no con el de la carga', n.alta === hoy, n.alta);
    t('«cobrar desde» pasa al mes siguiente al de la instalación', n.desde === sig, [n.desde, sig]);
    t('los servicios anotados se suman al cliente (sin repetir ni inventar)', JSON.stringify(n.extras) === JSON.stringify(['multimedia', 'multimedia_net']), n.extras);
    r = await call('GET', '/api/doc/ordenes/' + mesOrd, undefined, A);
    const oN = r.j.data.items.o_cNuevo;
    t('la orden guarda qué hizo el servidor (la oficina lo ve)', oN.auto && oN.auto.alta === hoy && oN.auto.desde === sig && oN.auto.extras.length === 2, oN.auto);
    t('y solo quedan los servicios válidos', JSON.stringify(oN.extrasPedidos) === JSON.stringify(['multimedia', 'multimedia_net']), oN.extrasPedidos);
    r = await call('GET', '/api/doc/ordenes/' + mesOrd, undefined, T);
    t('el técnico no ve lo que cambió en la facturación', r.s === 200 && !('auto' in r.j.data.items.o_cNuevo) && r.j.data.items.o_cNuevo.extrasPedidos.length === 2, r.j.data.items.o_cNuevo);
    r = await call('GET', '/api/doc/clientes/c01', undefined, T);
    t('el técnico sigue sin ver los servicios del cliente', !('extras' in r.j.data.items.cNuevo), r.j.data.items.cNuevo);

    /* ---- no se toca a quien no es un abonado nuevo ---- */
    const sinTocar = async (cid, nombre, ped) => {
      const antes = (await call('GET', '/api/doc/clientes/c01', undefined, A)).j.data.items[cid];
      r = await call('PATCH', '/api/doc/ordenes/' + mesOrd, { data: { items: { ['o_' + cid]: cierre(cid, ped ? { extrasPedidos: ped } : {}) } } }, T);
      const desp = (await call('GET', '/api/doc/clientes/c01', undefined, A)).j.data.items[cid];
      t(nombre, r.s === 200 && desp.alta === antes.alta && desp.desde === antes.desde && JSON.stringify(desp.extras || null) === JSON.stringify(antes.extras || null), [antes.alta, desp.alta, antes.desde, desp.desde]);
      return (await call('GET', '/api/doc/ordenes/' + mesOrd, undefined, A)).j.data.items['o_' + cid];
    };
    const oMudo = await sinTocar('cMudo', 'una mudanza (ya tuvo una instalación terminada) no cambia su facturación', ['multimedia']);
    t('y la oficina ve que los servicios no se agregaron', oMudo.auto && JSON.stringify(oMudo.auto.sinAplicar) === JSON.stringify(['multimedia']), oMudo.auto);
    await sinTocar('cPaga', 'quien ya pagó una mensualidad no cambia su facturación');
    await sinTocar('cViejo', 'un cliente cargado mucho antes que la orden no cambia su facturación');
    await sinTocar('cSin', 'un servicio «sin cargo» no se toca');

    /* ---- si ya estaba más adelante, se respeta ---- */
    r = await call('PATCH', '/api/doc/ordenes/' + mesOrd, { data: { items: { o_cFuturo: cierre('cFuturo') } } }, T);
    r = await call('GET', '/api/doc/clientes/c01', undefined, A);
    t('un «cobrar desde» que ya estaba más adelante se respeta, pero el alta es la de hoy', r.j.data.items.cFuturo.desde === sumaMes(mes, 3) && r.j.data.items.cFuturo.alta === hoy, [r.j.data.items.cFuturo.desde, r.j.data.items.cFuturo.alta]);

    /* ---- cerrar de nuevo no repite ni pisa nada, y no se puede falsificar lo que anota el servidor ---- */
    r = await call('PATCH', '/api/doc/ordenes/' + mesOrd, { data: { items: { o_cNuevo: Object.assign(cierre('cNuevo', { extrasPedidos: ['multimedia'] }), { auto: { alta: '2020-01-01', desde: '2020-02', extras: [] } }) } } }, T);
    r = await call('GET', '/api/doc/ordenes/' + mesOrd, undefined, A);
    t('lo que anota el servidor no se puede cargar ni pisar desde afuera', r.j.data.items.o_cNuevo.auto.alta === hoy && r.j.data.items.o_cNuevo.auto.desde === sig, r.j.data.items.o_cNuevo.auto);
    r = await call('PATCH', '/api/doc/ordenes/' + mesOrd, { data: { items: { o_cPaga: Object.assign(ord('cPaga'), { auto: { alta: '2020-01-01', desde: '2020-02' } }) } } }, T);
    r = await call('GET', '/api/doc/ordenes/' + mesOrd, undefined, A);
    t('ni siquiera en una orden que todavía no se cerró', !('auto' in r.j.data.items.o_cPaga), r.j.data.items.o_cPaga);

    /* ---- cobro del servicio en la puerta ---- */
    r = await call('GET', '/api/doc/ajustes/general', undefined, T);
    const sv = (r.j.data.servicios || []).find(x => x.id === 'multimedia');
    t('quien cobra en la calle ve el precio de lista de los servicios (lo necesita para cobrar)', !sv || sv.precio === 15000, r.j.data.servicios);
    const pg = (id, it) => call('PATCH', '/api/doc/pagos/' + mes + '-s02', { data: { items: { [id]: Object.assign({ c: 'cNuevo', concepto: 'otro', monto: 15000, fecha: hoy, hora: '10:05', recibo: 'R-9', metodo: 'efectivo', nota: 'Multimedia (primer mes)', svc: 'multimedia' }, it || {}) } } }, T);
    r = await pg('s1', { monto: 12000 });
    t('el técnico no puede cobrar el servicio a otro precio', r.s >= 400, r);
    r = await pg('s2', { svc: 'inventado' });
    t('ni un servicio que no existe', r.s >= 400, r);
    r = await pg('s3', { concepto: 'reclamo' });
    t('ni usar el servicio con otro concepto', r.s >= 400, r);
    r = await pg('s4');
    t('cobra Multimedia a su precio de lista', r.s === 200, r);
    r = await pg('s5', { svc: 'multimedia_net', monto: 5000, nota: 'Multimedia Net (primer mes)' });
    t('y Multimedia Net al suyo', r.s === 200, r);
  } catch (e) { failN++; console.log('FAIL excepción', e); }
  finally { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); console.log(`\n${okN} ok, ${failN} con fallas`); process.exit(failN ? 1 : 0); }
})();
