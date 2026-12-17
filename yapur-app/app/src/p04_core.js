'use strict';
/* ===== utilidades ===== */
const $=(s,r=document)=>r.querySelector(s);
const $$=(s,r=document)=>Array.from(r.querySelectorAll(s));
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0');
const fmtMoney=n=>new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS',minimumFractionDigits:0,maximumFractionDigits:2}).format(Number(n)||0);
let _today=null;const setToday=d=>{_today=d;};
const todayStr=()=>{if(_today)return _today;const d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());};
const nowTime=()=>{const d=new Date();return pad(d.getHours())+':'+pad(d.getMinutes());};
const addMonths=(ym,n)=>{let [y,m]=ym.split('-').map(Number);m+=n;y+=Math.floor((m-1)/12);m=((m-1)%12+12)%12+1;return y+'-'+pad(m);};
const daysIn=ym=>{const [y,m]=ym.split('-').map(Number);return new Date(y,m,0).getDate();};
const monthLabel=ym=>{const [y,m]=ym.split('-').map(Number);const s=new Date(y,m-1,1).toLocaleDateString('es-AR',{month:'long',year:'numeric'});return s.charAt(0).toUpperCase()+s.slice(1);};
const monthShort=ym=>{const [y,m]=ym.split('-').map(Number);return new Date(y,m-1,1).toLocaleDateString('es-AR',{month:'short'}).replace('.','');};
const dateLabel=d=>{if(!d)return '';const [y,m,dd]=d.split('-').map(Number);return new Date(y,m-1,dd).toLocaleDateString('es-AR',{weekday:'short',day:'numeric',month:'short'});};
const dmy=d=>d?d.split('-').reverse().join('/'):'';
const newId=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,6);
const norm=s=>String(s==null?'':s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'');
/* Número con formato argentino: 17.000 = 17000 · 17.000,50 = 17000.5 · 17,5 = 17.5 · 17000 = 17000 */
const num=v=>{
  let s=String(v==null?'':v).trim().replace(/[^\d.,\-]/g,'');if(!s)return null;
  const dot=s.includes('.'),com=s.includes(',');
  if(dot&&com)s=s.lastIndexOf(',')>s.lastIndexOf('.')?s.replace(/\./g,'').replace(',','.'):s.replace(/,/g,'');
  else if(com)s=s.replace(',','.');
  else if(dot&&/^-?\d{1,3}(\.\d{3})+$/.test(s))s=s.replace(/\./g,'');
  const n=parseFloat(s);return isFinite(n)?n:null;
};
/* campo de dinero: muestra cómo se entiende lo que se escribe */
function bindMoney(inp,hintEl){
  if(!inp||!hintEl)return;
  const f=()=>{const raw=inp.value.trim(),n=num(raw);hintEl.textContent=raw===''?'':(n===null?'No se entiende el número.':'Se guarda '+fmtMoney(n)+'.');};
  inp.addEventListener('input',f);f();
}
const lsGet=k=>{try{return localStorage.getItem(k);}catch(e){return null;}};
const lsSet=(k,v)=>{try{localStorage.setItem(k,v);}catch(e){}};

/* ===== catálogos ===== */
const ESTADOS={activo:'Activo',suspendido:'Suspendido',pendiente:'Por instalar',baja:'Baja'};
const TECNOS={fibra:'Fibra óptica',wireless:'Antena wireless'};
const TIPOS_ORD={instalacion:'Instalación',falla:'Falla o reparación',cambio_plan:'Cambio de plan',reconexion:'Reconexión',retiro:'Retiro de equipo',visita:'Visita técnica'};
const EST_ORD={pendiente:'Pendiente',en_camino:'En camino',en_curso:'En curso',hecha:'Hecha',cancelada:'Cancelada'};
const METODOS={efectivo:'Efectivo',transferencia:'Transferencia',mercadopago:'Mercado Pago',otro:'Otro'};
/* «Reconexión» ya no se cobra (solo la deuda, que la cobra la oficina): queda el nombre para los recibos viejos, pero no se ofrece al cobrar */
const CONCEPTOS={mensualidad:'Mensualidad',deuda_anterior:'Deuda anterior',instalacion:'Instalación',reinstalacion:'Reinstalación (mudanza)',reconexion:'Reconexión',reclamo:'Reclamo o visita técnica',otro:'Otro'};
/* precios fijos de la instalación y de la reinstalación: los carga solo el administrador (Ajustes); el técnico cobra exactamente esos */
const PRECIOS_FIJOS_DEF={instalacion:65000,reinstalacion:35000};
function precioFijo(con,aj){
  const k=con==='instalacion'?'precioInstalacion':con==='reinstalacion'?'precioReinstalacion':null;if(!k)return null;
  const v=Number((aj||S.ajustes||{})[k]);return isFinite(v)&&v>0?Math.round(v):PRECIOS_FIJOS_DEF[con];
}

