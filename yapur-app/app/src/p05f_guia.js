/* ===== Guía de instalación: según sea por fibra o por antena, le va diciendo al técnico qué falta y le sugiere nodo, PON e IP =====
   Las redes de YAPUR.NET: antenas por nodo (Central 192.168.100.X, FM 192.168.101.X, Bomberos 192.168.102.X, Leo 192.168.103.X)
   y fibra por PON (PON 1 → 10.20.41.X, PON 2 → 10.20.42.X … PON 8 → 10.20.48.X).
   Solo sugiere: nunca bloquea ni guarda nada por su cuenta (lo que elige se guarda con el «Guardar» de la ficha, con sus mismas validaciones). */
const GUIA_ANTENAS=[
  {k:'central',corto:'Central',nombre:'Central',red:'192.168.100.',re:/central/},
  {k:'leo',corto:'Leo',nombre:'NODO LEO',red:'192.168.103.',re:/(^|[^a-z])leo([^a-z]|$)/},
  {k:'fm',corto:'FM',nombre:'FM',red:'192.168.101.',re:/(^|[^a-z])fm([^a-z]|$)/},
  {k:'bomberos',corto:'Bomberos',nombre:'BOMBEROS',red:'192.168.102.',re:/bombero/}];
const GUIA_PONS=[1,2,3,4,5,6,7,8].map(n=>({k:'pon'+n,n,corto:'PON '+n,nombre:'PON_'+n+'_OLT_1',red:'10.20.4'+n+'.',re:new RegExp('^pon[ _-]?'+n+'([^0-9]|$)')}));
const GUIA_LEJOS=300;   /* metros: una caja más lejos que esto de la casa del cliente es raro (¿falta la de esa zona? ¿no estaba frente a ella?) */
const guiaZonas=tec=>tec==='fibra'?GUIA_PONS:GUIA_ANTENAS;
/* el nombre con el que ya figura ese nodo en los clientes (PON_7, Central…); si todavía no hay ninguno, el de siempre */
const guiaNombreNodo=z=>nodosConocidos().find(n=>z.re.test(norm(n)))||z.nombre;
/* qué zona (PON o nodo) dicen el nodo y la IP: {porNodo, porIp, z} */
function guiaZonaDe(tec,nodo,ip){
  const zs=guiaZonas(tec),nn=norm(nodo||'').trim(),ips=ipsDe({ip});
  const porNodo=nn?zs.find(x=>x.re.test(nn))||null:null,porIp=ips.length?zs.find(x=>ips.some(i=>i.startsWith(x.red)))||null:null;
  return {porNodo,porIp,z:porNodo||porIp};
}
/* La IP libre la calcula el SERVIDOR (POST /api/ip-libre): mira todas las fichas y, además, las IP que ven los routers en su última lista, porque hay clientes
   que ya andan con una IP y todavía no la tienen anotada en la ficha. Esta versión local es solo el plan B si el servidor no contesta: usa las fichas que ve la app
   (y solo con la lista completa de clientes: un técnico que ve apenas los de sus órdenes no puede saber cuáles están usadas). */
