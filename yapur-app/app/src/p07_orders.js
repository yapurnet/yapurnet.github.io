/* ===== órdenes de trabajo ===== */
const OR={scope:'mias',estado:'abiertas',tec:'',vista:lsGet('ordVista')==='tecnico'?'tecnico':'tipo',det:lsGet('ordDet')==='1',manual:{},exp:{},mas:{}};
/* las órdenes se separan en grupos: por tipo de trabajo (lo normal) o, para la oficina, por técnico */
const ORD_TIPOS=['instalacion','falla','reconexion','cambio_plan','retiro','visita'];
const ORD_GRP={instalacion:['Instalaciones','instalaciones','acc','instalación'],falla:['Fallas o reparaciones','fallas','warn','falla'],reconexion:['Reconexiones','reconexiones','info','reconexión'],cambio_plan:['Cambios de plan','cambios de plan','','cambio de plan'],retiro:['Retiros de equipo','retiros','','retiro'],visita:['Visitas técnicas','visitas','','visita']};
const ordAtrasada=o=>ORD_OPEN(o)&&o.estado==='pendiente'&&!!o.fecha&&o.fecha<todayStr();
/* urgentes primero, después las más atrasadas; las cerradas, de la más nueva a la más vieja */
const ordCmp=(a,b)=>{const ao=ORD_OPEN(a),bo=ORD_OPEN(b);if(ao!==bo)return ao?-1:1;
  if(ao){const ip=o=>o.estado==='en_camino'||o.estado==='en_curso';if(ip(a)!==ip(b))return ip(a)?-1:1;const u=(b.prioridad==='urgente')-(a.prioridad==='urgente');if(u)return u;return (a.fecha||'').localeCompare(b.fecha||'')||(a.creado||'').localeCompare(b.creado||'');}
  return (b.cierre||b.creado||'').localeCompare(a.cierre||a.creado||'');};
const ordIni=n=>String(n||'').trim().split(/\s+/).slice(0,2).map(w=>w.charAt(0)).join('').toUpperCase();
/* «hoy», «mañana», «hace 3 días»: lo que se lee de un vistazo en la tarjeta compacta */
function ordFechaTxt(o){
  if(!ORD_OPEN(o)){const c=String(o.cierre||'').slice(0,10);return c?dmy(c):'';}
  if(!o.fecha)return 'sin fecha';
  const [y,m,d]=o.fecha.split('-').map(Number),[y0,m0,d0]=todayStr().split('-').map(Number);
  const n=Math.round((new Date(y,m-1,d)-new Date(y0,m0-1,d0))/864e5);
  return n===0?'hoy':n===1?'mañana':n===-1?'ayer':n<0?'hace '+(-n)+' días':dateLabel(o.fecha);
}
const ORD_OPEN=o=>o.estado!=='hecha'&&o.estado!=='cancelada';
const tecById=id=>S.ajustes.tecnicos.find(t=>t.id===id);
const tecLabel=o=>{const t=tecById(o.tecnico);return t?t.nombre:(o.tecNombre||'');};
/* una instalación se puede cerrar sin cobrar, pero hay que dejar dicho por qué; la oficina la ve «sin cobrar» hasta que se registre el pago */
const SIN_COBRO={oficina:'El cliente va a pagar en la oficina',otro_dia:'El cliente va a pagar otro día',otro:'Otro motivo'};
const ordSinCobrar=o=>!!o&&o.tipo==='instalacion'&&o.estado==='hecha'&&((!!o.sinCobro&&!instCobrada(S.clientes.get(o.clientId)))||instSaldo(S.clientes.get(o.clientId))>0);
const ESTADO_ORD_CLS={pendiente:'warn',en_camino:'info',en_curso:'info',hecha:'ok',cancelada:''};
/* «Cancelada el 06/11/2026 01:52 por Laura»: cuándo y quién (las canceladas antes de esta versión no tienen el nombre) */
const cancelTxt=o=>{if(!o||o.estado!=='cancelada')return '';const c=String(o.cierre||'');return 'Cancelada'+(c?' el '+dmy(c.slice(0,10))+(c.length>10?' '+c.slice(11,16):''):'')+(o.cancelPor?' por '+o.cancelPor:'');};
/* los comentarios son para preguntar o avisar algo puntual de ESTA orden (qué materiales se usaron, cuánto cobrar, por qué se demoró…),
   sin salir de la app a un chat aparte: puede comentar la oficina/admin en cualquier orden, y el técnico asignado en la suya, esté
   abierta o ya cerrada (justo el caso de una visita ya hecha a la que después hay que preguntarle algo para poder cobrarla) */
const puedeComentarOrden=o=>can('ordenesTodas')||(can('operarOrdenes')&&!!S.tecId&&o.tecnico===S.tecId);
const comentTxt=c=>dmy(String(c.ts||'').slice(0,10))+' '+String(c.ts||'').slice(11,16);
/* saludo según la hora del celular en el momento de tocar el botón (no la fecha/hora de la orden) */
const saludoHora=()=>{const h=new Date().getHours();return h>=6&&h<13?'¡Buen día!':h>=13&&h<20?'¡Buenas tardes!':'¡Buenas noches!';};
/* quién firma el mensaje: si la orden ya tiene técnico, el asignado; si todavía está sin asignar, firma el que está por
   tomarla (el que toca el botón) */
const quienSale=o=>o.tecnico?tecLabel(o):((tecById(S.tecId)||{}).nombre||'');
/* mensaje para avisarle al cliente que el técnico ya sale para allá, firmado con su nombre. Queda siempre editable en WhatsApp
   antes de mandarlo (nunca se envía solo), así que si el cliente es un comercio el técnico lo corrige al tocar enviar */