/* ===== estado global ===== */
const S={
  db:null,me:null,ready:false,uid:null,
  realRole:'tecnico',role:'tecnico',tab:'',perfil:null,preview:false,gate:false,ubicGate:false,perms:{},pv:0,
  ajustes:{empresa:'YAPUR.NET',tecnicos:[],perfiles:[],diaVenc:10,ciclos:null,feriados:null,servicios:null,promesaMax:10},
  planes:new Map(),clientes:new Map(),ordenes:new Map(),pagos:new Map(),egresos:new Map(),red:new Map(),rv:0,
  loaded:{ajustes:false,planes:false,clientes:false,ordenes:false,pagos:false,red:false},
  errors:{},paidIdx:new Map(),payByClient:new Map(),billCache:new Map(),cutCache:new Map(),cuentaIdx:new Map(),
  tecId:''
};
const RANK={tecnico:1,oficina:2,admin:3};
const ROLE_NAME={tecnico:'Técnico',oficina:'Oficina',admin:'Administrador'};
/* permisos que el administrador activa o apaga en cada perfil: [clave, título, detalle, grupo] */
const PERMS=[
  ['clientesTodos','Ver todos los clientes','Apagado: solo ve los clientes de sus órdenes abiertas.','Clientes'],
  ['telefono','Ver teléfonos','','Clientes'],
  ['dni','Ver DNI / CUIT / CUIL','','Clientes'],
  ['editarClientes','Dar de alta y editar clientes','Ficha completa, plan, estado y facturación.','Clientes'],
  ['altaCampo','Dar de alta clientes de instalaciones ocasionales','El cliente queda «por instalar» con una orden a su nombre; la oficina lo confirma.','Clientes'],
  ['ubicacion','Cargar ubicaciones y datos técnicos','Coordenadas, usuario, nodo y equipo.','Clientes'],
  ['ordenesTodas','Ver y asignar las órdenes de todos','Apagado: solo ve las suyas y las que nadie tomó.','Órdenes'],
  ['crearOrdenes','Crear y editar órdenes','','Órdenes'],
  ['operarOrdenes','Cambiar el estado y cerrar órdenes','','Órdenes'],
  ['precios','Ver planes y precios','','Dinero'],
  ['cobrar','Registrar cobros','','Dinero'],
  ['caja','Ver la caja del día y los morosos','','Dinero'],
  ['anular','Anular recibos','','Dinero'],
  ['promesas','Dar promesas de pago','Posponer el corte unos días a un cliente que no llega a pagar.','Dinero'],
  ['cobrarCampo','Cobrar instalaciones y reclamos en la calle','Instalación, reinstalación (mudanza), reclamo u otro cobro. La instalación y la reinstalación se cobran al precio fijo que carga el administrador. No cobra mensualidades ni reconexiones (la reconexión la cobra la oficina, solo si el cliente tiene deuda). Queda a su nombre y suma a la caja del día.','Dinero'],
  ['resumen','Ver el resumen del negocio','','Dinero'],
  ['red','Cargar y editar la red (cajas NAP y botellas de empalme)','Ubicarlas con el GPS y conectar a cada cliente con su caja. Eliminar puntos solo lo puede quien edita clientes.','Red'],
  ['redPlano','Ver el plano de la red','El dibujo completo de las conexiones (OLT, splitters, botellas y cajas) armado solo a partir de lo cargado, para revisarlo o imprimirlo. No hace falta para cargar ni editar la red. Si está prendido, gana a «Ver las cajas NAP».','Red'],
  ['redPlanoCajas','Ver las cajas NAP','Una versión simplificada del plano: muestra nomás las cajas NAP (nombre, referencia y puertos), una al lado de la otra, sin los splitters ni la OLT ni el resto de la red. Sirve para no mostrarle a quien no lo necesita cómo está armada la red por dentro. No hace falta si ya tiene «Ver el plano de la red».','Red'],
  ['redSplitters','Ver los splitters y la OLT','Apagado: el servidor no le manda los splitters ni la OLT, y no los puede cargar, editar ni borrar. Ve las cajas NAP y las botellas de empalme como siempre; lo que cuelga de un splitter sigue conectado, nomás no ve de cuál sale. Si tiene el plano completo, ve el plano simplificado de cajas.','Red'],
  ['verTecnicos','Ver dónde están los técnicos','Pestaña «Técnicos»: la ubicación que comparten en horario laboral y su recorrido del día. Cada técnico acepta un aviso antes de empezar.','Equipo'],
  ['ping','Probar la conexión de un cliente (ping)','Un router de la empresa hace el ping a la IP del cliente y dice si responde. Solo prueba clientes con la IP cargada en su ficha.','Clientes'],
  ['abrirRouter','Abrir la antena o el router de un cliente','La IP de la ficha se vuelve un enlace que abre la antena, y aparece la fila «Router» (puerto 8080 / 8888) con el campo «Puerto del router» en Editar cliente. Solo funciona desde la red de la empresa o la VPN. Apagado: la IP se ve como texto.','Clientes'],
  ['verPlan','Ver el plan contratado de cada cliente','Apagado: el servidor no le manda el plan de los clientes ni la lista de planes, y no puede copiar la cola de MikroTik.','Clientes'],
  ['elegirPlan','Elegir el plan de un abonado por instalar','Al instalar, indica qué plan quiere el cliente nuevo. Recibe la lista de planes (sin precios) y el plan solo de los abonados «por instalar»: el de los clientes ya instalados sigue oculto. La oficina lo revisa antes de activar el servicio.','Clientes'],
  ['comodato','Cargar los equipos en comodato y hacer firmar el contrato','Lista de equipos prestados a cada cliente y contrato firmado con el dedo en el celular. Ve el estado de los contratos de sus clientes, pero no el DNI del titular.','Clientes'],
  ['ventasOtra','Facturar la otra actividad (punto de venta aparte)','Pestaña «Ventas»: emite facturas por el segundo punto de venta de ARCA. No mezcla nada con el sistema de internet.','Otra actividad'],
  ['soloVentas','Que solo vea esa pestaña de ventas','Apaga todo lo demás: este usuario no ve clientes, cobros, órdenes ni nada de internet. Ideal para quien solo factura la otra actividad.','Otra actividad'],
  ['contratosGestion','Revisar, aprobar y borrar contratos de comodato','Aprobar un cambio de titularidad (y archivar el contrato anterior), rechazar, mandar a la papelera y restaurar, y ver el registro de cada contrato con el DNI.','Clientes']
];
const MONEY_PERMS=['cobrar','caja','anular','promesas','resumen'];
const PERM_DEF={
  tecnico:{clientesTodos:false,telefono:true,dni:false,editarClientes:false,altaCampo:true,ubicacion:true,ordenesTodas:false,crearOrdenes:true,operarOrdenes:true,precios:false,cobrar:false,caja:false,anular:false,promesas:false,resumen:false,red:true,redPlano:false,redPlanoCajas:false,redSplitters:false,cobrarCampo:false,verTecnicos:false,ping:true,abrirRouter:false,verPlan:false,elegirPlan:true,comodato:true,contratosGestion:false},
  oficina:{clientesTodos:true,telefono:true,dni:true,editarClientes:true,altaCampo:true,ubicacion:true,ordenesTodas:true,crearOrdenes:true,operarOrdenes:true,precios:true,cobrar:true,caja:true,anular:false,promesas:true,resumen:false,red:true,redPlano:true,redPlanoCajas:false,redSplitters:true,cobrarCampo:false,verTecnicos:false,ping:true,abrirRouter:true,verPlan:true,elegirPlan:true,comodato:true,contratosGestion:true}
};
const can=k=>!!S.perms[k];
/* cobra en la calle (instalaciones, reclamos…) pero no maneja la caja ni las mensualidades */
const soloCampo=()=>!can('cobrar')&&can('cobrarCampo');
/* Quien no maneja la facturación (el técnico) no ve si un cliente está activo o suspendido por falta de pago. Sí ve «Por instalar» y «Baja», que usa para trabajar. */
const veEstado=()=>can('editarClientes')||can('cobrar')||can('caja');
/* cuántos clientes tiene la empresa es un dato del negocio: el técnico no ve el total (ni «Ver más (N)») */
const veTotales=()=>can('editarClientes')||can('cobrar')||can('caja');
const TOPE_CONTEO=20;
/* los servicios adicionales (Multimedia…) los ve quien factura; el técnico no (el servidor tampoco se los manda) */
const veServicios=()=>can('editarClientes')||can('cobrar')||can('caja')||can('precios');
const isAdmin=()=>S.role==='admin'&&!S.preview;