let GUIA_IP={};   /* red → {estado:'cargando'|'ok'|'error', ip, routers}; se vacía cada vez que se abre la ficha para que no sugiera una IP que ya se usó */
function guiaIpSug(red,ctx,draw){
  const e=GUIA_IP[red];
  if(e)return e;
  GUIA_IP[red]={estado:'cargando',ip:'',routers:0};
  NET.api('POST','/api/ip-libre',{red,id:ctx.selfId||''},{noKick:true,timeout:8000})
    .then(j=>{GUIA_IP[red]={estado:'ok',ip:String(j&&j.ip||''),routers:Number(j&&j.routers)||0};draw();})
    .catch(()=>{GUIA_IP[red]={estado:'error',ip:'',routers:0};draw();});
  return GUIA_IP[red];
}
/* el pedazo de la guía con la sugerencia de IP; btn/fila son los ayudantes de dibujo de guiaRender */
function guiaIpHTML(z,ctx,draw,btn,fila,etiqueta){
  const e=guiaIpSug(z.red,ctx,draw),et=etiqueta||'';
  if(e.estado==='cargando')return '<div class="small" style="margin-top:6px">Buscando una IP libre en '+esc(z.red)+'X…</div>';
  if(e.estado==='ok'){
    if(!e.ip)return '<div style="margin-top:6px"><b>No quedan IP libres en '+esc(z.red)+'X.</b></div>';
    return fila(btn('ip',e.ip,'Usar la IP libre '+e.ip+et))+'<div class="small">Miré las fichas'+(e.routers?(e.routers===1?' y la lista del router':' y las listas de los '+e.routers+' routers'):' (todavía no hay listas de routers)')+'.</div>';
  }
  const libre=guiaIpLibre(z.red,ctx.selfId);
  return libre?fila(btn('ip',libre,'Usar la IP libre '+libre+et))+'<div class="small">No pude consultar al servidor: es según las fichas que ve la app, y algunas no tienen IP. Confirmala en el router.</div>'
    :'<div class="small" style="margin-top:6px">No pude consultar las IP libres. Preguntale a la oficina cuál sigue libre.</div>';
}
function guiaIpLibre(red,selfId){
  if(!can('clientesTodos'))return '';
  const usados=new Set();
  for(const x of S.clientes.values()){
    if(x.id===selfId||x.estado==='baja')continue;
    for(const ip of ipsDe(x))if(ip.startsWith(red))usados.add(Number(ip.slice(red.length)));
  }
  for(let n=2;n<=254;n++)if(!usados.has(n))return red+n;
  return '';
}
/* de qué PON es una caja: lo dice el empalme del que cuelga (si el perfil lo ve) o, si no, la red de los clientes que ya tiene */
/* el PON que dice el nombre de una caja: «pon 41» es el PON 1 (la VLAN 41), «PON 3» es el 3; 0 si el nombre no dice */
function guiaPonDeNombre(t){
  const s=norm(String(t||'')),m=/(^|[^a-z0-9])pon[\s_-]*4([1-8])(?![0-9])/.exec(s)||/(^|[^a-z0-9])pon[\s_-]*([1-8])(?![0-9])/.exec(s);
  return m?Number(m[2]):0;
}
function guiaPonDeCaja(id){
  let p=redGet(id),vueltas=0;
  const dn=p?guiaPonDeNombre(p.nombre):0;
  if(dn)return dn;   /* el nombre que le puso quien la cargó («Caja 3/4 pon 41 Primaria») manda sobre lo que se dedujo */
  if(p&&Number.isInteger(p.pon)&&p.pon>=1)return p.pon;   /* el servidor (o la oficina) lo dejó anotado en la caja: lo ve cualquiera que vea la caja */
  while(p&&vueltas++<12){
    if(Array.isArray(p.pons)&&p.pons.length===1)return Number(p.pons[0])||0;
    p=p.padre?redGet(p.padre):null;
  }
  const cuenta={};
  for(const c of napClients(id))for(const ip of ipsDe(c)){const z=GUIA_PONS.find(x=>ip.startsWith(x.red));if(z)cuenta[z.n]=(cuenta[z.n]||0)+1;}
  const mejor=Object.entries(cuenta).sort((a,b)=>b[1]-a[1])[0];
  return mejor?Number(mejor[0]):0;
}
/* TODAS las cajas de un PON (con lugar primero, de la más cerca a la más lejos si se sabe dónde está la casa; las llenas al final) */
function guiaCajasPon(pn,from){
  const l=napCajas('',pn).l.map(({p,sinPon})=>{
    const u=napUsed(p.id),llena=!!(p.puertos&&u>=p.puertos);
    return {p,sinPon,u,llena,lib:p.puertos?Math.max(0,p.puertos-u):null,d:from&&hasGeo(from)&&hasGeo(p)?distM(from,p):null};
  });
  l.sort((a,b)=>(a.llena-b.llena)||((a.d!=null&&b.d!=null)?a.d-b.d:(a.d!=null?-1:(b.d!=null?1:redCmp(a.p,b.p)))));
  const rec=l.find(x=>!x.llena&&x.d!=null);
  if(rec)rec.rec=true;
  return l;
}
/* la lista de cajas para tocar: un renglón por caja con su nombre, la referencia, los puertos libres y la distancia */
function guiaCajasHTML(l,attr,act){
  return '<div class="gcajas">'+l.map(x=>{
    const r=napRef(x.p),pu=x.llena?'llena ('+x.u+'/'+x.p.puertos+')':x.lib!=null?x.lib+(x.lib===1?' puerto libre':' puertos libres')+' de '+x.p.puertos:x.u+(x.u===1?' cliente':' clientes');
    return '<button type="button" class="gcaja'+(x.rec?' rec':'')+(x.llena?' llena':'')+'" data-'+attr+'="'+act+'" data-v="'+esc(x.p.id)+'"'+(x.llena?' disabled':'')+'><span class="gc-n">'+esc(x.p.nombre)+'</span>'+(r?'<span class="gc-r">'+esc(r)+'</span>':'')+
      '<span class="gc-i">'+(x.rec?'<b>La más cercana</b> · ':'')+esc(pu)+(x.d!=null?' · a '+esc(fmtDist(x.d)):'')+(x.sinPon?' · sin PON asignado':'')+'</span></button>';
  }).join('')+'</div>';
}
/* los puertos de la caja para tocar (los usados, apagados); null si la caja no dice cuántos puertos tiene */
function guiaPuertosHTML(nap,selfId,attr,act){
  const max=Number(nap&&nap.puertos)||0;
  if(!(max>=1&&max<=32))return null;
  const usados=new Set(napClients(nap.id).filter(c=>c.id!==selfId).map(c=>parseInt(c.napPuerto,10)).filter(n=>n>=1));
  let h='<div class="gpuertos">';
  for(let i=1;i<=max;i++)h+=usados.has(i)?'<button type="button" class="gpuerto usado" disabled><b>'+i+'</b><small>ocupado</small></button>':'<button type="button" class="gpuerto" data-'+attr+'="'+act+'" data-v="'+i+'"><b>'+i+'</b><small>libre</small></button>';
  return h+'</div>';
}
/* La IP se pide recién en la casa del cliente, con la ONU (o la antena) conectada: la orden de instalación está «en curso» (tocó «Llegué, empiezo») o se está terminando */
const GUIA_TIPOS=['instalacion','falla','visita'];   /* órdenes donde el técnico está en el domicilio: la guía le va pidiendo lo que falta */
let GUIA_FORZAR='';   /* ficha abierta desde «Completar» de una orden: muestra la guía aunque el cliente ya esté activo */
/* la instalación de fibra en marcha de este cliente: ella lleva el paso a paso (casa, caja, tendido, potencia, ONU, IP), la ficha no se salta etapas */
function guiaOrdenPasos(cid){
  const c=cid?S.clientes.get(cid):null;
  if(!c)return null;
  const o=[...S.ordenes.values()].find(x=>x.clientId===cid&&x.tipo==='instalacion'&&x.estado==='en_curso');
  return o&&typeof pasosAplican==='function'&&pasosAplican(c,o)?o:null;
}
const guiaEnCasa=cid=>!!cid&&[...S.ordenes.values()].some(o=>o.clientId===cid&&GUIA_TIPOS.includes(o.tipo)&&o.estado==='en_curso');
const guiaFibra=c=>c.tec==='fibra'||(!c.tec&&!guiaVacio(c.equipo));
const guiaPotHoy=c=>(Array.isArray(c.hist)?c.hist:[]).some(h=>h&&h.t==='potencia'&&h.f===todayStr());
/* Datos del cliente que conviene tener cargados al terminar la instalación: [clave, qué hacer, ¿falta?, campo de la ficha, texto del botón].
   Cada perfil ve solo los que puede cargar (guiaCampos): el técnico no ve el DNI ni el plan, por ejemplo. */
const guiaVacio=v=>!String(v==null?'':v).trim();
/* El código de la ONU (su serie) o su MAC, validado. Los técnicos escribían cualquier cosa (el nombre del equipo, «0»…) y entonces la oficina no podía levantar la ONU ni la lectura de la OLT la reconocía.
   Una serie GPON son 4 letras del fabricante + 8 caracteres hexadecimales (TPLGC70AD1B2); una MAC son 12 hexadecimales (08:8A:F1:C6:E6:40); algunos equipos muestran la serie en 16 hexadecimales.
   soloMac: en la carga guiada del técnico se pide directamente la MAC (el servidor ya cruza la MAC con la serie de la OLT: terminan igual).
   Devuelve {ok, val (el código ya ordenado: mayúsculas, la MAC con dos puntos), tipo, msg (qué corregir)}. */
