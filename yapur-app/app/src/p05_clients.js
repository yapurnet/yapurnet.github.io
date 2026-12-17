/* ===== clientes ===== */
const VIEWS={};
const CL={q:'',estado:'todos',plan:'',tec:'',limit:50};
const ESTADO_CLS={activo:'ok',suspendido:'bad',pendiente:'info',baja:''};
const planName=id=>{const p=S.planes.get(id);return p?p.nombre:'Sin plan';};
const planSpeed=p=>p?`${p.bajada}/${p.subida} Mbps`:'';
/* el plan del cliente tal como lo puede ver esta persona: el técnico no lo ve (el servidor tampoco se lo manda) */
/* quien puede elegir el plan de un abonado nuevo (el técnico) ve el plan solo mientras el cliente está «por instalar» */
const verPlanDe=c=>can('verPlan')||(can('elegirPlan')&&!!c&&c.estado==='pendiente');
const planVis=c=>verPlanDe(c)?S.planes.get(c.planId):null;
/* el técnico indica qué plan quiere un abonado por instalar (la oficina lo revisa y activa el servicio) */
const puedePlan=c=>!!c&&!can('editarClientes')&&can('elegirPlan')&&c.estado==='pendiente';
function clientHay(c){
  const hv=S.pv+'.'+S.rv,h=cuentaHead(c),hn=h&&h!==c?h.nombre:'';
  if(!c._hay||c._hayV!==hv||c._hayH!==hn){c._hay=norm([c.codigo,c.nombre,hn,can('dni')?c.dni:'',can('dni')?docDigits(c.dni):'',can('telefono')?c.tel:'',can('telefono')?c.tel2:'',c.dir,c.loc,c.usuario,c.ip,c.nodo,c.equipo,c.nap?redName(c.nap):''].join(' '));c._hayV=hv;c._hayH=hn;}
  return c._hay;
}
function visibleSet(){
  const s=new Set();
  for(const o of S.ordenes.values())if(ORD_OPEN(o)&&(!o.tecnico||o.tecnico===S.tecId))s.add(o.clientId);
  return s;
}
const clientVisible=c=>can('clientesTodos')||visibleSet().has(c.id);
/* un abonado nuevo (pendiente, o con una instalación abierta) lo puede completar el técnico: nombre, teléfono, domicilio y DNI. Los datos de facturación siguen siendo de la oficina. */
const puedeCompletar=c=>!!c&&!can('editarClientes')&&can('ubicacion')&&(c.estado==='pendiente'||[...S.ordenes.values()].some(o=>o.clientId===c.id&&o.tipo==='instalacion'&&ORD_OPEN(o)&&(!o.tecnico||o.tecnico===S.tecId||can('ordenesTodas'))));
function searchClients(q,filter,limit){
  const parts=norm(q).trim().split(/\s+/).filter(Boolean);
  const out=[];const vis=can('clientesTodos')?null:visibleSet();
  for(const c of S.clientes.values()){
    if(vis&&!vis.has(c.id))continue;
    if(filter&&!filter(c))continue;
    if(parts.length){const h=clientHay(c);if(!parts.every(p=>h.includes(p)||(docDigits(p).length>=7&&h.includes(docDigits(p)))))continue;}   /* un CUIT se encuentra con o sin guiones */
    out.push(c);
  }
  out.sort((a,b)=>norm(a.nombre).localeCompare(norm(b.nombre)));
  return limit?out.slice(0,limit):out;
}
/* el estado del cliente tal como lo puede ver esta persona: el técnico no ve «Activo» ni «Suspendido» (por falta de pago) */
const estLabel=c=>{if(!c||!c.estado)return '';if(!veEstado()&&(c.estado==='activo'||c.estado==='suspendido'))return '';return ESTADOS[c.estado]||c.estado;};
const bajaPend=c=>!!c&&c.estado==='baja'&&c.retiro==='pend';   /* de baja, pero todavía no se confirmó que retiraron los equipos en comodato */
const estChip=c=>{if(bajaPend(c))return '<span class="chip warn">Baja · retirar equipo</span>';const l=estLabel(c);return l?`<span class="chip ${ESTADO_CLS[c.estado]||''}">${esc(l)}</span>`:'';};
function clientRow(c){
  const pl=planVis(c);
  return `<button class="item" type="button" data-open-client="${esc(c.id)}">
    <div><div class="t">${esc(c.nombre)}${c.codigo?` <span class="muted mono small">#${esc(c.codigo)}</span>`:''}</div>
    <div class="s">${esc(c.dir||'Sin domicilio')}${c.loc?' · '+esc(c.loc):''}</div></div>
    <div class="side">${c.estado==='activo'?'':estChip(c)}${onlineChip(c)}</div>
    <div class="tags">${pl?`<span class="chip accent">${esc(pl.nombre)} · ${esc(planSpeed(pl))}</span>`:(extrasVis(c).length||!verPlanDe(c)?'':'<span class="chip warn">Sin plan</span>')}${extrasVis(c).map(s=>`<span class="chip info">${esc(s.nombre)}</span>`).join('')}
    ${c.tec?`<span class="chip">${esc(TECNOS[c.tec]||c.tec)}</span>`:''}${c.nap&&redName(c.nap)?`<span class="chip">${esc(redName(c.nap))}${c.napPuerto?' · p. '+esc(c.napPuerto):''}</span>`:''}
    ${hasGeo(c)?'':'<span class="chip quiet">Sin ubicación</span>'}${instSaldoChip(c)}${cuentaChip(c)}${ctChip(c)}${billChip(c)}${consCardChips(c)}</div>${consCardLinea(c)}</button>`;
}
/* en la lista: el cliente que pagó solo una parte de la instalación */
function instSaldoChip(c){
  if(!(can('cobrar')||can('caja'))||c.estado==='baja')return '';
  const v=instDeuda(c);return v>0?`<span class="chip warn">Debe ${fmtMoney(v)} de instalación</span>`:'';
}
/* en la lista: a qué cuenta pertenece cada servicio */
function cuentaChip(c){
  if(!veCuenta())return '';
  const ms=cuentaMiembros(c);if(ms.length<2)return '';
  return `<span class="chip info">${ms[0]===c?'Cuenta · '+ms.length+' servicios':'Cuenta: '+esc(ms[0].nombre)}</span>`;
}
function mountClientPicker(host,opts){
  host.innerHTML=`<input type="search" class="cp-in" placeholder="${esc(opts.placeholder||'Buscar por nombre, DNI o CUIT, N° de cliente, teléfono o usuario')}" autocomplete="off" aria-label="Buscar cliente"><div class="list cp-list" style="margin-top:8px"></div>`;
  const inp=$('.cp-in',host),list=$('.cp-list',host);
  const draw=()=>{
    const q=inp.value.trim();
    if(!q){list.innerHTML='';return;}
    const rows=searchClients(q,opts.filter,8);
    list.innerHTML=rows.length?rows.map(c=>`<button class="item" type="button" data-pick="${esc(c.id)}"><div><div class="t">${esc(c.nombre)}${c.codigo?` <span class="muted mono small">#${esc(c.codigo)}</span>`:''}</div><div class="s">${esc(c.dir||'')}${c.loc?' · '+esc(c.loc):''}</div></div><div class="side">${billChip(c)}</div></button>`).join(''):'<div class="hint">No hay clientes con esa búsqueda.</div>';
  };
  inp.addEventListener('input',draw);
  list.addEventListener('click',e=>{const b=e.target.closest('[data-pick]');if(b)opts.onPick(S.clientes.get(b.dataset.pick));});
  return {focus:()=>inp.focus(),draw};
}

/* ----- campo de ubicación ----- */
function geoFieldHTML(c,msg){
  const v=hasGeo(c)?parseFloat(c.lat).toFixed(6)+', '+parseFloat(c.lng).toFixed(6):'';
  return `<div class="geo"><div class="field"><label for="cf-geo">Ubicación (coordenadas o link de Google Maps)</label>
    <input id="cf-geo" type="text" autocomplete="off" inputmode="text" placeholder="-27.7345, -62.4678" value="${esc(v)}">
    <div class="hint" id="cf-geo-hint"></div></div>
    <div class="actions start"><button class="btn small" type="button" id="cf-gps">Usar mi ubicación actual (GPS)</button></div>
    <div class="hint" id="cf-gps-st">${esc(msg||'Si estás en el domicilio del cliente, tocá el botón y se completa solo.')}</div>
    <div class="hint" id="cf-geo-dir" aria-live="polite"></div></div>`;
}
/* ----- GPS del celular: toma lecturas unos segundos y se queda con la más precisa ----- */
function gpsStart(onProgress){
  let best=null,done=false,lastErr=null,timer=null,id=null,res,rej;
  const promise=new Promise((a,b)=>{res=a;rej=b;});
  const finish=err=>{
    if(done)return;done=true;
    try{if(id!==null)navigator.geolocation.clearWatch(id);}catch(e){}
    clearTimeout(timer);
    if(best)res(best);else rej(err||lastErr||{code:3});
  };
  if(!navigator.geolocation){done=true;rej({code:0});return {promise,stop(){}};}
  try{
    id=navigator.geolocation.watchPosition(p=>{
      const c=p.coords,r={lat:c.latitude,lng:c.longitude,acc:Number(c.accuracy)||0};
      if(!isFinite(r.lat)||!isFinite(r.lng))return;
      if(!best||r.acc<=best.acc)best=r;
      if(onProgress)onProgress(best);
      if(best.acc<=10)finish();
    },e=>{lastErr=e;if(e&&e.code===1)finish(e);},{enableHighAccuracy:true,maximumAge:0,timeout:20000});
  }catch(e){done=true;rej({code:0});return {promise,stop(){}};}
  timer=setTimeout(()=>finish(),25000);
  return {promise,stop:()=>finish()};
}
/* Posición de un lugar fijo (la base): en vez de quedarse con UNA lectura, junta varias y las promedia dando más peso a las más precisas.
   Una sola lectura de un celular puede estar corrida varios metros; el promedio de 10 ronda bastante mejor el punto real.
   Termina con 10 lecturas, 20 s después de la primera, 30 s en total, o cuando se la frena. Devuelve {lat,lng,acc,n}:
   acc es la mejor precisión que informó el GPS (no se divide por la raíz de n: las lecturas seguidas se parecen entre sí y eso sería prometer de más). */
function gpsPromedio(onProgress){
  const S=[];let done=false,lastErr=null,id=null,t1=null,t2=null,res,rej;
  const promise=new Promise((a,b)=>{res=a;rej=b;});
  const finish=err=>{
    if(done)return;done=true;
    try{if(id!==null)navigator.geolocation.clearWatch(id);}catch(e){}
    clearTimeout(t1);clearTimeout(t2);
    if(!S.length)return rej(err||lastErr||{code:3});
    const best=Math.min(...S.map(x=>x.acc)),use=S.filter(x=>x.acc<=Math.max(30,best*2));
    let w=0,la=0,ln=0;
    for(const x of use){const k=1/(Math.max(x.acc,3)**2);w+=k;la+=x.lat*k;ln+=x.lng*k;}
    res({lat:la/w,lng:ln/w,acc:best,n:use.length});
  };
  if(!navigator.geolocation){done=true;rej({code:0});return {promise,stop(){}};}
  try{
    id=navigator.geolocation.watchPosition(p=>{
      const c=p.coords,r={lat:c.latitude,lng:c.longitude,acc:Number(c.accuracy)||0};
      if(!isFinite(r.lat)||!isFinite(r.lng))return;
      S.push(r);
      if(S.length===1)t2=setTimeout(()=>finish(),20000);
      if(onProgress)onProgress({n:S.length,acc:Math.min(...S.map(x=>x.acc))});
      if(S.length>=10)finish();
    },e=>{lastErr=e;if(e&&e.code===1)finish(e);},{enableHighAccuracy:true,maximumAge:0,timeout:20000});
  }catch(e){done=true;rej({code:0});return {promise,stop(){}};}
  t1=setTimeout(()=>finish(),30000);
  return {promise,stop:()=>finish()};
}
function gpsErrorText(e){
  const c=e&&e.code;
  if(c===0)return 'Este navegador no permite usar el GPS.';
  if(c===1)return NET.native
    ?'No hay permiso de ubicación. En el celular: Ajustes → Aplicaciones → Gestión YAPUR → Permisos → Ubicación → Permitir (con ubicación precisa). Si ya está permitido, falta instalar la versión nueva del APK.'
    :'El navegador no tiene permiso de ubicación. Tocá el candado junto a la dirección y permitila.';
  return 'No se pudo obtener la ubicación'+(c===3?' (tardó demasiado)':'')+'. Activá el GPS del celular (Ubicación) y probá de nuevo, mejor al aire libre.';
}
/* Con «opts» el campo también completa la dirección: al cargar la ubicación se le pregunta al mapa la calle y el barrio y se ponen en los campos opts.dir y opts.loc.
   Se completan si el campo está vacío o si la ubicación quedó lejos (más de 150 m) de la anterior (opts.desde), que es lo que pasa en una mudanza; con opts.reemplazar siempre.
   Lo que la persona ya escribió a mano en esta pantalla no se pisa nunca, y si la ubicación es del mismo lugar (solo se corrigió el punto) la dirección cargada no se toca. */
function bindGeoField(root,opts){
  const inp=$('#cf-geo',root),hint=$('#cf-geo-hint',root);
  const read=()=>{
    const t=inp.value.trim();
    if(!t)return {empty:true};
    const g=parseCoords(t);
    return g||{invalid:true,short:/goo\.gl|maps\.app/i.test(t)};
  };
  const draw=()=>{
    const g=read();
    if(g.empty){hint.className='hint';hint.textContent='En Google Maps mantené apretado el punto y copiá los números que aparecen arriba. También sirve pegar el link que manda el cliente por WhatsApp.';}
    else if(g.invalid){hint.className='hint bad';hint.textContent=g.short?'Los links cortos (maps.app.goo.gl) no traen coordenadas. Abrilo en Maps y copiá los números.':'No se reconoce. Pegá dos números separados por coma, por ejemplo -27.7345, -62.4678.';}
    else{hint.className='hint '+(g.outside?'bad':'ok');hint.textContent='Se guarda '+g.lat+', '+g.lng+(g.fixed?'. Se corrigió el signo: en Argentina son negativos.':'')+(g.swapped?'. Estaban al revés (primero longitud, después latitud); se acomodaron solas.':'')+(g.outside?'. Queda fuera de Argentina, revisalo.':'.');}
  };
  inp.addEventListener('input',draw);draw();
  const dirIn=opts&&opts.dir?$('#'+opts.dir,root):null,locIn=opts&&opts.loc?$('#'+opts.loc,root):null,dirH=$('#cf-geo-dir',root);
  if(dirIn&&dirH){
    let tm=null,seq=0;
    [dirIn,locIn].forEach(i=>{if(i)i.addEventListener('input',()=>{i.dataset.manual='1';});});
    const aviso=(cls,txt)=>{dirH.className='hint '+cls;dirH.textContent=txt;};
    const nrm=t=>String(t||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim();
    const sugerir=async g=>{
      const mi=++seq;
      aviso('','Buscando la calle de esa ubicación en el mapa…');
      let r=null;
      try{r=await NET.api('GET','/api/geo/direccion?lat='+g.lat+'&lng='+g.lng,undefined,{noKick:true,timeout:9000});}catch(e){r=null;}
      if(mi!==seq)return;   /* mientras tanto cambió la ubicación: vale la última */
      if(!r||r.sin)return aviso('','No se pudo consultar el mapa para completar la dirección. Escribila a mano.');
      if(r.vacio||!r.calle)return aviso('','El mapa no conoce la calle de esa ubicación. Completá la dirección a mano.');
      const lejos=!!(opts.desde&&distM(opts.desde,g)>150),cambia=!!opts.reemplazar||lejos;
      const calle=r.calle+(r.numero?' '+r.numero:' '),barrio=r.barrio||'';
      const poner=(i,val)=>{if(!i||!val||i.dataset.manual)return false;if(i.value.trim()&&!cambia)return false;i.value=val;return true;};
      const a=poner(dirIn,calle),b=poner(locIn,barrio),dicho='«'+calle.trim()+'»'+(barrio?' · '+barrio:'');
      if(a||b)return aviso('ok','Dirección completada según el mapa: '+dicho+'. '+(r.numero?'Revisala.':'El mapa no sabe el número: completalo vos.')+' (Datos de OpenStreetMap.)');
      if(nrm(dirIn.value).includes(nrm(r.calle)))return aviso('','');   /* coincide con lo cargado: no hay nada para avisar */
      aviso('','El mapa ubica este punto en '+dicho+'. No se cambió la dirección cargada. ');
      /* el mapa no siempre acierta (en una esquina puede decir la otra calle): la dirección la elige la persona */
      const bt=document.createElement('button');bt.type='button';bt.className='btn small';bt.textContent='Usar esta dirección';bt.style.marginTop='8px';
      bt.addEventListener('click',()=>{
        dirIn.value=calle;if(locIn&&barrio)locIn.value=barrio;
        aviso('ok','Dirección puesta: '+dicho+'. '+(r.numero?'Revisala.':'Falta el número: completalo vos.'));
      });
      dirH.appendChild(bt);
    };
    inp.addEventListener('input',()=>{
      clearTimeout(tm);seq++;
      const g=read();
      if(g.empty||g.invalid||g.outside){aviso('','');return;}
      tm=setTimeout(()=>sugerir(g),700);
    });
  }
  const btn=$('#cf-gps',root),st=$('#cf-gps-st',root);
  if(btn&&st){
    let run=null;const label=btn.textContent;
    const say=(cls,txt)=>{st.className='hint '+cls;st.textContent=txt;};
    btn.addEventListener('click',async()=>{
      if(run){run.stop();return;}   /* segundo toque: usar lo mejor que haya hasta ahora */
      btn.textContent='Buscando señal… (tocá para usar lo mejor hasta ahora)';
      say('','Esperando al GPS. Mejor al aire libre y frente a la casa.');
      run=gpsStart(b=>say('','Buscando… precisión actual ±'+Math.round(b.acc)+' m'));
      try{
        const r=await run.promise,m=Math.round(r.acc);
        inp.value=r.lat.toFixed(6)+', '+r.lng.toFixed(6);
        inp.dispatchEvent(new Event('input',{bubbles:true}));
        say(r.acc<=25?'ok':'bad',r.acc<=25?'Ubicación tomada con el GPS (±'+m+' m). Revisala y guardá.':'Ubicación tomada, pero poco precisa (±'+m+' m). Salí a un lugar abierto y repetí.');
      }catch(e){say('bad',gpsErrorText(e));}
      finally{run=null;btn.textContent=label;}
    });
  }
  return read;
}

/* ----- ficha ----- */
function stripInternal(o){const r=Object.assign({},o);delete r.id;delete r._doc;delete r._hay;delete r._hayV;delete r._hayH;return r;}
async function saveClient(c,patch){
  const obj=Object.assign(stripInternal(c),patch,{mod:Date.now()});
  await putItem('clientes',clientShard(c.id),c.id,obj);
  return obj;
}
/* Línea de tiempo: todo lo que le pasó al cliente, lo más nuevo primero. Junta lo que ya está guardado (alta, pagos, órdenes, promesas, baja) con el registro de cortes,
   reconexiones y cambios de plan (c.hist, que se anota desde que existe esta función). */
function clienteLinea(c){
  const ev=[],verPlata=can('cobrar')||can('caja');
  const add=(f,txt,tipo,extra)=>{if(/^\d{4}-\d{2}-\d{2}/.test(f||''))ev.push({f:f.slice(0,10),o:f,txt,tipo,extra:extra||''});};
  add(c.alta,'Alta del cliente','alta');
  const hist=Array.isArray(c.hist)?c.hist:[];
  for(const h of hist){
    if(h.t==='importes'&&!(can('precios')||can('cobrar')||can('caja')))continue;   /* son importes de la deuda: el técnico no los ve */
    add(h.f,(HIST_TIPOS[h.t]||h.t)+(h.d&&((h.t!=='plan'&&h.t!=='importes')||can('verPlan')||can('precios'))?': '+h.d:''),h.t==='corte'||h.t==='baja'?'mal':'est');
  }
  /* si el corte o la reconexión vigentes son anteriores al registro, se muestran igual */
  if(c.corteMora&&c.estado==='suspendido'&&!hist.some(h=>h.t==='corte'&&h.f===c.corteMora))add(c.corteMora,HIST_TIPOS.corte,'mal');
  if(c.reconectado&&!hist.some(h=>h.t==='reconexion'&&h.f===c.reconectado))add(c.reconectado,HIST_TIPOS.reconexion,'est');
  if(c.bajaFecha&&!hist.some(h=>h.t==='baja'&&h.f===c.bajaFecha))add(c.bajaFecha,HIST_TIPOS.baja+(c.bajaMotivo?': '+c.bajaMotivo:''),'mal');
  if(verPlata)for(const p of (S.payByClient.get(c.id)||[]))add(p.fecha+' '+(p.hora||''),(CONCEPTOS[p.concepto]||p.concepto||'Pago')+(p.per&&p.concepto==='mensualidad'?' '+p.per:'')+' · '+fmtMoney(Number(p.monto)||0)+(p.metodo?' · '+p.metodo:''),'pago',p.anulado?'anulado':'');
  if(can('promesas')||verPlata)for(const h of (Array.isArray(c.promesas)?c.promesas:[]))add(h.f,'Promesa de pago hasta el '+dmy(h.h)+(h.x?' (anulada)':''),'prom');
  for(const o of S.ordenes.values()){
    if(o.clientId!==c.id)continue;
    const t=TIPOS_ORD[o.tipo]||o.tipo||'Orden';
    add(o.creado,'Orden de '+t.toLowerCase()+(o.tecNombre?' · '+o.tecNombre:''),'ord',o.estado==='cancelada'?'cancelada':'');
    if(o.estado==='hecha'&&o.cierre)add(o.cierre,t+' realizada'+((o.tecNombre||o.cerroPor)?' por '+(o.tecNombre||o.cerroPor):'')+(o.resultado?': '+String(o.resultado).slice(0,120):''),'ord');
  }
  ev.sort((a,b)=>b.o.localeCompare(a.o));
  return ev;
}
function clienteLineaHTML(c){
  const ev=clienteLinea(c);if(!ev.length)return '';
  const row=e=>`<li class="tl-${e.tipo}"><span class="tl-f">${esc(dmy(e.f))}</span><span class="tl-t">${esc(e.txt)}${e.extra?` <span class="chip">${esc(e.extra)}</span>`:''}</span></li>`;
  return `<details class="linea"><summary><b>Historial del cliente</b> <span class="small muted">${ev.length} ${ev.length===1?'movimiento':'movimientos'}</span></summary><ul class="tl">${ev.slice(0,60).map(row).join('')}</ul>${ev.length>60?`<div class="hint">Se muestran los 60 más nuevos.</div>`:''}</details>`;
}
/* pasa a Activo a un cliente «Por instalar» que ya está instalado: igual que cuando se cierra su instalación (alta hoy, empieza a pagar el mes que viene) */
async function activarInstalado(id){
  const c=S.clientes.get(id);if(!c||c.estado!=='pendiente')return;
  if(!can('editarClientes'))return toast('Tu perfil no puede cambiar el estado de los clientes','bad');
  const hoy=todayStr(),sig=addMonths(curMonth(),1),desde=typeof c.desde==='string'&&/^\d{4}-\d{2}$/.test(c.desde)&&c.desde>sig?c.desde:sig;
  if(!await askConfirm(`${c.nombre} pasa a Activo y empieza a pagar desde ${monthLabel(desde)}. El mes en que se instaló no se le cobra.`,'Activar'))return;
  try{
    const patch={estado:'activo',corteMora:null,alta:hoy,desde,hist:(Array.isArray(c.hist)?c.hist:[]).concat([{f:hoy,t:'activacion'}]).slice(-80)};
    await saveClient(c,patch);
    S.clientes.set(c.id,Object.assign({},c,patch,{mod:Date.now()}));dataChanged('clientes');
    toast(c.nombre+' pasó a Activo');closeModal();openClient(c.id);
  }catch(err){dbError(err);}
}
function openClient(id){
  const c=S.clientes.get(id);if(!c||!clientVisible(c)){toast('No se encontró el cliente','bad');return;}
  const pl=planVis(c),b=billing(c);
  const kv=(k,v)=>v?`<dt>${k}</dt><dd>${v}</dd>`:'';
  const tel=t=>t&&can('telefono')?`<span class="mono">${esc(t)}</span> <a class="small" href="${waUrl(t,'')}" target="_blank" rel="noopener">WhatsApp</a>`:'';
  const pays=(S.payByClient.get(c.id)||[]).slice(0,12);
  const cl=can('cobrar')||can('caja')?cutLine(c):null;
  const owes=b.aplica&&b.periods.some(p=>p.per<=todayStr().slice(0,7)&&p.rest>0);
  const ords=[...S.ordenes.values()].filter(o=>o.clientId===c.id).sort((a,b2)=>(b2.creado||'').localeCompare(a.creado||'')).slice(0,4);
  /* «Por instalar» pero ya instalado: la orden de instalación está hecha, o ya tiene IP, equipo y caja cargados */
  const instHecha=[...S.ordenes.values()].some(o=>o.clientId===c.id&&o.tipo==='instalacion'&&o.estado==='hecha');
  const sugActivar=can('editarClientes')&&c.estado==='pendiente'&&(instHecha||!!(c.ip&&c.equipo&&c.nap));
  const html=`
    <div class="head-row"><div>${estChip(c)} ${billChip(c)}</div>
      <div class="actions start">${c.tel&&can('telefono')?`<a class="btn small primary" target="_blank" rel="noopener" data-wa-msg href="${waChat(c.tel,msgCliente(c))}">Mensaje por WhatsApp</a>${S.tecId?'':`<a class="btn small" target="_blank" rel="noopener" data-wa-pres href="${waChat(c.tel,msgPresentacion(c))}">Presentarme</a>`}`:''}${can('editarClientes')||can('ubicacion')?`<button class="btn small" type="button" data-act="editar">${can('editarClientes')?'Editar':puedeCompletar(c)?'Cargar datos del abonado':'Editar datos técnicos'}</button>`:''}</div></div>
    <h2 style="overflow-wrap:anywhere">${esc(c.nombre)}${c.codigo?` <span class="muted mono small">#${esc(c.codigo)}</span>`:''}</h2>
    ${cl?`<div class="notice ${cl.cls}">${esc(cl.txt)}</div>`:''}
    ${sugActivar?`<div class="notice warn"><b>Figura «Por instalar», pero ya parece instalado.</b> ${instHecha?'Su orden de instalación está hecha y nadie lo pasó a Activo (el sistema lo hace solo desde el 9/12; los que se cerraron antes quedaron así).':'Tiene IP, equipo y caja cargados. Pasa a Activo solo cuando el técnico cierra su orden de instalación; si ya está funcionando, activalo desde acá.'}<div class="actions start" style="margin-top:8px"><button class="btn small primary" type="button" data-act="activar-inst">Activar y cobrar desde ${esc(monthLabel(addMonths(curMonth(),1)))}</button></div></div>`:''}
    ${b.sinCargo&&(can('cobrar')||can('caja')||can('precios'))?`<div class="notice info"><b>Servicio sin cargo${c.sinCargoMotivo&&isAdmin()?': '+esc(c.sinCargoMotivo):''}.</b> No genera deuda y nunca se corta por falta de pago.</div>`:''}
    ${bajaBlock(c)}
    ${deudaAntBlock(c)}
    ${can('cobrar')&&instSaldo(c)<=0&&instDeuda(c)>0?`<div class="notice warn"><b>Instalación sin cobrar:</b> ${fmtMoney(instDeuda(c))}${S.instSC.get(c.id)&&S.instSC.get(c.id).sinCobro?' ('+esc((SIN_COBRO[S.instSC.get(c.id).sinCobro]||'').replace(/^El cliente va a /,'va a '))+')':''}.<div class="actions start" style="margin-top:8px"><button class="btn small primary" type="button" data-act="cobrar-saldo">Cobrar la instalación</button></div></div>`:''}
    ${can('cobrar')&&instSaldo(c)>0?`<div class="notice warn"><b>Instalación cobrada en parte:</b> faltan ${fmtMoney(instSaldo(c))}.<div class="actions start" style="margin-top:8px"><button class="btn small primary" type="button" data-act="cobrar-saldo">Cobrar el saldo</button></div></div>`:''}
    ${cuentaBlock(c)}
    <dl class="kv">${kv('Domicilio',esc((c.dir||'')+(c.loc?', '+c.loc:'')))}${kv('Referencia',esc(c.ref))}${kv('Teléfono',tel(c.tel))}${kv('Otro teléfono',tel(c.tel2))}${can('dni')?kv('DNI / CUIT / CUIL',esc(fmtDoc(c.dni))):''}
      ${kv('Plan',pl?esc(pl.nombre)+' · '+esc(planSpeed(pl))+(can('precios')?' · '+fmtMoney(priceBase(c))+'/mes':''):(puedePlan(c)?'<span class="muted">Todavía sin elegir</span>':''))}${extrasVis(c).length?kv('Servicios adicionales',extrasVis(c).map(s=>esc(s.nombre)+(can('precios')?' · '+fmtMoney(planNow(s))+'/mes':'')).join('<br>')):''}${can('precios')&&extrasVis(c).length?kv('Total por mes','<b>'+fmtMoney(b.price)+'</b>'):''}${kv('Tecnología',esc(TECNOS[c.tec]||''))}${kv('Usuario',c.usuario?`<span class="mono">${esc(c.usuario)}</span>`:'')}${kv('IP',c.ip?ipLinks(c):'')}${kv('Router',ipRouter(c))}${kv('Nodo o torre',esc(c.nodo))}${kv('Caja NAP',napLine(c))}${kv('Equipo',c.equipo?`<span class="mono">${esc(c.equipo)}</span>`:'')}
      ${kv('Alta',esc(dmy(c.alta)))}${can('cobrar')||can('caja')?kv('Ciclo de cobro','Ciclo '+cicloOf(c)+': '+esc(cicloTxt(cicloOf(c)))):''}${kv('Notas',esc(c.notas))}</dl>
    <div class="geo"><div class="legend small muted">Cómo llegar</div><div class="actions start">${geoActions(c)}${can('ubicacion')?`<button class="btn small ghost" type="button" data-act="ubicacion">${hasGeo(c)?'Cambiar ubicación':'Cargar ubicación'}</button>`:''}</div></div>
    ${pingBlock(c)}
    ${caidasBlock(c)}
    ${migBlock(c)}
    ${comodatoBlock(c)}
    <div class="actions start">${can('cobrar')&&!soloCampo()&&tieneDeuda(c)?'<button class="btn primary" type="button" data-act="pagar-deuda">Pagar deuda</button>':''}${can('precios')&&can('editarClientes')&&b.aplica?'<button class="btn" type="button" data-act="importes">Deuda mes por mes</button>':''}${can('cobrar')&&b.aplica?`<button class="btn${tieneDeuda(c)?'':' primary'}" type="button" data-act="cobrar">${enCuenta(c)?'Cobrar la cuenta ('+cuentaMiembros(c).length+' servicios)':'Cobrar'}</button>`:''}${(can('cobrar')&&!b.aplica)||soloCampo()?`<button class="btn primary" type="button" data-act="cobrar">${soloCampo()&&!porInstalar(c)?'Cobrar reclamo o reinstalación':'Cobrar instalación o reclamo'}</button>`:''}${can('crearOrdenes')?'<button class="btn" type="button" data-act="orden">Nueva orden de trabajo</button>':''}${can('editarClientes')&&!enCuenta(c)?'<button class="btn" type="button" data-act="cuenta-menu">Cuenta unificada</button>':''}${can('ubicacion')&&pl&&can('verPlan')?'<button class="btn" type="button" data-act="queue">Copiar cola de MikroTik</button>':''}${(can('ubicacion')||can('red'))&&c.estado!=='baja'&&(/^PON/i.test(c.nodo||'')||c.equipo)?'<button class="btn" type="button" data-act="senal">Potencia de la ONU</button>':''}${can('editarClientes')&&c.estado==='activo'?'<button class="btn" type="button" data-act="suspender">Suspender</button>':''}${can('editarClientes')&&c.estado==='suspendido'?'<button class="btn primary" type="button" data-act="reconectar">Reconectar</button>':''}${can('editarClientes')&&c.estado!=='baja'?'<button class="btn" type="button" data-act="baja">Dar de baja</button>':''}${can('editarClientes')&&bajaPend(c)?'<button class="btn primary" type="button" data-act="retiro-ok">Confirmar equipos retirados</button>':''}</div>
    ${can('promesas')&&b.aplica?promesaBlock(c,owes):''}
    ${clienteLineaHTML(c)}
    ${(can('cobrar')||can('caja'))&&pays.length?`<div><h3>Últimos pagos</h3><div class="hint">Tocá un pago para abrir su recibo: desde ahí se reenvía por WhatsApp, se copia o se imprime.</div><div class="tbl-wrap" style="margin-top:8px"><table><tbody>${pays.map(p=>`<tr${p.recibo?` data-receipt="${esc(p.recibo)}" class="tap" tabindex="0"`:''}><td class="nowrap">${dmy(p.fecha)}</td><td>${esc(p.concepto==='mensualidad'&&p.per?monthLabel(p.per):CONCEPTOS[p.concepto]||'')}${p.anulado?' <span class="chip bad">Anulado</span>':''}</td><td class="right tnum">${fmtMoney(p.monto)}</td>${p.recibo?'<td class="right"><span class="btn small">Recibo</span></td>':'<td></td>'}</tr>`).join('')}</tbody></table></div></div>`:''}
    ${ords.length?`<div><h3>Órdenes</h3><div class="list" style="margin-top:8px">${ords.map(o=>`<div class="item" style="cursor:default"><div><div class="t">${esc(TIPOS_ORD[o.tipo]||o.tipo)}</div><div class="s">${esc(dmy(o.fecha))} ${o.notas?'· '+esc(o.notas):''}</div>${o.estado==='cancelada'?`<div class="s muted">${esc(cancelTxt(o))}</div>`:''}</div><div class="side"><span class="chip">${esc(EST_ORD[o.estado]||o.estado)}</span></div></div>`).join('')}</div></div>`:''}`;
  openModal({title:'Ficha del cliente',html,onMount(el){
    comodatoBind(el,c);caidasCargar(c,el);
    el.addEventListener('keydown',e=>{const rc=e.key==='Enter'&&e.target.closest&&e.target.closest('tr[data-receipt]');if(rc)openReceipt(rc.dataset.receipt);});
    el.addEventListener('click',e=>{
      const rc=e.target.closest('[data-receipt]');if(rc)return openReceipt(rc.dataset.receipt);   /* un pago de la lista: abre su recibo (reenviar, copiar, imprimir) */
      const a=e.target.closest('[data-act]');if(!a)return;
      if(a.dataset.act==='editar')openClientForm(c.id);
      else if(a.dataset.act==='migrar')openMigrar(c.id);
      else if(a.dataset.act==='migrar-ant')openMigrar(c.id,'wireless');
      else if(a.dataset.act==='ubicacion')openGeoQuick(c.id);
      else if(a.dataset.act==='nap')openRed(c.nap);
      else if(a.dataset.act==='mover-nap')openMoverNap(c.id,c.nap);
      else if(a.dataset.act==='cobrar')openCobro(c.id);
      else if(a.dataset.act==='activar-inst')activarInstalado(c.id);
      else if(a.dataset.act==='cobrar-saldo')openCobro(c.id,'instalacion');
      else if(a.dataset.act==='cobrar-da')openCobro(c.id,'deuda_anterior');
      else if(a.dataset.act==='pagar-deuda')openPagarDeuda(c.id);
      else if(a.dataset.act==='importes')openImportesMeses(c.id);
      else if(a.dataset.act==='cuenta-abrir')openClient(a.dataset.id);
      else if(a.dataset.act==='cuenta-ubic')openGeoQuick(a.dataset.id);
      else if(a.dataset.act==='cuenta-editar')openClientForm(a.dataset.id);
      else if(a.dataset.act==='cuenta-menu')openCuentaMenu(c.id);
      else if(a.dataset.act==='cuenta-add')openCuentaPicker(c.id,'agregar');
      else if(a.dataset.act==='cuenta-unir')openCuentaPicker(c.id,'unir');
      else if(a.dataset.act==='cuenta-quitar')quitarDeCuenta(c.id);
      else if(a.dataset.act==='saldar-da')saldarDeudaAnt(c.id);
      else if(a.dataset.act==='orden')openOrderForm({clientId:c.id});
      else if(a.dataset.act==='queue'){const cmd=clientQueueCmd(c);if(cmd)copyText(cmd,'Comando');else toast('Cargá la IP del cliente para armar la cola','bad');}
      else if(a.dataset.act==='ping')pingProbar(c,el);
      else if(a.dataset.act==='senal')openSenalCliente(c.id);
      else if(a.dataset.act==='suspender')suspenderCliente(c.id);
      else if(a.dataset.act==='reconectar')reconectarCliente(c.id);
      else if(a.dataset.act==='baja')openBaja(c.id);
      else if(a.dataset.act==='retiro-ok')confirmarRetiro(c.id);
      else if(a.dataset.act==='promesa')openPromesa(c.id);
      else if(a.dataset.act==='promesa-x')anularPromesa(c.id);
    });
  }});
}
/* ----- dar de baja sin que desaparezca hasta que se retiren los equipos en comodato ----- */
function bajaBlock(c){
  if(c.estado!=='baja')return '';
  const f=c.bajaFecha?' desde el '+esc(dmy(c.bajaFecha)):'',mot=c.bajaMotivo?' Motivo: '+esc(c.bajaMotivo)+'.':'';
  if(c.retiro==='pend')return `<div class="notice"><b>De baja${f}.</b>${mot} <b>Falta retirar los equipos en comodato.</b> El cliente sigue en la lista de «Todos» hasta que se confirme el retiro.</div>`;
  return `<div class="notice info"><b>De baja${f}.</b>${mot}${c.retiro==='ok'?' Equipos retirados'+(c.retiroFecha?' el '+esc(dmy(c.retiroFecha)):'')+'.':''} Lo encontrás en «Bajas».</div>`;
}
function openBaja(id){
  const c=S.clientes.get(id);if(!c)return;
  if(!can('editarClientes'))return toast('Tu perfil no puede editar clientes','bad');
  if(c.estado==='baja')return toast('Este cliente ya está de baja','bad');
  const b=billing(c),debe=b.aplica&&b.deuda>0;
  const html=`<form class="form" id="bjform" novalidate>
    <p>Vas a dar de baja a <b>${esc(c.nombre)}</b>. Deja de facturarse y de aparecer en los cobros.</p>
    ${debe?`<div class="notice bad">Debe ${esc(fmtMoney(b.deuda))}. Cobralo antes: al pasar a baja deja de figurar como deuda.</div>`:''}
    <div class="grid2">${F('Fecha de la baja','bj-fecha',`<input id="bj-fecha" type="date" value="${esc(todayStr())}">`)}${F('Motivo (opcional)','bj-mot','<input id="bj-mot" maxlength="120" placeholder="Se mudó, se pasó a otra empresa…">')}</div>
    <label class="per"><input id="bj-eq" type="checkbox" checked><span class="grow">Tiene equipos en comodato que hay que retirar<br><span class="small muted">El cliente <b>sigue apareciendo en la lista</b> (con el aviso «Baja · retirar equipo») hasta que confirmes que se retiraron.</span></span></label>
    ${can('crearOrdenes')?`<label class="per" id="bj-ord-box"><input id="bj-ord" type="checkbox" checked><span class="grow">Crear la orden de «Retiro de equipo»<br><span class="small muted">Queda sin asignar para que la tome un técnico.</span></span></label>`:''}
    <div class="actions"><button class="btn ghost" type="button" data-close>Cancelar</button><button class="btn danger" type="submit">Dar de baja</button></div></form>`;
  openModal({title:'Dar de baja',html,onMount(el){
    const eq=$('#bj-eq',el),ord=$('#bj-ord',el);
    if(ord)eq.addEventListener('change',()=>{ord.disabled=!eq.checked;if(!eq.checked)ord.checked=false;});
    $('#bjform',el).addEventListener('submit',async e=>{
      e.preventDefault();
      const fecha=$('#bj-fecha',el).value||todayStr(),conEq=eq.checked,btn=$('button[type=submit]',el);btn.disabled=true;
      try{
        await saveClient(c,{estado:'baja',bajaFecha:fecha,bajaMotivo:$('#bj-mot',el).value.trim(),retiro:conEq?'pend':'',retiroFecha:conEq?null:fecha,corteMora:null});
        if(conEq&&ord&&ord.checked){const cre=todayStr();await putItem('ordenes',orderShard(cre.slice(0,7)),newId(),{estado:'pendiente',creado:cre,mod:Date.now(),clientId:c.id,tipo:'retiro',tecnico:null,tecNombre:null,fecha:cre,prioridad:'normal',notas:'Retirar los equipos en comodato (baja del servicio).'});}
        toast(conEq?'Cliente de baja: falta retirar los equipos':'Cliente dado de baja');closeModal();
      }catch(err){btn.disabled=false;dbError(err);}
    });
  }});
}
async function confirmarRetiro(id){
  const c=S.clientes.get(id);if(!c||!bajaPend(c))return;
  if(!can('editarClientes'))return toast('Tu perfil no puede editar clientes','bad');
  if(!await askConfirm('¿Confirmás que ya se retiraron todos los equipos en comodato de '+c.nombre+'? Después deja de aparecer en «Todos» (se encuentra en «Bajas»).','Confirmar retiro'))return;
  try{await saveClient(c,{retiro:'ok',retiroFecha:todayStr()});toast('Equipos retirados: baja completa');closeModal();}catch(err){dbError(err);}
}
/* ----- probar la conexión (ping desde un router de la empresa) ----- */
/* una sola IPv4 válida (con /32 opcional); cualquier otra cosa, o varias IP juntas, no se puede probar */
function ipUnica(t){
  const m=String(t==null?'':t).trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/32)?$/);
  if(!m||m.slice(1).some(x=>Number(x)>255))return '';
  const ip=m.slice(1).map(Number).join('.');
  return ip==='0.0.0.0'||ip.startsWith('127.')?'':ip;
}
/* la IP de la ficha es un enlace: al tocarla se abre la página de la antena o del router del cliente (http://IP, desde la red de la empresa). Si hay varias IP, cada una es su enlace. */
function ipLinks(c){
  const ips=ipsDe(c);
  if(!ips.length||!can('abrirRouter'))return `<span class="mono">${esc(c.ip)}</span>`;
  return ips.map(ip=>`<a class="mono" href="http://${ip}" target="_blank" rel="noopener" title="Abrir la antena o el router">${ip}</a>`).join(' · ');
}
/* el router del cliente detrás de su antena: la IP es la de la antena y al router se entra por un puerto redirigido (http://IP:8080, :8888…).
   Con el puerto guardado en la ficha (Editar → «Puerto del router») sale un solo enlace; si no, en las antenas se ofrecen los dos que más se usan. En fibra la IP ya es la del router. */
function ipRouter(c){
  const ips=ipsDe(c);if(!can('abrirRouter')||ips.length!==1||c.estado==='baja')return '';
  const ip=ips[0],p=Number(c.rtPuerto)||0,lk=n=>`<a class="mono" href="http://${ip}:${n}" target="_blank" rel="noopener" title="Abrir el panel del router">${ip}:${n}</a>`;
  if(p>=1&&p<=65535)return lk(p);
  return c.tec==='wireless'?lk(8080)+' · '+lk(8888)+'<div class="hint">Probá cuál abre el panel del router y guardalo en Editar → Puerto del router.</div>':'';
}
/* ===== una IP no puede estar en dos clientes =====
   Los cortes automáticos y la cola del router trabajan por IP: si dos clientes comparten una, cortar a uno corta también al otro.
   La ficha de un cliente puede traer varias IP separadas por coma, espacio o punto y coma. Un cliente dado de baja ya no ocupa su IP (queda libre para el que lo reemplaza). */
const ipsDe=c=>String(c&&c.ip||'').split(/[\s,;]+/).map(ipUnica).filter(Boolean);
/* ¿qué otro cliente (que no esté de baja) ya tiene alguna de las IP del texto? → {c, ip} o null */
function ipOcupada(texto,idPropio){
  const mias=new Set(String(texto||'').split(/[\s,;]+/).map(ipUnica).filter(Boolean));
  if(!mias.size)return null;
  for(const x of S.clientes.values()){
    if(x.id===idPropio||x.estado==='baja')continue;
    for(const ip of ipsDe(x))if(mias.has(ip))return {c:x,ip};
  }
  return null;
}
/* los otros clientes (no de baja) que comparten alguna IP con este */
function ipCompartida(c){
  const mias=new Set(ipsDe(c)),out=[];
  if(!mias.size)return out;
  for(const x of S.clientes.values()){
    if(x.id===c.id||x.estado==='baja')continue;
    const ip=ipsDe(x).find(t=>mias.has(t));if(ip)out.push({c:x,ip});
  }
  return out;
}
/* IP que tienen dos o más clientes que no están de baja: [{ip, clientes:[…]}] ordenadas por IP */
function ipsRepetidas(){
  const m=new Map();
  for(const x of S.clientes.values()){
    if(x.estado==='baja')continue;
    for(const ip of new Set(ipsDe(x)))(m.get(ip)||m.set(ip,[]).get(ip)).push(x);
  }
  const ord=ip=>ip.split('.').map(n=>('00'+n).slice(-3)).join('.');
  return [...m.entries()].filter(([,l])=>l.length>1).map(([ip,clientes])=>({ip,clientes})).sort((a,b)=>ord(a.ip).localeCompare(ord(b.ip)));
}
const ipDeQuien=(o)=>(clientVisible(o.c)?o.c.nombre+(o.c.codigo?' (N° '+o.c.codigo+')':''):'otro cliente');
/* al abrir la ficha de un cliente con IP se avisa al servidor: el router pasa a consultar cada 10 s (en reposo lo hace una vez por minuto, para no gastar el cupo del plan gratis) y contesta enseguida cuando se toca «Probar conexión» */
let _pingArm=0;
function pingArmar(){const t=Date.now();if(t-_pingArm<90e3||!NET.online)return;_pingArm=t;NET.api('POST','/api/ping/armar',{},{noKick:true,timeout:8000}).catch(()=>{});}
function pingBlock(c){
  if(!can('ping')||c.estado==='baja')return '';
  const ip=ipUnica(c.ip);
  if(!ip)return `<div class="hint" id="png-box">Para probar la conexión, el cliente tiene que tener <b>una sola IP</b> cargada en su ficha.</div>`;
  pingArmar();
  return `<div class="card flat" id="png-box"><div class="head-row"><h3>Conexión</h3><button class="btn small" type="button" data-act="ping" id="png-btn">Probar conexión</button></div>
    <div id="png-out" class="hint" aria-live="polite">Un router de la empresa hace el ping a <span class="mono">${esc(ip)}</span> y te dice si responde. ${can('abrirRouter')?'Tocá la IP de arriba para abrir su antena o router.':''}</div></div>`;
}
/* tarjeta «Caídas» de la ficha: se pide al servidor al abrirla (son pocas filas) y solo se muestra si hay algo para mostrar (la ONU del cliente o su nodo medido) */
function caidasBlock(c){
  if(!(can('ubicacion')||can('red'))||c.estado==='baja'||!(/\S/.test(c.nodo||'')||c.equipo||/\d/.test(c.ip||'')))return '';
  return '<div class="card flat" id="cd-ficha" style="display:none"></div>';
}
async function caidasCargar(c,el){
  const box=$('#cd-ficha',el);if(!box)return;
  try{
    const d=await NET.api('GET','/api/olt/cliente/'+encodeURIComponent(c.id),undefined,{noKick:true,timeout:10000});
    if(!box.isConnected)return;
    const h=cdFichaHtml(d,c);if(!h)return;
    box.innerHTML=h;box.style.display='';
  }catch(err){/* sin conexión o sin permiso: la ficha sigue sin la tarjeta */}
}
const pingMs=v=>v==null?'':(v>=10?Math.round(v):Math.round(v*10)/10)+' ms';
/* cómo se cuenta el resultado: responde / responde con pérdidas / no responde */
function pingResultado(p){
  const sent=p.sent||0,rec=p.rec||0,quien=p.router&&S.role!=='tecnico'?' · desde '+esc(p.router):'',hora=p.hecho?' · '+pad(new Date(p.hecho).getHours())+':'+pad(new Date(p.hecho).getMinutes()):'';
  if(rec>=sent&&sent>0)return ['ok',`<b>Responde</b> · ${rec} de ${sent}${p.avg!=null?' · '+pingMs(p.avg):''}${quien}${hora}`];
  if(rec>0)return ['warn',`<b>Responde con pérdidas</b> · ${rec} de ${sent}${p.avg!=null?' · '+pingMs(p.avg):''}${quien}${hora}<br><span class="small">Contesta a veces: puede ser mala señal, interferencia o un equipo que se reinicia.</span>`];
  return ['bad',`<b>No responde</b> · 0 de ${sent}${quien}${hora}<br><span class="small">Puede estar apagado o sin luz, con el cable desconectado, o con el servicio cortado.</span>`];
}
async function pingProbar(c,el){
  const btn=$('#png-btn',el),out=$('#png-out',el);if(!btn||!out)return;
  const show=(cls,html)=>{out.className=cls?'notice '+cls:'hint';out.innerHTML=html;};
  btn.disabled=true;show('info','Pidiendo la prueba…');
  const alive=()=>el.isConnected&&document.body.contains(out);
  try{
    let p=(await NET.api('POST','/api/ping',{cid:c.id})).ping;
    const fin=Date.now()+100e3;
    while(alive()){
      if(p.estado==='hecho'){const [cls,html]=pingResultado(p);show(cls,html);break;}
      if(p.estado==='vencido'){show('warn','El router no contestó a tiempo. Probá de nuevo en un momento.');break;}
      if(Date.now()>fin){show('warn','Tarda más de lo normal. Probá de nuevo en un momento.');break;}
      show('info',p.estado==='toma'?'El router está haciendo el ping…':'Esperando al router… (puede tardar hasta un minuto)');
      await new Promise(r=>setTimeout(r,1500));
      if(!alive())break;
      p=(await NET.api('GET','/api/ping/'+encodeURIComponent(p.id))).ping;
    }
  }catch(err){if(alive())show('bad',esc(err.network?'No se pudo conectar. Revisá tu conexión e intentá de nuevo.':err.message));}
  if(alive())btn.disabled=false;
}
/* ----- cuenta unificada en la ficha ----- */
const veCuenta=()=>can('cobrar')||can('caja')||can('editarClientes');
function cuentaBlock(c){
  if(!veCuenta())return '';
  const ms=cuentaMiembros(c),ed=can('editarClientes');
  if(ms.length<2){
    return '';   /* un cliente suelto no muestra nada: el botón «Cuenta unificada» de arriba abre el menú */
  }
  const head=ms[0],verPrecio=can('precios')||can('cobrar')||can('caja'),bs=ms.map(m=>billing(m,false));
  const total=bs.reduce((s,b)=>s+(b.aplica?b.price:0),0),deuda=ms.reduce((s,m,i)=>s+(bs[i].aplica?bs[i].deuda:0),0);
  const rows=ms.map((m,i)=>`<div class="item" style="cursor:default;grid-template-columns:minmax(0,1fr)${m.id===c.id?';border-color:var(--accent-line)':''}"><div><div class="t" style="overflow-wrap:anywhere">${esc(m.nombre)}</div>
      <div class="s">${esc(m.dir||'Sin domicilio')}${m.loc?' · '+esc(m.loc):''}</div>
      <div class="s small">${esc(servicioTxt(m))}${verPrecio&&bs[i].aplica?' · '+esc(fmtMoney(bs[i].price))+'/mes':''}${hasGeo(m)?'':' · sin ubicación'}</div></div>
      <div class="tags">${m===head?'<span class="chip accent">Principal</span>':''}${estChip(m)}${verPrecio&&bs[i].aplica&&bs[i].deuda>0?`<span class="chip bad">Debe ${esc(fmtMoney(bs[i].deuda))}</span>`:''}</div>
      <div class="actions start" style="display:flex;flex-wrap:wrap;gap:6px">${m.id===c.id?'':`<button class="btn small" type="button" data-act="cuenta-abrir" data-id="${esc(m.id)}">Abrir</button>`}${can('ubicacion')?`<button class="btn small ghost" type="button" data-act="cuenta-ubic" data-id="${esc(m.id)}">${hasGeo(m)?'Cambiar ubicación':'Cargar ubicación'}</button>`:''}${can('editarClientes')?`<button class="btn small ghost" type="button" data-act="cuenta-editar" data-id="${esc(m.id)}">Editar domicilio</button>`:''}</div></div>`).join('');
  return `<div class="card flat"><div class="head-row"><h3>Cuenta unificada · ${esc(head.nombre)}</h3></div>
    <div class="hint">${ms.length} servicios. Se cobran juntos y sale un solo recibo. Cada servicio conserva su domicilio, su ubicación y su plan. Toda la cuenta sigue el ciclo ${cicloOf(head)} (${esc(cicloTxt(cicloOf(head)))}).${verPrecio?` Total por mes: <b>${esc(fmtMoney(total))}</b>${deuda>0?` · vencido: <b>${esc(fmtMoney(deuda))}</b>`:''}.`:''}</div>
    <div class="list" style="margin-top:8px">${rows}</div>
    ${ed?`<div class="actions start" style="margin-top:8px">${c===head?'<button class="btn small" type="button" data-act="cuenta-add">Sumar otro servicio a la cuenta</button>':'<button class="btn small ghost" type="button" data-act="cuenta-quitar">Sacar este servicio de la cuenta</button>'}</div>`:''}</div>`;
}
/* «Cuenta unificada» en un cliente que todavía no está en una cuenta: explica y ofrece los dos caminos */
function openCuentaMenu(id){
  const c=S.clientes.get(id);if(!c)return;
  if(!can('editarClientes'))return toast('Tu perfil no puede editar clientes','bad');
  openModal({title:'Cuenta unificada',html:`<p>Sirve para una empresa o una persona con <b>varias conexiones</b> (sucursales, locales, casa y negocio): se cobran juntas y sale <b>un solo recibo</b>. Cada conexión sigue siendo un cliente con su domicilio, su ubicación y su plan.</p>
    <p class="hint">Cargá cada conexión como un cliente aparte (cada una con su domicilio y ubicación) y después juntalas acá.</p>
    <div class="actions start" style="flex-direction:column;align-items:stretch;gap:10px">
      <button class="btn primary" type="button" id="cm-add"><span>Esta es la cuenta principal: sumarle conexiones<br><span class="small">${esc(c.nombre)} lleva el CUIT y el nombre en el recibo</span></span></button>
      <button class="btn" type="button" id="cm-unir"><span>Esta conexión pertenece a otra cuenta: elegir cuál</span></button>
      <button class="btn ghost" type="button" id="cm-volver">Volver</button></div>`,onMount(el){
    $('#cm-add',el).addEventListener('click',()=>openCuentaPicker(c.id,'agregar'));
    $('#cm-unir',el).addEventListener('click',()=>openCuentaPicker(c.id,'unir'));
    $('#cm-volver',el).addEventListener('click',()=>openClient(c.id));
  }});
}
/* guarda el cambio de cuenta y lo deja ya a la vista (la lista llega un instante después) */
async function cuentaGuardar(m,patch){
  await saveClient(m,patch);
  S.clientes.set(m.id,Object.assign({},m,patch,{mod:Date.now()}));dataChanged('clientes');
}
/* modo 'agregar': c es la cuenta principal y se elige el servicio que se suma · modo 'unir': c es el servicio y se elige la cuenta a la que va */
function openCuentaPicker(id,modo){
  const c=S.clientes.get(id);if(!c)return;
  if(!can('editarClientes'))return toast('Tu perfil no puede editar clientes','bad');
  const agregar=modo==='agregar',tiene=x=>(S.cuentaIdx.get(x.id)||[]).length>0;
  if(!agregar&&tiene(c))return toast('Este cliente es la cuenta principal de otros servicios: no puede pasar a otra cuenta','bad');
  if(agregar&&c.cuenta&&cuentaHead(c)!==c)return toast('Este servicio ya pertenece a otra cuenta','bad');
  const filter=x=>x.id!==c.id&&x.estado!=='baja'&&!x.cuenta&&(agregar?!tiene(x):true);
  openModal({title:agregar?'Sumar un servicio a la cuenta de '+c.nombre:'Unir '+c.nombre+' a una cuenta',html:`<p class="hint">${agregar?'Buscá el servicio (el nombre o parte del nombre) para sumarlo a esta cuenta.':'Buscá la cuenta principal (por ejemplo la de la empresa).'} Se cobran juntos y sale un solo recibo; cada servicio mantiene su domicilio y su ubicación.</p><div id="cu-pick"></div>
    <div class="actions"><button class="btn ghost" type="button" id="cu-volver">Volver</button></div>`,onMount(el){
    $('#cu-volver',el).addEventListener('click',()=>openClient(c.id));
    const pk=mountClientPicker($('#cu-pick',el),{filter,placeholder:agregar?'Buscar el servicio por nombre, calle o CUIT':'Buscar la cuenta por nombre o CUIT',onPick:async x=>{
      const m=agregar?x:c,h=agregar?c:x;
      const cambia=cicloOf(m)!==cicloOf(h);
      if(!await askConfirm(`${m.nombre} pasa a la cuenta de ${h.nombre}: se cobran juntos y sale un solo recibo.`+(cambia?` Su ciclo de cobro cambia del ${cicloOf(m)} al ${cicloOf(h)}, así que cambian sus fechas de vencimiento y de corte.`:''),'Unir a la cuenta'))return openClient(c.id);
      try{await cuentaGuardar(m,{cuenta:h.id});toast('Servicio sumado a la cuenta');openClient(h.id);}catch(err){dbError(err);}
    }});pk.focus();
  }});
}
async function quitarDeCuenta(id){
  const c=S.clientes.get(id);if(!c||!c.cuenta)return;
  const h=cuentaHead(c);
  if(!await askConfirm(`${c.nombre} deja la cuenta de ${h&&h!==c?h.nombre:'la empresa'}: vuelve a cobrarse y a recibir recibos por separado. Lo ya cobrado no cambia.`,'Sacar de la cuenta'))return openClient(id);
  try{await cuentaGuardar(c,{cuenta:null,ciclo:cicloOf(c)});toast('Servicio fuera de la cuenta');openClient(id);}catch(err){dbError(err);}   /* conserva el ciclo con el que venía cobrándose */
}
/* ----- deuda anterior en la ficha ----- */
function deudaAntBlock(c){
  const d=c.deudaAnt;if(!d||!(Number(d.m)>0)||!(can('cobrar')||can('caja')||can('precios')))return '';
  const rest=deudaAntRest(c),paid=deudaAntPagado(c);
  if(rest<=0)return `<div class="hint ok">Deuda anterior saldada: ${esc(fmtMoney(d.m))}${d.det?' · '+esc(d.det):''}.</div>`;
  return `<div class="notice"><b>Deuda anterior: ${esc(fmtMoney(rest))}</b><div class="small">${d.det?esc(d.det)+'. ':''}Debía ${esc(fmtMoney(d.m))}${paid>0?' y ya pagó '+esc(fmtMoney(paid)):''}. Va aparte de las mensualidades: no genera cortes.</div>
    <div class="actions start" style="margin-top:8px">${can('cobrar')?'<button class="btn small primary" type="button" data-act="cobrar-da">Cobrar deuda anterior</button>':''}${can('editarClientes')?'<button class="btn small" type="button" data-act="saldar-da">Dar por saldada</button>':''}</div></div>`;
}
async function saldarDeudaAnt(id){
  const c=S.clientes.get(id);if(!c||!c.deudaAnt)return;
  if(!await askConfirm(`Se da por saldada la deuda anterior de ${c.nombre} (faltan ${fmtMoney(deudaAntRest(c))}). No se registra ningún cobro: la deuda se perdona. ¿Seguro?`,'Dar por saldada'))return;
  try{await saveClient(c,{deudaAnt:Object.assign({},c.deudaAnt,{m:deudaAntPagado(c),s:todayStr()})});toast('Deuda anterior saldada');closeModal();}catch(e){dbError(e);}
}
/* ----- promesas de pago en la ficha ----- */
function promesaBlock(c,owes){
  const s=cutState(c),pr=promesaActual(c),hist=(Array.isArray(c.promesas)?c.promesas:[]).slice(-3).reverse();
  const vig=s.k==='promesa';
  return `<div><div class="head-row"><h3>Promesa de pago</h3><div class="actions start">${owes?`<button class="btn small primary" type="button" data-act="promesa">${vig?'Cambiar promesa':'Dar promesa de pago'}</button>`:''}${vig?'<button class="btn small ghost" type="button" data-act="promesa-x">Anular</button>':''}</div></div>
    ${hist.length?`<div class="tbl-wrap" style="margin-top:8px"><table><tbody>${hist.map(h=>`<tr><td class="nowrap">${dmy(h.f)}</td><td>${h.d} ${h.d===1?'día':'días'}, hasta el ${dmy(h.h)}${h.n?' · '+esc(h.n):''}</td><td class="right">${h.x?'<span class="chip">Anulada</span>':(h===pr&&vig?'<span class="chip warn">Vigente</span>':'')}</td></tr>`).join('')}</tbody></table></div>`:`<div class="hint">${owes?'No tiene promesas registradas.':'No tiene deuda: no necesita promesa.'}</div>`}</div>`;
}

function openGeoQuick(id){
  const c=S.clientes.get(id);if(!c)return;
  if(!can('ubicacion'))return toast('Tu perfil no puede cargar ubicaciones','bad');
  openModal({title:'Ubicación de '+c.nombre,html:`${geoFieldHTML(c)}
    <fieldset class="fgroup" style="border:0;padding:0;margin:12px 0 0"><legend>Domicilio</legend>
      <div class="grid2">${F('Calle y número','geo-dir',`<input id="geo-dir" autocomplete="off" maxlength="120" value="${esc(c.dir||'')}">`)}${F('Barrio o localidad','geo-loc',`<input id="geo-loc" autocomplete="off" maxlength="80" value="${esc(c.loc||'')}">`)}</div>
      <div class="hint">Si el cliente se mudó, al cargar la ubicación nueva se completa la dirección sola. Revisala antes de guardar.</div></fieldset>
    <div class="actions"><button class="btn ghost" type="button" data-close>Cancelar</button><button class="btn primary" type="button" id="geo-save">Guardar ubicación</button></div>`,onMount(el){
    const read=bindGeoField(el,{dir:'geo-dir',loc:'geo-loc',desde:hasGeo(c)?{lat:parseFloat(c.lat),lng:parseFloat(c.lng)}:null});
    $('#geo-save',el).addEventListener('click',async()=>{
      const g=read(),dir=$('#geo-dir',el).value.trim(),loc=$('#geo-loc',el).value.trim();
      if(g.invalid)return toast('Las coordenadas no son válidas','bad');
      if(!dir&&c.dir)return toast('Falta la calle y el número','bad');
      const patch={lat:g.empty?null:g.lat,lng:g.empty?null:g.lng};
      if(dir!==(c.dir||''))patch.dir=dir;
      if(loc!==(c.loc||''))patch.loc=loc;
      try{await saveClient(c,patch);toast(patch.dir!==undefined||patch.loc!==undefined?'Ubicación y domicilio guardados':'Ubicación guardada');closeModal();}catch(e){dbError(e);}
    });
  }});
}

/* ----- reporte del técnico (el texto de WhatsApp con NOMBRE / DNI / IP / PAGO) → datos del cliente y del cobro ----- */
const REP_KEYS={nombre:'nombre',nombreyapellido:'nombre',cliente:'nombre',dni:'dni',documento:'dni',cuit:'dni',cuil:'dni',ip:'ip',pago:'pago',tel:'tel',telefono:'tel',celular:'tel',cel:'tel',whatsapp:'tel',direccion:'dir',domicilio:'dir',dir:'dir',calle:'dir',localidad:'loc',barrio:'loc',plan:'plan'};
/* "65mil", "65 mil pesos", "$65.000", "65000" → 65000 */
function parseMonto(t){
  const m=String(t==null?'':t).match(/(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)\s*(mil\b|k\b)?/i);if(!m)return null;
  const s=m[1];let n;
  if(m[2])n=parseFloat(s.replace(',','.'))*1000;
  else if(/^\d{1,3}([.,]\d{3})+$/.test(s))n=parseFloat(s.replace(/[.,]/g,''));
  else n=parseFloat(s.replace(',','.'));
  return isFinite(n)&&n>0?Math.round(n):null;
}
function parsePago(t){
  const n=norm(t),monto=parseMonto(t);if(!monto)return null;
  return {monto,metodo:/transfer|cbu|alias/.test(n)?'transferencia':/mercado\s*pago/.test(n)?'mercadopago':'efectivo',
    concepto:/reconex/.test(n)?'otro':/reclamo|visita/.test(n)?'reclamo':'instalacion',nota:String(t).trim().slice(0,160)};
}
function parseReporte(txt){
  const out={};
  String(txt==null?'':txt).split(/\r?\n/).forEach(raw=>{
    const line=raw.replace(/^[^\p{L}\p{N}]+/u,'').trim();
    const m=line.match(/^(\p{L}[\p{L} .]{0,30}?)\s*[:：]\s*(.+)$/u);if(!m)return;
    const k=REP_KEYS[norm(m[1]).replace(/[^a-z]/g,'')];if(!k||out[k]!=null)return;
    out[k]=m[2].trim();
  });
  if(out.dni!=null)out.dni=fmtDoc(out.dni.replace(/\D/g,''));
  if(out.ip!=null){const ip=out.ip.match(/\d{1,3}(?:\.\d{1,3}){3}/);out.ip=ip?ip[0]:'';}
  if(out.pago!=null)out.pago=parsePago(out.pago);
  return out;
}
/* después de dar de alta con un reporte que traía pago: abre «Cobrar» ya completado (espera a que el cliente nuevo llegue a la lista) */
async function cobrarTrasAlta(id,pre){
  if(!can('cobrar')&&!can('cobrarCampo'))return toast('El reporte traía un pago de '+fmtMoney(pre.monto)+': que lo registre quien cobra','bad');
  for(let i=0;i<40&&!S.clientes.has(id);i++)await new Promise(r=>setTimeout(r,100));
  openCobro(id,null,pre);
}

/* ----- alta y edición ----- */
function nextCodigo(){let m=0;for(const c of S.clientes.values()){const n=parseInt(c.codigo,10);if(isFinite(n)&&n>m)m=n;}return String(m+1);}
const F=(label,id,inner,hint)=>`<div class="field"><label for="${id}">${label}</label>${inner}${hint?`<div class="hint">${hint}</div>`:''}</div>`;
const opt=(v,l,sel)=>`<option value="${esc(v)}"${sel?' selected':''}>${esc(l)}</option>`;
/* los cambios de un cliente solo pueden regir después de que empezó su situación actual (si no, se reescribiría el pasado) */
const cfVigMin=c=>{const hp=c&&Array.isArray(c.hp)?c.hp:[];return hp.length?addMonths(hp[hp.length-1].h,1):'';};
const sameExtras=(a,b)=>JSON.stringify([...(a||[])].sort())===JSON.stringify([...(b||[])].sort());
/* los nodos o torres que ya figuran en algún cliente, para elegirlos de una lista en vez de escribirlos (el mismo nodo escrito de dos maneras cuenta como uno) */
function nodosConocidos(){
  const m=new Map();
  for(const c of S.clientes.values()){
    const n=String(c.nodo||'').trim();if(!n)continue;
    const k=norm(n),e=m.get(k)||{};e[n]=(e[n]||0)+1;m.set(k,e);
  }
  return [...m.values()].map(e=>Object.entries(e).sort((a,b)=>b[1]-a[1])[0][0]).sort((a,b)=>norm(a).localeCompare(norm(b),'es',{numeric:true}));
}
const NODO_OTRO='__otro';
/* «Nodo o torre»: una lista para elegir, con «Otro» para escribir uno nuevo. El valor queda en el campo de texto #<pre>-nodo (visible solo con «Otro») */
function nodoFieldHTML(c,pre){
  const cur=String(c.nodo||'').trim(),lista=nodosConocidos(),conocido=cur&&lista.find(n=>norm(n)===norm(cur));
  const sel=cur?(conocido||NODO_OTRO):(lista.length?'':NODO_OTRO);
  return `<div class="field"><label for="${pre}-nodo-sel">Nodo o torre</label>
    <select id="${pre}-nodo-sel"><option value="">Sin definir</option>${lista.map(n=>opt(n,n,n===sel)).join('')}<option value="${NODO_OTRO}"${sel===NODO_OTRO?' selected':''}>Otro (escribirlo)…</option></select>
    <input id="${pre}-nodo" autocomplete="off" placeholder="Nombre del nodo o torre" value="${esc(cur)}"${sel===NODO_OTRO?'':' hidden'} style="margin-top:6px"></div>`;
}
function bindNodoField(el,pre){
  const s=$('#'+pre+'-nodo-sel',el),t=$('#'+pre+'-nodo',el);if(!s||!t)return;
  s.addEventListener('change',()=>{
    if(s.value===NODO_OTRO){t.hidden=false;t.value='';t.focus();}
    else{t.hidden=true;t.value=s.value;}
  });
}
/* «Plan que quiere el cliente» para el técnico: nombre y velocidad, sin precios */
function planPedidoHTML(c,pre){
  const pls=[...S.planes.values()].filter(p=>p.activo!==false||p.id===c.planId).sort((a,b)=>(a.bajada-b.bajada)||norm(a.nombre).localeCompare(norm(b.nombre)));
  return F('Plan que quiere el cliente',pre+'-plan',`<select id="${pre}-plan"><option value="">Todavía no eligió</option>${pls.map(p=>opt(p.id,p.nombre+' · '+planSpeed(p),p.id===c.planId)).join('')}</select>`,'Lo revisa la oficina antes de activar el servicio.');
}
function openClientForm(id,pre){   /* pre: datos de partida para un cliente nuevo (nombre, IP…), p. ej. desde una conexión del router */
  const old=id?S.clientes.get(id):null;
  const full=can('editarClientes');
  if(!full&&!can('ubicacion'))return toast('Tu perfil no puede editar clientes','bad');
  const alta=!old&&!full&&can('altaCampo');   /* técnico dando de alta una instalación ocasional en la calle */
  const comp=!full&&(alta||puedeCompletar(old));   /* técnico completando a un abonado nuevo */
  if(!old&&!full&&!alta)return toast('Tu perfil no puede dar de alta clientes','bad');
  const c=old||(alta?{estado:'pendiente'}:Object.assign({estado:'activo',alta:todayStr(),desde:addMonths(curMonth(),1),ciclo:1,codigo:nextCodigo()},full&&pre?pre:{}));
  const svcs=serviciosList().filter(s=>s.activo!==false||(c.extras||[]).includes(s.id));
  const guia=alta||comp||(full&&(!old||old.estado==='pendiente'))||(!!old&&GUIA_FORZAR===old.id);   /* instalación en marcha: la guía le va sugiriendo qué cargar según sea fibra o antena */
  const plans=[...S.planes.values()].filter(p=>p.activo!==false||p.id===c.planId).sort((a,b)=>(a.bajada-b.bajada)||(planNow(a)-planNow(b)));
  GUIA_FORZAR='';   /* vale solo para esta apertura */
  const html=`<form class="form" id="cform" novalidate>
    ${!old?'<div class="notice info" id="cf-dup" hidden></div>':''}
    ${guia?'<div class="notice info" id="cf-guia"></div>':''}
    ${alta?'<div class="hint">Queda como «por instalar» y se crea una orden de instalación a tu nombre. La oficina completa el plan y la facturación.</div>':''}
    ${!old&&full?`<details class="qsec" id="cf-rep"><summary>Completar con el reporte del técnico</summary><div class="form" style="margin-top:10px">
      ${F('Pegá el texto que mandó el técnico','cf-rep-txt','<textarea id="cf-rep-txt" rows="5" autocomplete="off" placeholder="NOMBRE: Ana Ester Paz&#10;DNI: 28354900&#10;IP: 10.20.43.9&#10;PAGO: (Efectivo) 65mil pesos"></textarea>')}
      <div class="actions start"><button class="btn small" type="button" id="cf-rep-go">Completar los datos</button></div><div class="hint" id="cf-rep-out"></div></div></details>`:''}
    ${comp?`<fieldset class="fgroup" style="border:0;padding:0;margin:0"><legend>Datos del abonado</legend>
      ${F('Nombre y apellido *','cf-nombre',`<input id="cf-nombre" value="${esc(c.nombre||'')}" autocomplete="off">`)}
      ${can('telefono')?`<div class="grid2">${F('Teléfono','cf-tel',`<input id="cf-tel" inputmode="tel" value="${esc(c.tel||'')}">`)}${F('Otro teléfono','cf-tel2',`<input id="cf-tel2" inputmode="tel" value="${esc(c.tel2||'')}">`)}</div>`:''}
      ${F('DNI / CUIT / CUIL','cf-dni',`<input id="cf-dni" class="mono" autocomplete="off" placeholder="28354900 o 27-23373806-4" value="">`,(c.dniOk?'<span id="cf-dni-h">✔ El DNI ya está cargado (este perfil no lo ve). Si no lo querés cambiar, dejalo vacío.</span>':'<span id="cf-dni-h">Pedíselo al cliente: se guarda en el sistema, pero este perfil no lo vuelve a ver. Un CUIT o CUIL se escribe con guiones.</span>'))}</fieldset>`:''}
    ${full?`<fieldset class="fgroup" style="border:0;padding:0;margin:0"><legend>Datos del cliente</legend>
      <div class="grid2">${F('Nombre y apellido *','cf-nombre',`<input id="cf-nombre" value="${esc(c.nombre||'')}" autocomplete="off">`)}${F('N° de cliente','cf-codigo',`<input id="cf-codigo" class="mono" value="${esc(c.codigo||'')}">`)}</div>
      <div class="grid2">${F('DNI / CUIT / CUIL','cf-dni',`<input id="cf-dni" class="mono" autocomplete="off" placeholder="28354900 o 27-23373806-4" value="${esc(fmtDoc(c.dni||''))}">`,'<span id="cf-dni-h">Un CUIT o CUIL se escribe con guiones: 27-23373806-4.</span>')}${F('Teléfono *','cf-tel',`<input id="cf-tel" inputmode="tel" value="${esc(c.tel||'')}" placeholder="3844 56-2605">`,'Con código de área, sin 0 ni 15. Se usa para WhatsApp.')}</div>
      ${F('Otro teléfono','cf-tel2',`<input id="cf-tel2" inputmode="tel" value="${esc(c.tel2||'')}">`)}</fieldset>`:''}
    <fieldset class="fgroup" style="border:0;padding:0;margin:0"><legend>Domicilio</legend>
      ${full||comp?`<div class="grid2">${F('Calle y número *','cf-dir',`<input id="cf-dir" value="${esc(c.dir||'')}">`)}${F('Barrio o localidad','cf-loc',`<input id="cf-loc" value="${esc(c.loc||'')}">`)}</div>`:''}
      ${F('Referencia para llegar','cf-ref',`<input id="cf-ref" value="${esc(c.ref||'')}" placeholder="Portón verde, frente a la plaza…">`)}
      ${geoFieldHTML(c)}</fieldset>
    <fieldset class="fgroup" style="border:0;padding:0;margin:0"><legend>Servicio</legend>
      ${full?`<div class="grid2">${can('verPlan')?F('Plan','cf-plan',`<select id="cf-plan"><option value="">Sin plan</option>${plans.map(p=>opt(p.id,`${p.nombre} · ${p.bajada}/${p.subida} Mbps · ${fmtMoney(planNow(p))}`,p.id===c.planId)).join('')}</select>`):'<input type="hidden" id="cf-plan" value="">'}${F('Estado','cf-estado',`<select id="cf-estado">${Object.entries(ESTADOS).map(([k,v])=>opt(k,v,k===c.estado)).join('')}</select>`)}</div>`:''}
      ${full&&svcs.length?`<div class="field"><label>Servicios adicionales</label><div class="list" id="cf-extras">${svcs.map(s=>`<label class="per"><input type="checkbox" data-extra="${esc(s.id)}"${(c.extras||[]).includes(s.id)?' checked':''}><span class="grow"><b>${esc(s.nombre)}</b>${s.activo===false?' <span class="small muted">(ya no se ofrece)</span>':''}</span>${can('precios')?`<b class="tnum">${fmtMoney(planNow(s))}</b>`:''}</label>`).join('')}</div><div class="hint">Son servicios como Multimedia. Si el cliente tiene otras conexiones a su nombre, se juntan desde su ficha con «Cuenta unificada».</div></div>`:''}
      ${full&&can('precios')?'<div class="hint" id="cf-total"></div>':''}
      ${full&&old?`<div class="notice info" id="cf-vig" hidden><div class="field"><label for="cf-vig-mes">Los cambios de plan, precio o servicios rigen desde</label><input id="cf-vig-mes" type="month" max="${curMonth()}" value="${curMonth()}"${cfVigMin(old)?` min="${cfVigMin(old)}"`:''}></div>
        <div class="hint">Los meses anteriores quedan como estaban: lo que ya pagó no se vuelve deuda.</div>
        <label class="per"><input id="cf-vig-fix" type="checkbox"><span class="grow">Es un error de carga: corregir todos los meses (descarta los precios anteriores de este cliente)</span></label></div>`:''}
      ${puedePlan(old)?planPedidoHTML(c,'cf'):''}
      ${guia?'<details class="qsec" id="cf-tecnicos" style="margin-bottom:10px"><summary>Usuario, IP, nodo, equipo y caja (corregir a mano)</summary><div class="form" style="margin-top:10px">':''}
      <div class="grid2">${F('Tecnología','cf-tec',`<select id="cf-tec"><option value="">Sin definir</option>${Object.entries(TECNOS).map(([k,v])=>opt(k,v,k===c.tec)).join('')}</select>`)}${F('Usuario (PPPoE o similar)','cf-usuario',`<input id="cf-usuario" class="mono" autocomplete="off" value="${esc(c.usuario||'')}">`)}</div>
      <div class="grid2">${F('IP del cliente','cf-ip',`<input id="cf-ip" class="mono" inputmode="decimal" autocomplete="off" placeholder="192.168.100.4" value="${esc(c.ip||'')}">`,'Es el target de su cola en MikroTik. <span id="cf-ip-h"></span>')}${nodoFieldHTML(c,'cf')}</div>
      ${can('abrirRouter')?F('Puerto del router (opcional)','cf-rtp',`<input id="cf-rtp" class="mono" inputmode="numeric" maxlength="5" autocomplete="off" placeholder="8080" value="${esc(c.rtPuerto||'')}">`,'Si el router del cliente está detrás de la antena: el puerto con el que se entra a su panel (8080, 8888, 80…). Vacío: en la ficha se ofrecen el 8080 y el 8888.'):''}
      ${F('Equipo (serie de ONU o MAC)','cf-equipo',`<input id="cf-equipo" class="mono" autocapitalize="characters" autocomplete="off" spellcheck="false" value="${esc(c.equipo||'')}">`,'Es el código de la etiqueta del equipo: la serie (TPLG…) o la MAC. <b>No</b> el nombre ni el modelo. <div id="cf-equipo-st" aria-live="polite"></div>')}
      ${can('red')?`<div class="notice info" id="cf-nap-antena" hidden></div><div class="fgroup" id="cf-nap-box">${napFieldHTML(c)}</div>`:''}
      ${guia?'</div></details>':''}</fieldset>
    ${full?`<fieldset class="fgroup" style="border:0;padding:0;margin:0"><legend>Facturación</legend>
      <div class="grid2">${F('Fecha de alta','cf-alta',`<input id="cf-alta" type="date" value="${esc(c.alta||'')}">`)}${F('Cobrar desde (mes)','cf-desde',`<input id="cf-desde" type="month" value="${esc(c.desde||'')}">`,'Nuevo instalado: dejá el mes siguiente. Cliente que ya existía y falta cargar: poné este mes para cobrarle desde ahora.')}</div>
      <div class="grid2">${F('Ciclo de cobro','cf-ciclo',`<select id="cf-ciclo"${old&&cuentaHead(old)!==old?' disabled':''}>${[1,2].map(n=>opt(n,'Ciclo '+n+': '+cicloTxt(n),cicloOf(c)===n)).join('')}</select>`,old&&cuentaHead(old)!==old?'Sigue el ciclo de la cuenta de '+esc(cuentaHead(old).nombre)+'. Para cambiarlo, cambialo en la cuenta principal.':'')}${old?'<div class="notice info" id="cf-ciclo-calc" hidden></div>':''}${F('Precio especial del plan (opcional)','cf-precio',`<input id="cf-precio" type="text" inputmode="decimal" autocomplete="off" value="${c.precio==null?'':esc(c.precio)}">`,'Reemplaza el precio del plan de internet; los servicios adicionales se suman aparte. <span id="cf-precio-h"></span>')}</div>
      <div class="grid2">${F('Deuda anterior que falta cobrar ($)','cf-da',`<input id="cf-da" type="text" inputmode="decimal" autocomplete="off" value="${deudaAntRest(c)?esc(deudaAntRest(c)):''}">`,'Lo que debía antes de empezar de cero. Va aparte: no genera cortes ni figura como moroso.')}${F('De qué meses','cf-dad',`<input id="cf-dad" autocomplete="off" placeholder="Octubre 2026" value="${esc(c.deudaAnt&&c.deudaAnt.det||'')}">`)}</div>
      ${isAdmin()?`<label class="per"><input id="cf-sc" type="checkbox"${c.sinCargo?' checked':''}><span class="grow"><b>Servicio sin cargo</b><br><span class="small muted">No paga ni genera deuda, figura «Al día» y nunca aparece para cortar. Para la casa del dueño, de la familia, etc.</span></span></label>
      <div id="cf-sc-box"${c.sinCargo?'':' hidden'}>${F('Motivo (opcional)','cf-scm',`<input id="cf-scm" autocomplete="off" maxlength="80" placeholder="Casa de Mauro" value="${esc(c.sinCargoMotivo||'')}">`,'Solo lo ves vos.')}
        ${old&&!old.sinCargo&&billing(old).deuda>0?`<div class="notice bad" id="cf-sc-warn" hidden>Hoy debe ${esc(fmtMoney(billing(old).deuda))}. Al marcarlo sin cargo, esa deuda deja de contarse.</div>`:''}
        <div class="hint">Si más adelante le sacás la marca, empieza a cobrarse desde ese mes: los meses anteriores no se le cobran.</div></div>`:''}
      ${F('Notas','cf-notas',`<textarea id="cf-notas">${esc(c.notas||'')}</textarea>`)}
      ${old?'<div class="hint">¿Tiene otras conexiones a su nombre (sucursales, otro local)? Se juntan desde su ficha, con el botón «Cuenta unificada»: se cobran juntas y sale un solo recibo.</div>':''}</fieldset>`:''}
    <div class="actions"><button class="btn ghost" type="button" data-close>Cancelar</button><button class="btn primary" type="submit">Guardar</button></div></form>`;
  openModal({title:old?'Editar cliente':'Nuevo cliente',html,onMount(el){
    bindNodoField(el,'cf');
    /* ¿ya hay fichas parecidas? Es una pista, no un freno: una misma persona puede tener varias conexiones (se juntan en una cuenta unificada) */
    let dupSel=null;
    const dupBox=$('#cf-dup',el);
    if(dupBox&&!old){
      let last='';
      const pinta=lista=>{
        if(dupSel){dupBox.hidden=false;dupBox.innerHTML=`<span><b>Otra conexión de ${esc(dupSel.nombre)}.</b>${dupSel.id&&full?' Se junta con su cuenta y se cobran juntas.':' La oficina la junta con su cuenta al activarla.'}</span> <button class="btn small ghost" type="button" id="dup-no">Quitar</button>`;
          $('#dup-no',dupBox).addEventListener('click',()=>{dupSel=null;last='';pinta(lista);});return;}
        if(!lista||!lista.length){dupBox.hidden=true;return;}
        dupBox.hidden=false;
        dupBox.innerHTML=`<div><b>Ya hay fichas parecidas.</b> Una misma persona puede tener varias conexiones; fijate si es la misma.</div>`+lista.map((m,i)=>`<div class="head-row" style="margin-top:6px"><div><div style="font-weight:700">${esc(m.nombre)}</div><div class="small muted">${esc(m.dir)}${m.loc?', '+esc(m.loc):''} · ${esc(ESTADOS[m.estado]||m.estado)} · coincide ${m.why.map(w=>({dni:'el documento',nombre:'el nombre',dir:'la dirección'})[w]).join(' y ')}</div></div><button class="btn small" type="button" data-dup="${i}">Es otra conexión de esta persona</button></div>`).join('')+'<div class="actions start" style="margin-top:8px"><button class="btn small ghost" type="button" id="dup-otro">Es otra persona</button></div>';
        $$('[data-dup]',dupBox).forEach(b=>b.addEventListener('click',()=>{const m=lista[Number(b.dataset.dup)];dupSel={id:m.id,nombre:m.nombre};pinta(lista);}));
        $('#dup-otro',dupBox).addEventListener('click',()=>{dupBox.hidden=true;});
      };
      const mira=async()=>{
        const nombre=v('cf-nombre')||'',dni=v('cf-dni')||'',dir=v('cf-dir')||'',key=nombre+'|'+dni+'|'+dir;
        if(key===last||dupSel)return;last=key;
        if(nombre.length<4&&docDigits(dni).length<7&&dir.length<6){dupBox.hidden=true;return;}
        try{const j=await NET.api('POST','/api/clientes/parecidos',{nombre,dni,dir},{noKick:true,timeout:8000});if(!dupSel)pinta(j.lista);}catch(e){/* sin señal: se sigue sin la pista */}
      };
      ['cf-nombre','cf-dni','cf-dir'].forEach(i=>{const n=$('#'+i,el);if(n)n.addEventListener('blur',mira);});
    }
    const read=bindGeoField(el,{dir:'cf-dir',loc:'cf-loc',desde:old&&hasGeo(old)?{lat:parseFloat(old.lat),lng:parseFloat(old.lng)}:null});const readNap=bindNapField(el,old&&old.id);bindGuia(el,old&&old.id);const v=i=>{const n=$('#'+i,el);return n?n.value.trim():undefined;};
    /* una antena no sale de una caja NAP: sin caja ni puerto. Si uno que ya era de antena figura en una, queda a la vista para poder sacarlo */
    const napBox=$('#cf-nap-box',el),tecIn=$('#cf-tec',el);
    const tecSync=()=>{
      const t=tecIn?tecIn.value:'',eq=$('label[for=cf-equipo]',el);
      if(eq)eq.textContent=t==='wireless'?'Equipo (MAC de la antena)':t==='fibra'?'Equipo (serie de la ONU)':'Equipo (serie de ONU o MAC)';
      if(!napBox)return;
      napBox.hidden=t==='wireless'&&!(old&&old.tec==='wireless'&&old.nap);
      const aviso=$('#cf-nap-antena',el);aviso.hidden=!(napBox.hidden&&old&&old.nap);
      if(!aviso.hidden)aviso.textContent='Una antena no sale de una caja NAP: al guardar queda libre '+(old.napPuerto?'el puerto '+old.napPuerto+' de ':'su lugar en ')+(redName(old.nap)||'la caja')+'.';
    };
    if(tecIn)tecIn.addEventListener('change',tecSync);
    tecSync();
    { const eqIn=$('#cf-equipo',el);if(eqIn)eqIn.addEventListener('input',()=>onuIdVivo(eqIn)); }   /* dice en el momento si el código está bien */
    bindMoney($('#cf-precio',el),$('#cf-precio-h',el));
    const cicSel=$('#cf-ciclo',el);if(old&&cicSel&&!cicSel.disabled){const calc=()=>{const n=$('#cf-ciclo-calc',el),r=cicloCambio(old,cicSel.value);n.hidden=!r;n.textContent=r?cicloCambioTxt(r):'';};cicSel.addEventListener('change',calc);}   /* al pasar de un ciclo al otro, calcula solo lo que corresponde ajustar */
    const scChk=$('#cf-sc',el);if(scChk){const sync=()=>{$('#cf-sc-box',el).hidden=!scChk.checked;const w=$('#cf-sc-warn',el);if(w)w.hidden=!scChk.checked;};scChk.addEventListener('change',sync);sync();}
    /* avisa mientras escribe si la IP ya la tiene otro cliente (una IP no puede estar en dos clientes) */
    const ipIn=$('#cf-ip',el),ipH=$('#cf-ip-h',el);
    if(ipIn&&ipH){const chk=()=>{const o=ipOcupada(ipIn.value,old&&old.id);ipH.className=o?'bad':'';ipH.textContent=o?'Ojo: la IP '+o.ip+' ya la tiene '+ipDeQuien(o)+'. No se puede guardar repetida.':'';};ipIn.addEventListener('input',chk);chk();}
    const docIn=$('#cf-dni',el),docH=$('#cf-dni-h',el);
    if(docIn&&docH){const dm0=docH.textContent,chk=()=>{const d=docDigits(docIn.value);docH.className='';docH.textContent=dm0;
      if(d.length===11){docH.className=cuitOk(docIn.value)?'ok':'bad';docH.textContent=cuitOk(docIn.value)?'CUIT o CUIL válido. Se guarda como '+fmtDoc(docIn.value)+'.':'El dígito verificador no coincide: revisá que no falte o sobre algún número.';}
      else if(d.length>8||(d.length&&d.length<7))docH.className='bad';};docIn.addEventListener('input',chk);docIn.addEventListener('blur',()=>{const f=fmtDoc(docIn.value);if(f!==docIn.value){docIn.value=f;chk();}});chk();}
    /* con el DNI (o CUIT/CUIL) escrito, busca el nombre completo y el domicilio en el padrón de ARCA: si el nombre está vacío lo completa solo, y si ya hay uno distinto ofrece usarlo.
       El domicilio es el FISCAL (puede ser el de antes): se completa solo si el campo está vacío, y el campo queda siempre editable; si ya hay otro escrito, solo se ofrece. */
    const nomIn=$('#cf-nombre',el),nomH=docH&&can('editarClientes')?docH.insertAdjacentElement('afterend',Object.assign(document.createElement('div'),{id:'cf-dni-nom',className:'hint',role:'status'})):null;
    const dirIn=$('#cf-dir',el),locIn=$('#cf-loc',el),dirH=nomH&&dirIn?dirIn.insertAdjacentElement('afterend',Object.assign(document.createElement('div'),{id:'cf-dir-arca',className:'hint',role:'status'})):null;
    if(docIn&&nomIn&&nomH){
      let tm=0,visto='',auto='',tk=0,autoDir='',autoLoc='';
      const poner=n=>{nomIn.value=n;auto=n;nomIn.dispatchEvent(new Event('input',{bubbles:true}));};
      const setDom=dm=>{dirIn.value=dm.dir;autoDir=dm.dir;dirIn.dispatchEvent(new Event('input',{bubbles:true}));
        if(locIn&&dm.loc&&(!locIn.value.trim()||locIn.value===autoLoc)){locIn.value=dm.loc;autoLoc=dm.loc;locIn.dispatchEvent(new Event('input',{bubbles:true}));}};
      const ponerDom=p=>{
        if(!dirH)return;dirH.className='hint';dirH.textContent='';dirH.onclick=null;
        const dm=p&&p.domicilio;
        if(!dm||!dm.dir){
          /* si el domicilio que había era uno puesto por ARCA para otra persona (nadie lo tocó), se saca: no es de ésta */
          if(autoDir&&dirIn.value===autoDir){dirIn.value='';autoDir='';dirIn.dispatchEvent(new Event('input',{bubbles:true}));if(locIn&&autoLoc&&locIn.value===autoLoc){locIn.value='';autoLoc='';locIn.dispatchEvent(new Event('input',{bubbles:true}));}}
          if(!dirIn.value.trim())dirH.textContent='ARCA no informa el domicilio de esta persona: cargalo a mano.';
          return;}
        const txt=dm.dir+(dm.loc?', '+dm.loc:'');
        if(!dirIn.value.trim()||dirIn.value===autoDir){setDom(dm);dirH.className='hint ok';dirH.textContent='✔ Domicilio completado desde ARCA: '+txt+'. Es el domicilio fiscal: si hoy vive en otro lado, cambialo acá mismo.';return;}
        if(norm(dirIn.value)===norm(dm.dir)){dirH.className='hint ok';dirH.textContent='✔ El domicilio coincide con ARCA.';return;}
        dirH.innerHTML='ARCA tiene otro domicilio (el fiscal, que puede ser el de antes): <button type="button" class="btn small" data-pd>'+esc(txt)+'</button>';
        dirH.onclick=e=>{if(!e.target.closest('[data-pd]'))return;setDom(dm);dirH.className='hint ok';dirH.textContent='✔ Domicilio completado desde ARCA: '+txt+'. Si hoy vive en otro lado, cambialo acá mismo.';};
      };
      const mostrar=(ps,d)=>{
        nomH.className='hint';nomH.textContent='';
        if(!ps.length){nomH.textContent='ARCA no tiene a nadie con ese '+(d.length===11?'CUIT/CUIL':'DNI')+'. Cargá el nombre a mano.';return;}
        const vacio=!nomIn.value.trim()||nomIn.value===auto;
        if(ps.length===1&&vacio){poner(ps[0].nombre);nomH.className='hint ok';nomH.textContent='✔ Nombre completado desde ARCA: '+ps[0].nombre+'. Revisalo con el cliente.';ponerDom(ps[0]);return;}
        if(ps.length===1&&norm(nomIn.value)===norm(ps[0].nombre)){nomH.className='hint ok';nomH.textContent='✔ El nombre coincide con ARCA.';ponerDom(ps[0]);return;}
        nomH.innerHTML=(ps.length===1?'ARCA dice:':'Hay '+ps.length+' personas con ese número, elegí una:')+ps.map((p,i)=>' <button type="button" class="btn small" data-pn="'+i+'">'+esc(p.nombre)+(ps.length>1?' ('+esc(p.doc)+')':'')+'</button>').join('');
        nomH.onclick=e=>{const b=e.target.closest('[data-pn]');if(!b)return;const p=ps[Number(b.dataset.pn)];poner(p.nombre);nomH.className='hint ok';nomH.textContent='✔ Nombre completado desde ARCA: '+nomIn.value+'.';ponerDom(p);};
      };
      const buscar=async d=>{
        if(d===visto)return;visto=d;const mi=++tk;nomH.className='hint';nomH.textContent='Buscando el nombre y el domicilio en ARCA…';if(dirH){dirH.className='hint';dirH.textContent='';dirH.onclick=null;}
        try{const r=await NET.api('GET','/api/padron?doc='+d,undefined,{noKick:true,timeout:30000});if(mi!==tk)return;mostrar(r.personas||[],d);}
        catch(e){if(mi!==tk)return;visto='';nomH.className='hint bad';nomH.textContent=(e&&e.message)||'No se pudo buscar el nombre en ARCA.';}
      };
      docIn.addEventListener('input',()=>{
        clearTimeout(tm);const d=docDigits(docIn.value);
        if(!(d.length===8||d.length===7||(d.length===11&&cuitOk(docIn.value)))){tk++;visto='';nomH.className='hint';nomH.textContent='';if(dirH){dirH.className='hint';dirH.textContent='';dirH.onclick=null;}return;}
        tm=setTimeout(()=>buscar(d),d.length===7?1200:300);
      });
    }
    const upd=()=>{const t=$('#cf-total',el);if(!t)return;const pv=v('cf-precio');t.textContent='Total por mes: '+fmtMoney(priceOf({planId:v('cf-plan')||null,precio:pv?num(pv):null,extras:$$('[data-extra]',el).filter(i=>i.checked).map(i=>i.dataset.extra)}));};
    const billChanged=()=>{
      if(!old||!full)return false;
      const pv=v('cf-precio'),ex=$$('[data-extra]',el);
      return (v('cf-plan')||null)!==(old.planId||null)||String(pv===''?'':num(pv))!==String(hasNum(old.precio)?Number(old.precio):'')||(ex.length&&!sameExtras(ex.filter(i=>i.checked).map(i=>i.dataset.extra),old.extras));
    };
    const vig=()=>{const b=$('#cf-vig',el);if(b)b.hidden=!billChanged();};
    ['cf-plan','cf-precio'].forEach(i=>{const n=$('#'+i,el);if(n){n.addEventListener('input',upd);n.addEventListener('change',upd);n.addEventListener('input',vig);n.addEventListener('change',vig);}});
    $$('[data-extra]',el).forEach(i=>{i.addEventListener('change',upd);i.addEventListener('change',vig);});upd();vig();
    let repPago=null;
    const repGo=$('#cf-rep-go',el);
    if(repGo)repGo.addEventListener('click',()=>{
      const r=parseReporte($('#cf-rep-txt',el).value),out=$('#cf-rep-out',el),got=[];
      const put=(id,val,label)=>{const n=$('#'+id,el);if(n&&val){n.value=val;n.dispatchEvent(new Event('input',{bubbles:true}));got.push(label);}};
      put('cf-nombre',r.nombre,'nombre');put('cf-dni',r.dni,'DNI');put('cf-ip',r.ip,'IP');put('cf-tel',r.tel,'teléfono');put('cf-dir',r.dir,'domicilio');put('cf-loc',r.loc,'localidad');
      if(r.plan){const pn=norm(r.plan).trim(),pl=plans.find(x=>norm(x.nombre).trim()===pn)||plans.find(x=>norm(x.nombre).includes(pn));
        if(pl){const sel=$('#cf-plan',el);sel.value=pl.id;sel.dispatchEvent(new Event('change',{bubbles:true}));got.push('plan');}}
      repPago=r.pago||null;
      if(!got.length&&!repPago){out.className='hint bad';out.textContent='No encontré datos. Pegá el texto con líneas como «NOMBRE: …», «DNI: …», «IP: …» y «PAGO: …».';return;}
      $('#cf-estado',el).value='activo';$('#cf-desde',el).value=addMonths(curMonth(),1);
      const falta=[['cf-tel','teléfono'],['cf-dir','calle y número']].filter(([i])=>!v(i)).map(x=>x[1]);
      const dup=[...S.clientes.values()].find(x=>(r.dni&&docDigits(x.dni)===docDigits(r.dni))||(r.ip&&x.ip===r.ip));
      out.className='hint'+(dup?' bad':'');
      out.textContent='Cargué: '+got.join(', ')+'. Quedó activo y empieza a cobrar en '+monthLabel(addMonths(curMonth(),1))+'.'
        +(repPago?' Pago detectado: '+(METODOS[repPago.metodo]||repPago.metodo).toLowerCase()+' '+fmtMoney(repPago.monto)+' ('+(CONCEPTOS[repPago.concepto]||repPago.concepto).toLowerCase()+'): al guardar se abre el cobro ya completado.':'')
        +(falta.length?' Falta completar: '+falta.join(' y ')+'.':'')
        +(dup?' Ojo: ya hay un cliente con ese '+(r.dni&&docDigits(dup.dni)===docDigits(r.dni)?'DNI o CUIT':'IP')+' ('+dup.nombre+').':'');
    });
    $('#cform',el).addEventListener('submit',async e=>{
      e.preventDefault();
      const g=read();if(g.invalid)return toast('Revisá las coordenadas','bad');
      const rtpEl=$('#cf-rtp',el),rtp=rtpEl?rtpEl.value.replace(/\s/g,''):'';if(rtp&&(!/^\d{1,5}$/.test(rtp)||Number(rtp)<1||Number(rtp)>65535)){const n=$('#cf-rtp',el);if(n)n.focus();return toast('Puerto del router: es un número del 1 al 65535 (por ejemplo 8080).','bad');}
      const patch={ref:v('cf-ref'),lat:g.empty?null:g.lat,lng:g.empty?null:g.lng,tec:v('cf-tec')||null,usuario:v('cf-usuario'),ip:v('cf-ip'),nodo:v('cf-nodo'),equipo:v('cf-equipo')};
      if(rtpEl)patch.rtPuerto=rtp?Number(rtp):null;   /* el campo solo existe con el permiso «abrirRouter» */
      /* el equipo tiene que ser el código de la etiqueta (serie o MAC), no el nombre o el modelo; si no se tocó, queda como estaba */
      if(patch.equipo&&patch.equipo!==String(old&&old.equipo||'').trim()){const k=onuIdCheck(patch.equipo);if(!k.ok){const dt=$('#cf-tecnicos',el);if(dt)dt.open=true;const n=$('#cf-equipo',el);if(n)n.focus();return toast('Equipo: '+k.msg,'bad');}patch.equipo=k.val;}
      /* una IP no puede estar en dos clientes: se frena al cambiarla o cargarla (si ya venía repetida de antes se informa en Clientes → IP repetida, y no impide guardar otros datos) */
      if(patch.ip&&(v('cf-estado')||(old&&old.estado)||'')!=='baja'){
        const nuevas=ipsDe({ip:patch.ip}).filter(t=>!old||!ipsDe(old).includes(t));
        const oc=nuevas.length?ipOcupada(nuevas.join(' '),old&&old.id):null;
        if(oc)return toast('La IP '+oc.ip+' ya la tiene '+ipDeQuien(oc)+'. Una IP no puede estar en dos clientes: revisala.','bad');
      }
      if(napBox&&napBox.hidden){if(old&&old.nap){patch.nap=null;patch.napPuerto=null;}}   /* pasó a antena: el puerto queda libre */
      else{const nf=readNap();if(nf){if(nf.bad)return toast(nf.bad,'bad');patch.nap=nf.nap;patch.napPuerto=nf.puerto;}}
      if(comp){
        if(!v('cf-nombre'))return toast('Falta el nombre','bad');
        if(alta&&!v('cf-dir'))return toast('Falta el domicilio','bad');
        Object.assign(patch,{nombre:v('cf-nombre'),dir:v('cf-dir'),loc:v('cf-loc')});
        if($('#cf-tel',el))Object.assign(patch,{tel:v('cf-tel'),tel2:v('cf-tel2')});   /* sin el permiso de teléfono el campo no está: guardar no puede borrarlo */
        if(v('cf-dni'))patch.dni=fmtDoc(v('cf-dni'));
      }
      if(puedePlan(old)&&$('#cf-plan',el))patch.planId=v('cf-plan')||null;   /* el técnico indica el plan de un abonado por instalar (el servidor no lo deja en otro caso) */
      if(full){
        if(!v('cf-nombre'))return toast('Falta el nombre','bad');
        if(!v('cf-dir'))return toast('Falta el domicilio','bad');
        if(!v('cf-tel'))return toast('Falta el teléfono','bad');
        const cod=v('cf-codigo');
        if(cod&&[...S.clientes.values()].some(x=>x.codigo===cod&&x.id!==(old&&old.id)))return toast('Ese N° de cliente ya existe','bad');
        const precio=v('cf-precio');
        if(precio!==''&&num(precio)===null)return toast('El precio especial no se entiende','bad');
        Object.assign(patch,{nombre:v('cf-nombre'),codigo:cod,dni:fmtDoc(v('cf-dni')),tel:v('cf-tel'),tel2:v('cf-tel2'),dir:v('cf-dir'),loc:v('cf-loc'),planId:v('cf-plan')||null,estado:v('cf-estado'),
          alta:v('cf-alta')||todayStr(),desde:v('cf-desde')||addMonths(curMonth(),1),ciclo:Number(v('cf-ciclo'))===2?2:1,precio:precio===''?null:num(precio),notas:v('cf-notas')});
        if(!old||(old.desde||'')!==patch.desde)patch.desdeOk=true;   /* eligió el mes a mano: no se le aplica el ajuste de los instalados de noviembre */
        if(!can('verPlan'))delete patch.planId;   /* sin el permiso no ve el plan: guardar la ficha no puede borrarlo */
      }
      if(full&&$('#cf-da',el)){
        const raw=v('cf-da'),n=raw===''?0:num(raw),det=v('cf-dad')||'';
        if(n===null||n<0)return toast('La deuda anterior no se entiende','bad');
        const was=old?deudaAntRest(old):0,wasDet=old&&old.deudaAnt&&old.deudaAnt.det||'';
        if(Math.abs(n-was)>0.004||det!==wasDet){
          const paid=old?deudaAntPagado(old):0;
          patch.deudaAnt=n>0||paid>0?{m:paid+n,det,f:(old&&old.deudaAnt&&old.deudaAnt.f)||todayStr()}:null;
        }
      }
      if(full&&$('#cf-sc',el)){   /* «sin cargo»: al sacarle la marca se cobra desde este mes, no desde la alta (no se le inventan meses viejos) */
        const sc=$('#cf-sc',el).checked;
        patch.sinCargo=sc?true:null;patch.sinCargoMotivo=sc?(v('cf-scm')||''):null;
        if(!sc&&old&&old.sinCargo&&patch.desde===(old.desde||todayStr().slice(0,7))&&patch.desde<todayStr().slice(0,7))patch.desde=todayStr().slice(0,7);
      }
      if(patch.estado&&patch.estado!=='suspendido')patch.corteMora=null;
      if(full&&$('#cf-extras',el))patch.extras=$$('[data-extra]',el).filter(i=>i.checked).map(i=>i.dataset.extra);
      if(old&&full&&billChanged()){
        const fix=$('#cf-vig-fix',el).checked,eff=$('#cf-vig-mes',el).value,min=cfVigMin(old);
        if(fix){if(Array.isArray(old.hp)&&old.hp.length)patch.hp=[];}   /* error de carga: los valores nuevos rigen en todos los meses, también los que tenían un precio anterior guardado */
        else{
          if(!/^\d{4}-\d{2}$/.test(eff)||eff>curMonth())return toast('Elegí desde qué mes rigen los cambios (este mes o uno anterior)','bad');
          if(min&&eff<min)return toast('Desde '+monthLabel(min)+' como mínimo: antes de eso ya figuran cambios anteriores','bad');
          if(!min||eff>min){   /* lo anterior queda como estaba hasta el mes previo */
            const h=addMonths(eff,-1),hp=(Array.isArray(old.hp)?old.hp:[]).filter(e=>e.h<h);
            hp.push({h,planId:old.planId||null,precio:hasNum(old.precio)?Number(old.precio):null,extras:Array.isArray(old.extras)?old.extras:[]});
            patch.hp=hp;
          }
        }
      }
      try{
        let nuevo=null;
        if(!old&&dupSel){
          const hd=dupSel.id&&full?cuentaHead(S.clientes.get(dupSel.id)):null;
          if(hd){patch.cuenta=hd.id;patch.ciclo=cicloOf(hd);}
          else patch.notas=(patch.notas?patch.notas+' · ':'')+'Posible otra conexión de «'+dupSel.nombre+'»: revisar la cuenta unificada.';
        }
        if(old)await saveClient(old,patch);
        else{const nid=newId();await putItem('clientes',clientShard(nid),nid,Object.assign({creado:Date.now(),mod:Date.now()},alta?{estado:'pendiente'}:{},patch));nuevo=nid;
          if(alta){const cre=todayStr(),t=tecById(S.tecId);await putItem('ordenes',orderShard(cre.slice(0,7)),newId(),{estado:'pendiente',creado:cre,mod:Date.now(),clientId:nid,tipo:'instalacion',tecnico:S.tecId||null,tecNombre:t?t.nombre:null,fecha:cre,prioridad:'normal',notas:'Instalación ocasional dada de alta en la calle.'+(dupSel?' Posible otra conexión de «'+dupSel.nombre+'».':'')});}}
        toast('Cliente guardado');closeModal();
        if(nuevo&&repPago)cobrarTrasAlta(nuevo,repPago);
      }catch(err){dbError(err);}
    });
  }});
}

/* ----- vista ----- */
VIEWS.clientes={
  mount(el){
    el.innerHTML=`<div class="toolbar"><div class="line"><input class="search" id="cl-q" type="search" placeholder="Buscar por nombre, N° de cliente, DNI o CUIT, teléfono, calle o usuario" autocomplete="off" aria-label="Buscar clientes" value="${esc(CL.q)}">
      ${can('editarClientes')||can('altaCampo')&&can('ubicacion')?'<button class="btn primary" type="button" id="cl-new">Nuevo cliente</button>':''}</div>
      <div class="seg" id="cl-seg"></div></div><div id="cl-ct"></div><div id="cl-count" class="hint"></div><div class="list" id="cl-list"></div>`;
    $('#cl-q',el).addEventListener('input',e=>{CL.q=e.target.value;CL.limit=50;this.update();});
    const nb=$('#cl-new',el);if(nb)nb.addEventListener('click',()=>openClientForm(null));
    $('#cl-seg',el).addEventListener('click',e=>{const b=e.target.closest('[data-f]');if(!b)return;CL.estado=b.dataset.f;CL.limit=50;this.update();});
    $('#cl-list',el).addEventListener('click',e=>{
      const b=e.target.closest('[data-open-client]');if(b)return openClient(b.dataset.openClient);
      if(e.target.closest('[data-more]')){CL.limit+=50;this.update();}
    });
    this.update();
  },
  update(){
    const seg=$('#cl-seg');if(!seg)return;
    consCardPedir();   /* consumo de 7 días y señal de las ONU para las tarjetas (una vez, con caché) */
    onlinePedir();     /* en línea / sin respuesta de cada cliente (ping), cada 90 s mientras está abierta la lista */
    /* IP en más de un cliente (no de baja): se informa acá, porque cortar a uno corta también al otro */
    const ipRep=can('editarClientes')||can('red')?ipsRepetidas():[],ipSet=new Set(ipRep.flatMap(r=>r.clientes.map(x=>x.id)));
    if(CL.estado==='iprep'&&!ipSet.size)CL.estado='todos';
    const hayLim=consCardVe()&&!!CCARD.por&&[...S.clientes.values()].some(consCardLim),hayMala=can('red')&&!!CCARD.sen&&CCARD.sen.size>0;
    const sinResp=[...S.clientes.values()].filter(onlineSinResp).length;
    if((CL.estado==='lim'&&!hayLim)||(CL.estado==='msen'&&!hayMala)||(CL.estado==='sinresp'&&!sinResp))CL.estado='todos';
    const fs=[['todos','Todos'],...(veEstado()?[['activo','Activos'],['suspendido','Suspendidos']]:[]),['pendiente','Por instalar'],['retirar','Equipos por retirar'],['nogeo','Sin ubicación']];
    if(veEstado())fs.push(['baja','Bajas']);
    if(can('red'))fs.push(['nonap','Sin caja NAP']);
    if(can('comodato')&&S.contratosOk)fs.push(['sincontrato','Sin contrato firmado']);
    if(can('contratosGestion')&&S.contratosOk)fs.push(['conrevision','Contrato en revisión']);
    if((can('cobrar')||can('caja')||can('precios'))&&[...S.clientes.values()].some(x=>x.sinCargo&&x.estado!=='baja'))fs.push(['sincargo','Sin cargo']);
    if(can('caja')||can('cobrar'))fs.splice(4,0,['deuda','Con deuda'],['instsaldo','Instalación sin cobrar'],['dant','Deuda anterior'],['c1','Ciclo 1'],['c2','Ciclo 2']);
    if(veServicios())serviciosList().filter(s=>s.activo!==false).forEach(s=>fs.push(['sv:'+s.id,s.nombre]));
    if(ipSet.size)fs.push(['iprep','IP repetida ('+ipSet.size+')']);
    if(hayLim)fs.push(['lim','Al límite del plan']);
    if(hayMala)fs.push(['msen','Con mala señal']);
    if(sinResp)fs.push(['sinresp','Sin respuesta ('+sinResp+')']);
    seg.innerHTML=fs.map(([k,l])=>`<button type="button" data-f="${k}" aria-pressed="${CL.estado===k}">${l}</button>`).join('');
    const filt=c=>{
      if(CL.estado==='todos')return c.estado!=='baja'||bajaPend(c);   /* una baja con equipos sin retirar sigue en la lista hasta que se confirme */
      if(CL.estado==='retirar')return bajaPend(c);
      if(CL.estado==='iprep')return ipSet.has(c.id);
      if(CL.estado==='nogeo')return c.estado!=='baja'&&!hasGeo(c);
      if(CL.estado==='lim')return consCardLim(c);
      if(CL.estado==='sinresp')return onlineSinResp(c);
      if(CL.estado==='msen')return c.estado!=='baja'&&!!CCARD.sen&&CCARD.sen.has(c.id);
      if(CL.estado==='sincontrato')return c.estado!=='baja'&&!ctVig(c.id)&&!ctRev(c.id);
      if(CL.estado==='conrevision')return !!ctRev(c.id);
      if(CL.estado==='sincargo')return !!c.sinCargo&&c.estado!=='baja';
      if(CL.estado==='nonap')return c.estado!=='baja'&&c.estado!=='pendiente'&&c.tec!=='wireless'&&!(c.nap&&S.red.has(c.nap));
      if(CL.estado==='deuda')return billing(c).vencidos>0;
      if(CL.estado==='dant')return deudaAntRest(c)>0;
      if(CL.estado==='instsaldo')return instDeuda(c)>0;
      if(CL.estado.startsWith('sv:'))return c.estado!=='baja'&&Array.isArray(c.extras)&&c.extras.includes(CL.estado.slice(3));
      if(CL.estado==='c1'||CL.estado==='c2')return c.estado!=='baja'&&cicloOf(c)===Number(CL.estado[1]);
      return c.estado===CL.estado;
    };
    const rows=searchClients(CL.q,filt);
    const cta=$('#cl-ct');if(cta){const n=can('contratosGestion')?ctPend():0;const ipN=ipSet.size?`<div class="notice bad" style="margin-bottom:8px"><b>Hay ${ipRep.length===1?'1 IP repetida':ipRep.length+' IP repetidas'} entre clientes.</b> El router no distingue a los dos: al cortar a uno se corta también al otro. Corregí la IP de uno de cada par.${CL.estado==='iprep'?ipRep.map(r=>`<div class="small" style="margin-top:4px"><span class="mono">${esc(r.ip)}</span>: ${r.clientes.map(x=>esc(x.nombre)+(x.codigo?' (N° '+esc(x.codigo)+')':'')+(x.estado==='suspendido'?', suspendido':'')).join(' y ')}</div>`).join(''):' <button class="btn small" type="button" id="cl-ip-go">Ver cuáles</button>'}</div>`:'';
      cta.innerHTML=ipN+(n?`<div class="notice info" style="margin-bottom:8px"><b>${n===1?'Hay 1 contrato esperando tu revisión':'Hay '+n+' contratos esperando tu revisión'}.</b> <button class="btn small" type="button" id="cl-ct-go">Revisar</button></div>`:(can('contratosGestion')?'<div class="actions start" style="margin-bottom:8px"><button class="btn small ghost" type="button" id="cl-ct-go">Contratos de comodato</button></div>':''));const g=$('#cl-ct-go');if(g)g.onclick=()=>openContratos();const ig=$('#cl-ip-go');if(ig)ig.onclick=()=>{CL.estado='iprep';CL.limit=50;this.update();};}
    $('#cl-count').textContent=!S.loaded.clientes?'Cargando…':(veTotales()||rows.length<=TOPE_CONTEO)?`${rows.length} ${rows.length===1?'cliente':'clientes'}`:'';   /* sin permiso, solo se cuenta una búsqueda corta */
    const list=$('#cl-list');
    if(!rows.length){
      list.innerHTML=!can('clientesTodos')&&!CL.q?'<div class="empty"><b>No tenés clientes asignados</b><span>Acá aparecen los clientes de tus órdenes abiertas.</span></div>':S.clientes.size?'<div class="empty"><b>Ningún cliente coincide</b><span>Probá con otra búsqueda o cambiá el filtro.</span></div>':`<div class="empty"><b>Todavía no hay clientes</b><span>${can('editarClientes')?'Cargá el primero o importá tu lista desde un archivo CSV en Ajustes.':'La oficina todavía no cargó clientes.'}</span></div>`;
      return;
    }
    list.innerHTML=rows.slice(0,CL.limit).map(clientRow).join('')+(rows.length>CL.limit?`<button class="btn more" type="button" data-more>Ver más${veTotales()?` (${rows.length-CL.limit})`:''}</button>`:'');
  }
};