/* ===== almacenamiento por lotes (shards) ===== */
const hash=s=>{let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619);}return h>>>0;};
const clientShard=id=>'c'+pad(hash(id)%16);
const payShard=(fecha,cid)=>fecha.slice(0,4)+'-s'+pad(hash(cid)%32);
const orderShard=ym=>ym;

function dbError(e){
  console.error(e);
  const c=e&&e.code;
  if(e&&e.network)toast('Sin conexión con el servidor. No se guardó: reintentá cuando vuelva la señal.','bad');
  else if(c==='quota_exceeded')toast('Se llenó el almacenamiento. Avisá al administrador.','bad');
  else if(c==='resource_exhausted')toast('Demasiadas operaciones seguidas. Esperá unos segundos.','bad');
  else if(e&&e.status&&e.message)toast(e.message,'bad');
  else toast('No se pudo guardar. Revisá la conexión y reintentá.','bad');
}
/* Historial del cliente: cada cambio de estado (corte, reconexión, baja…) o de plan queda anotado con su fecha en c.hist = [{f,t,d}] (los 80 últimos).
   Se anota acá, en el único lugar por donde pasan todas las modificaciones de clientes, comparando con lo que había. */
const HIST_TIPOS={corte:'Corte por falta de pago',reconexion:'Reconexión',activacion:'Servicio activado',baja:'Baja del servicio',reactivacion:'Reactivado',plan:'Cambio de plan',potencia:'Potencia de la ONU',importes:'Importes de la deuda'};
function histEventos(old,nw){
  const ev=[],f=todayStr();
  if(!old||!nw)return ev;
  if((old.estado||'')!==(nw.estado||'')){
    const t=nw.estado==='suspendido'?'corte':nw.estado==='baja'?'baja':nw.estado==='activo'?(old.estado==='suspendido'?'reconexion':old.estado==='baja'?'reactivacion':'activacion'):'';
    if(t)ev.push({f,t});
  }
  if((old.planId||null)!==(nw.planId||null)&&old.estado!=='pendiente'&&(old.planId||nw.planId))ev.push({f,t:'plan',d:planNameH(old.planId)+' → '+planNameH(nw.planId)});
  return ev;
}
const planNameH=id=>{const p=id&&S.planes.get(id);return p?p.nombre:'sin plan';};
async function putMany(coll,docId,items){
  if(!S.db)throw {code:'unavailable'};
  if(coll==='clientes'){
    const out={};
    for(const id in items){
      const nw=items[id],old=S.clientes.get(id);
      if(nw&&typeof nw==='object'&&old&&!('hist' in nw&&nw.hist!==old.hist)){
        const ev=histEventos(old,nw);
        out[id]=ev.length?Object.assign({},nw,{hist:(Array.isArray(old.hist)?old.hist:[]).concat(ev).slice(-80)}):(Array.isArray(old.hist)&&!('hist' in nw)?Object.assign({},nw,{hist:old.hist}):nw);
      }else out[id]=nw;
    }
    items=out;
  }
  await S.db.collection(coll).doc(docId).update({items});
}
const putItem=(coll,docId,id,obj)=>putMany(coll,docId,{[id]:obj});

function watchSharded(coll,target,key){
  return S.db.collection(coll).onSnapshot(snap=>{
    target.clear();
    snap.docs.forEach(d=>{const it=(d.data()||{}).items||{};for(const k in it){const v=it[k];if(v&&typeof v==='object')target.set(k,Object.assign({},v,{id:k,_doc:d.id}));}});
    delete S.errors[key];S.loaded[key]=true;dataChanged(key);
  },err=>{S.errors[key]=err;S.loaded[key]=true;dataChanged(key);});
}