function onuIdCheck(v,soloMac){
  const raw=String(v==null?'':v).trim().toUpperCase(),h=raw.replace(/[\s:.\-_]/g,''),que=soloMac?'la MAC':'el código';
  if(!h)return {ok:false,val:'',msg:soloMac?'Escribí la MAC de la etiqueta.':'Escribí el código que figura en la etiqueta del equipo.'};
  if(/^[0-9A-F]{12}$/.test(h))return {ok:true,val:h.match(/../g).join(':'),tipo:'MAC'};
  if(!soloMac&&(/^[A-Z]{4}[0-9A-F]{8}$/.test(h)||/^[0-9A-F]{16}$/.test(h)))return {ok:true,val:h,tipo:'serie'};
  if(/[^0-9A-Z]/.test(h))return {ok:false,val:h,msg:'Solo van letras y números, sin símbolos.'};
  /* un nombre o modelo: muchas letras que no son hexadecimales (G a Z) después de las 4 del principio, o solo letras */
  if((h.slice(4).match(/[G-Z]/g)||[]).length>=3||(h.length>=6&&!/[0-9]/.test(h)))return {ok:false,val:h,msg:'Eso parece el nombre o el modelo del equipo. Escribí '+(soloMac?'la MAC':'la serie o la MAC')+' de la etiqueta.'};
  if(soloMac&&/^[A-Z]{4}[0-9A-F]{8}$/.test(h))return {ok:false,val:h,msg:'Esa es la serie. Escribí la MAC, que tiene 12 letras y números.'};
  if(h.length<12)return {ok:false,val:h,msg:(12-h.length===1?'Falta 1 carácter':'Faltan '+(12-h.length)+' caracteres')+': '+que+' tiene 12 letras y números.'};
  if(h.length>12)return {ok:false,val:h,msg:(h.length-12===1?'Sobra 1 carácter':'Sobran '+(h.length-12)+' caracteres')+': '+que+' tiene 12 letras y números.'};
  return {ok:false,val:h,msg:'Hay algún carácter mal: la MAC solo tiene números y letras de la A a la F. ¿Escribiste una O en lugar de un 0, o una I en lugar de un 1?'};
}
/* ¿son la misma ONU? La MAC de la etiqueta (…4F) y la serie que ve la OLT (…48) no terminan igual: la serie es la MAC base (los 3 últimos bits en cero). Igual que en el servidor (onuIgual). */
const onuMisma=(a,b)=>{
  const x=String(a||'').toUpperCase().replace(/[^0-9A-Z]/g,''),y=String(b||'').toUpperCase().replace(/[^0-9A-Z]/g,'');
  if(x.length<8||y.length<8)return false;
  if(x.slice(-8)===y.slice(-8))return true;
  const mac=k=>/^[0-9A-F]{12}$/.test(k),fin=k=>{const t=k.slice(-8);return /^[0-9A-F]{8}$/.test(t)?t.slice(0,6)+(parseInt(t.slice(6),16)&0xF8).toString(16).padStart(2,'0'):t;};
  return (mac(x)||mac(y))&&fin(x)===fin(y);
};
/* Si en el comodato se carga una ONU nueva (que no es la que figura en «Equipo»), el campo «Equipo» pasa a ser la nueva: es el que usa el lector de la OLT; si no, seguía leyendo la ONU vieja. */
function onuEquipoDeComodato(c,list,prev){
  const nu=(list||[]).find(r=>r.t==='ONU'&&r.s&&onuIdCheck(r.s).ok&&!(prev||[]).some(p=>onuMisma(p.s,r.s)));
  return nu&&!onuMisma(c.equipo,nu.s)?{equipo:onuIdCheck(nu.s).val}:{};
}
const onuIdHint=(v,soloMac)=>{const k=onuIdCheck(v,soloMac);return k.ok?'✔ <b class="mono">'+esc(k.val)+'</b>':esc(k.msg);};
/* mientras escribe: dice en el momento si el código está bien o qué falta */
function onuIdVivo(inp,soloMac){
  const st=inp&&document.getElementById(inp.id+'-st');if(!st)return;
  const vacio=!inp.value.trim(),k=onuIdCheck(inp.value,soloMac);
  st.className='hint'+(vacio||k.ok?'':' bad');st.innerHTML=vacio?'':onuIdHint(inp.value,soloMac);
}
/* la carga guiada del técnico: una frase y el campo de la MAC */
const onuIdPasosHTML=(id,valor)=>`<p>Mirá la etiqueta de atrás de la ONU y escribí la <b>MAC</b> (12 letras y números).</p>
  <div class="field"><label for="${id}">MAC de la ONU</label><input id="${id}" class="mono" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="30" placeholder="08:8A:F1:C6:E6:40" value="${esc(valor||'')}"><div class="hint${valor&&!onuIdCheck(valor,true).ok?' bad':''}" id="${id}-st" aria-live="polite">${valor?onuIdHint(valor,true):''}</div></div>`;
const GUIA_CLI=[
  ['geo','geolocalizar al cliente',(c)=>!hasGeo(c),'cf-geo','Ubicación'],
  ['tel','cargar el teléfono',(c)=>guiaVacio(c.tel),'cf-tel','Teléfono'],
  ['dir','cargar la calle y el número',(c)=>guiaVacio(c.dir),'cf-dir','Calle y número'],
  ['plan','elegir el plan',(c)=>!c.planId,'cf-plan','Plan'],
  ['dni','cargar el DNI',(c)=>guiaVacio(c.dni)&&!c.dniOk,'cf-dni','DNI'],   /* dniOk: el técnico no recibe el DNI, solo si ya está cargado */
  ['equipo','cargar la serie de la ONU',(c,casa)=>casa&&c.tec==='fibra'&&!onuIdCheck(c.equipo).ok,'cf-equipo','Serie de la ONU'],
  ['pot','anotar la potencia de la ONU',(c,casa)=>casa&&guiaFibra(c)&&!guiaVacio(c.equipo)&&!guiaPotHoy(c),'','Potencia']
];
/* qué datos del cliente puede cargar este perfil: con la ficha abierta, los campos que el formulario muestra; en la tarjeta de la orden, según los permisos */
function guiaCampos(el,c){
  const full=can('editarClientes'),h=i=>!!(el&&$('#'+i,el)),k=['geo','equipo'];
  if(el?h('cf-tel'):(full||can('telefono')))k.push('tel');
  if(el?h('cf-dir'):(full||puedeCompletar(c)))k.push('dir');
  if(full&&(el?h('cf-plan'):can('verPlan')))k.push('plan');
  if(el?h('cf-dni'):(full||puedeCompletar(c)))k.push('dni');
  if(!el)k.push('pot');   /* la potencia se anota al terminar la orden: la tarjeta lo recuerda */
  return k;
}
const guiaFaltanCliente=(c,campos,casa)=>GUIA_CLI.filter(x=>campos.includes(x[0])&&x[2](c,casa));
/* qué le falta a un cliente que se está instalando (c: tec, nodo, ip, nap, napPuerto, y con campos también tel, dir, lat/lng…); conCaja: el perfil puede cargar la caja; conIp: ya es momento de pedir la IP;
   campos: qué datos del cliente se piden además de los técnicos (sin ellos, solo lo técnico) */