const salidaMsg=o=>{const n=String(((S.clientes.get(o.clientId)||{}).nombre)||'').trim();return `${saludoHora()}${n?' '+n+',':''} ${n?'soy':'Soy'} el técnico ${quienSale(o)}, de YAPUR.NET. Le aviso que ya estoy saliendo hacia su domicilio. ¡Hasta ahora!`;};
async function saveOrder(o,patch){
  const obj=Object.assign(stripInternal(o),patch,{mod:Date.now()});
  await putItem('ordenes',o._doc,o.id,obj);
  /* si el que guarda es el técnico, ya se enteró de lo que acaba de pasar en esta orden: se marca visto enseguida para que el
     servicio de notificaciones no le avise después de su propio cambio como si fuera una novedad ajena */
  if(S.realRole==='tecnico'&&!S.preview)NET.api('POST','/api/ordenes/visto',{}).catch(()=>{});
}
function orderText(o,c){
  const lines=[`Orden de trabajo: ${TIPOS_ORD[o.tipo]||o.tipo}${o.prioridad==='urgente'?' (URGENTE)':''}`,`Cliente: ${c?c.nombre:'(sin cliente)'}`];
  if(c){lines.push(`Dirección: ${c.dir||''}${c.loc?', '+c.loc:''}`);if(c.ref)lines.push(`Referencia: ${c.ref}`);if(c.tel&&can('telefono'))lines.push(`Teléfono: ${c.tel}`);
    lines.push(hasGeo(c)?`Cómo llegar: ${mapsNav(c)}`:(String(c.dir||'').trim()?'Dirección en el mapa (aproximada): https://www.google.com/maps/search/?api=1&query='+encodeURIComponent([c.dir,c.loc||'Añatuya','Santiago del Estero','Argentina'].join(', ')):'Ubicación: sin coordenadas cargadas'));}
  if(o.fecha)lines.push(`Fecha: ${dmy(o.fecha)}`);if(o.notas)lines.push(`Notas: ${o.notas}`);
  return lines.join('\n');
}
function orderCard(o,plegable){
  const c=S.clientes.get(o.clientId),open=ORD_OPEN(o);
  const tec=tecLabel(o),t=tecById(o.tecnico);
  const next={pendiente:['en_camino','Salgo para allá'],en_camino:['en_curso','Llegué, empiezo'],en_curso:['hecha','Terminar']}[o.estado];
  return `<article class="card ord${o.prioridad==='urgente'&&open?' urgent':''}" data-oid="${esc(o.id)}">
    <div class="head-row"><div class="stripe"><span class="chip accent">${esc(TIPOS_ORD[o.tipo]||o.tipo)}</span><span class="chip ${ESTADO_ORD_CLS[o.estado]||''}">${esc(EST_ORD[o.estado]||o.estado)}</span>${o.prioridad==='urgente'?'<span class="chip bad">Urgente</span>':''}${ordSinCobrar(o)?'<span class="chip warn">Sin cobrar</span>':''}</div>
      <span class="small muted">${o.fecha?esc(dateLabel(o.fecha)):''}</span>${plegable?'<button class="btn small ghost" type="button" data-otoggle aria-label="Plegar la orden">Plegar ▴</button>':''}</div>
    <div><div class="t" style="font-weight:700;overflow-wrap:anywhere">${esc(c?c.nombre:'Cliente no encontrado')}</div>
      <div class="s muted" style="overflow-wrap:anywhere">${esc(c?(c.dir||'')+(c.loc?', '+c.loc:''):'')}${c&&c.ref?' · '+esc(c.ref):''}</div></div>
    ${o.notas?`<div>${esc(o.notas)}</div>`:''}${o.resultado?`<div class="notice info"><b>Resultado:</b> ${esc(o.resultado)}</div>`:''}
    ${veServicios()&&o.extrasPedidos&&o.extrasPedidos.length?`<div class="small"><b>Servicios que pidió:</b> ${esc(o.extrasPedidos.map(svcNombre).join(', '))}${o.auto&&o.auto.sinAplicar&&o.auto.sinAplicar.length?'. <b>No se agregaron al cliente</b> (ya tenía otra instalación o pagos): revisá su ficha.':''}</div>`:''}${veServicios()&&o.auto&&o.auto.alta?`<div class="small muted">${o.auto.activado?'El cliente pasó a <b>Activo</b>. ':''}Al cerrar quedó el alta el ${esc(dmy(o.auto.alta))} y se empieza a cobrar desde ${esc(monthLabel(o.auto.desde))}.</div>`:''}
    ${o.tipo==='instalacion'&&o.estado==='hecha'&&instSaldo(S.clientes.get(o.clientId))>0?`<div class="notice"><b>Instalación cobrada en parte:</b> faltan ${fmtMoney(instSaldo(S.clientes.get(o.clientId)))}.</div>${can('cobrar')?'<div class="actions start"><button class="btn small primary" type="button" data-oact="cobrar">Cobrar el saldo</button></div>':''}`:o.tipo==='instalacion'&&o.sinCobro&&o.estado==='hecha'?(ordSinCobrar(o)?`<div class="notice"><b>Instalación sin cobrar:</b> ${esc(SIN_COBRO[o.sinCobro]||o.sinCobro)}${o.sinCobroNota?' · '+esc(o.sinCobroNota):''}.</div>${can('cobrar')?'<div class="actions start"><button class="btn small primary" type="button" data-oact="cobrar">Cobrar la instalación</button></div>':''}`:'<div class="small muted">La instalación se cobró después de cerrar la orden.</div>'):''}
    <div class="between"><div class="small muted">${tec?'Asignada a <b>'+esc(tec)+'</b>':'Sin técnico asignado'}${o.estado==='cancelada'?' · '+esc(cancelTxt(o)):o.cierre?' · cerrada '+esc(o.cierre)+(o.cerroPor?' por '+esc(o.cerroPor):''):''}</div>
    ${puedeComentarOrden(o)||(o.comentarios&&o.comentarios.length)?`<button class="btn small ghost" type="button" data-oact="comentarios">Comentarios${o.comentarios&&o.comentarios.length?' ('+o.comentarios.length+')':''}</button>`:''}</div>
    ${o.estado==='cancelada'&&can('ordenesTodas')?'<div class="actions start"><button class="btn small" type="button" data-oact="reabrir">Reabrir la orden</button></div>':''}
    ${open?conexAvisoHTML(c,o):''}
    ${open&&o.tipo==='instalacion'&&c?pasosCardHTML(c,o):''}
    ${open&&GUIA_TIPOS.includes(o.tipo)&&!pasosAplican(c,o)?guiaOrdenHTML(c,o):''}
    ${open&&c?`<div class="actions start">${geoActions(c)}${hasGeo(c)||!can('ubicacion')?'':'<button class="btn small" type="button" data-oact="geo">Cargar ubicación</button>'}</div>
      ${c.tel&&can('telefono')?`<div><div class="small muted">Teléfono del cliente: <span class="mono">${esc(c.tel)}</span></div>
        <div class="actions start" style="margin-top:6px"><a class="btn small" href="tel:${esc(String(c.tel).replace(/[^\d+]/g,''))}">Llamar</a><a class="btn small" href="${waUrl(c.tel,'')}" target="_blank" rel="noopener">WhatsApp</a>${S.tecId?'':`<a class="btn small primary" target="_blank" rel="noopener" data-oact="presentar" href="${waChat(c.tel,msgPresentacion(c))}">Presentarme</a>`}${o.tipo==='visita'||o.tipo==='falla'?`<a class="btn small${S.tecId?' primary':''}" target="_blank" rel="noopener" data-oact="pedir-visita" href="${waChat(c.tel,msgVisita(c,o.tipo))}">Pedir visita</a>`:''}<button class="btn small ghost" type="button" data-copy="${esc(c.tel)}" data-copy-label="Teléfono">Copiar</button></div></div>`:''}`:''}
    ${open?`<div class="actions start">${next&&can('operarOrdenes')?`<button class="btn primary" type="button" data-oact="next">${next[1]}</button>`:''}${next&&o.estado!=='en_curso'&&can('operarOrdenes')?'<button class="btn small" type="button" data-oact="fin">Ya la terminé</button>':''}${c&&c.tel&&can('telefono')&&can('operarOrdenes')&&!!S.tecId&&(o.tecnico===S.tecId||!o.tecnico)?`<a class="btn primary" target="_blank" rel="noopener" data-oact="avisar" href="${waUrl(c.tel,salidaMsg(o))}">Avisar que salgo</a>`:''}
      ${!o.tecnico&&S.tecId&&!can('ordenesTodas')&&can('operarOrdenes')?'<button class="btn" type="button" data-oact="take">Tomar esta orden</button>':''}
      ${c&&(can('editarClientes')||can('ubicacion'))?`<button class="btn small" type="button" data-oact="cliente">${puedeCompletar(c)?'Cargar datos del abonado':'Datos del abonado'}</button>`:''}
      ${can('crearOrdenes')?'<button class="btn small" type="button" data-oact="edit">Editar orden</button>':''}
      ${(can('ordenesTodas')||(can('operarOrdenes')&&o.tecnico===S.tecId))&&o.estado!=='pendiente'?'<button class="btn small" type="button" data-oact="volver">Volver a pendiente</button>':''}
      ${can('ordenesTodas')?`<a class="btn small" target="_blank" rel="noopener" href="${waUrl(t?t.tel:'',orderText(o,c))}">Enviar por WhatsApp</a><button class="btn small danger" type="button" data-oact="cancel">Cancelar orden</button>`:''}</div>`:''}
  </article>`;
}
/* la orden en la lista: compacta (una línea con lo esencial) o completa; la que se está haciendo (en camino / en curso) viene abierta */
const ordAbierta=o=>o.id in OR.exp?OR.exp[o.id]:(!can('ordenesTodas')&&(o.estado==='en_camino'||o.estado==='en_curso'));
function orderItem(o,porTec){
  const exp=OR.det||ordAbierta(o);
  if(exp)return orderCard(o,!OR.det);
  const c=S.clientes.get(o.clientId),open=ORD_OPEN(o),tec=tecLabel(o),urg=open&&o.prioridad==='urgente',late=ordAtrasada(o);
  const chips=(urg?'<span class="chip bad">Urgente</span>':'')+(o.estado==='cancelada'?'<span class="chip">Cancelada</span>':o.estado==='hecha'?'<span class="chip ok">Hecha</span>':(o.estado==='en_camino'||o.estado==='en_curso')?`<span class="chip info">${esc(EST_ORD[o.estado])}</span>`:'')+(ordSinCobrar(o)?'<span class="chip warn">Sin cobrar</span>':'')+(porTec?`<span class="chip accent">${esc(TIPOS_ORD[o.tipo]||o.tipo)}</span>`:'');
  return `<article class="card ord ocomp${urg?' urgent':''}" data-oid="${esc(o.id)}"><button type="button" class="ores" data-otoggle aria-expanded="false" aria-label="Abrir la orden de ${esc(c?c.nombre:'cliente')}">
    <span class="bar${urg?' bad':''}"></span>
    <span class="body"><span class="nm">${esc(c?c.nombre:'Cliente no encontrado')}</span><span class="ad">${esc(c?(c.dir||'')+(c.loc?', '+c.loc:''):'')}</span></span>
    <span class="rt">${chips}<span class="fh${late?' late':''}">${esc(ordFechaTxt(o))}</span>${porTec?'':`<span class="oq${tec?'':' none'}" title="${esc(tec||'Sin técnico asignado')}">${tec?esc(ordIni(tec)):'–'}</span>`}</span></button></article>`;
}
/* los grupos de la lista: [{key,label,cls,sub,rows,alerta}] */
function ordGrupos(rows,porTec){
  const hoy=todayStr(),m=new Map();
  const add=(key,label,cls,o,orden)=>{if(!m.has(key))m.set(key,{key,label,cls,rows:[],orden});m.get(key).rows.push(o);};
  for(const o of rows){
    if(porTec){const id=o.tecnico||'',lb=id?(tecLabel(o)||'Técnico'):'Sin asignar';add('u:'+id,lb,id?(id===S.tecId?'acc':''):'bad',o,id?'1'+lb.toLowerCase():'0');}
    else{const t=ORD_GRP[o.tipo]?o.tipo:'otro',g=ORD_GRP[t]||['Otras órdenes','otras','',''];add('t:'+t,g[0],g[2],o,String(ORD_TIPOS.indexOf(t)<0?9:ORD_TIPOS.indexOf(t)));}
  }
  const gs=[...m.values()].sort((a,b)=>a.orden.localeCompare(b.orden));
  const plural=(n,u,p)=>n+' '+(n===1?u:p);
  for(const g of gs){
    const ab=g.rows.filter(ORD_OPEN),urg=ab.filter(o=>o.prioridad==='urgente').length,late=ab.filter(ordAtrasada).length,hy=ab.filter(o=>o.fecha===hoy).length;
    g.alerta=urg>0||ab.some(o=>o.estado==='en_camino'||o.estado==='en_curso')||(porTec&&g.key==='u:');
    const sub=[];
    if(porTec){
      const por={};for(const o of g.rows){const k=ORD_GRP[o.tipo]?o.tipo:'';por[k]=(por[k]||0)+1;}
      const t=Object.entries(por).sort((a,b)=>b[1]-a[1]).slice(0,2).map(([k,n])=>[n===1?(ORD_GRP[k]||['','','','otra'])[3]:(ORD_GRP[k]||['','otras'])[1],n]);
      if(g.key==='u:')sub.push('sin dueño todavía');else sub.push(t.map(([k,n])=>n+' '+k).join(' · '));
    }else{
      if(urg)sub.push(plural(urg,'urgente','urgentes'));
      if(late)sub.push(plural(late,'atrasada','atrasadas'));
      if(hy)sub.push(hy+' hoy');
    }
    g.sub=sub.join(' · ');
  }
  return gs;
}
function ordGrupoHTML(g,idx,total,porTec){
  const open=g.key in OR.manual?OR.manual[g.key]:(total<=12||idx<2||g.alerta);
  const lim=OR.mas[g.key]||total<=12?1e9:6,shown=g.rows.slice(0,lim);
  return `<section class="og" data-gk="${esc(g.key)}"><button type="button" class="ogh${g.cls?' '+g.cls:''}" data-grp="${esc(g.key)}" aria-expanded="${open}"><span class="ocv" aria-hidden="true">${open?'▾':'▸'}</span><span class="ogt">${esc(g.label)}</span><span class="on">${g.rows.length}</span>${g.sub?`<span class="osub">${esc(g.sub)}</span>`:''}</button>`
    +(open?`<div class="ogb">${shown.map(o=>orderItem(o,porTec)).join('')}${g.rows.length>shown.length?`<button type="button" class="btn small ghost" data-gmas="${esc(g.key)}">${g.rows.length-shown.length===1?'Ver la que falta':'Ver las '+(g.rows.length-shown.length)+' que faltan'}</button>`:''}</div>`:'')+'</section>';
}
/* ===== instalación en otra dirección de alguien que ya es cliente =====
   Un cliente que ya tiene su conexión y pide otra en una dirección distinta NO se instala sobre su ficha: se pisarían la ubicación, la caja, la ONU y la IP de la que ya anda.
   Se arma otra ficha «por instalar» con su propia dirección, dentro de su misma cuenta unificada (un solo recibo), y la orden se pasa a esa ficha.
   Quien no puede editar clientes (el técnico que da de alta en la calle) la deja sin cuenta, con una nota para que la oficina la junte. */