/* ===== cálculo de cobranzas ===== */
function rebuildDerived(){
  S.paidIdx=new Map();S.payByClient=new Map();S.billCache=new Map();S.cutCache=new Map();
  S.payDA=new Map();S.cuentaIdx=new Map();
  S.instNov=new Set();   /* clientes cuya instalación se hizo en noviembre de 2026 (ver billing) */
  S.instSC=new Map();    /* cliente → su orden de instalación cerrada «sin cobrar» (ver instDeuda) */
  for(const o of S.ordenes.values()){
    if(o.tipo!=='instalacion'||o.estado!=='hecha')continue;
    if(String(o.cierre||o.creado||'').slice(0,7)==='2026-11')S.instNov.add(o.clientId);
    if(o.sinCobro){const a=S.instSC.get(o.clientId);if(!a||String(o.cierre||'')>String(a.cierre||''))S.instSC.set(o.clientId,o);}
  }
  for(const c of S.clientes.values())if(c.cuenta&&c.cuenta!==c.id){let l=S.cuentaIdx.get(c.cuenta);if(!l){l=[];S.cuentaIdx.set(c.cuenta,l);}l.push(c);}
  for(const p of S.pagos.values()){
    let l=S.payByClient.get(p.c);if(!l){l=[];S.payByClient.set(p.c,l);}l.push(p);
    if(!p.anulado&&p.concepto==='deuda_anterior')S.payDA.set(p.c,(S.payDA.get(p.c)||0)+(Number(p.monto)||0));
    if(p.anulado||p.concepto!=='mensualidad'||!p.per)continue;
    let m=S.paidIdx.get(p.c);if(!m){m=new Map();S.paidIdx.set(p.c,m);}
    m.set(p.per,(m.get(p.per)||0)+(Number(p.monto)||0));
  }
  for(const l of S.payByClient.values())l.sort((a,b)=>(b.fecha+(b.hora||'')).localeCompare(a.fecha+(a.hora||'')));
}
/* servicios adicionales (Multimedia, Multimedia Net…): se guardan en los ajustes; un cliente puede tener varios */
const SERVICIOS_DEF=[{id:'multimedia',nombre:'Multimedia',precio:15000,activo:true},{id:'multimedia_net',nombre:'Multimedia Net',precio:5000,activo:true}];
const serviciosList=()=>Array.isArray(S.ajustes.servicios)?S.ajustes.servicios:SERVICIOS_DEF;
const extrasVis=c=>veServicios()?extrasOf(c):[];
function extrasOf(c){
  const ids=c&&Array.isArray(c.extras)?c.extras:[];const l=serviciosList();
  return ids.map(id=>l.find(s=>s.id===id)).filter(Boolean);
}
/* ===== precios con vigencia por mes =====
   Un aumento (o un servicio nuevo en un cliente) rige desde el mes que se elige: los meses anteriores conservan lo que valían.
   plan.hist y servicio.hist = [{d:'AAAA-MM',p:precio}] ordenado: desde el mes d el precio es p.
   cliente.hp = [{h:'AAAA-MM',planId,precio,extras}] ordenado: así estaba el cliente HASTA el mes h (incluido); lo actual rige después. */
const curMonth=()=>todayStr().slice(0,7);
function histPrice(item,per){
  const h=item&&Array.isArray(item.hist)?item.hist:null;
  if(!h||!h.length)return Number(item&&item.precio)||0;
  let v=null;for(const e of h)if(e&&e.d<=per)v=e.p;
  return Number(v!==null?v:h[0].p)||0;
}
const planNow=p=>histPrice(p,curMonth());
function stateAt(c,per){
  const hp=c&&Array.isArray(c.hp)?c.hp:null;
  if(hp)for(const e of hp)if(e&&per<=e.h)return e;
  return c;
}
const hasNum=v=>v!==null&&v!==undefined&&v!==''&&isFinite(Number(v));
/* precio del plan de internet en un mes (el precio especial del cliente lo reemplaza) */
function priceBaseAt(c,per){
  const st=stateAt(c,per);
  if(hasNum(st.precio))return Number(st.precio);
  const p=S.planes.get(st.planId);return p?histPrice(p,per):0;
}
function extrasAt(c,per){
  const ids=stateAt(c,per).extras;const l=serviciosList();
  return (Array.isArray(ids)?ids:[]).map(id=>l.find(s=>s.id===id)).filter(Boolean);
}
/* total de un mes: plan de internet + servicios adicionales.
   cliente.mesImp = {'AAAA-MM': importe}: el administrador fijó a mano lo que vale ese mes (por ejemplo un mes viejo que se cobraba otro valor, o 0 si no corresponde cobrarlo); reemplaza al total. */
const mesImpDe=(c,per)=>{const m=c&&c.mesImp;if(!m||typeof m!=='object'||!hasNum(m[per])||Number(m[per])<0)return null;return Number(m[per]);};
const priceBaseSinMes=(c,per)=>priceBaseAt(c,per)+extrasAt(c,per).reduce((t,s)=>t+histPrice(s,per),0);
const priceAt=(c,per)=>{const o=mesImpDe(c,per);return o!==null?o:priceBaseSinMes(c,per);};
/* lo que vale hoy */
const priceBase=c=>priceBaseAt(c,curMonth());
const priceOf=c=>priceAt(c,curMonth());
/* nueva lista de vigencias al cambiar un precio desde el mes eff: lo anterior se conserva y lo posterior se reemplaza */
function histWith(item,eff,price){
  const h=Array.isArray(item.hist)&&item.hist.length?item.hist.filter(e=>e.d<eff):[{d:'0000-00',p:Number(item.precio)||0}];
  if(!h.length)h.push({d:'0000-00',p:Number(item.precio)||0});
  h.push({d:eff,p:price});
  return h;
}
/* "Hogar 50 + Multimedia + Multimedia Net" */
function servicioTxt(c){
  const p=S.planes.get(c.planId);
  return [p?p.nombre:null].concat(extrasVis(c).map(s=>s.nombre)).filter(Boolean).join(' + ')||'Sin plan';
}
/* ----- ciclos de cobro y feriados ----- */
const CICLOS_DEF={1:{desde:1,hasta:10,corte:13},2:{desde:13,hasta:20,corte:23}};
function cicloCfg(n){
  const d=CICLOS_DEF[n]||CICLOS_DEF[1],o=(S.ajustes.ciclos&&S.ajustes.ciclos[n])||{};
  const g=k=>{const v=Number(o[k]);return v>=1&&v<=28?Math.floor(v):d[k];};
  return {desde:g('desde'),hasta:g('hasta'),corte:g('corte')};
}
/* ===== cuenta unificada =====
   Una empresa (o una persona) con varios servicios o sucursales: cada servicio sigue siendo un cliente, con su domicilio, ubicación, plan, IP y precio,
   pero se cobra todo junto y sale un solo recibo. c.cuenta = id del cliente principal (el que lleva el nombre y el CUIT de la empresa).
   Toda la cuenta sigue el ciclo de cobro del principal: un recibo único tiene un solo período y un solo vencimiento. */