function guiaFaltan(c,conCaja,conIp,campos){
  const f=[];
  if(!c.tec)f.push('definir si es por fibra o por antena');
  else if(c.tec==='fibra'){
    if(conCaja&&!c.nap)f.push('designar la caja NAP');
    else if(conCaja){
      const p=redGet(c.nap);
      if(p&&!hasGeo(p))f.push('geolocalizar la caja');
      if(!c.napPuerto)f.push('elegir el puerto de la caja');
    }
    if(!String(c.nodo||'').trim())f.push('elegir el PON');
  }else if(!String(c.nodo||'').trim())f.push('elegir el nodo al que apunta la antena');
  if(campos)for(const x of guiaFaltanCliente(c,campos,conIp))f.push(x[1]);
  if(conIp&&c.tec&&!ipsDe(c).length)f.push('cargar la IP');
  return f;
}
/* los primeros puertos sin usar de una caja (sin contar al propio cliente): el técnico toca uno en vez de escribirlo */
function guiaPuertosLibres(napId,selfId,max){
  const p=napId?redGet(napId):null;
  if(!p||!p.puertos)return null;
  const usados=new Set(napClients(napId).filter(c=>c.id!==selfId).map(c=>parseInt(c.napPuerto,10)).filter(n=>n>=1)),libres=[];
  for(let i=1;i<=p.puertos&&libres.length<(max||4);i++)if(!usados.has(i))libres.push(i);
  return {libres,llena:!libres.length&&usados.size>=p.puertos};
}
/* Lo mínimo que tiene que estar cargado para que un TÉCNICO dé por hecha una instalación: fibra o antena, caja y puerto, serie de la ONU, ubicación, teléfono, calle y DNI.
   El nodo (PON), la IP de una antena y la potencia se piden en el mismo formulario de «Terminar orden» y ahí se exigen. La oficina puede cerrarla igual: sabe lo que hace. */
function ordInstFalta(c,o){
  if(!c||!o||o.tipo!=='instalacion'||can('editarClientes'))return [];
  return guiaFaltan(c,can('red'),true,guiaCampos(null,c).filter(k=>k!=='pot'))
    .filter(x=>x!=='geolocalizar la caja'&&x!=='cargar la IP'&&x!=='elegir el PON'&&x!=='elegir el nodo al que apunta la antena');
}
/* el aviso de la tarjeta de una orden de instalación abierta */
function guiaOrdenHTML(c,o){
  if(!c||!(can('editarClientes')||can('ubicacion')))return '';
  const enCasa=o.estado==='en_curso',f=guiaFaltan(c,can('red'),enCasa,guiaCampos(null,c));
  if(!f.length)return '';
  const t=enCasa?'Antes de terminar':o.tipo==='instalacion'?'Antes de instalar':'Aprovechá la visita';
  return `<div class="notice info" data-guia-orden><div><b>${t}:</b> falta ${f.map(esc).join(', ')}.</div><button class="btn block" type="button" data-oact="guia" style="margin-top:8px">Completar</button></div>`;
}
/* baja la ficha recién abierta hasta la guía (queda varias pantallas abajo y en el celular no se veía) */
function guiaMostrar(){
  const g=$('#cf-guia'),caja=g&&g.closest('.sheet-body');
  if(caja)caja.scrollTop+=g.getBoundingClientRect().top-caja.getBoundingClientRect().top-8;
}

/* el PON de la caja más cercana a la casa que tenga ubicación y PON conocido: {p,n,d} */
function guiaPonCerca(from){
  if(!from||!hasGeo(from))return null;
  let best=null;
  for(const p of redList()){
    if(p.tipo!=='nap'||!hasGeo(p))continue;
    const n=guiaPonDeCaja(p.id);if(!n)continue;
    const d=distM(from,p);
    if(!best||d<best.d)best={p,n,d};
  }
  return best;
}
/* Los datos del cliente que todavía faltan, con un botón para ir al campo (la ubicación se toma con el GPS) */
function guiaDatosHTML(fc,btn,fila){
  return fc.length
    ?'<div><b>Datos del cliente</b></div><div class="small" style="margin-top:4px">Falta: '+fc.map(x=>esc(x[1])).join(', ')+'.</div>'+fila(fc.map(x=>x[0]==='geo'?btn('cli-gps','','Estoy en la casa: tomar la ubicación',true):btn('ir',x[3],x[4])).join(''))
    :'<div class="small">✔ Datos del cliente completos.</div>';
}
/* La guía de la ficha lleva de a UN paso por vez: arriba una tira con los pasos (lo ya hecho, resumido; tocarlo permite cambiarlo) y abajo solo lo que toca.
   Cada paso se da por hecho mirando lo que ya hay en la ficha, así que al abrirla siempre muestra el próximo que falta, y al elegir algo aparece el siguiente solo. */