const conexPuede=()=>can('editarClientes')||(can('altaCampo')&&can('ubicacion'));
const conexAplica=(c,tipo,old)=>!!c&&tipo==='instalacion'&&(c.estado==='activo'||c.estado==='suspendido')&&(!old||old.estado==='pendiente')&&conexPuede();
const dirDe=c=>[c&&c.dir,c&&c.loc].filter(Boolean).join(', ')||'sin dirección';
async function conexCrearFicha(c,dir,loc,ref){
  const nid=newId(),head=cuentaHead(c)||c,rec={creado:Date.now(),mod:Date.now(),estado:'pendiente',nombre:c.nombre,dir,loc:loc||''};
  for(const k of ['dni','tel','tel2','tec'])if(c[k])rec[k]=c[k];
  if(ref)rec.ref=ref;
  if(can('editarClientes')){rec.cuenta=head.id;rec.ciclo=cicloOf(head);}
  else rec.notas='Otra conexión de «'+c.nombre+'» (ya tiene una en '+dirDe(c)+'): la oficina la junta con su cuenta.';
  await putItem('clientes',clientShard(nid),nid,rec);
  for(let i=0;i<40&&!S.clientes.has(nid);i++)await new Promise(r=>setTimeout(r,100));   /* la ficha llega por la sincronización: esperar a que figure */
  return S.clientes.has(nid)?nid:null;
}
/* en la orden de una instalación nueva: el técnico se entera de que no es la conexión que ya anda sino otra del mismo cliente */
function conexAvisoHTML(c,o){
  if(!c||o.tipo!=='instalacion'||c.estado!=='pendiente')return '';
  const otras=cuentaMiembros(c).filter(x=>x.id!==c.id&&x.estado!=='pendiente'&&x.estado!=='baja');
  if(!otras.length)return '';
  return `<div class="notice info" data-conex><b>Es una conexión nueva de ${esc(c.nombre)}.</b> Ya tiene ${otras.length===1?'otra':'otras'} en ${otras.map(x=>esc(dirDe(x))).join(' y ')}. Esta se instala aparte: su ubicación, su caja y su ONU se cargan en esta ficha, no en ${otras.length===1?'la otra':'las otras'}. Van en la misma cuenta (un solo recibo).</div>`;
}
function openOrderForm({id,clientId}){
  if(!can('crearOrdenes'))return toast('Tu perfil no puede crear órdenes','bad');
  const old=id?S.ordenes.get(id):null;
  const o=old||{tipo:'visita',prioridad:'normal',fecha:todayStr(),tecnico:can('ordenesTodas')?'':S.tecId};
  let cid=old?old.clientId:clientId;
  const html=`<form class="form" id="oform" novalidate>
    <div id="of-client"></div>
    <div class="grid2">${F('Tipo de trabajo','of-tipo',`<select id="of-tipo">${Object.entries(TIPOS_ORD).map(([k,v])=>opt(k,v,k===o.tipo)).join('')}</select>`)}
    ${F('Técnico','of-tec',`<select id="of-tec"><option value="">Sin asignar</option>${S.ajustes.tecnicos.filter(t=>can('ordenesTodas')||t.id===S.tecId||t.id===o.tecnico).map(t=>opt(t.id,t.nombre,t.id===o.tecnico)).join('')}</select>`)}</div>
    <div class="grid2">${F('Fecha','of-fecha',`<input id="of-fecha" type="date" value="${esc(o.fecha||'')}">`)}
    ${F('Prioridad','of-prio',`<select id="of-prio">${opt('normal','Normal',o.prioridad!=='urgente')}${opt('urgente','Urgente',o.prioridad==='urgente')}</select>`)}</div>
    <div id="of-conex"></div>
    ${F('Qué hay que hacer','of-notas',`<textarea id="of-notas" placeholder="Sin internet desde ayer, revisar ONU y conector…">${esc(o.notas||'')}</textarea>`)}
    ${old&&ORD_OPEN(old)&&can('operarOrdenes')?'<div class="actions start"><button class="btn" type="button" id="of-fin">Ir a terminar la orden (qué se hizo, caja, cobro)</button></div>':''}
    <div class="actions"><button class="btn ghost" type="button" data-close>Cancelar</button><button class="btn primary" type="submit">${old?'Guardar cambios':'Crear orden'}</button></div></form>`;
  openModal({title:old?'Editar orden':'Nueva orden de trabajo',html,onMount(el){
    const box=$('#of-client',el);
    let cargarPersona=null;   /* carga a la persona nueva que se está escribiendo (la usa su botón y también «Crear orden», para no perder lo escrito) */
    let drawClient=()=>{
      const c=cid?S.clientes.get(cid):null;
      cargarPersona=null;
      if(c){
        box.innerHTML=`<div class="geo"><div class="head-row"><div><div style="font-weight:700">${esc(c.nombre)}</div><div class="small muted">${esc(c.dir||'')}${c.loc?', '+esc(c.loc):''}</div></div>${old?'':'<button class="btn small ghost" type="button" id="of-chg">Cambiar</button>'}</div>
          ${hasGeo(c)?'<span class="chip ok">Con ubicación para llegar</span>':'<span class="chip warn">Sin ubicación: cargala desde la ficha del cliente</span>'}</div>`;
        const ch=$('#of-chg',box);if(ch)ch.addEventListener('click',()=>{cid=null;drawClient();});
      }else{
        box.innerHTML='<div class="field"><label>Cliente *</label><div id="of-pick"></div></div>';
        const pk=mountClientPicker($('#of-pick',box),{onPick:c=>{cid=c.id;drawClient();}});pk.focus();
        /* persona que todavía no es cliente: se carga acá mismo (queda «pendiente», sin cobro) y la orden sigue sin salir de este formulario */
        if(!old&&(can('editarClientes')||can('altaCampo'))){
          const nb=document.createElement('div');
          nb.innerHTML=`<button class="btn small" type="button" id="of-nw">No es cliente: cargar persona nueva</button><div id="of-nwf" hidden class="geo" style="margin-top:8px">
            ${F('Nombre y apellido *','of-nw-n','<input id="of-nw-n" autocomplete="off">')}${F('Teléfono *','of-nw-t','<input id="of-nw-t" inputmode="tel">')}${F('Dirección (calle y número) *','of-nw-d','<input id="of-nw-d" autocomplete="off">')}
            <div class="actions start"><button class="btn primary small" type="button" id="of-nw-ok">Cargar y seguir con la orden</button></div><p class="small muted">Queda como cliente pendiente (no se le cobra) hasta que se termine la instalación.</p></div>`;
          box.appendChild(nb);
          $('#of-nw',nb).addEventListener('click',()=>{$('#of-nwf',nb).hidden=false;$('#of-nw-n',nb).focus();});
          let cargando=false;
          cargarPersona=async()=>{
            if(cargando)return false;
            const nombre=$('#of-nw-n',nb).value.trim(),tel=$('#of-nw-t',nb).value.trim(),dir=$('#of-nw-d',nb).value.trim();
            if(!nombre||!tel||!dir){toast('Completá nombre, teléfono y dirección de la persona nueva','bad');return false;}
            cargando=true;
            try{
              const nid=newId();
              await putItem('clientes',clientShard(nid),nid,{creado:Date.now(),mod:Date.now(),estado:'pendiente',nombre,tel,dir});
              for(let i=0;i<40&&!S.clientes.has(nid);i++)await new Promise(r=>setTimeout(r,100));   /* el cliente llega por la sincronización: esperar a que figure */
              if(!S.clientes.has(nid)){toast('Se guardó, pero tarda en aparecer: buscalo por su nombre','warn');return false;}
              cid=nid;const t=$('#of-tipo',el);if(t)t.value='instalacion';drawClient();return true;
            }catch(err){dbError(err);return false;}
            finally{cargando=false;}
          };
          $('#of-nw-ok',nb).addEventListener('click',()=>{cargarPersona();});
        }
      }
    };
    /* instalación en otra dirección de un cliente que ya tiene conexión: viene marcada, y pide la dirección nueva */
    const cx=$('#of-conex',el);let cxKey='',cxNid=null;
    const cxOn=()=>!!$('#of-nc',el)&&$('#of-nc',el).checked;
    const conexSync=()=>{
      const c=cid?S.clientes.get(cid):null,aplica=conexAplica(c,$('#of-tipo',el).value,old),key=aplica?cid:'';
      if(key===cxKey)return;
      cxKey=key;cx.innerHTML='';if(!aplica)return;
      cx.innerHTML=`<div class="fgroup"><div class="legend">¿Es una conexión nueva?</div>
        <label class="per"><input id="of-nc" type="checkbox" checked><span class="grow"><b>Sí: la instalan en otra dirección</b><br><span class="small muted">${esc(c.nombre)} ya tiene su conexión en ${esc(dirDe(c))}. Esta queda como otra ficha, con su propia ubicación y su propio plan, dentro de su misma cuenta (un solo recibo). Lo que ya tiene no se toca.</span></span></label>
        <div id="of-nc-box">${F('Calle y número de la conexión nueva *','of-nc-dir','<input id="of-nc-dir" autocomplete="off" maxlength="120">')}
          <div class="grid2">${F('Barrio o localidad','of-nc-loc',`<input id="of-nc-loc" autocomplete="off" maxlength="80" value="${esc(c.loc||'')}">`)}${F('Referencia','of-nc-ref','<input id="of-nc-ref" autocomplete="off" maxlength="120">')}</div></div>
        <div class="hint" id="of-nc-h">Si en realidad se lleva el servicio a otra casa (mudanza), sacá la marca y se usa la misma ficha.</div></div>`;
      $('#of-nc',cx).addEventListener('change',()=>{$('#of-nc-box',cx).hidden=!cxOn();});
    };
    $('#of-tipo',el).addEventListener('change',conexSync);
    const drawClient0=drawClient;
    drawClient=()=>{drawClient0();conexSync();};
    drawClient();
    const fin=$('#of-fin',el);if(fin)fin.addEventListener('click',()=>openFinishOrder(old));
    $('#oform',el).addEventListener('submit',async e=>{
      e.preventDefault();
      if(!cid){
        /* escribió los datos de la persona nueva y tocó «Crear orden» sin tocar «Cargar y seguir»: se la carga y la orden sigue sola */
        const nf=$('#of-nwf',el);
        if(cargarPersona&&nf&&!nf.hidden){if(!await cargarPersona())return;}
        else return toast('Elegí el cliente, o tocá «No es cliente: cargar persona nueva»','bad');
      }
      const tid=$('#of-tec',el).value,t=tecById(tid);
      let cidFin=cid;
      if(cxKey&&cxOn()){
        const dir=$('#of-nc-dir',el).value.trim();
        if(!dir)return toast('Escribí la calle y número de la conexión nueva','bad');
        if(!cxNid||!S.clientes.has(cxNid)){
          try{cxNid=await conexCrearFicha(S.clientes.get(cid),dir,$('#of-nc-loc',el).value.trim(),$('#of-nc-ref',el).value.trim());}catch(err){return dbError(err);}
          if(!cxNid)return toast('Se guardó, pero tarda en aparecer: buscala por su nombre','warn');
        }
        cidFin=cxNid;
      }
      const patch={clientId:cidFin,tipo:$('#of-tipo',el).value,tecnico:tid||null,tecNombre:t?t.nombre:null,fecha:$('#of-fecha',el).value||todayStr(),prioridad:$('#of-prio',el).value,notas:$('#of-notas',el).value.trim()};
      try{
        if(old)await saveOrder(old,patch);
        else{const nid=newId(),cre=todayStr();await putItem('ordenes',orderShard(cre.slice(0,7)),nid,Object.assign({estado:'pendiente',creado:cre,mod:Date.now()},patch));}
        toast(old?'Orden actualizada':'Orden creada');closeModal();
      }catch(err){dbError(err);}
    });
  }});
}
/* cobro que se hace en el mismo momento en que se termina el trabajo (instalación, reclamo). Una reconexión solo se cobra si el cliente tiene deuda y la cobra la oficina: el técnico nunca */
const CONC_ORD={instalacion:'instalacion',falla:'reclamo',visita:'reclamo',reconexion:'reconexion'};
const puedeCobrarOrden=(c,o)=>!!c&&!!o&&(o.tipo==='reconexion'?can('cobrar')&&conDeuda(c):(can('cobrar')||can('cobrarCampo')));
/* a quien todavía no pagó la instalación no se le puede cerrar la orden de instalación sin cobrar y sin decir por qué */
const exigeMotivo=(o,c)=>o.tipo==='instalacion'&&!instCobrada(c);
/* servicios adicionales (Multimedia…) que el cliente contrata al instalarse: se cobran desde el primer día, junto con la instalación, en el mismo recibo.
   El técnico los anota acá (no ve lo que el cliente ya tenga) y el servidor los suma a la ficha del abonado nuevo. */