const cuentaHead=c=>{const h=c&&c.cuenta&&c.cuenta!==c.id?S.clientes.get(c.cuenta):null;return h&&!h.cuenta?h:c;};
/* el principal primero y después los otros servicios por nombre; [] si el cliente no está en una cuenta con más de un servicio */
function cuentaMiembros(c){
  const h=cuentaHead(c),l=h&&h.id?S.cuentaIdx.get(h.id):null;
  if(!l||!l.length)return [];
  return [h].concat(l.filter(x=>x.id!==h.id&&cuentaHead(x)===h).sort((a,b)=>norm(a.nombre).localeCompare(norm(b.nombre))));
}
const enCuenta=c=>cuentaMiembros(c).length>1;
const cicloOf=c=>{const h=cuentaHead(c);return h&&Number(h.ciclo)===2?2:1;};
/* ===== DNI, CUIT y CUIL =====
   Un DNI tiene 7 u 8 dígitos. Un CUIT o CUIL tiene 11 y se escribe 27-23373806-4: el último es un verificador que sirve para detectar errores de tipeo. */
const docDigits=s=>String(s==null?'':s).replace(/\D/g,'');
function fmtDoc(s){
  const t=String(s==null?'':s).trim(),d=docDigits(t),solo=/^[\d\s.\-\/]+$/.test(t);
  /* un CUIT o CUIL (11 números) se guarda con guiones; un DNI (7 u 8 números) solo con números, sin los puntos (43.361.845 → 43361845) */
  return d.length===11&&solo?d.slice(0,2)+'-'+d.slice(2,10)+'-'+d.slice(10):d.length>=7&&d.length<=8&&solo?d:t;
}
function cuitOk(s){
  const d=docDigits(s);if(d.length!==11)return false;
  const w=[5,4,3,2,7,6,5,4,3,2];let t=0;for(let i=0;i<10;i++)t+=w[i]*Number(d[i]);
  let v=11-t%11;if(v===10)return d.slice(0,2)==='23'&&(d[10]==='9'||d[10]==='4');   /* verificador 10: ARCA usa el prefijo 23 con 9 (varón) o 4 (mujer) */
  if(v===11)v=0;
  return v===Number(d[10]);
}
/* Pasar a un cliente de un ciclo de cobro al otro. El ciclo solo fija los días en que se paga: cada mes se cobra completo, sin prorrateo ni descuentos.
   Lo único que importa es no cambiarlo con deuda: el mes que debe tomaría las fechas de vencimiento y corte del ciclo nuevo.
   Devuelve null si no hay nada que avisar (mismo ciclo, sin cobro, sin períodos). */
function cicloCambio(c,nuevo){
  nuevo=Number(nuevo)===2?2:1;const act=cicloOf(c);if(nuevo===act)return null;
  const b=billing(c);if(!b.aplica)return null;
  const cur=todayStr().slice(0,7),ult=b.periods.filter(p=>p.per<=cur).pop();if(!ult)return null;
  const sig=addMonths(ult.per,1),k=cicloCfg(nuevo);
  return {act,nuevo,ult:ult.per,debe:ult.rest,sig,precio:priceAt(c,sig),desde:k.desde,hasta:k.hasta,corte:k.corte};
}
function cicloCambioTxt(r){
  if(!r)return '';
  const m=monthLabel(r.ult),ms=monthLabel(r.sig);
  let t='El ciclo solo cambia los días de pago: cada mes se cobra completo, no hay descuento ni recargo. ';
  if(r.debe>0)t+=`Debe ${fmtMoney(r.debe)} de ${m}: cobrale eso antes de cambiar el ciclo, si no ${m} pasa a vencer y cortarse con las fechas del ciclo nuevo. `;
  else t+=`${m} está pagado. `;
  t+=`Desde ${ms} paga ${fmtMoney(r.precio)} del ${r.desde} al ${r.hasta}, con corte el ${r.corte}.`;
  return t;
}
const cicloTxt=n=>{const k=cicloCfg(n);return `paga del ${k.desde} al ${k.hasta}, corte el ${k.corte}`;};
const dm=d=>d?d.slice(8,10)+'/'+d.slice(5,7):'';
const dateAdd=(d,n)=>{const [y,m,dd]=d.split('-').map(Number);const x=new Date(y,m-1,dd+n);return x.getFullYear()+'-'+pad(x.getMonth()+1)+'-'+pad(x.getDate());};
const dowOf=d=>{const [y,m,dd]=d.split('-').map(Number);return new Date(y,m-1,dd).getDay();};
const FERIADOS_DEF=[
  ['2026-01-01','Año Nuevo'],['2026-02-16','Carnaval'],['2026-02-17','Carnaval'],['2026-03-23','Día no laborable'],['2026-03-24','Día de la Memoria'],['2026-04-02','Malvinas'],['2026-04-03','Viernes Santo'],['2026-05-01','Día del Trabajador'],['2026-05-25','Revolución de Mayo'],['2026-06-15','Güemes (trasladado)'],['2026-06-20','Día de la Bandera'],['2026-07-09','Día de la Independencia'],['2026-07-10','Día no laborable'],['2026-08-17','San Martín'],['2026-10-12','Diversidad Cultural'],['2026-11-23','Soberanía Nacional (trasladado)'],['2026-12-07','Día no laborable'],['2026-12-08','Inmaculada Concepción'],['2026-12-25','Navidad'],
  ['2027-01-01','Año Nuevo'],['2027-02-08','Carnaval'],['2027-02-09','Carnaval'],['2027-03-24','Día de la Memoria'],['2027-03-26','Viernes Santo'],['2027-04-02','Malvinas'],['2027-05-25','Revolución de Mayo'],['2027-06-21','Güemes (trasladado)'],['2027-07-09','Día de la Independencia'],['2027-08-16','San Martín (trasladado)'],['2027-10-11','Diversidad Cultural (trasladado)'],['2027-12-08','Inmaculada Concepción']
];
const FER_DEF=FERIADOS_DEF.map(([f,n])=>({f,n}));
let _ferSrc=null,_ferMap=null;
const feriadosList=()=>Array.isArray(S.ajustes.feriados)?S.ajustes.feriados:FER_DEF;
function feriadosMap(){const l=feriadosList();if(l!==_ferSrc){_ferSrc=l;_ferMap=new Map(l.map(x=>[x.f,x.n||'Feriado']));}return _ferMap;}
/* motivo por el que un día no es hábil ('' si es hábil) */
function noHabil(d){const w=dowOf(d);if(w===0)return 'domingo';if(w===6)return 'sábado';return feriadosMap().get(d)||'';}
const corteBase=(per,cy)=>per+'-'+pad(Math.min(cicloCfg(cy).corte,daysIn(per)));
function corteFecha(per,cy){let d=corteBase(per,cy);for(let i=0;i<14&&noHabil(d);i++)d=dateAdd(d,1);return d;}
function corteNota(per,cy){const raw=corteBase(per,cy),why=noHabil(raw);return why?{raw,real:corteFecha(per,cy),why}:null;}
function proximoCorte(cy){
  const today=todayStr(),cur=today.slice(0,7);let per=cur,d=corteFecha(per,cy);
  if(d<today){per=addMonths(cur,1);d=corteFecha(per,cy);}
  return {per,fecha:d,nota:corteNota(per,cy)};
}