function guiaRender(el,ctx){
  const box=$('#cf-guia',el);if(!box)return;
  const draw=()=>guiaRender(el,ctx);
  const g=i=>{const n=$('#'+i,el);return n?n.value.trim():'';};
  const tec=g('cf-tec'),nodo=g('cf-nodo'),ip=g('cf-ip'),napSel=$('#cf-nap',el),nap=napSel?napSel.value:'',pu=g('cf-nap-puerto'),equipo=g('cf-equipo');
  const btn=(act,v,txt,on)=>`<button class="btn small${on?' primary':''}" type="button" data-g="${act}" data-v="${esc(v)}">${esc(txt)}</button>`;
  const fila=h=>`<div class="actions start" style="margin-top:8px">${h}</div>`;
  const enCasa=!!(ctx.verIp||guiaEnCasa(ctx.selfId)),full=can('editarClientes'),fib=tec==='fibra';
  const gp0=$('#cf-geo',el),cc=gp0?parseCoords(gp0.value):null,from=cc&&hasGeo(cc)?cc:null;
  const d={tec,nodo,ip,tel:g('cf-tel'),dir:g('cf-dir'),dni:g('cf-dni'),dniOk:!!((S.clientes.get(ctx.selfId)||{}).dniOk),planId:g('cf-plan'),equipo,lat:cc?cc.lat:null,lng:cc?cc.lng:null};
  let fc=guiaFaltanCliente(d,guiaCampos(el,null),enCasa);
  const pasos=[];let fin=null;
  if(!tec){
    pasos.push({k:'tec',t:'Tecnología',ok:false,res:'',body:()=>'<div><b>¿La instalación es por fibra o por antena?</b></div>'+fila(btn('tec','fibra','Fibra óptica',true)+btn('tec','wireless','Antena wireless',true))});
  }else{
    const zs=guiaZonas(tec),{porNodo,porIp,z}=guiaZonaDe(tec,nodo,ip),ips=ipsDe({ip}),ord=fib?guiaOrdenPasos(ctx.selfId):null;
    if(ord){
      /* la instalación de fibra en marcha lleva su propio paso a paso (casa, caja, tendido, potencia, ONU, IP): la ficha no se lo salta */
      const cl=S.clientes.get(ctx.selfId),st=pasosEstado(cl,ord),cur=st.findIndex(x=>!x.ok);
      ctx.paso='orden';
      box.innerHTML='<div><b>Esta instalación va paso a paso.</b> '+(cur<0?'Ya está todo listo: terminá la orden.':'Va por el paso '+(cur+1)+' de '+st.length+': <b>'+esc(PASOS_TIT[st[cur].k])+'</b>.')+'</div><div class="small" style="margin-top:4px">'+pasosTira(st)+'</div>'+fila(btn('pasos',ord.id,'Seguir los pasos',true))+
        '<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line,#ddd)">'+guiaDatosHTML(fc,btn,fila)+'</div>';
      return;
    }
    pasos.push({k:'tec',t:'Tecnología',ok:true,res:fib?'Fibra':'Antena',body:()=>'<div><b>¿La instalación es por fibra o por antena?</b></div>'+fila(btn('tec','fibra','Fibra óptica',fib)+btn('tec','wireless','Antena wireless',!fib))});
    if(!full)pasos.push({k:'casa',t:'Casa',ok:!!from||!!ctx.skipCasa,res:from?'Casa ubicada':'Casa sin ubicar',body:()=>'<div><b>¿Ya estás en la casa del cliente?</b></div><div class="small" style="margin-top:4px">Tomá su ubicación desde ahí: te ordeno las cajas de la más cerca a la más lejos y queda guardada para los próximos reclamos.</div>'+fila(btn('cli-gps','','Estoy en la casa: tomar la ubicación',true)+btn('saltar-casa','','Más tarde'))});
    const otraZona=!z&&ip?guiaZonas(fib?'wireless':'fibra').find(x=>ips.some(i=>i.startsWith(x.red))):null;
    /* el paso de la IP: en una antena se carga en la casa; en la fibra solo aparece si la ficha ya trae una IP que no es del PON (p. ej. la de una antena anterior) */
    const ipPaso=()=>{
      const ipOk=ips.some(i=>i.startsWith(z.red)),cruz=!!(porNodo&&porIp&&porNodo!==porIp);
      return {k:'ip',t:'IP',ok:ips.length>0&&ipOk&&!cruz,res:'IP '+(ips[0]||''),body:()=>{
        let t='<div class="small">'+(fib?'':'Nodo ')+'<b>'+esc(z.corto)+'</b> · las IP son <b>'+esc(z.red)+'X</b>.</div>';
        if(cruz)t+='<div style="margin-top:6px"><b>Ojo:</b> el nodo dice <b>'+esc(porNodo.corto)+'</b> y la IP es de <b>'+esc(porIp.corto)+'</b>. Revisá cuál es.</div>'+guiaIpHTML(z,ctx,draw,btn,fila,' ('+porNodo.corto+')');
        else if(!ips.length)t+='<div style="margin-top:6px"><b>¿Qué IP le diste?</b></div>'+guiaIpHTML(z,ctx,draw,btn,fila);
        else if(!ipOk)t+='<div style="margin-top:6px"><b>Ojo:</b> la IP que hay no es de '+esc(z.corto)+'.</div>'+guiaIpHTML(z,ctx,draw,btn,fila);
        return t;
      }};
    };
    if(fib){
      pasos.push({k:'pon',t:'PON',ok:!!z,res:z?z.corto:'',body:()=>{
        const sug=from?guiaPonCerca(from):null,cerca=sug&&sug.d<=GUIA_LEJOS;
        return '<div><b>¿De qué PON sale?</b></div>'+(cerca?'<div class="small" style="margin-top:4px">La caja más cercana a la casa ('+esc(sug.p.nombre)+', a '+esc(fmtDist(sug.d))+') es del <b>PON '+sug.n+'</b>.</div>':'')+
          (otraZona?'<div style="margin-top:6px"><b>Ojo:</b> la IP de la ficha es de una antena ('+esc(otraZona.corto)+'), no de fibra.</div>':'')+
          fila(zs.map(x=>btn('zona',x.k,x.corto,(z&&z.k===x.k)||(!z&&cerca&&sug.n===x.n))).join(''));
      }});
      if(napSel){
        const p=nap?redGet(nap):null,ponCaja=nap?guiaPonDeCaja(nap):0,malPon=!!(z&&ponCaja&&ponCaja!==z.n);
        pasos.push({k:'caja',t:'Caja',ok:!!(z&&nap&&!malPon),res:p?p.nombre:'Caja',body:()=>{
          if(!z)return '<div><b>Primero elegí el PON</b> y te muestro sus cajas.</div>';
          const l=guiaCajasPon(z.n,from);
          let t='';
          if(malPon)t+='<div class="notice warn" style="margin-bottom:8px">La caja que figura (<b>'+esc(p.nombre)+'</b>) es del <b>PON '+ponCaja+'</b>, no del PON '+z.n+'.'+fila(btn('zona','pon'+ponCaja,'Usar PON '+ponCaja)+btn('caja-quitar','','Elegir otra caja'))+'</div>';
          if(!l.length)return t+'<div><b>No hay cajas cargadas del PON '+z.n+'.</b> Se cargan en la pestaña Red, con su ubicación.</div>';
          t+='<div><b>¿De cuál caja sale?</b> <span class="small">PON '+z.n+' · '+l.length+(l.length===1?' caja':' cajas')+'</span></div>';
          const rec=l.find(x=>x.rec);
          if(!from)t+='<div class="small" style="margin-top:4px">Con la ubicación de la casa cargada, las ordeno de la más cerca a la más lejos.</div>';
          else if(rec&&rec.d>GUIA_LEJOS)t+='<div class="small" style="margin-top:4px">La más cercana queda lejos: puede que falte cargar la caja de esta zona.</div>';
          return t+guiaCajasHTML(l,'g','caja-usar');
        }});
        pasos.push({k:'puerto',t:'Puerto',ok:!!(nap&&pu),res:'Puerto '+pu,body:()=>{
          if(!p)return '<div><b>Primero elegí la caja.</b></div>';
          const pl=guiaPuertosLibres(nap,ctx.selfId),grid=guiaPuertosHTML(p,ctx.selfId,'g','puerto');
          if(pl&&pl.llena)return '<div><b>Esa caja está llena.</b> Elegí otra.</div>'+fila(btn('caja-quitar','','Elegir otra caja',true));
          return '<div>Caja: <b>'+esc(p.nombre)+'</b>'+(napRef(p)?' <span class="small">('+esc(napRef(p))+')</span>':'')+'</div><div style="margin-top:6px"><b>¿Qué puerto usaste?</b> <span class="small">Tocá el número.</span></div>'+
            (grid||('<div class="field" style="margin-top:8px"><label for="gs-pu">Puerto</label><input id="gs-pu" type="number" min="1" max="'+esc(p.puertos||288)+'" inputmode="numeric" value="'+esc(ctx.pu||'')+'"></div>'+fila(btn('puerto-in','','Guardar el puerto',true))))+
            (ctx.msg&&ctx.msgDe==='puerto'?'<div class="small" style="margin-top:6px"><b>'+esc(ctx.msg)+'</b></div>':'')+
            '<div style="margin-top:8px">'+btn('caja-quitar','','Cambiar de caja')+'</div>';
        }});
        if(p&&!hasGeo(p)&&can('red'))pasos.push({k:'cajageo',t:'Ubicar la caja',ok:ctx.sinGeoCaja===nap,res:'Caja sin ubicar',body:()=>{
          let t='<div><b>Esa caja no está geolocalizada.</b> Si estás frente a ella, guardá su ubicación y queda para los próximos que se instalen.</div>';
          if(ctx.cap&&ctx.capId===nap){
            const dd=from?distM(from,ctx.cap):null;
            return '<div>Tomé tu ubicación (precisión '+esc(Math.round(ctx.cap.acc))+' m)'+(dd!=null?'; queda a <b>'+esc(fmtDist(dd))+'</b> de la casa del cliente'+(dd>GUIA_LEJOS?'. <b>Es lejos: ¿seguro que estás frente a la caja?</b>':''):'')+'.</div>'+fila(btn('caja-geo-ok',nap,'Guardar como ubicación de la caja',true)+btn('caja-geo-no','','Descartar'));
          }
          if(ctx.buscando)return '<div>'+esc(ctx.msg||'Buscando tu ubicación…')+'</div>';
          return t+(ctx.msg?'<div class="small" style="margin-top:6px"><b>'+esc(ctx.msg)+'</b></div>':'')+fila(btn('caja-geo',nap,'Estoy frente a la caja: tomar su ubicación',true)+btn('sin-geo-caja',nap,'Seguir sin ubicarla'));
        }});
      }
      if(z&&ips.length)pasos.push(ipPaso());
      if(enCasa)pasos.push({k:'serie',t:'ONU',ok:onuIdCheck(equipo).ok,res:'ONU '+equipo,body:()=>onuIdPasosHTML('gs-sn',ctx.sn!=null?ctx.sn:(onuIdCheck(equipo).ok?equipo:''))+(ctx.msg&&ctx.msgDe==='serie'&&ctx.msg!==onuIdCheck(ctx.sn,true).msg?'<div class="small" style="margin-top:6px"><b>'+esc(ctx.msg)+'</b></div>':'')+fila(btn('serie','','Guardar el código',true))});
      fc=fc.filter(x=>x[0]!=='equipo');
    }else{
      pasos.push({k:'pon',t:'Nodo',ok:!!z,res:z?z.corto:'',body:()=>'<div><b>¿A qué nodo apunta la antena?</b></div>'+(otraZona?'<div style="margin-top:6px"><b>Ojo:</b> la IP de la ficha es de fibra ('+esc(otraZona.corto)+'), no de una antena.</div>':'')+fila(zs.map(x=>btn('zona',x.k,x.corto,z&&z.k===x.k)).join(''))});
      if(z&&(enCasa||ips.length))pasos.push(ipPaso());
      else if(z)pasos.push({k:'ipespera',t:'IP',ok:!!ctx.skipIp,res:'IP: más tarde',body:()=>'<div><b>¿La antena ya está conectada?</b></div><div class="small" style="margin-top:4px">La IP se carga en la casa del cliente, con la antena conectada: ahí te sugiero la primera libre del nodo.</div>'+fila(btn('ver-ip','','Ya está conectada: ver IP libre',true)+btn('saltar-ip','','Más tarde'))});
    }
    pasos.push({k:'datos',t:'Datos',ok:!fc.length,res:'Datos completos',body:()=>guiaDatosHTML(fc,btn,fila)});
    fin=()=>{
      let t='<div><b>✔ Listo: no falta nada.</b> Tocá «Guardar».</div>';
      if(fib&&z&&!ips.length)t+='<div class="small" style="margin-top:8px">La IP de la fibra no se elige: la toma la ONU sola y se ve al final de la instalación, cuando la oficina levanta la ONU.</div>';
      else if(!fib&&z&&!ips.length&&!enCasa)t+='<div class="small" style="margin-top:8px">La IP se carga en la casa del cliente, con la antena conectada.</div>'+fila(btn('ver-ip','','Ya está conectada: ver IP libre'));
      else if(porNodo&&porIp&&porNodo!==porIp)t+='<div style="margin-top:8px"><b>Ojo:</b> el nodo dice <b>'+esc(porNodo.corto)+'</b> y la IP es de <b>'+esc(porIp.corto)+'</b>. Revisá cuál es.</div>';
      return t;
    };
  }
  /* el paso que toca: el primero sin hacer (o el que el técnico tocó para cambiar) */
  const prim=pasos.findIndex(x=>!x.ok);
  let cur=ctx.edit?pasos.findIndex(x=>x.k===ctx.edit):-1;
  if(cur<0){cur=prim;ctx.edit=null;}
  ctx.paso=cur<0?'fin':pasos[cur].k;
  const cortar='display:inline-block;max-width:170px;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom;cursor:pointer';
  const tira=pasos.length>1?'<div class="gtira">'+pasos.map((x,i)=>i===cur?'<span class="chip accent">'+(i+1)+' '+esc(x.t)+'</span>':x.ok?'<button type="button" class="chip ok" style="'+cortar+'" data-g="paso" data-v="'+x.k+'" title="Cambiar">✔ '+esc(x.res||x.t)+'</button>':'<span class="chip">'+(i+1)+' '+esc(x.t)+'</span>').join('')+'</div>':'';
  const cab=cur>=0&&pasos.length>1?'<div class="small muted" style="margin:8px 0 6px">Paso '+(cur+1)+' de '+pasos.length+'</div>':'<div style="height:6px"></div>';
  box.innerHTML=tira+cab+(cur<0?(fin?fin():''):pasos[cur].body());
}
function guiaPonerNodo(el,nombre){
  const s=$('#cf-nodo-sel',el),t=$('#cf-nodo',el);if(!s||!t)return;
  let o=[...s.options].find(x=>x.value!==NODO_OTRO&&x.value&&norm(x.value)===norm(nombre));
  if(!o){o=new Option(nombre,nombre);s.insertBefore(o,[...s.options].find(x=>x.value===NODO_OTRO)||null);}
  s.value=o.value;t.hidden=true;t.value=o.value;
  s.dispatchEvent(new Event('change',{bubbles:true}));   /* la lista de cajas se arma de nuevo solo con las de ese PON */
}
/* toma el GPS y deja la lectura en ctx.cap para que el técnico la confirme (no se guarda sola) */
async function guiaTomarGps(el,ctx,id,draw){
  if(ctx.buscando)return;
  ctx.buscando=true;ctx.cap=null;ctx.msg='Buscando tu ubicación… quedate al lado de la caja.';draw();
  try{
    const r=await gpsStart(b=>{ctx.msg='Buscando tu ubicación… precisión '+Math.round(b.acc)+' m.';draw();}).promise;
    ctx.cap=r;ctx.capId=id;ctx.msg='';
  }catch(e){ctx.msg=e&&e.code===1?'No tengo permiso para usar la ubicación del celular: activala y probá de nuevo.':'No pude tomar tu ubicación. Probá de nuevo, mejor al aire libre.';}
  ctx.buscando=false;draw();
}
async function guiaGuardarGps(el,ctx,id,draw){
  const r=ctx.cap;if(!r||!can('red'))return;
  try{
    await putItem('red','puntos',id,{lat:r.lat,lng:r.lng,mod:Date.now()});
    await esperarRed(id,x=>hasGeo(x));
    ctx.cap=null;ctx.msg='';toast('Ubicación de la caja guardada');
  }catch(e){dbError(e);}
  draw();
}
/* Al terminar la instalación el equipo ya está conectado: si la ficha todavía no tiene IP, se pide ahí (no es obligatoria): en una antena, con la libre del nodo elegido; en la fibra no se sugiere ninguna, la toma la ONU y la oficina la ve al levantarla */
const guiaPideIpAlTerminar=(c,o)=>!!c&&o.tipo==='instalacion'&&(can('editarClientes')||can('ubicacion'))&&!ipsDe(c).length;
const guiaIpFinHTML=()=>F('IP del cliente','ff-ip','<input id="ff-ip" class="mono" inputmode="decimal" autocomplete="off">')+'<div class="notice info" id="ff-ip-sug"></div>';
function guiaIpFin(el,c){
  const box=$('#ff-ip-sug',el),inp=$('#ff-ip',el);if(!box||!inp)return;
  GUIA_IP={};
  const btn=(act,v,txt)=>`<button class="btn small" type="button" data-g="${act}" data-v="${esc(v)}">${esc(txt)}</button>`;
  const fila=h=>`<div class="actions start" style="margin-top:6px">${h}</div>`;
  const draw=()=>{
    if(c.tec==='fibra'){box.hidden=!!ipUnica(inp.value);box.innerHTML='<div class="small">La IP de la fibra la toma la ONU sola y se ve cuando la oficina levanta la ONU. Si ya la tenés, escribila acá; si no, dejalo vacío.</div>';return;}
    const nd=$('#ff-nodo',el),nodo=nd?nd.value.trim():String(c.nodo||'');
    const z=guiaZonaDe(c.tec||'fibra',nodo,'').porNodo||(c.tec?null:guiaZonaDe('wireless',nodo,'').porNodo);
    box.hidden=!!ipUnica(inp.value);
    box.innerHTML=z?'<div class="small">'+esc(z.corto)+' · las IP son <b>'+esc(z.red)+'X</b>.</div>'+guiaIpHTML(z,{selfId:c.id},draw,btn,fila):'<div class="small">Elegí el nodo y te sugiero una IP libre.</div>';
  };
  box.addEventListener('click',e=>{const b=e.target.closest('[data-g=ip]');if(b){inp.value=b.dataset.v;draw();}});
  inp.addEventListener('input',draw);
  const sel=$('#ff-nodo-sel',el),txt=$('#ff-nodo',el);
  if(sel)sel.addEventListener('change',draw);
  if(txt)txt.addEventListener('input',draw);
  draw();
}
function bindGuia(el,selfId){
  const box=$('#cf-guia',el);if(!box)return;
  GUIA_IP={};
  const ctx={selfId,cap:null,capId:'',buscando:false,msg:'',msgDe:'',edit:null,paso:'',skipCasa:false,skipIp:false,sinGeoCaja:'',sn:null,pu:''};
  const draw=()=>guiaRender(el,ctx);
  const poner=(id,v)=>{const n=$('#'+id,el);if(n){n.value=v;n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));}};
  box.addEventListener('click',e=>{
    const b=e.target.closest('[data-g]');if(!b||b.disabled)return;
    const a=b.dataset.g,v=b.dataset.v,tecSel=$('#cf-tec',el),napSel=$('#cf-nap',el),antes=ctx.paso;
    if(a!=='caja-geo'){ctx.msg='';ctx.msgDe='';}
    if(a==='paso'){ctx.edit=v;}
    else if(a==='tec'&&tecSel){ctx.edit=null;tecSel.value=v;tecSel.dispatchEvent(new Event('change',{bubbles:true}));}
    else if(a==='caja-quitar'&&napSel){ctx.edit='caja';napSel.value='';napSel.dispatchEvent(new Event('change',{bubbles:true}));poner('cf-nap-puerto','');}
    else if(a==='caja-usar'&&napSel){ctx.edit=null;napSel.value=v;napSel.dispatchEvent(new Event('change',{bubbles:true}));poner('cf-nap-puerto','');}   /* otra caja: el puerto de la anterior ya no vale */
    else if(a==='puerto'){ctx.edit=null;poner('cf-nap-puerto',v);}
    else if(a==='puerto-in'){
      const n=parseInt(($('#gs-pu',el)||{}).value,10),p=napSel&&napSel.value?redGet(napSel.value):null;ctx.pu=($('#gs-pu',el)||{}).value||'';
      if(!(n>=1)){ctx.msg='El puerto tiene que ser un número.';ctx.msgDe='puerto';}
      else if(p&&p.puertos&&n>p.puertos){ctx.msg=p.nombre+' tiene '+p.puertos+' puertos: el '+n+' no existe.';ctx.msgDe='puerto';}
      else{
        const otro=p?napClients(p.id).find(x=>x.id!==selfId&&parseInt(x.napPuerto,10)===n):null;
        if(otro){ctx.msg='El puerto '+n+' ya figura usado'+(clientVisible(otro)?' por '+otro.nombre:' por otro cliente')+'. Revisalo.';ctx.msgDe='puerto';}
        else{ctx.edit=null;ctx.pu='';poner('cf-nap-puerto',String(n));}
      }
    }
    else if(a==='serie'){
      const inp=$('#gs-sn',el),chk=onuIdCheck(inp?inp.value:'',true);ctx.sn=inp?inp.value:'';
      if(!chk.ok){ctx.msg=chk.msg;ctx.msgDe='serie';}
      else{
        const otro=[...S.clientes.values()].find(x=>x.id!==selfId&&x.estado!=='baja'&&!guiaVacio(x.equipo)&&pasosSerie(x.equipo)===pasosSerie(chk.val));
        if(otro&&clientVisible(otro)){ctx.msg='Esa MAC ya figura en '+otro.nombre+'. Revisala.';ctx.msgDe='serie';}
        else{ctx.edit=null;ctx.sn=null;poner('cf-equipo',chk.val);}
      }
    }
    else if(a==='caja-geo'){guiaTomarGps(el,ctx,v,draw);return;}
    else if(a==='caja-geo-ok'){guiaGuardarGps(el,ctx,v,draw);return;}
    else if(a==='caja-geo-no'){ctx.cap=null;ctx.msg='';}
    else if(a==='sin-geo-caja'){ctx.sinGeoCaja=v;ctx.cap=null;}
    else if(a==='saltar-casa'){ctx.skipCasa=true;}
    else if(a==='saltar-ip'){ctx.skipIp=true;}
    else if(a==='zona'){
      const z=guiaZonas(tecSel?tecSel.value:'').find(x=>x.k===v);
      if(z){
        ctx.edit=null;guiaPonerNodo(el,guiaNombreNodo(z));
        /* otro PON: si la caja elegida es de otro PON, se saca (y su puerto) para volver a elegirla entre las de este */
        const cn=napSel?napSel.value:'',pc=cn?guiaPonDeCaja(cn):0;
        if(napSel&&cn&&pc&&pc!==z.n){napSel.value='';napSel.dispatchEvent(new Event('change',{bubbles:true}));poner('cf-nap-puerto','');}
      }
    }
    else if(a==='cli-gps'){const gb=$('#cf-gps',el);if(gb){gb.scrollIntoView({block:'center'});gb.click();}return;}   /* el mismo botón del GPS de la ficha: llena la ubicación y la guía se redibuja sola */
    else if(a==='ir'){const n=$('#'+v,el);if(n){const dt=n.closest('details');if(dt)dt.open=true;n.scrollIntoView({block:'center'});n.focus();}return;}
    else if(a==='pasos'){closeModal();abrirPasos(v);return;}
    else if(a==='ver-ip')ctx.verIp=true;
    else if(a==='ip'){ctx.edit=null;poner('cf-ip',v);}
    draw();
    if(ctx.paso!==antes)guiaMostrar();   /* el paso nuevo queda a la vista, arriba */
  });
  box.addEventListener('input',e=>{if(e.target.id==='gs-sn'){ctx.sn=e.target.value;onuIdVivo(e.target,true);}});
  const cambio=()=>{ctx.cap=null;ctx.msg='';draw();};   /* otra caja: lo que se había tomado ya no corresponde */
  ['cf-tec','cf-nodo-sel'].forEach(i=>{const n=$('#'+i,el);if(n)n.addEventListener('change',draw);});
  const ns=$('#cf-nap',el);if(ns)ns.addEventListener('change',cambio);
  ['cf-ip','cf-nodo','cf-nap-puerto','cf-geo','cf-tel','cf-dir','cf-dni','cf-equipo'].forEach(i=>{const n=$('#'+i,el);if(n)n.addEventListener('input',draw);});
  const pl=$('#cf-plan',el);if(pl)pl.addEventListener('change',draw);
  draw();
}

