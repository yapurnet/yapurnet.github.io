'use strict';
/* ONU sin cliente: el servidor propone qué clientes pueden ser el dueño, DESCARTANDO a los que ya tienen su ONU (serie en la ficha, vínculo a mano) y a los de baja,
   mirando el nombre que la ONU tiene en la OLT, el PON (IP 10.20.4P.x) y que el final de la IP coincida con el número de la ONU. Y cuenta por PON qué queda sin pareja. */
const fs = require('fs'), path = require('path'), os = require('os');
const { start } = require('./harness');
let BASE = '', okN = 0, failN = 0;
const t = (name, cond, extra) => { if (cond) { okN++; console.log('ok   ' + name); } else { failN++; console.log('FAIL ' + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 400) : '')); } };
async function call(method, p, body, token) {
  const r = await fetch(BASE + p, { method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch (e) { /* sin cuerpo */ }
  return { s: r.status, j };
}
(async () => {
  const code = 'TEST-CODE-1234-ABCD', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yapur-oltcand-'));
  const srv = await start({ code, dir, vars: { DISP_APROBAR: '0' } });
  BASE = srv.base;
  try {
    let r = await call('POST', '/api/setup', { codigo: code, usuario: 'mauro', clave: 'claveSegura1', nombre: 'Mauro' });
    const A = r.j.token;
    await call('POST', '/api/users', { usuario: 'tec1', nombre: 'Pedro', role: 'tecnico', clave: 'pedro1' }, A);
    const T = (await call('POST', '/api/login', { usuario: 'tec1', clave: 'pedro1' })).j.token;
    const act = (id, nombre, ip, extra) => Object.assign({ id, nombre, ip, estado: 'activo', dir: 'Calle ' + id, loc: 'Añatuya', tec: 'fibra' }, extra || {});
    r = await call('PATCH', '/api/doc/clientes/c001', { data: { items: {
      a: act('a', 'Leguizamon Carlos Oscar', '10.20.42.31'),            /* PON 2, mismo nombre y su IP termina en 31 */
      b: act('b', 'Leguizamon Fabian Oscar', '10.20.44.49'),            /* nombre parecido pero IP de otro PON: no es candidato */
      c: act('c', 'Noemi Mercado', '10.20.47.25'),                      /* único cliente del PON 7 sin ONU, y su IP termina en 25 */
      d: act('d', 'Con Equipo Pepe', '10.20.45.12', { equipo: 'TPLGAAAA1111' }),   /* ya tiene su ONU: se descarta */
      e: act('e', 'Vinculado Manual', '10.20.45.90'),                   /* vinculado a mano: se descarta */
      f: act('f', 'Chaparro Romina', '10.20.45.8'),                     /* PON 5, nombre parecido */
      g: act('g', 'Chaparro Claudia', '10.20.45.44'),
      h: act('h', 'Baja Chaparro', '10.20.45.77', { estado: 'baja' }),  /* de baja: no cuenta */
      i: act('i', 'Maldonado Manuel Ramon', '192.168.100.64', { tec: 'wireless' }),  /* sin IP de fibra: solo por nombre */
      j: act('j', 'Cliente Solo Perez', '10.20.41.7')                   /* único cliente del PON 1 sin ONU, y hay una sola ONU suelta en el PON 1 */
    } } }, A);
    t('se cargan clientes de prueba', r.s === 200, r);
    const TK = (await call('POST', '/api/olt/token', {}, A)).j.token;
    r = await call('POST', '/api/olt/ingest', { lect: [
      { sn: 'TPLGAAAA1111', rx: -20, est: 'online', port: '5/12', name: 'Con Equipo Pepe' },
      { sn: 'TPLGBBBB2222', rx: -21, est: 'online', port: '5/91', name: 'Vinculado Manual' },
      { sn: 'TPLGCCCC3333', rx: -22, est: 'online', port: '2/31', name: 'Carlos Oscar Leguizamon' },
      { sn: 'TPLGDDDD4444', rx: -23, est: 'online', port: '7/25', name: 'PANADERIA 9 de JULIO' },
      { sn: 'TPLGEEEE5555', rx: -24, est: 'online', port: '5/90', name: 'Chaparro' },
      { sn: 'TPLGFFFF6666', rx: -25, est: 'online', port: '7/33', name: 'Maldonado-Manuel' },
      { sn: 'TPLGGGGG7777', rx: -22, est: 'online', port: '3/50', name: 'Nadie Conocido' },
      { sn: 'TPLGHHHH8888', rx: -22, est: 'online', port: '1/50', name: 'Casa del Fondo' }] }, TK);
    t('el lector manda las ONU con su nombre de la OLT', r.s === 200 && r.j.guardadas === 8, r);
    r = await call('POST', '/api/olt/vincular', { cid: 'e', q: 'BBBB2222' }, A);
    t('se vincula a mano la ONU del cliente «Vinculado Manual»', r.s === 200, r);
    r = await call('GET', '/api/olt?vec=1', undefined, A);
    const J = r.j || {}, C = J.cand || {}, nom = k => (C[k] || []).map(x => x.n);
    t('hay 6 ONU sin cliente (las que ya tienen cliente no cuentan)', J.sin && J.sin.length === 6, J.sin && J.sin.map(o => o.name));
    t('«Carlos Oscar Leguizamon» 2/31: primero el cliente de mismo nombre con IP .42.31', nom('TPLGCCCC3333')[0] === 'Leguizamon Carlos Oscar', C.TPLGCCCC3333);
    t('…y dice por qué: mismo nombre y su IP termina en el número de la ONU', /mismo nombre/.test(C.TPLGCCCC3333[0].m) && /termina en 31/.test(C.TPLGCCCC3333[0].m), C.TPLGCCCC3333);
    t('el de nombre parecido pero con IP de otro PON no se propone', !nom('TPLGCCCC3333').includes('Leguizamon Fabian Oscar'), C.TPLGCCCC3333);
    t('«PANADERIA 9 de JULIO» 7/25: Noemi Mercado, porque su IP termina en 25 (en el PON 7 hay dos ONU sueltas: no es «el único»)', nom('TPLGDDDD4444').join() === 'Noemi Mercado' && /termina en 25/.test(C.TPLGDDDD4444[0].m) && !/único/.test(C.TPLGDDDD4444[0].m), C.TPLGDDDD4444);
    t('«Casa del Fondo» 1/50: sin nombre que ayude, pero es la única ONU suelta y el único cliente sin ONU del PON 1', nom('TPLGHHHH8888').join() === 'Cliente Solo Perez' && /único del PON 1/.test(C.TPLGHHHH8888[0].m), C.TPLGHHHH8888);
    t('«Chaparro» 5/90: las dos Chaparro sin ONU, sin la de baja ni los que ya tienen ONU', nom('TPLGEEEE5555').sort().join() === 'Chaparro Claudia,Chaparro Romina', C.TPLGEEEE5555);
    t('un cliente que ya tiene su ONU (serie en la ficha) se descarta', !Object.values(C).flat().some(x => x.cid === 'd'), C);
    t('un cliente vinculado a mano se descarta', !Object.values(C).flat().some(x => x.cid === 'e'), C);
    t('un cliente de baja no se propone', !Object.values(C).flat().some(x => x.cid === 'h'), C);
    t('un cliente sin IP de fibra (antena) se propone por el nombre', nom('TPLGFFFF6666').join() === 'Maldonado Manuel Ramon', C.TPLGFFFF6666);
    t('una ONU con nombre que no se parece a nadie y un PON sin clientes pendientes no tiene propuesta', C.TPLGGGGG7777 === undefined, C.TPLGGGGG7777);
    t('por descarte: PON 5 → 1 ONU y 2 clientes; PON 7 → 2 y 1; PON 1 → 1 y 1; PON 3 → 1 y 0', J.desc && J.desc['5'].onus === 1 && J.desc['5'].clientes === 2 && J.desc['7'].onus === 2 && J.desc['7'].clientes === 1 && J.desc['1'].onus === 1 && J.desc['1'].clientes === 1 && J.desc['3'].onus === 1 && J.desc['3'].clientes === 0, J.desc);
    const SO = J.sinOnu || {};
    t('lista del descarte: PON 5 trae las dos Chaparro (ordenadas por el final de la IP) y no a los que ya tienen ONU ni a los de baja', (SO['5'] || []).map(x => x.n).join() === 'Chaparro Romina,Chaparro Claudia', SO['5']);
    t('…y cada uno trae su IP, su dirección y el final de la IP', SO['5'][0].ip === '10.20.45.8' && SO['5'][0].ipn === 8 && /Calle f/.test(SO['5'][0].dir), SO['5'][0]);
    t('solo vienen los PON que tienen ONU suelta (el PON 4 no)', SO['4'] === undefined && SO['1'].length === 1 && SO['7'].length === 1, Object.keys(SO));
    r = await call('GET', '/api/olt?vec=1', undefined, T);
    t('el técnico no recibe propuestas ni ONU sin cliente', r.s === 403 || (r.j && r.j.cand === undefined && r.j.sin.length === 0), r.j && Object.keys(r.j));
    r = await call('GET', '/api/olt', undefined, A);
    t('sin pedirlo (?vec=1) tampoco se calculan: el aviso de cada 15 min no paga ese trabajo', r.j.cand === undefined && r.j.desc === undefined, r.j && Object.keys(r.j));
    r = await call('POST', '/api/olt/vincular', { cid: 'a', q: 'CCCC3333' }, A);
    r = await call('GET', '/api/olt?vec=1', undefined, A);
    t('al vincular una propuesta, esa ONU deja de estar sin cliente y su cliente deja de ser candidato', r.j.sin.length === 5 && !Object.values(r.j.cand || {}).flat().some(x => x.cid === 'a'), r.j.sin.length);
  } catch (e) { failN++; console.log('FAIL error', e); }
  finally { await srv.stop(); }
  console.log('\n' + okN + ' ok, ' + failN + ' con fallas');
  process.exit(failN ? 1 : 0);
})();