const svcPrecio=s=>Number(histPrice(s,curMonth()))||0;
const svcDisponibles=()=>serviciosList().filter(s=>s&&s.id&&s.activo!==false&&svcPrecio(s)>0);
const svcNombre=id=>{const s=serviciosList().find(x=>x.id===id);return s?s.nombre:id;};
function svcOrdenHTML(o){
  const l=o.tipo==='instalacion'?svcDisponibles():[];
  if(!l.length)return '';
  return `<div class="fgroup" id="ff-svc-box"><div class="legend">Servicios adicionales que contrata</div>
    ${l.map(s=>`<label class="per"><input type="checkbox" data-svc="${esc(s.id)}"><span class="grow">${esc(s.nombre)}<br><span class="small muted">${fmtMoney(svcPrecio(s))} · se cobra desde el primer día</span></span></label>`).join('')}
    <div class="hint" id="ff-svc-tot"></div></div>`;
}
function cobroOrdenHTML(o,c){
  const lista=conceptosCobro(c,soloCampo());
  let con0=CONC_ORD[o.tipo]||'otro';
  if(con0==='instalacion'&&instCobrada(c))con0='reinstalacion';   /* una nueva instalación a quien ya la pagó es una mudanza */
  if(!lista.includes(con0))con0=lista.includes('otro')?'otro':lista[0];
  return `<div class="fgroup"><div class="legend">Cobro del trabajo</div>
    <label class="per"><input id="ff-cobro" type="checkbox"><span class="grow">Cobré este trabajo<br><span class="small muted">Queda a tu nombre y suma a la caja del día.</span></span></label>
    <div id="ff-cobro-box" hidden>
      <div class="grid2">${F('Concepto','ff-con',`<select id="ff-con">${Object.entries(CONCEPTOS).filter(([k])=>lista.includes(k)).map(([k,v])=>opt(k,v,k===con0)).join('')}</select>`)}
      ${F('Medio de pago','ff-met',`<select id="ff-met">${Object.entries(METODOS).map(([k,v])=>opt(k,v,k==='efectivo')).join('')}</select>`)}</div>
      ${F('Monto cobrado','ff-monto',`<input id="ff-monto" type="text" inputmode="decimal" autocomplete="off"${precioFijo(con0)?` value="${precioFijo(con0)}"${soloCampo()?' readonly':''}`:''}>`,'')}
      <div class="hint" id="ff-fijo">${precioFijo(con0)&&soloCampo()?'Precio fijo: '+fmtMoney(precioFijo(con0))+'. Lo define el administrador.':''}</div>
      <label class="per" id="ff-parc-box"${precioFijo(con0)?'':' hidden'}><input id="ff-parc" type="checkbox"><span class="grow">El cliente pagó solo una parte<br><span class="small muted">Cargá lo que te dio: el resto queda anotado como saldo para que la oficina lo cobre.</span></span></label>
      ${soloCampo()?compHTML('ff'):''}
      ${dividirHTML('ff')}
    </div>
    ${exigeMotivo(o,c)?`<div id="ff-nocobro"><div class="notice">Si no cobraste la instalación, dejá anotado por qué: la oficina la ve como «sin cobrar» hasta que se registre el pago.</div>
      ${F('¿Por qué no cobraste?','ff-motivo',`<select id="ff-motivo"><option value="">Elegí el motivo…</option>${Object.entries(SIN_COBRO).map(([k,v])=>opt(k,v,false)).join('')}</select>`)}
      <div id="ff-motivo-nota-box" hidden>${F('Contá qué pasó','ff-motivo-nota','<textarea id="ff-motivo-nota" maxlength="200" placeholder="Por ejemplo: no estaba el dueño, va a pagar con el cheque…"></textarea>')}</div></div>`:''}</div>`;
}
/* el técnico no puede dar por hecha una instalación a medias: se le dice qué falta y se lo lleva a completarlo (el paso a paso si falta la caja, el puerto, el PON o la serie de la ONU; la guía de la ficha si faltan datos del cliente) */
function ordFaltaModal(c,o,falta){
  const may=t=>t.charAt(0).toUpperCase()+t.slice(1);
  openModal({title:'Todavía no se puede terminar',html:`<div class="stack"><div class="notice warn" data-falta><div><b>Para terminar la instalación de ${esc(c.nombre||'este cliente')} falta:</b></div><ul style="margin:6px 0 0 18px">${falta.map(x=>`<li>${esc(may(x))}</li>`).join('')}</ul></div>
    <div class="hint">Sin estos datos la oficina no puede activar el servicio ni cobrarlo.</div>
    <div class="actions"><button class="btn ghost" type="button" data-close>Cerrar</button><button class="btn primary" type="button" id="of-falta-go">Completar ahora</button></div></div>`,
    onMount(el){$('#of-falta-go',el).addEventListener('click',()=>{closeModal();if(pasosAplican(c,o)&&falta.some(x=>/caja|puerto|PON|serie de la ONU/.test(x)))abrirPasos(o.id);else{GUIA_FORZAR=c.id;openClientForm(c.id);guiaMostrar();}});}});
}
function openFinishOrder(o){
  const c=S.clientes.get(o.clientId);
  const falta=ordInstFalta(c,o);
  if(falta.length)return ordFaltaModal(c,o,falta);
  /* activar / reactivar / dar de baja cambia la facturación: solo se ofrece a quien puede editar clientes (al técnico le fallaba y se perdía hasta la ubicación) */
  const sug=c&&can('editarClientes')&&((o.tipo==='instalacion'&&c.estado==='pendiente')?['activo','Dejar al cliente como activo y empezar a cobrarle este mes']:(o.tipo==='reconexion'&&c.estado==='suspendido')?['activo','Reactivar al cliente (levantar la suspensión)']:(o.tipo==='retiro'&&c.estado!=='baja')?['baja','Dar de baja al cliente (y dar por retirados los equipos)']:(o.tipo==='retiro'&&bajaPend(c))?['baja','Confirmar que se retiraron los equipos del cliente']:null);
  const html=`<form class="form" id="fform" novalidate>${F('Qué se hizo','ff-res','<textarea id="ff-res" placeholder="Se instaló ONU, señal -19 dBm, cliente conforme."></textarea>')}
    ${c&&!hasGeo(c)?`<div class="notice">Este cliente no tiene ubicación. Si estás en el domicilio, cargala ahora.</div>${geoFieldHTML(c)}`:''}
    ${c&&o.tipo==='instalacion'&&can('red')&&c.tec!=='wireless'?`<div class="fgroup"><div class="legend">Caja NAP de la que sale</div>${napFieldHTML(c)}</div>`:''}
    ${c&&o.tipo==='instalacion'&&(puedePlan(c)||can('ubicacion'))?`<div class="fgroup"><div class="legend">Servicio del abonado</div>${puedePlan(c)?planPedidoHTML(c,'ff'):''}${can('ubicacion')?nodoFieldHTML(c,'ff'):''}</div>`:''}
    ${guiaPideIpAlTerminar(c,o)?guiaIpFinHTML():''}
    ${potPideAlTerminar(c,o)?potFinHTML(c):''}
    ${c?svcOrdenHTML(o):''}
    ${puedeCobrarOrden(c,o)?cobroOrdenHTML(o,c):(!can('cobrar')&&!can('cobrarCampo')&&['instalacion','falla','visita'].includes(o.tipo)?'<div class="notice info">Tu perfil no registra cobros: si cobraste este trabajo, avisale a la oficina cuánto para que lo cargue.</div>':'')}
    ${sug?`<label class="per"><input id="ff-est" type="checkbox" checked><span class="grow">${sug[1]}</span></label>`:''}
    <div class="actions"><button class="btn ghost" type="button" data-close>Cancelar</button><button class="btn primary" type="submit">Marcar como hecha</button></div></form>`;
  openModal({title:'Terminar orden',html,onMount(el){
    const read=c&&!hasGeo(c)?bindGeoField(el):null;
    const readNap=c&&o.tipo==='instalacion'&&can('red')&&c.tec!=='wireless'?bindNapField(el,c.id):null;
    bindNodoField(el,'ff');
    if(c)guiaIpFin(el,c);
    const readPot=c&&potPideAlTerminar(c,o)?potFinBind(el,c):null;
    const ckc=$('#ff-cobro',el);
    let dv=null;   /* el reparto en 2 medios: si está activo, el medio que cuenta para el comprobante es el del reparto */
    const comp=ckc&&soloCampo()?mountComp(el,'ff',()=>(dv&&dv.metodo())||$('#ff-met',el).value):null;
    if(comp){$('#ff-met',el).addEventListener('change',comp.sync);comp.sync();}
    if(ckc)dv=mountDividir(el,'ff',{ocultar:()=>[$('#ff-met',el).closest('.field'),$('#ff-monto',el).closest('.field')],total:()=>soloCampo()?precioFijo($('#ff-con',el).value):null,onChange:()=>{if(comp)comp.sync();}});
    const noc=$('#ff-nocobro',el),mot=$('#ff-motivo',el);
    if(ckc)ckc.addEventListener('change',()=>{$('#ff-cobro-box',el).hidden=!ckc.checked;if(noc)noc.hidden=ckc.checked;if(ckc.checked)$('#ff-monto',el).focus();});
    if(mot)mot.addEventListener('change',()=>{$('#ff-motivo-nota-box',el).hidden=mot.value!=='otro';if(mot.value==='otro')$('#ff-motivo-nota',el).focus();});
    /* al cambiar el concepto: instalación y reinstalación llevan su precio fijo (el técnico no lo puede cambiar) */
    const selCon=$('#ff-con',el);
    if(selCon)selCon.addEventListener('change',()=>{
      const m=$('#ff-monto',el),pf=precioFijo(selCon.value),campo=soloCampo();
      if(pf){m.value=pf;m.readOnly=campo;}else{if(m.readOnly)m.value='';m.readOnly=false;}
      $('#ff-fijo',el).textContent=pf&&campo?'Precio fijo: '+fmtMoney(pf)+'. Lo define el administrador.':'';
      if(dv)dv.reiniciar();
      parcSync();
    });
    /* cobro parcial de instalación / reinstalación: el monto se escribe a mano (menor al precio fijo) y el resto queda como saldo */
    const parc=$('#ff-parc',el),parcBox=$('#ff-parc-box',el);
    const parcTxt=()=>{const pf=selCon?precioFijo(selCon.value):null,r=num($('#ff-monto',el).value)||0;if(pf)$('#ff-fijo',el).textContent=r>0&&r<pf?`Precio de lista: ${fmtMoney(pf)}. Queda un saldo de ${fmtMoney(pf-r)}.`:`Precio de lista: ${fmtMoney(pf)}. Cargá lo que pagó (menos que eso).`;};
    function parcSync(){
      const pf=selCon?precioFijo(selCon.value):null,m=$('#ff-monto',el);
      if(!parc||!m)return;
      parcBox.hidden=!pf;if(!pf)parc.checked=false;
      if(parc.checked){m.readOnly=false;m.value='';parcTxt();if(dv)dv.habilitar(false);}
      else{if(pf){m.value=pf;m.readOnly=soloCampo();}$('#ff-fijo',el).textContent=pf&&soloCampo()?'Precio fijo: '+fmtMoney(pf)+'. Lo define el administrador.':'';if(dv)dv.habilitar(true);}
    }
    if(parc){parc.addEventListener('change',()=>{parcSync();if(parc.checked)$('#ff-monto',el).focus();});$('#ff-monto',el).addEventListener('input',()=>{if(parc.checked)parcTxt();});}
    /* servicios adicionales: cuánto se cobra hoy; con servicios el cobro va en un solo medio (el recibo lleva la instalación y cada servicio) */
    const svcSel=()=>[...el.querySelectorAll('input[data-svc]:checked')].map(i=>i.dataset.svc);
    const svcMonto=ids=>ids.reduce((t,id)=>{const sv=serviciosList().find(x=>x.id===id);return t+(sv?svcPrecio(sv):0);},0);
    const svcConInst=()=>!!ckc&&ckc.checked&&(selCon?selCon.value:'')==='instalacion';
    const svcSync=()=>{
      const ids=svcSel(),box=$('#ff-svc-tot',el);if(!box)return;
      const pf=selCon?precioFijo(selCon.value)||0:0,conCobro=svcConInst();
      box.textContent=!ids.length?'':conCobro?`Cobrás hoy: instalación ${fmtMoney(pf)} + servicios ${fmtMoney(svcMonto(ids))} = ${fmtMoney(pf+svcMonto(ids))}. Sale en un solo recibo y en un solo medio de pago.`:ckc&&ckc.checked?'Los servicios se cobran junto con la instalación.':'Quedan anotados: el primer mes del servicio lo cobra la oficina.';
      if(dv)dv.habilitar(!(ids.length&&conCobro)&&!(parc&&parc.checked));
    };
    el.querySelectorAll('input[data-svc]').forEach(i=>i.addEventListener('change',svcSync));
    if(ckc)ckc.addEventListener('change',svcSync);
    if(selCon)selCon.addEventListener('change',svcSync);
    if(parc)parc.addEventListener('change',svcSync);
    $('#fform',el).addEventListener('submit',async e=>{
      e.preventDefault();
      const g=read?read():{empty:true};if(g.invalid)return toast('Revisá las coordenadas','bad');
      const nf=readNap?readNap():null;if(nf&&nf.bad)return toast(nf.bad,'bad');
      if(nf&&o.tipo==='instalacion'&&!can('editarClientes')&&c.tec==='fibra'){if(!nf.nap)return toast('Falta designar la caja NAP','bad');if(!nf.puerto)return toast('Falta el puerto de la caja','bad');}   /* el formulario no deja borrar lo que ya se pidió */
      const pot=readPot?readPot():null;if(pot&&pot.bad)return toast(pot.bad,'bad');
      const ipTxt=($('#ff-ip',el)||{value:''}).value.trim(),ipNueva=ipUnica(ipTxt);
      if(o.tipo==='instalacion'&&c&&!can('editarClientes')){   /* lo que el formulario mismo pide y el técnico no puede dejar vacío */
        const nd=$('#ff-nodo',el),nodoFin=nd?nd.value.trim():String(c.nodo||'').trim();
        if(!nodoFin)return toast(c.tec==='wireless'?'Elegí el nodo al que apunta la antena':'Elegí el PON del cliente','bad');
        if(c.tec==='wireless'&&!ipTxt&&!ipsDe(c).length)return toast('Cargá la IP de la antena','bad');
      }
      if(ipTxt&&!ipNueva)return toast('La IP no es válida: revisala o dejala vacía','bad');
      if(ipNueva){const oc=ipOcupada(ipNueva,c.id);if(oc)return toast('La IP '+oc.ip+' ya la tiene '+ipDeQuien(oc)+'. Una IP no puede estar en dos clientes: revisala.','bad');}
      const cobra=ckc&&ckc.checked,esParc=!!(cobra&&parc&&parc.checked&&precioFijo($('#ff-con',el).value)),rp=cobra&&!esParc&&dv&&dv.activo()?dv.leer():null;   /* rp: cobro repartido entre 2 medios */
      if(rp&&rp.error)return toast(rp.error,'bad');
      const fijoC=cobra&&!esParc&&soloCampo()?precioFijo($('#ff-con',el).value):null,monto=cobra?(rp?rp.total:fijoC||num($('#ff-monto',el).value)):0;
      const listaP=esParc?precioFijo($('#ff-con',el).value):0;
      if(esParc&&(!monto||monto<=0||monto>=listaP))return toast(monto>=listaP?'Si pagó todo, destildá «pagó solo una parte»':'Ingresá cuánto pagó el cliente','bad');
      if(cobra&&(!monto||monto<=0))return toast('Ingresá el monto que cobraste','bad');
      const sinFoto=cobra&&comp?comp.falta():'';if(sinFoto)return toast(sinFoto,'bad');   /* antes de cerrar la orden: si falta la foto no se cierra nada */
      /* una instalación que se cierra sin cobrar lleva el motivo (y, si es «otro», qué pasó) */
      const motivo=!cobra&&mot?mot.value:'',notaMot=motivo?$('#ff-motivo-nota',el).value.trim().slice(0,200):'';
      if(!cobra&&mot){if(!motivo)return toast('Si no cobraste la instalación, elegí el motivo','bad');if(motivo==='otro'&&!notaMot)return toast('Contá qué pasó para no cobrar la instalación','bad');}
      const svcIds=svcSel(),svcLineas=svcConInst()&&!rp?svcIds.map(id=>{const sv=serviciosList().find(x=>x.id===id);return {concepto:'otro',monto:svcPrecio(sv),nota:sv.nombre+' (primer mes)',svc:id};}):[];
      try{
        const quien=!o.tecnico&&S.tecId?{tecnico:S.tecId,tecNombre:(tecById(S.tecId)||{}).nombre||null}:{};   /* si se cierra sin haber «salido para allá», queda a nombre de quien la cierra */
        const cp={};
        if(!g.empty&&c)Object.assign(cp,{lat:g.lat,lng:g.lng});
        if(nf&&c&&(nf.nap!==(c.nap||null)||nf.puerto!==(c.napPuerto||null)))Object.assign(cp,{nap:nf.nap,napPuerto:nf.puerto});
        const plIn=$('#ff-plan',el),ndIn=$('#ff-nodo',el);
        if(c&&plIn&&puedePlan(c)&&(plIn.value||null)!==(c.planId||null))cp.planId=plIn.value||null;   /* el plan que eligió el cliente */
        if(c&&ndIn&&ndIn.value.trim()!==String(c.nodo||'').trim())cp.nodo=ndIn.value.trim();
        if(c&&ipNueva)cp.ip=ipNueva;
        const ck=$('#ff-est',el);
        if(ck&&ck.checked&&sug){cp.estado=sug[0];if(sug[0]==='baja'){cp.retiro='ok';cp.retiroFecha=todayStr();if(!c.bajaFecha)cp.bajaFecha=todayStr();}if(sug[0]==='activo'){cp.corteMora=null;if(c.estado==='pendiente'){cp.alta=todayStr();cp.desde=addMonths(curMonth(),1);cp.hist=(Array.isArray(c.hist)?c.hist:[]).concat([{f:todayStr(),t:'activacion'}]).slice(-80);}}}
        /* primero los datos del cliente y después la orden: al cerrar una instalación el servidor activa al cliente y ya no deja que el técnico le cambie el plan; y si algo de lo cargado falla, la orden sigue abierta y no se pierde nada. Solo se manda lo que cambió */
        if(c&&Object.keys(cp).length)await putItem('clientes',clientShard(c.id),c.id,Object.assign({},cp,{mod:Date.now()}));
        await saveOrder(o,Object.assign({estado:'hecha',resultado:$('#ff-res',el).value.trim(),cierre:todayStr()+' '+nowTime()},quien,motivo?{sinCobro:motivo,sinCobroNota:notaMot}:{},svcIds.length?{extrasPedidos:svcIds}:{}));
        if(c&&pot){try{await potGuardar(c,o,pot);}catch(e3){toast('La orden se cerró, pero no pude anotar la potencia. Cargala desde «Potencia de la ONU» en la ficha.','bad');}}
        let rec=null;
        if(cobra){
          /* la orden ya quedó cerrada: si el cobro falla se avisa claro y se carga a mano, sin repetir nada */
          try{rec=await cobrarOtro(c,{concepto:$('#ff-con',el).value,monto,metodo:rp?rp.medios[0].metodo:$('#ff-met',el).value,medios:rp?rp.medios:null,nota:(TIPOS_ORD[o.tipo]||'')+(esParc?' · pago parcial, faltan '+fmtMoney(listaP-monto):''),lista:esParc?listaP:0,comp:comp?comp.id():null,extras:svcLineas});}
          catch(err2){toast('La orden se cerró, pero el cobro NO se registró. Cargalo con «Cobrar».','bad');}
        }
        toast(rec?(esParc?'Orden cerrada: cobro parcial registrado, faltan '+fmtMoney(listaP-monto):svcLineas.length?'Orden cerrada: cobraste la instalación y '+svcLineas.map(x=>x.nota.replace(' (primer mes)','')).join(' y ')+' en un solo recibo':'Orden cerrada y cobro registrado'):motivo?'Orden cerrada: la instalación queda «sin cobrar» para la oficina'+(svcIds.length?' y los servicios anotados':''):svcIds.length?'Orden cerrada: servicios anotados, el primer mes lo cobra la oficina':'Orden cerrada');closeModal();
        if(rec)openReceipt(rec);
      }catch(err){dbError(err);}
    });
  }});
}
function openOrderComments(o){
  const puede=puedeComentarOrden(o),lista=o.comentarios||[];
  const html=`<div class="list" id="oc-list">${lista.length?lista.map(c=>`<div class="s"><b>${esc(c.quien||'')}</b> · <span class="muted">${esc(comentTxt(c))}</span><div style="overflow-wrap:anywhere">${esc(c.texto)}</div></div>`).join(''):'<div class="hint">Todavía no hay comentarios.</div>'}</div>
    ${puede?`<form class="form" id="ocform"><textarea id="oc-texto" maxlength="500" placeholder="Por ejemplo: ¿qué materiales usaste? / Se usó un router nuevo y 5m de cable…"></textarea>
    <div class="actions"><button class="btn ghost" type="button" data-close>Cerrar</button><button class="btn primary" type="submit">Comentar</button></div></form>`
    :'<div class="actions"><button class="btn ghost" type="button" data-close>Cerrar</button></div>'}`;
  openModal({title:'Comentarios de la orden',html,onMount(el){
    const f=$('#ocform',el);
    if(f)f.addEventListener('submit',async e=>{
      e.preventDefault();
      const ta=$('#oc-texto',el),texto=ta.value.trim();
      if(!texto)return toast('Escribí el comentario','bad');
      try{
        const c={texto:texto.slice(0,500),quien:(S.me&&S.me.nombre)||'',ts:todayStr()+' '+nowTime()};
        /* se guardan los últimos 30: alcanza de sobra para una orden y no deja crecer el documento sin límite */
        await saveOrder(o,{comentarios:[...(o.comentarios||[]),c].slice(-30)});
        toast('Comentario agregado');closeModal();
      }catch(err){dbError(err);}
    });
  }});
}
async function orderAction(o,act){
  try{
    if(act==='next'){
      if(o.estado==='pendiente')await saveOrder(o,{estado:'en_camino',tecnico:o.tecnico||S.tecId||null,tecNombre:o.tecNombre||(tecById(S.tecId)||{}).nombre||null});
      else if(o.estado==='en_camino'){
        await saveOrder(o,{estado:'en_curso'});
        /* una instalación de fibra: al llegar se abre sola la pantalla paso a paso (el técnico no tiene que buscarla) */
        const c2=S.clientes.get(o.clientId);
        if(c2&&pasosAplican(c2,Object.assign({},o,{estado:'en_curso'})))abrirPasos(o.id);   /* el estado local todavía puede no estar actualizado: se mira con el nuevo */
      }
      else openFinishOrder(o);
    }else if(act==='fin')openFinishOrder(o);
    else if(act==='pasos')abrirPasos(o.id);
    else if(act==='lev'){if(!can('editarClientes'))return;await saveOrder(o,{etpLev:Date.now()});toast('ONU levantada');}
    else if(act==='cobrar')openCobro(o.clientId,'instalacion');
    else if(act==='take'){const t=tecById(S.tecId);await saveOrder(o,{tecnico:S.tecId,tecNombre:t?t.nombre:null});toast('Orden asignada a vos');}
    /* «Avisar que salgo» en una orden todavía sin asignar: al abrir el WhatsApp con el mensaje ya armado, de paso la toma y la
       pasa a «en camino», igual que si hubiera tocado «Salgo para allá». Si ya era suya no hace falta tocar nada más. */
    else if(act==='avisar'){if(!o.tecnico&&S.tecId){const t=tecById(S.tecId);await saveOrder(o,{tecnico:S.tecId,tecNombre:t?t.nombre:null,estado:'en_camino'});toast('Orden asignada a vos y marcada en camino');}}
    else if(act==='edit')openOrderForm({id:o.id});
    else if(act==='cliente')openClientForm(o.clientId);
    else if(act==='guia'){GUIA_FORZAR=o.clientId;openClientForm(o.clientId);guiaMostrar();}   /* «Completar»: abre la ficha ya parada en la guía */
    else if(act==='geo')openGeoQuick(o.clientId);
    else if(act==='comentarios')openOrderComments(o);
    else if(act==='cancel'){if(await askConfirm('¿Cancelar esta orden de trabajo? Queda anotado quién la canceló y cuándo, y se puede reabrir.','Cancelar orden',true)){await saveOrder(o,{estado:'cancelada',cierre:todayStr()+' '+nowTime(),cancelPor:(S.me&&S.me.nombre)||''});toast('Orden cancelada');}}
    else if(act==='reabrir'){if(!can('ordenesTodas'))return;await saveOrder(o,{estado:'pendiente',cierre:null,cancelPor:null});toast('Orden reabierta: vuelve a figurar como pendiente');}
    else if(act==='volver'){if(o.estado==='pendiente')return;if(!can('ordenesTodas')&&!(can('operarOrdenes')&&o.tecnico===S.tecId))return;await saveOrder(o,{estado:'pendiente'});toast('Orden vuelta a pendiente');}
  }catch(err){dbError(err);}
}
/* «Ya fue»: lo que otra persona (Mauro, Brenda…) cerró en los últimos 3 días sin técnico asignado o siendo de este técnico. Se lo muestra arriba de las órdenes hasta que toca «Entendido»;
   el servidor además lo cuenta entre sus novedades (el celular le avisa aunque no abra la app). El técnico no se tiene que fijar: la noticia lo espera. */