/* ----- Potencia de la ONU al terminar la orden: se lee de la OLT o se escribe la medida, y queda anotada en el historial del cliente ----- */
const potPideAlTerminar=(c,o)=>!!c&&GUIA_TIPOS.includes(o.tipo)&&(can('ubicacion')||can('editarClientes'))&&guiaFibra(c);
const potFmt=n=>String(n).replace('.',',');
function potFinHTML(c){
  const serie=!guiaVacio(c.equipo);
  return `<div class="fgroup" id="ff-pot-box"><div class="legend">Potencia de la ONU</div>
    ${serie?'<div class="actions start"><button class="btn small" type="button" id="ff-pot-leer">Leer la potencia ahora (OLT)</button></div>':'<div class="notice info">Para leerla sola de la OLT falta la serie de la ONU: cargala en «Completar». También podés escribir la que mediste.</div>'}
    <div class="small" id="ff-pot-st" aria-live="polite"></div>
    ${F('Potencia con la que queda (dBm)','ff-pot','<input id="ff-pot" inputmode="decimal" autocomplete="off" placeholder="-21,5">','Queda anotada en el historial del cliente.')}</div>`;
}
/* lo que hay que anotar al guardar: {rx, fuente:'olt'|'mano'} o null si no se cargó potencia; bad si no es un número válido */
function potFinBind(el,c){
  const inp=$('#ff-pot',el),st=$('#ff-pot-st',el),btn=$('#ff-pot-leer',el);
  if(!inp)return ()=>null;
  let fuente='mano',leida=null,umbral=null;
  const aviso=rx=>{
    if(rx==null||!(rx<0)){st.className='small';st.textContent='';return;}
    const mala=umbral!=null&&rx<umbral;
    st.className='small'+(mala?' aviso':'');
    st.innerHTML=(fuente==='olt'?'Leída de la OLT: ':'')+'<span class="chip '+(mala?'bad':'ok')+'">'+esc(potFmt(rx))+' dBm</span>'+(mala?' Es peor que '+esc(potFmt(umbral))+' dBm: revisá los conectores y la fibra antes de irte.':'');
  };
  NET.api('GET','/api/olt/cliente/'+encodeURIComponent(c.id)).then(d=>{umbral=d.umbral;aviso(num(inp.value));}).catch(()=>{});   /* el límite de mala señal, para avisar también cuando escribe la medida */
  inp.addEventListener('input',()=>{const v=num(inp.value);if(leida!=null&&v!==leida)fuente='mano';aviso(v);});
  if(btn)btn.addEventListener('click',async()=>{
    const n=await senalLeerAhora(c.id,el,{btn,st});
    if(n){leida=n.rx;fuente='olt';umbral=n.umbral;inp.value=potFmt(n.rx);aviso(n.rx);}
  });
  return ()=>{
    const t=inp.value.trim();if(!t)return null;
    const v=num(t);
    if(!(v<0&&v>-60))return {bad:'La potencia va en dBm y en negativo, por ejemplo -21,5.'};
    return {rx:v,fuente:fuente==='olt'&&v===leida?'olt':'mano'};
  };
}
/* anota la potencia: una medida a mano también queda en la pestaña Señal (y avisa si es mala); en el historial queda siempre */
async function potGuardar(c,o,pot){
  if(pot.fuente!=='olt')await NET.api('POST','/api/olt/medida',{cid:c.id,rx:pot.rx});
  const cur=S.clientes.get(c.id)||c,h=Array.isArray(cur.hist)?cur.hist:[],quien=(tecById(S.tecId)||{}).nombre;
  const d=((TIPOS_ORD[o.tipo]||'Visita')+' · '+potFmt(pot.rx)+' dBm · '+(pot.fuente==='olt'?'leída de la OLT':'medida a mano')+(quien?' · '+quien:'')).slice(0,120);
  await putItem('clientes',clientShard(c.id),c.id,{hist:h.concat([{f:todayStr(),t:'potencia',d}]).slice(-80),mod:Date.now()});
}