/* ----- deuda anterior -----
   Lo que el cliente debía antes de empezar a cobrar de cero. Va aparte de las mensualidades: no genera cortes ni «morosos».
   c.deudaAnt = {m: monto original, det: 'Octubre 2026', f: fecha en que se pasó a cero}. Lo que falta = m − cobros de «Deuda anterior» no anulados. */
const deudaAntPagado=c=>(S.payDA&&S.payDA.get(c.id))||0;
const deudaAntRest=c=>{const d=c&&c.deudaAnt;if(!d||!(Number(d.m)>0))return 0;return Math.max(0,Math.round((Number(d.m)-deudaAntPagado(c))*100)/100);};
const deudaAntChip=c=>(can('cobrar')||can('caja')||can('precios'))&&deudaAntRest(c)>0?`<span class="chip warn">Deuda anterior · ${fmtMoney(deudaAntRest(c))}</span>`:'';
/* qué meses adeuda hoy un cliente antes del mes `eff` (los que se pasan a cero) */
function deudaPrevia(c,eff){
  const b=billing(c),pend=b.aplica?b.periods.filter(p=>p.per<eff&&p.rest>0):[];
  return {monto:pend.reduce((s,p)=>s+p.rest,0),meses:pend.map(p=>p.per)};
}

/* ----- facturación ----- */
function billing(c,withNext){
  const key=c.id+(withNext?'+':'');
  const hit=S.billCache.get(key);if(hit)return hit;
  const today=todayStr(),cur=today.slice(0,7);
  /* «Sin cargo» (la casa del dueño, de sus padres…): sigue siendo cliente activo, pero no se le factura: sin meses, sin deuda, sin cortes y fuera de las listas de morosos.
     Al sacarle la marca el servidor no inventa meses viejos: la ficha pasa «Cobrar desde» al mes en curso. */
  const vivo=c.estado==='activo'||c.estado==='suspendido';
  const out={price:priceOf(c),periods:[],vencidos:0,deuda:0,aplica:vivo&&!c.sinCargo,sinCargo:vivo&&!!c.sinCargo};
  if(out.aplica){
    let from=c.desde||(c.alta?c.alta.slice(0,7):cur);
    /* los que se instalaron en noviembre de 2026 (antes de este criterio) tenían «Cobrar desde» = noviembre: el mes de la instalación no se cobra, empiezan en diciembre.
       Solo vale para quien tiene una orden de instalación hecha este mes: los clientes que ya existían y se cargaron con alta de noviembre siguen debiendo noviembre */
    if(!c.desdeOk&&from==='2026-11'&&S.instNov&&S.instNov.has(c.id))from='2026-12';
    const floor=addMonths(cur,-35);if(from<floor)from=floor;
    const paidMap=S.paidIdx.get(c.id)||new Map();
    const last=withNext?addMonths(cur,1):cur;
    const cy=cicloOf(c),cfg=cicloCfg(cy);
    for(let p=from;p<=last;p=addMonths(p,1)){
      const paid=paidMap.get(p)||0,price=priceAt(c,p),rest=Math.max(0,price-paid);
      const due=p+'-'+pad(Math.min(cfg.hasta,daysIn(p)));
      const venc=due<today;
      out.periods.push({per:p,price,paid,rest,due,venc,desde:p+'-'+pad(Math.min(cfg.desde,daysIn(p))),cut:corteFecha(p,cy)});
      if(p<=cur&&rest>0&&venc){out.vencidos++;out.deuda+=rest;}
    }
  }
  S.billCache.set(key,out);return out;
}
/* promesa de pago: la última que no fue anulada */
function promesaActual(c){const l=c&&c.promesas;if(!Array.isArray(l))return null;for(let i=l.length-1;i>=0;i--)if(l[i]&&!l[i].x)return l[i];return null;}
/* Situación de corte de un cliente:
   ok · plazo (dentro del plazo de pago) · vencido (pasó el plazo, falta para el corte) · promesa (vigente)
   cortar (hay que cortarlo) · suspendido (ya cortado y sigue debiendo) */