const ordParteVistas=()=>{try{const v=JSON.parse(lsGet('ordParte')||'[]');return Array.isArray(v)?v:[];}catch(e){return [];}};
function ordParteLista(){
  const vistas=new Set(ordParteVistas()),lim=Date.now()-3*864e5;
  return [...S.ordenes.values()].filter(o=>o.estado==='hecha'&&o.cerroPorId&&o.cerroPorId!==S.tecId&&(!o.tecnico||o.tecnico===S.tecId)&&!vistas.has(o.id)&&Date.parse(String(o.cierre||'').slice(0,16).replace(' ','T')+':00-03:00')>=lim)
    .sort((a,b)=>String(b.cierre).localeCompare(String(a.cierre)));
}
function ordParteHTML(){
  const l=ordParteLista();if(!l.length)return '';
  const quienes=[...new Set(l.map(o=>o.cerroPor).filter(Boolean))],nom=quienes.length>1?quienes.slice(0,-1).join(', ')+' y '+quienes[quienes.length-1]:quienes[0]||'Desde la oficina',cuando=o=>{const c=String(o.cierre||''),d=c.slice(0,10),h=c.slice(11,16);return (d===todayStr()?'hoy':dmy(d))+(h?' '+h:'');};
  return `<div class="notice info" role="status" data-parte style="margin-bottom:12px"><div><b>${esc(nom)} ya ${quienes.length>1?'fueron':'fue'}${l.length===1?'':' a '+l.length+' lugares'}:</b></div>
    <ul style="margin:6px 0 0 18px;padding:0">${l.slice(0,5).map(o=>{const c=S.clientes.get(o.clientId);return `<li style="margin-bottom:6px"><b>${esc(c?c.nombre:'Cliente')}</b> · ${esc(TIPOS_ORD[o.tipo]||o.tipo||'Orden')}${quienes.length>1&&o.cerroPor?' · '+esc(o.cerroPor):''} · ${esc(cuando(o))}${o.resultado?`<div class="small">«${esc(String(o.resultado).slice(0,160))}»</div>`:''}</li>`;}).join('')}</ul>${l.length>5?`<div class="small muted">y ${l.length-5} más</div>`:''}
    <button class="btn small" type="button" data-parte-ok style="margin-top:8px">Entendido</button></div>`;
}
VIEWS.ordenes={
  mount(el){
    /* al entrar a esta pestaña, el técnico marca como vistas sus novedades (orden nueva, reasignada o con un comentario):
       así el servicio en el celular sabe que ya se enteró y no le repite la notificación por lo mismo */
    if(S.realRole==='tecnico'&&!S.preview)NET.api('POST','/api/ordenes/visto',{}).catch(()=>{});
    const tech=!can('ordenesTodas');
    el.innerHTML=`<div class="head-row"><h2>Órdenes de trabajo</h2>${can('crearOrdenes')?'<button class="btn primary" type="button" id="or-new">Nueva orden</button>':''}</div>
      <div id="or-who"></div><div id="or-parte"></div><div id="or-pend"></div><div class="toolbar"><div class="seg" id="or-seg"></div><div class="seg" id="or-vista"></div><div class="seg" id="or-tarj"></div>
      ${tech?'':`<div class="line"><select id="or-tec" class="search" aria-label="Filtrar por técnico"></select></div>`}</div>
      <div class="list" id="or-list"></div>`;
    const nb=$('#or-new',el);if(nb)nb.addEventListener('click',()=>openOrderForm({}));
    $('#or-seg',el).addEventListener('click',e=>{const b=e.target.closest('[data-f]');if(!b)return;
      if(b.dataset.f==='mias'||b.dataset.f==='libres')OR.scope=b.dataset.f;else OR.estado=b.dataset.f;this.update();});
    const tsel=$('#or-tec',el);if(tsel)tsel.addEventListener('change',()=>{OR.tec=tsel.value;this.update();});
    $('.toolbar',el).addEventListener('click',e=>{const b=e.target.closest('#or-vista button,#or-tarj button');if(!b)return;
      if(b.dataset.v){OR.vista=b.dataset.v;lsSet('ordVista',OR.vista);}
      if(b.dataset.d){OR.det=b.dataset.d==='1';lsSet('ordDet',OR.det?'1':'0');}
      this.update();});
    $('#or-parte',el).addEventListener('click',e=>{if(!e.target.closest('[data-parte-ok]'))return;lsSet('ordParte',JSON.stringify([...ordParteVistas(),...ordParteLista().map(o=>o.id)].slice(-80)));this.update();});
    $('#or-who',el).addEventListener('click',e=>{const b=e.target.closest('[data-iam]');if(!b)return;S.tecId=b.dataset.iam;lsSet('tecId',S.tecId);this.update();});
    $('#or-list',el).addEventListener('click',e=>{
      const g=e.target.closest('[data-grp]');if(g){const k=g.dataset.grp,ab=g.getAttribute('aria-expanded')==='true';OR.manual[k]=!ab;this.update();return;}
      const gm=e.target.closest('[data-gmas]');if(gm){OR.mas[gm.dataset.gmas]=true;this.update();return;}
      const tg=e.target.closest('[data-otoggle]');if(tg){const card=tg.closest('[data-oid]'),id=card&&card.dataset.oid,o=id&&S.ordenes.get(id);
        if(o){OR.exp[o.id]=!ordAbierta(o);this.update();}return;}
      const b=e.target.closest('[data-oact]');if(!b)return;
      const card=b.closest('[data-oid]');const o=card&&S.ordenes.get(card.dataset.oid);if(o)orderAction(o,b.dataset.oact);
    });
    this.update();
  },
  update(){
    const seg=$('#or-seg');if(!seg)return;
    const tech=!can('ordenesTodas'),techs=S.ajustes.tecnicos;
    const iam=tech&&!!S.tecId&&!!S.perfil;
    const who=$('#or-who');
    who.innerHTML=iam?`<div class="hint">Trabajás como <b>${esc(S.perfil.nombre)}</b>.</div>`:'';
    const parte=$('#or-parte');if(parte)parte.innerHTML=iam?ordParteHTML():'';
    /* a quien cobra en la oficina: las instalaciones que se cerraron sin cobrar y siguen sin cobrarse */
    const pend=$('#or-pend'),sinC=can('cobrar')?[...S.ordenes.values()].filter(ordSinCobrar):[];
    if(pend)pend.innerHTML=sinC.length?`<div class="notice" role="status" style="margin-bottom:12px"><b>${sinC.length===1?'1 instalación sin cobrar':sinC.length+' instalaciones sin cobrar'}:</b> ${sinC.map(o=>{const c=S.clientes.get(o.clientId);const sd=instSaldo(c);return esc(c?c.nombre:'Cliente')+' ('+(sd>0?'faltan '+esc(fmtMoney(sd)):esc((SIN_COBRO[o.sinCobro]||o.sinCobro||'').replace(/^El cliente va a /,'va a ')))+')';}).join(', ')}. Se cobran desde su orden cerrada o desde la ficha del cliente.</div>`:'';
    const fs=[['abiertas','Abiertas'],['hechas','Cerradas'],['todas_est','Todas']];
    seg.innerHTML=(iam?[['mias','Mías'],['libres','Sin asignar']].map(([k,l])=>`<button type="button" data-f="${k}" aria-pressed="${OR.scope===k}">${l}</button>`).join('')+'<span style="width:8px"></span>':'')
      +fs.map(([k,l])=>`<button type="button" data-f="${k}" aria-pressed="${OR.estado===k}">${l}</button>`).join('');
    const tsel=$('#or-tec');
    if(tsel){const cur=OR.tec;tsel.innerHTML=`<option value="">Todos los técnicos</option><option value="_none">Sin asignar</option>${techs.map(t=>opt(t.id,t.nombre,t.id===cur)).join('')}`;tsel.value=cur;}
    let rows=[...S.ordenes.values()].filter(o=>{
      if(OR.estado==='abiertas'&&!ORD_OPEN(o))return false;
      if(OR.estado==='hechas'&&ORD_OPEN(o))return false;
      if(tech){const sc=iam?OR.scope:'libres';if(sc==='mias'?o.tecnico!==S.tecId:!!o.tecnico)return false;}
      if(!tech&&OR.tec){if(OR.tec==='_none'?!!o.tecnico:o.tecnico!==OR.tec)return false;}
      return true;
    });
    rows.sort(ordCmp);
    const vi=$('#or-vista'),porTec=!tech&&OR.vista==='tecnico';
    if(vi)vi.innerHTML=tech?'':'<span class="lbl">Agrupar</span>'+[['tipo','Tipo de trabajo'],['tecnico','Técnico']].map(([k,l])=>`<button type="button" data-v="${k}" aria-pressed="${OR.vista===k}">${l}</button>`).join('');
    const tj=$('#or-tarj');if(tj)tj.innerHTML='<span class="lbl">Tarjetas</span>'+[['0','Compactas'],['1','Completas']].map(([k,l])=>`<button type="button" data-d="${k}" aria-pressed="${OR.det===(k==='1')}">${l}</button>`).join('');
    const list=$('#or-list');
    const vis=rows.slice(0,100),gs=ordGrupos(vis,porTec);
    list.innerHTML=rows.length?gs.map((g,i)=>ordGrupoHTML(g,i,vis.length,porTec)).join('')+(rows.length>100?`<div class="hint">Se muestran las primeras 100 de ${rows.length}.</div>`:''):`<div class="empty"><b>${S.loaded.ordenes?'No hay órdenes para mostrar':'Cargando…'}</b><span>${OR.estado==='abiertas'?'Cuando se cree una orden aparece acá con el botón para llegar al domicilio.':'Cambiá el filtro para ver otras.'}</span></div>`;
  }
};
