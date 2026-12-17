/* Gestión YAPUR.NET — servidor en Cloudflare (Worker + Durable Object con SQLite).
   Es el mismo servidor que corría en Node, pero sin máquina propia:
   - Usuarios reales con clave (PBKDF2) y sesiones con token.
   - Cada rol ve y escribe solo lo que le corresponde (los pagos son de solo-agregar).
   - Cambios en tiempo real por Server-Sent Events.
   - Copia automática diaria dentro de la misma base + descarga/restauración manual.
   La app web (carpeta public/) la sirve Cloudflare directamente; este código solo atiende /api/*. */
import { DurableObject } from 'cloudflare:workers';
import * as ARCA from './arca.js';

const VERSION = '2.0.0';
const enc = new TextEncoder();

/* ================= utilidades ================= */
const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rnd = n => crypto.getRandomValues(new Uint8Array(n));
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const safeEq = (a, b) => {
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
};
const bytesOf = s => enc.encode(s).length;
async function gzip(str) {
  const cs = new CompressionStream('gzip'), w = cs.writable.getWriter();
  w.write(enc.encode(str)); w.close();
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}
async function gunzip(u8) {
  const ds = new DecompressionStream('gzip'), w = ds.writable.getWriter();
  w.write(u8); w.close();
  return await new Response(ds.readable).text();
}
/* día en Argentina (UTC-3, sin horario de verano) */
const ymd = (t = Date.now()) => new Date(t - 3 * 3600e3).toISOString().slice(0, 10);

const COLS = new Set(['clientes', 'pagos', 'ordenes', 'planes', 'ajustes', 'red', 'egresos']);
const EGRESO_CATS = ['retiro', 'proveedor', 'devolucion', 'saldo_favor', 'equipo', 'sueldo', 'otro'];
const canSeeEgresos = (u, p) => u.role === 'admin' || p.caja || p.resumen;
const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const USER_RE = /^[a-z0-9._-]{2,32}$/;
const PERM_KEYS = ['clientesTodos', 'telefono', 'dni', 'editarClientes', 'altaCampo', 'ubicacion', 'ordenesTodas', 'crearOrdenes', 'operarOrdenes', 'precios', 'cobrar', 'caja', 'anular', 'promesas', 'resumen', 'red', 'redPlano', 'redPlanoCajas', 'redSplitters', 'cobrarCampo', 'verTecnicos', 'ping', 'abrirRouter', 'verPlan', 'elegirPlan', 'comodato', 'contratosGestion', 'ventasOtra', 'soloVentas'];
const MONEY = ['cobrar', 'caja', 'anular', 'promesas', 'resumen'];
const PERM_DEF = {
  tecnico: { clientesTodos: false, telefono: true, dni: false, editarClientes: false, altaCampo: true, ubicacion: true, ordenesTodas: false, crearOrdenes: true, operarOrdenes: true, precios: false, cobrar: false, caja: false, anular: false, promesas: false, resumen: false, red: true, redPlano: false, redPlanoCajas: false, redSplitters: false, cobrarCampo: false, verTecnicos: false, ping: true, abrirRouter: false, verPlan: false, elegirPlan: true, comodato: true, contratosGestion: false },
  oficina: { clientesTodos: true, telefono: true, dni: true, editarClientes: true, altaCampo: true, ubicacion: true, ordenesTodas: true, crearOrdenes: true, operarOrdenes: true, precios: true, cobrar: true, caja: true, anular: false, promesas: true, resumen: false, red: true, redPlano: true, redPlanoCajas: false, redSplitters: true, cobrarCampo: false, verTecnicos: false, ping: true, abrirRouter: true, verPlan: true, elegirPlan: true, comodato: true, contratosGestion: true }
};
const ROLES = ['admin', 'oficina', 'tecnico'];
const isPlain = o => o && typeof o === 'object' && !Array.isArray(o);
/* ONU: la etiqueta trae la MAC (…4F) y la OLT conoce la serie (…48), que es la MAC base: la de la etiqueta con los 3 últimos bits en cero (4F, 4A o 48 → 48).
   Por eso una MAC escrita desde la etiqueta no termina siempre igual que la serie de la OLT: se compara igual, o igual en esa MAC base (solo si uno de los dos es una MAC de 12 dígitos). */
const onuEsMac = k => /^[0-9A-F]{12}$/.test(k);
const onuFin = k => { const t = String(k || '').slice(-8); return /^[0-9A-F]{8}$/.test(t) ? t.slice(0, 6) + (parseInt(t.slice(6), 16) & 0xF8).toString(16).padStart(2, '0').toUpperCase() : t; };
const onuBase = k => onuEsMac(k) ? k.slice(0, 4) + onuFin(k) : k;   /* la serie que le corresponde a esa MAC (el lector la busca por los últimos 8 caracteres) */
const onuIgual = (a, b) => a.length >= 8 && b.length >= 8 && (a.slice(-8) === b.slice(-8) || ((onuEsMac(a) || onuEsMac(b)) && onuFin(a) === onuFin(b)));
const onuAprox = (items, k, key = x => x) => { if (k.length < 8) return undefined; const it = items.filter(x => key(x).length >= 8); return it.find(x => key(x).slice(-8) === k.slice(-8)) ?? it.find(x => onuIgual(key(x), k)); };
const BAD_KEY = new Set(['__proto__', 'constructor', 'prototype']);
const same = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);
const normUser = s => String(s || '').trim().toLowerCase();
const normCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const slug = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '').slice(0, 24) || 'usuario';
const newId = () => 'u' + hex(rnd(6));
const tempPw = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; const b = rnd(8); for (let i = 0; i < 8; i++) s += a[b[i] % a.length]; return s; };
function httpErr(status, msg, code) { const e = new Error(msg); e.status = status; e.code = code; return e; }
function cleanPerms(o) { const c = {}; PERM_KEYS.forEach(k => { if (k in o) c[k] = !!o[k]; }); return c; }

function effPerms(u) {
  const o = {};
  if (u.role === 'admin') { PERM_KEYS.forEach(k => { o[k] = k !== 'soloVentas'; }); return o; }
  /* «solo ventas de otra actividad»: un usuario que factura por el otro punto de venta y no ve nada del sistema de internet */
  if (u.permisos && typeof u.permisos === 'object' && u.permisos.soloVentas === true) { PERM_KEYS.forEach(k => { o[k] = k === 'ventasOtra' || k === 'soloVentas'; }); return o; }
  const base = PERM_DEF[u.role] || PERM_DEF.tecnico;
  const set = u.permisos && typeof u.permisos === 'object' ? u.permisos : {};
  PERM_KEYS.forEach(k => { o[k] = k in set ? !!set[k] : !!base[k]; });
  if (u.role === 'tecnico') MONEY.forEach(k => { o[k] = false; });
  return o;
}
const canReadPagos = (u, p) => u.role === 'admin' || p.cobrar || p.caja || p.promesas || p.resumen || p.anular;
const pubUser = u => ({ id: u.id, usuario: u.usuario, nombre: u.nombre, role: u.role, tel: u.tel, activo: u.activo, permisos: u.permisos, perms: effPerms(u), last_login: u.last_login || null });
const meOf = u => ({ id: u.id, usuario: u.usuario, nombre: u.nombre, role: u.role, tel: u.tel, perms: effPerms(u) });

/* ================= equipos (dispositivos) =================
   Cada teléfono o navegador que entra queda registrado con un identificador propio (lo genera la app y lo guarda en el equipo).
   Los empleados solo pueden entrar desde equipos que el administrador aprobó. */
const DID_RE = /^[A-Za-z0-9_-]{16,64}$/;
/* un nombre legible del equipo a partir de lo que manda el navegador (modelo y sistema en Android, navegador o app) */
function uaInfo(ua) {
  ua = String(ua || '');
  const apk = /YapurApp\/([\d.]+)/.exec(ua);
  let os = '', modelo = '';
  const an = /Android ([\d.]+);\s*([^;)]*)/.exec(ua);
  if (an) { os = 'Android ' + an[1].split('.')[0]; modelo = an[2].replace(/\s*Build\/.*$/, '').trim(); if (/^(K|wv)$/i.test(modelo)) modelo = ''; }
  else if (/iPhone/.test(ua)) { os = 'iPhone'; }
  else if (/iPad/.test(ua)) { os = 'iPad'; }
  else if (/Windows NT/.test(ua)) { os = 'Windows'; }
  else if (/Mac OS X|Macintosh/.test(ua)) { os = 'Mac'; }
  else if (/CrOS/.test(ua)) { os = 'Chromebook'; }
  else if (/Linux/.test(ua)) { os = 'Linux'; }
  let nav = '';
  if (/Edg\//.test(ua)) nav = 'Edge'; else if (/OPR\/|Opera/.test(ua)) nav = 'Opera'; else if (/SamsungBrowser/.test(ua)) nav = 'Samsung Internet';
  else if (/Firefox\//.test(ua)) nav = 'Firefox'; else if (/Chrome\/|CriOS/.test(ua)) nav = 'Chrome'; else if (/Safari\//.test(ua)) nav = 'Safari';
  const app = apk ? 'apk' : 'web';
  const partes = [modelo, os].filter(Boolean);
  const cuando = apk ? 'App Yapur ' + apk[1] : (nav ? 'Navegador ' + nav : 'Navegador');
  return { app, label: (partes.length ? partes.join(' · ') + ' · ' : '') + cuando };
}
/* de dónde parece venir el pedido (Cloudflare lo estima por la IP; en celulares puede ser la ciudad del operador) */
function geoOf(request) {
  const cf = request.cf || {};
  const lugar = [cf.city, cf.region].filter(Boolean).join(', ') + (cf.country ? (cf.city || cf.region ? ' ' : '') + '(' + cf.country + ')' : '');
  return [lugar, cf.asOrganization].filter(Boolean).join(' · ').slice(0, 140);
}

/* ================= contraseñas ================= */
/* PBKDF2-SHA256 con el máximo de vueltas que permite Cloudflare (100.000). El prefijo «p1:» permite cambiar el método más adelante. */
async function derive(pw, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, key, 256));
}
async function makePw(pw) { const salt = hex(rnd(16)); return { salt, hash: 'p1:' + await derive(pw, salt) }; }
async function checkPw(pw, u) {
  if (!u || !u.hash || !String(u.hash).startsWith('p1:')) { await derive(pw, 'sin-usuario'); return false; }
  return safeEq('p1:' + await derive(pw, u.salt), u.hash);
}

/* ================= qué ve y qué puede escribir cada rol ================= */
function strip(data, keys) {
  if (!isPlain(data) || !isPlain(data.items)) return data;
  const items = {};
  for (const id of Object.keys(data.items)) {
    const it = data.items[id];
    if (!isPlain(it)) { items[id] = it; continue; }
    const c = Object.assign({}, it);
    keys.forEach(k => { delete c[k]; });
    items[id] = c;
  }
  return Object.assign({}, data, { items });
}
/* «dniOk»: el técnico no recibe el DNI de los clientes, pero sí un sí/no para saber si todavía falta cargarlo */
function dniCargado(orig, out) {
  if (!isPlain(orig) || !isPlain(orig.items) || !isPlain(out) || !isPlain(out.items)) return out;
  const items = {};
  for (const id of Object.keys(out.items)) {
    const it = out.items[id], o0 = orig.items[id];
    items[id] = isPlain(it) && isPlain(o0) && 'dni' in o0 ? Object.assign({}, it, { dniOk: !!String(o0.dni == null ? '' : o0.dni).trim() }) : it;
  }
  return Object.assign({}, out, { items });
}
function deepMerge(a, b) {
  if (!isPlain(a) || !isPlain(b)) return b;
  const out = Object.assign({}, a);
  for (const k of Object.keys(b)) {
    if (BAD_KEY.has(k)) continue;
    out[k] = isPlain(b[k]) && isPlain(out[k]) ? deepMerge(out[k], b[k]) : b[k];
  }
  return out;
}
function canWrite(u, p, coll, op) {
  if (u.role === 'admin') return null;
  if (coll === 'planes' || coll === 'ajustes') return 'Solo el administrador puede cambiar esto.';
  if (op === 'set') return 'Operación no permitida.';
  if (coll === 'clientes') return (p.editarClientes || p.ubicacion || p.promesas || p.operarOrdenes || p.cobrar) ? null : 'Tu usuario no puede modificar clientes.';
  if (coll === 'ordenes') return (p.crearOrdenes || p.operarOrdenes) ? null : 'Tu usuario no puede modificar órdenes.';
  if (coll === 'pagos') return (p.cobrar || p.anular || p.cobrarCampo) ? null : 'Tu usuario no puede registrar pagos.';
  if (coll === 'red') return p.red ? null : 'Tu usuario no puede modificar la red.';
  if (coll === 'egresos') return (p.caja || p.anular) ? null : 'Tu usuario no puede registrar egresos de caja.';
  return 'No permitido.';
}
const RT_KINDS = ['q', 'p', 'd'];   // q: colas simples (IP fija) · p: secretos y perfiles PPPoE · d: leases DHCP estáticos
const RT_FIELDS = { Q: { n: 7, min: 3 }, P: { n: 7, min: 2 }, F: { n: 3, min: 2 }, D: { n: 6, min: 2 } };
const CAMPO_CONCEPTOS = ['instalacion', 'reinstalacion', 'reclamo', 'otro'];   // la reconexión no la cobra el técnico (la cobra la oficina, y solo si el cliente tiene deuda)
/* Precios fijos: los define el administrador en Ajustes; quien cobra en la calle no puede cambiarlos. Si todavía no se cargaron rigen estos. */
const PRECIO_KEYS = { instalacion: 'precioInstalacion', reinstalacion: 'precioReinstalacion' };
const PRECIO_DEF = { instalacion: 65000, reinstalacion: 35000 };
const pesos = n => '$ ' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
/* ----- recibo por WhatsApp: números, textos y topes (el envío está más abajo, en la clase) ----- */
const WA_CONC = { mensualidad: 'Mensualidad', deuda_anterior: 'Deuda anterior', instalacion: 'Instalación', reinstalacion: 'Reinstalación (mudanza)', reconexion: 'Reconexión', reclamo: 'Reclamo o visita técnica', otro: 'Otro' };
const WA_MAX_NUM_DIA = 3, WA_MAX_DIA = 400;   // avisos automáticos por día: por número de cliente y en total (freno ante un uso indebido)
/* número de WhatsApp de Argentina: 54 + 9 + código de área + número (13 cifras); '' si no sirve */
function waNumero(tel) {
  let d = String(tel == null ? '' : tel).replace(/\D/g, '').replace(/^0+/, '');
  if (!d) return '';
  if (!d.startsWith('54')) d = '54' + (d.startsWith('9') ? '' : '9') + d;
  else if (d.length === 12 && d[2] !== '9') d = '549' + d.slice(2);
  return /^549\d{10}$/.test(d) ? d : '';
}
/* los textos de una plantilla no admiten saltos de línea ni quedar vacíos */
const waTxt = (s, n) => String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, n) || '-';
const dmyAR = f => /^\d{4}-\d{2}-\d{2}$/.test(f || '') ? f.slice(8) + '/' + f.slice(5, 7) + '/' + f.slice(0, 4) : '-';
const METODOS_PAGO = ['efectivo', 'transferencia', 'mercadopago', 'otro'];
/* quien cobra en la calle y recibe una transferencia tiene que adjuntar la foto del comprobante */
const COMP_METODOS = ['transferencia'];
const COMP_ID_RE = /^[a-f0-9]{20}$/;
const COMP_MAX = 450e3;   // bytes de la foto ya comprimida (la app la reduce antes de subirla)
/* el código de la ONU: una serie (4 letras + 8 hexadecimales, o 16 hexadecimales) o una MAC (12 hexadecimales); los técnicos escribían el modelo del equipo o «0» */
const onuIdOk = v => { const h = String(v == null ? '' : v).trim().toUpperCase().replace(/[\s:.\-_]/g, ''); return /^[0-9A-F]{12}$/.test(h) || /^[A-Z]{4}[0-9A-F]{8}$/.test(h) || /^[0-9A-F]{16}$/.test(h); };
const CLIENT_LOCKED = ['precio', 'planId', 'extras', 'hp', 'mesImp', 'ciclo', 'desde', 'dia', 'deudaAnt', 'cuenta'];
const CLIENT_ALTA_CAMPO = new Set(['nombre', 'dir', 'loc', 'tel', 'tel2', 'dni', 'ref', 'lat', 'lng', 'tec', 'usuario', 'ip', 'nodo', 'equipo', 'nap', 'napPuerto', 'estado', 'creado', 'mod', 'notas', 'altaCampo']);
const ANUL_KEYS = ['anulado', 'anuladoMotivo', 'anuladoFecha', 'anuladoPor'];
/* controles de integridad; devuelven un texto si hay que rechazar. Pueden completar datos (quién lo hizo). */
function guard(u, p, coll, existing, patch, ctx) {
  if (coll === 'ajustes') {
    for (const k of Object.values(PRECIO_KEYS)) if (k in patch && (!isNum(patch[k]) || patch[k] <= 0 || patch[k] > 1e7 || Math.round(patch[k]) !== patch[k])) return 'El precio no es válido: tiene que ser un número entero mayor que cero.';
    return null;
  }
  if (u.role === 'admin' && coll !== 'pagos' && coll !== 'red' && coll !== 'egresos') return null;
  const items = isPlain(patch.items) ? patch.items : null;
  if (!items) return coll === 'pagos' || coll === 'clientes' || coll === 'ordenes' || coll === 'red' || coll === 'egresos' ? 'Formato inválido.' : null;
  const old = existing && isPlain(existing.items) ? existing.items : {};
  if (coll === 'egresos') {
    /* los egresos de efectivo de la caja quedan registrados para siempre: se cargan nuevos y, si hubo un error, se anulan con motivo (no se editan ni se borran) */
    for (const id of Object.keys(items)) {
      const nw = items[id], prev = old[id];
      if (!ID_RE.test(id) || !isPlain(nw)) return 'Formato inválido.';
      if (prev) {
        for (const k of new Set([...Object.keys(prev), ...Object.keys(nw)])) {
          if (k === 'anulado' || k === 'anuladoMotivo' || k === 'anuladoPor' || k === 'anuladoTs') continue;
          if (!same(nw[k], prev[k])) return 'Un egreso cargado no se puede modificar: anulalo y cargá uno nuevo.';
        }
        if (nw.anulado && !prev.anulado) {
          if (u.role !== 'admin' && !p.anular) return 'Tu usuario no puede anular egresos.';
          if (typeof nw.anuladoMotivo !== 'string' || nw.anuladoMotivo.trim().length < 3 || nw.anuladoMotivo.length > 160) return 'Escribí el motivo de la anulación.';
          nw.anuladoPor = u.id; nw.anuladoTs = Date.now();
        } else if (!!nw.anulado !== !!prev.anulado) return 'Un egreso anulado no se puede reactivar.';
        continue;
      }
      if (u.role !== 'admin' && !p.caja) return 'Tu usuario no puede registrar egresos de caja.';
      if (!isNum(nw.m) || nw.m <= 0 || nw.m > 1e8 || Math.round(nw.m * 100) !== nw.m * 100) return 'El monto del egreso no es válido.';
      if (!EGRESO_CATS.includes(nw.cat)) return 'Elegí el motivo del egreso.';
      if (typeof nw.det !== 'string' || nw.det.trim().length < 3 || nw.det.length > 200) return 'Escribí el detalle del egreso (para qué fue el dinero).';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nw.f || '')) return 'La fecha del egreso no es válida.';
      if (nw.c != null && (typeof nw.c !== 'string' || !ID_RE.test(nw.c))) return 'El cliente del egreso no es válido.';
      for (const k of Object.keys(nw)) if (!['f', 'm', 'cat', 'det', 'c', 'cn', 'por', 'ts', 'hora'].includes(k)) return 'El egreso tiene datos que no corresponden.';
      nw.por = u.id; nw.ts = Date.now();
    }
    return null;
  }
  if (coll === 'clientes') {
    for (const id of Object.keys(items)) {
      const nw = items[id], prev = old[id];
      if (!isPlain(nw)) return 'Formato inválido.';
      if ('rtPuerto' in nw && nw.rtPuerto != null && !(Number.isInteger(nw.rtPuerto) && nw.rtPuerto >= 1 && nw.rtPuerto <= 65535)) return 'El puerto del router tiene que ser un número del 1 al 65535.';
      if ('rtPuerto' in nw && (nw.rtPuerto ?? null) !== ((prev && prev.rtPuerto) ?? null) && !p.abrirRouter) return 'Tu usuario no puede cambiar el puerto del router.';
      const malComodato = guardComodato(p, nw, prev);
      if (malComodato) return malComodato;
      const malMig = guardMigraciones(u, nw, prev);
      if (malMig) return malMig;
      /* «Sin cargo» (no genera deuda ni se corta) lo marca solo el administrador: ni la oficina ni los técnicos, ni al dar de alta un cliente */
      if (('sinCargo' in nw && !same(nw.sinCargo || null, prev && prev.sinCargo || null)) || ('sinCargoMotivo' in nw && !same(nw.sinCargoMotivo || null, prev && prev.sinCargoMotivo || null))) return 'Solo el administrador puede marcar un servicio sin cargo.';
      if (!p.editarClientes && 'equipo' in nw && String(nw.equipo == null ? '' : nw.equipo).trim() && !same(nw.equipo, prev && prev.equipo) && !onuIdOk(nw.equipo)) return 'El equipo tiene que ser el código de la etiqueta (la serie, por ejemplo TPLGC70AD1B2, o la MAC), no el nombre ni el modelo.';
      if (!prev) {
        if (p.editarClientes) continue;
        /* instalaciones ocasionales en la calle: el técnico da de alta a un abonado «por instalar» con sus datos y los técnicos; nada de facturación */
        if (!p.altaCampo || !p.ubicacion) return 'Tu usuario no puede dar de alta clientes.';
        if (nw.estado !== 'pendiente') return 'Un cliente dado de alta desde la calle queda «por instalar»; la oficina lo activa.';
        for (const k of Object.keys(nw)) if (!CLIENT_ALTA_CAMPO.has(k) && !(k === 'planId' && p.elegirPlan)) return 'Tu usuario no puede cargar ese dato al dar de alta un cliente.';
        continue;
      }
      if (p.editarClientes) continue;
      for (const k of CLIENT_LOCKED) if (k in nw && !same(nw[k], prev[k])) {
        /* con el permiso «Elegir el plan de un abonado por instalar» el técnico indica qué plan quiere el cliente nuevo: solo el plan, y solo mientras el cliente está por instalar */
        if (k === 'planId' && p.elegirPlan && prev.estado === 'pendiente' && (nw.planId === null || (typeof nw.planId === 'string' && ID_RE.test(nw.planId)))) continue;
        return 'Tu usuario no puede cambiar los datos de facturación del cliente.';
      }
      if ('promesas' in nw && !same(nw.promesas, prev.promesas) && !p.promesas) return 'Tu usuario no puede dar promesas de pago.';
      /* el historial del cliente solo se agranda: lo que ya estaba no se toca, y se suman pocos renglones con la forma {f, t, d?} */
      if ('hist' in nw && !same(nw.hist, prev.hist)) {
        const h = nw.hist, hp = Array.isArray(prev.hist) ? prev.hist : [];
        if (!Array.isArray(h) || h.length > 80) return 'Historial del cliente inválido.';
        for (const e of h) {
          if (!isPlain(e) || !/^\d{4}-\d{2}-\d{2}$/.test(e.f || '') || typeof e.t !== 'string' || e.t.length > 20 || (e.d != null && (typeof e.d !== 'string' || e.d.length > 120))) return 'Historial del cliente inválido.';
        }
        let ok = false;   // lo anterior queda igual (salvo los más viejos, que salen al llegar a 80) y se suman hasta 3 renglones
        if (h.length >= Math.min(hp.length, 80)) for (let a = 0; a <= 3 && !ok; a++) {
          const m = h.length - a;
          if (m > hp.length || m < Math.min(hp.length, 77)) continue;
          ok = true;
          for (let q = 0; q < m; q++) if (!same(h[q], hp[hp.length - m + q])) { ok = false; break; }
        }
        if (!ok) return 'El historial del cliente no se puede modificar.';
      }
    }
  } else if (coll === 'red') {
    return guardRed(u, p, old, items);
  } else if (coll === 'pagos') {
    const usadas = new Map();   /* fotos de comprobante ya tomadas por un cobro de este mismo lote (foto -> recibo): la misma foto sirve para los renglones de un mismo recibo */
    /* quien cobra en la calle puede repartir una instalación o reinstalación entre varios medios (50.000 por transferencia + 15.000 en efectivo): un solo recibo, un registro por medio.
       Se agrupa por cliente y concepto: lo que suman los medios tiene que ser exactamente el precio fijo, sin repetir el medio, y no puede haber dos cobros del mismo concepto en el lote */
    const fijoGrupo = new Map();
    if (u.role !== 'admin' && !p.cobrar && p.cobrarCampo) {
      for (const id of Object.keys(items)) {
        const nw = items[id];
        if (old[id] || !isPlain(nw) || (nw.concepto !== 'instalacion' && nw.concepto !== 'reinstalacion') || !isNum(nw.monto)) continue;
        const k = String(nw.c) + '|' + nw.concepto;
        let g = fijoGrupo.get(k);
        if (!g) fijoGrupo.set(k, g = { cents: 0, n: 0, metodos: new Set(), recibos: new Set(), conLista: 0 });
        g.cents += Math.round(nw.monto * 100); g.n++; if ('lista' in nw) g.conLista++; g.metodos.add(nw.metodo); g.recibos.add(typeof nw.recibo === 'string' ? nw.recibo : '');
      }
    }
    for (const id of Object.keys(items)) {
      const nw = items[id], prev = old[id];
      if (!isPlain(nw)) return 'Formato inválido.';
      if ('fe' in nw && !same(nw.fe, prev && prev.fe)) return 'La factura electrónica la emite el servidor con ARCA: no se puede cargar a mano.';
      if (!prev) {
        if (u.role !== 'admin' && !p.cobrar) {
          /* quien solo cobra en la calle: instalaciones, reinstalaciones, reclamos y otros, del día y por un monto válido (nunca mensualidades ni reconexiones) */
          if (!p.cobrarCampo) return 'Tu usuario no puede registrar pagos.';
          if (!CAMPO_CONCEPTOS.includes(nw.concepto) || nw.per) return 'Tu usuario solo puede cobrar instalaciones, reinstalaciones, reclamos y otros cobros, no mensualidades ni reconexiones.';
          if (!isNum(nw.monto) || nw.monto <= 0 || nw.monto > 1e8) return 'El monto del cobro no es válido.';
          /* servicio adicional cobrado en la puerta (Multimedia…): va a su precio de lista, el técnico no lo puede cambiar */
          if ('svc' in nw) {
            const pv = ctx && ctx.precioServicio ? ctx.precioServicio(nw.svc) : null;
            if (nw.concepto !== 'otro' || typeof nw.svc !== 'string' || !pv) return 'Ese servicio no existe o no está disponible.';
            if (nw.monto !== pv) return 'Ese servicio se cobra a su precio de lista: ' + pesos(pv) + '.';
          }
          /* instalación y reinstalación se cobran al precio fijo que cargó el administrador: no se puede poner otro monto */
          const fijos = ctx && ctx.preciosFijos ? ctx.preciosFijos() : PRECIO_DEF;
          if (nw.concepto === 'instalacion' || nw.concepto === 'reinstalacion') {
            const g = fijoGrupo.get(String(nw.c) + '|' + nw.concepto), nom = nw.concepto === 'instalacion' ? 'La instalación' : 'La reinstalación';
            const base = nom + ' se cobra a precio fijo: ' + pesos(fijos[nw.concepto]) + '. Lo define el administrador.';
            if (g.conLista) {
              /* pago parcial: el cliente entregó solo una parte; el precio de lista queda anotado para saber cuánto falta */
              if (g.conLista !== g.n || nw.lista !== fijos[nw.concepto]) return 'El pago parcial tiene que llevar el precio fijo de ' + nom.toLowerCase() + ' (' + pesos(fijos[nw.concepto]) + ').';
              if (g.cents < 1 || g.cents >= Math.round(fijos[nw.concepto] * 100)) return 'Un pago parcial tiene que ser menor que ' + pesos(fijos[nw.concepto]) + '. Si pagó todo, cobrá el precio completo.';
              if (g.metodos.size !== g.n || g.n > METODOS_PAGO.length) return 'Si se paga con varios medios, no se puede repetir el medio.';
              if (g.n > 1 && (g.recibos.size !== 1 || g.recibos.has(''))) return 'Los medios de un mismo cobro tienen que ir en el mismo recibo.';
            } else if (g.n === 1) { if (nw.monto !== fijos[nw.concepto]) return base; }
            else {
              if (Math.round(nw.monto * 100) < 1) return 'El monto del cobro no es válido.';
              if (g.cents !== Math.round(fijos[nw.concepto] * 100) || g.metodos.size !== g.n || g.n > METODOS_PAGO.length) return base + ' Si se paga con varios medios, tienen que sumar ese monto y no repetir el medio.';
              if (g.recibos.size !== 1 || g.recibos.has('')) return 'Los medios de un mismo cobro tienen que ir en el mismo recibo.';
            }
          }
          if (nw.fecha !== ymd()) return 'Los cobros en la calle se registran con la fecha de hoy.';
          if (typeof nw.c !== 'string' || !ID_RE.test(nw.c)) return 'Falta el cliente del cobro.';
          if (!METODOS_PAGO.includes(nw.metodo)) return 'El medio de pago no es válido.';
          if (COMP_METODOS.includes(nw.metodo)) {
            if (typeof nw.comp !== 'string' || !COMP_ID_RE.test(nw.comp)) return 'Las transferencias llevan la foto del comprobante: adjuntala antes de cobrar.';
            const rc = typeof nw.recibo === 'string' ? nw.recibo : '';
            if ((usadas.has(nw.comp) && (!rc || usadas.get(nw.comp) !== rc)) || !ctx || !ctx.comprobanteLibre(nw.comp, u.id)) return 'La foto del comprobante no sirve o ya se usó en otro cobro. Sacá una nueva.';
            usadas.set(nw.comp, rc);
          } else delete nw.comp;
          /* «Instalación» se cobra una sola vez por cliente: si ya se le cobró (y no se anuló), una nueva instalación es una mudanza y se cobra «Reinstalación».
             No se mira el estado del cliente: la oficina carga al abonado nuevo como «activo» y el técnico no ve los pagos, así que lo controla el servidor */
          const cl = ctx ? ctx.clienteDe(nw.c) : null;
          if (nw.concepto === 'instalacion') {
            const f = ctx && ctx.instalacionCobrada ? ctx.instalacionCobrada(nw.c) : '';
            if (f) return 'A este cliente ya se le cobró la instalación' + (/^\d{4}-\d\d-\d\d$/.test(f) ? ' el ' + f.slice(8) + '/' + f.slice(5, 7) + '/' + f.slice(0, 4) : '') + '. Si se mudó, cobrá «Reinstalación (mudanza)».';
          } else if (nw.concepto === 'reinstalacion' && cl && cl.estado === 'pendiente') return 'Ese cliente todavía no está instalado: cobrá «Instalación».';
        }
        /* precio de lista de un pago parcial de instalación o reinstalación: tiene que ser un número y el pago menor que él */
        if ('lista' in nw && !((nw.concepto === 'instalacion' || nw.concepto === 'reinstalacion') && isNum(nw.lista) && nw.lista > 0 && nw.lista <= 1e8 && isNum(nw.monto) && nw.monto < nw.lista)) return 'El pago parcial no es válido.';
        if (u.role === 'admin' || p.cobrar) delete nw.comp;   /* el comprobante lo adjunta quien cobra en la calle */
        delete nw.wa;   /* el estado del aviso por WhatsApp lo escribe solo el servidor */
        nw.por = u.id; nw.porNombre = String(u.nombre || '').slice(0, 60); nw.srvTs = Date.now();
        continue;
      }
      /* un pago ya registrado no se edita: solo se puede anular (y nunca volver atrás) */
      for (const k of Object.keys(nw)) {
        if (ANUL_KEYS.includes(k)) continue;
        if (!same(nw[k], prev[k])) return 'Un pago registrado no se puede modificar. Anulalo y cargá uno nuevo.';
      }
      if (prev.anulado && nw.anulado !== undefined && nw.anulado !== true) return 'Un recibo anulado no se puede reactivar.';
      if ('anulado' in nw && nw.anulado && !prev.anulado) {
        if (u.role !== 'admin' && !p.anular) return 'Tu usuario no puede anular recibos.';
        nw.anuladoPor = u.id;
      }
    }
  }
  /* la instalación por etapas: el técnico anota el tendido, la potencia y que la ONU está conectada; levantar la ONU (autorizarla en la OLT) es de la oficina */
  if (coll === 'ordenes') for (const id of Object.keys(items)) {
    const nw = items[id], prev = old[id];
    if (isPlain(nw) && 'etpLev' in nw && !same(nw.etpLev, prev && prev.etpLev) && !p.editarClientes) return 'Solo la oficina marca la ONU como levantada.';
  }
  return null;
}

/* ----- red: cajas NAP, botellas de empalme, splitters y OLT (se guardan juntas en red/puntos, un registro por punto) ----- */
const RED_TIPOS = ['nap', 'empalme', 'splitter', 'olt'];
/* la parte «de adentro» de la red: quien no tiene el permiso «redSplitters» (el técnico) no recibe los splitters ni la OLT, ni los puede cargar, editar o borrar */
const RED_INTERNOS = ['splitter', 'olt'];
/* Dirección de un punto del mapa, para completar el domicilio de un cliente que se mudó: se le pregunta a OpenStreetMap (Nominatim) desde el servidor.
   Solo viajan las coordenadas, nunca nombres ni datos del cliente. Nominatim pide no pasar de 1 consulta por segundo y llevar un User-Agent que identifique la aplicación. */
const GEO_BASE = 'https://nominatim.openstreetmap.org';
const GEO_UA = 'YAPUR.NET-gestion/1.0 (proveedor de internet, Anatuya, Santiago del Estero, Argentina)';
const RED_KEYS = ['tipo', 'nombre', 'lat', 'lng', 'puertos', 'padre', 'ref', 'notas', 'creado', 'mod', 'fibra', 'hilos', 'xtubo', 'pons', 'hacer', 'pelos', 'rel', 'salidas', 'iluminada', 'pon', 'orden'];
/* solo de las botellas de empalme: qué fibra es, cuántos pelos tiene y de a cuántos por tubo, qué PON están vivos, qué hay que hacer y qué lleva cada pelo */
const EMP_KEYS = ['fibra', 'hilos', 'xtubo', 'pons', 'hacer', 'pelos'];
const PELO_ESTADOS = ['libre', 'empalmado', 'reservado', 'danado'];
const PELO_KEYS = ['e', 'p', 'a', 'n'];   // estado, PON que lleva, caja o botella a la que lleva, nota
/* splitters: dividen la señal de un pelo (o de la salida de otro splitter) en varias salidas, según su relación (1x2, 1x4…).
   La OLT es el origen de todo: no tiene relación, tiene una cantidad libre de puertos (se guarda en «puertos», lo mismo que usan las cajas NAP para sus puertos de cliente).
   En los dos casos, cada salida/puerto se anota igual que un pelo, pero sin PON (el PON es del pelo de origen: dividir o salir de la OLT no lo cambia, solo reparte o inicia la misma señal). */
const RATIOS_SPLITTER = [2, 4, 8, 16, 32, 64];
const SALIDA_ESTADOS = ['libre', 'conectado', 'reservado', 'danado'];
const SALIDA_KEYS = ['e', 'a', 'n'];
const SALIDA_TIPOS = ['splitter', 'olt'];   // los tipos que tienen salidas numeradas (el splitter según su relación, la OLT según su cantidad de puertos)
const isNum = v => typeof v === 'number' && isFinite(v);
function guardRed(u, p, old, items) {
  for (const id of Object.keys(items)) {
    if (!ID_RE.test(id)) return 'Identificador inválido.';
    const nw = items[id], prev = old[id];
    if (nw === null) {   /* eliminar un punto */
      if (u.role !== 'admin' && !p.editarClientes) return 'Tu usuario no puede eliminar puntos de la red.';
      if (u.role !== 'admin' && !p.redSplitters && prev && RED_INTERNOS.includes(prev.tipo)) return 'Tu usuario no puede modificar los splitters ni la OLT.';
      continue;
    }
    if (!isPlain(nw)) return 'Formato inválido.';
    for (const k of Object.keys(nw)) if (!RED_KEYS.includes(k)) return 'Dato desconocido en la red: ' + k + '.';
    const tipo = 'tipo' in nw ? nw.tipo : prev && prev.tipo, nombre = 'nombre' in nw ? nw.nombre : prev && prev.nombre;
    if (!RED_TIPOS.includes(tipo)) return 'El tipo tiene que ser caja NAP, botella de empalme, splitter u OLT.';
    if (u.role !== 'admin' && !p.redSplitters && (RED_INTERNOS.includes(tipo) || (prev && RED_INTERNOS.includes(prev.tipo)))) return 'Tu usuario no puede modificar los splitters ni la OLT.';
    if (typeof nombre !== 'string' || !nombre.trim() || nombre.length > 60) return 'Falta el nombre (hasta 60 letras).';
    if ('lat' in nw || 'lng' in nw) {
      const la = 'lat' in nw ? nw.lat : prev && prev.lat, ln = 'lng' in nw ? nw.lng : prev && prev.lng;
      if ((la === null || la === undefined) !== (ln === null || ln === undefined)) return 'La ubicación necesita latitud y longitud.';
      if (la !== null && la !== undefined && (!isNum(la) || !isNum(ln) || Math.abs(la) > 90 || Math.abs(ln) > 180)) return 'La ubicación no es válida.';
    }
    if ('puertos' in nw && nw.puertos !== null && !(Number.isInteger(nw.puertos) && nw.puertos >= 1 && nw.puertos <= 288)) return 'Los puertos tienen que ser un número entre 1 y 288.';
    if ('padre' in nw && nw.padre !== null && (typeof nw.padre !== 'string' || !ID_RE.test(nw.padre) || nw.padre === id)) return 'El punto del que sale no es válido.';
    for (const k of ['ref', 'notas']) if (k in nw && nw[k] !== null && (typeof nw[k] !== 'string' || nw[k].length > 500)) return 'El texto es demasiado largo.';
    if (EMP_KEYS.some(k => k in nw)) {
      if (tipo !== 'empalme') return 'Los datos de pelos y PON son solo de las botellas de empalme.';
      const e = guardEmpalme(id, nw);
      if (e) return e;
    }
    if ('rel' in nw) {
      if (tipo !== 'splitter') return 'La relación es solo de los splitters.';
      if (nw.rel !== null && !RATIOS_SPLITTER.includes(nw.rel)) return 'La relación del splitter tiene que ser 1x2, 1x4, 1x8, 1x16, 1x32 o 1x64.';
    }
    if ('salidas' in nw) {
      if (!SALIDA_TIPOS.includes(tipo)) return 'Las salidas son solo de los splitters y la OLT.';
      const e = guardSalidas(id, nw.salidas, tipo === 'splitter' ? 64 : 288);
      if (e) return e;
    }
    if ('pon' in nw) {   /* de qué PON sale una caja NAP: lo ven todos los que ven la caja, para mostrarle al técnico solo las de su PON */
      if (tipo !== 'nap') return 'El PON de salida es solo de las cajas NAP.';
      if (nw.pon !== null && !(Number.isInteger(nw.pon) && nw.pon >= 1 && nw.pon <= 32)) return 'El PON de la caja no es válido.';
    }
    if ('orden' in nw) {   /* el lugar de la caja en la lista: lo fija el administrador con «Ordenar cajas» */
      if (tipo !== 'nap') return 'El orden es solo de las cajas NAP.';
      if (nw.orden !== null && !(Number.isInteger(nw.orden) && nw.orden >= 0 && nw.orden <= 1000000)) return 'El orden de la caja no es válido.';
      if (u.role !== 'admin' && nw.orden !== (prev && prev.orden !== undefined ? prev.orden : null)) return 'Solo el administrador puede cambiar el orden de las cajas.';
    }
    if ('iluminada' in nw) {
      if (tipo !== 'nap') return 'El estado iluminada/sin empalmar es solo de las cajas NAP.';
      if (typeof nw.iluminada !== 'boolean') return 'El estado iluminada no es válido.';
    }
  }
  return null;
}
function guardEmpalme(id, nw) {
  if ('fibra' in nw && nw.fibra !== null && (typeof nw.fibra !== 'string' || nw.fibra.length > 120)) return 'La descripción de la fibra es demasiado larga (hasta 120 letras).';
  if ('hacer' in nw && nw.hacer !== null && (typeof nw.hacer !== 'string' || nw.hacer.length > 500)) return 'El texto de «qué hay que hacer» es demasiado largo.';
  if ('hilos' in nw && nw.hilos !== null && !(Number.isInteger(nw.hilos) && nw.hilos >= 1 && nw.hilos <= 288)) return 'Los pelos de la fibra tienen que ser un número entre 1 y 288.';
  if ('xtubo' in nw && nw.xtubo !== null && !(Number.isInteger(nw.xtubo) && nw.xtubo >= 0 && nw.xtubo <= 48)) return 'Los pelos por tubo no son válidos.';
  if ('pons' in nw && nw.pons !== null) {
    if (!Array.isArray(nw.pons) || nw.pons.length > 32 || nw.pons.some(n => !(Number.isInteger(n) && n >= 1 && n <= 32)) || new Set(nw.pons).size !== nw.pons.length) return 'Los PON vivos no son válidos.';
  }
  if ('pelos' in nw && nw.pelos !== null) {
    if (!isPlain(nw.pelos)) return 'Los pelos no son válidos.';
    for (const k of Object.keys(nw.pelos)) {
      if (!/^[1-9]\d{0,2}$/.test(k) || Number(k) > 288) return 'Número de pelo inválido: ' + k + '.';
      const x = nw.pelos[k];
      if (x === null) continue;
      if (!isPlain(x) || Object.keys(x).some(q => !PELO_KEYS.includes(q))) return 'Los datos del pelo ' + k + ' no son válidos.';
      if ('e' in x && !PELO_ESTADOS.includes(x.e)) return 'El estado del pelo ' + k + ' no es válido.';
      if ('p' in x && x.p !== null && !(Number.isInteger(x.p) && x.p >= 1 && x.p <= 32)) return 'El PON del pelo ' + k + ' no es válido.';
      if ('a' in x && x.a !== null && (typeof x.a !== 'string' || !ID_RE.test(x.a) || x.a === id)) return 'A dónde lleva el pelo ' + k + ' no es válido.';
      if ('n' in x && x.n !== null && (typeof x.n !== 'string' || x.n.length > 120)) return 'La nota del pelo ' + k + ' es demasiado larga (hasta 120 letras).';
    }
  }
  return null;
}
/* salidas de un splitter (según su relación, hasta 64) o puertos de una OLT (según su cantidad, hasta 288): estado, a dónde lleva, nota.
   Sin PON: el PON es propiedad del pelo de origen. */
function guardSalidas(id, salidas, max) {
  if (salidas === null) return null;
  if (!isPlain(salidas)) return 'Las salidas no son válidas.';
  for (const k of Object.keys(salidas)) {
    if (!/^[1-9]\d{0,2}$/.test(k) || Number(k) > max) return 'Número de salida inválido: ' + k + '.';
    const x = salidas[k];
    if (x === null) continue;
    if (!isPlain(x) || Object.keys(x).some(q => !SALIDA_KEYS.includes(q))) return 'Los datos de la salida ' + k + ' no son válidos.';
    if ('e' in x && !SALIDA_ESTADOS.includes(x.e)) return 'El estado de la salida ' + k + ' no es válido.';
    if ('a' in x && x.a !== null && (typeof x.a !== 'string' || !ID_RE.test(x.a) || x.a === id)) return 'A dónde lleva la salida ' + k + ' no es válida.';
    if ('n' in x && x.n !== null && (typeof x.n !== 'string' || x.n.length > 120)) return 'La nota de la salida ' + k + ' es demasiado larga (hasta 120 letras).';
  }
  return null;
}

/* ================= comodato: equipos prestados al cliente y contrato firmado ================= */
const COMODATO_TIPOS = ['ONU', 'Router Wi-Fi', 'Antena', 'Cable de fibra', 'Fuente o adaptador', 'Otro'];
const COMODATO_KEYS = ['t', 'd', 's', 'n', 'e', 'o'];   // tipo, descripción (marca y modelo), serie o MAC, cantidad, estado (nuevo|usado), observaciones
const COMODATO_MAX = 30;
const lim = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
function comodatoLimpio(v) {
  const out = [];
  for (const it of (Array.isArray(v) ? v : []).slice(0, COMODATO_MAX)) {
    if (!isPlain(it)) continue;
    out.push({ t: COMODATO_TIPOS.includes(it.t) ? it.t : 'Otro', d: lim(it.d, 80), s: lim(it.s, 60), n: Math.max(1, Math.min(99, Math.round(Number(it.n)) || 1)), e: it.e === 'nuevo' ? 'nuevo' : 'usado', o: lim(it.o, 120) });
  }
  return out;
}
/* la «firma» de una lista de equipos: dos listas con los mismos equipos (en cualquier orden) dan el mismo texto */
const eqSig = arr => comodatoLimpio(arr).map(e => [e.t, e.d, e.s, e.n, e.e, e.o].map(x => String(x).toLowerCase()).join('|')).sort().join(';');
/* Historial de migraciones de tecnología (antena → fibra o fibra → antena, con el domicilio nuevo si se mudó): solo se agregan renglones. Nadie puede cambiar ni borrar los que ya están,
   y los nuevos llevan quién lo hizo y la hora del servidor (no la del celular). El administrador puede corregir todo, como en el resto de la ficha. */
const MIG_KEYS = ['f', 'ts', 'de', 'a', 'ipAnt', 'ip', 'nodoAnt', 'eqAnt', 'ret', 'por', 'obs', 'domAnt', 'dom'];
const MIG_TECS = ['fibra', 'wireless'];
function guardMigraciones(u, nw, prev) {
  if (!('migraciones' in nw)) return null;
  const mal = 'El historial de migraciones no es válido.', antes = prev && Array.isArray(prev.migraciones) ? prev.migraciones : [];
  const lista = nw.migraciones;
  if (!Array.isArray(lista) || lista.length > 30 || lista.length < antes.length) return mal;
  for (let i = 0; i < antes.length; i++) if (!same(lista[i], antes[i])) return 'El historial de migraciones no se puede modificar: solo se agregan renglones.';
  for (let i = antes.length; i < lista.length; i++) {
    const m = lista[i];
    if (!isPlain(m) || Object.keys(m).some(k => !MIG_KEYS.includes(k))) return mal;
    for (const [k, n] of [['f', 10], ['de', 10], ['a', 10], ['ipAnt', 80], ['ip', 80], ['nodoAnt', 80], ['eqAnt', 80], ['por', 60], ['obs', 200], ['domAnt', 160], ['dom', 160]]) if (k in m && (typeof m[k] !== 'string' || m[k].length > n)) return mal;
    if (!/^\d{4}-\d\d-\d\d$/.test(m.f || '') || !MIG_TECS.includes(m.de) || !MIG_TECS.includes(m.a) || m.de === m.a) return mal;
    if ('ret' in m) {
      if (!Array.isArray(m.ret) || m.ret.length > 12) return mal;
      for (const e of m.ret) if (!isPlain(e) || Object.keys(e).some(k => !['t', 'd', 's'].includes(k)) || ['t', 'd', 's'].some(k => k in e && (typeof e[k] !== 'string' || e[k].length > 80))) return mal;
    }
    m.ts = Date.now(); m.por = String(u.nombre || u.usuario || '').slice(0, 60);   // lo anota el servidor
  }
  return null;
}
function guardComodato(p, nw, prev) {
  if (!('comodato' in nw) || (prev && same(nw.comodato, prev.comodato))) return null;
  if (!p.comodato) return 'Tu usuario no puede cargar los equipos en comodato.';
  const c = nw.comodato, mal = 'La lista de equipos en comodato no es válida.';
  if (!Array.isArray(c) || c.length > COMODATO_MAX) return mal;
  for (const it of c) {
    if (!isPlain(it) || Object.keys(it).some(k => !COMODATO_KEYS.includes(k))) return mal;
    for (const [k, n] of [['t', 30], ['d', 80], ['s', 60], ['e', 10], ['o', 120]]) if (k in it && (typeof it[k] !== 'string' || it[k].length > n)) return mal;
    if (typeof it.n !== 'number' || !isFinite(it.n) || it.n < 1 || it.n > 99 || Math.round(it.n) !== it.n) return mal;
  }
  return null;
}
/* Los modelos de equipos que el técnico elige de una lista al cargar el comodato (así solo escribe la MAC). Los edita el administrador en Ajustes.
   De arranque están los que ya usa la empresa: la ONU de fibra, la antena de siempre con su inyector PoE y la fuente de la ONU. */
const COMODATO_MODELOS_DEF = [
  { t: 'ONU', d: 'Huawei HG8145V5' },
  { t: 'ONU', d: 'TP-Link XZ000-G3' },
  { t: 'Antena', d: 'CPE Ubiquiti LiteBeam Gen2' },
  { t: 'Fuente o adaptador', d: 'Inyector de corriente PoE' },
  { t: 'Fuente o adaptador', d: 'Fuente de corriente de la ONU' }
];
const COMODATO_MODELOS_MAX = 60;
function modelosLimpio(v) {
  const out = [], visto = new Set();
  for (const it of (Array.isArray(v) ? v : []).slice(0, COMODATO_MODELOS_MAX * 2)) {
    if (!isPlain(it) || !COMODATO_TIPOS.includes(it.t)) continue;
    const d = lim(it.d, 80);
    if (d.length < 2) continue;
    const k = it.t + '|' + d.toLowerCase();
    if (visto.has(k)) continue;
    visto.add(k); out.push({ t: it.t, d });
    if (out.length >= COMODATO_MODELOS_MAX) break;
  }
  return out;
}
const CONTRATO_ESTADOS = ['vigente', 'revision', 'archivado', 'rechazado', 'borrado'];
const CONTRATO_MOTIVOS = { alta: 'Alta', titularidad: 'Cambio de titularidad', equipos: 'Cambio de equipos' };
const CONTRATO_VARS = ['empresa', 'empresa_cuit', 'empresa_domicilio', 'representante', 'lugar', 'fecha', 'numero', 'titular', 'dni', 'domicilio', 'telefono', 'cliente_n', 'tecnologia', 'equipos'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const fechaLarga = t => { const [y, m, d] = ymd(t).split('-').map(Number); return d + ' de ' + MESES[m - 1] + ' de ' + y; };
const fmtDocAR = s => { const d = String(s || '').replace(/\D/g, ''); if (d.length === 11) return d.slice(0, 2) + '-' + d.slice(2, 10) + '-' + d.slice(10); return d.length === 7 || d.length === 8 ? d.replace(/\B(?=(\d{3})+(?!\d))/g, '.') : d; };
const horaAR = t => { const d = new Date(t - 3 * 3600e3).toISOString(); return d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) + ' ' + d.slice(11, 16); };
/* Texto de arranque: sale de los contratos de fibra y de antena de YAPUR.NET, unidos en uno, y viene como DEFINITIVO (el administrador pidió dejarlo así).
   Mientras no se guarde otro, los técnicos ya pueden hacer firmar con este. Si el administrador guarda un texto que diga «BORRADOR» o tenga «[COMPLETAR…]»,
   no se puede marcar como definitivo ni lo pueden firmar los clientes. */
const CONTRATO_TXT_DEF = `CONTRATO DE COMODATO Y PRESTACIÓN DE SERVICIO N° {{numero}}

I. DEFINICIONES PREVIAS.
1. Las presentes condiciones regulan expresamente las relaciones surgidas entre {{empresa}}, con domicilio en {{empresa_domicilio}}, representada por {{representante}}, en lo sucesivo YAPUR.NET, y el usuario del servicio de acceso a la red INTERNET a través de la modalidad tecnológica {{tecnologia}}, en adelante EL CLIENTE: {{titular}}, DNI/CUIT {{dni}}, con domicilio de instalación en {{domicilio}}, teléfono {{telefono}}, cliente N° {{cliente_n}}.
2. La suscripción de este Contrato por parte del CLIENTE supone la aceptación expresa de todas las condiciones aquí previstas. Se firma en {{lugar}}, a {{fecha}}.

II. CLIENTE.
1. A los efectos del Contrato, CLIENTE es aquella persona física o jurídica que haya contratado a YAPUR.NET el Servicio de Internet.
2. La condición de CLIENTE es personal e intransferible, y no puede cederse a terceras personas sin el expreso consentimiento de YAPUR.NET. Si cambia el titular del servicio, el nuevo titular firma un contrato nuevo; el anterior queda archivado cuando YAPUR.NET aprueba el cambio.

III. VIGENCIA Y BAJA.
1. El SERVICIO será prestado por tiempo indeterminado a partir de la aceptación de las presentes condiciones al momento de la suscripción.
2. EL CLIENTE puede dar de baja el SERVICIO en cualquier momento y sin invocar causa, sin preaviso y sin cargos indemnizatorios de ninguna especie; por la baja no se le cobra un mes adelantado ni ningún otro concepto. YAPUR.NET puede rescindir este acuerdo sin invocación de causa, avisando al CLIENTE por escrito con una anticipación mínima de un mes calendario; esa rescisión tampoco genera cargos indemnizatorios.
3. La baja la pide el titular del SERVICIO, o quien él autorice por escrito presentando su DNI y el del titular. Puede pedirse en persona en la oficina de YAPUR.NET, por teléfono, por WhatsApp o por cualquier otro medio que YAPUR.NET habilite, sea el mismo con el que se contrató o cualquier otro. YAPUR.NET verifica la identidad del titular y le entrega sin cargo una constancia con un número de referencia: en el acto si el pedido es en persona o, si es a distancia, dentro de las 72 horas y por el mismo medio.
4. La baja se hace efectiva el día del pedido o el día posterior que el CLIENTE indique (por ejemplo, el último día del período que ya tiene abonado). Se abonan los días de servicio prestados hasta esa fecha, en proporción al abono mensual; si el CLIENTE ya había pagado días posteriores, se le devuelve la diferencia. Los equipos se devuelven según la cláusula VII.4.
5. YAPUR.NET no condiciona la baja al pago previo de deudas; las deudas que existan se siguen debiendo (cláusula IV.6).
6. En caso de mudanza de domicilio del CLIENTE, YAPUR.NET continuará prestando el SERVICIO en forma ininterrumpida hasta que el CLIENTE comunique esa circunstancia. El CLIENTE podrá consultar la posibilidad de trasladar el SERVICIO a su nuevo domicilio (punto 6 de la cláusula V). La mudanza no es causal de rescisión: si el CLIENTE no sigue con el servicio en el nuevo domicilio, se trata como una baja común (punto 2).

IV. PRECIO Y CONDICIONES DE PAGO.
1. YAPUR.NET facturará al CLIENTE el servicio de conectividad a Internet propiamente dicho.
2. El CLIENTE se obliga al pago del abono mensual, o del proporcional que corresponda a un período menor, según los precios vigentes que declara conocer y aceptar, con independencia de la efectiva utilización del Servicio. Dichos importes serán incrementados con el valor de los impuestos correspondientes. La facturación será por mes adelantado y el vencimiento será el consignado en la factura o el recibo. Los pagos deberán efectuarse donde YAPUR.NET se lo notifique.
3. La mora en los pagos será automática y devengará un interés equivalente a una vez y media la tasa de interés que perciba el Banco de la Nación Argentina, hasta la fecha de su efectivo pago, y/o gastos administrativos según corresponda, previa intimación telefónica, por mensaje, correo electrónico o cualquier otro medio que YAPUR.NET considere conveniente.
4. La falta de pago en término facultará a YAPUR.NET a:
4.1) Suspender el servicio hasta su efectivo pago.
4.2) Dejar sin efecto las bonificaciones por promociones a las que el CLIENTE se encuentre adherido; a partir del incumplimiento el CLIENTE abonará por el servicio el precio del abono vigente.
5. YAPUR.NET se reserva el derecho de rescindir el Contrato si los pagos se retrasan más de treinta (30) días corridos desde la fecha de vencimiento, previa notificación al CLIENTE por alguno de los medios del punto 3 de esta cláusula.
6. La suspensión o la baja del SERVICIO no libera al CLIENTE de pagar los abonos adeudados hasta la fecha de la baja ni los demás cargos pendientes.

V. DERECHOS Y OBLIGACIONES.
1. EL CLIENTE tiene derecho a recibir la prestación del Servicio contratado en las condiciones aquí acordadas.
2. EL CLIENTE se obliga a efectuar los pagos convenidos según los precios vigentes, en los plazos acordados.
3. EL CLIENTE se obliga al cuidado y mantenimiento de los equipos entregados por YAPUR.NET y es totalmente responsable de ellos. En situaciones especiales o extremas, como hurto, robo, rotura voluntaria o involuntaria, o desperfectos eléctricos o climáticos que estropeen el correcto funcionamiento de un equipo en comodato, los gastos para volver a ponerlo en marcha o reponerlo estarán a cargo del CLIENTE en un 100%, que abonará el valor de reposición según la cláusula VII.4. No se cobra el desgaste normal por el uso.
4. Si el CLIENTE solicita servicio técnico y la causa no es atribuible a YAPUR.NET, se compromete a abonar el precio correspondiente al servicio, más los materiales necesarios.
5. EL CLIENTE se obliga a permitir el ingreso y a facilitar el acceso al personal de YAPUR.NET en los términos de la cláusula VI.
6. Si el CLIENTE tiene que cambiar de domicilio, la instalación y puesta en marcha del Servicio en el nuevo domicilio deberá hacerla el personal técnico de YAPUR.NET, que puede no realizar el cambio si las condiciones técnicas no lo permiten. A los fines de los cargos por instalación que puedan cobrarse al CLIENTE, el cambio de domicilio se entiende como baja del Servicio y alta de uno nuevo.

VI. INGRESO AL DOMICILIO, INSTALACIÓN Y RETIRO DE LOS EQUIPOS.
1. EL CLIENTE AUTORIZA y se obliga a permitir el ingreso a su domicilio y a los lugares donde están o se van a colocar los equipos (incluyendo techo, azotea, terraza, paredes exteriores, mástil y patio) al personal de YAPUR.NET o a quien ésta designe, siempre que se encuentre debidamente identificado, para:
a) conectar e instalar el Servicio y los equipos, tendiendo el cableado y fijando antenas, ONU y accesorios, con las perforaciones y fijaciones mínimas necesarias;
b) inspeccionar, mantener, reparar, reorientar, actualizar o reemplazar los equipos y el cableado;
c) cambiar de lugar o de equipo la instalación cuando sea necesario para prestar el Servicio;
d) desinstalar y retirar los equipos y el cableado de propiedad de YAPUR.NET cuando el Servicio termina por cualquier causa (baja pedida por el CLIENTE, rescisión, falta de pago, mudanza u otra), o cuando YAPUR.NET lo disponga por razones técnicas;
e) verificar el estado y el uso correcto del Servicio y de los equipos.
2. El ingreso se coordina con el CLIENTE, en días y horarios razonables, y se realiza con cuidado de las instalaciones. En caso de urgencia técnica, YAPUR.NET podrá pedir el ingreso con la mayor inmediatez posible.
3. EL CLIENTE declara ser propietario del inmueble o contar con la autorización del propietario (y, si corresponde, del consorcio) para la instalación y para los ingresos previstos en esta cláusula, y se hace responsable ante cualquier reclamo de terceros por ese motivo.
4. Si el CLIENTE impide o no permite el ingreso para el retiro de los equipos, deberá devolverlos por sus propios medios dentro del plazo de la cláusula VII.4; si no lo hace, se aplica el valor de reposición allí previsto.

VII. COMODATO.
1. YAPUR.NET entrega al CLIENTE, en calidad de comodato (préstamo de uso gratuito) por el período durante el cual se preste el Servicio, los siguientes equipos, de propiedad exclusiva de YAPUR.NET, definidos como ACCESORIOS para la conexión con la red Internet, que el CLIENTE recibe de conformidad:

{{equipos}}

2. EL CLIENTE se compromete a utilizar los equipos exclusivamente para el Servicio brindado y en el domicilio de instalación. No puede prestarlos, alquilarlos, cederlos, abrirlos, repararlos, modificarlos, moverlos, reorientarlos ni trasladarlos, ni permitir que lo haga un tercero, sin autorización de YAPUR.NET. Para recibir el Servicio se usan únicamente los equipos entregados por YAPUR.NET o los que ésta autorice expresamente.
3. El comodato dura mientras se mantenga el Servicio y termina cuando éste se da de baja por cualquier causa.
4. Al terminar el comodato, EL CLIENTE devolverá los equipos en buen estado (salvo el desgaste normal por el uso) dentro de los diez (10) días corridos de terminado el Servicio, o permitirá que YAPUR.NET los retire en los términos de la cláusula VI. Si no los devuelve, o los devuelve dañados por causas que no sean el desgaste normal, abonará el valor de reposición de cada equipo vigente en YAPUR.NET a la fecha de la pérdida o del daño, y YAPUR.NET le entregará los equipos nuevos que correspondan en caso de que continúe el Servicio.

VIII. RESPONSABILIDADES.
1. YAPUR.NET depende de servicios de terceras partes para prestar adecuadamente los que le son propios. La responsabilidad por los daños o perjuicios causados por culpa de aquellas es de dichas partes, incluyendo errores de encaminamiento (ruteo), pérdida de información o datos, retrasos en las entregas o interrupciones del Servicio no planificadas, todo ello sin perjuicio de los derechos que la Ley N° 24.240 de Defensa del Consumidor reconoce al CLIENTE.
2. YAPUR.NET no responde por las interrupciones o la menor calidad del Servicio causadas por el CLIENTE, por la manipulación de los equipos por personas ajenas a YAPUR.NET, ni por caso fortuito o fuerza mayor.

IX. CONDICIONES FINALES.
1. Cada cláusula de este Contrato es válida en sí misma y no invalidará al resto. La cláusula inválida o incompleta podrá ser sustituida por otra equivalente y válida por acuerdo de las PARTES.
2. Si el CLIENTE contrata servicios adicionales no especificados en este Contrato, se regirán por sus respectivas condiciones de contratación.
3. EL CLIENTE acepta recibir en el teléfono indicado, por llamada, mensaje o WhatsApp, los recibos, avisos de vencimiento, suspensión o reconexión, de visitas técnicas y demás comunicaciones del Servicio.
4. Para cualquier cuestión judicial, las partes se someten a los tribunales ordinarios competentes del domicilio del CLIENTE o del lugar de prestación del Servicio, conforme a la ley de Defensa del Consumidor.

EL CLIENTE declara haber leído este contrato, estar de acuerdo con su contenido y que los datos indicados son verdaderos. La firma se realiza en forma electrónica en un dispositivo de YAPUR.NET y queda guardada junto con la fecha, la hora y un código de verificación.`;
/* la modalidad que figura en el contrato, según la tecnología del cliente (la ficha dice «fibra» o «wireless») */
const CONTRATO_TECNOLOGIA = { fibra: 'Fibra óptica «INTERNET CABLEADO»', wireless: 'Antena inalámbrica «INTERNET POR ANTENA»' };
function renderContrato(tpl, x) {
  const em = tpl.empresa || {};
  /* la tecnología sale de la ficha del cliente; si no la tiene cargada, de los equipos (ONU: fibra · antena: wireless) */
  const tec = x.tec || (x.equipos.some(e => e.t === 'ONU') ? 'fibra' : x.equipos.some(e => e.t === 'Antena') ? 'wireless' : '');
  const eq = x.equipos.map((e, i) => (i + 1) + '. ' + e.t + (e.d ? ' ' + e.d : '') + (e.s ? ' · N° de serie / MAC: ' + e.s : '') + ' · Cantidad: ' + e.n + ' · Estado: ' + e.e + (e.o ? ' · ' + e.o : '')).join('\n');
  const v = {
    empresa: em.razon, empresa_cuit: em.cuit, empresa_domicilio: em.domicilio, representante: em.rep, lugar: em.lugar,
    fecha: fechaLarga(x.ts), numero: x.num ? String(x.num).padStart(4, '0') : '(se asigna al firmar)',
    titular: x.titular.nombre, dni: x.titular.dniTxt, domicilio: x.titular.dir + (x.titular.loc ? ', ' + x.titular.loc : ''), telefono: x.titular.tel, cliente_n: x.codigo, tecnologia: CONTRATO_TECNOLOGIA[tec] || 'Internet', equipos: eq
  };
  return String(tpl.texto).replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => (k in v ? (String(v[k] || '').trim() || '-') : m));
}
/* la firma dibujada llega como imagen PNG chica en base64 */
function pngOk(s) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(s || ''));
  if (!m || m[1].length > 90000 || m[1].length < 300) return false;
  try { const b = atob(m[1].slice(0, 16)); return b.charCodeAt(0) === 0x89 && b.slice(1, 4) === 'PNG'; } catch (e) { return false; }
}

/* ================= respuestas ================= */
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, x-did', 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'Access-Control-Max-Age': '600' };
function send(status, body, headers) {
  const h = Object.assign({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }, CORS, headers || {});
  if (typeof body !== 'string') { h['Content-Type'] = h['Content-Type'] || 'application/json; charset=utf-8'; body = JSON.stringify(body); }
  return new Response(body, { status, headers: h });
}
/* el cuerpo del pedido se lee siempre entero (aunque la ruta no lo use): si no, Cloudflare avisa de un error al cerrar */
function readBody(raw, limit) {
  if (raw.length > limit) throw httpErr(413, 'Pedido demasiado grande.', 'quota_exceeded');
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (e) { throw httpErr(400, 'JSON inválido.'); }
}

/* dirección del otro servidor (el de respaldo, o el principal si este es el de respaldo): solo https (o http en la propia máquina, para las pruebas) y solo el sitio, sin ruta */
function repUrl(env) {
  const raw = String((env && env.REPLICA_URL) || '').trim();
  if (!raw) return null;
  let u; try { u = new URL(raw); } catch (e) { return null; }
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) || u.hostname.endsWith('.localhost');
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null;
  return u.origin;
}

/* ================= entrada: reparte el trabajo ================= */
/* ===== Avisos push al celular (Web Push: RFC 8030, mensaje cifrado RFC 8291, firma VAPID RFC 8292) =====
   Cada celular que activa los avisos le entrega al servidor una dirección del servicio de avisos de su navegador (Google, Mozilla, Apple) y dos claves.
   El servidor firma con su propia clave (VAPID, se crea sola la primera vez) y cifra cada mensaje para ese celular: nadie en el medio lo puede leer. */
const B64U = {
  enc(buf) { let s = ''; for (const x of new Uint8Array(buf)) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); },
  dec(str) { let t = String(str || '').replace(/-/g, '+').replace(/_/g, '/'); while (t.length % 4) t += '='; const b = atob(t), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
};
const AVISOS_MAX = 40, AVISOS_TTL = 864e5;   // la lista de avisos para el APK: cuántos y cuánto duran (24 h)
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];
/* solo se le manda a los servicios de avisos conocidos de los navegadores (así nadie puede usar al servidor para consultar cualquier dirección); en las pruebas, también a la propia máquina */
function pushHostOk(ep, prueba) {
  let u; try { u = new URL(String(ep)); } catch (e) { return false; }
  if (prueba && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true;
  return u.protocol === 'https:' && !u.username && !u.password && PUSH_HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h));
}
const concatU8 = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
async function hkdf(ikm, salt, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
/* el cuerpo de un aviso cifrado (aes128gcm) para un celular: keys = { p256dh, auth } tal como los entrega el navegador */
async function pushCifrar(keys, datos) {
  const uaPub = B64U.dec(keys.p256dh), auth = B64U.dec(keys.auth), te = new TextEncoder();
  const par = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', par.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, par.privateKey, 256));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const ikm = await hkdf(ecdh, auth, concatU8(te.encode('WebPush: info\0'), uaPub, asPub), 32);
  const cek = await hkdf(ikm, salt, te.encode('Content-Encoding: aes128gcm\0'), 16), nonce = await hkdf(ikm, salt, te.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cif = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concatU8(datos, new Uint8Array([2]))));
  return concatU8(salt, new Uint8Array([0, 0, 0x10, 0]), new Uint8Array([asPub.length]), asPub, cif);   // salt, tamaño de bloque 4096, largo de la clave, clave, mensaje
}
/* la firma que prueba que el aviso viene de este servidor (vale 12 horas, para el servicio de avisos al que va dirigido) */
async function pushFirma(vapid, aud) {
  const te = new TextEncoder(), j = o => B64U.enc(te.encode(JSON.stringify(o)));
  const cuerpo = j({ typ: 'JWT', alg: 'ES256' }) + '.' + j({ aud, exp: Math.floor(Date.now() / 1000) + 43200, sub: 'mailto:soporte@yapur.net' });
  const k = await crypto.subtle.importKey('jwk', vapid.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return cuerpo + '.' + B64U.enc(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, te.encode(cuerpo)));
}
async function pushPost(vapid, sub, texto) {
  const u = new URL(sub.ep);
  return fetch(sub.ep, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'vapid t=' + await pushFirma(vapid, u.origin) + ', k=' + vapid.pub, 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '3600', Urgency: 'high' },
    body: await pushCifrar(sub.k, new TextEncoder().encode(texto))
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/healthz') return send(200, 'ok', { 'Content-Type': 'text/plain' });
    if (url.pathname.startsWith('/api/')) {
      /* un único objeto con nombre fijo = una única base de datos para toda la empresa; se crea cerca de Sudamérica */
      const stub = env.YAPUR.get(env.YAPUR.idFromName('principal'), { locationHint: 'sam' });
      /* si la base de datos tira una excepción (límite del plan, reinicio, falla de Cloudflare) Cloudflare mostraba su página «Error 1101» sin decir nada:
         ahora se contesta con el motivo, así se ve qué pasó y la app lo trata como «sin conexión» (no como un dato inválido) */
      try { return await stub.fetch(request); }
      catch (e) {
        const motivo = String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 200);
        console.error('YapurDB:', motivo);
        /* si el motivo es el tope del plan gratis y hay servidor de respaldo, la app avisa y ofrece abrirlo (los archivos de la app se sirven aparte y siguen cargando) */
        const out = { error: 'La base de datos del servidor no responde: ' + motivo, code: 'unavailable' };
        if (/exceeded|limit|free tier/i.test(motivo)) out.limite = true;
        const rep = repUrl(env);
        if (rep) out.respaldo = rep;
        return send(503, out);
      }
    }
    return env.ASSETS.fetch(request);
  }
};

/* ================= cupo del plan gratis de Cloudflare =================
   El plan gratis limita por día los pedidos, las escrituras en la base y el tiempo que el servidor está «despierto». Un servidor que recibe un pedido
   cada pocos segundos no llega a dormirse nunca, y cada escritura de rutina (quién estuvo conectado, qué consultó un router) se suma al tope. */
const SESION_VISTO_MS = 5 * 60e3;    // «visto por última vez» de una sesión y de su equipo: se anota cada 5 minutos como mucho
const RECO_GUARDA_MS = 3 * 864e5;     // una orden de corte o reconexión pendiente se ofrece a los routers durante 3 días
const RECO_LOTE = 50;                // órdenes que se le dan a un router por consulta (si hay más, siguen en la próxima)
/* nombre para el comentario de la lista de cortes del router: sin tildes ni ñ, solo letras, números, espacios, punto y guion (el terminal de MikroTik no respeta lo demás) */
const recoNombre = t => String(t == null ? '' : t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 .-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
const PING_VIVO_MS = 150e3;          // un router que consultó hace menos de esto está atendiendo las pruebas de conexión
const PING_ARMADO_MS = 3 * 60e3;     // tiempo que el router consulta seguido después de que alguien pidió o está por pedir una prueba
const ESQUEMA_V = '7';               // versión de las columnas agregadas con ALTER TABLE: al agregar otra, subir el número (se aplican una sola vez, no en cada despertar)
const MANT_CADA_MS = 6 * 3600e3;     // la limpieza de lo viejo (posiciones, sesiones, horas…) corre como mucho cada 6 horas, no en cada despertar del servidor
const USO_FLUSH_MS = 60e3;           // el contador de uso se anota en la base como mucho cada minuto (los lectores consultan cada pocos segundos: a 5 s gastaba ~17.000 escrituras por día)
/* servidor de respaldo (segunda cuenta de Cloudflare): ver «respaldo» más abajo */
const REP_DEB_MS = 20e3;             // los cambios se mandan al respaldo 20 segundos después del primero (varios cambios seguidos viajan juntos)
const REP_LOTE = 120;                // elementos por envío
const REP_BYTES = 3e6;               // tamaño máximo (aprox.) de cada envío
const REP_ESPERA_MAX = 30 * 60e3;    // si el otro servidor no responde, se reintenta cada vez más lento: como mucho cada 30 minutos
const REP_VERIF_MS = 6 * 3600e3;     // cada 6 horas como mucho se comparan las cantidades de los dos servidores para detectar diferencias
const REP_OK_ESPERA = /^\/api\/(login|logout|ticket|replica\/)/;   // lo único que un servidor en espera acepta además de leer
const CLI_TOPE_ESC = 12000;          // filas que el monitor de clientes puede escribir por día (12 % del tope de 100.000); pasado esto, los avisos esperan al día siguiente (el programa los guarda y reintenta)
const PING_SALTOS = 5;               // en reposo el router se saltea 5 de sus corridas de 10 s: consulta una vez por minuto

/* ================= ubicación de los técnicos en horario laboral ================= */
/* Solo se guarda lo que llega dentro del horario (por defecto de 8 a 20 h, hora de Argentina) y se borra a los 14 días.
   El horario lo controla el servidor con su propio reloj: no importa lo que diga el celular. Argentina no tiene horario de verano: siempre UTC-3. */
const UBIC_DIAS = 14;
/* freno automático: si el día va camino a gastar el cupo del plan gratis, la ubicación de los técnicos se guarda más espaciada (lo demás sigue igual) */
const FRENO_SEG = [0, 60, 120, 300];   // segundos mínimos entre dos puntos de un técnico según el nivel; 300 s queda por debajo de los 10 min que hacen figurar «sin señal»
const UBIC_MIN_MS = 20e3;            // no se guarda más de un punto cada 20 segundos por técnico
const JORNADA_DIAS = 90;             // las horas de ingreso y fin se guardan 90 días (sin coordenadas: solo la distancia a la base)
const JORNADA_TOL = 10;              // minutos de tolerancia para llegar tarde, si no se cambia
/* distancia en metros entre dos puntos (fórmula de Haversine) */
const distM = (a1, o1, a2, o2) => {
  const r = Math.PI / 180, dA = (a2 - a1) * r, dO = (o2 - o1) * r;
  const h = Math.sin(dA / 2) ** 2 + Math.cos(a1 * r) * Math.cos(a2 * r) * Math.sin(dO / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))));
};
const UBIC_HUECO_MS = 10 * 60e3;     // más de 10 minutos sin recibir nada = «sin señal»
const UBIC_LAT_MS = 3 * 60e3;        // el celular manda un «latido» por minuto: 3 minutos sin latido = la app dejó de responder
const UBIC_ALERTA_MIN = 15;          // minutos sin señal, en horario, a partir de los cuales la oficina ve la alerta
/* Tramos sin señal dentro de la ventana [ws, we]: el celular manda un punto por minuto, así que un silencio largo es
   un celular apagado, sin datos o con la app cerrada. `tss` viene ordenado. Sin ningún punto no se inventa un hueco
   (puede ser un día libre). El primer tramo (desde que arranca el horario) lleva `inicio`; el último, `sigue` si la ventana aún está abierta. */
function ubicHuecos(tss, ws, we, abierta) {
  const out = [];
  if (!tss.length || we <= ws) return out;
  let prev = ws, primero = true;
  for (const ts of tss) {
    if (ts < ws || ts > we) continue;
    if (ts - prev > UBIC_HUECO_MS) out.push(primero ? { desde: prev, hasta: ts, inicio: true } : { desde: prev, hasta: ts });
    prev = ts; primero = false;
  }
  if (we - prev > UBIC_HUECO_MS) out.push(abierta ? { desde: prev, hasta: we, sigue: true } : { desde: prev, hasta: we });
  return out;
}
/* por qué un técnico está «sin señal» (solo si lo está): lo que se puede afirmar y lo que no. `lat` es su último latido; `apag`, los tramos de hoy
   con la ubicación apagada. Sin latidos en este tramo del día (APK viejo o app que nunca se abrió) no hay con qué decirlo: null. */
function ubicMotivoDe(lat, estado, ahora, iniTr, apag) {
  if (estado !== 'sin_senal' && estado !== 'sin_datos') return null;
  if (!lat || !(lat.ts >= iniTr)) return null;
  const ab = apag && apag.length && apag[apag.length - 1].h == null ? apag[apag.length - 1] : null;
  if (ahora - lat.ts <= UBIC_LAT_MS) {
    if (lat.off === 'ubicacion') return { tipo: 'ubicacion_apagada', desde: ab ? ab.d : lat.ts };
    if (lat.off === 'permiso') return { tipo: 'sin_permiso', desde: ab ? ab.d : lat.ts };
    return { tipo: 'sin_posicion', desde: lat.ts };   // la app responde y la ubicación está prendida, pero el celular no da posiciones
  }
  return { tipo: lat.bat != null && lat.bat <= 5 ? 'bateria' : 'sin_app', desde: lat.ts, bat: lat.bat == null ? null : lat.bat };   // la app dejó de responder a esa hora
}
const arTime = ts => { const d = new Date(ts - 3 * 3600e3); return { fecha: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() }; };
const arDayStart = fecha => Date.parse(fecha + 'T00:00:00-03:00');
/* «2026-12» + 1 -> «2027-01»; y «2026-12-07» - 3 días -> «2026-12-04» */
const sumaMes = (ym, n) => { const [y, m] = ym.split('-').map(Number), t = y * 12 + (m - 1) + n; return Math.floor(t / 12) + '-' + String(t % 12 + 1).padStart(2, '0'); };
const sumaDiaStr = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const SERVICIOS_DEF = [{ id: 'multimedia', nombre: 'Multimedia', precio: 15000, activo: true }, { id: 'multimedia_net', nombre: 'Multimedia Net', precio: 5000, activo: true }];   // los mismos que usa la app mientras el administrador no cargue otros
/* «2026-11» -> «2026-10»: para mirar también el mes anterior al calcular novedades cerca de un cambio de mes */
const prevMesKey = cur => { let [y, m] = cur.split('-').map(Number); m--; if (m < 1) { m = 12; y--; } return y + '-' + String(m).padStart(2, '0'); };

/* ----- horario por día: de corrido (un tramo) o cortado (mañana y tarde, con siesta en el medio) -----
   plan = { corrido:{desde,hasta}, cortado:{m:[d,h],t:[d,h]}|null, dias:{0..6:'corrido'|'cortado'}, fechas:{'AAAA-MM-DD':'corrido'|'cortado'} }.
   Un día puntual (fechas) gana sobre el día de la semana. Son funciones puras para poder probarlas con cualquier hora. */
/* las horas pueden llevar minutos (8.5 = 8:30): se aceptan al minuto. */
const horaVal = x => typeof x === 'number' && isFinite(x) && Math.abs(x * 60 - Math.round(x * 60)) < 0.05;
const horaOk = (d, h) => horaVal(d) && horaVal(h) && d >= 0 && h <= 24 && d < h;
/* «8.5» -> «8:30» */
const horaTxt = x => { const m = Math.round(x * 60); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); };
/* el APK lee las horas con getInt: se le pasa el tramo ensanchado a horas enteras (el servidor igual descarta lo que llegue fuera del horario exacto) */
const tramosApk = tr => tr.map(t => [Math.floor(t[0] + 1e-9), Math.ceil(t[1] - 1e-9)]);
const trOk = t => Array.isArray(t) && t.length === 2 && horaOk(t[0], t[1]);
function ubicTramosDe(plan, fecha) {
  const dow = new Date(arDayStart(fecha) + 12 * 3600e3).getUTCDay();
  const modo = (plan.fechas && plan.fechas[fecha]) || (plan.dias && plan.dias[dow]);
  return modo === 'cortado' && plan.cortado ? [plan.cortado.m, plan.cortado.t] : [[plan.corrido.desde, plan.corrido.hasta]];
}
const ubicEnTramos = (tr, min) => tr.some(t => min / 60 >= t[0] && min / 60 < t[1]);
/* sin señal, tramo por tramo: la siesta no es un hueco */
function ubicHuecosDia(tss, t0, tr, ahora, esHoy) {
  const out = [];
  for (const t of tr) {
    const ws = t0 + t[0] * 3600e3, wend = t0 + t[1] * 3600e3, we = esHoy ? Math.min(ahora, wend) : wend;
    out.push(...ubicHuecos(tss, ws, we, esHoy && ahora >= ws && ahora < wend));
  }
  return out;
}
/* ----- corte manual del GPS de un técnico (la oficina lo corta a la hora en que ve que se fue) -----
   Los tramos del día quedan recortados en esa hora. Las horas son enteras porque el APK las lee con getInt: el fin se redondea para arriba
   y el servidor descarta igual todo lo que llegue desde el corte. Un tramo que empezaba en el corte o después desaparece; siempre queda el primero. */
function ubicTramosCorte(tr, t0, corte) {
  if (!corte) return tr;
  const out = [];
  for (const t of tr) {
    if (corte <= t0 + t[0] * 3600e3) continue;
    out.push([t[0], Math.min(t[1], Math.ceil((corte - t0) / 3600e3))]);
  }
  return out.length ? out : tr;
}
/* la primera vez que, en un día cortado, el celular aparece en la base después de que empezó la tarde (y ya había ingresado a la mañana) */
const jornadaRetoma = (tr, t0, f, ts) => tr.length === 2 && !f.ingreso2 && ts >= t0 + tr[1][0] * 3600e3 && f.ingreso < t0 + tr[1][0] * 3600e3;
/* qué se muestra de la jornada de un técnico en un día. v = fila ya «vista» (o null); o = { dia, hoy, ahora, tr, base, laborable, tol } */
function jornadaEstadoDia(v, o) {
  const t0 = arDayStart(o.dia), esHoy = o.dia === o.hoy, ws = t0 + o.tr[0][0] * 3600e3;
  const ws2 = o.tr.length === 2 ? t0 + o.tr[1][0] * 3600e3 : 0, fin1 = o.tr.length === 2 ? t0 + o.tr[0][1] * 3600e3 : 0;
  const atraso = v ? Math.max(0, Math.round((v.ingreso - ws) / 60000)) : 0;
  const atraso2 = v && v.ingreso2 ? Math.max(0, Math.round((v.ingreso2 - ws2) / 60000)) : 0;
  const sinRetomar = !!v && !!ws2 && !v.ingreso2 && v.ingreso < ws2 && (o.dia < o.hoy || o.ahora > ws2 + o.tol * 60e3);
  let estado;
  if (v) {
    if (esHoy && ws2 && o.ahora >= fin1 && o.ahora < ws2) estado = 'siesta';
    else if (v.regreso && v.enBase && !(ws2 && v.regreso < ws2)) estado = 'termino';   // en un día cortado, un regreso anterior a la tarde es el de la siesta, no el del fin del día
    else estado = esHoy ? 'trabajando' : 'sin_cierre';
  } else if (!o.base) estado = 'sin_base';   // la jornada está apagada hasta que se carga la base: nada de alarmas
  else if (!o.laborable) estado = 'no_laborable';
  else if (o.dia > o.hoy) estado = 'esperando';
  else estado = esHoy && o.ahora <= ws + o.tol * 60e3 ? 'esperando' : 'sin_ingreso';
  return { estado, atrasoMin: atraso, tarde: atraso > o.tol, ingreso2: v ? (v.ingreso2 || null) : null, atraso2Min: atraso2, tarde2: atraso2 > o.tol, sinRetomar };
}
/* ----- horas trabajadas en un día -----
   La jornada empieza cuando el celular aparece en la base y termina cuando vuelve a guardar el vehículo. En un día cortado hay dos tramos:
   se cuenta cada uno por separado, así la siesta no suma. f = { ingreso, ingreso2, ult, ev:[[ts,1|0]…] (cada vez que entró/salió de la base después del ingreso),
   adj:{s:[[desde,hasta]…]}|null (corrección de la oficina), tr:'8-13,17-22'|null (tramos de ese día, guardados con la fila) }; o = { dia, hoy, ahora, tr (de respaldo) }.
   Devuelve { min, estado: ok | en_curso | incompleto | corregido, segs:[[desde,hasta]…], estimado }.
     · ok: el tramo terminó con un regreso a la base (o, si no es el último tramo del día, el tramo se acabó con el técnico en la calle: la siesta).
     · en_curso: es hoy y el tramo sigue abierto: se cuenta hasta ahora.
     · incompleto: el último tramo del día se cerró sin que vuelva a la base (celular apagado, app cerrada…): se cuenta hasta la última posición recibida y queda marcado para revisar.
     · corregido: la oficina cargó las horas a mano. */
const trStr = tr => tr.map(t => t[0] + '-' + t[1]).join(',');
const trParse = s => String(s || '').split(',').map(x => x.split('-').map(Number)).filter(trOk);
function jornadaHoras(f, o) {
  const H = 3600e3, t0 = arDayStart(o.dia), esHoy = o.dia === o.hoy;
  if (f.adj && Array.isArray(f.adj.s)) {
    const segs = f.adj.s.filter(x => Array.isArray(x) && x[1] > x[0]);
    return { min: Math.round(segs.reduce((a, x) => a + (x[1] - x[0]), 0) / 60000), estado: 'corregido', segs, estimado: false };
  }
  let tr = f.tr ? trParse(f.tr) : [];
  if (!tr.length) tr = o.tr;
  const ev = Array.isArray(f.ev) ? f.ev : [], segs = [];
  let abierto = false, incompleto = false, estimado = false;
  tr.forEach((t, k) => {
    const ws = t0 + t[0] * H, we = t0 + t[1] * H, ultimo = k === tr.length - 1;
    let ini = null;
    if (k === 0) ini = f.ingreso < we ? f.ingreso : null;
    else if (f.ingreso2) ini = f.ingreso2;
    else if (f.ingreso >= t0 + tr[k - 1][1] * H) ini = f.ingreso;
    else if (ev.some(e => e[1] === 1 && e[0] >= ws && e[0] < we)) { ini = ws; estimado = true; }   // volvió a la base a la noche sin haber pasado a la tarde: se cuenta desde que empezó la tarde
    if (ini === null) return;
    const evk = ev.filter(e => e[0] >= ini && e[0] < we), last = evk[evk.length - 1];
    let fin;
    if (last && last[1] === 1) fin = last[0];
    else if (esHoy && o.ahora < we) { fin = Math.max(ini, o.ahora); abierto = true; }
    else if (!ultimo) fin = we;
    else { fin = Math.min(we, Math.max(ini, f.ult || ini)); incompleto = true; }
    segs.push([ini, Math.max(ini, fin)]);
  });
  return { min: Math.round(segs.reduce((a, x) => a + (x[1] - x[0]), 0) / 60000), estado: incompleto ? 'incompleto' : abierto ? 'en_curso' : 'ok', segs, estimado };
}
/* fin de las funciones puras del horario */

/* ================= la base de datos y toda la lógica ================= */
export class YapurDB extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    /* cada consulta pasa por acá para sumar las filas que leyó y escribió (el plan gratis limita las dos por día; el consumo se ve en Ajustes → «Ver el consumo de hoy») */
    const sqlReal = ctx.storage.sql;
    this.usoCur = [];
    this.sql = { exec: (...a) => { const c = sqlReal.exec(...a); if (this.usoCur.length < 4000) this.usoCur.push(c); if (this.repVig) this.repVigilar(a); return c; } };
    this.repVig = false;        /* true mientras este servidor es el activo y tiene un respaldo configurado: cada escritura se anota para mandarla (ver «respaldo») */
    this.env = env;
    this.streams = new Set();   /* solo las pantallas viejas por SSE; las nuevas son WebSocket que dejan dormir al servidor (conexiones()) */
    this.tickets = new Map();
    /* el «ping» de cada pantalla lo contesta Cloudflare solo, sin despertar al servidor: así no se gasta tiempo encendido mientras nadie hace nada */
    try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); } catch (e) { /* un entorno sin WebSocket: queda el SSE */ }
    this.fails = new Map();
    this.timer = null;
    this.snapState = null;
    this.snapBusy = false;
    this.USERS = new Map();
    this.ubicMem = new Map();   /* posiciones del día de cada técnico ya leídas (ver ubicPuntos) */
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS docs(coll TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, upd INTEGER NOT NULL, PRIMARY KEY(coll,id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, usuario TEXT UNIQUE NOT NULL, nombre TEXT NOT NULL, role TEXT NOT NULL, tel TEXT DEFAULT '', permisos TEXT, activo INTEGER NOT NULL DEFAULT 1, salt TEXT, hash TEXT, created INTEGER, last_login INTEGER);
      CREATE TABLE IF NOT EXISTS sessions(th TEXT PRIMARY KEY, uid TEXT NOT NULL, created INTEGER, last INTEGER);
      CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, uid TEXT NOT NULL, did TEXT NOT NULL, label TEXT, ua TEXT, app TEXT, ip TEXT, geo TEXT, estado TEXT NOT NULL DEFAULT 'pend', creado INTEGER, visto INTEGER, UNIQUE(uid,did));
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS onus(k TEXT PRIMARY KEY, rx REAL, tx REAL, est TEXT, port TEXT, name TEXT, ts INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS usodia(dia TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS fails(k TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL, t INTEGER NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS routers(id TEXT PRIMARY KEY, nombre TEXT NOT NULL, th TEXT NOT NULL, kinds TEXT NOT NULL DEFAULT 'q', creado INTEGER, visto INTEGER, run TEXT, total INTEGER NOT NULL DEFAULT 0, ident TEXT, ros TEXT, ip TEXT);
      CREATE TABLE IF NOT EXISTS pings(id TEXT PRIMARY KEY, cid TEXT NOT NULL, ip TEXT NOT NULL, nodo TEXT, uid TEXT NOT NULL, ts INTEGER NOT NULL, router TEXT, tomado INTEGER, hecho INTEGER, sent INTEGER, rec INTEGER, avg REAL, estado TEXT NOT NULL DEFAULT 'pend') WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS rsnap(router TEXT NOT NULL, run TEXT NOT NULL, part INTEGER NOT NULL, data TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY(router,run,part)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS comprobantes(id TEXT PRIMARY KEY, uid TEXT NOT NULL, ts INTEGER NOT NULL, pago TEXT, data BLOB NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS ubic(uid TEXT NOT NULL, ts INTEGER NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, acc REAL, PRIMARY KEY(uid,ts)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS jornada(uid TEXT NOT NULL, dia TEXT NOT NULL, ingreso INTEGER NOT NULL, origen TEXT NOT NULL, dist INTEGER, regreso INTEGER, en_base INTEGER NOT NULL DEFAULT 1, ult INTEGER NOT NULL DEFAULT 0, ingreso2 INTEGER, ev TEXT, tr TEXT, adj TEXT, PRIMARY KEY(uid,dia)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS snapshots(name TEXT NOT NULL, part INTEGER NOT NULL, ts INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(name,part)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS contratos(id TEXT PRIMARY KEY, num INTEGER NOT NULL, cid TEXT NOT NULL, estado TEXT NOT NULL, motivo TEXT NOT NULL, prev TEXT, prueba INTEGER NOT NULL DEFAULT 0, tver INTEGER, titular TEXT NOT NULL, equipos TEXT NOT NULL, eq TEXT NOT NULL, texto TEXT NOT NULL, firma TEXT NOT NULL, aclar TEXT, ts INTEGER NOT NULL, por TEXT, pornombre TEXT, ip TEXT, ua TEXT, hash TEXT NOT NULL, estado_prev TEXT);
      CREATE INDEX IF NOT EXISTS contratos_cid ON contratos(cid);
      CREATE TABLE IF NOT EXISTS contratos_log(id TEXT PRIMARY KEY, cto TEXT NOT NULL, ts INTEGER NOT NULL, uid TEXT, uname TEXT, acc TEXT NOT NULL, det TEXT);
      CREATE INDEX IF NOT EXISTS contratos_log_cto ON contratos_log(cto);
    `);
    /* Las columnas agregadas con ALTER TABLE se aplican una sola vez: cada ALTER que falla porque la columna ya existe igual lee unas 30 filas del esquema,
       y antes se probaban siete en cada despertar del servidor. */
    const esq = this.q1("SELECT v FROM meta WHERE k='esquema'");
    if (!esq || esq.v !== ESQUEMA_V) {
      for (const col of ['ingreso2 INTEGER', 'ev TEXT', 'tr TEXT', 'adj TEXT']) { try { this.sql.exec('ALTER TABLE jornada ADD COLUMN ' + col); } catch (e) { /* la tabla ya la tiene */ } }
      try { this.sql.exec('ALTER TABLE sessions ADD COLUMN dev TEXT'); } catch (e) { /* la tabla ya la tiene */ }
      for (const col of ['pth TEXT', 'pvisto INTEGER', 'rth TEXT', 'nodos TEXT']) { try { this.sql.exec('ALTER TABLE routers ADD COLUMN ' + col); } catch (e) { /* la tabla ya la tiene */ } }
      /* cortes y reconexiones automáticas: reco = órdenes para los routers (acc 'c' = cortar: agregar la IP a «Clientes Cortados»; 'r' o vacío = reconectar: borrarla), con el nodo del cliente para
         mandar cada corte solo al router que lo atiende; reco_ack = qué router ya la hizo */
      this.sql.exec('CREATE TABLE IF NOT EXISTS reco(id TEXT PRIMARY KEY, cid TEXT NOT NULL, ip TEXT, usuario TEXT, nombre TEXT, ts INTEGER NOT NULL, por TEXT, acc TEXT, nodo TEXT) WITHOUT ROWID');
      for (const col of ['acc TEXT', 'nodo TEXT']) { try { this.sql.exec('ALTER TABLE reco ADD COLUMN ' + col); } catch (e) { /* la tabla ya la tiene */ } }
      this.sql.exec('CREATE TABLE IF NOT EXISTS reco_ack(rid TEXT NOT NULL, router TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY(rid,router)) WITHOUT ROWID');
      this.sql.exec('CREATE TABLE IF NOT EXISTS repcola(k TEXT PRIMARY KEY, ts INTEGER NOT NULL) WITHOUT ROWID');   /* cambios que faltan mandar al servidor de respaldo */
      /* historial de caídas: evt = cada caída (k = serie de la ONU o «N:nombre» de un nodo; dur en ms cuando ya volvió), est = estado actual de cada uno, nodomin = pings por tramos de 10 minutos */
      this.sql.exec('CREATE TABLE IF NOT EXISTS evt(k TEXT NOT NULL, ts INTEGER NOT NULL, dur INTEGER, PRIMARY KEY(k,ts)) WITHOUT ROWID');
      this.sql.exec('CREATE TABLE IF NOT EXISTS est(k TEXT PRIMARY KEY, on_ INTEGER NOT NULL, desde INTEGER NOT NULL, miss INTEGER NOT NULL DEFAULT 0, t0 INTEGER, ts INTEGER NOT NULL) WITHOUT ROWID');
      this.sql.exec('CREATE TABLE IF NOT EXISTS nodomin(n TEXT NOT NULL, b INTEGER NOT NULL, sent INTEGER NOT NULL, rec INTEGER NOT NULL, msum REAL NOT NULL DEFAULT 0, mcnt INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(n,b)) WITHOUT ROWID');
      /* consumo: lo que bajó y subió cada cliente por día (cons_dia) y a quién corresponde cada clave (cons_cli). Se guarda una fila por cliente y por día */
      this.sql.exec('CREATE TABLE IF NOT EXISTS cons_dia(k TEXT NOT NULL, d TEXT NOT NULL, bi INTEGER NOT NULL DEFAULT 0, bo INTEGER NOT NULL DEFAULT 0, pk REAL NOT NULL DEFAULT 0, PRIMARY KEY(k,d)) WITHOUT ROWID');
      this.sql.exec('CREATE TABLE IF NOT EXISTS cons_cli(k TEXT PRIMARY KEY, n TEXT NOT NULL, ip TEXT) WITHOUT ROWID');
      this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('esquema',?)", ESQUEMA_V);
    }
    /* las sesiones que ya estaban abiertas antes de existir el registro de equipos quedan como equipos autorizados («Sesión anterior»);
       cuando ese teléfono vuelva a pedir algo con la versión nueva, se completa con los datos reales del equipo */
    for (const r of this.q('SELECT th,uid,created,last FROM sessions WHERE dev IS NULL')) {
      const id = 'd' + hex(rnd(6));
      this.sql.exec('INSERT INTO devices(id,uid,did,label,ua,app,ip,geo,estado,creado,visto) VALUES(?,?,?,?,?,?,?,?,?,?,?)', id, r.uid, 'old-' + r.th.slice(0, 20), 'Sesión anterior (sin datos del equipo)', '', '', '', '', 'ok', r.created || Date.now(), r.last || Date.now());
      this.sql.exec('UPDATE sessions SET dev=? WHERE th=?', id, r.th);
    }
    this.mantenimiento();
    this.loadUsers();
    this.repIniciar();
    /* el número de cambio nunca vuelve atrás aunque el objeto se reinicie: arranca en la hora actual (milisegundos) */
    this.SEQ = Date.now();
    this.ponCajasRespaldo();
  }

  /* Limpieza de lo viejo: sesiones, pruebas de conexión, intentos fallidos, posiciones y horas de los técnicos, marcas.
     Antes corría en cada despertar del servidor (y una vez de cada cien posiciones). Borrar «todo lo anterior a tal fecha» obliga a recorrer la tabla entera, y las posiciones
     de los técnicos crecen todos los días: con el servidor durmiéndose y despertando cientos de veces por día, esa limpieza gastaba sola el cupo de lecturas del plan gratis
     (5 millones de filas por día). Ahora corre como mucho cada MANT_CADA_MS; los demás despertares leen una sola fila (la marca de la última vez). */
  mantenimiento() {
    const ahora = Date.now();
    if (this.mantTs && ahora - this.mantTs >= 0 && ahora - this.mantTs < MANT_CADA_MS) return;
    const r = this.q1("SELECT v FROM meta WHERE k='mant'");
    this.mantTs = r ? Number(r.v) || 0 : 0;
    if (this.mantTs && ahora - this.mantTs >= 0 && ahora - this.mantTs < MANT_CADA_MS) return;
    this.sql.exec('DELETE FROM sessions WHERE last<?', ahora - 180 * 864e5);
    this.sql.exec('DELETE FROM pings WHERE ts<?', ahora - 2 * 864e5);
    this.sql.exec('DELETE FROM fails WHERE t<?', ahora - 864e5);
    this.sql.exec('DELETE FROM ubic WHERE ts<?', ahora - UBIC_DIAS * 864e5);
    this.ubicMem.clear();
    this.sql.exec('DELETE FROM jornada WHERE dia<?', arTime(ahora - JORNADA_DIAS * 864e5).fecha);
    this.sql.exec("DELETE FROM meta WHERE k LIKE 'ubiccorte:%' AND substr(k,-10)<?", arTime(ahora - JORNADA_DIAS * 864e5).fecha);
    this.sql.exec("DELETE FROM meta WHERE k LIKE 'ubicev:%' AND substr(k,-10)<?", arTime(ahora - UBIC_DIAS * 864e5).fecha);
    this.sql.exec('DELETE FROM usodia WHERE dia<?', new Date(ahora - 4 * 864e5).toISOString().slice(0, 10));
    this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('mant',?)", String(ahora));
    this.mantTs = ahora;
  }

  q(sql, ...a) { return this.sql.exec(sql, ...a).toArray(); }
  q1(sql, ...a) { return this.sql.exec(sql, ...a).toArray()[0]; }
  tx(fn) { return this.ctx.storage.transactionSync(fn); }

  /* ----- usuarios (se guardan también en memoria) ----- */
  loadUsers() {
    this.USERS = new Map();
    for (const r of this.q('SELECT * FROM users ORDER BY nombre COLLATE NOCASE')) {
      let permisos = null;
      try { permisos = r.permisos ? JSON.parse(r.permisos) : null; } catch (e) { /* queda sin permisos propios */ }
      this.USERS.set(r.id, { id: r.id, usuario: r.usuario, nombre: r.nombre, role: r.role, tel: r.tel || '', permisos, activo: !!r.activo, salt: r.salt, hash: r.hash, created: r.created, last_login: r.last_login });
    }
  }
  userCount() { return this.q1('SELECT COUNT(*) n FROM users').n; }
  perfilesView() {
    return [...this.USERS.values()].filter(u => u.role !== 'admin').map(u => ({ id: u.id, nombre: u.nombre, base: u.role, tel: u.tel, activo: u.activo, permisos: u.permisos || {}, usuario: u.usuario }));
  }
  insUser(u) {
    this.sql.exec('INSERT INTO users(id,usuario,nombre,role,tel,permisos,activo,salt,hash,created,last_login) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      u.id, u.usuario, u.nombre, u.role, u.tel || '', u.permisos ? JSON.stringify(u.permisos) : null, u.activo ? 1 : 0, u.salt || null, u.hash || null, u.created || Date.now(), u.last_login || null);
  }

  /* ----- sesiones ----- */
  async newSession(uid, dev) {
    const token = b64u(rnd(32));
    this.sql.exec('INSERT INTO sessions(th,uid,created,last,dev) VALUES(?,?,?,?,?)', await sha(token), uid, Date.now(), Date.now(), dev || null);
    return token;
  }
  /* equipos: ¿hay que pedir aprobación a los empleados? (se cambia en Ajustes; si nadie lo tocó, vale lo configurado en el servidor, que normalmente es «sí») */
  reqAprob() {
    const r = this.q1('SELECT v FROM meta WHERE k=?', 'disp_aprob');
    return r ? r.v !== '0' : String(this.env.DISP_APROBAR || '1') !== '0';
  }
  /* reconoce (o da de alta) el equipo desde el que entra un usuario y devuelve su fila; un empleado en un equipo nuevo queda «pendiente» y se le avisa al administrador */
  async devEntrar(u, request, didIn) {
    const ua = (request.headers.get('user-agent') || '').slice(0, 300), info = uaInfo(ua), ip = (request.headers.get('cf-connecting-ip') || '').slice(0, 60), geo = geoOf(request), now = Date.now();
    const did = DID_RE.test(String(didIn || '')) ? String(didIn) : 'ua-' + (await sha(ua)).slice(0, 24);
    let d = this.q1('SELECT * FROM devices WHERE uid=? AND did=?', u.id, did);
    if (!d) {
      const estado = u.role === 'admin' || !this.reqAprob() ? 'ok' : 'pend';
      if (estado === 'pend' && this.q1("SELECT COUNT(*) n FROM devices WHERE uid=? AND estado='pend'", u.id).n >= 8) throw httpErr(429, 'Hay demasiados equipos esperando aprobación para este usuario. Avisale al administrador.', 'resource_exhausted');
      d = { id: 'd' + hex(rnd(6)), uid: u.id, did, label: info.label, ua, app: info.app, ip, geo, estado, creado: now, visto: now };
      this.sql.exec('INSERT INTO devices(id,uid,did,label,ua,app,ip,geo,estado,creado,visto) VALUES(?,?,?,?,?,?,?,?,?,?,?)', d.id, d.uid, d.did, d.label, d.ua, d.app, d.ip, d.geo, d.estado, d.creado, d.visto);
      if (estado === 'pend') this.avisarAdmins();
      return d;
    }
    if (d.estado === 'pend' && !this.reqAprob()) d.estado = 'ok';   // se apagó el pedido de aprobación: los que esperaban entran
    this.sql.exec('UPDATE devices SET label=?,ua=?,app=?,ip=?,geo=?,estado=?,visto=? WHERE id=?', info.label, ua, info.app, ip, geo, d.estado, now, d.id);
    return Object.assign(d, { label: info.label, ua, app: info.app, ip, geo, visto: now });
  }
  /* una sesión abierta antes de existir el registro de equipos: con el primer pedido de la app nueva se completa con el equipo real */
  devCompletar(d, request, didIn) {
    if (!DID_RE.test(String(didIn || ''))) return;
    const ua = (request.headers.get('user-agent') || '').slice(0, 300), info = uaInfo(ua), ip = (request.headers.get('cf-connecting-ip') || '').slice(0, 60), geo = geoOf(request);
    const otro = this.q1('SELECT id FROM devices WHERE uid=? AND did=?', d.uid, didIn);
    if (otro) { this.sql.exec('UPDATE sessions SET dev=? WHERE dev=?', otro.id, d.id); this.sql.exec('DELETE FROM devices WHERE id=?', d.id); return; }
    this.sql.exec('UPDATE devices SET did=?,label=?,ua=?,app=?,ip=?,geo=? WHERE id=?', didIn, info.label, ua, info.app, ip, geo, d.id);
  }
  avisarAdmins() {
    const n = this.q1("SELECT COUNT(*) n FROM devices WHERE estado='pend'").n;
    for (const s of this.conexiones()) { const u = this.USERS.get(s.uid); if (u && u.role === 'admin') this.sse(s, 'disp', { pend: n }); }
  }
  async authOf(request) {
    const m = /^Bearer\s+(\S+)$/.exec(request.headers.get('authorization') || '');
    if (!m) return null;
    const th = await sha(m[1]);
    const s = this.q1('SELECT uid,last,dev FROM sessions WHERE th=?', th);
    if (!s) return null;
    const u = this.USERS.get(s.uid);
    if (!u || !u.activo) return null;
    if (Date.now() - s.last > 180 * 864e5) { this.sql.exec('DELETE FROM sessions WHERE th=?', th); return null; }
    /* el equipo de esta sesión tiene que seguir autorizado: si el administrador lo bloqueó o lo quitó, la sesión termina en el acto */
    let dev = s.dev ? this.q1('SELECT id,uid,did,estado,ua FROM devices WHERE id=?', s.dev) : null;
    if (s.dev && (!dev || dev.estado !== 'ok')) { this.sql.exec('DELETE FROM sessions WHERE th=?', th); return null; }
    const did = request.headers.get('x-did');
    if (dev && dev.did.startsWith('old-') && did) { this.devCompletar(dev, request, did); dev = this.q1('SELECT id,uid,did,estado,ua FROM devices WHERE uid=? AND did=?', s.uid, did) || dev; }
    /* el modelo, el SO y la versión del APK se refrescan apenas cambia el User-Agent (se actualizó la app): si esto solo pasara
       al loguearse, quien actualiza la app sin volver a loguearse (la sesión sigue valiendo) quedaría mostrando para siempre la
       versión vieja en Dispositivos. No se toca un equipo todavía «old-» (sesión de antes de esta función): ese sigue mostrando
       «Sesión anterior» hasta completarse de verdad con su identificador (devCompletar, arriba), no con solo el User-Agent. */
    /* El servicio de ubicación del APK pide con el mismo acceso pero con el User-Agent de Android a secas (sin el «YapurApp/» del WebView):
       si ese pisara al de la app, cada pedido lo cambiaría de ida y vuelta (una escritura en la base por pedido, para nada) y la versión
       del APK desaparecería de Dispositivos. Un User-Agent sin «YapurApp/» no pisa a uno que sí lo tiene. */
    const uaNow = (request.headers.get('user-agent') || '').slice(0, 300), esApk = x => /YapurApp\//.test(x || '');
    if (dev && !dev.did.startsWith('old-') && uaNow && uaNow !== dev.ua && !(esApk(dev.ua) && !esApk(uaNow))) { const info = uaInfo(uaNow); this.sql.exec('UPDATE devices SET label=?,ua=?,app=? WHERE id=?', info.label, uaNow, info.app, dev.id); }
    /* «visto por última vez» se anota cada 5 minutos como mucho (cada anotación son dos escrituras en la base y el plan gratis limita las escrituras por día) */
    if (Date.now() - s.last > SESION_VISTO_MS) {
      this.sql.exec('UPDATE sessions SET last=?,dev=? WHERE th=?', Date.now(), dev ? dev.id : s.dev, th);
      if (dev) this.sql.exec('UPDATE devices SET visto=?,ip=?,geo=? WHERE id=?', Date.now(), (request.headers.get('cf-connecting-ip') || '').slice(0, 60), geoOf(request), dev.id);
    }
    return { user: u, th, dev: dev ? dev.id : null };
  }
  async needAuth(request) { const a = await this.authOf(request); if (!a) throw httpErr(401, 'Tu sesión terminó. Entrá de nuevo.', 'unauthenticated'); return a; }
  async needVentas(request) { const a = await this.needAuth(request); if (a.user.role !== 'admin' && !effPerms(a.user).ventasOtra) throw httpErr(403, 'Tu usuario no puede facturar la otra actividad.', 'permission_denied'); return a; }
  async needAdmin(request) { const a = await this.needAuth(request); if (a.user.role !== 'admin') throw httpErr(403, 'Solo el administrador puede hacer esto.', 'permission_denied'); return a; }
  /* lista de equipos para el administrador: primero los que esperan aprobación, después los autorizados (el último uso arriba) y al final los bloqueados */
  dispView(a) {
    const orden = { pend: 0, ok: 1, bloq: 2 };
    const lista = this.q('SELECT d.*, (SELECT COUNT(*) FROM sessions s WHERE s.dev=d.id) ses FROM devices d').map(r => {
      const u = this.USERS.get(r.uid);
      return { id: r.id, uid: r.uid, usuario: u ? u.usuario : '?', nombre: u ? u.nombre : '(usuario eliminado)', role: u ? u.role : '', label: r.label || '', app: r.app || '', ip: r.ip || '', geo: r.geo || '', estado: r.estado, creado: r.creado, visto: r.visto, sesion: r.ses > 0, actual: r.id === a.dev, anterior: r.did.startsWith('old-'), cod: /^(old|ua)-/.test(r.did) ? '' : r.did.slice(0, 6).toUpperCase() };
    }).sort((x, y) => (orden[x.estado] - orden[y.estado]) || ((y.estado === 'pend' ? y.creado : y.visto) - (x.estado === 'pend' ? x.creado : x.visto)));
    return { requiere: this.reqAprob(), pend: lista.filter(x => x.estado === 'pend').length, lista };
  }
  /* ----- de qué PON sale cada caja NAP -----
     El técnico no ve las botellas de empalme ni todos los clientes, así que no puede deducir solo de qué PON es una caja (y le mostraba todas). El servidor sí lo sabe:
     lo deduce de la botella de la que cuelga (si lleva un solo PON vivo) o de los clientes que ya tiene (el PON de su nodo o de su IP), y lo deja anotado en la propia caja
     («pon»), que ven todos los que ven la caja. Lo que ya tiene PON no se toca (la oficina lo puede corregir). Corre una vez al desplegar, y después cada vez que se guarda un
     cliente en una caja que todavía no lo tiene o se cambia la red. */
  ponDeNodoTxt(t) { const m = /^PON[\s_-]*(\d{1,2})(?!\d)/i.exec(String(t || '').trim()); const n = m ? Number(m[1]) : 0; return n >= 1 && n <= 32 ? n : 0; }
  ponDeIpTxt(t) { for (const ip of String(t || '').split(/[\s,;/]+/)) { const m = /^10\.20\.4([1-8])\.\d{1,3}$/.exec(ip); if (m) return Number(m[1]); } return 0; }
  ponDeCliente(c) { return this.ponDeNodoTxt(c.nodo) || this.ponDeIpTxt(c.ip); }
  /* qué PON corresponde a las cajas que todavía no tienen (todas, o solo las de «solo»): [{id, doc, n}] */
  ponCajasCalcular(solo) {
    const items = new Map();
    for (const r of this.q('SELECT id,data FROM docs WHERE coll=?', 'red')) {
      let d; try { d = JSON.parse(r.data); } catch (e) { continue; }
      for (const [k, v] of Object.entries(isPlain(d.items) ? d.items : {})) if (isPlain(v)) items.set(k, { it: v, doc: r.id });
    }
    const falta = [...items].filter(([k, x]) => x.it.tipo === 'nap' && !(Number.isInteger(x.it.pon) && x.it.pon >= 1) && (!solo || solo.has(k)));
    if (!falta.length) return [];
    const ids = new Set(falta.map(([k]) => k)), cuenta = new Map();
    for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'clientes')) {
      let d; try { d = JSON.parse(r.data); } catch (e) { continue; }
      for (const c of Object.values(isPlain(d.items) ? d.items : {})) {
        if (!isPlain(c) || c.estado === 'baja' || typeof c.nap !== 'string' || !ids.has(c.nap)) continue;
        const n = this.ponDeCliente(c); if (!n) continue;
        const m = cuenta.get(c.nap) || {}; m[n] = (m[n] || 0) + 1; cuenta.set(c.nap, m);
      }
    }
    const out = [];
    for (const [id, x] of falta) {
      let n = 0, p = x.it, vueltas = 0;
      while (p && vueltas++ < 12) {
        if (Array.isArray(p.pons) && p.pons.length === 1) { n = Number(p.pons[0]) || 0; break; }
        p = p.padre && items.get(p.padre) ? items.get(p.padre).it : null;
      }
      if (!n && cuenta.has(id)) n = Number(Object.entries(cuenta.get(id)).sort((a, b) => b[1] - a[1])[0][0]);
      if (n >= 1 && n <= 32) out.push({ id, doc: x.doc, n });
    }
    return out;
  }
  ponCajasAplicar(lista) {
    const por = new Map(), envios = [];
    for (const x of lista) { if (!por.has(x.doc)) por.set(x.doc, []); por.get(x.doc).push(x); }
    this.tx(() => {
      for (const [doc, xs] of por) {
        const d = this.readDoc('red', doc); if (!d || !isPlain(d.items)) continue;
        const patch = {};
        for (const x of xs) { const it = d.items[x.id]; if (!isPlain(it) || it.tipo !== 'nap' || Number.isInteger(it.pon)) continue; it.pon = x.n; patch[x.id] = { pon: x.n }; }
        if (Object.keys(patch).length) { this.putDoc('red', doc, JSON.stringify(d)); this.SEQ++; envios.push({ doc, patch: { items: patch }, seq: this.SEQ }); }
      }
    });
    for (const e of envios) this.broadcastDoc('red', e.doc, 'merge', e.patch, e.seq);
    return envios.length;
  }
  ponCajasAprender(solo) { try { const l = this.ponCajasCalcular(solo); return l.length ? this.ponCajasAplicar(l) : 0; } catch (e) { console.error('PON de las cajas falló:', e && e.message); return 0; } }
  ponCajasRespaldo() {
    const r = this.q1("SELECT v FROM meta WHERE k='ponbf'");
    if (r && r.v === '1') return;
    this.ponCajasAprender(null);
    this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('ponbf','1')");
  }
  /* ----- avisos push ----- */
  pushLeer() { const r = this.q1("SELECT v FROM meta WHERE k='push'"); try { const m = r ? JSON.parse(r.v) : {}; return isPlain(m) ? m : {}; } catch (e) { return {}; } }
  pushGuardar(m) { this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('push',?)", JSON.stringify(m)); }
  /* la clave del servidor: se crea sola la primera vez que alguien activa los avisos y no se vuelve a cambiar (si cambiara, los celulares tendrían que activarlos de nuevo) */
  async pushClave() {
    let m = this.pushLeer();
    if (m.vapid && m.vapid.pub && m.vapid.jwk) return m;
    const par = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const vapid = { pub: B64U.enc(await crypto.subtle.exportKey('raw', par.publicKey)), jwk: await crypto.subtle.exportKey('jwk', par.privateKey) };
    m = this.pushLeer();
    if (m.vapid && m.vapid.pub) return m;   // otra consulta la creó mientras tanto
    m.vapid = vapid; if (!isPlain(m.subs)) m.subs = {};
    this.pushGuardar(m);
    return m;
  }
  async pushAlta(u, b) {
    if (!isPlain(b) || !isPlain(b.keys)) throw httpErr(400, 'La suscripción a los avisos no es válida.');
    const ep = String(b.endpoint || ''), p256 = String(b.keys.p256dh || ''), au = String(b.keys.auth || '');
    if (ep.length > 1000 || !pushHostOk(ep, String(this.env.PUSH_PRUEBA || '') === '1')) throw httpErr(400, 'Ese servicio de avisos no es válido.');
    let kp, ka; try { kp = B64U.dec(p256); ka = B64U.dec(au); } catch (e) { throw httpErr(400, 'La suscripción a los avisos no es válida.'); }
    if (kp.length !== 65 || kp[0] !== 4 || ka.length < 16 || ka.length > 32) throw httpErr(400, 'La suscripción a los avisos no es válida.');
    const m = await this.pushClave();
    const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ep)))].slice(0, 8).map(x => x.toString(16).padStart(2, '0')).join('');
    const f = this.pushLeer(); if (!isPlain(f.subs)) f.subs = {}; f.vapid = f.vapid || m.vapid;
    const mios = Object.entries(f.subs).filter(([k, x]) => x.u === u.id && k !== id).sort((x, y) => (x[1].ts || 0) - (y[1].ts || 0));
    while (mios.length >= 6) delete f.subs[mios.shift()[0]];   // como mucho 6 celulares por persona: se descarta el más viejo
    f.subs[id] = { u: u.id, ep, k: { p256dh: p256, auth: au }, ua: String(b.ua || '').slice(0, 120), ts: Date.now() };
    this.pushGuardar(f);
    return { ok: true, mios: Object.values(f.subs).filter(x => x.u === u.id).length };
  }
  pushBaja(u, b) {
    const ep = String(isPlain(b) ? b.endpoint || '' : ''), f = this.pushLeer();
    for (const [k, x] of Object.entries(isPlain(f.subs) ? f.subs : {})) if (x.u === u.id && x.ep === ep) delete f.subs[k];
    this.pushGuardar(f);
    return { ok: true };
  }
  /* manda un aviso a los celulares de quienes cumplen quien(usuario); un celular que ya no existe (404/410) se borra solo. Devuelve cuántos salieron y cuántos no */
  async pushEnviar(quien, msg) {
    const m = this.pushLeer();
    if (!m.vapid || !isPlain(m.subs)) return { ok: 0, mal: 0 };
    const texto = JSON.stringify({ t: String(msg.t || '').slice(0, 80), b: String(msg.b || '').slice(0, 200), u: String(msg.u || './'), g: String(msg.g || '').slice(0, 40) });
    let ok = 0, mal = 0; const muertos = [];
    for (const [id, x] of Object.entries(m.subs)) {
      const usr = this.USERS.get(x.u);
      if (!usr || !usr.activo || !quien(usr)) continue;
      try {
        const r = await pushPost(m.vapid, x, texto);
        if (r.status === 404 || r.status === 410) { muertos.push(id); mal++; }
        else if (r.status >= 200 && r.status < 300) ok++;
        else { mal++; console.error('Aviso push rechazado:', r.status); }
      } catch (e) { mal++; console.error('Aviso push falló:', e && e.message); }
    }
    if (muertos.length) { const f = this.pushLeer(); for (const id of muertos) if (f.subs) delete f.subs[id]; this.pushGuardar(f); }
    return { ok, mal };
  }
  redPunto(id) { const d = this.readDoc('red', 'puntos'), it = d && isPlain(d.items) ? d.items[id] : null; return isPlain(it) ? it : null; }
  /* quién recibe los avisos de la oficina: el administrador y quien edita clientes (menos el que hizo el cambio, que ya lo sabe) */
  pushOficina(actor) { return usr => usr.id !== (actor && actor.id) && (usr.role === 'admin' || !!effPerms(usr).editarClientes); }
  /* un aviso a la oficina: llega por el WebSocket a quien tiene la app abierta y por push al celular de todos los que activaron los avisos (sin esperar: el aviso nunca demora ni rompe el guardado) */
  avisarOficina(actor, msg) {
    try { this.avisosAnotar(actor && actor.id, msg, null); } catch (e) { console.error('Aviso para el APK falló:', e && e.message); }
    try { for (const s of this.conexiones()) { const usr = this.USERS.get(s.uid); if (usr && usr.activo && this.pushOficina(actor)(usr)) this.sse(s, 'aviso', msg); } } catch (e) { /* una pantalla cerrada no importa */ }
    (async () => { try { await this.pushEnviar(this.pushOficina(actor), msg); } catch (e) { console.error('Aviso push falló:', e && e.message); } })();
  }
  /* ----- avisos para el APK -----
     El navegador interno del APK no puede recibir avisos push (no trae PushManager) y no hay Firebase: por eso cada aviso a la oficina
     queda también anotado acá, en una lista corta (40 avisos, 24 horas), y el servicio de la app los pide cada tanto con el número del último que vio.
     «a» es quien hizo el cambio (no se avisa a sí mismo) y «p», si lo hay, el único destinatario (el aviso de prueba). */
  avisosLeer() { const r = this.q1("SELECT v FROM meta WHERE k='avisos'"); try { const m = r ? JSON.parse(r.v) : {}; return isPlain(m) ? m : {}; } catch (e) { return {}; } }
  avisosGuardar(m) { this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('avisos',?)", JSON.stringify(m)); }
  avisosAnotar(actorId, msg, para) {
    if (!isPlain(msg) || !msg.t) return;
    const ahora = Date.now(), m = this.avisosLeer(), n = (Number.isInteger(m.n) ? m.n : 0) + 1;
    const l = (Array.isArray(m.l) ? m.l : []).filter(x => x && ahora - x.t < AVISOS_TTL);
    l.push({ i: n, t: ahora, m: { t: String(msg.t).slice(0, 120), b: String(msg.b || '').slice(0, 400) }, a: actorId || null, p: para || null });
    while (l.length > AVISOS_MAX) l.shift();
    m.n = n; m.l = l; m.act = Math.max(Number(m.act) || 0, ahora);
    this.avisosGuardar(m);
    this.avAct = m.act;
  }
  /* alguien está trabajando en una instalación por etapas: durante un rato la app del celular pregunta más seguido */
  avisosMovimiento() {
    const ahora = Date.now();
    if (ahora - (this.avAct || 0) < 6e5) return;
    const m = this.avisosLeer(); m.act = ahora; this.avisosGuardar(m); this.avAct = ahora;
  }
  /* lo que pide el servicio del APK: los avisos nuevos para este usuario desde el último que vio («desde»; sin número es la primera vez: solo se entera de cuál es el último, para no
     llenar el celular con avisos viejos) y cuántos segundos esperar hasta la próxima consulta (30 con movimiento en las últimas 3 horas, 3 minutos si no) */
  avisosPendientes(u, desde) {
    if (!(u.role === 'admin' || !!effPerms(u).editarClientes)) return { ok: true, aplica: false, avisos: [], ultimo: 0, prox: 900 };
    const m = this.avisosLeer(), ult = Number.isInteger(m.n) ? m.n : 0, ahora = Date.now();
    const caliente = ahora - Math.max(Number(m.act) || 0, this.avAct || 0) < 108e5;
    const base = { ok: true, aplica: true, ultimo: ult, prox: caliente ? 30 : 180 };
    if (!Number.isInteger(desde) || desde < 0 || desde > ult) return Object.assign(base, { avisos: [] });
    const l = (Array.isArray(m.l) ? m.l : []).filter(x => x && x.i > desde && ahora - x.t < AVISOS_TTL && x.a !== u.id && (!x.p || x.p === u.id)).slice(-10);
    return Object.assign(base, { avisos: l.map(x => (x.p ? { id: x.i, t: x.m.t, b: x.m.b, f: 1 } : { id: x.i, t: x.m.t, b: x.m.b })) });   // «f»: el de prueba se muestra aunque la app esté a la vista
  }
  /* de una orden que se guarda, qué avisos corresponden: hoy, que el técnico dijo «la ONU está conectada» (falta levantarla) */
  avisosOrden(u, existing, data) {
    const out = [], its = isPlain(data && data.items) ? data.items : {}, old = existing && isPlain(existing.items) ? existing.items : {};
    for (const [id, nw] of Object.entries(its)) {
      const prev = old[id];
      if (isPlain(nw) && Object.keys(nw).some(k => /^etp/.test(k))) { try { this.avisosMovimiento(); } catch (e) { /* solo ajusta cada cuánto pregunta el celular */ } }
      if (!isPlain(nw) || !nw.etpOnu || (prev && prev.etpOnu)) continue;
      const cid = nw.clientId || (prev && prev.clientId), c = cid ? this.clienteDe(cid) : null;
      const nap = c && c.nap ? this.redPunto(c.nap) : null;
      out.push({ t: 'ONU conectada: falta levantarla', b: [c ? c.nombre : 'Cliente', c && c.equipo ? 'serie ' + c.equipo : '', c && c.nodo ? c.nodo : '', nap ? nap.nombre + (c.napPuerto ? ' puerto ' + c.napPuerto : '') : '', 'avisó ' + (u.nombre || 'el técnico')].filter(Boolean).join(' · '), u: './', g: 'onu-' + id });
    }
    return out;
  }
  adminsActivos() { return [...this.USERS.values()].filter(u => u.role === 'admin' && u.activo); }

  /* ----- freno a los intentos de entrada -----
     Se guarda en la base (no solo en memoria): Cloudflare apaga el objeto cuando pasa un rato sin pedidos,
     y si el freno se olvidara, alguien podría esperar y seguir probando claves. */
  clientIp(request) {
    const ip = request.headers.get('cf-connecting-ip') || '?';
    return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;   // en IPv6 cuenta la red completa (/64), no cada dirección
  }
  failGet(key) {
    let f = this.fails.get(key);
    if (!f) {
      const r = this.q1('SELECT n,until FROM fails WHERE k=?', key);
      f = r ? { n: r.n, until: r.until } : { n: 0, until: 0 };
      this.fails.set(key, f);
    }
    return f;
  }
  locked(key) { const f = this.failGet(key); return f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0; }
  addFail(key, max) {
    const f = this.failGet(key);
    if (f.until && f.until <= Date.now()) { f.n = 0; f.until = 0; }
    f.n++;
    if (f.n >= (max || 5)) f.until = Date.now() + 30e3 * Math.min(30, f.n - (max || 5) + 1);
    this.sql.exec('INSERT INTO fails(k,n,until,t) VALUES(?,?,?,?) ON CONFLICT(k) DO UPDATE SET n=excluded.n, until=excluded.until, t=excluded.t', key, f.n, f.until, Date.now());
  }
  clearFail(key) {
    const f = this.fails.get(key);
    if (f && f.n === 0) return;
    this.fails.delete(key);
    this.sql.exec('DELETE FROM fails WHERE k=?', key);
  }

  /* ----- documentos ----- */
  readDoc(coll, id) { const r = this.q1('SELECT data FROM docs WHERE coll=? AND id=?', coll, id); return r ? JSON.parse(r.data) : null; }
  putDoc(coll, id, s) {
    this.sql.exec('INSERT INTO docs(coll,id,data,upd) VALUES(?,?,?,?) ON CONFLICT(coll,id) DO UPDATE SET data=excluded.data, upd=excluded.upd', coll, id, s, Date.now());
  }
  viewData(u, p, coll, id, data, activacion) {   /* activacion: el cambio suelto que pasa a un cliente de «por instalar» a activo (ver sinEstadoDePago) */
    if (coll === 'pagos') return canReadPagos(u, p) ? data : null;
    if (coll === 'egresos') return canSeeEgresos(u, p) ? data : null;
    if (coll === 'ajustes') {
      if (id !== 'general') return u.role === 'admin' ? data : null;
      const d = Object.assign({}, data, { perfiles: this.perfilesView(), waActivo: this.waActivo(), arcaListo: this.arcaVer().listo, arcaProd: this.arcaCfg().amb === 'prod' });
      if (!p.precios && Array.isArray(d.servicios)) d.servicios = d.servicios.map(s => { const c = Object.assign({}, s); if (p.cobrarCampo) { const pv = this.precioServicio(c.id); if (pv != null) c.precio = pv; } else delete c.precio; delete c.hist; return c; });   /* quien cobra en la calle necesita el precio de lista para cobrar el servicio en la puerta */
      return d;
    }
    if (u.role === 'admin') return data;
    if (coll === 'red') return p.redSplitters ? data : this.redSinInternos(id, data);
    if (coll === 'planes') { if (!p.verPlan && !p.elegirPlan) return null; if (p.precios) return data; const c = Object.assign({}, data); delete c.precio; delete c.hist; return c; }
    /* lo que el servidor cambió en el cliente al cerrar una instalación (fecha de alta, «cobrar desde», servicios) es de facturación: lo ve la oficina, no el técnico */
    if (coll === 'ordenes') return p.cobrar || p.caja || p.editarClientes ? data : strip(data, ['auto']);
    if (coll === 'clientes') {
      const drop = [];
      if (!p.precios) drop.push('precio', 'hp', 'mesImp');   /* mesImp: el importe de cada mes de la deuda, puesto a mano por el administrador */
      /* el plan contratado (velocidad y nombre) tampoco lo ve quien no tiene el permiso: ni el plan actual ni los anteriores */
      if (!p.verPlan) drop.push('hp');
      if (!p.verPlan && !p.elegirPlan) drop.push('planId');
      if (!p.comodato) drop.push('comodato');
      if (!p.precios && !p.cobrar && !p.caja) drop.push('deudaAnt');
      if (!p.dni) drop.push('dni');
      drop.push('sinCargoMotivo');   /* el motivo («Casa de…») es del administrador: ni la oficina lo ve */
      /* los servicios adicionales (Multimedia, Multimedia Net…) son de facturación: el técnico no tiene que enterarse de cuáles tiene cada cliente */
      if (!(p.cobrar || p.caja || p.editarClientes || p.precios)) drop.push('extras');
      if (!p.telefono) drop.push('tel', 'tel2');
      let out = drop.length ? strip(data, drop) : data;
      if (!p.dni) out = dniCargado(data, out);   /* no ve el DNI, pero sí si ya está cargado (para no pedírselo de nuevo) */
      if (!p.verPlan && p.elegirPlan) out = this.planSoloDePorInstalar(out);
      return p.cobrar || p.caja || p.editarClientes ? out : this.sinEstadoDePago(out, activacion);
    }
    return data;
  }
  /* Calle y barrio de unas coordenadas. Se recuerda lo ya consultado (7 días), se espera 1 segundo entre consulta y consulta a Nominatim y cada usuario tiene un tope por hora.
     Si OpenStreetMap no contesta se devuelve {sin:true}: la app avisa y la dirección se escribe a mano. */
  async geoDireccion(u, lat, lng) {
    const p = effPerms(u);
    if (u.role !== 'admin' && !p.ubicacion && !p.editarClientes && !p.altaCampo && !p.red) throw httpErr(403, 'Tu usuario no puede cargar ubicaciones.', 'permission_denied');
    if (!isNum(lat) || !isNum(lng) || lat < -56 || lat > -21 || lng < -74 || lng > -53) throw httpErr(400, 'La ubicación no es válida (tiene que estar en Argentina).', 'bad_request');
    const g = this.geoMem || (this.geoMem = { cache: new Map(), uso: new Map(), ult: 0 });
    const key = lat.toFixed(4) + ',' + lng.toFixed(4), hit = g.cache.get(key);
    if (hit && Date.now() - hit.t < 7 * 864e5) return hit.r;
    const hora = Math.floor(Date.now() / 36e5), uso = g.uso.get(u.id);
    if (uso && uso.h === hora && uso.n >= 60) throw httpErr(429, 'Hiciste muchas consultas de direcciones seguidas. Esperá un rato o escribila a mano.', 'rate_limited');
    g.uso.set(u.id, uso && uso.h === hora ? { h: hora, n: uso.n + 1 } : { h: hora, n: 1 });
    if (g.uso.size > 200) g.uso.clear();
    const espera = g.ult + 1100 - Date.now();
    if (espera > 0) await new Promise(r => setTimeout(r, espera));
    g.ult = Date.now();
    const base = String(this.env.GEO_MOCK || '').trim() || GEO_BASE;
    let j = null;
    try {
      const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 6000);
      try {
        const r = await fetch(base + '/reverse?format=jsonv2&addressdetails=1&zoom=18&accept-language=es&lat=' + lat + '&lon=' + lng, { signal: ctl.signal, headers: { 'user-agent': GEO_UA, accept: 'application/json' } });
        if (r.ok) j = await r.json();
      } finally { clearTimeout(tm); }
    } catch (e) { j = null; }
    if (!isPlain(j)) return { sin: true };
    const a = isPlain(j.address) ? j.address : {}, txt = (...ks) => { for (const k of ks) if (typeof a[k] === 'string' && a[k].trim()) return a[k].replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 80); return ''; };
    const r = { calle: txt('road', 'pedestrian', 'footway', 'path', 'residential', 'cycleway', 'living_street'), numero: txt('house_number'), barrio: txt('neighbourhood', 'suburb', 'quarter', 'city_district', 'hamlet'), ciudad: txt('city', 'town', 'village', 'municipality') };
    const out = r.calle || r.barrio || r.ciudad ? r : { vacio: true };
    if (g.cache.size > 500) g.cache.clear();
    g.cache.set(key, { t: Date.now(), r: out });
    return out;
  }
  /* A quien no tiene «redSplitters» se le sacan los splitters y la OLT de lo que se le manda: el documento entero o el parche de una escritura.
     El parche de un punto que ya existe puede no traer el tipo (solo lo que cambió), así que en ese caso se mira el tipo en lo guardado. */
  redSinInternos(id, data) {
    if (!isPlain(data) || !isPlain(data.items)) return data;
    let guardado = null;
    const items = {};
    for (const k of Object.keys(data.items)) {
      const it = data.items[k];
      let tipo = isPlain(it) && typeof it.tipo === 'string' ? it.tipo : null;
      if (tipo === null && isPlain(it)) {
        if (guardado === null) { const d = this.readDoc('red', id); guardado = d && isPlain(d.items) ? d.items : {}; }
        const g = guardado[k];
        tipo = isPlain(g) && typeof g.tipo === 'string' ? g.tipo : null;
      }
      if (tipo !== null && RED_INTERNOS.includes(tipo)) continue;
      items[k] = it;
    }
    return Object.assign({}, data, { items });
  }
  /* quien puede elegir el plan de un abonado nuevo (el técnico) ve el plan solo de los clientes «por instalar»: el de los ya instalados sigue siendo de la oficina */
  planSoloDePorInstalar(data) {
    if (!isPlain(data) || !isPlain(data.items)) return data;
    const items = {};
    for (const id of Object.keys(data.items)) {
      const it = data.items[id];
      if (!isPlain(it) || it.estado === 'pendiente' || !('planId' in it)) { items[id] = it; continue; }
      const c = Object.assign({}, it); delete c.planId;
      items[id] = c;
    }
    return Object.assign({}, data, { items });
  }
  /* Quien no ve la facturación (el técnico) no tiene que enterarse de si un cliente está activo o suspendido por falta de pago:
     se le saca el estado «activo» o «suspendido» (queda «por instalar» y «baja», que usa para trabajar) y todo lo que delata un corte o una deuda.
     Al faltar el campo, lo que él guarda de vuelta no pisa el estado real. */
  sinEstadoDePago(data, activacion) {
    if (!isPlain(data) || !isPlain(data.items)) return data;
    const items = {};
    for (const id of Object.keys(data.items)) {
      const it = data.items[id];
      if (!isPlain(it)) { items[id] = it; continue; }
      const c = Object.assign({}, it);
      /* solo cuando el cliente pasa de «por instalar» a activo el estado va en null (en vez de faltar), para que la pantalla del técnico saque el «por instalar» que tenía; el resto de los cambios de estado no se le avisan */
      if (c.estado === 'activo' || c.estado === 'suspendido') { if (activacion && c.estado === 'activo') c.estado = null; else delete c.estado; }
      delete c.corteMora; delete c.reconectado; delete c.promesas; delete c.sinCargo; delete c.sinCargoMotivo;
      items[id] = c;
    }
    return Object.assign({}, data, { items });
  }
  /* no se puede borrar una caja o empalme que todavía tiene clientes conectados, ni un empalme del que sale otra caja */
  redInUse(existing, items) {
    const gone = Object.keys(items).filter(k => items[k] === null && existing && isPlain(existing.items) && isPlain(existing.items[k]));
    if (!gone.length) return null;
    const rows = this.q('SELECT data FROM docs WHERE coll=?', 'clientes');
    for (const id of gone) {
      const key = '"nap":' + JSON.stringify(id);
      let n = 0;   /* los clientes dados de baja ya no ocupan la caja */
      for (const r of rows) {
        if (!r.data.includes(key)) continue;
        const its = JSON.parse(r.data).items || {};
        for (const k of Object.keys(its)) if (isPlain(its[k]) && its[k].nap === id && its[k].estado !== 'baja') n++;
      }
      const nombre = String(existing.items[id].nombre || id);
      if (n) return 'No se puede eliminar «' + nombre + '»: tiene ' + n + (n === 1 ? ' cliente conectado' : ' clientes conectados') + '. Pasalos primero a otra caja.';
      const hijos = Object.keys(existing.items).filter(k => k !== id && items[k] !== null && isPlain(existing.items[k]) && existing.items[k].padre === id && !(isPlain(items[k]) && 'padre' in items[k] && items[k].padre !== id));
      if (hijos.length) return 'No se puede eliminar «' + nombre + '»: de ahí salen ' + hijos.length + (hijos.length === 1 ? ' punto de la red' : ' puntos de la red') + '. Cambiales primero de dónde salen.';
    }
    return null;
  }

  /* Las IP que están en uso: las de las fichas (menos las de los clientes dados de baja, que quedan libres) y todas las que ven los routers en su última lista
     (colas, secretos PPP y leases). Sirve para sugerirle al técnico la primera IP libre de una red sin que se pise con un cliente que todavía no tiene IP en su ficha. */
  ipsEnUso(selfId) {
    const set = new Set(), ip1 = t => { const m = String(t || '').trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/32)?$/); return m && m.slice(1).every(x => Number(x) <= 255) ? m.slice(1).map(Number).join('.') : ''; };
    const add = t => { for (const x of String(t || '').split(/[\s,;]+/)) { const v = ip1(x); if (v) set.add(v); } };
    for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'clientes')) {
      let its; try { its = JSON.parse(r.data).items || {}; } catch (e) { continue; }
      for (const [id, c] of Object.entries(its)) if (isPlain(c) && c.estado !== 'baja' && id !== selfId) add(c.ip);
    }
    let routers = 0;
    for (const r of this.q('SELECT id, run FROM routers')) {
      if (!r.run) continue;
      routers++;
      for (const ch of this.q('SELECT data FROM rsnap WHERE router=? AND run=?', r.id, r.run))
        for (const ln of ch.data.split('\n')) {
          if (!ln || ln[0] === '#') continue;
          const f = ln.split('\t');
          if (f[0] === 'Q') add(f[2]); else if (f[0] === 'P') add(f[4]); else if (f[0] === 'D') add(f[1]);
        }
    }
    return { set, routers };
  }
  /* ===== Al terminar una instalación =====
     El alta y el «cobrar desde» de un abonado nuevo se cargaban el día en que se daba de alta al cliente, no el día en que se terminaba la instalación: si pasaban días
     (o cambiaba el mes) el cliente figuraba debiendo el mes de la instalación y había que corregirlo a mano. Los técnicos no pueden tocar datos de facturación, así que lo hace
     el servidor al cerrar la orden, con reglas fijas, y de paso suma los servicios que el técnico anotó (Multimedia…) sin que vea precios ni lo que el cliente ya tiene. */
  clienteDocDe(cid) {
    for (const r of this.q('SELECT id, data FROM docs WHERE coll=?', 'clientes')) {
      if (!r.data.includes(cid)) continue;
      let d; try { d = JSON.parse(r.data); } catch (e) { continue; }
      if (d && isPlain(d.items) && isPlain(d.items[cid])) return { docId: r.id, d };
    }
    return null;
  }
  /* abonado nuevo: no tiene otra instalación terminada ni pagó ninguna mensualidad (un cliente que se muda o que ya paga no se toca) */
  abonadoNuevo(cid, ordId) {
    for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'ordenes')) {
      if (!r.data.includes(cid)) continue;
      let d; try { d = JSON.parse(r.data); } catch (e) { continue; }
      for (const [k, o] of Object.entries((d && d.items) || {})) if (k !== ordId && isPlain(o) && o.clientId === cid && o.tipo === 'instalacion' && o.estado === 'hecha') return false;
    }
    for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'pagos')) {
      if (!r.data.includes(cid)) continue;
      let d; try { d = JSON.parse(r.data); } catch (e) { continue; }
      for (const p of Object.values((d && d.items) || {})) if (isPlain(p) && p.c === cid && p.concepto === 'mensualidad' && !p.anulado) return false;
    }
    return true;
  }
  serviciosLista() { const a = this.readDoc('ajustes', 'general'); return a && Array.isArray(a.servicios) ? a.servicios.filter(x => isPlain(x) && typeof x.id === 'string' && x.activo !== false) : SERVICIOS_DEF; }
  serviciosIds() { return this.serviciosLista().map(x => x.id); }
  /* lo que vale hoy un servicio adicional (con su historial de precios si lo tiene); null si no existe o está desactivado */
  precioServicio(id) {
    const sv = this.serviciosLista().find(x => x.id === id);
    if (!sv) return null;
    const per = arTime(Date.now()).fecha.slice(0, 7), h = Array.isArray(sv.hist) && sv.hist.length ? sv.hist : null;
    if (!h) return Number(sv.precio) || 0;
    let v = null;
    for (const e of h) if (isPlain(e) && e.d <= per) v = e.p;
    return Number(v !== null ? v : h[0].p) || 0;
  }
  /* quién cerró la orden (hecha o cancelada): lo anota el servidor con el usuario que la cerró, no se puede cargar desde afuera. Sirve para avisarle al equipo
     «la oficina ya fue» y para que la orden diga por quién fue cerrada. Al reabrirla se borra. Se llama dentro de la transacción, antes de guardar. */
  cierreAutor(u, existing, data) {
    if (!isPlain(data.items)) return;
    const prevItems = existing && isPlain(existing.items) ? existing.items : {};
    for (const id of Object.keys(data.items)) {
      const nw = data.items[id];
      if (!isPlain(nw)) continue;
      const prev = isPlain(prevItems[id]) ? prevItems[id] : {};
      delete nw.cerroPor; delete nw.cerroPorId;
      const ord = Object.assign({}, prev, nw), cerrada = ord.estado === 'hecha' || ord.estado === 'cancelada';
      if (cerrada && prev.estado !== ord.estado) { nw.cerroPor = String(u.nombre || u.usuario || '').slice(0, 60); nw.cerroPorId = u.id; }
      else if (!cerrada && (prev.cerroPorId || prev.cerroPor)) { nw.cerroPor = null; nw.cerroPorId = null; }
    }
  }
  /* se llama dentro de la transacción, antes de guardar la orden: devuelve los cambios de clientes para avisarle a las pantallas abiertas */
  cierreInstalacion(existing, data) {
    const prevItems = existing && isPlain(existing.items) ? existing.items : {}, extra = [];
    if (!isPlain(data.items)) return extra;
    for (const id of Object.keys(data.items)) {
      const nw = data.items[id];
      if (!isPlain(nw)) continue;
      const prev = isPlain(prevItems[id]) ? prevItems[id] : {};
      if (prev.auto) nw.auto = prev.auto; else delete nw.auto;   /* lo que anota el servidor no se carga ni se pisa desde afuera */
      if (Array.isArray(nw.extrasPedidos)) { nw.extrasPedidos = [...new Set(nw.extrasPedidos.filter(x => typeof x === 'string' && /^[a-z0-9_]{1,30}$/.test(x)))].slice(0, 6); if (!nw.extrasPedidos.length) delete nw.extrasPedidos; }
      else delete nw.extrasPedidos;
      const ord = Object.assign({}, prev, nw);
      if (ord.tipo !== 'instalacion' || ord.estado !== 'hecha' || prev.estado === 'hecha') continue;
      const cid = String(ord.clientId || ''), ped = Array.isArray(ord.extrasPedidos) ? ord.extrasPedidos : [];
      const hit = ID_RE.test(cid) ? this.clienteDocDe(cid) : null, c = hit && hit.d.items[cid];
      if (!c) continue;
      /* el cliente se dio de alta junto con la orden (hasta 3 días antes): si es mucho más viejo, es un cliente que ya existía y no se le cambia la facturación */
      const cre = String(ord.creado || '').slice(0, 10), cc = isNum(c.creado) ? arTime(c.creado).fecha : String(c.alta || '').slice(0, 10);
      const porInstalar = c.estado === 'pendiente';   /* un abonado «por instalar» se activa al cerrar su instalación, sea cual sea la antigüedad de la ficha: el técnico no puede cambiar el estado y la oficina no tiene que acordarse */
      const nuevo = (c.estado === 'activo' || porInstalar) && !c.sinCargo && /^\d{4}-\d{2}-\d{2}$/.test(cre) && (porInstalar || !cc || cc >= sumaDiaStr(cre, -3)) && this.abonadoNuevo(cid, id);
      if (!nuevo) { if (ped.length) nw.auto = { sinAplicar: ped }; continue; }
      const hoy = arTime(Date.now()).fecha, sig = sumaMes(hoy.slice(0, 7), 1), patch = {};
      if (c.alta !== hoy) patch.alta = hoy;
      if (porInstalar) {
        patch.estado = 'activo'; patch.corteMora = null;
        const hh = Array.isArray(c.hist) ? c.hist : [];
        patch.hist = hh.concat([{ f: hoy, t: 'activacion' }]).slice(-80);
      }
      const dv = typeof c.desde === 'string' && /^\d{4}-\d{2}$/.test(c.desde) && c.desde > sig ? c.desde : sig;   /* nunca antes del mes siguiente a la instalación; si ya estaba más adelante, se respeta */
      if (c.desde !== dv) patch.desde = dv;
      const srv = this.serviciosIds(), ok = ped.filter(x => srv.includes(x)), act = Array.isArray(c.extras) ? c.extras : [], nuevos = ok.filter(x => !act.includes(x));
      if (nuevos.length) patch.extras = act.concat(nuevos);
      const sinAplicar = ped.filter(x => !ok.includes(x));
      if (Object.keys(patch).length || ped.length) nw.auto = Object.assign({ alta: hoy, desde: dv }, porInstalar ? { activado: true } : {}, ok.length ? { extras: ok } : {}, sinAplicar.length ? { sinAplicar } : {});
      if (Object.keys(patch).length) {
        patch.mod = Date.now();
        Object.assign(c, patch);
        this.putDoc('clientes', hit.docId, JSON.stringify(hit.d));
        this.SEQ++;
        extra.push({ docId: hit.docId, patch: { items: { [cid]: patch } }, seq: this.SEQ, activacion: porInstalar });
      }
    }
    return extra;
  }
  writeDoc(u, coll, id, op, data) {
    if (!COLS.has(coll) || !ID_RE.test(id)) throw httpErr(400, 'Ruta inválida.');
    if (!isPlain(data)) throw httpErr(400, 'Datos inválidos.');
    const p = effPerms(u);
    if (op === 'set' && (coll === 'clientes' || coll === 'pagos' || coll === 'ordenes' || coll === 'red' || coll === 'egresos')) throw httpErr(400, 'Los lotes de clientes, pagos, órdenes y red solo se modifican de a un registro.', 'invalid_argument');
    const bad = canWrite(u, p, coll, op);
    if (bad) throw httpErr(403, bad, 'permission_denied');
    if (coll === 'ajustes' && id !== 'general') throw httpErr(400, 'Ruta inválida.');
    let out, waKeys = [], extra = [], avisos = [];
    if (coll === 'clientes' && isPlain(data.items)) for (const it of Object.values(data.items)) if (isPlain(it)) delete it.dniOk;
    this.tx(() => {
      const existing = this.readDoc(coll, id);
      if (coll === 'ajustes') {
        data = Object.assign({}, data); delete data.perfiles; delete data.waActivo; delete data.arcaListo; delete data.arcaProd;
        /* una pantalla desactualizada que guarda otros ajustes no tiene que borrar los precios fijos */
        if (op === 'set' && existing) for (const k of Object.values(PRECIO_KEYS)) if (!(k in data) && k in existing) data[k] = existing[k];
      }
      const why = guard(u, p, coll, existing, data, this);
      if (why) throw httpErr(403, why, 'permission_denied');
      if (coll === 'red') { const inUse = this.redInUse(existing, data.items); if (inUse) throw httpErr(409, inUse, 'failed_precondition'); }
      if (coll === 'ordenes') this.cierreAutor(u, existing, data);
      if (coll === 'ordenes') extra = this.cierreInstalacion(existing, data);   /* instalación terminada: alta, «cobrar desde» y servicios que anotó el técnico */
      if (coll === 'ordenes') avisos = this.avisosOrden(u, existing, data);
      /* cobro de quien cobra en la calle: el recibo le llega al cliente por WhatsApp (queda «pendiente» hasta que se envíe) */
      if (coll === 'pagos' && u.role !== 'admin' && !p.cobrar && p.cobrarCampo && this.waActivo()) {
        waKeys = Object.keys(data.items).filter(k => isPlain(data.items[k]) && !(existing && isPlain(existing.items) && k in existing.items));
        for (const k of waKeys) data.items[k].wa = { e: 'pendiente', ts: Date.now(), tel: null, err: null, id: null, n: 0 };
      }
      const next = op === 'set' || !existing ? data : deepMerge(existing, data);
      const s = JSON.stringify(next);
      /* la base de Cloudflare admite hasta 2 MB por fila: se mide en bytes, no en letras */
      if (s.length > 6e5 && bytesOf(s) > 1.9e6) throw httpErr(413, 'El documento es demasiado grande.', 'quota_exceeded');
      this.putDoc(coll, id, s);
      if (coll === 'clientes') this.recoDetectar(existing, next, data, u);
      if (coll === 'pagos') {   /* la foto del comprobante queda atada a este cobro: no se puede usar en otro */
        for (const k of Object.keys(data.items)) {
          const it = data.items[k];
          if (isPlain(it) && typeof it.comp === 'string' && COMP_ID_RE.test(it.comp)) this.sql.exec('UPDATE comprobantes SET pago=? WHERE id=? AND pago IS NULL', id + '/' + k, it.comp);
        }
      }
      this.SEQ++;
      out = { seq: this.SEQ, next, patch: data };
    });
    const sendOp = coll === 'ajustes' ? 'set' : op;
    const payload = coll === 'ajustes' ? out.next : out.patch;
    for (const e of extra) this.broadcastDoc('clientes', e.docId, 'merge', e.patch, e.seq, e.activacion);
    this.broadcastDoc(coll, id, sendOp, payload, out.seq);
    if (coll === 'clientes' && isPlain(out.next) && isPlain(out.next.items)) {   /* una caja que todavía no tiene PON lo aprende del cliente que se acaba de guardar en ella */
      const naps = new Set();
      for (const k of Object.keys(data.items || {})) { const c = out.next.items[k]; if (isPlain(c) && typeof c.nap === 'string' && c.nap) naps.add(c.nap); }
      if (naps.size) this.ponCajasAprender(naps);
    } else if (coll === 'red') this.ponCajasAprender(null);
    if (waKeys.length) this.waAvisar(id, waKeys);
    for (const av of avisos) this.avisarOficina(u, av);
    this.snapshotSoon();
    return { ok: true, seq: out.seq, op: sendOp, data: this.viewData(u, p, coll, id, payload) };
  }
  /* Borrar un plan: solo el administrador, y solo si ningún cliente lo usa ni lo usó (ni siquiera dados de baja ni en el historial de
     precios): borrarlo cambiaría a qué plan y precio figuran esos meses. Para dejar de ofrecerlo alcanza con desactivarlo. */
  planEnUso(id) {
    const key = JSON.stringify(id);
    let act = 0, baja = 0, hist = 0;
    for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'clientes')) {
      if (!r.data.includes(key)) continue;
      const its = JSON.parse(r.data).items || {};
      for (const k of Object.keys(its)) {
        const c = its[k];
        if (!isPlain(c)) continue;
        if (c.planId === id) { if (c.estado === 'baja') baja++; else act++; }
        else if (Array.isArray(c.hp) && c.hp.some(e => isPlain(e) && e.planId === id)) hist++;
      }
    }
    return { act, baja, hist };
  }
  deleteDoc(u, coll, id) {
    if (coll !== 'planes' || !ID_RE.test(id)) throw httpErr(400, 'Solo se pueden borrar planes.', 'invalid_argument');
    if (u.role !== 'admin') throw httpErr(403, 'Solo el administrador puede borrar planes.', 'permission_denied');
    let seq;
    this.tx(() => {
      const plan = this.readDoc('planes', id);
      if (!plan) throw httpErr(404, 'Ese plan no existe.', 'not_found');
      const n = this.planEnUso(id), partes = [];
      if (n.act) partes.push(n.act + (n.act === 1 ? ' cliente' : ' clientes'));
      if (n.baja) partes.push(n.baja + (n.baja === 1 ? ' cliente dado de baja' : ' clientes dados de baja'));
      if (n.hist) partes.push('el historial de precios de ' + n.hist + (n.hist === 1 ? ' cliente' : ' clientes'));
      if (partes.length) throw httpErr(409, 'No se puede eliminar «' + String(plan.nombre || id) + '»: figura en ' + partes.join(', ') + '. Desactivalo para que no se ofrezca más.', 'failed_precondition');
      this.sql.exec('DELETE FROM docs WHERE coll=? AND id=?', 'planes', id);
      this.SEQ++;
      seq = this.SEQ;
    });
    this.broadcastDoc('planes', id, 'delete', {}, seq);
    this.snapshotSoon();
    return { ok: true, seq, op: 'delete', data: {} };
  }
  /* Todo lo que puede ver esta persona, ya armado como texto JSON. Lo que no hay que filtrar (por ejemplo los pagos, que son lo más grande)
     se copia tal cual desde la base, sin abrirlo: así no se agota la memoria cuando haya años de cobros. */
  syncJSON(u) {
    const p = effPerms(u), cols = [];
    for (const coll of COLS) {
      if (coll === 'pagos' && !canReadPagos(u, p)) continue;
      if (coll === 'egresos' && !canSeeEgresos(u, p)) continue;
      const arr = [];
      let hasGeneral = false;
      for (const r of this.q('SELECT id,data FROM docs WHERE coll=? ORDER BY id', coll)) {
        if (coll === 'ajustes' && r.id !== 'general' && u.role !== 'admin') continue;
        if (coll === 'ajustes' && r.id === 'general') hasGeneral = true;
        if (coll === 'pagos' || (u.role === 'admin' && coll !== 'ajustes' && coll !== 'egresos')) { arr.push('{"id":' + JSON.stringify(r.id) + ',"data":' + r.data + '}'); continue; }
        const v = this.viewData(u, p, coll, r.id, JSON.parse(r.data));
        if (v != null) arr.push(JSON.stringify({ id: r.id, data: v }));
      }
      if (coll === 'ajustes' && !hasGeneral) arr.push(JSON.stringify({ id: 'general', data: this.viewData(u, p, 'ajustes', 'general', {}) }));
      cols.push(JSON.stringify(coll) + ':[' + arr.join(',') + ']');
    }
    return '{"seq":' + this.SEQ + ',"cols":{' + cols.join(',') + '}}';
  }

  /* precios fijos de instalación y reinstalación (Ajustes; si falta alguno rige el de siempre) */
  preciosFijos() {
    const a = this.readDoc('ajustes', 'general') || {};
    const out = {};
    for (const k of Object.keys(PRECIO_KEYS)) { const v = Number(a[PRECIO_KEYS[k]]); out[k] = isFinite(v) && v > 0 ? Math.round(v) : PRECIO_DEF[k]; }
    return out;
  }
  /* el cliente tal como está guardado (los clientes viven repartidos en varios documentos) */
  clienteDe(cid) {
    const key = JSON.stringify(cid);
    for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'clientes')) {
      if (!r.data.includes(key)) continue;
      const it = (JSON.parse(r.data).items || {})[cid];
      if (isPlain(it)) return it;
    }
    return null;
  }
  /* la fecha en que se le cobró la instalación a este cliente (sin contar los recibos anulados), o '' si todavía no se le cobró */
  instalacionCobrada(cid) {
    const key = JSON.stringify(cid);
    for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'pagos')) {
      if (!r.data.includes(key) || !r.data.includes('"instalacion"')) continue;
      const its = JSON.parse(r.data).items || {};
      for (const k of Object.keys(its)) { const it = its[k]; if (isPlain(it) && it.c === cid && it.concepto === 'instalacion' && !it.anulado) return typeof it.fecha === 'string' && it.fecha ? it.fecha : 'si'; }
    }
    return '';
  }
  /* los cobros que registró esta persona en los últimos días (quien cobra en la calle no lee la caja entera) */
  /* ----- foto del comprobante de una transferencia (la sube quien cobra en la calle) ----- */
  comprobanteLibre(id, uid) {
    const r = this.q1('SELECT uid,pago FROM comprobantes WHERE id=?', id);
    return !!r && r.uid === uid && !r.pago;
  }
  comprobanteGuardar(u, body) {
    const p = effPerms(u);
    if (u.role !== 'admin' && !p.cobrar && !p.cobrarCampo) throw httpErr(403, 'Tu usuario no puede registrar pagos.', 'permission_denied');
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(body.img || ''));
    if (!m) throw httpErr(400, 'La foto no es válida: tiene que ser una imagen JPEG.');
    let bin;
    try { bin = Uint8Array.from(atob(m[1]), ch => ch.charCodeAt(0)); } catch (e) { throw httpErr(400, 'La foto no es válida.'); }
    if (bin.length > COMP_MAX) throw httpErr(413, 'La foto es demasiado grande.', 'quota_exceeded');
    if (bin.length < 1000 || bin[0] !== 0xFF || bin[1] !== 0xD8 || bin[2] !== 0xFF) throw httpErr(400, 'La foto no es válida: tiene que ser una imagen JPEG.');
    this.sql.exec('DELETE FROM comprobantes WHERE pago IS NULL AND ts<?', Date.now() - 2 * 864e5);   /* las que no se usaron en 2 días */
    if (this.q1('SELECT COUNT(*) n FROM comprobantes WHERE uid=? AND pago IS NULL', u.id).n >= 20) throw httpErr(429, 'Tenés demasiadas fotos sin usar. Terminá primero los cobros que tenés en curso.', 'resource_exhausted');
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    this.sql.exec('INSERT INTO comprobantes(id,uid,ts,data) VALUES(?,?,?,?)', id, u.id, Date.now(), bin);
    return { id };
  }
  comprobanteLeer(u, id) {
    const r = this.q1('SELECT uid,data FROM comprobantes WHERE id=?', id);
    if (!r) throw httpErr(404, 'No se encontró el comprobante.');
    if (r.uid !== u.id && !canReadPagos(u, effPerms(u))) throw httpErr(403, 'Tu usuario no puede ver este comprobante.', 'permission_denied');
    return new Response(r.data, { status: 200, headers: Object.assign({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }, CORS) });
  }

  misCobros(u, dias) {
    const hoy = ymd(), desde = ymd(Date.now() - (dias - 1) * 864e5), docs = [];
    for (const y of new Set([desde.slice(0, 4), hoy.slice(0, 4)])) {
      for (const r of this.q('SELECT id,data FROM docs WHERE coll=? AND id LIKE ? ORDER BY id', 'pagos', y + '-%')) {
        const its = JSON.parse(r.data).items || {}, mine = {};
        for (const k of Object.keys(its)) { const it = its[k]; if (isPlain(it) && it.por === u.id && it.fecha >= desde && it.fecha <= hoy) mine[k] = it; }
        if (Object.keys(mine).length) docs.push({ id: r.id, data: { items: mine } });
      }
    }
    return { docs, desde, hoy };
  }

  /* ===== recibo por WhatsApp (WhatsApp Business de Meta) =====
     Solo anda si en Cloudflare están cargados los secretos WA_TOKEN y WA_PHONE_ID. Cuando un técnico cobra en la calle, el servidor le manda al
     cliente un mensaje con la plantilla aprobada por WhatsApp (WA_TEMPLATE, por defecto «recibo_cobro», en WA_LANG, por defecto es_AR).
     El resultado queda en el propio cobro (campo «wa»): pendiente, enviado, error o sin_tel. Ninguna clave sale del servidor. */
  waConfig() {
    const e = this.env, token = String(e.WA_TOKEN || '').trim(), phone = String(e.WA_PHONE_ID || '').trim();
    if (!token || !/^\d{5,25}$/.test(phone)) return null;
    const rm = Number(e.WA_RETRY_MS);
    return {
      token, phone, tpl: String(e.WA_TEMPLATE || 'recibo_cobro').trim(), lang: String(e.WA_LANG || 'es_AR').trim(),
      base: String(e.WA_API || 'https://graph.facebook.com').replace(/\/+$/, '') + '/' + String(e.WA_VER || 'v23.0').trim(),
      retryMs: e.WA_RETRY_MS !== undefined && e.WA_RETRY_MS !== '' && isFinite(rm) && rm >= 0 ? rm : 2000
    };
  }
  waActivo() { return !!this.waConfig() && (this.readDoc('ajustes', 'general') || {}).waAuto !== false; }
  /* un mensaje con la plantilla; devuelve { ok, id } o { ok:false, temp (vale reintentar), error } */
  async waLlamar(cfg, to, vars) {
    const body = { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template',
      template: { name: cfg.tpl, language: { code: cfg.lang }, components: [{ type: 'body', parameters: vars.map(v => ({ type: 'text', text: v })) }] } };
    let res;
    try {
      res = await fetch(cfg.base + '/' + cfg.phone + '/messages', { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    } catch (e) { return { ok: false, temp: true, error: 'No se pudo conectar con WhatsApp.' }; }
    let j = null;
    try { j = await res.json(); } catch (e) { /* sin cuerpo */ }
    if (res.ok && j && Array.isArray(j.messages) && j.messages[0] && j.messages[0].id) return { ok: true, id: String(j.messages[0].id).slice(0, 120) };
    const er = j && isPlain(j.error) ? j.error : {}, det = isPlain(er.error_data) && er.error_data.details ? ' ' + er.error_data.details : '';
    const txt = (String(er.message || 'Respuesta ' + res.status) + det).split(cfg.token).join('***').replace(/\s+/g, ' ').slice(0, 220);
    return { ok: false, temp: res.status === 429 || res.status >= 500, error: '(' + (er.code || res.status) + ') ' + txt };
  }
  /* tope diario de avisos: por número y en total */
  waCupo(to, manual) {
    const k = 'wa:' + ymd(), r = this.q1('SELECT v FROM meta WHERE k=?', k);
    let d = null;
    try { d = r ? JSON.parse(r.v) : null; } catch (e) { d = null; }
    if (!isPlain(d) || !isPlain(d.n)) d = { t: 0, n: {} };
    if (d.t >= WA_MAX_DIA || (!manual && (d.n[to] || 0) >= WA_MAX_NUM_DIA)) return false;
    d.t++; d.n[to] = (d.n[to] || 0) + 1;
    this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', k, JSON.stringify(d));
    this.sql.exec('DELETE FROM meta WHERE k LIKE ? AND k<>?', 'wa:%', k);   // solo queda el contador de hoy
    return true;
  }
  /* ===== Factura electrónica ARCA =====
     YAPUR es responsable inscripto: Factura B (consumidor final) o A (a otro inscripto), con el IVA discriminado, y notas de crédito para deshacerlas.
     Los datos del emisor (razón social, CUIT, domicilio, Ingresos Brutos) son los mismos que ya figuran en los recibos (Ajustes → Recibo).
     La clave privada y el certificado quedan en la base del servidor (tabla meta), nunca salen en una respuesta ni se copian al respaldo. */
  arcaCfg() { const r = this.q1("SELECT v FROM meta WHERE k='arca'"); try { return r ? JSON.parse(r.v) : {}; } catch (e) { return {}; } }
  arcaGuardar(c) {
    this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('arca',?)", JSON.stringify(c));
    /* las pantallas abiertas se enteran de que ya se puede (o no) facturar */
    this.SEQ++;
    this.broadcastDoc('ajustes', 'general', 'set', this.readDoc('ajustes', 'general') || {}, this.SEQ);
  }
  arcaEmisor() {
    const a = this.readDoc('ajustes', 'general') || {}, r = isPlain(a.recibo) ? a.recibo : {};
    return { razon: String(r.razon || '').trim(), cuit: String(r.cuit || '').replace(/\D/g, ''), iibb: String(r.iibb || '').trim(), dom: String(r.dom || '').trim(), inicio: String(r.inicio || '').trim() };
  }
  arcaVer() {
    const c = this.arcaCfg(), em = this.arcaEmisor();
    return { emisor: em, pv: c.pv || null, pv2: c.pv2 || null, amb: c.amb || 'homo', tieneClave: !!c.priv, tieneCert: !!c.cert, certHasta: c.certHasta || null, csr: c.csr || null, listo: !!(c.priv && c.cert && c.pv && em.cuit.length === 11), mock: !!this.env.ARCA_MOCK };
  }
  arcaConfig(b) {
    const c = this.arcaCfg();
    const sinPv = b.pv == null || b.pv === '' || b.pv === 0, pv = sinPv ? (c.pv || null) : Number(b.pv), amb = b.amb === 'prod' ? 'prod' : 'homo';
    if (!sinPv && (!Number.isInteger(pv) || pv < 1 || pv > 99999)) throw httpErr(400, 'El punto de venta tiene que ser un número (el que creaste en ARCA para web services).');
    if (amb !== (c.amb || 'homo')) this.sql.exec("DELETE FROM meta WHERE k LIKE 'arca_tk:%'");
    c.pv = pv; c.amb = amb;
    if (b.pv2 !== undefined) {
      if (b.pv2 === null || b.pv2 === '' || b.pv2 === 0) delete c.pv2;
      else { const v2 = Number(b.pv2); if (!Number.isInteger(v2) || v2 < 1 || v2 > 99999) throw httpErr(400, 'El punto de venta de la otra actividad tiene que ser un número.'); c.pv2 = v2; }
    }
    this.arcaGuardar(c);
    return this.arcaVer();
  }
  async arcaClave(b) {
    const em = this.arcaEmisor(), c = this.arcaCfg();
    if (em.cuit.length !== 11) throw httpErr(400, 'Primero cargá el CUIT en Ajustes → Recibo (11 números).');
    if (c.priv && !b.reemplazar) throw httpErr(409, 'Ya hay una clave creada. Si la cambiás, el certificado actual deja de servir y tenés que pedir uno nuevo en ARCA.');
    const k = await ARCA.crearClave(em.cuit, em.razon || 'YAPUR', 'yapur' + (c.amb === 'prod' ? 'prod' : 'homo'));
    c.priv = k.priv; c.pub = k.pub; c.csr = k.csr; delete c.cert; delete c.certHasta;
    this.sql.exec("DELETE FROM meta WHERE k LIKE 'arca_tk:%'");
    this.arcaGuardar(c);
    return this.arcaVer();
  }
  arcaCert(b) {
    const c = this.arcaCfg();
    if (!c.priv) throw httpErr(400, 'Primero tenés que generar el pedido de certificado.');
    const pem = String(b.pem || '').trim();
    if (pem.length > 20000) throw httpErr(400, 'El certificado es demasiado largo.');
    let ci; try { ci = ARCA.leerCert(pem); } catch (e) { throw httpErr(400, e.message); }
    if (btoa(String.fromCharCode(...ci.spki)) !== c.pub) throw httpErr(400, 'Este certificado no corresponde al pedido que generó esta aplicación. Usá el que ARCA te devolvió para ese pedido (o generá un pedido nuevo).');
    c.cert = pem; c.certHasta = ci.hasta;
    this.sql.exec("DELETE FROM meta WHERE k LIKE 'arca_tk:%'");
    this.arcaGuardar(c);
    return this.arcaVer();
  }
  arcaUrls(c) { return ARCA.urlsDe(c.amb, String(this.env.ARCA_MOCK || '').trim()); }
  /* permiso de acceso de ARCA (vale 12 h): se guarda y se reutiliza; ARCA no deja pedir otro mientras éste sirva */
  async arcaTicket(c, servicio) {
    const srv = servicio || 'wsfe', k = 'arca_tk:' + (srv === 'wsfe' ? '' : srv + ':') + (c.amb || 'homo'), r = this.q1('SELECT v FROM meta WHERE k=?', k);
    if (r) { try { const t = JSON.parse(r.v); if (t.vence > Date.now() + 10 * 60e3) return t; } catch (e) { /* se pide de nuevo */ } }
    if (!c.priv || !c.cert) throw httpErr(400, 'Falta cargar el certificado de ARCA en Ajustes.');
    const t = await ARCA.loginWsaa(this.arcaUrls(c), c.priv, ARCA.leerCert(c.cert), srv);
    this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', k, JSON.stringify(t));
    return t;
  }
  /* El nombre completo y el domicilio de una persona a partir de su DNI (o CUIT/CUIL), del padrón de ARCA. Es para cargar clientes: solo la oficina y el administrador, con tope de consultas,
     y de ARCA se toma únicamente el nombre y el domicilio fiscal (nada de situación impositiva). El domicilio es una sugerencia: la ficha lo deja corregir. */
  async padronBuscar(u, doc) {
    if (u.role !== 'admin' && !effPerms(u).editarClientes && !effPerms(u).ventasOtra) throw httpErr(403, 'No tenés permiso.', 'permission_denied');   /* quien factura la otra actividad también busca el nombre por DNI o CUIT */
    const ahora = Date.now(), usos = ((this.padronUsos = this.padronUsos || new Map()).get(u.id) || []).filter(x => x > ahora - 10 * 60e3);
    if (usos.length >= 40) throw httpErr(429, 'Hiciste muchas búsquedas seguidas. Esperá unos minutos.');
    const d = String(doc || '').replace(/\D/g, ''), esCuit = d.length === 11;
    if (!esCuit && !(d.length === 7 || d.length === 8)) throw httpErr(400, 'Escribí un DNI de 7 u 8 números, o un CUIT/CUIL de 11.');
    if (esCuit && !ARCA.cuitValido(d)) throw httpErr(400, 'El dígito verificador del CUIT/CUIL no coincide: revisá los números.');
    const c = this.arcaCfg(), em = this.arcaEmisor();
    if (!c.priv || !c.cert || em.cuit.length !== 11) throw httpErr(400, 'Para buscar el nombre por DNI falta cargar el certificado de ARCA en Ajustes (el mismo de la factura electrónica).');
    usos.push(ahora); this.padronUsos.set(u.id, usos);
    const amb = c.amb || 'homo', cand = esCuit ? [{ cuil: d }] : ARCA.cuilesDeDni(d);
    let t;
    try { t = await this.arcaTicket(c, ARCA.SERVICIO_PADRON); }
    catch (e) {
      if (e && e.status) throw e;
      if (/no autorizado|notAuthorized|no posee autorizaci/i.test((e && e.message) || '')) throw httpErr(409, 'ARCA todavía no autorizó a YAPUR.NET a consultar el padrón: en ARCA, Administrador de Relaciones, hay que agregar el servicio «ws_sr_constancia_inscripcion» para el certificado.', 'padron_sin_permiso');
      throw httpErr(502, (e && e.message) || 'No se pudo consultar a ARCA.');
    }
    const personas = [];
    try {
      for (const x of cand) {
        const r = await ARCA.consultarPadron(this.arcaUrls(c), t, em.cuit, x.cuil);
        if (r) personas.push({ doc: x.cuil.replace(/^(\d{2})(\d{8})(\d)$/, '$1-$2-$3'), nombre: r.nombre, tipo: r.tipo, baja: r.baja, domicilio: r.domicilio });
      }
    } catch (e) { throw httpErr(502, (e && e.message) || 'No se pudo consultar a ARCA.'); }
    return { ok: true, ambiente: amb, personas };
  }
  async arcaProbar() {
    const c = this.arcaCfg(), em = this.arcaEmisor();
    if (em.cuit.length !== 11) throw httpErr(400, 'Falta el CUIT en Ajustes → Recibo.');
    const urls = this.arcaUrls(c), t = await this.arcaTicket(c), out = { ambiente: c.amb || 'homo' };
    try { out.puntos = await ARCA.puntosVenta(urls, t, em.cuit); } catch (e) { out.puntosError = e.message; }
    if (c.pv) { try { out.ultimaB = await ARCA.ultimoNro(urls, t, em.cuit, c.pv, 6); out.ultimaA = await ARCA.ultimoNro(urls, t, em.cuit, c.pv, 1); } catch (e) { out.pvError = e.message; } }
    if (c.pv2) { try { out.pv2Ultima = await ARCA.ultimoNro(urls, t, em.cuit, c.pv2, 6); } catch (e) { out.pv2Error = e.message; } }
    return out;
  }
  /* los cobros de un recibo (mismo recibo dentro de un documento de pagos) */
  arcaRecibo(docId, recibo) {
    const d = this.readDoc('pagos', docId);
    if (!d || !isPlain(d.items)) throw httpErr(404, 'No encontré el recibo.');
    const ks = Object.keys(d.items).filter(k => isPlain(d.items[k]) && (d.items[k].recibo || k) === recibo);
    if (!ks.length) throw httpErr(404, 'No encontré el recibo.');
    return { d, ks, its: ks.map(k => d.items[k]) };
  }
  arcaMarcar(docId, ks, fe) {
    let seq = 0;
    this.tx(() => {
      const d = this.readDoc('pagos', docId);
      if (!d || !isPlain(d.items)) return;
      for (const k of ks) if (isPlain(d.items[k])) d.items[k].fe = fe;
      this.putDoc('pagos', docId, JSON.stringify(d));
      this.SEQ++; seq = this.SEQ;
    });
    if (!seq) return;
    const patch = { items: {} };
    for (const k of ks) patch.items[k] = { fe };
    this.broadcastDoc('pagos', docId, 'merge', patch, seq);
  }
  async arcaEmitir(u, b) {
    const p = effPerms(u);
    if (u.role !== 'admin' && !p.cobrar && !p.caja) throw httpErr(403, 'Tu usuario no puede emitir facturas.', 'permission_denied');
    const c = this.arcaCfg(), em = this.arcaEmisor();
    if (!c.priv || !c.cert || !c.pv) throw httpErr(400, 'La factura electrónica todavía no está configurada (Ajustes → Factura ARCA).');
    if (em.cuit.length !== 11) throw httpErr(400, 'Falta el CUIT en Ajustes → Recibo.');
    const docId = String(b.doc || ''), recibo = String(b.recibo || '');
    if (!ID_RE.test(docId) || !recibo || recibo.length > 60) throw httpErr(400, 'Datos inválidos.');
    const nc = b.nc === true;
    const { ks, its } = this.arcaRecibo(docId, recibo);
    const vivos = its.filter(x => !x.anulado);
    if (!nc) {
      if (!vivos.length) throw httpErr(409, 'El recibo está anulado: no se puede facturar.');
      if (its.some(x => isPlain(x.fe) && x.fe.cae)) throw httpErr(409, 'Este recibo ya tiene una factura emitida.');
    } else if (!its.some(x => isPlain(x.fe) && x.fe.cae) || its.some(x => isPlain(x.fe) && x.fe.nc)) throw httpErr(409, 'Este recibo no tiene una factura para anular, o ya tiene su nota de crédito.');
    const orig = nc ? its.find(x => isPlain(x.fe) && x.fe.cae).fe : null;
    const base = nc ? its : vivos;
    const total = Math.round(base.reduce((s, x) => s + (Number(x.monto) || 0), 0) * 100) / 100;
    if (!(total > 0)) throw httpErr(400, 'El importe del recibo no es válido.');
    if (this.arcaOcupado && Date.now() - this.arcaOcupado < 90e3) throw httpErr(409, 'Se está emitiendo otra factura. Esperá unos segundos y probá de nuevo.');
    this.arcaOcupado = Date.now();
    try {
      let cli = {};
      for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'clientes')) { let d; try { d = JSON.parse(r.data); } catch (e) { continue; } if (d && isPlain(d.items) && isPlain(d.items[base[0].c])) { cli = d.items[base[0].c]; break; } }
      /* una cuenta con varios servicios se factura a nombre de la cuenta principal */
      if (cli.cuenta) for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'clientes')) { let d; try { d = JSON.parse(r.data); } catch (e) { continue; } if (d && isPlain(d.items) && isPlain(d.items[cli.cuenta])) { cli = d.items[cli.cuenta]; break; } }
      /* receptor: lo que se escribió, o el DNI / CUIT de la ficha, o consumidor final */
      let docNro = String(b.docNro != null ? b.docNro : (cli.dni || '')).replace(/\D/g, ''), docTipo = 99, condIva = 5;
      if (docNro.length === 11) docTipo = 80; else if (docNro.length >= 7 && docNro.length <= 8) docTipo = 96; else docNro = '0';
      if (nc) { docTipo = orig.docTipo; docNro = String(orig.docNro); condIva = orig.condIva; }
      else if (docTipo === 80) {
        /* una persona con CUIL/CUIT puede ser consumidor final: sale Factura B con su DNI (el que lleva adentro el CUIL) */
        if (Number(b.condIva) === 5) {
          /* consumidor final identificado: una persona sale con su DNI (el que lleva el CUIL); cualquier otro CUIT (una empresa, por ejemplo) sale con el CUIT; siempre Factura B */
          const dni = ARCA.dniDeCuil(docNro);
          if (dni) { docTipo = 96; docNro = dni; } else if (!ARCA.cuitValido(docNro)) throw httpErr(400, 'El CUIT no es válido: revisalo.');
          condIva = 5;
        } else condIva = [1, 4, 6, 7].includes(Number(b.condIva)) ? Number(b.condIva) : 1;
      }
      const nombre = nc ? orig.nombre : String(b.nombre || cli.nombre || 'Consumidor final').trim().slice(0, 100);
      /* A un responsable inscripto solo le corresponde la A (la B la rechaza ARCA: 10243); al monotributista, la A o la B; a los demás, la B */
      const tipo = nc ? (orig.tipo === 1 ? 3 : 8) : (docTipo === 80 && (condIva === 1 || (condIva === 6 && Number(b.tipo) === 1)) ? 1 : 6);
      const hoy = arTime(Date.now()).fecha;
      const mens = base.find(x => x.concepto === 'mensualidad' && /^\d{4}-\d{2}$/.test(x.per || ''));
      const mes = mens ? mens.per : hoy.slice(0, 7);
      const ult = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5)), 0)).getUTCDate();
      const urls = this.arcaUrls(c), t = await this.arcaTicket(c);
      const r = await ARCA.emitir(urls, t, em.cuit, { tipo, pv: c.pv, concepto: 2, docTipo, docNro, condIva, fecha: hoy, desde: mes + '-01', hasta: mes + '-' + String(ult).padStart(2, '0'), vto: hoy, total, asociado: nc ? { tipo: orig.tipo, pv: orig.pv, nro: orig.nro } : null });
      const fe = { tipo, pv: c.pv, nro: r.nro, cae: r.cae, vto: r.vto, fecha: hoy, total: r.total, neto: r.neto, iva: r.iva, docTipo, docNro, condIva, nombre, dom: String(b.dom || '').replace(/[<>]/g, '').trim().slice(0, 120), cuit: em.cuit, desde: mes + '-01', hasta: mes + '-' + String(ult).padStart(2, '0'), vp: hoy, amb: c.amb || 'homo', por: u.id, ts: Date.now() };
      const out = nc ? Object.assign({}, orig, { nc: fe }) : fe;
      this.arcaMarcar(docId, ks, out);
      this.snapshotSoon();
      return { ok: true, fe: out };
    } catch (e) {
      if (e && e.status) throw e;
      throw httpErr(e && e.rechazo ? 422 : 502, (e && e.message) || 'No se pudo emitir la factura.');
    } finally { this.arcaOcupado = 0; }
  }
  /* ===== Señal de las ONU (potencia óptica recibida).
     El servidor no entra a la OLT: un lector dentro de la red (una PC o un script) consulta la OLT por SNMP y manda la lista con un token propio de solo envío.
     Acá solo se guarda la última lectura de cada ONU (tabla onus) y se cruza con los clientes por la serie o MAC de la ONU. «Mala señal» = peor (más negativa) que el umbral. */
  oltCfg() { const r = this.q1("SELECT v FROM meta WHERE k='oltcfg'"); let c = {}; try { c = r ? JSON.parse(r.v) : {}; } catch (e) { /* queda por defecto */ } const u = Number(c.umbral); return { umbral: Number.isFinite(u) && u < 0 && u > -50 ? u : -27, visto: c.visto || null, tok: !!c.th }; }
  oltSave(c) { this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'oltcfg', JSON.stringify(c)); }
  oltRaw() { const r = this.q1("SELECT v FROM meta WHERE k='oltcfg'"); try { return r ? JSON.parse(r.v) : {}; } catch (e) { return {}; } }
  async oltToken() { const t = 'olt.' + hex(rnd(24)), c = this.oltRaw(); c.th = await sha(t); this.oltSave(c); return { token: t }; }
  oltConfig(b) { const u = Number(b.umbral); if (!Number.isFinite(u) || u >= 0 || u <= -50) throw httpErr(400, 'El umbral va en dBm, entre -50 y 0 (por ejemplo -27).'); const c = this.oltRaw(); c.umbral = Math.round(u * 10) / 10; this.oltSave(c); return this.oltCfg(); }
  async oltIngest(request, raw) {
    const ip = this.clientIp(request), key = 'olt|' + ip;
    if (this.locked(key)) throw httpErr(429, 'Demasiados intentos. Esperá un momento.', 'resource_exhausted');
    const tk = String((request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')).trim(), c = this.oltRaw();
    if (!c.th || !tk || !safeEq(await sha(tk), c.th)) { this.addFail(key, 8); throw httpErr(401, 'Token de la OLT inválido.', 'unauthenticated'); }
    this.clearFail(key);
    const b = readBody(raw, 9e5), lect = Array.isArray(b.lect) ? b.lect : [];
    if (lect.length > 8000) throw httpErr(413, 'Demasiadas ONU en una tanda.', 'quota_exceeded');
    /* «Leer ahora»: si el lector no pudo leer una ONU lo avisa acá, y la app se lo dice al técnico enseguida en vez de hacerlo esperar 60 s */
    const fallo = Array.isArray(b.fallo) ? b.fallo.slice(0, 20) : [];
    if (fallo.length) { this.oltFalloGuardar(fallo); if (!lect.length && !Array.isArray(b.mapa)) return { ok: true, guardadas: 0, fallos: fallo.length }; }
    const ts = Date.now(), num = v => { const n = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : v; return typeof n === 'number' && isFinite(n) && n > -60 && n < 30 ? Math.round(n * 100) / 100 : null; };
    let n = 0, mapaN = null;
    const igual = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) < 0.3), prev = new Map(this.q('SELECT k, rx, tx, est, port, name, ts FROM onus').map(r => [r.k, r]));
    this.tx(() => {
      for (const x of lect) {
        if (!isPlain(x)) continue;
        const k = String(x.sn || x.mac || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
        if (k.length < 6) continue;
        const rx = num(x.rx), tx = num(x.tx), est = String(x.est || '').toLowerCase().slice(0, 12), port = String(x.port || '').slice(0, 20), p0 = prev.get(k),
          name = x.name === undefined && p0 && p0.est !== 'manual' ? p0.name : String(x.name || '').slice(0, 40);   /* una lectura suelta («Leer ahora») no trae el nombre: se conserva el que ya tenía */
        /* plan gratis: solo se escribe la ONU si algo cambió (potencia más de 0,3 dB, estado, puerto o nombre) o si su lectura guardada ya tiene más de 30 minutos */
        if (!(p0 && p0.est !== 'manual' && p0.est === est && p0.port === port && p0.name === name && igual(p0.rx, rx) && igual(p0.tx, tx) && ts - p0.ts < 30 * 6e4)) this.sql.exec('INSERT OR REPLACE INTO onus(k,rx,tx,est,port,name,ts) VALUES(?,?,?,?,?,?,?)', k, rx, tx, est, port, name, ts);
        n++;
      }
      /* una ONU recién instalada que «Leer ahora» encontró en la OLT: se anota su puerto en el mapa sin esperar la lectura completa (así se puede vincular y leer enseguida) */
      if (lect.length <= 20 && !Array.isArray(b.mapa)) {
        const mp = this.oltMapa(); let cambio = false;
        for (const x of lect) { if (!isPlain(x)) continue; const k = String(x.sn || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24), pt = String(x.port || ''); if (k.length >= 6 && /^\d+\/\d+$/.test(pt) && mp[k] !== pt && Object.keys(mp).length < 3000) { mp[k] = pt; cambio = true; } }
        if (cambio) this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'oltmapa', JSON.stringify(mp));
      }
      this.sql.exec("DELETE FROM onus WHERE (est<>'manual' AND ts<?) OR ts<?", ts - 3 * 864e5, ts - 30 * 864e5);
      /* el lector manda también la lista completa de ONU que la OLT tiene hoy (serie → puerto/ID): las altas y bajas se reflejan solas */
      if (Array.isArray(b.mapa) && b.mapa.length >= 50 && b.mapa.length <= 3000) { const r = this.oltMapaGuardar({ lista: b.mapa }); mapaN = r.onus; }
      if (mapaN !== null && Array.isArray(b.off)) this.caidasONU(ts, b.mapa, b.off);
      if (lect.length > 20 || Array.isArray(b.mapa)) { c.visto = ts; this.oltSave(c); }   /* «visto» es la última lectura completa: una lectura suelta de «Leer ahora» no la tapa (ni gasta una escritura) */
    });
    /* las ONU nuevas se vinculan solas cuando el nombre que tienen en la OLT es el mismo que el del cliente (nunca si hay duda) */
    let auto = 0; try { if (mapaN !== null) auto = this.oltAuto({ aplicar: true }).seguras; } catch (e) { /* una falla de la vinculación no tiene que perder las lecturas */ }
    return { ok: true, guardadas: n, mapa: mapaN, vinculadas: auto };
  }
  /* ----- medida a mano (el técnico en el cliente) y datos de la ONU de un cliente ----- */
  oltMapa() { const r = this.q1("SELECT v FROM meta WHERE k='oltmapa'"); try { const m = r ? JSON.parse(r.v) : {}; return isPlain(m) ? m : {}; } catch (e) { return {}; } }
  oltMapaGuardar(b) {
    const lista = Array.isArray(b.lista) ? b.lista : [];
    if (lista.length > 3000) throw httpErr(413, 'Demasiadas ONU.', 'quota_exceeded');
    const m = {}, norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    for (const x of lista) { if (!isPlain(x)) continue; const k = norm(x.sn).slice(0, 24); if (k.length >= 6) m[k] = String(x.port || '').slice(0, 12); }
    this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'oltmapa', JSON.stringify(m));
    return { ok: true, onus: Object.keys(m).length };
  }
  oltVinc() { const r = this.q1("SELECT v FROM meta WHERE k='oltvinc'"); try { const m = r ? JSON.parse(r.v) : {}; return isPlain(m) ? m : {}; } catch (e) { return {}; } }
  /* el técnico, en el cliente, escribe los últimos caracteres de la serie impresa en la ONU y queda vinculada */
  oltVincular(u, b) {
    this.oltPermiso(u);
    const c = this.oltClienteDe(String(b.cid || ''));
    if (!c) throw httpErr(404, 'No se encontró el cliente.');
    if (b.quitar === true) { const v0 = this.oltVinc(); delete v0[c.id]; this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'oltvinc', JSON.stringify(v0)); return { ok: true, quitada: true }; }
    const q = String(b.q || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (q.length < 4) throw httpErr(400, 'Escribí al menos los últimos 4 caracteres de la serie de la ONU.');
    const mapa = this.oltMapa(), hit = Object.keys(mapa).filter(k => k.endsWith(q));
    if (!hit.length) throw httpErr(404, 'Esa serie no está en la OLT. Revisá lo que escribiste.');
    if (hit.length > 1) throw httpErr(409, 'Hay más de una ONU que termina así. Escribí más caracteres de la serie.');
    const v = this.oltVinc(); v[c.id] = hit[0];
    this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'oltvinc', JSON.stringify(v));
    return { ok: true, sn: hit[0], port: mapa[hit[0]] || '' };
  }
  /* serie de la ONU (como la conoce la OLT) de un cliente: campo Equipo, vínculo hecho a mano o ONU del comodato (la MAC de la etiqueta y la serie terminan casi igual: TPLGB0949148 ↔ 6C:5A:B0:94:91:4F) */
  oltSnDe(c, mapa) {
    mapa = mapa || this.oltMapa();
    const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), keys = Object.keys(mapa);
    const eq = norm(c.equipo), vi = this.oltVinc()[c.id] || '';
    const cand = [eq, vi, ...(Array.isArray(c.comodato) ? c.comodato : []).filter(e => isPlain(e) && /onu/i.test(String(e.t || ''))).map(e => norm(e.s))].filter(x => x.length >= 6);
    for (const k of cand) { if (mapa[k] !== undefined) return k; const h = onuAprox(keys, k); if (h) return h; }   /* en orden: el campo Equipo manda sobre el vínculo manual y el comodato */
    /* todavía no está en la lista de la OLT (ONU recién puesta): si solo hay una MAC, se pide la serie que le corresponde para que el lector la busque */
    const f = eq.length >= 6 ? eq : vi || cand.find(onuEsMac) || '';
    return onuBase(f);
  }
  /* palabras de un nombre sin acentos ni mayúsculas, y parecido entre dos nombres (el orden da igual; una letra de diferencia en palabras de 5 o más se acepta: «Aveldano» ≈ «Avendaño») */
  oltToks(t, sinParen) {
    let x = String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    if (sinParen) x = x.replace(/\([^)]*\)/g, ' ');
    return x.replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(w => w.length > 1 && !/^(sr|sra|de|del|la|el|los|las|y)$/.test(w));
  }
  oltPalabra(a, b) {
    if (a === b) return true;
    if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
    let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
    let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    return Math.max(a.length, b.length) - i - j <= 1;   /* queda a lo sumo una letra distinta (cambiada, de más o de menos) */
  }
  oltParecido(ta, tb) {   /* 0 a 1: cuántas palabras del nombre más corto aparecen (casi iguales) en el otro */
    const A = [...ta], B = [...tb]; if (!A.length || !B.length) return 0;
    const usadas = new Set(); let n = 0;
    for (const a of A) { const j = B.findIndex((b, i) => !usadas.has(i) && this.oltPalabra(a, b)); if (j >= 0) { usadas.add(j); n++; } }
    return n / Math.max(A.length, B.length);
  }
  /* ONU sugeridas para un cliente sin ONU vinculada: las sin cliente cuyo nombre se parece al suyo, y (si el cliente es nuevo) las que aparecieron hace poco en la OLT */
  oltSugerir(u, cid) {
    this.oltPermiso(u);
    const c = this.oltClienteDe(String(cid || ''));
    if (!c) throw httpErr(404, 'No se encontró el cliente.');
    const mapa = this.oltMapa();
    if (this.oltSnDe(c, mapa) && this.q1('SELECT 1 AS x FROM onus WHERE k=?', this.oltSnDe(c, mapa))) return { sug: [] };
    const { mapa: idx, porId } = this.oltIndice(), ahora = Date.now(), ct = new Set(this.oltToks(c.nombre, true));
    const nuevo = c.estado === 'pendiente' || (/^\d{4}-\d\d-\d\d$/.test(String(c.creado || c.alta || '')) && ahora - Date.parse(String(c.creado || c.alta)) < 30 * 864e5);
    const desde = new Map(this.q("SELECT k, desde FROM est WHERE k NOT LIKE 'N:%' AND k NOT LIKE 'C:%'").map(r => [r.k, r.desde]));
    const sug = [];
    for (const o of this.q("SELECT * FROM onus WHERE k NOT LIKE 'CLI%'")) {
      if (this.oltDeOnu(o, idx, porId)) continue;
      const ot = new Set(this.oltToks(o.name, true)), sc = this.oltParecido(ct, ot), igual = ot.size === ct.size && [...ot].every(w => ct.has(w)), reciente = (desde.get(o.k) || 0) > ahora - 3 * 864e5;
      if (sc >= 0.5) sug.push({ k: o.k, port: o.port, rx: o.rx, name: o.name, sc, motivo: igual ? 'Tiene el mismo nombre en la OLT' : 'Tiene un nombre parecido en la OLT', d: desde.get(o.k) || 0 });
      else if (nuevo && reciente) sug.push({ k: o.k, port: o.port, rx: o.rx, name: o.name, sc: 0.1, motivo: 'Apareció hace poco en la OLT', d: desde.get(o.k) || 0 });
    }
    sug.sort((a, b) => b.sc - a.sc || b.d - a.d);
    return { sug: sug.slice(0, 3).map(({ d, sc, ...x }) => x) };
  }
  /* Vincula sola las ONU sin cliente comparando el nombre que tiene la ONU en la OLT con el de los clientes.
     b.aplicar=false (por defecto) solo muestra qué haría; con aplicar=true guarda los vínculos seguros (nombre igual y único). */
  oltAuto(b) {
    const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), cid0 = this.oltVinc();
    const toks = (t, sinParen) => {
      let x = String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      if (sinParen) x = x.replace(/\([^)]*\)/g, ' ');
      return x.replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(w => w.length > 1 && !/^(sr|sra|de|del|la|el|los|las|y)$/.test(w));
    };
    const clientes = [], conOnu = new Set(), serieDe = new Map();
    for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'clientes')) {
      let d; try { d = JSON.parse(r.data); } catch (e) { continue; }
      for (const [cid, c0] of Object.entries((d && d.items) || {})) {
        if (!isPlain(c0) || c0.estado === 'baja') continue;
        const c = { id: cid, nombre: String(c0.nombre || ''), nodo: String(c0.nodo || ''), dir: String(c0.dir || ''), reciente: c0.estado === 'pendiente' || (/^\d{4}-\d\d-\d\d$/.test(String(c0.creado || c0.alta || '')) && Date.now() - Date.parse(String(c0.creado || c0.alta)) < 30 * 864e5) };
        c.t = new Set(toks(c.nombre, true)); c.tf = new Set(toks(c.nombre, false)); clientes.push(c);
        for (const k of [norm(c0.equipo), ...(Array.isArray(c0.comodato) ? c0.comodato : []).filter(e => isPlain(e) && /onu/i.test(String(e.t || ''))).map(e => norm(e.s)), cid0[cid] || '']) if (k.length >= 6) { conOnu.add(cid); serieDe.set(k, cid); }
      }
    }
    const res = { seguras: [], dudosas: [], sinNombre: [], yaTenian: 0 }, nuevos = {};
    for (const o of this.q("SELECT * FROM onus WHERE k NOT LIKE 'CLI%'")) {
      if (serieDe.has(o.k) || (o.k.length >= 8 && [...serieDe.keys()].some(k => onuIgual(k, o.k)))) { res.yaTenian++; continue; }
      const ot = new Set(toks(o.name, true)), otf = new Set(toks(o.name, false));
      if (ot.size < 2) { res.sinNombre.push({ k: o.k, port: o.port, name: o.name }); continue; }
      const puerto = String(o.port || '').split('/')[0];
      const ok = [];
      for (const c of clientes) {
        if (c.t.size < 2) continue;
        const inter = [...ot].filter(w => c.t.has(w)).length;
        // mismas palabras sin contar lo que va entre paréntesis (el orden da igual: «Ruiz Oscar» = «Oscar Ruiz»)
        const igual = inter === ot.size && inter === c.t.size;
        const casi = !igual && inter >= 2 && inter >= Math.min(ot.size, c.t.size) && inter / Math.max(ot.size, c.t.size) >= 0.6;
        if (igual || casi) ok.push({ c, igual, mismoPuerto: new RegExp('^PON_?' + puerto + '(\\D|$)', 'i').test(c.nodo) });
        else if (c.reciente && this.oltParecido(ot, c.t) === 1 && this.oltParecido(c.t, ot) === 1) ok.push({ c, igual: false, fuzzy: true, mismoPuerto: false });   /* mismo nombre con una letra distinta («Aveldano» ≈ «Avendaño»), solo con clientes nuevos */
      }
      const fuertes = ok.filter(x => x.igual), fz = ok.filter(x => x.fuzzy);
      const pick = fuertes.length === 1 ? fuertes[0] : fuertes.length > 1 && fuertes.filter(x => x.mismoPuerto).length === 1 ? fuertes.find(x => x.mismoPuerto) : (!fuertes.length && fz.length === 1 && ok.length === 1 ? fz[0] : null);
      const fila = { k: o.k, port: o.port, name: o.name };
      if (pick && !conOnu.has(pick.c.id) && !nuevos[pick.c.id]) { res.seguras.push({ ...fila, cid: pick.c.id, cliente: pick.c.nombre, nodo: pick.c.nodo }); nuevos[pick.c.id] = o.k; }
      else res.dudosas.push({ ...fila, opciones: (ok.length ? ok : []).slice(0, 4).map(x => ({ cid: x.c.id, cliente: x.c.nombre, nodo: x.c.nodo, igual: x.igual })), motivo: pick ? 'el cliente ya tiene otra ONU' : ok.length > 1 ? 'hay varios clientes parecidos' : ok.length ? 'el nombre solo se parece' : 'ningún cliente con ese nombre' });
    }
    if (b && b.aplicar === true && Object.keys(nuevos).length) {
      const v = this.oltVinc(); for (const [cid, k] of Object.entries(nuevos)) v[cid] = k;
      this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'oltvinc', JSON.stringify(v));
    }
    return { aplicado: !!(b && b.aplicar === true), seguras: res.seguras.length, dudosas: res.dudosas.length, sinNombre: res.sinNombre.length, yaTenian: res.yaTenian, lista: { seguras: res.seguras, dudosas: res.dudosas, sinNombre: res.sinNombre } };
  }
  /* ----- historial de caídas -----
     ONU: el lector manda la lista completa de ONU registradas (mapa) y cuáles no respondieron esta vuelta (off). Una ONU se da por caída recién cuando falta en dos vueltas seguidas
     (la lectura completa es cada 12 horas: son 12 a 24 horas), con la hora de la primera que faltó; vuelve cuando aparece de nuevo. Si faltan demasiadas a la vez se toma como una lectura fallida y no se anota nada. */
  caidasONU(ts, mapa, off) {
    const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 24);
    const todas = new Set(mapa.filter(isPlain).map(x => norm(x.sn)).filter(k => k.length >= 6)), caidas = new Set(off.map(norm));
    if (todas.size < 50 || caidas.size > todas.size * 0.3) return;
    const filas = new Map(this.q("SELECT * FROM est WHERE k NOT LIKE 'N:%' AND k NOT LIKE 'C:%'").map(r => [r.k, r])), antes = new Map([...filas].map(([k, f]) => [k, f.on_]));
    const ins = (k, on, desde, miss, t0) => { this.sql.exec('INSERT OR REPLACE INTO est(k,on_,desde,miss,t0,ts) VALUES(?,?,?,?,?,?)', k, on, desde, miss, t0, ts); filas.set(k, { k, on_: on, desde }); };
    for (const k of todas) {
      const f = filas.get(k), off1 = caidas.has(k);
      if (!f) { ins(k, off1 ? 0 : 1, ts, 0, null); continue; }
      if (off1) {
        if (f.on_ !== 1) continue;
        const miss = f.miss + 1, t0 = f.t0 || ts;
        if (miss >= 2) { ins(k, 0, t0, 0, null); this.sql.exec('INSERT OR REPLACE INTO evt(k,ts,dur) VALUES(?,?,NULL)', k, t0); }
        else ins(k, 1, f.desde, miss, t0);
      } else if (f.on_ === 0) {
        this.sql.exec('UPDATE evt SET dur=? WHERE k=? AND ts=?', Math.max(0, ts - f.desde), k, f.desde); ins(k, 1, ts, 0, null);
      } else if (f.miss) ins(k, 1, f.desde, 0, null);
    }
    for (const k of [...filas.keys()]) if (!todas.has(k)) { this.sql.exec('DELETE FROM est WHERE k=?', k); filas.delete(k); }
    this.sql.exec('DELETE FROM evt WHERE ts<?', ts - 60 * 864e5);
    /* el estado de las ONU queda en memoria (lo usa la lista de Clientes, ver clientesOnu) sin volver a leer la base; la lista se arma de nuevo solo si cambió alguna */
    this.ONU_EST = new Map([...filas].map(([k, f]) => [k, [f.on_, f.desde]]));
    if (filas.size !== antes.size || [...filas].some(([k, f]) => antes.get(k) !== f.on_)) this.CLI_ONU = null;
  }
  /* Nodos (routers, torres, enlaces): un programa dentro de la red les hace ping cada minuto y manda cuántos paquetes volvieron. Dos pruebas seguidas sin ninguna respuesta = caída. */
  async nodosIngest(request, raw) {
    const ip = this.clientIp(request), key = 'olt|' + ip;
    if (this.locked(key)) throw httpErr(429, 'Demasiados intentos. Esperá un momento.', 'resource_exhausted');
    const tk = String((request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')).trim(), c = this.oltRaw();
    if (!c.th || !tk || !safeEq(await sha(tk), c.th)) { this.addFail(key, 8); throw httpErr(401, 'Token inválido.', 'unauthenticated'); }
    this.clearFail(key);
    const b = readBody(raw, 2e4), lista = Array.isArray(b.nodos) ? b.nodos.slice(0, 40) : [], ts = Date.now(), bk = Math.floor(ts / 6e5);
    let n = 0;
    this.tx(() => {
      for (const x of lista) {
        if (!isPlain(x)) continue;
        const nom = String(x.n || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24), sent = Math.round(Number(x.sent)), rec = Math.round(Number(x.rec));
        if (!nom || !(sent >= 1 && sent <= 30) || !(rec >= 0 && rec <= sent)) continue;
        const ms = Number(x.ms), k = 'N:' + nom;
        this.sql.exec('INSERT INTO nodomin(n,b,sent,rec,msum,mcnt) VALUES(?,?,?,?,?,?) ON CONFLICT(n,b) DO UPDATE SET sent=sent+excluded.sent, rec=rec+excluded.rec, msum=msum+excluded.msum, mcnt=mcnt+excluded.mcnt', nom, bk, sent, rec, rec > 0 && isFinite(ms) && ms >= 0 && ms < 60000 ? ms : 0, rec > 0 && isFinite(ms) && ms >= 0 && ms < 60000 ? 1 : 0);
        const f = this.q1('SELECT * FROM est WHERE k=?', k), ins = (on, desde, miss, t0) => this.sql.exec('INSERT OR REPLACE INTO est(k,on_,desde,miss,t0,ts) VALUES(?,?,?,?,?,?)', k, on, desde, miss, t0, ts);
        if (rec === 0) {
          if (!f) ins(-1, ts, 1, ts);                       /* todavía nunca contestó: no se sabe si está caído o si no se lo alcanza desde acá */
          else if (f.on_ === 1) { const miss = f.miss + 1, t0 = f.t0 || ts; if (miss >= 2) { ins(0, t0, 0, null); this.sql.exec('INSERT OR REPLACE INTO evt(k,ts,dur) VALUES(?,?,NULL)', k, t0); } else ins(1, f.desde, miss, t0); }
          else this.sql.exec('UPDATE est SET ts=? WHERE k=?', ts, k);
        } else if (!f || f.on_ === -1) ins(1, ts, 0, null);
        else if (f.on_ === 0) { this.sql.exec('UPDATE evt SET dur=? WHERE k=? AND ts=?', Math.max(0, ts - f.desde), k, f.desde); ins(1, ts, 0, null); }
        else if (f.miss) ins(1, f.desde, 0, null);
        else this.sql.exec('UPDATE est SET ts=? WHERE k=?', ts, k);
        n++;
      }
      if (bk % 6 === 0) { this.sql.exec('DELETE FROM nodomin WHERE b<?', bk - 14 * 144); this.sql.exec('DELETE FROM evt WHERE ts<?', ts - 60 * 864e5); }
    });
    return { ok: true, nodos: n };
  }
  /* quién está en línea y quién sin respuesta, para las tarjetas de la lista de Clientes. Solo ids (sin nombres ni IP). Se arma una vez y queda en memoria hasta que cambia algo
     (así abrir la lista seguido no lee la base); «visto» = cuándo avisó por última vez el programa que mide, para que la app no muestre un dato viejo como si fuera de ahora */
  clientesEnMemoria() {
    if (!this.CLI_ON) {
      const on = [], off = [], tr = { on: [], off: [] };   /* tr = clientes que no contestan ping y se miden por el tráfico de su cola en ADMIN02 (miss = 7) */
      for (const f of this.q("SELECT k, on_, desde, miss FROM est WHERE k>='C:' AND k<'C;'")) {
        const id = f.k.slice(2);
        if (f.miss === 7) { if (f.on_ === 0) tr.off.push([id, f.desde]); else tr.on.push(id); }
        else if (f.on_ === 0) off.push([id, f.desde]); else on.push(id);
      }
      this.CLI_ON = { on, off, tr };
    }
    return this.CLI_ON;
  }
  /* Clientes que no contestan ping (muchos routers lo tienen apagado) pero tienen la ONU vinculada: se toma el estado de su ONU, que ya lee el agente de la OLT. ONU caída = sin fibra, seguro.
     ONU en línea solo dice que la fibra está viva (no que el router conteste), por eso la app lo muestra como «ONU en línea». Los que ya tienen estado por ping no se repiten acá.
     Se arma una vez y se guarda en memoria (15 minutos como mucho, o hasta que cambie el estado de alguna ONU); el estado de las ONU lo deja caidasONU, sin leer la base cada vez. */
  clientesOnu() {
    const ahora = Date.now();
    if (this.CLI_ONU && ahora - this.CLI_ONU.t < 15 * 6e4) return this.CLI_ONU;
    if (!this.ONU_EST) this.ONU_EST = new Map(this.q("SELECT k, on_, desde FROM est WHERE k NOT LIKE 'N:%' AND k NOT LIKE 'C:%'").map(r => [r.k, [r.on_, r.desde]]));
    const cm = this.clientesEnMemoria(), ping = new Set([...cm.on, ...cm.off.map(x => x[0]), ...cm.tr.on, ...cm.tr.off.map(x => x[0])]), { mapa } = this.oltIndice();
    const fin = new Map(), fin2 = new Map(); for (const [k, c] of mapa) if (k.length >= 8) { if (!fin.has(k.slice(-8))) fin.set(k.slice(-8), c); if (onuEsMac(k) && !fin2.has(onuFin(k))) fin2.set(onuFin(k), c); }
    const por = new Map();   /* id del cliente → [ONU en línea?, desde] (si alguna de sus ONU está caída, queda caída) */
    for (const [k, [on, desde]] of this.ONU_EST) {
      const c = mapa.get(k) || (k.length >= 8 ? fin.get(k.slice(-8)) || fin2.get(onuFin(k)) : null);
      if (!c || ping.has(c.id) || on === -1) continue;
      const a = por.get(c.id);
      if (!a) por.set(c.id, [on === 1, desde]); else if (on !== 1 && a[0]) por.set(c.id, [false, desde]);
    }
    const on = [], off = [];
    for (const [id, [e, desde]] of por) { if (e) on.push(id); else off.push([id, desde]); }
    return (this.CLI_ONU = { t: ahora, on, off });
  }
  clientesOnline() {
    const m = this.clientesEnMemoria(), v = this.q1("SELECT v FROM meta WHERE k='clivisto'"), u = this.clientesOnu();
    return { ahora: Date.now(), visto: v ? Number(v.v) || null : null, on: m.on, off: m.off, tr: m.tr, onu: { on: u.on, off: u.off, visto: Number(this.oltRaw().visto) || null } };   /* «visto» = última lectura completa de la OLT (la app esconde el dato si es viejo) */
  }
  /* el mismo token del lector de la OLT (app_token.txt) sirve para los programas que miden: se compara su hash y se frena al que prueba muchos */
  async oltTokenOk(request) {
    const ip = this.clientIp(request), key = 'olt|' + ip;
    if (this.locked(key)) throw httpErr(429, 'Demasiados intentos. Esperá un momento.', 'resource_exhausted');
    const tk = String((request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')).trim(), c = this.oltRaw();
    if (!c.th || !tk || !safeEq(await sha(tk), c.th)) { this.addFail(key, 8); throw httpErr(401, 'Token inválido.', 'unauthenticated'); }
    this.clearFail(key);
  }
  /* ----- Clientes: un programa dentro de la red le hace ping a la IP de cada cliente (cada minuto) y avisa SOLO los cambios (cayó / volvió), para gastar pocas escrituras del plan gratis.
     La lista de IP a medir la pide cada tanto (GET /api/clientes/ips). Un cliente se da por caído después de 3 minutos sin ninguna respuesta (lo decide el programa, con la hora de la primera
     que faltó) y solo si antes ya había contestado alguna vez: un equipo que nunca responde ping (o que no se alcanza desde la red del programa) no se anota como caído. Clave en est/evt: «C:» + id ----- */
  async clientesIps(request) {
    await this.oltTokenOk(request);
    const lista = [], claves = new Set();
    for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'clientes')) {
      let d; try { d = JSON.parse(r.data); } catch (e) { continue; }
      for (const [key, c] of Object.entries((d && d.items) || {})) {
        if (!isPlain(c) || c.estado === 'baja') continue;
        const id = String(c.id || key), ip = String(c.ip || '').trim(), m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
        if (!/^[A-Za-z0-9_-]{1,24}$/.test(id) || !m || m.slice(1).some(x => Number(x) > 255) || Number(m[1]) === 0 || Number(m[1]) === 127 || Number(m[1]) >= 224) continue;
        lista.push([id, ip]); claves.add('C:' + id);
      }
    }
    /* los clientes dados de baja (o sin IP) dejan de figurar; su historial se borra solo a los 60 días */
    const m = this.clientesEnMemoria();   /* se compara con la lista que ya está en memoria: casi nunca hay que leer la base */
    for (const id of [...m.on, ...m.off.map(x => x[0]), ...m.tr.on, ...m.tr.off.map(x => x[0])]) if (!claves.has('C:' + id)) { this.sql.exec('DELETE FROM est WHERE k=?', 'C:' + id); this.CLI_ON = null; }
    return { c: lista.slice(0, 1500) };
  }
  async clientesEstado(request, raw) {
    await this.oltTokenOk(request);
    /* cuidado del cupo gratis (el 12/12/2026 una consulta gastó el 83 % de las lecturas del día): con el freno del cupo en nivel 2 o más, o pasado el tope diario de este monitor, no se escribe nada;
       el programa guarda los cambios, espera 10 minutos y reintenta, así que no se pierde ninguno */
    const esc = (this.usoDia().f['POST /api/clientes/estado'] || [0, 0])[1], tope = Number(this.env.CLI_TOPE_ESC) || CLI_TOPE_ESC;
    if (this.frenoNivel().nivel >= 2 || esc >= tope) throw httpErr(429, 'El servidor está cerca del cupo diario: los cambios de los clientes esperan y se guardan más tarde.', 'resource_exhausted');
    const b = readBody(raw, 6e4), lista = Array.isArray(b.c) ? b.c.slice(0, 400) : [], ts = Date.now();
    let n = 0;
    this.tx(() => {
      for (const x of lista) {
        if (!Array.isArray(x)) continue;
        const id = String(x[0] || ''), on = x[1] === 1 ? 1 : x[1] === 0 ? 0 : null;
        if (!/^[A-Za-z0-9_-]{1,24}$/.test(id) || on === null) continue;
        const via = x[3] === 1 ? 7 : 0, k = 'C:' + id, t = Math.min(ts, Math.max(ts - (via ? 2 * 864e5 : 36e5), Math.round(Number(x[2])) || ts)), f = this.q1('SELECT * FROM est WHERE k=?', k);
        const ins = (o, desde) => this.sql.exec('INSERT OR REPLACE INTO est(k,on_,desde,miss,t0,ts) VALUES(?,?,?,?,?,?)', k, o, desde, via, null, ts);
        if (on === 0) { if (!f || f.on_ !== 0) { ins(0, t); this.sql.exec('INSERT OR REPLACE INTO evt(k,ts,dur) VALUES(?,?,NULL)', k, t); n++; } else if (f.miss !== via) { ins(0, f.desde); n++; } }
        else if (!f || f.on_ === -1) { ins(1, ts); n++; }
        else if (f.on_ === 0) { this.sql.exec('UPDATE evt SET dur=? WHERE k=? AND ts=?', Math.max(0, ts - f.desde), k, f.desde); ins(1, ts); n++; }
        else if (f.miss !== via) { ins(1, f.desde); n++; }   /* cambió la forma de medirlo (ping ↔ tráfico) y sigue en línea */
      }
      if (n) this.CLI_ON = null;   /* la lista de en línea / sin respuesta (clientesOnline) se arma de nuevo */
      /* «el programa está midiendo»: se anota cada 4 minutos como mucho (con cambios o sin ellos) */
      if (!this.CLI_V || ts - this.CLI_V > 240e3) { this.CLI_V = ts; this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('clivisto',?)", String(ts)); }
    });
    return { ok: true, cambios: n };
  }
  /* ----- «Leer ahora»: un técnico en el poste pide la potencia de una ONU sin esperar la ronda de 10 minutos. El pedido queda en meta('oltped');
     el programa del contenedor consulta cada pocos segundos (GET /api/olt/pedidos con el token), lee solo esa ONU y manda la lectura como cualquier otra ----- */
  oltPedidosRaw() { const r = this.q1("SELECT v FROM meta WHERE k='oltped'"); try { const m = r ? JSON.parse(r.v) : {}; return isPlain(m) ? m : {}; } catch (e) { return {}; } }
  /* fallos de lectura que avisó el lector (clave = serie, o «Q» + final de la serie si el cliente no tiene ONU cargada); duran 5 minutos */
  oltFalloRaw() { const r = this.q1("SELECT v FROM meta WHERE k='oltfallo'"); try { const m = r ? JSON.parse(r.v) : {}; return isPlain(m) ? m : {}; } catch (e) { return {}; } }
  oltFalloGuardar(lista) {
    const m = this.oltFalloRaw(), ahora = Date.now(), MOTIVOS = ['sin-potencia', 'no-esta', 'ambigua', 'olt'];
    for (const k of Object.keys(m)) if (!(m[k].ts > ahora - 300e3)) delete m[k];
    for (const x of lista) {
      if (!isPlain(x)) continue;
      const k = String(x.k || x.sn || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 26), motivo = MOTIVOS.includes(x.motivo) ? x.motivo : 'sin-potencia';
      if (k.length >= 4) m[k] = { ts: ahora, motivo };
    }
    const ks = Object.keys(m); if (ks.length > 40) for (const k of ks.slice(0, ks.length - 40)) delete m[k];
    this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'oltfallo', JSON.stringify(m));
  }
  /* ¿el programa del contenedor que atiende «Leer ahora» está consultando? (se anota en memoria, sin escribir en la base). null = recién arrancó el servidor, todavía no se sabe */
  oltLectorEstado() {
    const ahora = Date.now(), vivo = Number(this.env.LECTOR_VIVO_MS) || 75e3; this.PED_T0 = this.PED_T0 || ahora;   /* 75 s: el lector puede estar un rato ocupado buscando una ONU nueva */
    const v = this.PED_VISTO || null;
    if (v) return { en_linea: ahora - v < vivo, hace: Math.round((ahora - v) / 1000) };
    return ahora - this.PED_T0 > vivo ? { en_linea: false, hace: null } : { en_linea: null, hace: null };
  }
  oltLeerAhora(u, b) {
    this.oltPermiso(u);
    const c = this.oltClienteDe(String(b.cid || ''));
    if (!c) throw httpErr(404, 'No se encontró el cliente.');
    const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), mapa = this.oltMapa(), sn = this.oltSnDe(c, mapa), q = norm(b.q);
    let key, port = '';
    if (sn) {
      const o = this.q1('SELECT port FROM onus WHERE k=?', sn);
      port = String(mapa[sn] || (o && o.port) || ''); if (!/^\d+\/\d+$/.test(port)) port = '';   /* sin puerto conocido (ONU nueva): el lector la busca por la serie */
      key = sn;
    } else if (q.length >= 4) key = 'Q' + q;
    else throw httpErr(400, 'Este cliente no tiene la ONU vinculada: escribí los últimos caracteres de la serie de la ONU.');
    const ped = this.oltPedidosRaw(), ahora = Date.now();
    for (const k of Object.keys(ped)) if (!(ped[k].ts > ahora - 120e3)) delete ped[k];
    if (Object.keys(ped).length >= 20 && !ped[key]) throw httpErr(429, 'Hay muchas lecturas pidiéndose a la vez. Probá en unos segundos.', 'resource_exhausted');
    if (!ped[key] || ped[key].ts < ahora - 4e3) ped[key] = sn ? { sn, port, ts: ahora } : { q, port: '', ts: ahora };
    this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'oltped', JSON.stringify(ped));
    const fl = this.oltFalloRaw(); if (fl[key]) { delete fl[key]; this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'oltfallo', JSON.stringify(fl)); }
    return { ok: true, desde: ahora, sn: sn || null, port, buscando: !port, lector: this.oltLectorEstado() };
  }
  async oltPedidos(request) {
    const ip = this.clientIp(request), key = 'olt|' + ip;
    if (this.locked(key)) throw httpErr(429, 'Demasiados intentos. Esperá un momento.', 'resource_exhausted');
    const tk = String((request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')).trim(), c = this.oltRaw();
    if (!c.th || !tk || !safeEq(await sha(tk), c.th)) { this.addFail(key, 8); throw httpErr(401, 'Token inválido.', 'unauthenticated'); }
    this.clearFail(key);
    this.PED_VISTO = Date.now(); this.PED_T0 = this.PED_T0 || this.PED_VISTO;
    const r = this.q1("SELECT v FROM meta WHERE k='oltped'");
    if (!r) return { p: [] };
    const ped = this.oltPedidosRaw(), ahora = Date.now(), p = Object.entries(ped).filter(([, x]) => x && x.ts > ahora - 120e3).map(([k, x]) => ({ k, sn: x.sn || '', q: x.q || '', port: x.port || '' }));
    this.sql.exec("DELETE FROM meta WHERE k='oltped'");
    return { p };
  }
  /* ----- consumo por cliente: el lector de la PC suma lo que pasó por la cola de cada cliente en el router y manda los totales por día (una vez por hora, para gastar pocas escrituras) ----- */
  async consumoIngest(request, raw) {
    const ip = this.clientIp(request), key = 'olt|' + ip;
    if (this.locked(key)) throw httpErr(429, 'Demasiados intentos. Esperá un momento.', 'resource_exhausted');
    const tk = String((request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')).trim(), c = this.oltRaw();
    if (!c.th || !tk || !safeEq(await sha(tk), c.th)) { this.addFail(key, 8); throw httpErr(401, 'Token inválido.', 'unauthenticated'); }
    this.clearFail(key);
    const b = readBody(raw, 6e5), lista = Array.isArray(b.q) ? b.q.slice(0, 3000) : [], hoy = arTime(Date.now()).fecha;
    let n = 0;
    this.tx(() => {
      for (const x of lista) {
        if (!isPlain(x)) continue;
        const d = String(x.d || ''), bi = Math.round(Number(x.bi)), bo = Math.round(Number(x.bo)), pk = Number(x.pk) || 0;
        const ipx = /^\d{1,3}(\.\d{1,3}){3}$/.test(String(x.ip || '')) ? String(x.ip) : '', nom = String(x.n || '').slice(0, 80), k = ipx || nom;
        if (!k || !/^\d{4}-\d{2}-\d{2}$/.test(d) || d > hoy || !(bi >= 0 && bi < 1e14) || !(bo >= 0 && bo < 1e14) || pk < 0 || pk > 1e5) continue;
        this.sql.exec('INSERT INTO cons_dia(k,d,bi,bo,pk) VALUES(?,?,?,?,?) ON CONFLICT(k,d) DO UPDATE SET bi=bi+excluded.bi, bo=bo+excluded.bo, pk=MAX(pk,excluded.pk)', k, d, bi, bo, pk);
        const f = this.q1('SELECT n, ip FROM cons_cli WHERE k=?', k);
        if (!f || f.n !== nom || (f.ip || '') !== ipx) this.sql.exec('INSERT OR REPLACE INTO cons_cli(k,n,ip) VALUES(?,?,?)', k, nom, ipx);
        n++;
      }
      if (Math.floor(Date.now() / 36e5) % 24 === 3) this.sql.exec('DELETE FROM cons_dia WHERE d<?', arTime(Date.now() - 120 * 864e5).fecha);
    });
    this.consC = null; this.consDesde = null;   // llegaron datos nuevos: el resumen guardado en memoria ya no vale
    return { ok: true, filas: n };
  }
  consumoPermiso(u) { if (u.role === 'tecnico' || (u.role !== 'admin' && !effPerms(u).red)) throw httpErr(403, 'Tu usuario no puede ver el consumo.', 'permission_denied'); }
  /* El resumen de consumo recorre toda la tabla cons_dia (sin índice por día): cada pedido leía unas 54.000 filas y el 12/12/2026 gastó 83 % del cupo diario de
     lecturas del plan gratis (3,9 de 4,7 millones). Los datos solo cambian cuando llega un envío del lector (una vez por hora), así que el resultado se guarda
     en memoria por cantidad de días y se descarta en consumoIngest; además se hace una sola pasada (la serie por día sale de las mismas filas). */
  consumoVer(u, dias) {
    this.consumoPermiso(u);
    dias = Math.max(1, Math.min(60, parseInt(dias, 10) || 30));
    const hoy = arTime(Date.now()).fecha;
    if (!this.consC || this.consC.hoy !== hoy) this.consC = { hoy, por: new Map() };
    const hit = this.consC.por.get(dias);
    if (hit) return { ...hit, ahora: Date.now() };
    const desde = arTime(Date.now() - (dias - 1) * 864e5).fecha, cli = new Map(this.q('SELECT k, n, ip FROM cons_cli').map(r => [r.k, r]));
    const por = new Map(), ult = [], ser = new Map();
    for (let i = 6; i >= 0; i--) ult.push(arTime(Date.now() - i * 864e5).fecha);
    for (const r of this.q('SELECT k, d, bi, bo, pk FROM cons_dia WHERE d>=?', desde)) {
      let f = por.get(r.k); if (!f) { const c = cli.get(r.k) || {}; f = { k: r.k, n: c.n || r.k, ip: c.ip || '', bi: 0, bo: 0, dias: 0, pk: 0, hoy: 0, u7: ult.map(() => 0) }; por.set(r.k, f); }
      f.bi += r.bi; f.bo += r.bo; f.dias++; if (r.pk > f.pk) f.pk = Math.round(r.pk * 10) / 10;
      if (r.d === hoy) f.hoy = r.bi;
      const j = ult.indexOf(r.d); if (j >= 0) f.u7[j] = r.bi;
      let sd = ser.get(r.d); if (!sd) ser.set(r.d, sd = { d: r.d, bi: 0, bo: 0 });
      sd.bi += r.bi; sd.bo += r.bo;
    }
    const clientes = [...por.values()], serie = [...ser.values()].sort((x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : 0));
    if (!this.consDesde) this.consDesde = { v: (this.q1('SELECT MIN(d) d FROM cons_dia') || {}).d || null };   // la fecha del dato más viejo: se pide una sola vez hasta el próximo envío
    const out = { ahora: Date.now(), dias, hoy, clientes, serie, desde: this.consDesde.v };
    if (this.consC.por.size >= 8) this.consC.por.clear();   // tope de memoria: nadie pide 60 variantes distintas
    this.consC.por.set(dias, out);
    return out;
  }
  consumoCliente(u, ip, nom) {
    this.consumoPermiso(u);
    const k = /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? ip : String(nom || '').slice(0, 80);
    if (!k) return { dias: [] };
    return { k, dias: this.q('SELECT d, bi, bo, pk FROM cons_dia WHERE k=? ORDER BY d DESC LIMIT 60', k) };
  }
  /* tiempo caído (ms) de un k dentro de [desde, hasta], contando la caída que sigue abierta */
  caidoMs(k, desde, hasta, ahora) {
    let tot = 0, nro = 0;
    for (const e of this.q('SELECT ts, dur FROM evt WHERE k=? AND (dur IS NULL OR ts+dur>=?) AND ts<=? ORDER BY ts', k, desde, hasta)) {
      const fin = e.dur == null ? ahora : e.ts + e.dur;
      tot += Math.max(0, Math.min(fin, hasta) - Math.max(e.ts, desde)); if (e.ts >= desde) nro++;
    }
    return { ms: tot, n: nro };
  }
  caidasVer(u) {
    if (u.role !== 'admin' && !effPerms(u).red) throw httpErr(403, 'Tu usuario no puede ver las caídas.', 'permission_denied');
    const ahora = Date.now(), tec = u.role === 'tecnico', D = 864e5, ind = this.oltIndice(), dia = ts => arTime(ts).fecha;
    const nodos = tec ? [] : this.q("SELECT * FROM est WHERE k>='N:' AND k<'N;' ORDER BY k").map(f => {
      const n = f.k.slice(2), c7 = this.caidoMs(f.k, ahora - 7 * D, ahora, ahora), c30 = this.caidoMs(f.k, ahora - 30 * D, ahora, ahora), b0 = Math.floor(ahora / 6e5), pm = new Map(this.q('SELECT * FROM nodomin WHERE n=? AND b>?', n, b0 - 144).map(r => [r.b, r]));
      const tira = []; for (let b = b0 - 143; b <= b0; b++) { const r = pm.get(b); tira.push(r ? Math.round(100 * (r.sent - r.rec) / r.sent) : -1); }
      const ult = this.q('SELECT ts, dur FROM evt WHERE k=? ORDER BY ts DESC LIMIT 8', f.k).map(e => ({ ts: e.ts, dur: e.dur }));
      const r1 = this.q1('SELECT SUM(msum) s, SUM(mcnt) c FROM nodomin WHERE n=? AND b>?', n, b0 - 6);
      const vistoDesde = this.q1('SELECT MIN(b) b FROM nodomin WHERE n=?', n);
      const ventana = vistoDesde && vistoDesde.b != null ? Math.min(7 * D, ahora - vistoDesde.b * 6e5) : 0;
      return { n, on: f.on_, desde: f.desde, visto: f.ts, disp7: ventana > 0 ? Math.max(0, Math.round(1000 * (1 - c7.ms / ventana)) / 10) : null, caidas7: c7.n, caidas30: c30.n, min7: Math.round(c7.ms / 6e4), tira, ult, ms: r1 && r1.c ? Math.round(10 * r1.s / r1.c) / 10 : null };
    });
    const dias = []; for (let i = 13; i >= 0; i--) dias.push(dia(ahora - i * D));
    const porDia = new Map(dias.map(d => [d, 0])), cuenta = new Map();
    for (const e of this.q("SELECT k, ts, dur FROM evt WHERE k NOT LIKE 'N:%' AND k NOT LIKE 'C:%' AND ts>?", ahora - 14 * D)) {
      const d = dia(e.ts); if (porDia.has(d)) porDia.set(d, porDia.get(d) + 1);
      if (e.ts > ahora - 7 * D) { const a = cuenta.get(e.k) || { n: 0, ms: 0 }; a.n++; a.ms += (e.dur == null ? ahora - e.ts : e.dur); cuenta.set(e.k, a); }
    }
    const nom = new Map(this.q('SELECT k, name, port FROM onus').map(o => [o.k, o]));
    const ficha = k => { const c = ind.mapa.get(k), o = nom.get(k) || {}; return { k, port: o.port || '', name: o.name || '', cid: c ? c.id : null, cn: c ? c.nombre : null }; };
    const top = [...cuenta].sort((a, b) => b[1].n - a[1].n || b[1].ms - a[1].ms).slice(0, 12).map(([k, a]) => ({ ...ficha(k), caidas: a.n, min: Math.round(a.ms / 6e4) }));
    const hoy = this.q("SELECT k, desde FROM est WHERE on_=0 AND k NOT LIKE 'N:%' AND k NOT LIKE 'C:%' ORDER BY desde").slice(0, 30).map(f => ({ ...ficha(f.k), desde: f.desde }));
    const tot = this.q1("SELECT COUNT(*) c, SUM(on_=0) off FROM est WHERE k NOT LIKE 'N:%' AND k NOT LIKE 'C:%'");
    /* al técnico no se le muestra el total de ONU ni las que no tienen cliente: solo las caídas que puede atender */
    const conCliente = a => tec ? a.filter(x => x.cid) : a;
    /* clientes con ping a su IP (las filas «C:» de est; se piden por rango de clave para leer solo esas). Sin nombres: la app los busca entre sus clientes */
    const cm = this.clientesEnMemoria(), cv = this.q1("SELECT v FROM meta WHERE k='clivisto'");
    const clientes = { medidos: cm.on.length + cm.off.length, visto: cv ? Number(cv.v) || null : null, caidos: cm.off.slice().sort((a, b) => a[1] - b[1]).slice(0, 300).map(f => ({ id: f[0], desde: f[1] })) };
    return { ahora, nodos, clientes, onus: { total: tec ? null : (tot ? tot.c : 0), caidas: tec ? conCliente(hoy).length : (tot ? tot.off || 0 : 0), dias: dias.map(d => ({ d, n: porDia.get(d) })), top: conCliente(top), ahoraCaidas: conCliente(hoy) } };
  }
  oltClienteDe(cid) {
    for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'clientes')) {
      let d; try { d = JSON.parse(r.data); } catch (e) { continue; }
      const c = d && d.items && d.items[cid];
      if (isPlain(c)) return c.id ? c : { ...c, id: cid };
    }
    return null;
  }
  oltPermiso(u) { if (u.role !== 'admin' && !effPerms(u).ubicacion && !effPerms(u).red) throw httpErr(403, 'Tu usuario no puede ver ni cargar la señal de la ONU.', 'permission_denied'); }
  oltCliente(u, cid, q) {
    this.oltPermiso(u);
    const c = this.oltClienteDe(String(cid || ''));
    if (!c) throw httpErr(404, 'No se encontró el cliente.');
    const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), cfg = this.oltCfg();
    const mapa = this.oltMapa(), sn = this.oltSnDe(c, mapa);
    const l1 = sn ? this.q1('SELECT * FROM onus WHERE k=?', sn) : null, l2 = this.q1('SELECT * FROM onus WHERE k=?', 'CLI' + c.id);
    const o = l1 && l2 ? (l1.ts >= l2.ts ? l1 : l2) : (l1 || l2);
    const hist = sn ? this.histONU(sn) : null, fl = this.oltFalloRaw(), qq = norm(q), fx = sn ? fl[sn] : (qq.length >= 4 ? fl['Q' + qq] : null);
    const hit = !sn && qq.length >= 4 ? Object.keys(mapa).filter(k => k.endsWith(qq)) : [];   /* la ONU que el técnico está buscando por el final de la serie, si ya apareció */
    return { fallo: fx && fx.ts > Date.now() - 300e3 ? { ts: fx.ts, motivo: fx.motivo } : null, hallada: hit.length === 1 ? { sn: hit[0], port: mapa[hit[0]] || '' } : null, umbral: cfg.umbral, sn: sn || null, port: (o && o.port && o.est !== 'manual' ? o.port : '') || (sn && mapa[sn]) || '', rx: o && !this.oltSinDato(o) ? o.rx : null, est: o ? o.est : '', ts: o ? o.ts : null, manual: !!(o && o.est === 'manual'), por: o && o.est === 'manual' ? o.name : '', hist, leido: Number(this.oltRaw().visto) || null, nodo: u.role === 'tecnico' ? null : this.histNodoDe(c), cli: this.histClienteDe(c) };   /* leido = última lectura completa de la OLT (cada 12 h): de cuándo es el estado de la ONU */
  }
  /* caídas de una ONU en los últimos 14 días: cuántas, cuánto tiempo en total, las últimas y si está caída ahora */
  histONU(sn) {
    const ahora = Date.now(), f = this.q1('SELECT * FROM est WHERE k=?', sn);
    if (!f) return null;
    const c = this.caidoMs(sn, ahora - 14 * 864e5, ahora, ahora);
    return { on: f.on_ === 1, desde: f.desde, caidas: c.n, min: Math.round(c.ms / 6e4), ult: this.q('SELECT ts, dur FROM evt WHERE k=? ORDER BY ts DESC LIMIT 12', sn).map(e => ({ ts: e.ts, dur: e.dur })) };
  }
  /* el nodo (torre o router con ping cada minuto) del que cuelga un cliente por antena. El nodo del cliente («FM», «NODO LEO») se compara con el medido («FM04», «LEO06»)
     sin números ni la palabra NODO. Si no hay coincidencia clara, no se muestra nada. Solo para quien ve la red: el técnico no recibe datos de infraestructura. */
  histNodoDe(c) {
    const nm = v => String(v || '').toUpperCase().replace(/NODO/g, '').replace(/[^A-Z]/g, ''), want = nm(c.nodo);
    if (want.length < 2 || String(c.tec || '') === 'fibra') return null;
    const f = this.q("SELECT * FROM est WHERE k>='N:' AND k<'N;'").find(x => nm(x.k.slice(2)) === want);
    if (!f) return null;
    const ahora = Date.now(), c7 = this.caidoMs(f.k, ahora - 7 * 864e5, ahora, ahora);
    return { n: f.k.slice(2), on: f.on_, desde: f.desde, caidas7: c7.n, min7: Math.round(c7.ms / 6e4), ult: this.q('SELECT ts, dur FROM evt WHERE k=? ORDER BY ts DESC LIMIT 12', f.k).map(e => ({ ts: e.ts, dur: e.dur })) };
  }
  /* caídas del propio cliente (ping a su IP, ver clientesEstado): si está sin respuesta ahora, desde cuándo, y las últimas. null = todavía no se lo midió */
  histClienteDe(c) {
    const k = 'C:' + c.id, f = this.q1('SELECT * FROM est WHERE k=?', k);
    if (!f) return null;
    const ahora = Date.now(), c14 = this.caidoMs(k, ahora - 14 * 864e5, ahora, ahora), v = this.q1("SELECT v FROM meta WHERE k='clivisto'");
    return { ip: String(c.ip || '').trim(), via: f.miss === 7 ? 'trafico' : 'ping', on: f.on_, desde: f.desde, caidas: c14.n, min: Math.round(c14.ms / 6e4), visto: v ? Number(v.v) || null : null, ult: this.q('SELECT ts, dur FROM evt WHERE k=? ORDER BY ts DESC LIMIT 12', k).map(e => ({ ts: e.ts, dur: e.dur })) };
  }
  oltMedida(u, b) {
    this.oltPermiso(u);
    const c = this.oltClienteDe(String(b.cid || ''));
    if (!c) throw httpErr(404, 'No se encontró el cliente.');
    const n = typeof b.rx === 'string' ? parseFloat(b.rx.replace(',', '.')) : b.rx;
    if (typeof n !== 'number' || !isFinite(n) || n >= 0 || n <= -60) throw httpErr(400, 'La potencia va en dBm y es negativa, por ejemplo -22,5.');
    const rx = Math.round(n * 100) / 100, norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), mapa = this.oltMapa(), sn = this.oltSnDe(c, mapa), k = sn.length >= 6 ? sn : 'CLI' + c.id;
    const por = String(u.nombre || u.usuario || '').slice(0, 40), ahora = Date.now(), umbral = this.oltCfg().umbral;
    this.sql.exec('INSERT OR REPLACE INTO onus(k,rx,tx,est,port,name,ts) VALUES(?,?,?,?,?,?,?)', k, rx, null, 'manual', String((sn && mapa[sn]) || '').slice(0, 20), por, ahora);
    /* Un cliente puede tener asociadas dos ONU (la de su ficha y otra vinculada por nombre o a mano). La medida se guarda en la de la ficha, pero la lista de
       «Con mala señal» muestra la otra: si siguiera con su lectura vieja, el técnico mediría bien y la alerta no se iría. Se reemplaza solo la que figuraba mala. */
    const { mapa: im, porId } = this.oltIndice();
    for (const o of this.q('SELECT k, rx, tx FROM onus WHERE k<>?', k)) {
      if (o.rx == null || o.rx >= umbral) continue;
      const cc = this.oltDeOnu(o, im, porId);
      if (cc && cc.id === c.id) this.sql.exec("UPDATE onus SET rx=?, tx=NULL, est='manual', name=?, ts=? WHERE k=?", rx, por, ahora, o.k);
    }
    return { ok: true, rx, mala: rx < umbral };
  }
  /* La OLT contesta -30 dBm de Rx y de Tx a la vez cuando la ONU no devolvió potencia real (una ONU en línea no transmite a -30): es una lectura sin datos, no mala señal. */
  oltSinDato(o) { return o.rx != null && o.rx <= -30 && o.tx != null && o.tx <= -30; }
  /* serie de ONU → cliente (por el campo Equipo, el comodato y los vínculos hechos a mano) */
  oltIndice() {
    const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), mapa = new Map(), porId = new Map();
    const alta = (k, c) => { if (k.length >= 6 && !mapa.has(k)) mapa.set(k, c); };
    for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'clientes')) {
      let d; try { d = JSON.parse(r.data); } catch (e) { continue; }
      for (const [cid, c0] of Object.entries((d && d.items) || {})) {
        if (!isPlain(c0) || c0.estado === 'baja') continue;
        const c = c0.id ? c0 : { ...c0, id: cid };
        porId.set(c.id, c);
        alta(norm(c.equipo), c);
        for (const e of (Array.isArray(c.comodato) ? c.comodato : [])) if (isPlain(e) && /onu/i.test(String(e.t || ''))) alta(norm(e.s), c);
      }
    }
    for (const [cid, sn] of Object.entries(this.oltVinc())) { const c = porId.get(cid); if (c) alta(sn, c); }
    return { mapa, porId };
  }
  /* a qué cliente pertenece una ONU leída (por la serie, el comodato, un vínculo hecho a mano o una medida cargada a mano) */
  oltDeOnu(o, mapa, porId) { return (o.k.startsWith('CLI') && porId.get(o.k.slice(3))) || mapa.get(o.k) || (o.k.length >= 8 ? onuAprox([...mapa], o.k, e => e[0])?.[1] : null) || null; }
  /* Para cada ONU sin cliente: qué clientes pueden ser, DESCARTANDO a los que ya tienen su ONU (serie en la ficha, ONU del comodato, vínculo hecho a mano o ya cruzados con una ONU que hoy lee la OLT).
     Cuenta el parecido del nombre que tiene la ONU en la OLT con el de la ficha, que el cliente sea del mismo PON (su IP 10.20.4P.x, o el nodo de la ficha), que el final de su IP sea el número de la ONU
     en ese PON (10.20.43.46 ↔ puerto 3/46: suele coincidir, no siempre) y que sea el único cliente del PON sin ONU. Devuelve hasta 3 por ONU y, por PON, cuántas ONU y cuántos clientes quedan sin pareja. */
  oltCandidatos(suelta, lista, porId) {
    const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), vinc = this.oltVinc(), conOnu = new Set(lista.filter(o => o.cid).map(o => o.cid));
    const ponDe = c => {
      const m = /10\.20\.4([1-8])\.(\d+)/.exec(String(c.ip || ''));
      if (m) return { pon: +m[1], n: +m[2], ip: m[0] };
      const nd = /^PON[_ -]?(\d+)/i.exec(String(c.nodo || ''));
      return { pon: nd ? +nd[1] : 0, n: 0, ip: String(c.ip || '').split(/[\s,;\/]+/)[0] || '' };
    };
    const pool = [];
    for (const c of porId.values()) {
      if (conOnu.has(c.id) || vinc[c.id] || norm(c.equipo).length >= 6 || (Array.isArray(c.comodato) ? c.comodato : []).some(e => isPlain(e) && /onu/i.test(String(e.t || '')) && norm(e.s).length >= 6)) continue;
      pool.push({ id: c.id, nombre: String(c.nombre || ''), dir: [c.dir, c.loc].filter(Boolean).join(', '), t: this.oltToks(c.nombre, true), ...ponDe(c) });
    }
    const porPon = new Map(), onuPon = new Map();
    for (const c of pool) if (c.pon) porPon.set(c.pon, (porPon.get(c.pon) || 0) + 1);
    const info = suelta.map(o => { const m = /^(\d+)\/(\d+)$/.exec(o.port || ''); return { o, pon: m ? +m[1] : 0, id: m ? +m[2] : 0 }; });
    for (const x of info) if (x.pon) onuPon.set(x.pon, (onuPon.get(x.pon) || 0) + 1);
    const palabras = (ot, ct) => { const usadas = new Set(); let n = 0; for (const a of ot) { const j = ct.findIndex((b, i) => !usadas.has(i) && this.oltPalabra(a, b)); if (j >= 0) { usadas.add(j); n++; } } return n; };
    const cand = {};
    for (const x of info) {
      const ot = this.oltToks(x.o.name, true), res = [];
      for (const c of pool) {
        const h = ot.length && c.t.length ? palabras(ot, c.t) : 0, nombre = h ? 0.6 * h / ot.length + 0.4 * h / c.t.length : 0;
        const mismo = !!x.pon && c.pon === x.pon, otro = !!x.pon && !!c.pon && c.pon !== x.pon, ipOk = mismo && c.n > 0 && c.n === x.id;
        if (otro && nombre < 0.8) continue;                       /* su IP es de otro PON: solo si el nombre es casi igual (puede que la ficha tenga la IP vieja) */
        const unico = mismo && porPon.get(x.pon) === 1 && onuPon.get(x.pon) === 1;
        if (!(nombre >= 0.4 || ipOk || unico)) continue;
        const sc = nombre + (ipOk ? 0.35 : 0) + (mismo ? 0.15 : 0) + (unico ? 0.3 : 0) - (otro ? 0.2 : 0), m = [];
        if (nombre >= 0.95) m.push('mismo nombre'); else if (nombre >= 0.4) m.push('nombre parecido');
        if (ipOk) m.push('su IP termina en ' + c.n + ', el número de la ONU');
        if (unico) m.push('el único del PON ' + x.pon + ' sin ONU');
        else if (mismo && !ipOk && !nombre) m.push('del PON ' + x.pon);
        if (otro) m.push('su IP es del PON ' + c.pon);
        res.push({ sc, cid: c.id, n: c.nombre.slice(0, 60), ip: c.ip, dir: c.dir.slice(0, 60), m: m.join(' · ') });
      }
      res.sort((a, b) => b.sc - a.sc || a.n.localeCompare(b.n));
      if (res.length) cand[x.o.k] = res.slice(0, 3).map(({ sc, ...r }) => r);
    }
    const desc = {};
    for (const [pon, n] of onuPon) desc[pon] = { onus: n, clientes: porPon.get(pon) || 0 };
    /* lista del descarte: los clientes sin ONU de cada PON que tiene alguna ONU suelta (por el final de la IP, que sigue el orden en que se instalaron) */
    const sinOnu = {};
    for (const c of pool) if (c.pon && onuPon.has(c.pon)) (sinOnu[c.pon] = sinOnu[c.pon] || []).push({ cid: c.id, n: c.nombre.slice(0, 60), ip: c.ip, ipn: c.n, dir: c.dir.slice(0, 60) });
    for (const l of Object.values(sinOnu)) l.sort((a, b) => (a.ipn || 1e3) - (b.ipn || 1e3) || a.n.localeCompare(b.n));
    return { cand, desc, sinOnu };
  }
  oltVer(u, vec) {
    if (u.role !== 'admin' && !effPerms(u).red) throw httpErr(403, 'Tu usuario no puede ver la señal de las ONU.', 'permission_denied');
    const cfg = this.oltCfg(), norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), { mapa, porId } = this.oltIndice();
    const lista = this.q('SELECT * FROM onus').map(o => {
      const c = this.oltDeOnu(o, mapa, porId);
      const sd = this.oltSinDato(o);
      return { k: o.k, rx: sd ? null : o.rx, tx: sd ? null : o.tx, est: o.est, port: o.port, ts: o.ts, cid: c ? c.id : null, cn: c ? c.nombre : null, cd: c ? [c.dir, c.loc].filter(Boolean).join(', ') : null };
    });
    /* Una ONU que no apareció en las dos últimas lecturas completas (18 h) está apagada o la sacaron: su última potencia ya no es de hoy,
       así que no cuenta como «mala señal» (las caídas se ven en su propia gráfica) y en «ONU sin cliente» se marca como sin lectura. */
    const lim = cfg.visto ? cfg.visto - (Number(this.env.ONU_VIEJA_MS) || 18 * 36e5) : 0, viejaH = o => (lim && o.ts < lim) ? Math.max(1, Math.round((cfg.visto - o.ts) / 36e5)) : 0;
    const mala = lista.filter(o => o.rx != null && o.rx < cfg.umbral && !viejaH(o)).sort((a, b) => a.rx - b.rx);
    const sin = lista.filter(o => !o.cid);
    const nom = new Map(this.q("SELECT k, name FROM onus").map(o => [o.k, o.name]));
    /* Para las ONU que no son de ningún cliente: quiénes están cerca en el mismo PON (el OLT da los números de ONU en el orden en que se van conectando,
       así que las vecinas ayudan a ubicar de quién es). Solo si la pantalla lo pide (?vec=1) y nunca para el técnico. */
    let vecinas, cand, desc, sinOnu;
    if (vec && u.role !== 'tecnico') {
      ({ cand, desc, sinOnu } = this.oltCandidatos(sin.filter(o => !o.k.startsWith('CLI')).map(o => ({ k: o.k, port: o.port, name: nom.get(o.k) || '' })), lista, porId));
      vecinas = {};
      const porPon = new Map();
      for (const o of lista) { const m = /^(\d+)\/(\d+)$/.exec(o.port || ''); if (m && o.cid) { const l = porPon.get(m[1]) || []; l.push([+m[2], o.cn, o.cd]); porPon.set(m[1], l); } }
      for (const o of lista.filter(x => !x.cid && x.port)) {
        const m = /^(\d+)\/(\d+)$/.exec(o.port); if (!m) continue;
        const cerca = (porPon.get(m[1]) || []).filter(x => Math.abs(x[0] - +m[2]) <= 3).sort((a, b) => a[0] - b[0]);
        if (cerca.length) vecinas[o.port] = cerca;
      }
    }
    return { lector: this.oltLectorEstado(), vec: vecinas, cand, desc, sinOnu, umbral: cfg.umbral, visto: cfg.visto, tok: cfg.tok, total: lista.length, malas: mala.length, lista: mala, sinCliente: sin.length,
      sin: u.role === 'tecnico' ? [] : sin.filter(o => !o.k.startsWith('CLI')).map(o => ({ k: o.k, rx: viejaH(o) ? null : o.rx, port: o.port, name: nom.get(o.k) || '', sinLectura: viejaH(o) || undefined })).sort((x, y) => (x.name || '~').localeCompare(y.name || '~')) };
  }

  /* ===== Ventas de otra actividad (mismo CUIT, otro punto de venta): factura suelta, sin clientes, caja ni cobranzas de internet.
     Se guardan aparte (tabla meta, clave 'ventas'): no se mezclan con ningún informe del sistema de internet. */
  ventasLista() { const r = this.q1("SELECT v FROM meta WHERE k='ventas'"); try { const a = r ? JSON.parse(r.v) : []; return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  async ventaEmitir(b) {
    const c = this.arcaCfg(), em = this.arcaEmisor();
    if (!c.priv || !c.cert) throw httpErr(400, 'La factura electrónica todavía no está configurada (Ajustes → Factura ARCA).');
    if (!c.pv2) throw httpErr(400, 'Falta el punto de venta de la otra actividad (Ajustes → Factura ARCA).');
    if (em.cuit.length !== 11) throw httpErr(400, 'Falta el CUIT en Ajustes → Recibo.');
    const lista = this.ventasLista(), nc = typeof b.nc === 'string' && b.nc ? b.nc : null;
    let orig = null;
    if (nc) { orig = lista.find(x => x.id === nc); if (!orig || orig.nc) throw httpErr(409, 'Esa venta no existe o ya tiene su nota de crédito.'); }
    const total = nc ? orig.fe.total : Math.round((Number(b.monto) || 0) * 100) / 100;
    if (!(total > 0) || total > 1e9) throw httpErr(400, 'El importe no es válido.');
    if (this.arcaOcupado && Date.now() - this.arcaOcupado < 90e3) throw httpErr(409, 'Se está emitiendo otra factura. Esperá unos segundos y probá de nuevo.');
    this.arcaOcupado = Date.now();
    try {
      let docNro = String(b.docNro || '').replace(/\D/g, ''), docTipo = 99, condIva = 5;
      if (docNro.length === 11) docTipo = 80; else if (docNro.length >= 7 && docNro.length <= 8) docTipo = 96; else docNro = '0';
      if (nc) { docTipo = orig.fe.docTipo; docNro = String(orig.fe.docNro); condIva = orig.fe.condIva; }
      else if (docTipo === 80) {
        /* una persona con CUIL/CUIT puede ser consumidor final: sale Factura B con su DNI (el que lleva adentro el CUIL) */
        if (Number(b.condIva) === 5) {
          /* consumidor final identificado: una persona sale con su DNI (el que lleva el CUIL); cualquier otro CUIT (una empresa, por ejemplo) sale con el CUIT; siempre Factura B */
          const dni = ARCA.dniDeCuil(docNro);
          if (dni) { docTipo = 96; docNro = dni; } else if (!ARCA.cuitValido(docNro)) throw httpErr(400, 'El CUIT no es válido: revisalo.');
          condIva = 5;
        } else condIva = [1, 4, 6, 7].includes(Number(b.condIva)) ? Number(b.condIva) : 1;
      }
      const nombre = nc ? orig.fe.nombre : String(b.nombre || 'Consumidor final').replace(/[<>]/g, '').trim().slice(0, 100) || 'Consumidor final';
      const tipo = nc ? (orig.fe.tipo === 1 ? 3 : 8) : (docTipo === 80 && (condIva === 1 || (condIva === 6 && Number(b.tipo) === 1)) ? 1 : 6);
      const CV = { contado: 'Contado', transferencia: 'Transferencia Bancaria', debito: 'Tarjeta de Débito', credito: 'Tarjeta de Crédito' };
      const m = nc ? orig.fe.pago.m : (CV[b.pago] ? b.pago : 'contado');
      const pago = nc ? orig.fe.pago : { m, tarj: m === 'debito' || m === 'credito' ? String(b.tarj || '').replace(/[<>]/g, '').trim().slice(0, 30) : '', u4: m === 'debito' || m === 'credito' ? String(b.u4 || '').replace(/\D/g, '').slice(-4) : '' };
      const det = nc ? orig.fe.det : (String(b.det || '').replace(/[<>]/g, '').trim().slice(0, 100) || 'VENTA');
      const hoy = arTime(Date.now()).fecha, urls = this.arcaUrls(c), t = await this.arcaTicket(c);
      const r = await ARCA.emitir(urls, t, em.cuit, { tipo, pv: c.pv2, concepto: 1, docTipo, docNro, condIva, fecha: hoy, total, asociado: nc ? { tipo: orig.fe.tipo, pv: orig.fe.pv, nro: orig.fe.nro } : null });
      const fe = { tipo, pv: c.pv2, nro: r.nro, cae: r.cae, vto: r.vto, fecha: hoy, total: r.total, neto: r.neto, iva: r.iva, docTipo, docNro, condIva, nombre, cuit: em.cuit, conc: 1, det, pago, cv: CV[m], amb: c.amb || 'homo' };
      const fila = nc ? Object.assign(orig, { nc: fe }) : { id: 'v' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36), fe, por: '' };
      const nueva = nc ? lista : [fila].concat(lista).slice(0, 2000);
      this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('ventas',?)", JSON.stringify(nueva));
      this.snapshotSoon();
      return { ok: true, venta: fila };
    } catch (e) {
      if (e && e.status) throw e;
      throw httpErr(e && e.rechazo ? 422 : 502, (e && e.message) || 'No se pudo emitir la factura.');
    } finally { this.arcaOcupado = 0; }
  }
  /* anota el estado del aviso en los cobros del recibo y se lo avisa a las pantallas abiertas */
  waMarcar(docId, ks, wa) {
    let seq = 0;
    this.tx(() => {
      const d = this.readDoc('pagos', docId);
      if (!d || !isPlain(d.items)) return;
      let hay = false;
      for (const k of ks) if (isPlain(d.items[k])) { d.items[k].wa = wa; hay = true; }
      if (!hay) return;
      this.putDoc('pagos', docId, JSON.stringify(d));
      this.SEQ++; seq = this.SEQ;
    });
    if (!seq) return;
    const patch = { items: {} };
    for (const k of ks) patch.items[k] = { wa };
    this.broadcastDoc('pagos', docId, 'merge', patch, seq);
  }
  /* manda el recibo de un cobro (o de varios del mismo recibo) y deja anotado cómo salió */
  async waRecibo(docId, ks, manual) {
    const cfg = this.waConfig();
    const d = this.readDoc('pagos', docId), its = ks.map(k => d && isPlain(d.items) ? d.items[k] : null).filter(isPlain);
    if (!cfg) return { e: 'error', err: 'El WhatsApp automático no está configurado.' };
    if (!its.length) return { e: 'error', err: 'No se encontró el cobro.' };
    const vivos = its.filter(i => !i.anulado);
    const now = Date.now(), fin = (e, o) => { const wa = Object.assign({ e, ts: Date.now(), tel: null, err: null, id: null, n: 0 }, o); this.waMarcar(docId, ks, wa); return wa; };
    if (!vivos.length) return fin('error', { err: 'El recibo está anulado: no se envía.' });
    /* recibo de una cuenta con varios servicios: sale a nombre de la cuenta principal y al WhatsApp de ella (o, si no tiene, al de algún servicio) */
    const mie = this.clienteDe(vivos[0].c), ids = new Set(vivos.map(i => i.c)), cab = mie && mie.cuenta && ids.size > 1 ? this.clienteDe(mie.cuenta) : null;
    const cl = cab || mie, tels = [];
    if (cab) { tels.push(cab.tel, cab.tel2); for (const id of ids) { const s = this.clienteDe(id); if (s) tels.push(s.tel, s.tel2); } } else tels.push(cl && cl.tel, cl && cl.tel2);
    let to = '';
    for (const t of tels) { to = waNumero(t); if (to) break; }
    if (!to) return fin('sin_tel', { err: !cl ? 'No se encontró al cliente.' : (cl.tel || cl.tel2) ? 'El teléfono del cliente no sirve para WhatsApp (tiene que tener el código de área, sin 0 ni 15).' : 'El cliente no tiene teléfono cargado.' });
    if (!this.waCupo(to, manual)) return fin('error', { tel: to, err: 'Se llegó al máximo de avisos por WhatsApp de hoy para este número. Probá mañana o mandalo a mano.' });
    this.waMarcar(docId, ks, { e: 'pendiente', ts: now, tel: to, err: null, id: null, n: 0 });
    const total = vivos.reduce((t, i) => t + (Number(i.monto) || 0), 0), conc = [...new Set(vivos.map(i => WA_CONC[i.concepto] || 'Pago'))].join(', ');
    const vars = [waTxt(String(cl.nombre || '').split(/\s+/).slice(0, 3).join(' '), 60), pesos(total), waTxt(conc, 60), waTxt(vivos[0].recibo, 40), dmyAR(vivos[0].fecha)];
    let r = null, n = 0;
    while (n < 3) {
      r = await this.waLlamar(cfg, to, vars); n++;
      if (r.ok || !r.temp || n >= 3) break;
      await new Promise(res => setTimeout(res, cfg.retryMs * (n === 1 ? 1 : 3)));
    }
    return r.ok ? fin('enviado', { tel: to, id: r.id, n }) : fin('error', { tel: to, err: r.error, n });
  }
  /* en segundo plano: el cobro ya está guardado y el técnico no espera a WhatsApp */
  waAvisar(docId, keys) {
    (async () => {
      try {
        const d = this.readDoc('pagos', docId), by = {};
        for (const k of keys) { const it = d && isPlain(d.items) ? d.items[k] : null; if (isPlain(it)) (by[it.recibo || k] = by[it.recibo || k] || []).push(k); }
        for (const ks of Object.values(by)) await this.waRecibo(docId, ks, false);
      } catch (e) { console.error('Aviso por WhatsApp falló:', e && e.message); }
    })();
  }
  /* los cobros de un recibo, tal como están guardados: [{ doc, keys }] */
  waBuscar(recibo) {
    if (!/^[A-Za-z0-9-]{4,40}$/.test(String(recibo || ''))) return [];
    const key = '"recibo":' + JSON.stringify(recibo), out = [];
    for (const r of this.q('SELECT id,data FROM docs WHERE coll=? AND data LIKE ?', 'pagos', '%' + key + '%')) {
      const its = JSON.parse(r.data).items || {}, keys = Object.keys(its).filter(k => isPlain(its[k]) && its[k].recibo === recibo);
      if (keys.length) out.push({ doc: r.id, keys });
    }
    return out;
  }
  /* la oficina reintenta (o repite) el aviso de un recibo, o de todos los que fallaron en los últimos días */
  async waReenviar(u, body) {
    const p = effPerms(u);
    if (u.role !== 'admin' && !p.cobrar && !p.caja) throw httpErr(403, 'Tu usuario no puede reenviar recibos.', 'permission_denied');
    if (!this.waConfig()) throw httpErr(409, 'El WhatsApp automático no está configurado.', 'failed_precondition');
    const b = isPlain(body) ? body : {};
    if (b.todos === true) {
      const desde = ymd(Date.now() - 14 * 864e5), lotes = [];
      const docs = [];
      for (const y of new Set([desde.slice(0, 4), ymd().slice(0, 4)])) docs.push(...this.q('SELECT id,data FROM docs WHERE coll=? AND id LIKE ? ORDER BY id DESC', 'pagos', y + '-%'));
      for (const r of docs) {
        const its = JSON.parse(r.data).items || {}, by = {};
        for (const k of Object.keys(its)) {
          const it = its[k];
          if (!isPlain(it) || it.anulado || !isPlain(it.wa) || it.fecha < desde) continue;
          if (it.wa.e === 'error' || (it.wa.e === 'pendiente' && Date.now() - (it.wa.ts || 0) > 5 * 60e3)) (by[it.recibo || k] = by[it.recibo || k] || []).push(k);
        }
        for (const ks of Object.values(by)) lotes.push({ doc: r.id, keys: ks });
      }
      const hechos = lotes.slice(0, 25);
      let ok = 0;
      for (const l of hechos) { const wa = await this.waRecibo(l.doc, l.keys, true); if (wa.e === 'enviado') ok++; }
      return { ok: true, intentados: hechos.length, enviados: ok, quedan: Math.max(0, lotes.length - hechos.length) };
    }
    const hay = this.waBuscar(b.recibo);
    if (!hay.length) throw httpErr(404, 'No se encontró el recibo.');
    const wa = await this.waRecibo(hay[0].doc, hay[0].keys, true);
    return { ok: wa.e === 'enviado', wa };
  }
  /* estado del WhatsApp automático (solo el administrador) */
  waEstado() {
    const cfg = this.waConfig(), a = this.readDoc('ajustes', 'general') || {};
    const r = this.q1('SELECT v FROM meta WHERE k=?', 'wa:' + ymd());
    let hoy = 0;
    try { hoy = r ? Number(JSON.parse(r.v).t) || 0 : 0; } catch (e) { hoy = 0; }
    return { configurado: !!cfg, auto: a.waAuto !== false, plantilla: cfg ? cfg.tpl : String(this.env.WA_TEMPLATE || 'recibo_cobro'), idioma: cfg ? cfg.lang : String(this.env.WA_LANG || 'es_AR'), hoy };
  }
  /* mensaje de prueba al número que elige el administrador (con datos de ejemplo) */
  async waPrueba(body) {
    const cfg = this.waConfig();
    if (!cfg) throw httpErr(409, 'Todavía no está cargada la conexión con WhatsApp en Cloudflare.', 'failed_precondition');
    const to = waNumero(isPlain(body) ? body.tel : '');
    if (!to) throw httpErr(400, 'Escribí un número de celular con código de área, sin 0 ni 15 (por ejemplo 3844 56-2605).');
    if (!this.waCupo(to, true)) throw httpErr(429, 'Se llegó al máximo de mensajes de hoy.');
    const r = await this.waLlamar(cfg, to, ['Prueba', pesos(1), 'Mensaje de prueba', 'R-PRUEBA', dmyAR(ymd())]);
    if (!r.ok) throw httpErr(422, 'WhatsApp no aceptó el mensaje: ' + r.error);
    return { ok: true };
  }

  /* ----- tiempo real (SSE) ----- */
  /* todas las pantallas conectadas: WebSocket (el servidor puede dormirse y despierta cuando hay algo que avisar) + las versiones viejas por SSE */
  conexiones() {
    const out = [];
    try { for (const ws of this.ctx.getWebSockets()) { const a = ws.deserializeAttachment(); if (a && a.uid) out.push({ ws, uid: a.uid, dev: a.dev || null }); } } catch (e) { /* sin WebSocket */ }
    for (const s of this.streams) out.push(s);
    return out;
  }
  sse(s, event, data) {
    if (s.ws) { try { s.ws.send(JSON.stringify({ e: event, d: data })); } catch (e) { this.endStream(s); } return; }
    try {
      if (s.c.desiredSize !== null && s.c.desiredSize < -300) throw new Error('lento');
      s.c.enqueue(enc.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'));
    } catch (e) { this.endStream(s); }
  }
  endStream(s) { if (s.ws) { try { s.ws.close(1000, 'fin'); } catch (e) { /* ya estaba cerrado */ } return; } this.streams.delete(s); try { s.c.close(); } catch (e) { /* ya estaba cerrado */ } }
  webSocketMessage() { /* nada: el «ping» se contesta solo y el servidor no recibe órdenes por acá */ }
  webSocketClose(ws, code) { try { ws.close(code && code !== 1005 && code !== 1006 ? code : 1000, 'fin'); } catch (e) { /* ya estaba cerrado */ } }
  webSocketError(ws) { try { ws.close(1011, 'error'); } catch (e) { /* ya estaba cerrado */ } }
  broadcastDoc(coll, id, op, data, seq, activacion) {
    for (const s of this.conexiones()) {
      const u = this.USERS.get(s.uid);
      if (!u || !u.activo) continue;
      const v = this.viewData(u, effPerms(u), coll, id, data, activacion);
      if (v == null) continue;
      this.sse(s, 'doc', { seq, coll, id, op, data: v });
    }
  }
  broadcastPerfiles() {
    const row = this.q1('SELECT data FROM docs WHERE coll=? AND id=?', 'ajustes', 'general');
    this.SEQ++;
    this.broadcastDoc('ajustes', 'general', 'set', row ? JSON.parse(row.data) : {}, this.SEQ);
  }
  pushMe(uid) {
    const u = this.USERS.get(uid);
    for (const s of this.conexiones()) if (s.uid === uid) {
      if (!u || !u.activo) { this.sse(s, 'kick', {}); this.endStream(s); } else this.sse(s, 'me', meOf(u));
    }
  }
  kickDevice(dev) { for (const s of this.conexiones()) if (s.dev === dev) { this.sse(s, 'kick', {}); this.endStream(s); } }
  kickUser(uid) { for (const s of this.conexiones()) if (s.uid === uid) { this.sse(s, 'kick', {}); this.endStream(s); } }
  ensureTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      const t = Date.now();
      for (const [k, v] of this.tickets) if (v.exp < t) this.tickets.delete(k);
      for (const [k, f] of this.fails) if (f.until < t - 36e5) this.fails.delete(k);
      this.sql.exec('DELETE FROM fails WHERE t<?', t - 864e5);
      for (const s of [...this.streams]) this.sse(s, 'ping', 1);
      if (!this.streams.size) { clearInterval(this.timer); this.timer = null; }
    }, 20e3);
  }
  /* conexión en vivo por WebSocket «con hibernación»: mientras nadie hace nada el servidor se duerme y no gasta tiempo encendido (el plan gratis tiene un tope diario) */
  openSocket(u, dev) {
    const par = new WebSocketPair(), cli = par[0], srv = par[1];
    this.ctx.acceptWebSocket(srv);
    srv.serializeAttachment({ uid: u.id, dev: dev || null });
    srv.send(JSON.stringify({ e: 'hello', d: { seq: this.SEQ } }));
    return new Response(null, { status: 101, webSocket: cli });
  }
  openStream(u, dev) {
    const self = this;
    let s;
    const body = new ReadableStream({
      start(c) {
        s = { c, uid: u.id, dev: dev || null };
        self.streams.add(s);
        c.enqueue(enc.encode('retry: 3000\n\n'));
        self.sse(s, 'hello', { seq: self.SEQ });
        self.ensureTimer();
      },
      cancel() { self.streams.delete(s); }
    });
    return new Response(body, { status: 200, headers: Object.assign({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' }, CORS) });
  }

  /* ----- copias ----- */
  /* copia completa como texto JSON (los documentos se copian tal cual, sin abrirlos) */
  exportJSON(rep) {
    const docs = this.q('SELECT coll,id,data FROM docs ORDER BY coll,id').map(r => '{"coll":' + JSON.stringify(r.coll) + ',"id":' + JSON.stringify(r.id) + ',"data":' + r.data + '}');
    const users = this.q('SELECT * FROM users').map(r => JSON.stringify({ id: r.id, usuario: r.usuario, nombre: r.nombre, role: r.role, tel: r.tel, permisos: r.permisos ? JSON.parse(r.permisos) : null, activo: r.activo, salt: r.salt, hash: r.hash, created: r.created }));
    /* los contratos firmados (con su firma) y su registro viajan en toda copia; la plantilla también */
    const contratos = this.q('SELECT * FROM contratos ORDER BY num').map(r => JSON.stringify(r));
    const clog = this.q('SELECT * FROM contratos_log ORDER BY ts').map(r => JSON.stringify(r));
    const tpl = this.q1("SELECT v FROM meta WHERE k='contrato_tpl'");
    const cmm = this.q1("SELECT v FROM meta WHERE k='comodato_modelos'");
    return '{"app":"yapur-gestion","v":1,"ts":' + Date.now() + ',"docs":[' + docs.join(',') + '],"users":[' + users.join(',') + '],"contratos":[' + contratos.join(',') + '],"contratos_log":[' + clog.join(',') + '],"contrato_tpl":' + (tpl ? tpl.v : 'null') + ',"comodato_modelos":' + (cmm ? cmm.v : 'null')
      + (rep ? ',"devices":' + JSON.stringify(this.q('SELECT id,uid,did,label,ua,app,ip,geo,estado,creado,visto FROM devices')) + ',"sessions":' + JSON.stringify(this.q('SELECT th,uid,created,last,dev FROM sessions')) : '') + '}';
  }
  async snapshot(name) {
    const gz = await gzip(this.exportJSON());
    const CH = 1.5e6;
    this.tx(() => {
      this.sql.exec('DELETE FROM snapshots WHERE name=?', name);
      for (let i = 0, n = 0; i < gz.length; i += CH, n++) this.sql.exec('INSERT INTO snapshots(name,part,ts,data) VALUES(?,?,?,?)', name, n, Date.now(), gz.slice(i, i + CH));
    });
    /* se conservan las últimas 14 copias diarias y las últimas 5 «antes de restaurar» */
    const names = this.q('SELECT DISTINCT name FROM snapshots').map(r => r.name);
    const old = [...names.filter(n => /^yapur-\d{4}-\d{2}-\d{2}b?$/.test(n)).sort().slice(0, -28), ...names.filter(n => /^antes-/.test(n)).sort().slice(0, -5)];
    for (const n of old) this.sql.exec('DELETE FROM snapshots WHERE name=?', n);
  }
  /* dos copias por día en segundo plano: la primera con el primer movimiento (el estado con que empezó la jornada)
     y otra, 8 horas después o más, con el siguiente movimiento. Así un error se puede deshacer sin perder un día entero. */
  snapshotSoon() {
    const now = Date.now(), day = ymd(now);
    if (this.snapBusy) return;
    let st = this.snapState;
    if (!st || st.day !== day) {
      const a = this.q1('SELECT MIN(ts) ts FROM snapshots WHERE name=?', 'yapur-' + day);
      const b = this.q1('SELECT 1 x FROM snapshots WHERE name=? LIMIT 1', 'yapur-' + day + 'b');
      st = this.snapState = { day, aTs: a && a.ts ? a.ts : 0, bDone: !!b };
    }
    let name = null;
    if (!st.aTs) name = 'yapur-' + day;
    else if (!st.bDone && now - st.aTs > (Number(this.env.SNAP_B_MS) || 8 * 3600e3)) name = 'yapur-' + day + 'b';
    if (!name) return;
    this.snapBusy = true;
    (async () => {
      try {
        await this.snapshot(name);
        if (name === 'yapur-' + day) st.aTs = Date.now(); else st.bDone = true;
      } catch (e) { console.error('Copia automática falló:', e && e.message); }
      finally { this.snapBusy = false; }
    })();
  }
  listSnapshots() {
    return this.q('SELECT name, MIN(ts) ts, SUM(LENGTH(data)) bytes FROM snapshots GROUP BY name ORDER BY name DESC').map(r => ({ name: r.name, ts: r.ts, bytes: r.bytes }));
  }
  async readSnapshot(name) {
    const parts = this.q('SELECT data FROM snapshots WHERE name=? ORDER BY part', name);
    if (!parts.length) throw httpErr(404, 'No existe esa copia.');
    const total = parts.reduce((n, r) => n + r.data.byteLength, 0), all = new Uint8Array(total);
    let o = 0;
    for (const r of parts) { all.set(new Uint8Array(r.data), o); o += r.data.byteLength; }
    return await gunzip(all);
  }

  /* Los contratos firmados no se pisan ni se borran al restaurar: solo se suman los que faltan (un contrato nunca se modifica una vez firmado,
     y los que se firmaron después de la copia tienen que quedar). Lo mismo con su registro y con la plantilla, que solo se repone si no hay ninguna. */
  restoreContratos(body) {
    const t = v => (typeof v === 'string' ? v : '');
    for (const r of Array.isArray(body.contratos) ? body.contratos : []) {
      if (!isPlain(r) || !/^k[0-9a-f]{16}$/.test(t(r.id)) || !Number.isInteger(r.num) || !ID_RE.test(t(r.cid)) || !CONTRATO_ESTADOS.includes(r.estado) || !Object.prototype.hasOwnProperty.call(CONTRATO_MOTIVOS, r.motivo)) continue;
      if (!t(r.titular) || !t(r.equipos) || !t(r.texto) || !pngOk(r.firma) || !t(r.hash) || !Number.isFinite(r.ts)) continue;
      this.sql.exec('INSERT OR IGNORE INTO contratos(id,num,cid,estado,motivo,prev,prueba,tver,titular,equipos,eq,texto,firma,aclar,ts,por,pornombre,ip,ua,hash,estado_prev) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        r.id, r.num, r.cid, r.estado, r.motivo, r.prev ? t(r.prev) : null, r.prueba ? 1 : 0, Number.isInteger(r.tver) ? r.tver : null, r.titular, r.equipos, t(r.eq), r.texto, r.firma, t(r.aclar), r.ts, r.por ? t(r.por) : null, t(r.pornombre), t(r.ip), t(r.ua), r.hash, r.estado_prev ? t(r.estado_prev) : null);
    }
    for (const l of Array.isArray(body.contratos_log) ? body.contratos_log : []) {
      if (!isPlain(l) || !/^l[0-9a-f]{16}$/.test(t(l.id)) || !/^k[0-9a-f]{16}$/.test(t(l.cto)) || !Number.isFinite(l.ts) || !t(l.acc)) continue;
      this.sql.exec('INSERT OR IGNORE INTO contratos_log(id,cto,ts,uid,uname,acc,det) VALUES(?,?,?,?,?,?,?)', l.id, l.cto, l.ts, l.uid ? t(l.uid) : null, t(l.uname).slice(0, 60), t(l.acc).slice(0, 30), l.det ? t(l.det).slice(0, 300) : null);
    }
    if (isPlain(body.contrato_tpl) && typeof body.contrato_tpl.texto === 'string' && !this.q1("SELECT 1 x FROM meta WHERE k='contrato_tpl'")) this.sql.exec("INSERT INTO meta(k,v) VALUES('contrato_tpl',?)", JSON.stringify(body.contrato_tpl));
    if (isPlain(body.comodato_modelos) && Array.isArray(body.comodato_modelos.lista) && !this.q1("SELECT 1 x FROM meta WHERE k='comodato_modelos'")) this.sql.exec("INSERT INTO meta(k,v) VALUES('comodato_modelos',?)", JSON.stringify({ lista: modelosLimpio(body.comodato_modelos.lista), mod: Number(body.comodato_modelos.mod) || null, modPor: String(body.comodato_modelos.modPor || '').slice(0, 60) }));
  }
  /* restaura una copia de este servidor o la exportada desde la versión anterior (artefacto de Claude) */
  async restore(body) {
    if (!body || !Array.isArray(body.docs)) throw httpErr(400, 'El archivo no es una copia válida.');
    const docs = body.docs.filter(d => d && COLS.has(d.coll) && ID_RE.test(String(d.id)) && isPlain(d.data));
    const newUsers = [], report = [];
    const usedNames = new Set([...this.USERS.values()].filter(u => u.role === 'admin').map(u => u.usuario));
    if (Array.isArray(body.users) && body.users.length) {
      for (const u of body.users) {
        if (!u || !ROLES.includes(u.role) || !USER_RE.test(String(u.usuario || ''))) continue;
        newUsers.push({ id: String(u.id), usuario: String(u.usuario), nombre: String(u.nombre || u.usuario), role: u.role, tel: String(u.tel || ''), permisos: isPlain(u.permisos) ? u.permisos : null, activo: u.activo === 0 || u.activo === false ? 0 : 1, salt: u.salt || null, hash: u.hash || null, created: u.created || Date.now() });
        usedNames.add(String(u.usuario));
      }
    }
    /* perfiles de la versión anterior → usuarios nuevos con clave provisoria */
    const aj = docs.find(d => d.coll === 'ajustes' && d.id === 'general');
    if (aj && Array.isArray(aj.data.perfiles)) {
      for (const pf of aj.data.perfiles) {
        if (!pf || !pf.id || !pf.nombre || !['oficina', 'tecnico'].includes(pf.base)) continue;
        if (newUsers.some(u => u.id === pf.id)) continue;
        let name = slug(pf.nombre), n = 1;
        while (usedNames.has(name)) name = slug(pf.nombre) + (++n);
        usedNames.add(name);
        const clave = tempPw(), pw = await makePw(clave);
        newUsers.push({ id: String(pf.id).replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 40) || newId(), usuario: name, nombre: String(pf.nombre), role: pf.base, tel: String(pf.tel || ''), permisos: isPlain(pf.permisos) ? pf.permisos : null, activo: pf.activo === false ? 0 : 1, salt: pw.salt, hash: pw.hash, created: Date.now() });
        report.push({ usuario: name, nombre: pf.nombre, rol: pf.base, clave });
      }
      delete aj.data.perfiles;
    }
    for (const d of docs) if (d.coll === 'ajustes' && d.id === 'general') delete d.data.perfiles;
    const rows = docs.map(d => ({ coll: d.coll, id: String(d.id), s: JSON.stringify(d.data) }));
    for (const r of rows) if (r.s.length > 6e5 && bytesOf(r.s) > 1.9e6) throw httpErr(413, 'Un registro de la copia (' + r.coll + '/' + r.id + ') es demasiado grande.', 'quota_exceeded');
    await this.snapshot('antes-de-restaurar-' + Date.now());
    this.repMute = true;   /* no se anota cada registro: al terminar se manda la copia completa al respaldo */
    try { this.tx(() => {
      this.sql.exec('DELETE FROM docs');
      for (const r of rows) this.putDoc(r.coll, r.id, r.s);
      /* se conservan las cuentas de administrador actuales si la copia no trae ninguna */
      const hasAdmin = newUsers.some(u => u.role === 'admin' && u.activo && u.hash);
      const keep = hasAdmin ? [] : [...this.USERS.values()].filter(u => u.role === 'admin');
      this.sql.exec('DELETE FROM users');
      this.sql.exec('DELETE FROM sessions');
      for (const u of [...keep, ...newUsers.filter(u => !keep.some(k => k.usuario === u.usuario))]) this.insUser(Object.assign({}, u, { last_login: null }));
      this.sql.exec('DELETE FROM devices WHERE uid NOT IN (SELECT id FROM users)');   // los equipos aprobados de quienes siguen existiendo se conservan
      this.restoreContratos(body);
      this.SEQ++;
    }); } finally { this.repMute = false; }
    this.loadUsers();
    this.repTodo();
    for (const s of this.conexiones()) { this.sse(s, 'kick', {}); this.endStream(s); }
    return { docs: rows.length, usuarios: report };
  }

  /* ================= comodato: contratos firmados =================
     Cada contrato queda guardado de forma permanente en su propia tabla (no en los datos comunes): el texto tal como se firmó, los datos del titular,
     los equipos, la firma dibujada, quién la tomó, desde qué equipo y cuándo, y un código de verificación (SHA-256) que permite saber si algo se tocó.
     Nada se borra de verdad: «borrar» manda a la papelera (se puede restaurar) y todo cambio queda en un registro. */
  contratoTpl() {
    const r = this.q1("SELECT v FROM meta WHERE k='contrato_tpl'");
    let t = null; try { t = r ? JSON.parse(r.v) : null; } catch (e) { t = null; }
    if (!isPlain(t)) t = { texto: CONTRATO_TXT_DEF, ver: 1, final: true };
    /* datos de la empresa que figuraban en los contratos en papel; el CUIT lo completa el administrador */
    t.empresa = Object.assign({ razon: 'YAPUR MAURO MIGUEL', cuit: '', domicilio: 'Av. Gral. Belgrano N° 500, Barrio Polo Norte, Añatuya, Santiago del Estero', rep: 'Mauro Miguel Yapur', lugar: 'Añatuya, Santiago del Estero' }, isPlain(t.empresa) ? t.empresa : {});
    return t;
  }
  contratoPlantillaVer(u) {
    if (!effPerms(u).comodato) throw httpErr(403, 'Tu usuario no puede ver los contratos de comodato.', 'permission_denied');
    const t = this.contratoTpl();
    return { texto: t.texto, ver: t.ver, final: !!t.final, empresa: t.empresa, vars: CONTRATO_VARS, mod: t.mod || null, modPor: t.modPor || '', sugerido: u.role === 'admin' ? CONTRATO_TXT_DEF : undefined };
  }
  contratoPlantillaGuardar(u, b) {
    if (!isPlain(b)) throw httpErr(400, 'Datos inválidos.');
    const texto = String(b.texto == null ? '' : b.texto).replace(/\r\n?/g, '\n').trim();
    if (texto.length < 200 || texto.length > 20000) throw httpErr(400, 'El contrato tiene que tener entre 200 y 20.000 letras.');
    const mal = new Set();
    for (const m of texto.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)) if (!CONTRATO_VARS.includes(m[1])) mal.add(m[1]);
    if (mal.size) throw httpErr(400, 'El contrato usa datos que no existen: ' + [...mal].map(x => '{{' + x + '}}').join(', ') + '.');
    for (const k of ['equipos', 'titular', 'dni']) if (!new RegExp('\\{\\{\\s*' + k + '\\s*\\}\\}').test(texto)) throw httpErr(400, 'El contrato tiene que incluir {{' + k + '}}.');
    const e = isPlain(b.empresa) ? b.empresa : {};
    const empresa = { razon: lim(e.razon, 100), cuit: lim(e.cuit, 30), domicilio: lim(e.domicilio, 150), rep: lim(e.rep, 120), lugar: lim(e.lugar, 80) || 'Añatuya, Santiago del Estero' };
    const final = b.final === true;
    if (final) {
      if (/BORRADOR|\[COMPLETAR/i.test(texto)) throw httpErr(400, 'Todavía dice «BORRADOR» o tiene partes «[COMPLETAR…]». Corregilo antes de marcarlo como definitivo.');
      /* se exigen los datos de la empresa que el texto usa (el contrato en papel no llevaba el CUIT: si el texto no lo pide, no hace falta) */
      for (const [k, v, n] of [['razon', 'empresa', 'el nombre o razón social'], ['cuit', 'empresa_cuit', 'el CUIT'], ['domicilio', 'empresa_domicilio', 'el domicilio'], ['rep', 'representante', 'quién representa a la empresa']])
        if (!empresa[k] && new RegExp('\\{\\{\\s*' + v + '\\s*\\}\\}').test(texto)) throw httpErr(400, 'Para marcarlo como definitivo completá ' + n + ' de la empresa.');
    }
    const old = this.contratoTpl();
    if (old.texto === texto && !!old.final === final && same(old.empresa, empresa)) return this.contratoPlantillaVer(u);
    const t = { texto, ver: (Number(old.ver) || 0) + 1, final, empresa, mod: Date.now(), modPor: String(u.nombre || u.usuario || '').slice(0, 60) };
    this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('contrato_tpl',?)", JSON.stringify(t));
    return this.contratoPlantillaVer(u);
  }
  /* modelos de equipos para elegir al cargar el comodato: los guardados por el administrador o, si nunca los tocó, los de arranque */
  comodatoModelos() {
    const r = this.q1("SELECT v FROM meta WHERE k='comodato_modelos'");
    let m = null; try { m = r ? JSON.parse(r.v) : null; } catch (e) { m = null; }
    return isPlain(m) && Array.isArray(m.lista) ? Object.assign({}, m, { lista: modelosLimpio(m.lista) }) : { lista: COMODATO_MODELOS_DEF.map(x => Object.assign({}, x)) };
  }
  comodatoModelosVer(u) {
    if (!effPerms(u).comodato) throw httpErr(403, 'Tu usuario no puede cargar los equipos en comodato.', 'permission_denied');
    const m = this.comodatoModelos();
    return { modelos: m.lista, tipos: COMODATO_TIPOS, mod: m.mod || null, modPor: m.modPor || '' };
  }
  comodatoModelosGuardar(u, b) {
    if (!isPlain(b) || !Array.isArray(b.modelos)) throw httpErr(400, 'Datos inválidos.');
    const lista = modelosLimpio(b.modelos);
    const old = this.comodatoModelos();
    if (same(old.lista, lista)) return this.comodatoModelosVer(u);
    this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('comodato_modelos',?)", JSON.stringify({ lista, mod: Date.now(), modPor: String(u.nombre || u.usuario || '').slice(0, 60) }));
    return this.comodatoModelosVer(u);
  }
  contratoLog(cto, u, acc, det) {
    this.sql.exec('INSERT INTO contratos_log(id,cto,ts,uid,uname,acc,det) VALUES(?,?,?,?,?,?,?)', 'l' + hex(rnd(8)), cto, Date.now(), u ? u.id : null, u ? String(u.nombre || u.usuario || '').slice(0, 60) : '', acc, det ? String(det).slice(0, 300) : null);
  }
  contratoResumen(r, gest) {
    const o = { id: r.id, num: r.num, cid: r.cid, estado: r.estado, motivo: r.motivo, prev: r.prev || null, prueba: !!r.prueba, ts: r.ts, por: r.pornombre || '' };
    if (r.estado === 'vigente' || r.estado === 'revision') o.eq = r.eq;
    if (gest) { try { o.tit = JSON.parse(r.titular).nombre; } catch (e) { o.tit = ''; } }
    return o;
  }
  contratoPermiso(u, gest) {
    const p = effPerms(u);
    if (!p.comodato) throw httpErr(403, 'Tu usuario no puede ver los contratos de comodato.', 'permission_denied');
    if (gest && !p.contratosGestion) throw httpErr(403, 'Esto lo hace la oficina o el administrador.', 'permission_denied');
    return p;
  }
  contratoLista(u, url) {
    const p = this.contratoPermiso(u, false), gest = !!p.contratosGestion;
    const cid = url.searchParams.get('cid');
    if (url.searchParams.get('papelera')) {
      this.contratoPermiso(u, true);
      return { contratos: this.q("SELECT id,num,cid,estado,motivo,prev,prueba,ts,pornombre,eq,titular FROM contratos WHERE estado='borrado' ORDER BY num DESC").map(r => this.contratoResumen(r, true)) };
    }
    const rows = cid && ID_RE.test(cid)
      ? this.q("SELECT id,num,cid,estado,motivo,prev,prueba,ts,pornombre,eq,titular FROM contratos WHERE cid=? AND estado<>'borrado' ORDER BY num", cid)
      : this.q("SELECT id,num,cid,estado,motivo,prev,prueba,ts,pornombre,eq,titular FROM contratos WHERE estado<>'borrado' ORDER BY num");
    return { contratos: rows.map(r => this.contratoResumen(r, gest)) };
  }
  /* avisa en vivo a las pantallas abiertas de quien puede ver contratos */
  broadcastContrato(id) {
    const r = this.q1('SELECT id,num,cid,estado,motivo,prev,prueba,ts,pornombre,eq,titular FROM contratos WHERE id=?', id);
    if (!r) return;
    for (const s of this.conexiones()) {
      const u = this.USERS.get(s.uid);
      if (!u || !u.activo) continue;
      const p = effPerms(u);
      if (!p.comodato) continue;
      const gest = !!p.contratosGestion;
      this.sse(s, 'contrato', r.estado === 'borrado' && !gest ? { id: r.id, cid: r.cid, estado: 'borrado' } : this.contratoResumen(r, gest));
    }
  }
  contratoTitular(t) {
    if (!isPlain(t)) throw httpErr(400, 'Faltan los datos del titular.');
    const nombre = lim(t.nombre, 80), d = String(t.dni || '').replace(/\D/g, ''), dir = lim(t.dir, 120), loc = lim(t.loc, 60), tel = lim(t.tel, 30);
    if (nombre.length < 3) throw httpErr(400, 'Falta el nombre completo del titular.');
    if (d.length < 7 || d.length > 11) throw httpErr(400, 'El DNI o CUIT del titular no es válido.');
    if (dir.length < 3) throw httpErr(400, 'Falta el domicilio del titular.');
    return { nombre, dni: d, dniTxt: fmtDocAR(d), dir, loc, tel };
  }
  /* controles comunes de la vista previa y de la firma */
  contratoPreparar(u, b) {
    const p = this.contratoPermiso(u, false);
    if (!isPlain(b)) throw httpErr(400, 'Datos inválidos.');
    const cid = String(b.cid || '');
    if (!ID_RE.test(cid)) throw httpErr(400, 'Falta el cliente.');
    const c = this.clienteDe(cid);
    if (!c) throw httpErr(404, 'No existe ese cliente.');
    const motivo = Object.prototype.hasOwnProperty.call(CONTRATO_MOTIVOS, b.motivo) ? b.motivo : '';
    if (!motivo) throw httpErr(400, 'Falta el motivo del contrato.');
    const equipos = comodatoLimpio(c.comodato);
    if (!equipos.length) throw httpErr(400, 'Cargá primero los equipos en comodato de este cliente.');
    const tpl = this.contratoTpl();
    if (!tpl.final && u.role !== 'admin') throw httpErr(409, 'Todavía no está cargado el texto definitivo del contrato. Avisale al administrador.', 'failed_precondition');
    const titular = this.contratoTitular(b.titular);
    const vivos = this.q("SELECT id,estado FROM contratos WHERE cid=? AND estado IN ('vigente','revision')", cid);
    const vig = vivos.find(r => r.estado === 'vigente'), rev = vivos.find(r => r.estado === 'revision');
    if (motivo === 'alta') {
      if (vig || rev) throw httpErr(409, 'Este cliente ya tiene un contrato' + (vig ? '' : ' esperando revisión') + '. Para cambiar al titular o los equipos usá «Cambio de titularidad» o «Cambio de equipos».', 'failed_precondition');
    } else {
      if (!vig) throw httpErr(409, 'Este cliente todavía no tiene un contrato vigente: primero hay que firmar el de alta.', 'failed_precondition');
      if (rev) throw httpErr(409, 'Ya hay un contrato nuevo de este cliente esperando la revisión de la oficina.', 'failed_precondition');
    }
    return { p, cid, c, motivo, equipos, eq: eqSig(equipos), tpl, titular, prev: vig ? vig.id : null };
  }
  contratoVista(u, b) {
    const x = this.contratoPreparar(u, b);
    const texto = renderContrato(x.tpl, { ts: Date.now(), num: 0, titular: x.titular, equipos: x.equipos, codigo: x.c.codigo, tec: x.c.tec });
    return { texto, tver: x.tpl.ver, eq: x.eq, final: !!x.tpl.final, prueba: !x.tpl.final, equipos: x.equipos, titular: x.titular, motivo: x.motivo };
  }
  contratoHash(c) { return sha(JSON.stringify(['yapur-comodato-v1', c.id, c.num, c.cid, c.motivo, c.prev || '', c.ts, c.texto, c.titular, c.equipos, c.eq, c.firmaSha, c.aclar])); }
  async contratoFirmar(u, b, request) {
    this.contratoPreparar(u, b);
    if (b.acepto !== true) throw httpErr(400, 'Falta confirmar que el titular leyó y acepta el contrato.');
    const aclar = lim(b.aclar, 80);
    if (aclar.length < 3) throw httpErr(400, 'Falta la aclaración: el nombre de quien firma.');
    if (!pngOk(b.firma)) throw httpErr(400, 'La firma no es válida. Pedile que firme de nuevo.');
    const firmaSha = await sha(b.firma), id = 'k' + hex(rnd(8)), ip = (request.headers.get('cf-connecting-ip') || '').slice(0, 60), ua = (request.headers.get('user-agent') || '').slice(0, 300);
    for (let intento = 0; intento < 5; intento++) {
      const x = this.contratoPreparar(u, b);
      if (Number(b.tver) !== x.tpl.ver || String(b.eq) !== x.eq) throw httpErr(409, 'El texto del contrato o los equipos cambiaron mientras se firmaba. Volvé a abrir el contrato para leer la versión actual.', 'failed_precondition');
      const num = this.q1('SELECT COALESCE(MAX(num),0)+1 n FROM contratos').n, ts = Date.now();
      const texto = renderContrato(x.tpl, { ts, num, titular: x.titular, equipos: x.equipos, codigo: x.c.codigo, tec: x.c.tec });
      const titularS = JSON.stringify(x.titular), equiposS = JSON.stringify(x.equipos);
      const hash = await this.contratoHash({ id, num, cid: x.cid, motivo: x.motivo, prev: x.prev, ts, texto, titular: titularS, equipos: equiposS, eq: x.eq, firmaSha, aclar });
      let hecho = false;
      this.tx(() => {
        const y = this.contratoPreparar(u, b);   // pudo cambiar algo mientras se calculaba el código
        if (y.eq !== x.eq || y.tpl.ver !== x.tpl.ver || y.prev !== x.prev || this.q1('SELECT COALESCE(MAX(num),0)+1 n FROM contratos').n !== num) return;
        this.sql.exec('INSERT INTO contratos(id,num,cid,estado,motivo,prev,prueba,tver,titular,equipos,eq,texto,firma,aclar,ts,por,pornombre,ip,ua,hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          id, num, x.cid, x.motivo === 'alta' ? 'vigente' : 'revision', x.motivo, x.prev, x.tpl.final ? 0 : 1, x.tpl.ver, titularS, equiposS, x.eq, texto, b.firma, aclar, ts, u.id, String(u.nombre || u.usuario || '').slice(0, 60), ip, ua, hash);
        this.contratoLog(id, u, 'firmado', CONTRATO_MOTIVOS[x.motivo] + (x.tpl.final ? '' : ' (de prueba)'));
        hecho = true;
      });
      if (hecho) { this.broadcastContrato(id); return { contrato: this.contratoDetalle(u, id) }; }
    }
    throw httpErr(409, 'Se firmaron varios contratos a la vez. Probá de nuevo.', 'failed_precondition');
  }
  contratoDetalle(u, id) {
    const p = this.contratoPermiso(u, false), gest = !!p.contratosGestion;
    const r = this.q1('SELECT * FROM contratos WHERE id=?', id);
    if (!r || (r.estado === 'borrado' && !gest)) throw httpErr(404, 'No existe ese contrato.', 'not_found');
    const tit = JSON.parse(r.titular);
    let texto = r.texto;
    if (!p.dni && !gest) { texto = tit.dniTxt ? texto.split(tit.dniTxt).join('••••••••') : texto; tit.dni = tit.dniTxt = '••••••••'; }
    const o = Object.assign(this.contratoResumen(r, gest), { texto, titular: tit, equipos: JSON.parse(r.equipos), aclar: r.aclar || '', firma: r.firma, hash: r.hash, tver: r.tver });
    if (gest) {
      o.ip = r.ip || ''; o.ua = r.ua || ''; o.estadoPrev = r.estado_prev || null;
      o.log = this.q('SELECT ts,uname,acc,det FROM contratos_log WHERE cto=? ORDER BY ts,rowid', id);
    }
    if (r.prev) { const pv = this.q1('SELECT id,num,cid,estado,motivo,prev,prueba,ts,pornombre,eq,titular FROM contratos WHERE id=?', r.prev); if (pv) o.prevResumen = this.contratoResumen(pv, gest); }
    return o;
  }
  async contratoVerificar(u, id) {
    this.contratoPermiso(u, true);
    const r = this.q1('SELECT * FROM contratos WHERE id=?', id);
    if (!r) throw httpErr(404, 'No existe ese contrato.', 'not_found');
    const h = await this.contratoHash({ id: r.id, num: r.num, cid: r.cid, motivo: r.motivo, prev: r.prev, ts: r.ts, texto: r.texto, titular: r.titular, equipos: r.equipos, eq: r.eq, firmaSha: await sha(r.firma), aclar: r.aclar || '' });
    const ok = safeEq(h, r.hash);
    this.contratoLog(id, u, 'verificado', ok ? 'Íntegro' : 'ALTERADO');
    return { ok };
  }
  contratoAccion(u, id, accion, b) {
    this.contratoPermiso(u, true);
    const motivo = lim(isPlain(b) ? b.motivo : '', 200);
    let res;
    this.tx(() => {
      const r = this.q1('SELECT * FROM contratos WHERE id=?', id);
      if (!r) throw httpErr(404, 'No existe ese contrato.', 'not_found');
      const cambiar = (rid, estado, extra) => this.sql.exec('UPDATE contratos SET estado=?, estado_prev=? WHERE id=?', estado, extra === undefined ? null : extra, rid);
      if (accion === 'aprobar') {
        if (r.estado !== 'revision') throw httpErr(409, 'Este contrato no está esperando revisión.', 'failed_precondition');
        for (const o of this.q("SELECT id FROM contratos WHERE cid=? AND estado='vigente' AND id<>?", r.cid, id)) { cambiar(o.id, 'archivado'); this.contratoLog(o.id, u, 'archivado', 'Lo reemplaza el contrato N° ' + String(r.num).padStart(4, '0')); }
        cambiar(id, 'vigente');
        this.contratoLog(id, u, 'aprobado', motivo || null);
      } else if (accion === 'rechazar') {
        if (r.estado !== 'revision') throw httpErr(409, 'Este contrato no está esperando revisión.', 'failed_precondition');
        if (motivo.length < 3) throw httpErr(400, 'Escribí el motivo del rechazo.');
        cambiar(id, 'rechazado');
        this.contratoLog(id, u, 'rechazado', motivo);
      } else if (accion === 'borrar') {
        if (r.estado === 'borrado') throw httpErr(409, 'Este contrato ya está en la papelera.', 'failed_precondition');
        if (motivo.length < 3) throw httpErr(400, 'Escribí el motivo por el que se borra.');
        cambiar(id, 'borrado', r.estado);
        this.contratoLog(id, u, 'borrado', motivo + ' (estaba ' + r.estado + ')');
      } else if (accion === 'restaurar') {
        if (r.estado !== 'borrado') throw httpErr(409, 'Este contrato no está en la papelera.', 'failed_precondition');
        let vuelve = CONTRATO_ESTADOS.includes(r.estado_prev) && r.estado_prev !== 'borrado' ? r.estado_prev : 'archivado';
        if (vuelve === 'vigente' && this.q1("SELECT 1 x FROM contratos WHERE cid=? AND estado='vigente' AND id<>?", r.cid, id)) vuelve = 'archivado';
        if (vuelve === 'revision' && this.q1("SELECT 1 x FROM contratos WHERE cid=? AND estado='revision' AND id<>?", r.cid, id)) vuelve = 'archivado';
        cambiar(id, vuelve);
        this.contratoLog(id, u, 'restaurado', 'Vuelve como «' + vuelve + '»');
      } else throw httpErr(400, 'Acción inválida.');
      res = r.cid;
    });
    this.broadcastContrato(id);
    for (const o of this.q('SELECT id FROM contratos WHERE cid=? AND id<>?', res, id)) this.broadcastContrato(o.id);
    return { contrato: this.contratoDetalle(u, id) };
  }

  /* ================= routers MikroTik (solo lectura) =================
     El sistema NO se conecta a los routers ni guarda usuario ni clave de ninguno: cada router manda por su cuenta,
     con un script de solo lectura, la lista de sus colas, secretos PPPoE y leases DHCP estáticos. Con este token
     lo único que se puede hacer es dejar esa lista acá: no hay ningún camino para cortar o cambiar algo en un router.
     (Aparte, el token de cortes y reconexiones solo sirve para que el router reciba las órdenes que la oficina dio desde la app y avise que las hizo: con él no se puede crear ninguna.) */
  routerPublic(r) {
    return { id: r.id, nombre: r.nombre, kinds: String(r.kinds || 'q').split(',').filter(Boolean), creado: r.creado, visto: r.visto || null, total: r.total || 0, ident: r.ident || '', ros: r.ros || '', hayDatos: !!r.run, ping: !!r.pth, pingVisto: r.pvisto || null, reco: !!r.rth, nodos: r.nodos || '', recoVisto: (this.RVISTO && this.RVISTO[r.id]) || null };
  }
  routerList() { return this.q('SELECT * FROM routers ORDER BY nombre COLLATE NOCASE').map(r => this.routerPublic(r)); }
  /* nodos que atiende un router (para mandarle solo los cortes de sus clientes): lista separada por comas, hasta 12 de 30 letras */
  routerNodos(v) {
    const l = (Array.isArray(v) ? v : String(v || '').split(',')).map(x => String(x).trim().replace(/\s+/g, ' ').slice(0, 30)).filter(Boolean);
    return [...new Set(l)].slice(0, 12).join(',');
  }
  routerKinds(v) {
    const k = (Array.isArray(v) ? v : String(v || 'q').split(',')).map(x => String(x).trim()).filter(x => RT_KINDS.includes(x));
    return [...new Set(k)].sort().join(',') || 'q';
  }
  async routerNewToken(id) {
    const secret = b64u(rnd(24));
    this.sql.exec('UPDATE routers SET th=? WHERE id=?', await sha(secret), id);
    return id + '.' + secret;
  }
  async routerCreate(b) {
    const nombre = String(b.nombre || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!nombre) throw httpErr(400, 'Falta el nombre del router (por ejemplo ADMIN02).');
    if (this.q1('SELECT id FROM routers WHERE nombre=? COLLATE NOCASE', nombre)) throw httpErr(409, 'Ya hay un router con ese nombre.');
    if (this.q1('SELECT COUNT(*) c FROM routers').c >= 30) throw httpErr(400, 'Son demasiados routers (máximo 30).');
    const id = 'r' + hex(rnd(5));
    this.sql.exec('INSERT INTO routers(id,nombre,th,kinds,creado,total) VALUES(?,?,?,?,?,0)', id, nombre, '-', this.routerKinds(b.kinds), Date.now());
    if (b.nodos) this.sql.exec('UPDATE routers SET nodos=? WHERE id=?', this.routerNodos(b.nodos), id);
    const token = await this.routerNewToken(id);
    return { router: this.routerPublic(this.q1('SELECT * FROM routers WHERE id=?', id)), token };
  }
  routerItems(id) {
    const r = this.q1('SELECT * FROM routers WHERE id=?', id);
    if (!r) throw httpErr(404, 'No existe ese router.');
    const lines = [];
    if (r.run) for (const c of this.q('SELECT data FROM rsnap WHERE router=? AND run=? ORDER BY part', id, r.run))
      for (const ln of c.data.split('\n')) { if (!ln || ln[0] === '#') continue; lines.push(ln.split('\t')); }
    return { router: this.routerPublic(r), lines };
  }
  /* limpia y valida lo que manda el router; devuelve el texto aceptado y cuántos registros trae */
  routerClean(raw) {
    const out = []; let n = 0, bad = 0;
    for (let ln of String(raw).replace(/\r/g, '').split('\n')) {
      ln = ln.replace(/[^\t\x20-\x7e -￿]/g, '');
      if (!ln) continue;
      const f = ln.split('\t'), t = f[0], want = RT_FIELDS[t];
      if (t === '#') { out.push(f.slice(0, 3).map(x => x.slice(0, 80)).join('\t')); continue; }
      if (!want || f.length < want.min) { bad++; continue; }
      while (f.length < want.n) f.push('');
      out.push(f.slice(0, want.n).map(x => x.trim().slice(0, 120)).join('\t')); n++;
    }
    return { text: out.join('\n'), n, bad };
  }
  async routerIngest(request, url, raw) {
    const ip = this.clientIp(request), key = 'rtr|' + ip;
    if (this.locked(key)) throw httpErr(429, 'Demasiados intentos. Esperá un momento.', 'resource_exhausted');
    const tk = String((request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')).trim(), i = tk.indexOf('.');
    const r = i > 0 ? this.q1('SELECT * FROM routers WHERE id=?', tk.slice(0, i)) : null;
    if (!r || !safeEq(await sha(tk.slice(i + 1)), r.th)) { this.addFail(key, 8); throw httpErr(401, 'Token de router inválido.', 'unauthenticated'); }
    this.clearFail(key);
    if (raw.length > 12000) throw httpErr(413, 'La tanda es demasiado grande.', 'quota_exceeded');
    const run = String(url.searchParams.get('run') || ''), part = parseInt(url.searchParams.get('part') || '', 10), fin = url.searchParams.get('fin') === '1';
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(run) || !(part >= 1 && part <= 1000)) throw httpErr(400, 'Faltan datos de la tanda (run, part).');
    const c = this.routerClean(raw);
    this.tx(() => {
      if (part === 1) this.sql.exec('DELETE FROM rsnap WHERE router=? AND run<>? AND run<>?', r.id, run, r.run || '');   // descarta corridas que quedaron a medias
      this.sql.exec('INSERT OR REPLACE INTO rsnap(router,run,part,data,ts) VALUES(?,?,?,?,?)', r.id, run, part, c.text, Date.now());
    });
    if (!fin) return { ok: true, part, registros: c.n, ignorados: c.bad };
    this.sql.exec('DELETE FROM rsnap WHERE router=? AND run=? AND part>?', r.id, run, part);   // la última tanda es la que cierra: nada más allá de ella
    const have = this.q1('SELECT COUNT(*) c FROM rsnap WHERE router=? AND run=?', r.id, run).c;
    if (have !== part) throw httpErr(409, 'Faltan tandas (llegaron ' + have + ' de ' + part + '). Se conserva la lista anterior.');
    let total = 0, ident = '', ros = '';
    for (const row of this.q('SELECT data FROM rsnap WHERE router=? AND run=? ORDER BY part', r.id, run))
      for (const ln of row.data.split('\n')) { if (!ln) continue; if (ln[0] === '#') { const f = ln.split('\t'); if (f[1] && f[1] !== 'fin' && !ident) { ident = f[1]; ros = f[2] || ''; } } else total++; }
    this.tx(() => {
      this.sql.exec('UPDATE routers SET run=?, visto=?, total=?, ident=?, ros=?, ip=? WHERE id=?', run, Date.now(), total, ident, ros, ip, r.id);
      this.sql.exec('DELETE FROM rsnap WHERE router=? AND run<>?', r.id, run);
    });
    return { ok: true, part, registros: c.n, total, ignorados: c.bad };
  }

  /* ----- cortes y reconexiones automáticas -----
     Cuando un cliente pasa a «suspendido» (se lo marca desde la ficha, desde Cortes o por Editar), el servidor anota una orden de CORTE: el router agrega la IP del cliente a la lista
     «Clientes Cortados» con su nombre completo de comentario (o deshabilita su usuario PPPoE). Cuando pasa de «suspendido» a «activo» (porque se registró su pago, se cargó una promesa o se lo
     marcó reconectado) anota una orden de RECONEXIÓN: el router borra esa entrada (o habilita su usuario PPPoE). Cada router consulta con su propio token y avisa lo que hizo.
     El sistema no entra a los routers: las órdenes solo se crean desde la app, por una persona con permiso para cambiar el estado de los clientes; con el token del router solo se puede
     recibir la lista de órdenes (y avisar que se hicieron), no crear ninguna. Los cortes llegan solo al router que atiende el nodo del cliente (campo «nodos» del router; vacío = a todos). */
  async routerRecoToken(id) {
    const secret = b64u(rnd(24));
    this.sql.exec('UPDATE routers SET rth=? WHERE id=?', await sha(secret), id);
    if (this.RVISTO) delete this.RVISTO[id];
    return id + '.' + secret;
  }
  async routerRecoAuth(request) {
    const ip = this.clientIp(request), key = 'rtr|' + ip;
    if (this.locked(key)) throw httpErr(429, 'Demasiados intentos. Esperá un momento.', 'resource_exhausted');
    const tk = String((request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')).trim(), i = tk.indexOf('.');
    const r = i > 0 ? this.q1('SELECT * FROM routers WHERE id=?', tk.slice(0, i)) : null;
    if (!r || !r.rth || !safeEq(await sha(tk.slice(i + 1)), r.rth)) { this.addFail(key, 8); throw httpErr(401, 'Token de router inválido.', 'unauthenticated'); }
    this.clearFail(key);
    return r;
  }
  /* un usuario PPPoE solo con letras, números y . _ @ - (va dentro de una lista separada por comas que lee el router) */
  recoUsuario(t) { const u = String(t == null ? '' : t).trim(); return /^[A-Za-z0-9._@-]{1,60}$/.test(u) ? u : ''; }
  /* los nodos que atiende un router, en minúsculas y sin espacios de más: «BOMBEROS, FM» → ['bomberos','fm'] */
  recoNodos(r) { return String(r && r.nodos || '').split(',').map(x => x.trim().replace(/\s+/g, ' ').toLowerCase()).filter(Boolean); }
  /* ¿esta orden le toca a este router? Las reconexiones, a todos (borrar una entrada que no existe no hace nada); los cortes, solo al que atiende el nodo del cliente (sin nodos cargados, a todos) */
  recoLeToca(r, it) {
    if (it.acc !== 'c') return true;
    const ns = this.recoNodos(r);
    return !ns.length || ns.includes(String(it.nodo || '').trim().replace(/\s+/g, ' ').toLowerCase());
  }
  recoEncolar(cid, c, u, acc) {
    const ip = this.ipUna(c.ip), usuario = this.recoUsuario(c.usuario);
    if (acc === 'c' && ip && Number(ip.split('.')[0]) >= 224) return;   // una IP de multicast o reservada nunca se corta
    if (!ip && !usuario) return;
    this.sql.exec('DELETE FROM reco WHERE cid=?', cid);   // la orden nueva reemplaza a la anterior del mismo cliente (cortar y reconectar se cancelan entre sí si ningún router las hizo todavía)
    const id = hex(rnd(5));
    this.sql.exec('INSERT INTO reco(id,cid,ip,usuario,nombre,ts,por,acc,nodo) VALUES(?,?,?,?,?,?,?,?,?)', id, cid, ip, usuario, String(c.nombre || '').slice(0, 60), Date.now(), String((u && (u.nombre || u.usuario)) || '').slice(0, 60), acc === 'c' ? 'c' : 'r', String(c.nodo || '').trim().slice(0, 40));
    const viejo = Date.now() - RECO_GUARDA_MS;
    this.sql.exec('DELETE FROM reco WHERE ts<?', viejo);
    this.sql.exec('DELETE FROM reco_ack WHERE rid NOT IN (SELECT id FROM reco)');
  }
  /* se dio de baja o se pasó a «por instalar» a un cliente con una orden pendiente: se cancela, para que no se haga de más */
  recoQuitar(cid) { this.sql.exec('DELETE FROM reco WHERE cid=?', cid); this.sql.exec('DELETE FROM reco_ack WHERE rid NOT IN (SELECT id FROM reco)'); }
  /* se llama al guardar clientes: mira solo los registros que cambiaron en este pedido */
  recoDetectar(existing, next, data, u) {
    const its = isPlain(data) && isPlain(data.items) ? data.items : null;
    if (!its || !isPlain(next) || !isPlain(next.items)) return;
    for (const k of Object.keys(its)) {
      const a = existing && isPlain(existing.items) ? existing.items[k] : null, b = next.items[k];
      if (!isPlain(a) || !isPlain(b)) continue;
      if (a.estado === 'suspendido' && b.estado === 'activo') this.recoEncolar(k, b, u, 'r');
      else if (a.estado !== 'suspendido' && b.estado === 'suspendido') this.recoEncolar(k, b, u, 'c');
      else if (a.estado === 'activo' && b.estado !== 'activo') this.recoQuitar(k);
    }
  }
  /* el router consulta. Versión 2 (?v=2): «id:acc:ip:usuario:nombre,…» con los cortes (acc c) y reconexiones (acc r) que le tocan y todavía no hizo. Versión 1 (scripts viejos, que solo
     reactivan): «id:ip:usuario,…» solo con las reconexiones. Vacío si no hay nada. No escribe en la base. */
  async routerRecoPoll(request, url) {
    const r = await this.routerRecoAuth(request);
    (this.RVISTO = this.RVISTO || {})[r.id] = Date.now();
    const v2 = !!url && url.searchParams.get('v') === '2', desde = Date.now() - RECO_GUARDA_MS, ns = this.recoNodos(r).join(',');
    const filas = v2
      ? this.q("SELECT id,acc,ip,usuario,nombre FROM reco WHERE ts>?1 AND NOT EXISTS (SELECT 1 FROM reco_ack a WHERE a.rid=reco.id AND a.router=?2) AND (acc IS NOT 'c' OR ?3='' OR instr(',' || ?3 || ',', ',' || lower(trim(coalesce(nodo,''))) || ',') > 0) ORDER BY ts LIMIT ?4", desde, r.id, ns, RECO_LOTE)
      : this.q("SELECT id,acc,ip,usuario,nombre FROM reco WHERE ts>?1 AND acc IS NOT 'c' AND NOT EXISTS (SELECT 1 FROM reco_ack a WHERE a.rid=reco.id AND a.router=?2) ORDER BY ts LIMIT ?3", desde, r.id, RECO_LOTE);
    return filas.map(x => v2 ? [x.id, x.acc === 'c' ? 'c' : 'r', x.ip || '', x.usuario || '', recoNombre(x.nombre)].join(':') : x.id + ':' + (x.ip || '') + ':' + (x.usuario || '')).join(',');
  }
  /* el router avisa cuáles ya hizo: ?ok=id1,id2 */
  async routerRecoOk(request, url) {
    const r = await this.routerRecoAuth(request);
    (this.RVISTO = this.RVISTO || {})[r.id] = Date.now();
    let n = 0;
    for (const id of String(url.searchParams.get('ok') || '').split(',').map(x => x.trim()).filter(x => /^[0-9a-f]{10}$/.test(x)).slice(0, RECO_LOTE)) {
      if (!this.q1('SELECT 1 x FROM reco WHERE id=?', id)) continue;
      this.sql.exec('INSERT OR IGNORE INTO reco_ack(rid,router,ts) VALUES(?,?,?)', id, r.id, Date.now()); n++;
    }
    return { ok: true, n };
  }
  /* para la pantalla de cortes: lo último que se mandó a los routers, a cuáles les toca y cuáles ya lo hicieron */
  recoVer() {
    const routers = this.q('SELECT id,nombre,nodos FROM routers WHERE rth IS NOT NULL ORDER BY nombre COLLATE NOCASE');
    const items = this.q('SELECT id,cid,nombre,ip,usuario,ts,por,acc,nodo FROM reco ORDER BY ts DESC LIMIT 20').map(x => ({
      id: x.id, cid: x.cid, nombre: x.nombre, ip: x.ip, usuario: x.usuario, ts: x.ts, por: x.por, acc: x.acc === 'c' ? 'c' : 'r', nodo: x.nodo || '',
      esperan: routers.filter(r => this.recoLeToca(r, x)).map(r => r.id),
      hechos: this.q('SELECT router FROM reco_ack WHERE rid=?', x.id).map(a => a.router)
    }));
    return { routers: routers.map(r => ({ id: r.id, nombre: r.nombre, nodos: r.nodos || '', visto: (this.RVISTO && this.RVISTO[r.id]) || null })), items };
  }

  /* ----- pruebas de conexión (ping) -----
     El sistema no entra a los routers: la oficina o el técnico pide la prueba, un router (que viene consultando con su propio token de ping) la toma,
     hace el ping a la IP del cliente desde la red de la empresa y manda solo el resultado. Solo se prueban IPs de clientes cargados. */
  async routerPingToken(id) {
    const secret = b64u(rnd(24));
    this.sql.exec('UPDATE routers SET pth=?, pvisto=NULL WHERE id=?', await sha(secret), id);
    return id + '.' + secret;
  }
  async routerPingAuth(request) {
    const ip = this.clientIp(request), key = 'rtr|' + ip;
    if (this.locked(key)) throw httpErr(429, 'Demasiados intentos. Esperá un momento.', 'resource_exhausted');
    const tk = String((request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')).trim(), i = tk.indexOf('.');
    const r = i > 0 ? this.q1('SELECT * FROM routers WHERE id=?', tk.slice(0, i)) : null;
    if (!r || !r.pth || !safeEq(await sha(tk.slice(i + 1)), r.pth)) { this.addFail(key, 8); throw httpErr(401, 'Token de router inválido.', 'unauthenticated'); }
    this.clearFail(key);
    return r;
  }
  /* una sola IPv4 válida (con o sin /32) de lo que está cargado en la ficha */
  ipUna(t) {
    const m = String(t == null ? '' : t).trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/32)?$/);
    if (!m || m.slice(1).some(x => Number(x) > 255)) return '';
    const ip = m.slice(1).map(Number).join('.');
    return ip === '0.0.0.0' || ip.startsWith('127.') ? '' : ip;
  }
  pingRouters() { return this.q('SELECT id,nombre,pvisto FROM routers WHERE pth IS NOT NULL'); }
  /* el router que corresponde al cliente: el de su «nodo» si ese router hace pruebas; si no, cualquiera que esté consultando */
  pingRouterDe(nodo) {
    const vivo = r => r.pvisto && Date.now() - r.pvisto < PING_VIVO_MS, k = String(nodo || '').trim().toLowerCase(), todos = this.pingRouters();
    const suyo = k ? todos.find(r => r.nombre.toLowerCase() === k) : null;
    if (suyo) return { suyo, ok: vivo(suyo) };
    const alguno = todos.find(vivo);
    return { suyo: null, ok: !!alguno, hay: todos.length > 0 };
  }
  pingView(r, u) {
    const hecho = r.estado === 'hecho';
    return { id: r.id, cid: r.cid, ip: r.ip, estado: r.estado, ts: r.ts, hecho: r.hecho || null, sent: hecho ? r.sent : null, rec: hecho ? r.rec : null, avg: hecho && r.avg != null ? r.avg : null, router: r.router && !(u && u.role === 'tecnico') ? ((this.q1('SELECT nombre FROM routers WHERE id=?', r.router) || {}).nombre || '') : '' };
  }
  /* pasa a «vencido» lo que nadie atendió a tiempo */
  pingVencer() {
    const t = Date.now(), ve = Number(this.env.PING_VENCE_MS) || 90e3;   // en reposo el router pregunta una vez por minuto: tiene que alcanzar el tiempo para que la vea
    this.sql.exec("UPDATE pings SET estado='vencido', hecho=? WHERE (estado='pend' AND ts<?) OR (estado='toma' AND tomado<?)", t, t - ve, t - ve);
  }
  pingPedir(u, b) {
    if (!effPerms(u).ping) throw httpErr(403, 'No tenés permiso para probar la conexión de los clientes.', 'permission_denied');
    const cid = String(isPlain(b) ? b.cid : '');
    if (!ID_RE.test(cid)) throw httpErr(400, 'Falta el cliente.');
    const c = this.clienteDe(cid);
    if (!c) throw httpErr(404, 'No existe ese cliente.');
    const ip = this.ipUna(c.ip);
    if (!ip) throw httpErr(400, 'Este cliente no tiene una IP cargada en su ficha (o tiene más de una). Cargala para poder probarlo.');
    this.pingVencer();
    const ya = this.q1("SELECT * FROM pings WHERE cid=? AND estado IN ('pend','toma') AND ts>?", cid, Date.now() - 30e3);
    if (ya) return this.pingView(ya, u);
    /* topes por persona: los técnicos tienen menos (la prueba es para usarla en un trabajo, no para repetirla ni recorrer clientes) */
    const topes = u.role === 'admin' ? [[60e3, 12, 'Hiciste muchas pruebas seguidas. Esperá un momento.']]
      : u.role === 'tecnico' ? [[60e3, 3, 'Hiciste varias pruebas seguidas. Esperá un minuto.'], [600e3, 10, 'Ya hiciste muchas pruebas en los últimos minutos. Probá de nuevo en un rato; si es urgente, pedile a la oficina.'], [864e5, 40, 'Llegaste al máximo de pruebas de hoy. Pedile a la oficina que lo pruebe.']]
      : [[60e3, 12, 'Hiciste muchas pruebas seguidas. Esperá un momento.'], [600e3, 60, 'Ya hiciste muchas pruebas en los últimos minutos. Probá de nuevo en un rato.']];
    for (const [ms, max, msg] of topes) if (this.q1('SELECT COUNT(*) n FROM pings WHERE uid=? AND ts>?', u.id, Date.now() - ms).n >= max) throw httpErr(429, msg, 'resource_exhausted');
    const rr = this.pingRouterDe(c.nodo);
    if (!rr.ok) {
      if (rr.suyo) throw httpErr(409, u.role === 'tecnico' ? 'Las pruebas de conexión no están disponibles ahora. Avisale al administrador.' : 'El router de este cliente (' + rr.suyo.nombre + ') no está atendiendo las pruebas ahora. Avisale al administrador.', 'failed_precondition');
      throw httpErr(409, rr.hay ? 'Ningún router está atendiendo las pruebas ahora. Avisale al administrador.' : 'Todavía no hay un router configurado para hacer pruebas de conexión.', 'failed_precondition');
    }
    const id = 'g' + hex(rnd(7));
    this.sql.exec("INSERT INTO pings(id,cid,ip,nodo,uid,ts,estado) VALUES(?,?,?,?,?,?,'pend')", id, cid, ip, String(c.nodo || '').slice(0, 40), u.id, Date.now());
    return this.pingView(this.q1('SELECT * FROM pings WHERE id=?', id), u);
  }
  pingVer(u, id) {
    if (!effPerms(u).ping) throw httpErr(403, 'No tenés permiso para probar la conexión de los clientes.', 'permission_denied');
    this.pingVencer();
    const r = this.q1('SELECT * FROM pings WHERE id=?', id);
    if (!r || (r.uid !== u.id && u.role !== 'admin')) throw httpErr(404, 'No existe esa prueba.');
    return this.pingView(r, u);
  }
  /* ¿hay que consultar seguido? Sí si alguien pidió una prueba hace poco o abrió la ficha de un cliente para pedirla (ver pingArmar) */
  pingActivo() {
    const t = Date.now(), arm = this.q1("SELECT v FROM meta WHERE k='pingarm'");
    if (arm && t - Number(arm.v) < PING_ARMADO_MS) return true;
    return !!this.q1('SELECT 1 x FROM pings WHERE ts>? LIMIT 1', t - PING_ARMADO_MS);
  }
  /* la ficha de un cliente con IP se abrió: el router pasa a consultar cada 10 s para que, cuando se toque «Probar conexión», conteste enseguida */
  pingArmar(u) {
    if (!effPerms(u).ping) throw httpErr(403, 'No tenés permiso para probar la conexión de los clientes.', 'permission_denied');
    const t = Date.now(), arm = this.q1("SELECT v FROM meta WHERE k='pingarm'");
    if ((!arm || t - Number(arm.v) > 60e3) && this.pingRouters().length) this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('pingarm',?)", String(t));
    return { ok: true };
  }
  /* el router consulta: devuelve «id:ip,id:ip» (texto simple, fácil de leer en RouterOS) y deja marcado que las tomó.
     Si nadie está probando nada, agrega «s5»: el script nuevo del router se saltea esas 5 corridas (consulta una vez por minuto en vez de cada 10 s).
     El script de antes no entiende «s5» y lo ignora (sigue consultando cada 10 s, pero ya no escribe en la base cada vez). */
  async routerPingPoll(request) { return this.pingPollDe(await this.routerPingAuth(request)); }
  pingPollDe(r) {
    if (!r.pvisto || Date.now() - r.pvisto > 25e3) this.sql.exec('UPDATE routers SET pvisto=? WHERE id=?', Date.now(), r.id);
    this.pingVencer();
    const mine = r.nombre.toLowerCase(), nombres = new Set(this.pingRouters().map(x => x.nombre.toLowerCase()));
    const out = [];
    for (const p of this.q("SELECT id,ip,nodo FROM pings WHERE estado='pend' ORDER BY ts LIMIT 20")) {
      const n = String(p.nodo || '').trim().toLowerCase();
      if (n && nombres.has(n) && n !== mine) continue;   // es de otro router que también hace pruebas
      this.sql.exec("UPDATE pings SET estado='toma', router=?, tomado=? WHERE id=? AND estado='pend'", r.id, Date.now(), p.id);
      out.push(p.id + ':' + p.ip);
      if (out.length >= 5) break;
    }
    if (!out.length && !this.pingActivo()) out.push('s' + PING_SALTOS);
    return out.join(',');
  }
  /* «3ms», «3ms383us», «00:00:00.003» o «3» → milisegundos */
  pingMs(v) {
    const t = String(v == null ? '' : v).trim();
    if (!t) return null;
    let m = t.match(/^(\d+):(\d+):(\d+(?:\.\d+)?)$/);
    if (m) return Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1e4) / 10;
    if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t);
    let ms = 0, any = false; const re = /(\d+(?:\.\d+)?)(ms|us|s)/g;
    while ((m = re.exec(t))) { any = true; ms += Number(m[1]) * (m[2] === 's' ? 1000 : m[2] === 'us' ? 0.001 : 1); }
    return any ? Math.round(ms * 10) / 10 : null;
  }
  async routerPingResult(request, url) { return this.pingResultDe(await this.routerPingAuth(request), url); }
  /* las pruebas de conexión también las puede hacer el servidor del contenedor (yapur_ping.py) con el token del lector: figura en Routers como «Servidor (Proxmox)» */
  async lectorPing(request, url, metodo) {
    const ip = this.clientIp(request), key = 'olt|' + ip;
    if (this.locked(key)) throw httpErr(429, 'Demasiados intentos. Esperá un momento.', 'resource_exhausted');
    const tk = String((request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')).trim(), c = this.oltRaw();
    if (!c.th || !tk || !safeEq(await sha(tk), c.th)) { this.addFail(key, 8); throw httpErr(401, 'Token inválido.', 'unauthenticated'); }
    this.clearFail(key);
    /* ?de=pc: la PC de la oficina como respaldo; solo hace pruebas cuando el servidor del contenedor lleva más de 2 minutos sin consultar */
    const pc = url.searchParams.get('de') === 'pc', [rid, rnom] = pc ? ['lector-pc', 'PC de la oficina (respaldo)'] : ['lector', 'Servidor (Proxmox)'];
    let r = this.q1('SELECT * FROM routers WHERE id=?', rid);
    if (!r) { this.sql.exec("INSERT INTO routers(id,nombre,th,kinds,creado,pth) VALUES(?,?,'-','',?,'-')", rid, rnom, Date.now()); r = this.q1('SELECT * FROM routers WHERE id=?', rid); }
    if (pc && metodo === 'GET') {
      const srv = this.q1("SELECT pvisto FROM routers WHERE id='lector'");
      if (srv && srv.pvisto && Date.now() - srv.pvisto < 150e3) { if (!r.pvisto || Date.now() - r.pvisto > 25e3) this.sql.exec('UPDATE routers SET pvisto=? WHERE id=?', Date.now(), rid); return 's' + PING_SALTOS; }
    }
    return metodo === 'GET' ? this.pingPollDe(r) : this.pingResultDe(r, url);
  }
  pingResultDe(r, url) {
    const id = String(url.searchParams.get('id') || ''), sent = parseInt(url.searchParams.get('sent') || '', 10), rec = parseInt(url.searchParams.get('rec') || '', 10);
    if (!/^g[0-9a-f]{14}$/.test(id) || !(sent >= 1 && sent <= 10) || !(rec >= 0 && rec <= sent)) throw httpErr(400, 'Faltan datos del resultado (id, sent, rec).');
    let avg = this.pingMs(url.searchParams.get('avg'));
    if (avg != null && !(avg >= 0 && avg <= 60000)) avg = null;
    const p = this.q1('SELECT * FROM pings WHERE id=?', id);
    if (!p || p.router !== r.id) throw httpErr(404, 'Esa prueba no es de este router.');
    if (p.estado === 'hecho') return { ok: true };
    this.sql.exec("UPDATE pings SET estado='hecho', hecho=?, sent=?, rec=?, avg=? WHERE id=?", Date.now(), sent, rec, rec > 0 ? avg : null, id);
    return { ok: true };
  }

  /* ----- ubicación de los técnicos ----- */
  ubicHorario() {
    const r = this.q1("SELECT v FROM meta WHERE k='ubic_horario'");
    const [d, h] = String(r && r.v || '8,20').split(',').map(Number);
    return horaOk(d, h) ? { desde: d, hasta: h } : { desde: 8, hasta: 20 };
  }
  ubicPlan() {
    const r = this.q1("SELECT v FROM meta WHERE k='ubic_plan'");
    let p = {};
    try { p = JSON.parse(r && r.v || '{}'); } catch (e) { p = {}; }
    if (!isPlain(p)) p = {};
    const cortado = isPlain(p.cortado) && trOk(p.cortado.m) && trOk(p.cortado.t) && p.cortado.m[1] < p.cortado.t[0] ? { m: p.cortado.m, t: p.cortado.t } : null;
    const dias = {};
    for (let i = 0; i < 7; i++) dias[i] = cortado && isPlain(p.dias) && p.dias[i] === 'cortado' ? 'cortado' : 'corrido';
    const fechas = {};
    if (isPlain(p.fechas)) for (const [f, mo] of Object.entries(p.fechas)) if (/^\d{4}-\d{2}-\d{2}$/.test(f) && (mo === 'cortado' || mo === 'corrido')) fechas[f] = mo;
    return { corrido: this.ubicHorario(), cortado, dias, fechas };
  }
  /* el horario de un día: los tramos [[desde,hasta],…], el modo y la ventana de afuera (del primer desde al último hasta) */
  ubicDia(fecha, plan) {
    const tramos = ubicTramosDe(plan || this.ubicPlan(), fecha);
    return { tramos, modo: tramos.length === 2 ? 'cortado' : 'corrido', desde: tramos[0][0], hasta: tramos[tramos.length - 1][1] };
  }
  ubicDentro(ts, tr) { return ubicEnTramos(tr, arTime(ts).min); }
  ubicAcepto(uid) { return !!this.q1('SELECT 1 x FROM meta WHERE k=?', 'ubicok:' + uid); }
  /* a qué hora (ms) la oficina le cortó el GPS a un técnico en un día; null si no se lo cortó */
  ubicCorteDe(uid, dia) {
    const r = this.q1('SELECT v FROM meta WHERE k=?', 'ubiccorte:' + uid + ':' + dia), t = r ? Number(r.v) : 0;
    return t > 0 ? t : null;
  }
  ubicEstado(u) {
    const ahora = Date.now(), fecha = arTime(ahora).fecha, h = this.ubicDia(fecha), corte = u.role === 'tecnico' ? this.ubicCorteDe(u.id, fecha) : null;
    const tramos = ubicTramosCorte(h.tramos, arDayStart(fecha), corte);
    return { aplica: u.role === 'tecnico', acepto: this.ubicAcepto(u.id), fecha, desde: tramosApk(tramos)[0][0], hasta: tramosApk(tramos).slice(-1)[0][1], tramos: tramosApk(tramos), modo: h.modo, dentro: !(corte && ahora >= corte) && this.ubicDentro(ahora, tramos), corte, dias: UBIC_DIAS, novedades: this.tecNovedades(u) };
  }
  /* cuántas de SUS órdenes (asignadas a él) cambiaron desde la última vez que las miró: una orden nueva, una que le volvieron a
     asignar, un comentario… con mirar el campo «mod» alcanza, sin tener que distinguir de qué se trata. Lo pide el APK junto con
     el horario (misma llamada, cada 10 minutos) para poder avisarle con una notificación aunque tenga la app cerrada. */
  tecNovedades(u) {
    if (u.role !== 'tecnico') return 0;
    const visto = Number((this.q1('SELECT v FROM meta WHERE k=?', 'ordvisto:' + u.id) || {}).v) || 0;
    const cur = arTime(Date.now()).fecha.slice(0, 7);
    let n = 0;
    for (const mk of [prevMesKey(cur), cur]) {
      const d = this.readDoc('ordenes', mk), items = d && isPlain(d.items) ? d.items : {};
      for (const k in items) {
        const o = items[k];
        if (!isPlain(o) || !(Number(o.mod) > visto)) continue;
        if (o.tecnico === u.id) n++;
        else if (!o.tecnico && o.estado === 'hecha' && o.cerroPorId && o.cerroPorId !== u.id) n++;   /* la oficina cerró una orden sin técnico: el equipo tiene que enterarse de que ya fue */
      }
    }
    return n;
  }
  /* el técnico marca como vistas sus novedades: se llama al entrar a la pestaña de Órdenes */
  ordenesVisto(u) {
    const ts = Date.now();
    if (u.role === 'tecnico') this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'ordvisto:' + u.id, String(ts));
    return { ok: true, visto: ts };
  }
  /* la oficina corta el GPS de un técnico desde una hora de hoy (por defecto, ahora): desde ahí no se guarda nada más, se borra lo que ya había guardado
     desde esa hora y esa hora queda como el fin de su jornada. Sirve cuando el regreso a la base no se detectó solo. «Reanudar» lo deshace hacia adelante. */
  ubicCortar(admin, b) {
    const t = this.USERS.get(String(b.uid || ''));
    if (!t || t.role !== 'tecnico') throw httpErr(404, 'No se encontró ese técnico.');
    const ahora = Date.now(), dia = arTime(ahora).fecha, t0 = arDayStart(dia), tr = this.ubicDia(dia).tramos;
    let ts = b.ts == null || b.ts === '' ? ahora : Number(b.ts);
    if (!Number.isFinite(ts)) throw httpErr(400, 'La hora del corte no es válida.');
    ts = Math.round(ts);
    if (ts > ahora + 60e3) throw httpErr(400, 'Esa hora todavía no llegó: elegí la hora a la que se fue, o una anterior.');
    ts = Math.min(ts, ahora);
    if (ts <= t0 + tr[0][0] * 3600e3) throw httpErr(400, 'Esa hora es anterior al comienzo de su horario de hoy (' + horaTxt(tr[0][0]) + ').');
    this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'ubiccorte:' + t.id + ':' + dia, String(ts));
    const borrados = (this.q1('SELECT COUNT(*) n FROM ubic WHERE uid=? AND ts>=?', t.id, ts) || {}).n || 0;
    if (borrados) { this.sql.exec('DELETE FROM ubic WHERE uid=? AND ts>=?', t.id, ts); this.ubicMem.clear(); }
    /* su jornada de hoy termina en el corte (salvo que la oficina ya haya cargado las horas a mano: eso manda) */
    let jornada = 'sin_jornada';
    const f = this.jornadaFilaHoras(t.id, dia);
    if (f && f.adj) jornada = 'corregida_a_mano';
    else if (f && f.ingreso >= ts) { this.sql.exec('DELETE FROM jornada WHERE uid=? AND dia=?', t.id, dia); jornada = 'sin_jornada'; }
    else if (f) {
      const ev = (Array.isArray(f.ev) ? f.ev : []).filter(e => Array.isArray(e) && e[0] < ts);
      ev.push([ts, 1]);
      this.sql.exec('UPDATE jornada SET regreso=?, en_base=1, ult=?, ev=?, ingreso2=? WHERE uid=? AND dia=?', ts, ts, JSON.stringify(ev.slice(-40)), f.ingreso2 && f.ingreso2 < ts ? f.ingreso2 : null, t.id, dia);
      jornada = 'cerrada';
    }
    for (const s of this.conexiones()) if (s.uid === t.id) this.sse(s, 'ubic', { corte: ts });
    return { ok: true, uid: t.id, dia, corte: ts, borrados, jornada };
  }
  ubicReanudar(admin, b) {
    const t = this.USERS.get(String(b.uid || ''));
    if (!t || t.role !== 'tecnico') throw httpErr(404, 'No se encontró ese técnico.');
    const dia = arTime(Date.now()).fecha;
    this.sql.exec('DELETE FROM meta WHERE k=?', 'ubiccorte:' + t.id + ':' + dia);
    for (const s of this.conexiones()) if (s.uid === t.id) this.sse(s, 'ubic', { corte: null });
    return { ok: true, uid: t.id, dia, corte: null };
  }
  ubicGuardar(u, b) {
    if (u.role !== 'tecnico') throw httpErr(403, 'Solo los técnicos comparten su ubicación.');
    if (!this.ubicAcepto(u.id)) throw httpErr(409, 'Primero hay que aceptar el aviso de ubicación.', 'sin_aceptar');
    const pl = this.ubicPlan(), now = Date.now(), h = this.ubicDia(arTime(now).fecha, pl);
    const pts = (Array.isArray(b.pts) ? b.pts : [b]).filter(isPlain).slice(0, 30);
    pts.forEach(x => { const t = Number(x.ts); x._ts = isFinite(t) && t <= now + 60e3 && t >= now - 15 * 60e3 ? t : now; });
    pts.sort((x, y) => x._ts - y._ts);
    let n = 0, fuera = 0, cortados = 0, frenados = 0;
    const nivel = this.frenoNivel().nivel;
    if (!this.ubicUlt) this.ubicUlt = new Map();
    const cortes = {};   // día → hora del corte de la oficina (o null)
    for (const x of pts) {
      const lat = Number(x.lat), lng = Number(x.lng);
      if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) continue;
      const dia = arTime(x._ts).fecha;
      if (!(dia in cortes)) cortes[dia] = this.ubicCorteDe(u.id, dia);
      if (cortes[dia] && x._ts >= cortes[dia]) { cortados++; continue; }   // la oficina le cortó el GPS: lo que llegue desde esa hora se descarta
      if (!this.ubicDentro(x._ts, ubicTramosDe(pl, dia))) { fuera++; continue; }
      if (nivel && this.ubicUlt.get(u.id) > x._ts - FRENO_SEG[nivel] * 1e3) { frenados++; continue; }   // freno del cupo: se saltea sin leer ni escribir en la base
      if (this.q1('SELECT 1 x FROM ubic WHERE uid=? AND ts>? AND ts<?', u.id, x._ts - UBIC_MIN_MS, x._ts + UBIC_MIN_MS)) continue;   // ya hay uno a menos de 20 s (también sirve para los puntos que llegan tarde)
      const acc = Number(x.acc);
      this.sql.exec('INSERT OR REPLACE INTO ubic(uid,ts,lat,lng,acc) VALUES(?,?,?,?,?)', u.id, x._ts, Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6, isFinite(acc) && acc >= 0 ? Math.min(Math.round(acc), 99999) : null);
      n++; this.ubicUlt.set(u.id, x._ts);
      { const ck = u.id + '|' + arDayStart(dia), cc = this.ubicMem.get(ck); if (cc && x._ts <= cc.last) this.ubicMem.delete(ck); }   // un punto que llega tarde: se vuelve a leer el día
      this.jornadaAuto(u, x._ts, lat, lng, Number(x.acc));
    }
    this.mantenimiento();   // borrar lo viejo recorre toda la tabla de posiciones: corre cada varias horas, no con cada posición
    const hoy = arTime(now).fecha, corteHoy = hoy in cortes ? cortes[hoy] : this.ubicCorteDe(u.id, hoy), tramos = ubicTramosCorte(h.tramos, arDayStart(hoy), corteHoy);
    return { ok: true, guardados: n, freno: { nivel, seg: FRENO_SEG[nivel] }, frenados, fuera_horario: n === 0 && fuera > 0, cortado: n === 0 && cortados > 0, desde: tramosApk(tramos)[0][0], hasta: tramosApk(tramos).slice(-1)[0][1], tramos: tramosApk(tramos), corte: corteHoy };
  }
  /* ----- latido: lo que el celular dice de sí mismo, sin posición ni nada fuera de horario -----
     Cada minuto, dentro del horario, la app (o el servicio del APK) manda si la ubicación está prendida, si la app tiene permiso y cuánta batería queda.
     Sirve para que, cuando un técnico queda «sin señal», se sepa si apagó la ubicación, le sacó el permiso a la app o la app directamente dejó de responder
     (cerrada, sin datos, celular apagado o sin batería). El servidor lo guarda solo si llega dentro del horario y no tiene más que el último valor y los
     tramos en que la ubicación estuvo apagada (a qué hora y por cuánto): se borra a los 14 días, igual que las posiciones. */
  ubicLatidoDe(uid) {
    const r = this.q1('SELECT v FROM meta WHERE k=?', 'ubiclat:' + uid);
    try { const j = r && JSON.parse(r.v); return isPlain(j) && Number.isFinite(j.ts) ? j : null; } catch (e) { return null; }
  }
  ubicApagadosDe(uid, dia) {
    const r = this.q1('SELECT v FROM meta WHERE k=?', 'ubicev:' + uid + ':' + dia);
    try { const j = r && JSON.parse(r.v); return Array.isArray(j) ? j.filter(x => isPlain(x) && Number.isFinite(x.d)) : []; } catch (e) { return []; }
  }
  ubicLatido(u, b) {
    if (u.role !== 'tecnico') throw httpErr(403, 'Solo los técnicos comparten su ubicación.');
    if (!this.ubicAcepto(u.id)) throw httpErr(409, 'Primero hay que aceptar el aviso de ubicación.', 'sin_aceptar');
    const now = Date.now(), dia = arTime(now).fecha, corte = this.ubicCorteDe(u.id, dia), tr = ubicTramosCorte(this.ubicDia(dia).tramos, arDayStart(dia), corte);
    if ((corte && now >= corte) || !this.ubicDentro(now, tr)) return { ok: true, guardado: false };   // fuera de horario no se toma nada
    b = isPlain(b) ? b : {};
    const flag = v => v === 1 || v === true ? 1 : v === 0 || v === false ? 0 : null;
    const ant = this.ubicLatidoDe(u.id), pv = ant && ant.ts >= arDayStart(dia) ? ant : null;
    /* lo que esta vez no vino (la página, por ejemplo, no sabe si el GPS está prendido) conserva lo último que se sabía de hoy */
    const mg = { gps: flag(b.gps), red: flag(b.red), perm: flag(b.perm), bat: Number.isInteger(b.bat) && b.bat >= 0 && b.bat <= 100 ? b.bat : null };
    for (const k of Object.keys(mg)) if (mg[k] === null && pv && pv[k] != null) mg[k] = pv[k];
    const off = mg.perm === 0 ? 'permiso' : mg.gps === 0 && mg.red === 0 ? 'ubicacion' : null;
    const evK = 'ubicev:' + u.id + ':' + dia, ev = this.ubicApagadosDe(u.id, dia), ab = ev.length && ev[ev.length - 1].h == null ? ev[ev.length - 1] : null;
    let cambio = false;
    if (off && !ab) { ev.push({ d: now, t: off, u: now }); cambio = true; }
    else if (off && ab && ab.t !== off) { ab.h = now; ev.push({ d: now, t: off, u: now }); cambio = true; }
    else if (off && ab && now - (ab.u || ab.d) > 4 * 60e3) { ab.u = now; cambio = true; }
    else if (!off && ab) { ab.h = now; cambio = true; }
    if (cambio) this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', evK, JSON.stringify(ev.slice(-30)));
    this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'ubiclat:' + u.id, JSON.stringify({ ts: now, ...mg, via: b.via === 'apk' ? 'apk' : 'web', off }));
    return { ok: true, guardado: true, freno: { nivel: this.frenoNivel().nivel, seg: FRENO_SEG[this.frenoNivel().nivel] } };
  }
  ubicMotivo(lat, estado, ahora, iniTr, apag) { return ubicMotivoDe(lat, estado, ahora, iniTr, apag); }
  /* lo liviano que consulta la oficina cada minuto: quién lleva ≥15 min sin señal en este momento */
  ubicAlerta() {
    const pl = this.ubicPlan(), ahora = Date.now(), hoy = arTime(ahora).fecha, trHoy = ubicTramosDe(pl, hoy), dentro = this.ubicDentro(ahora, trHoy);
    const out = { ahora, dentro, umbral: UBIC_ALERTA_MIN, sin: [] };
    if (!dentro) return out;
    const t0 = arDayStart(hoy), minAhora = arTime(ahora).min / 60, trAct = trHoy.find(t => minAhora >= t[0] && minAhora < t[1]), iniTr = trAct ? t0 + trAct[0] * 3600e3 : t0;
    for (const u of this.USERS.values()) {
      if (u.role !== 'tecnico' || !u.activo || !this.ubicAcepto(u.id)) continue;
      const corte = this.ubicCorteDe(u.id, hoy);
      if (corte && ahora >= corte) continue;
      const ult = this.q1('SELECT ts FROM ubic WHERE uid=? AND ts>=? ORDER BY ts DESC LIMIT 1', u.id, iniTr), ref = ult ? ult.ts : iniTr, min = Math.floor((ahora - ref) / 60000);
      if (min < UBIC_ALERTA_MIN) continue;
      const estado = ult ? 'sin_senal' : 'sin_datos', motivo = this.ubicMotivo(this.ubicLatidoDe(u.id), estado, ahora, iniTr, this.ubicApagadosDe(u.id, hoy));
      out.sin.push({ id: u.id, nombre: u.nombre, min, desde: ult ? ult.ts : null, estado, motivo });
    }
    out.sin.sort((a, b) => b.min - a.min);
    return out;
  }
  /* Las posiciones de un técnico en un día. La oficina las pide cada minuto con la pantalla «Técnicos» abierta, y leer todas (cientos por técnico) en cada pedido gastaba
     el cupo de lecturas: se guardan en memoria y cada pedido lee solo las que llegaron después de la última (el servidor, mientras está despierto). */
  ubicPuntos(uid, t0, t1) {
    const k = uid + '|' + t0;
    let c = this.ubicMem.get(k);
    if (!c) { c = { rows: [], last: t0 - 1 }; this.ubicMem.set(k, c); if (this.ubicMem.size > 80) this.ubicMem.delete(this.ubicMem.keys().next().value); }
    const nuevos = this.q('SELECT ts,lat,lng FROM ubic WHERE uid=? AND ts>? AND ts<? ORDER BY ts', uid, c.last, t1);
    if (nuevos.length) { for (const r of nuevos) c.rows.push(r); c.last = nuevos[nuevos.length - 1].ts; }
    return c.rows;
  }
  ubicLista(dia) {
    const pl = this.ubicPlan(), ahora = Date.now(), hoy = arTime(ahora).fecha;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || isNaN(arDayStart(dia))) dia = hoy;
    const t0 = arDayStart(dia), t1 = t0 + 864e5;
    const h = this.ubicDia(dia, pl), trHoy = ubicTramosDe(pl, hoy);
    const esHoy = dia === hoy, dentro = this.ubicDentro(ahora, trHoy), jc = this.jornadaBase(), laborable = jc.dias.includes(new Date(arDayStart(dia) + 12 * 3600e3).getUTCDay());
    /* desde cuándo corre el tramo en que estamos (hoy): un punto de la mañana no cuenta como señal de la tarde */
    const minAhora = arTime(ahora).min / 60, trAct = esHoy && dentro ? trHoy.find(t => minAhora >= t[0] && minAhora < t[1]) : null, iniTr = trAct ? t0 + trAct[0] * 3600e3 : 0;
    const tecnicos = [...this.USERS.values()].filter(u => u.role === 'tecnico' && u.activo).map(u => {
      const ultima = this.q1('SELECT ts,lat,lng,acc FROM ubic WHERE uid=? AND ts>=? AND ts<? ORDER BY ts DESC LIMIT 1', u.id, t0, t1) || null;
      const todos = this.ubicPuntos(u.id, t0, t1);
      const paso = Math.max(1, Math.ceil(todos.length / 240));
      const ruta = todos.filter((_, i) => i % paso === 0 || i === todos.length - 1).map(r => [r.ts, r.lat, r.lng]);
      const acepto = this.ubicAcepto(u.id), corte = this.ubicCorteDe(u.id, dia);
      /* estado (solo hoy): sin_aceptar · cortado (la oficina le cortó el GPS) · fuera_horario · sin_datos (no mandó nada) · en_linea (≤10 min) · sin_senal */
      let estado = 'historico';
      if (!acepto) estado = 'sin_aceptar';
      else if (esHoy && corte) estado = 'cortado';
      else if (esHoy) { const ult = ultima && ultima.ts >= iniTr ? ultima : null; estado = !dentro ? 'fuera_horario' : !ult ? 'sin_datos' : ahora - ult.ts <= UBIC_HUECO_MS ? 'en_linea' : 'sin_senal'; }
      /* con corte, lo que pasó desde esa hora no es «sin señal»: se mira el día como si «ahora» fuera el corte */
      const huecos = !acepto ? [] : corte ? ubicHuecosDia(todos.map(r => r.ts), t0, h.tramos, corte, true).map(g => ({ desde: g.desde, hasta: g.hasta, ...(g.inicio ? { inicio: true } : {}) })) : ubicHuecosDia(todos.map(r => r.ts), t0, h.tramos, ahora, esHoy);
      const sinSenalMin = Math.round(huecos.reduce((s, g) => s + (g.hasta - g.desde), 0) / 60000);
      /* qué dijo el celular de sí mismo: tramos con la ubicación apagada o sin permiso, y (si hoy está sin señal) el motivo probable */
      const lat = esHoy ? this.ubicLatidoDe(u.id) : null, ev = acepto ? this.ubicApagadosDe(u.id, dia) : [];
      const apagados = ev.map(x => ({ desde: x.d, hasta: x.h != null ? x.h : (esHoy && lat && ahora - lat.ts <= UBIC_LAT_MS && lat.off === x.t ? null : (x.u || x.d)), tipo: x.t }));
      const apagadoMin = Math.round(apagados.reduce((s, g) => s + ((g.hasta == null ? ahora : g.hasta) - g.desde), 0) / 60000);
      const motivo = esHoy && acepto ? this.ubicMotivo(lat, estado, ahora, iniTr, ev) : null;
      const ultimaV = ultima && jc.base ? { ...ultima, dist: distM(ultima.lat, ultima.lng, jc.base.lat, jc.base.lng) } : ultima;
      return { id: u.id, nombre: u.nombre, tel: u.tel || '', acepto, estado, corte, ultima: ultimaV, puntos: todos.length, ruta, huecos: huecos.slice(-40), sinSenalMin, motivo, latido: lat ? { ts: lat.ts, bat: lat.bat, via: lat.via } : null, apagados, apagadoMin, jornada: this.jornadaDia(u, dia, hoy, ahora, jc, laborable, h.tramos) };
    });
    return { dia, hoy, ahora, horario: { desde: h.desde, hasta: h.hasta, tramos: h.tramos, modo: h.modo }, plan: pl, dias: UBIC_DIAS, tecnicos, jornada: { base: jc.base, radio: jc.radio, tol: jc.tol, dias: jc.dias } };
  }

  /* ================= Jornada laboral: ingreso y regreso a la base de los técnicos =================
     Todo sale solo de las posiciones que manda el celular (con la app abierta), comparadas con la base:
       · INGRESO: la primera posición del día dentro del radio de la base.
       · REGRESO: cada vez que, después de haber salido, vuelve a entrar al radio. El último regreso del día es el fin de la jornada
         (los técnicos vuelven a la base a guardar los vehículos); si sale otra vez, ese regreso deja de ser el último.
     Para que una posición pegada al borde del radio no cuente como entrar y salir, se «sale» recién a 1,5 veces el radio. Una posición cuya precisión es peor que el radio (o que 50 m)
     no se usa para decidir nada.
     La hora es la del servidor (o la de la posición, que el servidor limita a los últimos 15 minutos). No hay inicio a mano: los técnicos no pueden trabajar sin pasar por la base
     (ahí buscan materiales, herramientas y vehículo), así que la jornada empieza recién cuando el celular llega a la base. Si la detección falla, la oficina carga la hora
     con el ajuste (origen «oficina»). Solo si la oficina no cargó ninguna base queda el inicio a mano. Solo se guardan horas y distancias, nunca coordenadas.
     El técnico ve un aviso en su pantalla hasta que toca «Entendido» (queda anotado), pero el registro no depende de eso. */
  jornadaBase() {
    const r = this.q1("SELECT v FROM meta WHERE k='jornada_base'");
    let b = null;
    try { b = r && JSON.parse(r.v); } catch (e) { b = null; }
    if (!isPlain(b)) b = {};
    const lat = Number(b.lat), lng = Number(b.lng);
    const base = b.lat != null && b.lng != null && isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
    const radio = Number.isInteger(b.radio) && b.radio >= 20 && b.radio <= 2000 ? b.radio : 40;
    const tol = Number.isInteger(b.tol) && b.tol >= 0 && b.tol <= 120 ? b.tol : JORNADA_TOL;
    const dias = Array.isArray(b.dias) ? [...new Set(b.dias.filter(d => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [1, 2, 3, 4, 5, 6];   // 0 = domingo
    return { base, radio, tol, dias };
  }
  jornadaFila(uid, dia) { return this.q1('SELECT ingreso, origen, dist, regreso, en_base, ult, ingreso2, ev, tr, adj FROM jornada WHERE uid=? AND dia=?', uid, dia) || null; }
  jornadaEnterado(uid) { return !!this.q1('SELECT 1 x FROM meta WHERE k=?', 'jornadaok:' + uid); }
  jornadaPos(b) {
    const lat = Number(b && b.lat), lng = Number(b && b.lng);
    return b && b.lat != null && b.lng != null && isFinite(lat) && isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0) ? { lat, lng } : null;
  }
  jornadaVista(f) { return f ? { ingreso: f.ingreso, origen: f.origen, dist: f.dist == null ? null : f.dist, regreso: f.regreso || null, enBase: !!f.en_base, ingreso2: f.ingreso2 || null } : null; }
  /* lo que ve el propio técnico */
  jornadaEstado(u) {
    const ahora = Date.now(), dia = arTime(ahora).fecha, c = this.jornadaBase();
    const horas = u.role === 'tecnico' ? this.jornadaResumen(u, '', 7).tecnicos[0] : null;
    return { aplica: u.role === 'tecnico', horas: horas ? { semana: horas.total, desde: horas.dias[0].dia, dias: horas.dias.map(x => ({ dia: x.dia, min: x.min, estado: x.estado })) } : null, enterado: this.jornadaEnterado(u.id), dia, ahora, horario: (h => ({ desde: h.desde, hasta: h.hasta, tramos: h.tramos }))(this.ubicDia(dia)), hayBase: !!c.base, corte: u.role === 'tecnico' ? this.ubicCorteDe(u.id, dia) : null, fila: this.jornadaVista(this.jornadaFila(u.id, dia)) };
  }
  jornadaSoloTecnico(u) { if (u.role !== 'tecnico') throw httpErr(403, 'Solo los técnicos registran su jornada.'); }
  /* se llama con cada posición guardada, en orden */
  jornadaAuto(u, ts, lat, lng, acc) {
    const c = this.jornadaBase();
    /* sin base, o una posición demasiado imprecisa para decir si está adentro o afuera: si el GPS dice «±80 m» y el radio es de 40, no sirve para ninguna de las dos cosas */
    if (!c.base || (isFinite(acc) && acc > Math.max(c.radio, 50))) return;
    const dia = arTime(ts).fecha, d = distM(lat, lng, c.base.lat, c.base.lng), f = this.jornadaFila(u.id, dia), now = Date.now();
    if (!f) {
      if (d <= c.radio) this.sql.exec('INSERT OR IGNORE INTO jornada(uid,dia,ingreso,origen,dist,en_base,ult,ev,tr) VALUES(?,?,?,?,?,1,?,?,?)', u.id, dia, Math.min(ts, now), 'base', d, ts, '[]', trStr(this.ubicDia(dia).tramos));
      return;
    }
    if (ts <= f.ult) return;   // una posición atrasada que llegó después de otras más nuevas no cambia nada
    /* en un día cortado, la primera vez que aparece en la base a la tarde es su «retoma» */
    if (d <= c.radio && jornadaRetoma(this.ubicDia(dia).tramos, arDayStart(dia), f, ts)) this.sql.exec('UPDATE jornada SET ingreso2=? WHERE uid=? AND dia=?', Math.min(ts, now), u.id, dia);
    /* cada entrada y salida de la base queda anotada: de ahí salen las horas de cada tramo */
    const evs = (() => { try { const a = JSON.parse(f.ev || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } })();
    const anotar = (est, t) => JSON.stringify([...evs, [t, est]].slice(-40));
    if (d <= c.radio && !f.en_base) this.sql.exec('UPDATE jornada SET regreso=?, en_base=1, ult=?, ev=? WHERE uid=? AND dia=?', Math.min(ts, now), ts, anotar(1, Math.min(ts, now)), u.id, dia);
    else if (d > c.radio * 1.5 && f.en_base) this.sql.exec('UPDATE jornada SET en_base=0, ult=?, ev=? WHERE uid=? AND dia=?', ts, anotar(0, ts), u.id, dia);
    else this.sql.exec('UPDATE jornada SET ult=? WHERE uid=? AND dia=?', ts, u.id, dia);
  }
  /* «Iniciar jornada» a mano. Con una base cargada ya NO sirve para arrancar desde cualquier lado (los técnicos tocaban «Iniciar» desde su casa y las horas
     se pagan por hora): el servidor solo la acepta si la posición que manda el celular está de verdad dentro de la base, con una precisión que sirva
     (es decir, lo mismo que habría anotado solo). Sin base cargada no hay contra qué comparar, y queda como antes (origen «manual»). */
  jornadaIngreso(u, b) {
    this.jornadaSoloTecnico(u);
    const now = Date.now(), dia = arTime(now).fecha;
    if (this.jornadaFila(u.id, dia)) return this.jornadaEstado(u);   // ya empezó: la hora no se pisa
    const c = this.jornadaBase(), pos = this.jornadaPos(b), dist = pos && c.base ? distM(pos.lat, pos.lng, c.base.lat, c.base.lng) : null;
    const acc = Number(b && b.acc), enBase = dist !== null && dist <= c.radio && !(isFinite(acc) && acc > Math.max(c.radio, 50));
    if (c.base && !enBase) throw httpErr(403, 'Tu jornada empieza sola cuando tu celular llega a la base. Si ya estuviste en la base y no se anotó, avisale a la oficina para que te cargue la hora.', 'fuera_de_base');
    this.sql.exec('INSERT INTO jornada(uid,dia,ingreso,origen,dist,en_base,ult,ev,tr) VALUES(?,?,?,?,?,?,?,?,?)', u.id, dia, now, enBase ? 'base' : 'manual', dist, enBase ? 1 : 0, now, '[]', trStr(this.ubicDia(dia).tramos));
    return this.jornadaEstado(u);
  }
  /* lo que ve la oficina de un técnico en un día: estado, horas y minutos de atraso respecto del inicio de cada tramo */
  jornadaDia(u, dia, hoy, ahora, jc, laborable, tr) {
    const v = this.jornadaVista(this.jornadaFila(u.id, dia));
    const e = jornadaEstadoDia(v, { dia, hoy, ahora, tr, base: !!jc.base, laborable, tol: jc.tol });
    const hs = this.jornadaHorasDia(u.id, dia, hoy, ahora, tr), corte = this.ubicCorteDe(u.id, dia);
    if (corte && v) { e.estado = 'termino'; e.sinRetomar = false; }   // la oficina le cortó el GPS: el día terminó ahí, no queda nada por esperar
    return Object.assign(e, { corte, horasMin: hs ? hs.min : null, horasEstado: hs ? hs.estado : null, cortado: tr.length === 2, enterado: this.jornadaEnterado(u.id), ingreso: v ? v.ingreso : null, origen: v ? v.origen : null, dist: v ? v.dist : null, regreso: v ? v.regreso : null, enBase: v ? v.enBase : false });
  }

  /* ----- horas trabajadas ----- */
  jornadaFilaHoras(uid, dia) {
    const f = this.jornadaFila(uid, dia);
    if (!f) return null;
    const j = x => { try { return x ? JSON.parse(x) : null; } catch (e) { return null; } };
    return Object.assign({}, f, { ev: j(f.ev) || [], adj: j(f.adj) });
  }
  /* las horas de un técnico en un día, con lo que la oficina necesita para revisarlas; null si no hay jornada ese día */
  jornadaHorasDia(uid, dia, hoy, ahora, tramosDia) {
    const f = this.jornadaFilaHoras(uid, dia);
    if (!f) return null;
    const h = jornadaHoras(f, { dia, hoy, ahora, tr: tramosDia }), tr = f.tr ? trParse(f.tr) : tramosDia;
    return { dia, min: h.min, estado: h.estado, estimado: h.estimado, segs: h.segs, ingreso: f.ingreso, origen: f.origen, regreso: f.regreso || null, ingreso2: f.ingreso2 || null,
      tramos: tr.length ? tr : tramosDia, ajuste: f.adj ? { nota: String(f.adj.nota || ''), por: String(f.adj.por || ''), ts: f.adj.ts || 0 } : null };
  }
  /* resumen de horas de varios días (por defecto la semana de lunes a domingo): cada técnico ve las suyas; con permiso de ver técnicos, todos */
  jornadaResumen(u, desde, dias) {
    const ahora = Date.now(), hoy = arTime(ahora).fecha, ayer90 = arTime(ahora - JORNADA_DIAS * 864e5).fecha;
    let personas;
    if (u.role === 'tecnico') personas = [u];
    else if (effPerms(u).verTecnicos) personas = [...this.USERS.values()].filter(x => x.role === 'tecnico' && x.activo);
    else throw httpErr(403, 'No tenés permiso para ver las horas de los técnicos.');
    const n = Math.min(31, Math.max(1, Math.round(Number(dias)) || 7));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(desde || '') || isNaN(arDayStart(desde))) {
      const dow = new Date(arDayStart(hoy) + 12 * 3600e3).getUTCDay();   // lunes = 1 … domingo = 0
      desde = arTime(arDayStart(hoy) + 12 * 3600e3 - ((dow + 6) % 7) * 864e5).fecha;
    }
    if (desde < ayer90) desde = ayer90;
    const fechas = [];
    for (let i = 0; i < n; i++) fechas.push(arTime(arDayStart(desde) + 12 * 3600e3 + i * 864e5).fecha);
    const pl = this.ubicPlan();
    const tecnicos = personas.map(p => {
      const dd = fechas.map(dia => this.jornadaHorasDia(p.id, dia, hoy, ahora, ubicTramosDe(pl, dia)) || { dia, min: 0, estado: 'sin_registro' });
      return { id: p.id, nombre: p.nombre, dias: dd, total: dd.reduce((a, x) => a + x.min, 0), incompletos: dd.filter(x => x.estado === 'incompleto').length, corregidos: dd.filter(x => x.estado === 'corregido').length };
    }).sort((a, b) => a.nombre.localeCompare(b.nombre));
    return { desde: fechas[0], hasta: fechas[fechas.length - 1], hoy, ahora, puedeAjustar: u.role === 'admin', tecnicos };
  }
  /* la oficina (solo el administrador) carga o corrige las horas de un técnico en un día; sin «segs» vuelve al cálculo automático */
  jornadaAjustar(admin, b) {
    const t = this.USERS.get(String(b.uid || ''));
    if (!t || t.role !== 'tecnico') throw httpErr(404, 'No se encontró ese técnico.');
    const ahora = Date.now(), hoy = arTime(ahora).fecha, dia = String(b.dia || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || isNaN(arDayStart(dia)) || dia > hoy || dia < arTime(ahora - JORNADA_DIAS * 864e5).fecha) throw httpErr(400, 'El día no es válido: tiene que ser de hoy hacia atrás, hasta 90 días.');
    const t0 = arDayStart(dia), f = this.jornadaFilaHoras(t.id, dia), tramos = this.ubicDia(dia).tramos;
    if (b.quitar === true || b.segs == null) {
      if (f && f.adj) {
        if (f.origen === 'oficina') this.sql.exec('DELETE FROM jornada WHERE uid=? AND dia=?', t.id, dia);   // la fila la había creado la oficina: sin ajuste no queda nada
        else this.sql.exec('UPDATE jornada SET adj=NULL WHERE uid=? AND dia=?', t.id, dia);
      }
      return this.jornadaHorasDia(t.id, dia, hoy, ahora, tramos) || { dia, min: 0, estado: 'sin_registro' };
    }
    if (!Array.isArray(b.segs) || b.segs.length < 1 || b.segs.length > 2) throw httpErr(400, 'Cargá uno o dos tramos de trabajo.');
    const segs = b.segs.map(x => Array.isArray(x) && x.length === 2 ? [Number(x[0]), Number(x[1])] : null);
    if (segs.some(x => !x || !Number.isInteger(x[0]) || !Number.isInteger(x[1]) || x[0] < t0 || x[1] > t0 + 36 * 3600e3 || x[1] <= x[0])) throw httpErr(400, 'Cada tramo tiene que ir de una hora a otra posterior, dentro del día.');
    segs.sort((x, y) => x[0] - y[0]);
    if (segs.length === 2 && segs[1][0] < segs[0][1]) throw httpErr(400, 'Los dos tramos no se pueden superponer.');
    const adj = JSON.stringify({ s: segs, nota: String(b.nota || '').trim().slice(0, 200), por: admin.nombre || admin.usuario, ts: ahora });
    if (f) this.sql.exec('UPDATE jornada SET adj=? WHERE uid=? AND dia=?', adj, t.id, dia);
    else this.sql.exec('INSERT INTO jornada(uid,dia,ingreso,origen,dist,en_base,ult,ev,tr,adj) VALUES(?,?,?,?,NULL,0,0,?,?,?)', t.id, dia, segs[0][0], 'oficina', '[]', trStr(tramos), adj);
    return this.jornadaHorasDia(t.id, dia, hoy, ahora, tramos);
  }

  /* ================= respaldo: un segundo servidor en otra cuenta de Cloudflare =================
     El plan gratis de Cloudflare limita cada cuenta por día. Para no quedarse sin sistema se puede tener un segundo servidor (otra cuenta, mismo código) que va
     recibiendo copia de todo lo que cambia. Los dos se conocen por dos variables (REPLICA_URL: la dirección del otro, y REPLICA_KEY: una clave larga igual en los dos).
     - Hay un solo servidor ACTIVO a la vez. El otro queda EN ESPERA: se puede mirar pero no cambiar nada, y va recibiendo los cambios.
     - Cada escritura en la base se anota en una cola (tabla repcola) y 20 segundos después se manda lo anotado. Si el otro no responde se reintenta cada vez más despacio.
     - «Época»: cada vez que cambia el servidor activo sube en uno. Un servidor que recibe algo de una época más nueva sabe que pasó a ser el de espera; uno que recibe
       algo de una época vieja avisa que quedó atrás. Así nunca quedan dos activos a la vez.
     - Traspaso ordenado (el otro responde): el que quiere pasar a activo se lo pide al activo, que primero manda lo que le falta y después se pone en espera.
     - Traspaso de emergencia (el activo no responde, por ejemplo llegó al tope): el de espera se activa solo; cuando el otro vuelva, recibe la copia completa y queda en espera.
     No se copian: la ubicación de los técnicos, las sesiones abiertas, los equipos autorizados, los routers ni las fotos de comprobantes. */
  repIniciar() {
    this.repCfg = null; this.repVig = false; this.repMute = false; this.repPend = false; this.repBusy = null; this.repEntregando = false; this.repErr = null; this.repOk = 0;
    this.rep = { rol: 'activo', epoca: 0, full: false, ini: false, prox: 0, fallas: 0, ver: 0 };
    this.repDeb = Number(this.env.REP_DEB_MS) || REP_DEB_MS;     /* (las pruebas acortan estos tiempos) */
    this.repBack = Number(this.env.REP_BACK_MS) || 30e3;
    const url = repUrl(this.env), key = String(this.env.REPLICA_KEY || '').trim();
    if (!url || key.length < 20) return;
    this.repCfg = { url, key };
    const r = this.q1("SELECT v FROM meta WHERE k='rep'");
    let j = null; try { j = r ? JSON.parse(r.v) : null; } catch (e) { j = null; }
    if (isPlain(j)) {
      Object.assign(this.rep, { rol: j.rol === 'espera' ? 'espera' : 'activo', epoca: Number(j.epoca) || 0, full: !!j.full, ini: !!j.ini, prox: Number(j.prox) || 0, fallas: Number(j.fallas) || 0, ver: Number(j.ver) || 0 });
      if (isPlain(j.err)) this.repErr = j.err;
    } else {
      /* primera vez con respaldo configurado: un servidor vacío arranca esperando la primera copia (REPLICA_ROL=activo lo fuerza a trabajar, para una instalación nueva); uno con datos sigue activo y manda todo */
      const forz = String(this.env.REPLICA_ROL || '').trim().toLowerCase();
      if (forz === 'espera' || (forz !== 'activo' && this.userCount() === 0)) this.rep.rol = 'espera'; else this.rep.full = true;
    }
    this.repVig = this.rep.rol === 'activo';
    if (this.repVig && !isPlain(j)) this.repGuardar();
    if (this.repVig) this.repAgendar();   /* despertó con cambios sin mandar: se asegura de que la alarma esté puesta */
  }
  repGuardar() {
    const r = this.rep;
    this.repVig = !!this.repCfg && r.rol === 'activo';
    this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('rep',?)", JSON.stringify({ rol: r.rol, epoca: r.epoca, full: r.full ? 1 : 0, ini: r.ini ? 1 : 0, prox: r.prox || 0, fallas: r.fallas || 0, ver: r.ver || 0, err: this.repErr }));
  }
  /* ¿este servidor está en espera (o pasándole el trabajo al otro)? Entonces solo se puede mirar */
  repEspera() { return !!this.repCfg && (this.rep.rol === 'espera' || this.repEntregando); }
  /* cambio de rol: se anota y se avisa a las pantallas abiertas para que muestren el cartel que corresponde */
  repRol(rol, epoca, extra) {
    Object.assign(this.rep, { rol, epoca }, extra || {});
    this.repGuardar();
    for (const s of this.conexiones()) this.sse(s, 'respaldo', { rol, epoca });
  }
  /* cada escritura en las tablas que se copian se anota en la cola, mirando el texto de la consulta (así no hace falta tocar cada lugar que escribe) */
  repVigilar(a) {
    const q = a[0];
    if (this.repMute || typeof q !== 'string') return;
    const m = /^\s*(INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+(docs|users|contratos_log|contratos|meta|devices|sessions)\b/i.exec(q);
    if (!m) return;
    const op = /^\s*UPDATE/i.test(q) ? 'u' : /^\s*DELETE/i.test(q) ? 'd' : 'i', t = m[2].toLowerCase();
    if (t === 'docs') {
      if (op === 'd' && !/WHERE\s+coll\s*=\s*\?\s+AND\s+id\s*=\s*\?/i.test(q)) return this.repTodo();
      this.repMarcar('d|' + a[1] + '|' + a[2]);
    } else if (t === 'devices' || t === 'sessions') {
      /* equipos aprobados y sesiones abiertas viajan con los usuarios (así nadie tiene que volver a pedir aprobación ni a entrar en el respaldo); lo que cambia en cada pedido (última vez visto) no se copia */
      if (op === 'u' && /^\s*UPDATE\s+(sessions\s+SET\s+last\b|devices\s+SET\s+(label|visto)\b)/i.test(q)) return;
      this.repMarcar('u|');
    } else if (t === 'users') {
      if (op === 'u' && /^\s*UPDATE\s+users\s+SET\s+last_login\b/i.test(q)) return;   /* la última entrada de cada uno no se copia */
      this.repMarcar('u|');
    } else if (t === 'contratos') this.repMarcar('k|' + (op === 'i' ? a[1] : a[a.length - 1]));
    else if (t === 'contratos_log') { if (op === 'i') this.repMarcar('l|' + a[1]); }
    else if (t === 'meta') { const x = /contrato_tpl|comodato_modelos/.exec(q); if (x && op !== 'd') this.repMarcar('t|' + x[0]); }
  }
  repMarcar(k) {
    if (this.repMute || !this.repVig) return;
    this.repSeqN = Math.max(Date.now(), (this.repSeqN || 0) + 1);   /* siempre creciente: así lo que cambió mientras se mandaba no se confunde con lo ya mandado */
    this.sql.exec('INSERT OR REPLACE INTO repcola(k,ts) VALUES(?,?)', k, this.repSeqN);
    if (!this.repPend) { this.repPend = true; this.pedirAlarma(this.repDeb); }
  }
  /* algo cambió que no se puede anotar de a poco (se restauró una copia): se manda todo */
  repTodo() {
    if (!this.repVig) return;
    this.sql.exec('DELETE FROM repcola');
    this.rep.full = true; this.rep.prox = 0;
    this.repGuardar();
    this.repPend = true; this.pedirAlarma(this.repDeb);
  }
  /* pone la alarma para cuando toca el próximo envío (según lo más viejo que haya en la cola y el último fallo) */
  repAgendar() {
    if (!this.repVig) return;
    const c = this.q1('SELECT COUNT(*) n, MIN(ts) m FROM repcola');
    if (!c.n && !this.rep.full) return;
    const t = Math.max(this.rep.full ? 0 : c.m + this.repDeb, this.rep.prox || 0);
    this.repPend = true;
    this.pedirAlarma(Math.max(1000, t - Date.now()));
  }
  /* una sola cosa a la vez hablando con el otro servidor */
  async repExcl(fn) {
    while (this.repBusy) { try { await this.repBusy; } catch (e) { /* el que estaba terminó mal; sigue el próximo */ } }
    const p = fn();
    this.repBusy = p;
    try { return await p; } finally { if (this.repBusy === p) this.repBusy = null; }
  }
  async repTick() {
    if (!this.repVig) return;
    this.repPend = false;
    const c = this.q1('SELECT COUNT(*) n, MIN(ts) m FROM repcola');
    if (!c.n && !this.rep.full) return;
    const t = Math.max(this.rep.full ? 0 : c.m + this.repDeb, this.rep.prox || 0);
    if (t > Date.now() + 500) { this.repAgendar(); return; }
    try {
      await this.repExcl(async () => { if (this.rep.full) await this.repEnviarCompleto(); await this.repEnviarCola(); });
      if (this.rep.fallas || this.rep.prox || this.repErr) { this.rep.fallas = 0; this.rep.prox = 0; this.repErr = null; if (this.repVig) this.repGuardar(); }
    } catch (e) {
      if (this.repVig) {
        this.rep.fallas = (this.rep.fallas || 0) + 1;
        this.rep.prox = Date.now() + Math.min(REP_ESPERA_MAX, this.repBack * 2 ** Math.min(this.rep.fallas, 7));
        this.repErr = { ts: Date.now(), msg: String((e && e.message) || e).slice(0, 200) };
        this.repGuardar();
      }
    }
    this.repAgendar();
  }
  async repLlamar(path, cuerpo, metodo, ms) {
    if (this.miHost && new URL(this.repCfg.url).host === this.miHost) throw new Error('REPLICA_URL apunta a este mismo servidor: tiene que ser la dirección del otro.');
    const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), ms || 25000);
    try {
      const r = await fetch(this.repCfg.url + path, { method: metodo || 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', 'x-replica-key': this.repCfg.key, 'user-agent': 'YapurReplica/1' }, body: cuerpo == null ? undefined : typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo) });
      let j = null; try { j = await r.json(); } catch (e) { j = null; }
      return { status: r.status, j };
    } catch (e) {
      throw new Error('No se pudo comunicar con el otro servidor' + (e && e.name === 'AbortError' ? ' (tardó demasiado en responder)' : ''));
    } finally { clearTimeout(tm); }
  }
  /* qué hacer con lo que contestó el otro servidor: 'ok', 'completo' (pide la copia completa) o un error */
  repResp(r) {
    const j = r.j || {};
    if (r.status === 200 && j.ok) return j.resync ? 'completo' : 'ok';
    if (r.status === 409 && j.viejo) {   /* el otro ya es de una época más nueva: este quedó atrás y pasa a espera */
      this.sql.exec('DELETE FROM repcola');
      this.repRol('espera', Number(j.epoca) || this.rep.epoca, { full: false, ini: false, prox: 0, fallas: 0 });
      throw new Error('El otro servidor pasó a ser el activo: este quedó en espera.');
    }
    if (r.status === 409 && j.necesitaCompleto) return 'completo';
    if (r.status === 403) throw new Error('La clave de respaldo (REPLICA_KEY) no es la misma en los dos servidores.');
    throw new Error((j && j.error) || 'El otro servidor contestó con el error ' + r.status + '.');
  }
  /* arma un envío con lo anotado en la cola */
  repArmar(items) {
    const o = {}, usados = [];
    let bytes = 0;
    for (const it of items) {
      const [t, a, b] = it.k.split('|');
      if (t === 'd') {
        const r = this.q1('SELECT data,upd FROM docs WHERE coll=? AND id=?', a, b);
        if (r) { (o.docs || (o.docs = [])).push({ c: a, i: b, d: r.data, u: r.upd }); bytes += r.data.length; } else (o.borrar || (o.borrar = [])).push([a, b]);
      } else if (t === 'u') {
        if (!o.users) {
          o.users = this.q('SELECT id,usuario,nombre,role,tel,permisos,activo,salt,hash,created FROM users');
          o.devs = this.q('SELECT id,uid,did,label,ua,app,ip,geo,estado,creado,visto FROM devices');
          o.ses = this.q('SELECT th,uid,created,last,dev FROM sessions');
        }
      } else if (t === 'k') {
        const r = this.q1('SELECT * FROM contratos WHERE id=?', a);
        if (r) { (o.contratos || (o.contratos = [])).push(r); bytes += (r.firma || '').length + (r.texto || '').length + 2000; }
      } else if (t === 'l') {
        const r = this.q1('SELECT * FROM contratos_log WHERE id=?', a);
        if (r) (o.clog || (o.clog = [])).push(r);
      } else if (t === 't' && (a === 'contrato_tpl' || a === 'comodato_modelos')) {
        const r = this.q1('SELECT v FROM meta WHERE k=?', a);
        if (r) (o.meta || (o.meta = {}))[a] = r.v;
      }
      usados.push(it);
      if (bytes > REP_BYTES) break;
    }
    return { cuerpo: o, usados };
  }
  repCuentas() {
    return { docs: this.q1('SELECT COUNT(*) n FROM docs').n, users: this.q1('SELECT COUNT(*) n FROM users').n, contratos: this.q1('SELECT COUNT(*) n FROM contratos').n, clog: this.q1('SELECT COUNT(*) n FROM contratos_log').n };
  }
  /* manda toda la cola, de a lotes */
  async repEnviarCola() {
    for (let vuelta = 0; vuelta < 12; vuelta++) {
      if (!this.repVig && !this.repEntregando) return;
      const items = this.q('SELECT k,ts FROM repcola ORDER BY ts LIMIT ?', REP_LOTE);
      if (!items.length) return;
      const { cuerpo, usados } = this.repArmar(items);
      const ultimo = usados.length === items.length && items.length < REP_LOTE;
      const body = Object.assign({ epoca: this.rep.epoca }, cuerpo);
      if (ultimo && Date.now() - (this.rep.ver || 0) > REP_VERIF_MS) body.resumen = this.repCuentas();
      const res = this.repResp(await this.repLlamar('/api/replica/aplicar', body));
      if (res === 'completo') { this.rep.full = true; this.repGuardar(); }   /* se anota antes de sacar lo mandado de la cola: si algo falla, la copia completa queda pendiente */
      if (body.resumen) this.rep.ver = Date.now();
      this.tx(() => { for (const it of usados) this.sql.exec('DELETE FROM repcola WHERE k=? AND ts<=?', it.k, it.ts); });
      this.repOk = Date.now();
      if (res === 'completo') await this.repEnviarCompleto();
      else if (body.resumen) this.repGuardar();
    }
  }
  /* manda la copia completa (la primera vez, después de restaurar, al volver de un traspaso de emergencia o si las cantidades no coinciden) */
  async repEnviarCompleto() {
    const corte = Math.max(Date.now(), (this.repSeqN || 0) + 1);
    this.repSeqN = corte;   /* lo que cambie desde ahora lleva una marca mayor y no se pierde al limpiar la cola */
    const cuerpo = '{"epoca":' + this.rep.epoca + ',"completo":true,"copia":' + this.exportJSON(true) + '}';
    const r = await this.repLlamar('/api/replica/aplicar', cuerpo, 'POST', 90000);
    if (r.status === 200 && r.j && r.j.ok) {
      this.sql.exec('DELETE FROM repcola WHERE ts<=?', corte);
      this.rep.full = false; this.rep.ver = Date.now();
      this.repOk = Date.now();
      this.repGuardar();
      return;
    }
    this.repResp(r);
    throw new Error('El otro servidor no aceptó la copia completa.');
  }
  /* el otro servidor es de verdad el nuestro: clave correcta (se compara en tiempo constante y los intentos fallidos se frenan) */
  repAuth(request) {
    const key = 'rep|' + this.clientIp(request);
    if (this.repCfg && safeEq(request.headers.get('x-replica-key') || '', this.repCfg.key)) return;
    if (this.locked(key)) throw httpErr(429, 'Demasiados intentos.', 'resource_exhausted');
    this.addFail(key, 5);
    throw httpErr(403, 'Clave de respaldo incorrecta.', 'permission_denied');
  }
  repPing() {
    const r = this.q1("SELECT v FROM meta WHERE k='repin'");
    let rec = null; try { rec = r ? JSON.parse(r.v) : null; } catch (e) { rec = null; }
    return { ok: true, rol: this.rep.rol, epoca: this.rep.epoca, ini: this.rep.ini, recibido: rec && rec.ts || null, cuentas: this.repCuentas(), v: VERSION };
  }
  /* ----- recibir lo que manda el servidor activo ----- */
  repUsuarios(lista) {
    const ult = new Map(this.q('SELECT id,last_login FROM users').map(r => [r.id, r.last_login]));
    this.sql.exec('DELETE FROM users');
    for (const u of lista) {
      if (!isPlain(u) || typeof u.id !== 'string' || !USER_RE.test(String(u.usuario || '')) || !ROLES.includes(u.role)) continue;
      const permisos = typeof u.permisos === 'string' ? u.permisos : isPlain(u.permisos) ? JSON.stringify(u.permisos) : null;
      this.sql.exec('INSERT INTO users(id,usuario,nombre,role,tel,permisos,activo,salt,hash,created,last_login) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        u.id, u.usuario, String(u.nombre || u.usuario), u.role, String(u.tel || ''), permisos, u.activo === 0 || u.activo === false ? 0 : 1, u.salt || null, u.hash || null, Number(u.created) || Date.now(), ult.get(u.id) || null);
    }
  }
  /* equipos y sesiones del servidor activo: se suman a los de acá y se sacan los que el activo ya no tiene.
     Lo que se abrió directamente en este servidor (mientras está en espera) se conserva: solo se tocan las filas que vinieron de allá (se recuerdan en meta). */
  repDispos(devs, ses) {
    const t = v => (typeof v === 'string' ? v : '');
    const lee = k => { const r = this.q1('SELECT v FROM meta WHERE k=?', k); try { return new Set(r ? JSON.parse(r.v) : []); } catch (e) { return new Set(); } };
    const antD = lee('repdev'), antS = lee('repses'), nuevoD = [], nuevoS = [];
    const dOk = devs.filter(d => isPlain(d) && t(d.id) && t(d.uid) && t(d.did) && ['ok', 'pend', 'bloq'].includes(d.estado));
    const sOk = ses.filter(x => isPlain(x) && /^[0-9a-f]{64}$/.test(t(x.th)) && t(x.uid));
    const dIds = new Set(dOk.map(d => d.id)), sIds = new Set(sOk.map(x => x.th));
    for (const id of antS) if (!sIds.has(id)) this.sql.exec('DELETE FROM sessions WHERE th=?', id);
    for (const id of antD) if (!dIds.has(id)) { this.sql.exec('DELETE FROM sessions WHERE dev=?', id); this.sql.exec('DELETE FROM devices WHERE id=?', id); }
    for (const d of dOk) {
      const loc = this.q1('SELECT id FROM devices WHERE uid=? AND did=?', d.uid, d.did);
      if (loc && loc.id !== d.id) { this.sql.exec('UPDATE sessions SET dev=? WHERE dev=?', d.id, loc.id); this.sql.exec('DELETE FROM devices WHERE id=?', loc.id); }
      this.sql.exec('INSERT OR REPLACE INTO devices(id,uid,did,label,ua,app,ip,geo,estado,creado,visto) VALUES(?,?,?,?,?,?,?,?,?,?,?)', d.id, d.uid, d.did, t(d.label), t(d.ua), t(d.app), t(d.ip), t(d.geo), d.estado, Number(d.creado) || Date.now(), Number(d.visto) || Date.now());
      nuevoD.push(d.id);
    }
    for (const x of sOk) {
      this.sql.exec('INSERT OR REPLACE INTO sessions(th,uid,created,last,dev) VALUES(?,?,?,?,?)', x.th, x.uid, Number(x.created) || Date.now(), Number(x.last) || Date.now(), x.dev ? t(x.dev) : null);
      nuevoS.push(x.th);
    }
    this.sql.exec('DELETE FROM devices WHERE uid NOT IN (SELECT id FROM users)');
    this.sql.exec('DELETE FROM sessions WHERE uid NOT IN (SELECT id FROM users)');
    this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'repdev', JSON.stringify(nuevoD));
    this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'repses', JSON.stringify(nuevoS));
  }
  repContrato(r) {
    const t = v => (typeof v === 'string' ? v : '');
    if (!isPlain(r) || !/^k[0-9a-f]{16}$/.test(t(r.id)) || !Number.isInteger(r.num) || !t(r.cid) || !t(r.estado) || !t(r.motivo) || !t(r.titular) || !t(r.equipos) || !t(r.texto) || !t(r.firma) || !t(r.hash) || !Number.isFinite(r.ts)) return;
    this.sql.exec('INSERT OR REPLACE INTO contratos(id,num,cid,estado,motivo,prev,prueba,tver,titular,equipos,eq,texto,firma,aclar,ts,por,pornombre,ip,ua,hash,estado_prev) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      r.id, r.num, r.cid, r.estado, r.motivo, r.prev ? t(r.prev) : null, r.prueba ? 1 : 0, Number.isInteger(r.tver) ? r.tver : null, r.titular, r.equipos, t(r.eq), r.texto, r.firma, t(r.aclar), r.ts, r.por ? t(r.por) : null, t(r.pornombre), t(r.ip), t(r.ua), r.hash, r.estado_prev ? t(r.estado_prev) : null);
  }
  repLog(l) {
    const t = v => (typeof v === 'string' ? v : '');
    if (!isPlain(l) || !/^l[0-9a-f]{16}$/.test(t(l.id)) || !/^k[0-9a-f]{16}$/.test(t(l.cto)) || !Number.isFinite(l.ts) || !t(l.acc)) return;
    this.sql.exec('INSERT OR REPLACE INTO contratos_log(id,cto,ts,uid,uname,acc,det) VALUES(?,?,?,?,?,?,?)', l.id, l.cto, l.ts, l.uid ? t(l.uid) : null, t(l.uname).slice(0, 60), t(l.acc).slice(0, 30), l.det ? t(l.det).slice(0, 300) : null);
  }
  /* aplica un envío de cambios (lo anotado en la cola del activo) */
  repAplicar(b) {
    const cambios = [];
    this.repMute = true;
    try {
      this.tx(() => {
        for (const d of Array.isArray(b.docs) ? b.docs : []) {
          if (!isPlain(d) || !COLS.has(d.c) || !ID_RE.test(String(d.i)) || typeof d.d !== 'string') continue;
          this.sql.exec('INSERT OR REPLACE INTO docs(coll,id,data,upd) VALUES(?,?,?,?)', d.c, d.i, d.d, Number(d.u) || Date.now());
          cambios.push([d.c, d.i, d.d]);
        }
        for (const x of Array.isArray(b.borrar) ? b.borrar : []) {
          if (!Array.isArray(x) || !COLS.has(x[0]) || !ID_RE.test(String(x[1]))) continue;
          this.sql.exec('DELETE FROM docs WHERE coll=? AND id=?', x[0], x[1]);
          cambios.push([x[0], x[1], null]);
        }
        if (Array.isArray(b.users)) { this.repUsuarios(b.users); if (Array.isArray(b.devs)) this.repDispos(b.devs, Array.isArray(b.ses) ? b.ses : []); }
        for (const r of Array.isArray(b.contratos) ? b.contratos : []) this.repContrato(r);
        for (const l of Array.isArray(b.clog) ? b.clog : []) this.repLog(l);
        if (isPlain(b.meta)) for (const k of ['contrato_tpl', 'comodato_modelos']) if (typeof b.meta[k] === 'string') this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', k, b.meta[k]);
        this.SEQ++;
      });
    } finally { this.repMute = false; }
    if (Array.isArray(b.users)) {
      this.loadUsers();
      for (const s of this.conexiones()) { const u = this.USERS.get(s.uid); if (!u || !u.activo) { this.sse(s, 'kick', {}); this.endStream(s); } else this.sse(s, 'me', meOf(u)); }
    }
    /* las pantallas abiertas en este servidor (en espera) ven los cambios en vivo */
    if (cambios.length && this.conexiones().length) {
      for (const [c, i, d] of cambios) {
        let data = {}; if (d != null) { try { data = JSON.parse(d); } catch (e) { continue; } }
        this.broadcastDoc(c, i, d == null ? 'delete' : 'set', data, ++this.SEQ);
      }
    }
  }
  /* reemplaza todo lo que se copia por una copia completa del activo (antes se guarda una copia de lo que había, por si hiciera falta volver) */
  async repAplicarCompleto(copia) {
    if (!isPlain(copia) || !Array.isArray(copia.docs)) throw httpErr(400, 'La copia no es válida.');
    if (this.q1('SELECT 1 x FROM docs LIMIT 1') || this.userCount() > 0) await this.snapshot('antes-de-restaurar-' + Date.now());
    this.repMute = true;
    try {
      this.tx(() => {
        this.sql.exec('DELETE FROM docs');
        for (const d of copia.docs) {
          if (!d || !COLS.has(d.coll) || !ID_RE.test(String(d.id)) || !isPlain(d.data)) continue;
          this.sql.exec('INSERT OR REPLACE INTO docs(coll,id,data,upd) VALUES(?,?,?,?)', d.coll, String(d.id), JSON.stringify(d.data), Date.now());
        }
        this.repUsuarios(Array.isArray(copia.users) ? copia.users : []);
        if (Array.isArray(copia.devices)) this.repDispos(copia.devices, Array.isArray(copia.sessions) ? copia.sessions : []);
        this.sql.exec('DELETE FROM contratos');
        this.sql.exec('DELETE FROM contratos_log');
        for (const r of Array.isArray(copia.contratos) ? copia.contratos : []) this.repContrato(r);
        for (const l of Array.isArray(copia.contratos_log) ? copia.contratos_log : []) this.repLog(l);
        for (const [k, v] of [['contrato_tpl', copia.contrato_tpl], ['comodato_modelos', copia.comodato_modelos]]) {
          if (isPlain(v)) this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', k, JSON.stringify(v)); else this.sql.exec('DELETE FROM meta WHERE k=?', k);
        }
        this.SEQ++;
      });
    } finally { this.repMute = false; }
    this.loadUsers();
    for (const s of this.conexiones()) this.endStream(s);   /* las pantallas abiertas vuelven a conectarse y a bajar todo */
  }
  /* lo que el otro servidor manda a /api/replica/aplicar */
  async repRecibir(b) {
    const su = Number(b.epoca) || 0, mi = this.rep.epoca, rol = this.rep.rol;
    const resp = (status, o) => send(status, Object.assign({ epoca: this.rep.epoca, rol: this.rep.rol }, o));
    if (su < mi) return resp(409, { error: 'Este servidor tiene una época más nueva: quien escribe quedó atrás.', code: 'failed_precondition', viejo: true });
    if (rol === 'activo' && su === mi) return resp(409, { error: 'Los dos servidores figuran como activos. El de respaldo tiene que estar vacío (sin haber cargado nada) para recibir la copia.', code: 'failed_precondition', conflicto: true });
    const completo = b.completo === true;
    if (!completo && (su > mi || !this.rep.ini)) return resp(409, { error: 'Falta la copia completa.', code: 'failed_precondition', necesitaCompleto: true });
    if (completo) {
      await this.repAplicarCompleto(b.copia);
      this.sql.exec('DELETE FROM repcola');
      this.repRol('espera', su, { ini: true, full: false, prox: 0, fallas: 0 });
    } else this.repAplicar(b);
    this.sql.exec("INSERT OR REPLACE INTO meta(k,v) VALUES('repin',?)", JSON.stringify({ ts: Date.now() }));
    let resync = false;
    if (isPlain(b.resumen)) { const c = this.repCuentas(); resync = ['docs', 'users', 'contratos', 'clog'].some(k => Number(b.resumen[k]) !== c[k]); }
    return resp(200, { ok: true, resync });
  }
  /* el otro servidor (en espera) quiere pasar a ser el activo: se le manda lo que falte y este queda en espera */
  async repEntregar(b) {
    if (this.rep.rol !== 'activo') return send(409, { error: 'Este servidor ya está en espera.', code: 'failed_precondition', rol: this.rep.rol, epoca: this.rep.epoca });
    if (this.repEntregando) throw httpErr(409, 'Ya se está haciendo el traspaso.', 'failed_precondition');
    this.repEntregando = true;
    try {
      await this.repExcl(async () => {
        for (let i = 0; i < 3; i++) {
          if (this.rep.full) await this.repEnviarCompleto();
          await this.repEnviarCola();
          if (!this.q1('SELECT 1 x FROM repcola LIMIT 1') && !this.rep.full) return;
        }
        throw new Error('No se pudo terminar de mandar los últimos cambios.');
      });
    } catch (e) {
      this.repEntregando = false;
      throw httpErr(502, 'El servidor activo no pudo mandar sus últimos cambios: ' + String((e && e.message) || e), 'unavailable');
    }
    const epoca = Math.max(this.rep.epoca, Number(b.epoca) || 0) + 1;
    this.sql.exec('DELETE FROM repcola');
    this.repRol('espera', epoca, { ini: true, full: false, prox: 0, fallas: 0 });
    this.repEntregando = false;
    return send(200, { ok: true, epoca });
  }
  /* el administrador pide que ESTE servidor pase a ser el activo */
  async repActivar(forzar) {
    if (this.rep.rol === 'activo') throw httpErr(409, 'Este servidor ya es el que está trabajando.', 'failed_precondition');
    if (!this.rep.ini) throw httpErr(409, 'Este servidor todavía no recibió la copia del otro. Esperá a que termine de copiarse.', 'failed_precondition');
    let r = null, motivo = '';
    try { r = await this.repLlamar('/api/replica/entregar', { epoca: this.rep.epoca }, 'POST', 40000); } catch (e) { motivo = String((e && e.message) || e); }
    if (r && r.status === 200 && r.j && r.j.ok) {   /* traspaso ordenado: el otro mandó todo lo que tenía y quedó en espera */
      this.sql.exec('DELETE FROM repcola');
      this.repRol('activo', Number(r.j.epoca) || this.rep.epoca + 1, { full: false, prox: 0, fallas: 0 });
      this.repErr = null;
      return { ok: true, modo: 'ordenado', epoca: this.rep.epoca };
    }
    if (r && r.status === 409 && r.j && r.j.rol === 'espera') {   /* el otro también estaba en espera: no hay ninguno trabajando, se activa este */
      this.repRol('activo', Math.max(this.rep.epoca, Number(r.j.epoca) || 0) + 1, { full: true, prox: 0, fallas: 0 });
      this.repAgendar();
      return { ok: true, modo: 'sin_activo', epoca: this.rep.epoca };
    }
    if (r && r.status === 403) throw httpErr(409, 'La clave de respaldo no es la misma en los dos servidores.', 'failed_precondition');
    if (r && r.status === 502 && !forzar) throw httpErr(409, (r.j && r.j.error) || 'El otro servidor no pudo mandar sus últimos cambios.', 'par_no_responde');
    if (!forzar) throw httpErr(409, 'No se pudo hablar con el otro servidor' + (motivo ? ' (' + motivo + ')' : r ? ' (contestó con el error ' + r.status + ')' : '') + '. Si dejó de funcionar (por ejemplo llegó al tope del día), se puede activar este igual: se pierden, como mucho, los últimos segundos de cambios que no alcanzaron a copiarse.', 'par_no_responde');
    this.repRol('activo', this.rep.epoca + 1, { full: true, prox: 0, fallas: 0 });   /* emergencia: cuando el otro vuelva, recibe la copia completa y queda en espera */
    this.repAgendar();
    return { ok: true, modo: 'emergencia', epoca: this.rep.epoca };
  }
  async repEstado() {
    const c = this.repCfg;
    const o = { configurado: !!c, tieneUrl: !!repUrl(this.env), tieneClave: String(this.env.REPLICA_KEY || '').trim().length >= 20 };
    if (!c) return o;
    const cola = this.q1('SELECT COUNT(*) n, MIN(ts) m FROM repcola');
    Object.assign(o, { otro: c.url, rol: this.rep.rol, epoca: this.rep.epoca, ini: this.rep.ini, pendientes: cola.n, masViejo: cola.m || null, completoPendiente: !!this.rep.full, fallas: this.rep.fallas || 0, error: this.repErr, ultimoEnvio: this.repOk || null, proximo: this.rep.prox || null });
    try {
      const r = await this.repLlamar('/api/replica/ping', null, 'GET', 8000);
      o.par = r.status === 200 && r.j ? r.j : { error: r.status === 403 ? 'La clave no es la misma en los dos servidores.' : (r.j && r.j.error) || 'Contestó con el error ' + r.status + '.' };
    } catch (e) { o.par = { error: String((e && e.message) || e) }; }
    return o;
  }
  /* rutas /api/replica/* */
  async replicaApi(request, p, m, raw) {
    if (!this.repCfg) throw httpErr(404, 'No existe.');
    if (p === '/api/replica/estado' && m === 'GET') { await this.needAdmin(request); const o = await this.repEstado(); o.esMismo = new URL(this.repCfg.url).host === new URL(request.url).host; return send(200, o); }
    if (p === '/api/replica/activar' && m === 'POST') { await this.needAdmin(request); const b = await readBody(raw, 1e4); return send(200, await this.repActivar(b.forzar === true)); }
    if (p === '/api/replica/sincronizar' && m === 'POST') {
      await this.needAdmin(request);
      if (this.rep.rol !== 'activo') throw httpErr(409, 'Solo el servidor activo manda la copia.', 'failed_precondition');
      try { await this.repExcl(async () => { await this.repEnviarCompleto(); await this.repEnviarCola(); }); } catch (e) { throw httpErr(502, String((e && e.message) || e), 'unavailable'); }
      return send(200, { ok: true });
    }
    this.repAuth(request);
    if (p === '/api/replica/ping' && m === 'GET') return send(200, this.repPing());
    if (p === '/api/replica/aplicar' && m === 'POST') return await this.repRecibir(await readBody(raw, 26e6));
    if (p === '/api/replica/entregar' && m === 'POST') return await this.repEntregar(await readBody(raw, 1e4));
    throw httpErr(404, 'No existe.');
  }

  /* ================= HTTP ================= */
  async fetch(request) {
    try {
      let raw = '';
      if (request.method !== 'GET' && request.method !== 'HEAD' && request.body) {
        if (Number(request.headers.get('content-length') || 0) > 26e6) throw httpErr(413, 'Pedido demasiado grande.', 'quota_exceeded');
        raw = await request.text();
      }
      return await this.api(request, new URL(request.url), raw);
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error(e && e.stack || e);
      return send(status, { error: status >= 500 ? 'Error interno del servidor.' : e.message, code: e.code || (status === 401 ? 'unauthenticated' : status === 403 ? 'permission_denied' : status === 413 ? 'quota_exceeded' : status === 429 ? 'resource_exhausted' : 'invalid_argument') });
    } finally {
      try { this.usoFin(this.usoClave(request.method, new URL(request.url).pathname)); } catch (e) { /* el contador nunca rompe un pedido */ }
    }
  }

  /* ----- consumo del día: cuántos pedidos de cada tipo llegaron, cuántas filas leyeron y escribieron, y cuánto tiempo estuvo encendida la base de datos -----
     Sirve para ver, sin entrar a Cloudflare, qué gasta el cupo del plan gratis. El tiempo es una estimación: después de cada pedido la base sigue
     encendida unos 10 segundos; si el siguiente llega antes, solo se suma el hueco. Se anota en la base al terminar los pedidos (como mucho cada 5 s, y una alarma
     anota lo que falte si la base se va a dormir): los números son aproximados. El día cuenta como cuenta Cloudflare (UTC: arranca a las 21:00 hs de Argentina). */
  usoClave(m, p) { return m + ' ' + p.replace(/\/(?:[0-9a-f]{8,}|g[0-9a-f]{14}|r[0-9a-f]{10})(?=\/|$)/g, '/:id').slice(0, 60); }
  usoDia() {
    const t = Date.now(), dia = new Date(t).toISOString().slice(0, 10);
    let u = this.uso;
    if (!u || u.dia !== dia) {
      this.usoGuardar();
      const r = this.q1('SELECT v FROM usodia WHERE dia=?', dia);
      let j = null; try { j = r && JSON.parse(r.v); } catch (e) { /* sin datos de hoy */ }
      const ok = isPlain(j) && isPlain(j.n);
      u = this.uso = { dia, n: ok ? j.n : {}, f: ok && isPlain(j.f) ? j.f : {}, fr: ok ? Number(j.fr) || 0 : 0, fw: ok ? Number(j.fw) || 0 : 0, aw: ok ? Number(j.aw) || 0 : 0, t: ok ? Number(j.t) || 0 : 0, flush: 0, sucio: false };
    }
    return u;
  }
  usoNota(m, p) {
    const t = Date.now(), u = this.usoDia(), k = this.usoClave(m, p);
    if (this.usoCur.length) this.usoFilas('(al despertar y otros)');   // lo que se leyó al despertar el servidor, antes de este pedido
    if (u.n[k] || Object.keys(u.n).length < 80) u.n[k] = (u.n[k] || 0) + 1;
    if (u.t) u.aw += Math.min((t - u.t) / 1000, 10.5);
    u.t = t; u.sucio = true;
  }
  /* suma las filas que leyeron y escribieron las consultas hechas desde el último recuento (el plan gratis limita las dos por día) y las anota a nombre del pedido */
  usoFilas(k) {
    const cur = this.usoCur; this.usoCur = [];
    let r = 0, w = 0;
    for (const c of cur) { r += Number(c.rowsRead) || 0; w += Number(c.rowsWritten) || 0; }
    if (!r && !w) return;
    const u = this.usoDia();
    u.fr += r; u.fw += w; u.sucio = true;
    if (u.f[k] || Object.keys(u.f).length < 80) { const a = u.f[k] || (u.f[k] = [0, 0]); a[0] += r; a[1] += w; }
  }
  /* al terminar cada pedido: se cuentan sus filas y, si hace falta, se anota el contador (a lo sumo cada USO_FLUSH_MS; si el servidor se duerme antes, una alarma lo anota) */
  usoFin(k) {
    this.usoFilas(k);
    const u = this.uso;
    if (!u || !u.sucio) return;
    if (Date.now() - u.flush >= USO_FLUSH_MS) this.usoGuardar();
    else if (!this.usoAlarma) { this.usoAlarma = true; this.pedirAlarma(USO_FLUSH_MS, () => { this.usoAlarma = false; }); }
  }
  /* cada objeto tiene una sola alarma: la usan el anotado del consumo y el envío al respaldo. Se pide la más cercana; al sonar, cada tarea revisa si le toca. */
  pedirAlarma(ms, alFallar) {
    const t = Date.now() + ms;
    if (this.alarmT > Date.now() && this.alarmT <= t) return;
    this.alarmT = t;
    try { this.ctx.storage.setAlarm(t).catch(() => { this.alarmT = 0; if (alFallar) alFallar(); }); } catch (e) { this.alarmT = 0; if (alFallar) alFallar(); }
  }
  async alarm() {
    this.alarmT = 0; this.usoAlarma = false; this.usoFilas('(alarma)'); this.usoGuardar();
    if (this.repCfg) { try { await this.repTick(); } catch (e) { console.error('Respaldo:', e && e.message); } }
  }
  usoGuardar() {
    const u = this.uso;
    if (!u || !u.sucio) return;
    this.sql.exec('INSERT OR REPLACE INTO usodia(dia,v) VALUES(?,?)', u.dia, JSON.stringify({ n: u.n, f: u.f, fr: u.fr, fw: u.fw, aw: Math.round(u.aw), t: u.t }));
    u.flush = Date.now(); u.sucio = false;
    this.usoCur = [];   // lo que costó anotar el contador no se cuenta a sí mismo
  }
  /* qué tan avanzado va el cupo del día (0 a 1, el mayor de pedidos, filas leídas, filas escritas y tiempo despierto) y el nivel de freno que le toca */
  frenoNivel() {
    const t = Date.now();
    if (this.env.FRENO_FORZAR != null) return { t, p: 0, nivel: Math.max(0, Math.min(3, Number(this.env.FRENO_FORZAR) || 0)) };   // solo para pruebas
    if (this.frenoC && t - this.frenoC.t < 30e3) return this.frenoC;
    const dia = new Date(t).toISOString().slice(0, 10), u = this.uso && this.uso.dia === dia ? this.uso : null;
    let p = 0;
    if (u) { const req = Object.values(u.n).reduce((x, n) => x + n, 0); p = Math.max(req / 1e5, u.fr / 5e6, u.fw / 1e5, (u.aw * 0.125) / 13000); }
    return (this.frenoC = { t, p, nivel: p >= 0.95 ? 3 : p >= 0.8 ? 2 : p >= 0.6 ? 1 : 0 });
  }
  usoVer() {
    this.usoFilas('(al ver el consumo)');
    this.usoGuardar();
    const dia = new Date().toISOString().slice(0, 10), u = this.uso && this.uso.dia === dia ? this.uso : { n: {}, f: {}, fr: 0, fw: 0, aw: 0 };
    const pedidos = Object.entries(u.n).map(([k, n]) => ({ k, n, fl: (u.f[k] || [0, 0])[0], fe: (u.f[k] || [0, 0])[1] }));
    for (const [k, a] of Object.entries(u.f)) if (!(k in u.n)) pedidos.push({ k, n: 0, fl: a[0], fe: a[1] });
    pedidos.sort((x, y) => (y.fl + y.fe * 50 + y.n) - (x.fl + x.fe * 50 + x.n));
    const total = Object.values(u.n).reduce((x, n) => x + n, 0);
    let ws = 0; try { ws = this.ctx.getWebSockets().length; } catch (e) { /* sin WebSocket */ }
    const fr = this.frenoNivel();
    return { dia, freno: { nivel: fr.nivel, uso: Math.round(fr.p * 100) }, clientes: { escritas: (u.f['POST /api/clientes/estado'] || [0, 0])[1], tope: Number(this.env.CLI_TOPE_ESC) || CLI_TOPE_ESC }, total, pedidos: pedidos.slice(0, 30), despierto: Math.round(u.aw), gbs: Math.round(u.aw * 0.125), leidas: u.fr, escritas: u.fw, ws, sse: this.streams.size, routersPing: this.pingRouters().length, ahora: Date.now() };
  }

  async api(request, url, raw) {
    const m = request.method, p = url.pathname;
    this.miHost = url.host;
    this.usoNota(m, p);
    if (p === '/api/status' && m === 'GET') {
      const vacio = this.userCount() === 0, o = { ok: true, v: VERSION, needsSetup: vacio && !this.repEspera(), nube: 'cloudflare' };
      if (this.repCfg) o.respaldo = { rol: this.rep.rol, vacio: vacio && this.rep.rol === 'espera' };
      return send(200, o);
    }
    /* un servidor en espera (o pasándole el trabajo al otro) solo deja mirar: no acepta cambios, ni siquiera el alta inicial */
    if (this.repCfg && m !== 'GET' && m !== 'HEAD' && this.repEspera() && !REP_OK_ESPERA.test(p)) throw httpErr(409, this.repEntregando ? 'El servidor le está pasando el trabajo al otro. Esperá unos segundos y probá de nuevo.' : 'Este es el servidor de respaldo y está en espera: solo se puede mirar. Para trabajar acá, un administrador tiene que activarlo desde Ajustes.', 'respaldo_espera');
    if (p.startsWith('/api/replica/')) return await this.replicaApi(request, p, m, raw);

    if (p === '/api/setup' && m === 'POST') {
      if (this.userCount() > 0) throw httpErr(403, 'El sistema ya está configurado.');
      const b = await readBody(raw, 1e5);
      const key = 'setup|' + this.clientIp(request);
      if (this.locked(key)) throw httpErr(429, 'Demasiados intentos. Esperá un momento.', 'resource_exhausted');
      const code = normCode(b.codigo);
      const e1 = normCode(this.env.CODIGO_INSTALACION), h1 = String(this.env.SETUP_HASH || '').trim().toLowerCase();
      if (!e1 && !h1) throw httpErr(503, 'Falta configurar el código de instalación en Cloudflare (variable SETUP_HASH o secreto CODIGO_INSTALACION).');
      const ok = code && ((e1 && safeEq(code, e1)) || (h1 && safeEq(await sha(code), h1)));
      if (!ok) { this.addFail(key); throw httpErr(403, 'El código de instalación no es correcto.'); }
      const usuario = normUser(b.usuario), clave = String(b.clave || '');
      if (!USER_RE.test(usuario)) throw httpErr(400, 'El usuario debe tener de 2 a 32 letras, números, punto o guion.');
      if (clave.length < 8) throw httpErr(400, 'La clave del administrador debe tener al menos 8 caracteres.');
      const pw = await makePw(clave), id = newId();
      if (this.userCount() > 0) throw httpErr(403, 'El sistema ya está configurado.');
      this.tx(() => {
        this.insUser({ id, usuario, nombre: String(b.nombre || usuario).trim().slice(0, 60), role: 'admin', tel: '', permisos: null, activo: 1, salt: pw.salt, hash: pw.hash, created: Date.now(), last_login: Date.now() });
        if (!this.readDoc('ajustes', 'general')) this.putDoc('ajustes', 'general', JSON.stringify({ empresa: String(b.empresa || 'YAPUR.NET').trim().slice(0, 60) || 'YAPUR.NET', diaVenc: 10 }));
      });
      this.loadUsers();
      const dev0 = await this.devEntrar(this.USERS.get(id), request, b.did);
      return send(200, { token: await this.newSession(id, dev0.id), me: meOf(this.USERS.get(id)) });
    }

    if (p === '/api/login' && m === 'POST') {
      const b = await readBody(raw, 1e4);
      const usuario = normUser(b.usuario), k1 = this.clientIp(request) + '|' + usuario, k2 = 'ip|' + this.clientIp(request);
      const wait = Math.max(this.locked(k1), this.locked(k2));
      if (wait) throw httpErr(429, 'Demasiados intentos. Probá de nuevo en ' + wait + ' segundos.', 'resource_exhausted');
      const u = [...this.USERS.values()].find(x => x.usuario === usuario);
      const ok = await checkPw(String(b.clave || ''), u);
      if (!ok || !u.activo) {
        this.addFail(k1, 5); this.addFail(k2, 25);
        throw httpErr(401, u && !u.activo && ok ? 'Este usuario está desactivado. Consultá con el administrador.' : 'Usuario o clave incorrectos.', 'unauthenticated');
      }
      this.clearFail(k1);
      /* ¿desde qué equipo entra? Un empleado en un equipo que el administrador no aprobó no recibe sesión */
      const dev = await this.devEntrar(u, request, b.did);
      if (dev.estado === 'bloq') throw httpErr(403, 'Este dispositivo fue bloqueado por el administrador.', 'device_blocked');
      if (dev.estado === 'pend') throw httpErr(403, 'Este dispositivo todavía no está autorizado. Avisale al administrador para que lo apruebe y después volvé a entrar.', 'device_pending');
      this.sql.exec('UPDATE users SET last_login=? WHERE id=?', Date.now(), u.id); u.last_login = Date.now();
      return send(200, { token: await this.newSession(u.id, dev.id), me: meOf(u) });
    }

    if (p === '/api/logout' && m === 'POST') {
      const a = await this.authOf(request);
      if (a) this.sql.exec('DELETE FROM sessions WHERE th=?', a.th);
      return send(200, { ok: true });
    }
    if (p === '/api/me' && m === 'GET') return send(200, { me: meOf((await this.needAuth(request)).user), respaldo: this.repCfg ? { rol: this.rep.rol, url: this.repCfg.url } : undefined });
    if (p === '/api/me/clave' && m === 'POST') {
      const a = await this.needAuth(request), b = await readBody(raw, 1e4);
      if (!(await checkPw(String(b.actual || ''), a.user))) throw httpErr(403, 'La clave actual no es correcta.');
      const nueva = String(b.nueva || ''), min = a.user.role === 'admin' ? 8 : 6;
      if (nueva.length < min) throw httpErr(400, 'La clave nueva debe tener al menos ' + min + ' caracteres.');
      const pw = await makePw(nueva);
      this.sql.exec('UPDATE users SET salt=?,hash=? WHERE id=?', pw.salt, pw.hash, a.user.id);
      this.sql.exec('DELETE FROM sessions WHERE uid=? AND th<>?', a.user.id, a.th);
      this.loadUsers();
      return send(200, { ok: true });
    }

    if (p === '/api/ticket' && m === 'POST') {
      const a = await this.needAuth(request), t = b64u(rnd(24));
      const ahora = Date.now();
      for (const [k, v] of this.tickets) if (v.exp < ahora) this.tickets.delete(k);
      for (const [k, f] of this.fails) if (f.until < ahora - 36e5) this.fails.delete(k);   /* la limpieza que antes hacía el reloj de 20 s, que mantenía despierto al servidor */
      this.sql.exec('DELETE FROM fails WHERE t<?', ahora - 864e5);
      this.tickets.set(t, { uid: a.user.id, dev: a.dev, exp: ahora + 30e3 });
      if (this.streams.size) this.ensureTimer();
      return send(200, { t });
    }
    if (p === '/api/stream' && m === 'GET') {
      const t = url.searchParams.get('t'), tk = this.tickets.get(t);
      this.tickets.delete(t);
      if (!tk || tk.exp < Date.now()) return send(401, { error: 'ticket', code: 'unauthenticated' });
      const u = this.USERS.get(tk.uid);
      if (!u || !u.activo) return send(401, { error: 'usuario', code: 'unauthenticated' });
      if (tk.dev) { const dv = this.q1('SELECT estado FROM devices WHERE id=?', tk.dev); if (!dv || dv.estado !== 'ok') return send(401, { error: 'dispositivo', code: 'unauthenticated' }); }
      if ((request.headers.get('Upgrade') || '').toLowerCase() === 'websocket') return this.openSocket(u, tk.dev);
      return this.openStream(u, tk.dev);
    }
    if (p === '/api/comprobante' && m === 'POST') {
      const a = await this.needAuth(request);
      return send(200, this.comprobanteGuardar(a.user, readBody(raw, 7e5)));
    }
    const mcomp = /^\/api\/comprobante\/([a-f0-9]{20})$/.exec(p);
    if (mcomp && m === 'GET') return this.comprobanteLeer((await this.needAuth(request)).user, mcomp[1]);
    if (p === '/api/mis-cobros' && m === 'GET') {
      const a = await this.needAuth(request);
      return send(200, this.misCobros(a.user, Math.max(1, Math.min(31, parseInt(url.searchParams.get('dias') || '7', 10) || 7))));
    }
    if (p === '/api/geo/direccion' && m === 'GET') {
      const a = await this.needAuth(request);
      return send(200, await this.geoDireccion(a.user, parseFloat(url.searchParams.get('lat')), parseFloat(url.searchParams.get('lng'))));
    }
    if (p === '/api/whatsapp' && m === 'GET') { await this.needAdmin(request); return send(200, this.waEstado()); }
    if (p === '/api/whatsapp/prueba' && m === 'POST') { await this.needAdmin(request); return send(200, await this.waPrueba(readBody(raw, 2e3))); }
    if (p === '/api/recibos/reenviar' && m === 'POST') { const a = await this.needAuth(request); return send(200, await this.waReenviar(a.user, readBody(raw, 2e3))); }
    if (p === '/api/ubicacion/estado' && m === 'GET') return send(200, this.ubicEstado((await this.needAuth(request)).user));
    if (p === '/api/ubicacion/acepto' && m === 'POST') {
      const a = await this.needAuth(request);
      if (a.user.role !== 'tecnico') throw httpErr(403, 'Solo los técnicos comparten su ubicación.');
      this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'ubicok:' + a.user.id, String(Date.now()));
      return send(200, this.ubicEstado(a.user));
    }
    if (p === '/api/ordenes/visto' && m === 'POST') return send(200, this.ordenesVisto((await this.needAuth(request)).user));
    if (p === '/api/ubicacion' && m === 'POST') return send(200, this.ubicGuardar((await this.needAuth(request)).user, readBody(raw, 2e5)));
    if (p === '/api/ubicacion/latido' && m === 'POST') return send(200, this.ubicLatido((await this.needAuth(request)).user, readBody(raw, 2e3)));
    if (p === '/api/ubicacion/cortar' && m === 'POST') { const a = await this.needAdmin(request); return send(200, this.ubicCortar(a.user, readBody(raw, 1e3))); }
    if (p === '/api/ubicacion/reanudar' && m === 'POST') { const a = await this.needAdmin(request); return send(200, this.ubicReanudar(a.user, readBody(raw, 1e3))); }
    if (p === '/api/ubicaciones/alerta' && m === 'GET') {
      const a = await this.needAuth(request);
      if (!effPerms(a.user).verTecnicos) throw httpErr(403, 'No tenés permiso para ver la ubicación de los técnicos.');
      return send(200, this.ubicAlerta());
    }
    if (p === '/api/ubicaciones' && m === 'GET') {
      const a = await this.needAuth(request);
      if (!effPerms(a.user).verTecnicos) throw httpErr(403, 'No tenés permiso para ver la ubicación de los técnicos.');
      return send(200, this.ubicLista(url.searchParams.get('dia') || ''));
    }
    if (p === '/api/jornada' && m === 'GET') return send(200, this.jornadaEstado((await this.needAuth(request)).user));
    if (p === '/api/jornada/horas' && m === 'GET') return send(200, this.jornadaResumen((await this.needAuth(request)).user, url.searchParams.get('desde') || '', url.searchParams.get('dias') || ''));
    if (p === '/api/jornada/ajuste' && m === 'POST') { const a = await this.needAdmin(request); return send(200, this.jornadaAjustar(a.user, readBody(raw, 4e3))); }
    if (p === '/api/jornada/acepto' && m === 'POST') {
      const a = await this.needAuth(request);
      this.jornadaSoloTecnico(a.user);
      this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'jornadaok:' + a.user.id, String(Date.now()));
      return send(200, this.jornadaEstado(a.user));
    }
    if (p === '/api/jornada/ingreso' && m === 'POST') return send(200, this.jornadaIngreso((await this.needAuth(request)).user, readBody(raw, 2e3)));
    if (p === '/api/jornada/base' && m === 'POST') {
      await this.needAdmin(request);
      const b = readBody(raw, 2e3), pos = this.jornadaPos(b), radio = Number(b.radio), tol = Number(b.tol);
      if (b.lat != null && b.lng != null && !pos) throw httpErr(400, 'La ubicación de la base no es válida.');
      if (!Number.isInteger(radio) || radio < 20 || radio > 2000) throw httpErr(400, 'El radio tiene que estar entre 20 y 2000 metros.');
      if (!Number.isInteger(tol) || tol < 0 || tol > 120) throw httpErr(400, 'La tolerancia tiene que estar entre 0 y 120 minutos.');
      if (!Array.isArray(b.dias) || b.dias.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw httpErr(400, 'Los días de trabajo no son válidos.');
      this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'jornada_base', JSON.stringify({ lat: pos ? Math.round(pos.lat * 1e6) / 1e6 : null, lng: pos ? Math.round(pos.lng * 1e6) / 1e6 : null, radio, tol, dias: [...new Set(b.dias)].sort() }));
      const c = this.jornadaBase();
      return send(200, { base: c.base, radio: c.radio, tol: c.tol, dias: c.dias });
    }
    if (p === '/api/ubicacion/horario' && m === 'POST') {
      await this.needAdmin(request);
      const b = readBody(raw, 1e3), d = Number(b.desde), h = Number(b.hasta);
      if (!horaOk(d, h)) throw httpErr(400, 'El horario no es válido: «desde» tiene que ser menor que «hasta» (de 0 a 24).');
      this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'ubic_horario', d + ',' + h);
      return send(200, { horario: this.ubicHorario() });
    }
    if (p === '/api/ubicacion/plan' && m === 'POST') {
      /* horario de corrido + horario cortado (mañana y tarde) + qué días es cada uno + días puntuales; reemplaza todo lo anterior */
      await this.needAdmin(request);
      const b = readBody(raw, 16e3), d = Number(b.desde), h = Number(b.hasta);
      if (!horaOk(d, h)) throw httpErr(400, 'El horario de corrido no es válido: «desde» tiene que ser menor que «hasta» (de 0 a 24).');
      let cortado = null;
      if (b.cortado != null) {
        const c = b.cortado;
        if (!isPlain(c) || !trOk(c.m) || !trOk(c.t)) throw httpErr(400, 'El horario cortado no es válido: en cada tramo «desde» tiene que ser menor que «hasta» (de 0 a 24).');
        if (c.m[1] >= c.t[0]) throw httpErr(400, 'La mañana tiene que terminar antes de que empiece la tarde.');
        cortado = { m: [c.m[0], c.m[1]], t: [c.t[0], c.t[1]] };
      }
      const dias = {};
      for (let i = 0; i < 7; i++) {
        const mo = isPlain(b.dias) ? b.dias[i] : 'corrido';
        if (mo !== 'corrido' && mo !== 'cortado') throw httpErr(400, 'Los días tienen que ser «corrido» o «cortado».');
        dias[i] = mo;
      }
      const fechas = {}, hoy = arTime(Date.now()).fecha, limite = arTime(Date.now() - 60 * 864e5).fecha;
      if (b.fechas != null && !isPlain(b.fechas)) throw httpErr(400, 'Los días puntuales no son válidos.');
      const ent = Object.entries(b.fechas || {});
      if (ent.length > 200) throw httpErr(400, 'Hay demasiados días puntuales.');
      for (const [f, mo] of ent) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || isNaN(arDayStart(f)) || (mo !== 'corrido' && mo !== 'cortado')) throw httpErr(400, 'Un día puntual no es válido.');
        if (f >= limite) fechas[f] = mo;   // los de hace más de 60 días ya no sirven
      }
      if (!cortado && (Object.values(dias).includes('cortado') || Object.values(fechas).includes('cortado'))) throw httpErr(400, 'Para usar días cortados hay que cargar los dos tramos (mañana y tarde).');
      this.tx(() => {
        this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'ubic_horario', d + ',' + h);
        this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'ubic_plan', JSON.stringify({ cortado, dias, fechas }));
      });
      return send(200, { plan: this.ubicPlan(), hoy: this.ubicDia(hoy) });
    }
    let mm;
    if (p === '/api/router/ingest' && m === 'POST') return send(200, await this.routerIngest(request, url, raw));
    if (p === '/api/olt/ping' && (m === 'GET' || m === 'POST')) { const t = await this.lectorPing(request, url, m); return m === 'GET' ? send(200, t, { 'Content-Type': 'text/plain; charset=utf-8' }) : send(200, t); }
    if (p === '/api/router/ping' && m === 'GET') return send(200, await this.routerPingPoll(request), { 'Content-Type': 'text/plain; charset=utf-8' });
    if (p === '/api/router/ping' && m === 'POST') return send(200, await this.routerPingResult(request, url));
    if (p === '/api/router/reco' && m === 'GET') return send(200, await this.routerRecoPoll(request, url), { 'Content-Type': 'text/plain; charset=utf-8' });
    if (p === '/api/router/reco' && m === 'POST') return send(200, await this.routerRecoOk(request, url));
    if (p === '/api/reco' && m === 'GET') { const { user } = await this.needAuth(request); if (!effPerms(user).editarClientes && user.role !== 'admin') throw httpErr(403, 'No tenés permiso.', 'permission_denied'); return send(200, this.recoVer()); }
    if (p === '/api/ping' && m === 'POST') return send(200, { ping: this.pingPedir((await this.needAuth(request)).user, readBody(raw, 1e3)) });
    if (p === '/api/arca' && m === 'GET') { await this.needAdmin(request); return send(200, this.arcaVer()); }
    if (p === '/api/arca' && m === 'PUT') { await this.needAdmin(request); return send(200, this.arcaConfig(readBody(raw, 2e3))); }
    if (p === '/api/arca/clave' && m === 'POST') { await this.needAdmin(request); return send(200, await this.arcaClave(readBody(raw, 2e3))); }
    if (p === '/api/arca/certificado' && m === 'POST') { await this.needAdmin(request); return send(200, this.arcaCert(readBody(raw, 3e4))); }
    if (p === '/api/arca/probar' && m === 'POST') { await this.needAdmin(request); try { return send(200, await this.arcaProbar()); } catch (e) { if (e && e.status) throw e; throw httpErr(502, (e && e.message) || 'No se pudo probar la conexión con ARCA.'); } }
    if (p === '/api/padron' && m === 'GET') return send(200, await this.padronBuscar((await this.needAuth(request)).user, url.searchParams.get('doc')));
    if (p === '/api/arca/emitir' && m === 'POST') return send(200, await this.arcaEmitir((await this.needAuth(request)).user, readBody(raw, 3e3)));
    if (p === '/api/nodos/ingest' && m === 'POST') return send(200, await this.nodosIngest(request, raw));
    if (p === '/api/clientes/ips' && m === 'GET') return send(200, await this.clientesIps(request));
    if (p === '/api/clientes/estado' && m === 'POST') return send(200, await this.clientesEstado(request, raw));
    if (p === '/api/clientes/online' && m === 'GET') { await this.needAuth(request); return send(200, this.clientesOnline()); }
    if (p === '/api/consumo/ingest' && m === 'POST') return send(200, await this.consumoIngest(request, raw));
    if (p === '/api/consumo' && m === 'GET') return send(200, this.consumoVer((await this.needAuth(request)).user, url.searchParams.get('dias')));
    if (p === '/api/consumo/cliente' && m === 'GET') return send(200, this.consumoCliente((await this.needAuth(request)).user, String(url.searchParams.get('ip') || ''), url.searchParams.get('n')));
    if (p === '/api/caidas' && m === 'GET') return send(200, this.caidasVer((await this.needAuth(request)).user));
    if (p === '/api/olt/ingest' && m === 'POST') return send(200, await this.oltIngest(request, raw));
    if (p === '/api/olt' && m === 'GET') return send(200, this.oltVer((await this.needAuth(request)).user, url.searchParams.get('vec') === '1'));
    if (p === '/api/olt/mapa' && m === 'PUT') { await this.needAdmin(request); return send(200, this.oltMapaGuardar(readBody(raw, 4e5))); }
    if (p === '/api/olt/auto' && m === 'POST') { await this.needAdmin(request); return send(200, this.oltAuto(readBody(raw, 500))); }
    if (p === '/api/olt/vincular' && m === 'POST') return send(200, this.oltVincular((await this.needAuth(request)).user, readBody(raw, 500)));
    if (p === '/api/push/key' && m === 'GET') { const a = await this.needAuth(request), k = await this.pushClave(); return send(200, { key: k.vapid.pub, mios: Object.values(isPlain(k.subs) ? k.subs : {}).filter(x => x.u === a.user.id).length }); }
    if (p === '/api/push/sub' && m === 'POST') return send(200, await this.pushAlta((await this.needAuth(request)).user, readBody(raw, 3e3)));
    if (p === '/api/push/baja' && m === 'POST') return send(200, this.pushBaja((await this.needAuth(request)).user, readBody(raw, 2e3)));
    if (p === '/api/push/prueba' && m === 'POST') { const a = await this.needAuth(request); return send(200, await this.pushEnviar(usr => usr.id === a.user.id, { t: 'Avisos activados', b: 'Así te va a llegar un aviso de YAPUR.NET.', u: './', g: 'prueba' })); }
    if (p === '/api/avisos/pendientes' && m === 'GET') { const d = url.searchParams.get('desde'); return send(200, this.avisosPendientes((await this.needAuth(request)).user, /^\d{1,9}$/.test(d || '') ? parseInt(d, 10) : -1)); }
    if (p === '/api/avisos/prueba' && m === 'POST') { const a = await this.needAuth(request); this.avisosAnotar(null, { t: 'Avisos activados', b: 'Así te va a llegar un aviso de YAPUR.NET.' }, a.user.id); return send(200, { ok: true }); }
    if (p === '/api/olt/leer-ahora' && m === 'POST') return send(200, this.oltLeerAhora((await this.needAuth(request)).user, readBody(raw, 500)));
    if (p === '/api/olt/pedidos' && m === 'GET') return send(200, await this.oltPedidos(request));
    if (p === '/api/olt/medida' && m === 'POST') return send(200, this.oltMedida((await this.needAuth(request)).user, readBody(raw, 500)));
    { const mm = p.match(/^\/api\/olt\/sugerir\/([A-Za-z0-9_-]{1,40})$/); if (mm && m === 'GET') return send(200, this.oltSugerir((await this.needAuth(request)).user, mm[1])); }
    { const mm = p.match(/^\/api\/olt\/cliente\/([A-Za-z0-9_-]{1,40})$/); if (mm && m === 'GET') return send(200, this.oltCliente((await this.needAuth(request)).user, mm[1], url.searchParams.get('q'))); }
    if (p === '/api/olt/config' && m === 'PUT') { await this.needAdmin(request); return send(200, this.oltConfig(readBody(raw, 500))); }
    if (p === '/api/olt/token' && m === 'POST') { await this.needAdmin(request); return send(200, await this.oltToken()); }
    if (p === '/api/ventas' && m === 'GET') { await this.needVentas(request); return send(200, { ventas: this.ventasLista(), pv2: this.arcaCfg().pv2 || null }); }
    if (p === '/api/ventas/emitir' && m === 'POST') { await this.needVentas(request); return send(200, await this.ventaEmitir(readBody(raw, 3e3))); }
    if (p === '/api/uso' && m === 'GET') { await this.needAdmin(request); return send(200, this.usoVer()); }
    if (p === '/api/ping/armar' && m === 'POST') return send(200, this.pingArmar((await this.needAuth(request)).user));
    if ((mm = /^\/api\/ping\/(g[0-9a-f]{14})$/.exec(p)) && m === 'GET') return send(200, { ping: this.pingVer((await this.needAuth(request)).user, mm[1]) });
    if (p === '/api/contratos' && m === 'GET') return send(200, this.contratoLista((await this.needAuth(request)).user, url));
    if (p === '/api/comodato/modelos' && m === 'GET') return send(200, this.comodatoModelosVer((await this.needAuth(request)).user));
    if (p === '/api/comodato/modelos' && m === 'PUT') return send(200, this.comodatoModelosGuardar((await this.needAdmin(request)).user, readBody(raw, 2e4)));
    if (p === '/api/contrato/plantilla' && m === 'GET') return send(200, this.contratoPlantillaVer((await this.needAuth(request)).user));
    if (p === '/api/contrato/plantilla' && m === 'PUT') return send(200, this.contratoPlantillaGuardar((await this.needAdmin(request)).user, readBody(raw, 6e4)));
    if (p === '/api/contrato/vista' && m === 'POST') return send(200, this.contratoVista((await this.needAuth(request)).user, readBody(raw, 2e4)));
    if (p === '/api/contrato' && m === 'POST') return send(200, await this.contratoFirmar((await this.needAuth(request)).user, readBody(raw, 2e5), request));
    if ((mm = /^\/api\/contrato\/(k[0-9a-f]{16})(?:\/(aprobar|rechazar|borrar|restaurar|verificar))?$/.exec(p))) {
      const u = (await this.needAuth(request)).user;
      if (!mm[2] && m === 'GET') return send(200, { contrato: this.contratoDetalle(u, mm[1]) });
      if (mm[2] === 'verificar' && m === 'POST') return send(200, await this.contratoVerificar(u, mm[1]));
      if (mm[2] && mm[2] !== 'verificar' && m === 'POST') return send(200, this.contratoAccion(u, mm[1], mm[2], readBody(raw, 2e3)));
    }
    if (p === '/api/routers' && m === 'GET') { await this.needAdmin(request); return send(200, { routers: this.routerList() }); }
    if (p === '/api/routers' && m === 'POST') { await this.needAdmin(request); return send(200, await this.routerCreate(readBody(raw, 1e4))); }
    if ((mm = /^\/api\/routers\/(r[0-9a-f]{10})(\/token|\/ping-token|\/reco-token|\/items)?$/.exec(p))) {
      await this.needAdmin(request);
      const id = mm[1], r = this.q1('SELECT * FROM routers WHERE id=?', id);
      if (!r) throw httpErr(404, 'No existe ese router.');
      if (mm[2] === '/items' && m === 'GET') return send(200, this.routerItems(id), { 'Content-Type': 'application/json; charset=utf-8' });
      if (mm[2] === '/token' && m === 'POST') return send(200, { token: await this.routerNewToken(id) });
      if (mm[2] === '/ping-token' && m === 'POST') return send(200, { token: await this.routerPingToken(id) });
      if (mm[2] === '/reco-token' && m === 'POST') return send(200, { token: await this.routerRecoToken(id) });
      if (!mm[2] && m === 'PATCH') {
        const b = readBody(raw, 1e4), nombre = b.nombre === undefined ? r.nombre : String(b.nombre).trim().replace(/\s+/g, ' ').slice(0, 40);
        if (!nombre) throw httpErr(400, 'Falta el nombre del router.');
        const dup = this.q1('SELECT id FROM routers WHERE nombre=? COLLATE NOCASE AND id<>?', nombre, id);
        if (dup) throw httpErr(409, 'Ya hay un router con ese nombre.');
        this.sql.exec('UPDATE routers SET nombre=?, kinds=?, nodos=? WHERE id=?', nombre, b.kinds === undefined ? r.kinds : this.routerKinds(b.kinds), b.nodos === undefined ? (r.nodos || '') : this.routerNodos(b.nodos), id);
        return send(200, { router: this.routerPublic(this.q1('SELECT * FROM routers WHERE id=?', id)) });
      }
      if (!mm[2] && m === 'DELETE') { this.tx(() => { this.sql.exec('DELETE FROM rsnap WHERE router=?', id); this.sql.exec('DELETE FROM routers WHERE id=?', id); }); return send(200, { ok: true }); }
    }
    if (p === '/api/sync' && m === 'GET') return send(200, this.syncJSON((await this.needAuth(request)).user), { 'Content-Type': 'application/json; charset=utf-8' });

    if ((mm = /^\/api\/doc\/([a-z]+)\/([^/]+)$/.exec(p))) {
      const a = await this.needAuth(request), coll = mm[1];
      let id; try { id = decodeURIComponent(mm[2]); } catch (e) { throw httpErr(400, 'Ruta inválida.'); }
      if (!COLS.has(coll) || !ID_RE.test(id)) throw httpErr(400, 'Ruta inválida.');
      if (m === 'GET') {
        const d = this.readDoc(coll, id), v = d ? this.viewData(a.user, effPerms(a.user), coll, id, d) : null;
        return send(200, { exists: !!d && v != null, data: v });
      }
      if (m === 'PUT' || m === 'PATCH') {
        const b = await readBody(raw, 2e6);
        return send(200, this.writeDoc(a.user, coll, id, m === 'PUT' ? 'set' : 'merge', b.data));
      }
      if (m === 'DELETE') return send(200, this.deleteDoc(a.user, coll, id));
    }

    /* «Último ingreso» es cuando el usuario puso la clave; como la sesión queda abierta (vence a los 180 días sin usarse), quien trabaja todos los días puede tener un ingreso de hace un mes.
       Por eso la lista también trae «visto»: la última vez que la app habló con el servidor con alguna de sus sesiones (se anota cada 5 minutos como mucho; incluye el aviso de ubicación del celular, aunque no haya abierto la app) */
    if (p === '/api/users' && m === 'GET') {
      await this.needAdmin(request);
      const visto = new Map(this.q('SELECT uid, MAX(last) AS m FROM sessions GROUP BY uid').map(r => [r.uid, r.m]));
      return send(200, { users: [...this.USERS.values()].map(u => Object.assign(pubUser(u), { visto: visto.get(u.id) || null })) });
    }
    if (p === '/api/users' && m === 'POST') {
      await this.needAdmin(request);
      const b = await readBody(raw, 1e5), usuario = normUser(b.usuario), role = b.role;
      if (!ROLES.includes(role)) throw httpErr(400, 'Rol inválido.');
      if (!USER_RE.test(usuario)) throw httpErr(400, 'El usuario debe tener de 2 a 32 letras, números, punto o guion (sin espacios).');
      if ([...this.USERS.values()].some(u => u.usuario === usuario)) throw httpErr(409, 'Ya existe un usuario con ese nombre de acceso.');
      const nombre = String(b.nombre || '').trim().slice(0, 60);
      if (!nombre) throw httpErr(400, 'Falta el nombre.');
      const clave = String(b.clave || ''), min = role === 'admin' ? 8 : 6;
      if (clave.length < min) throw httpErr(400, 'La clave debe tener al menos ' + min + ' caracteres.');
      const pw = await makePw(clave), id = newId();
      if ([...this.USERS.values()].some(u => u.usuario === usuario)) throw httpErr(409, 'Ya existe un usuario con ese nombre de acceso.');
      this.insUser({ id, usuario, nombre, role, tel: String(b.tel || '').trim().slice(0, 30), permisos: role !== 'admin' && isPlain(b.permisos) ? cleanPerms(b.permisos) : null, activo: 1, salt: pw.salt, hash: pw.hash, created: Date.now() });
      this.loadUsers(); this.broadcastPerfiles();
      return send(200, { user: pubUser(this.USERS.get(id)) });
    }
    if ((mm = /^\/api\/users\/([^/]+)(\/clave)?$/.exec(p)) && (m === 'POST' || m === 'PATCH')) {
      const a = await this.needAdmin(request);
      let id; try { id = decodeURIComponent(mm[1]); } catch (e) { throw httpErr(400, 'Ruta inválida.'); }
      const u = this.USERS.get(id);
      if (!u) throw httpErr(404, 'No existe ese usuario.');
      if (mm[2] && m === 'POST') {
        const b = await readBody(raw, 1e4), clave = String(b.clave || ''), min = u.role === 'admin' ? 8 : 6;
        if (clave.length < min) throw httpErr(400, 'La clave debe tener al menos ' + min + ' caracteres.');
        const pw = await makePw(clave);
        this.sql.exec('UPDATE users SET salt=?,hash=? WHERE id=?', pw.salt, pw.hash, id);
        this.sql.exec('DELETE FROM sessions WHERE uid=?', id);
        this.loadUsers(); this.kickUser(id);
        return send(200, { ok: true });
      }
      if (!mm[2] && m === 'PATCH') {
        const b = await readBody(raw, 1e5);
        const role = b.role === undefined ? u.role : b.role, activo = b.activo === undefined ? u.activo : !!b.activo;
        if (!ROLES.includes(role)) throw httpErr(400, 'Rol inválido.');
        const nombre = b.nombre === undefined ? u.nombre : String(b.nombre).trim().slice(0, 60);
        if (!nombre) throw httpErr(400, 'Falta el nombre.');
        const wasAdmin = u.role === 'admin' && u.activo, willAdmin = role === 'admin' && activo;
        if (wasAdmin && !willAdmin && this.adminsActivos().length <= 1) throw httpErr(400, 'Tiene que quedar al menos un administrador activo.');
        if (id === a.user.id && !activo) throw httpErr(400, 'No podés desactivarte a vos mismo.');
        const permisos = role === 'admin' ? null : (b.permisos === undefined ? u.permisos : (isPlain(b.permisos) ? cleanPerms(b.permisos) : null));
        this.sql.exec('UPDATE users SET nombre=?,role=?,tel=?,permisos=?,activo=? WHERE id=?', nombre, role, b.tel === undefined ? u.tel : String(b.tel).trim().slice(0, 30), permisos ? JSON.stringify(permisos) : null, activo ? 1 : 0, id);
        if (!activo) this.sql.exec('DELETE FROM sessions WHERE uid=?', id);
        this.loadUsers(); this.pushMe(id); this.broadcastPerfiles();
        return send(200, { user: pubUser(this.USERS.get(id)) });
      }
    }

    /* antes de dar de alta a alguien: ¿ya hay fichas parecidas? Es solo una pista (una misma persona puede tener varias conexiones); no devuelve DNI ni teléfono */
    if (p === '/api/ip-libre' && m === 'POST') {   // la primera IP libre de una red (10.20.43. …): solo devuelve esa IP, no la lista de las usadas
      const a = await this.needAuth(request), pf = effPerms(a.user);
      if (!(pf.editarClientes || pf.altaCampo || pf.ubicacion)) throw httpErr(403, 'Tu usuario no puede cargar la IP de un cliente.');
      const b = readBody(raw, 500), red = String(b.red || '');
      if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.$/.test(red) || red.split('.').slice(0, 3).some(x => Number(x) > 255)) throw httpErr(400, 'Falta la red (por ejemplo 10.20.43.).');
      const uso = this.ipsEnUso(ID_RE.test(String(b.id || '')) ? String(b.id) : '');
      let ip = '';
      for (let n = 2; n <= 254; n++) if (!uso.set.has(red + n)) { ip = red + n; break; }
      return send(200, { ip, routers: uso.routers });
    }
    if (p === '/api/clientes/parecidos' && m === 'POST') {
      const a = await this.needAuth(request), pf = effPerms(a.user);
      if (!(pf.editarClientes || pf.altaCampo)) throw httpErr(403, 'Tu usuario no puede dar de alta clientes.');
      const b = readBody(raw, 2e3), nm = String(b.nombre || '').slice(0, 120), dn = String(b.dni || '').replace(/\D/g, ''), dr = String(b.dir || '').slice(0, 120);
      const nz = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
      const toks = s => nz(s).split(' ').filter(w => w.length > 1), tn = toks(nm), nd = nz(dr).replace(/\s/g, '');
      const out = [];
      for (const r of this.q('SELECT data FROM docs WHERE coll=?', 'clientes')) {
        let its; try { its = JSON.parse(r.data).items || {}; } catch (e) { continue; }
        for (const id of Object.keys(its)) {
          const c = its[id]; if (!isPlain(c)) continue;
          const why = [], cd = String(c.dni || '').replace(/\D/g, '');
          if (dn.length >= 7 && cd && (cd === dn || (cd.length === 11 && cd.slice(2, 10) === dn) || (dn.length === 11 && dn.slice(2, 10) === cd))) why.push('dni');
          const ct = toks(c.nombre);
          if (tn.length >= 2 && ct.length >= 2 && (tn.every(w => ct.includes(w)) || ct.every(w => tn.includes(w)))) why.push('nombre');
          if (nd.length >= 6 && nz(c.dir).replace(/\s/g, '') === nd) why.push('dir');
          if (why.length) out.push({ id: pf.clientesTodos ? id : null, nombre: String(c.nombre || ''), dir: String(c.dir || ''), loc: String(c.loc || ''), estado: String(c.estado || ''), why });
        }
      }
      out.sort((x, y) => y.why.length - x.why.length);
      return send(200, { lista: out.slice(0, 5), mas: Math.max(0, out.length - 5) });
    }
    if (p === '/api/dispositivos' && m === 'GET') return send(200, this.dispView(await this.needAdmin(request)));
    if (p === '/api/dispositivos' && m === 'PATCH') {
      const a = await this.needAdmin(request), b = readBody(raw, 1e3);
      if (!isPlain(b) || typeof b.requiere !== 'boolean') throw httpErr(400, 'Falta indicar si se pide aprobación.');
      this.sql.exec('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)', 'disp_aprob', b.requiere ? '1' : '0');
      return send(200, this.dispView(a));
    }
    if ((mm = /^\/api\/dispositivos\/(d[0-9a-f]{12})$/.exec(p)) && m === 'POST') {
      const a = await this.needAdmin(request), b = readBody(raw, 1e3), id = mm[1], d = this.q1('SELECT * FROM devices WHERE id=?', id);
      if (!d) throw httpErr(404, 'Ese dispositivo ya no está en la lista.');
      const acc = isPlain(b) ? b.accion : '';
      if (acc === 'aprobar') this.sql.exec("UPDATE devices SET estado='ok' WHERE id=?", id);
      else if (acc === 'bloquear' || acc === 'quitar') {
        if (id === a.dev) throw httpErr(400, 'Es el equipo que estás usando ahora.');
        this.sql.exec('DELETE FROM sessions WHERE dev=?', id);
        if (acc === 'bloquear') this.sql.exec("UPDATE devices SET estado='bloq' WHERE id=?", id); else this.sql.exec('DELETE FROM devices WHERE id=?', id);
        this.kickDevice(id);
      } else throw httpErr(400, 'Acción inválida.');
      this.avisarAdmins();
      return send(200, this.dispView(a));
    }

    if (p === '/api/backup' && m === 'GET') {
      await this.needAdmin(request);
      return send(200, this.exportJSON(), { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="yapur-copia-' + ymd() + '.json"' });
    }
    if (p === '/api/backups' && m === 'GET') { await this.needAdmin(request); return send(200, { copias: this.listSnapshots() }); }
    if (p === '/api/backups/restore' && m === 'POST') {
      await this.needAdmin(request);
      const b = await readBody(raw, 1e4), name = String(b.name || '');
      if (!/^(yapur-\d{4}-\d{2}-\d{2}b?|antes-de-restaurar-\d+)$/.test(name)) throw httpErr(400, 'Nombre de copia inválido.');
      return send(200, await this.restore(JSON.parse(await this.readSnapshot(name))));
    }
    if (p === '/api/restore' && m === 'POST') {
      await this.needAdmin(request);
      return send(200, await this.restore(await readBody(raw, 25e6)));
    }
    throw httpErr(404, 'No existe.');
  }
}