function cutState(c){
  const hit=S.cutCache.get(c.id);if(hit)return hit;
  const today=todayStr(),cur=today.slice(0,7),b=billing(c);
  const r={k:'ok',b,first:null,corte:null,desde:null,hasta:null,motivo:'',pr:null};
  if(b.aplica&&b.price>0){
    const first=b.periods.find(p=>p.per<=cur&&p.rest>0);
    if(first){
      const pr=promesaActual(c);r.pr=pr;r.first=first;r.corte=first.cut;
      if(pr&&today<=pr.h){
        const after=dateAdd(pr.h,1);r.k='promesa';r.hasta=pr.h;r.desde=after>first.cut?after:first.cut;
      }else{
        const porPromesa=!!pr&&pr.h>=first.due&&pr.h>=first.cut;
        r.desde=porPromesa?dateAdd(pr.h,1):first.cut;
        if(today>=r.desde){
          r.k=c.estado==='suspendido'?'suspendido':'cortar';
          r.motivo=porPromesa?'Venció la promesa del '+dm(pr.h):'Pasó la fecha de corte del '+dm(first.cut);
        }else r.k=first.venc?'vencido':'plazo';
      }
    }
  }
  S.cutCache.set(c.id,r);return r;
}
/* suspendido por mora en la app y ya sin motivo para seguir cortado */
const aReconectar=c=>c.estado==='suspendido'&&!!c.corteMora&&['ok','plazo','vencido','promesa'].includes(cutState(c).k);
/* «Reconexión» se cobra solo si el cliente tiene deuda (deuda anterior pendiente o meses vencidos). Lo cobra la oficina: el técnico no ve la deuda y el servidor no lo deja cobrarla */
const conDeuda=c=>!!c&&(deudaAntRest(c)>0||billing(c,true).vencidos>0);
function cutLine(c){
  const s=cutState(c),b=s.b;if(!b.aplica||b.price<=0)return null;
  if(s.k==='suspendido')return {cls:'bad',txt:`Suspendido por falta de pago${c.corteMora?' desde el '+dmy(c.corteMora):''}. Debe ${fmtMoney(b.deuda)}.`};
  if(s.k==='cortar')return {cls:'bad',txt:`Hay que cortarlo (desde el ${dmy(s.desde)}). ${s.motivo}.`};
  if(s.k==='promesa')return {cls:'',txt:`Promesa de pago hasta el ${dmy(s.hasta)}. Si no paga, se suspende el ${dmy(s.desde)}.`};
  const pt=parcialTxt(s.first);
  if(s.k==='vencido')return {cls:pt?'warn':'',txt:`Pasó el plazo (${dm(s.first.due)}).${pt?' '+monthLabel(s.first.per)+': '+pt+'.':''} Se corta el ${dmy(s.corte)} si no paga.`};
  if(s.k==='plazo')return {cls:pt?'warn':'info',txt:pt?`${monthLabel(s.first.per)}: ${pt}. Tiene hasta el ${dm(s.first.due)} para completarlo. Corte el ${dmy(s.corte)}.`:`${monthLabel(s.first.per)}: paga del ${dm(s.first.desde)} al ${dm(s.first.due)}. Corte el ${dmy(s.corte)}.`};
  return null;
}
/* un mes pagado en parte (p = renglón de billing().periods): «pagó $17.000 de $18.000: falta $1.000» */
const parcialTxt=p=>p&&p.paid>0&&p.rest>0?`pagó ${fmtMoney(p.paid)} de ${fmtMoney(p.price)}: falta ${fmtMoney(p.rest)}`:'';
const mesCorto=ym=>monthLabel(ym).replace(/ de \d{4}$/,'').toLowerCase();
const billChip=c=>{const d=deudaAntChip(c),b=billChip0(c);return (d?b.replace('>Al día<','>Mes al día<'):b)+d;};
function billChip0(c){
  if(!(can('cobrar')||can('caja')))return '';
  const s=cutState(c),b=s.b;
  if(b.sinCargo)return '<span class="chip ok">Sin cargo · Al día</span>';
  if(!b.aplica)return '';
  if(b.price<=0)return '<span class="chip warn">Sin precio</span>';
  if(s.k==='cortar')return `<span class="chip bad">A cortar · ${fmtMoney(b.deuda)}</span>`;
  if(s.k==='promesa')return `<span class="chip warn">Promesa hasta ${dm(s.hasta)}</span>`;
  if(b.vencidos>0){const f=b.periods.find(p=>p.rest>0);return f&&b.vencidos===1&&f.paid>0?`<span class="chip bad">Falta ${fmtMoney(b.deuda)} de ${mesCorto(f.per)}</span>`:`<span class="chip bad">Debe ${b.vencidos} ${b.vencidos===1?'mes':'meses'} · ${fmtMoney(b.deuda)}</span>`;}
  if(s.k==='plazo')return s.first&&s.first.paid>0&&s.first.rest>0?`<span class="chip warn">Falta ${fmtMoney(s.first.rest)} de ${mesCorto(s.first.per)}</span>`:'<span class="chip info">Mes a vencer</span>';
  return '<span class="chip ok">Al día</span>';
}

