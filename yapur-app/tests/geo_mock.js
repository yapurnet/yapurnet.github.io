'use strict';
/* Un «Nominatim» (el servicio de OpenStreetMap que dice la calle de unas coordenadas) de mentira, para las pruebas.
   Puntos conocidos:  Lugones (-28.4603, -62.8411): calle y barrio, sin número · Mitre (-28.4700, -62.8300): con número ·
   lat -28.9: «no sé» (vacío) · lat -29.1: se cae (error 500). */
const http = require('http');
function mockGeo() {
  const log = [];
  const srv = http.createServer((rq, rs) => {
    const u = new URL(rq.url, 'http://x');
    log.push({ ts: Date.now(), path: u.pathname, q: Object.fromEntries(u.searchParams), ua: rq.headers['user-agent'] || '' });
    rs.setHeader('content-type', 'application/json');
    if (u.pathname !== '/reverse') { rs.statusCode = 404; return rs.end('{}'); }
    const lat = parseFloat(u.searchParams.get('lat')), lon = parseFloat(u.searchParams.get('lon'));
    if (Math.abs(lat + 29.1) < 0.05) { rs.statusCode = 500; return rs.end('{"error":"caído"}'); }
    if (Math.abs(lat + 28.9) < 0.05) return rs.end('{"error":"Unable to geocode"}');
    if (Math.abs(lat + 28.47) < 0.002 && Math.abs(lon + 62.83) < 0.002)
      return rs.end(JSON.stringify({ display_name: 'no se tiene que devolver', address: { house_number: '49', road: 'Mitre', neighbourhood: 'Centro', town: 'Añatuya', state: 'Santiago del Estero', country: 'Argentina' } }));
    return rs.end(JSON.stringify({ display_name: 'no se tiene que devolver', address: { road: 'Leopoldo Lugones', suburb: 'Santa Rafaela', town: 'Añatuya', state: 'Santiago del Estero', country: 'Argentina' } }));
  });
  return { log, start: async () => { await new Promise(r => srv.listen(0, '127.0.0.1', r)); return 'http://127.0.0.1:' + srv.address().port; }, stop: () => new Promise(r => srv.close(r)) };
}
module.exports = { mockGeo };
