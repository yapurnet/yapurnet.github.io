'use strict';
/* Quién cerró la orden: lo anota el servidor (nadie lo puede cargar a mano) y, si la cerró otra persona sin técnico asignado, a los técnicos les llega como novedad
   («Mauro ya fue») aunque no entren a mirar. Al reabrirla se borra. */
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
  const code = 'TEST-CODE-1234-ABCD', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-autor-'));
  const srv = await start({ code, dir, vars: { DISP_APROBAR: '0' } });
  BASE = srv.base;
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A = r.j.token;
    const u1 = (await call('POST', '/api/users', { usuario: 'tec1', nombre: 'Pedro', role: 'tecnico', clave: 'pedro1', permisos: {} }, A)).j;
    const u2 = (await call('POST', '/api/users', { usuario: 'tec2', nombre: 'Juan', role: 'tecnico', clave: 'juan11', permisos: {} }, A)).j;
    const id1 = (u1.user || u1).id, id2 = (u2.user || u2).id;
    const T1 = (await call('POST', '/api/login', { usuario: 'tec1', clave: 'pedro1' })).j.token;
    const T2 = (await call('POST', '/api/login', { usuario: 'tec2', clave: 'juan11' })).j.token;
    const hoy = ar(Date.now()), mes = hoy.slice(0, 7);
    const ord = extra => Object.assign({ estado: 'pendiente', creado: hoy, mod: Date.now(), clientId: 'cX', tipo: 'visita', fecha: hoy }, extra || {});
    const nov = async tk => ((await call('GET', '/api/ubicacion/estado', undefined, tk)).j || {}).novedades;
    const leer = async id => (await call('GET', '/api/doc/ordenes/' + mes, undefined, A)).j.data.items[id];
    const put = (id, o, tk) => call('PATCH', '/api/doc/ordenes/' + mes, { data: { items: { [id]: o } } }, tk || A);

    await put('o_libre', ord());
    await put('o_deJuan', ord({ tecnico: id2 }));
    await put('o_deJuan2', ord({ tecnico: id2 }));
    await call('POST', '/api/ordenes/visto', {}, T1); await call('POST', '/api/ordenes/visto', {}, T2);
    t('arrancan sin novedades', (await nov(T1)) === 0 && (await nov(T2)) === 0, [await nov(T1), await nov(T2)]);

    /* ---- la cierra Mauro sin técnico asignado ---- */
    await new Promise(res => setTimeout(res, 15));
    r = await put('o_libre', ord({ estado: 'hecha', cierre: hoy + ' 16:42', resultado: 'Solucionado! Conector', mod: Date.now() }));
    t('Mauro cierra la visita', r.s === 200, r);
    let o = await leer('o_libre');
    t('la orden anota que la cerró Mauro', o.cerroPor === 'Mauro', o);
    t('y su usuario', typeof o.cerroPorId === 'string' && o.cerroPorId.length > 0, o.cerroPorId);
    t('los dos técnicos tienen una novedad', (await nov(T1)) === 1 && (await nov(T2)) === 1, [await nov(T1), await nov(T2)]);

    /* ---- una orden de otro técnico no es novedad para Pedro ---- */
    await new Promise(res => setTimeout(res, 15));
    await put('o_deJuan', ord({ tecnico: id2, estado: 'hecha', cierre: hoy + ' 17:00', mod: Date.now() }));
    t('Pedro no se entera de lo que cerraron en una orden de Juan', (await nov(T1)) === 1, await nov(T1));
    t('Juan sí: era suya', (await nov(T2)) === 2, await nov(T2));

    /* ---- al entrar a Órdenes se marcan como vistas ---- */
    await call('POST', '/api/ordenes/visto', {}, T1);
    t('después de verlas no quedan novedades', (await nov(T1)) === 0, await nov(T1));

    /* ---- nadie puede cargar quién la cerró ---- */
    await new Promise(res => setTimeout(res, 15));
    r = await put('o_deJuan2', ord({ tecnico: id2, estado: 'hecha', cierre: hoy + ' 17:30', mod: Date.now(), cerroPor: 'Mauro', cerroPorId: 'otro' }), T2);
    t('Juan cierra su orden', r.s === 200, r);
    o = await leer('o_deJuan2');
    t('queda como cerrada por Juan, aunque mande otro nombre', o.cerroPor === 'Juan' && o.cerroPorId === id2, o);

    /* ---- una orden libre que cierra el propio técnico no le suma novedad a él, pero sí al otro ---- */
    await put('o_libre2', ord());
    await call('POST', '/api/ordenes/visto', {}, T1); await call('POST', '/api/ordenes/visto', {}, T2);
    await new Promise(res => setTimeout(res, 15));
    await put('o_libre2', ord({ estado: 'hecha', cierre: hoy + ' 18:00', mod: Date.now() }), T1);
    t('Pedro cierra una orden libre: él no recibe aviso', (await nov(T1)) === 0, await nov(T1));
    t('Juan sí se entera', (await nov(T2)) === 1, await nov(T2));

    /* ---- seguir editando una orden ya cerrada no cambia quién la cerró ---- */
    await put('o_libre', ord({ estado: 'hecha', cierre: hoy + ' 16:42', resultado: 'Solucionado! Conector', notas: 'Sin servicio', mod: Date.now() }), A);
    o = await leer('o_libre');
    t('editar una orden cerrada mantiene a quien la cerró', o.cerroPor === 'Mauro', o);

    /* ---- reabrirla borra el dato ---- */
    await put('o_libre', ord({ estado: 'en_curso', mod: Date.now() }));
    o = await leer('o_libre');
    t('al reabrirla se borra quién la cerró', !o.cerroPor && !o.cerroPorId, o);
    await put('o_libre', ord({ estado: 'cancelada', mod: Date.now() }), T2);
    o = await leer('o_libre');
    t('una cancelación también queda a nombre de quien la hizo', o.cerroPor === 'Juan', o);
  } catch (e) { failN++; console.log('FAIL error', e); }
  finally { await srv.stop(); }
  console.log('\n' + okN + ' ok, ' + failN + ' con fallas');
  process.exit(failN ? 1 : 0);
})();