/* ===== coordenadas y enlaces ===== */
function parseCoords(text){
  if(!text)return null;
  let t=String(text).trim().replace(/%2C/gi,',');
  /* Maps a veces muestra «Acerca de» con coma decimal (formato argentino): -28,4698100, -62,8369850.
     Si TODO el texto es ese patrón (coma decimal en cada número, separados por coma y/o espacio), se
     reinterpretan las comas como punto decimal antes de seguir. */
  if(/^-?\d+,\d+[,;\s]+-?\d+,\d+$/.test(t))t=t.replace(/(\d),(\d)/g,'$1.$2');
  /* grados, minutos y segundos (lo que Maps muestra arriba de «Acerca de»): 28°28'11.3"S 62°50'13.2"W */
  const dms=t.match(/(\d{1,3})\s*°\s*(\d{1,2})\s*['’′]\s*([\d.]+)\s*(?:["”″])?\s*([NS])[,;\s]+(\d{1,3})\s*°\s*(\d{1,2})\s*['’′]\s*([\d.]+)\s*(?:["”″])?\s*([EW])/i);
  let lat,lng;
  if(dms){
    lat=(parseFloat(dms[1])+parseFloat(dms[2])/60+parseFloat(dms[3])/3600)*(/S/i.test(dms[4])?-1:1);
    lng=(parseFloat(dms[5])+parseFloat(dms[6])/60+parseFloat(dms[7])/3600)*(/W/i.test(dms[8])?-1:1);
  }else{
    const m=t.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/)
      ||t.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/)
      ||t.match(/[?&](?:q|ll|query|destination|center)=\+?(-?\d+(?:\.\d+)?),\s*\+?(-?\d+(?:\.\d+)?)/)
      ||t.match(/(-?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)/);
    if(!m)return null;
    lat=parseFloat(m[1]);lng=parseFloat(m[2]);
  }
  if(!isFinite(lat)||!isFinite(lng))return null;
  let fixed=false;
  if(lat>0&&lng>0&&lat>=21&&lat<=56&&lng>=53&&lng<=74){lat=-lat;lng=-lng;fixed=true;}
  if(Math.abs(lat)>90||Math.abs(lng)>180)return null;
  /* si vino con latitud y longitud al revés (algunos links de Maps las listan long,lat), y dado vuelta sí cae en Argentina,
     se da vuelta solo: es más probable que se haya pegado al revés a que el cliente esté fuera del país. */
  const esLat=v=>v<=-21&&v>=-56,esLng=v=>v<=-53&&v>=-74;
  let swapped=false;
  if(!(esLat(lat)&&esLng(lng))&&esLat(lng)&&esLng(lat)){[lat,lng]=[lng,lat];swapped=true;}
  const inAR=lat<=-21&&lat>=-56&&lng<=-53&&lng>=-74;
  return {lat:+lat.toFixed(6),lng:+lng.toFixed(6),fixed,swapped,outside:!inAR};
}
const hasGeo=o=>!!o&&o.lat!==null&&o.lat!==undefined&&o.lat!==''&&o.lng!==null&&o.lng!==undefined&&o.lng!==''&&isFinite(parseFloat(o.lat))&&isFinite(parseFloat(o.lng));
const llStr=o=>parseFloat(o.lat).toFixed(6)+','+parseFloat(o.lng).toFixed(6);
const mapsView=o=>'https://www.google.com/maps/search/?api=1&query='+llStr(o);
const mapsNav=o=>'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination='+llStr(o);
const wazeNav=o=>'https://waze.com/ul?ll='+llStr(o)+'&navigate=yes';
function waNumber(tel){let d=String(tel||'').replace(/\D/g,'').replace(/^0+/,'');if(!d)return '';if(!d.startsWith('54'))d='54'+(d.startsWith('9')?'':'9')+d;return d;}
const waUrl=(tel,text)=>'https://wa.me/'+waNumber(tel)+'?text='+encodeURIComponent(text);
/* en la computadora: directo a WhatsApp Web (sin la pantalla intermedia de wa.me, que pide elegir entre la app y la web) */
const waWebUrl=(tel,text)=>'https://web.whatsapp.com/send?phone='+waNumber(tel)+'&text='+encodeURIComponent(text);
/* ¿se está usando desde una computadora (y no desde el celular o la app de Android)? Ahí WhatsApp Web es el camino directo */
const esCompu=()=>!window.YapurApp&&!/Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent||'');
const waChat=(tel,text)=>esCompu()?waWebUrl(tel,text):waUrl(tel,text);
function geoActions(o){
  if(!hasGeo(o)){
    /* sin coordenadas: se puede buscar la dirección escrita en el mapa (aproximado; la ubicación exacta se carga al visitar) */
    const dir=String(o.dir||'').trim(),q=dir?[dir,String(o.loc||'Añatuya').trim(),'Santiago del Estero','Argentina'].join(', '):'';
    return '<span class="chip warn">Sin ubicación cargada</span>'+(q?` <a class="btn small" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}" target="_blank" rel="noopener">Buscar en el mapa</a>`:'');
  }
  return `<a class="btn small primary" href="${mapsNav(o)}" target="_blank" rel="noopener">Cómo llegar</a>
  <a class="btn small" href="${wazeNav(o)}" target="_blank" rel="noopener">Waze</a>
  <a class="btn small" href="${mapsView(o)}" target="_blank" rel="noopener">Ver en mapa</a>
  <button class="btn small" type="button" data-copy="${llStr(o).replace(',',', ')}" data-copy-label="Coordenadas"><span class="mono">${parseFloat(o.lat).toFixed(5)}, ${parseFloat(o.lng).toFixed(5)}</span></button>`;
}

/* ===== modal, avisos, portapapeles ===== */
let modalCtl=null;
function openModal({title,html,onMount,onClose,wide}){
  closeModal();
  const root=$('#modalRoot');
  root.innerHTML=`<div class="scrim" data-close></div><section class="sheet${wide?' wide':''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header class="sheet-head"><h2>${esc(title)}</h2><button class="btn small ghost" type="button" data-close>Cerrar</button></header><div class="sheet-body">${html}</div></section>`;
  const body=$('.sheet-body',root);
  modalCtl={onClose};
  root.onclick=e=>{if(e.target.closest('[data-close]'))closeModal();};
  if(onMount)onMount(body);
  return body;
}
function closeModal(){
  const root=$('#modalRoot');if(!root||!root.firstChild)return;
  const cb=modalCtl&&modalCtl.onClose;modalCtl=null;root.innerHTML='';
  if(cb)cb();
}
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeModal();});
function askConfirm(msg,okLabel,danger){
  return new Promise(res=>{
    let done=false;const fin=v=>{if(!done){done=true;res(v);}};
    openModal({title:'Confirmar',html:`<p>${esc(msg)}</p><div class="actions"><button class="btn ghost" type="button" data-act="no">Cancelar</button><button class="btn ${danger?'danger':'primary'}" type="button" data-act="yes">${esc(okLabel||'Confirmar')}</button></div>`,
      onMount(el){el.addEventListener('click',e=>{const b=e.target.closest('[data-act]');if(!b)return;fin(b.dataset.act==='yes');closeModal();});},
      onClose:()=>fin(false)});
  });
}
function toast(msg,kind,ms){
  const el=document.createElement('div');el.className='toast '+(kind||'');el.textContent=msg;$('#toastRoot').appendChild(el);
  const d=ms>0?ms:3200;setTimeout(()=>el.classList.add('out'),d);setTimeout(()=>el.remove(),d+500);
}
async function copyText(t,label){
  try{await navigator.clipboard.writeText(t);toast((label||'Texto')+' copiado');return;}catch(e){}
  try{const ta=document.createElement('textarea');ta.value=t;ta.style.cssText='position:fixed;opacity:0';document.body.appendChild(ta);ta.select();const ok=document.execCommand('copy');ta.remove();if(ok){toast((label||'Texto')+' copiado');return;}}catch(e){}
  toast('No se pudo copiar. Seleccioná el texto a mano.','bad');
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-copy]');if(b){e.preventDefault();copyText(b.dataset.copy,b.dataset.copyLabel);}});
function saveFile(filename,data){
  return NET.saveFile(filename,data).then(r=>{toast(NET.native?'Guardado en Descargas: '+filename:'Archivo descargado');},err=>{console.error(err);const m=String(err&&err.message||'');toast(!m?'No se pudo guardar el archivo.':/^No se pudo/.test(m)?m:'No se pudo guardar el archivo: '+m,'bad');});
}
function csvCell(v){v=v==null?'':String(v);return /[",;\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;}
const toCsv=rows=>'﻿'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n');
