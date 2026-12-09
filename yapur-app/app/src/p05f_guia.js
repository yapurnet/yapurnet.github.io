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
function guiaPonDeCaja(id){
  let p=redGet(id),vueltas=0;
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
/* la caja con lugar más cercana a un punto {lat,lng} */
function guiaCajaCerca(from,pon){
  if(!from||!hasGeo(from))return null;
  const ok=new Set(napCajas('',pon,false).l.map(x=>x.p.id));
  let best=null;
  for(const p of redList()){
    if(p.tipo!=='nap'||!hasGeo(p)||(p.puertos&&napUsed(p.id)>=p.puertos)||!ok.has(p.id))continue;
    const d=distM(from,p);
    if(!best||d<best.d)best={p,d};
  }
  return best;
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
const GUIA_CLI=[
  ['geo','geolocalizar al cliente',(c)=>!hasGeo(c),'cf-geo','Ubicación'],
  ['tel','cargar el teléfono',(c)=>guiaVacio(c.tel),'cf-tel','Teléfono'],
  ['dir','cargar la calle y el número',(c)=>guiaVacio(c.dir),'cf-dir','Calle y número'],
  ['plan','elegir el plan',(c)=>!c.planId,'cf-plan','Plan'],
  ['dni','cargar el DNI',(c)=>guiaVacio(c.dni),'cf-dni','DNI'],
  ['equipo','cargar la serie de la ONU',(c,casa)=>casa&&c.tec==='fibra'&&guiaVacio(c.equipo),'cf-equipo','Serie de la ONU'],
  ['pot','anotar la potencia de la ONU',(c,casa)=>casa&&guiaFibra(c)&&!guiaVacio(c.equipo)&&!guiaPotHoy(c),'','Potencia']
];
/* qué datos del cliente puede cargar este perfil: con la ficha abierta, los campos que el formulario muestra; en la tarjeta de la orden, según los permisos */
function guiaCampos(el,c){
  const full=can('editarClientes'),h=i=>!!(el&&$('#'+i,el)),k=['geo','equipo'];
  if(el?h('cf-tel'):(full||can('telefono')))k.push('tel');
  if(el?h('cf-dir'):(full||puedeCompletar(c)))k.push('dir');
  if(full&&(el?h('cf-plan'):can('verPlan')))k.push('plan');
  if(full)k.push('dni');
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

function guiaRender(el,ctx){
  const box=$('#cf-guia',el);if(!box)return;
  const draw=()=>guiaRender(el,ctx);
  const g=i=>{const n=$('#'+i,el);return n?n.value.trim():'';};
  const tec=g('cf-tec'),nodo=g('cf-nodo'),ip=g('cf-ip'),napSel=$('#cf-nap',el),nap=napSel?napSel.value:'',pu=g('cf-nap-puerto');
  const btn=(act,v,txt,on)=>`<button class="btn small${on?' primary':''}" type="button" data-g="${act}" data-v="${esc(v)}">${esc(txt)}</button>`;
  const fila=h=>`<div class="actions start" style="margin-top:6px">${h}</div>`;
  const h=[],enCasa=!!(ctx.verIp||guiaEnCasa(ctx.selfId));
  if(!tec){
    h.push('<div><b>¿La instalación es por fibra o por antena?</b></div>'+fila(btn('tec','fibra','Fibra óptica')+btn('tec','wireless','Antena wireless')));
  }else{
    const zs=guiaZonas(tec),{porNodo,porIp,z}=guiaZonaDe(tec,nodo,ip),fib=tec==='fibra',ord=fib?guiaOrdenPasos(ctx.selfId):null;
    if(ord){
      const cl=S.clientes.get(ctx.selfId),st=pasosEstado(cl,ord),cur=st.findIndex(x=>!x.ok);
      h.push('<div><b>Esta instalación va paso a paso.</b> '+(cur<0?'Ya está todo listo: terminá la orden.':'Va por el paso '+(cur+1)+' de '+st.length+': <b>'+esc(PASOS_TIT[st[cur].k])+'</b>.')+'</div><div class="small" style="margin-top:4px">'+pasosTira(st)+'</div>'+fila(btn('pasos',ord.id,'Seguir los pasos',true)));
    }else{
    h.push('<div><b>'+(fib?'¿De qué PON sale?':'¿A qué nodo apunta la antena?')+'</b></div>'+fila(zs.map(x=>btn('zona',x.k,x.corto,z&&z.k===x.k)).join('')));
    if(fib&&napSel){
      const p=nap?redGet(nap):null;
      if(!nap){
        /* primero el PON; con el PON elegido se muestran ahí mismo las cajas de ese PON (con lugar), de la más cerca a la más lejos */
        const pn=z?z.n:0;
        if(!pn)h.push('<div style="margin-top:8px">Elegí de qué PON sale y te muestro las cajas de ese PON.</div>');
        else{
          const gp=$('#cf-geo',el),from=gp&&parseCoords(gp.value),conGeo=!!(from&&hasGeo(from));
          const l=napCajas('',pn,false).l.filter(x=>!(x.p.puertos&&napUsed(x.p.id)>=x.p.puertos)).map(({p,sinPon})=>({p,sinPon,d:conGeo&&hasGeo(p)?distM(from,p):null}));
          l.sort((a,b)=>(a.d!=null&&b.d!=null)?a.d-b.d:(a.d!=null?-1:(b.d!=null?1:redCmp(a.p,b.p))));
          let t;
          if(!l.length)t='<b>No hay cajas del PON '+pn+' con lugar.</b> Puede que falte cargar la caja de esta zona (se carga en la pestaña Red, con su ubicación).';
          else{
            t='<b>Cajas del PON '+pn+'</b> con lugar'+(conGeo?', de la más cerca a la más lejos':'')+'. Tocá la del cliente.';
            if(!conGeo)t+=' Cargá la ubicación del cliente y las ordeno por cercanía.';
            else if(l[0].d!=null&&l[0].d>GUIA_LEJOS)t+=' La más cercana queda lejos: puede que falte cargar la caja de esta zona.';
          }
          h.push('<div style="margin-top:8px">'+t+'</div>'+(l.length?fila(l.slice(0,6).map((x,i)=>btn('caja-usar',x.p.id,x.p.nombre+(napRef(x.p)?' ('+napRef(x.p)+')':'')+' · '+napUsed(x.p.id)+(x.p.puertos?'/'+x.p.puertos:'')+(x.d!=null?' · a '+fmtDist(x.d):'')+(x.sinPon?' · sin PON asignado':''),i===0&&x.d!=null)).join('')):''));
        }
      }else{
        h.push('<div>✔ Caja: <b>'+esc(p?p.nombre:'elegida')+'</b>'+(p&&napRef(p)?' ('+esc(napRef(p))+')':'')+(pu?' · puerto '+esc(pu):'. <b>Falta el puerto.</b>')+'</div>');
        if(!pu){
          const pl=guiaPuertosLibres(nap,ctx.selfId);
          if(pl&&pl.libres.length)h.push('<div class="small" style="margin-top:4px">Puertos libres de la caja: <b>'+pl.libres.join(', ')+'</b>.</div>'+fila(pl.libres.map((n,i)=>btn('puerto',n,i?String(n):'Usar el puerto '+n+' (libre)',!i)).join('')));
          else if(pl&&pl.llena)h.push('<div style="margin-top:6px"><b>Esa caja está llena.</b> Elegí otra.</div>'+fila(btn('caja-quitar','','Elegir otra caja')));
        }
        if(p&&!hasGeo(p)){
          const puede=can('red');
          let t='<b>Esa caja no está geolocalizada.</b> '+(puede?'Si estás frente a ella, guardá su ubicación y queda para los próximos que se instalen.':'Hay que geolocalizarla (se hace en la pestaña Red, estando frente a la caja).');
          if(ctx.cap&&ctx.capId===nap){
            const gp=$('#cf-geo',el),from=gp&&parseCoords(gp.value),d=from&&hasGeo(from)?distM(from,ctx.cap):null;
            t='Tomé tu ubicación (precisión '+esc(Math.round(ctx.cap.acc))+' m)'+(d!=null?'; queda a <b>'+esc(fmtDist(d))+'</b> de la casa del cliente'+(d>GUIA_LEJOS?'. <b>Es lejos: ¿seguro que estás frente a la caja?</b>':''):'')+'.';
            h.push('<div style="margin-top:6px">'+t+'</div>'+fila(btn('caja-geo-ok',nap,'Guardar como ubicación de la caja')+btn('caja-geo-no','','Descartar')));
          }else if(ctx.buscando){
            h.push('<div style="margin-top:6px">'+esc(ctx.msg||'Buscando tu ubicación…')+'</div>');
          }else{
            h.push('<div style="margin-top:6px">'+t+'</div>'+(ctx.msg?'<div class="small" style="margin-top:6px"><b>'+esc(ctx.msg)+'</b></div>':'')+(puede?fila(btn('caja-geo',nap,'Estoy frente a la caja: tomar su ubicación')):''));
          }
        }
        const ponCaja=guiaPonDeCaja(nap);
        if(ponCaja&&!(z&&z.n===ponCaja))h.push('<div style="margin-top:6px">Esa caja es del <b>PON '+ponCaja+'</b>.</div>'+fila(btn('zona','pon'+ponCaja,'Usar PON '+ponCaja)));
      }
    }
    const ips=ipsDe({ip});
    if(fib&&z&&!ips.length){
      h.push('<div class="small" style="margin-top:8px">La IP de la fibra no se elige: la toma la ONU sola y se ve al final de la instalación, cuando la oficina levanta la ONU (después de medir la potencia).</div>');
    }else if(z&&!ips.length&&!enCasa){
      h.push('<div class="small" style="margin-top:8px">La IP se carga en la casa del cliente, con '+(fib?'la ONU':'la antena')+' conectada.</div>'+fila(btn('ver-ip','','Ya está conectada: ver IP libre')));
    }else if(z){
      const ipOk=ips.some(i=>i.startsWith(z.red));
      h.push('<div class="small" style="margin-top:6px">'+(fib?'':'Nodo ')+'<b>'+esc(z.corto)+'</b> · las IP son <b>'+esc(z.red)+'X</b>.</div>');
      if(porNodo&&porIp&&porNodo!==porIp)h.push('<div style="margin-top:6px"><b>Ojo:</b> el nodo dice <b>'+esc(porNodo.corto)+'</b> y la IP es de <b>'+esc(porIp.corto)+'</b>. Revisá cuál es.</div>'+guiaIpHTML(z,ctx,draw,btn,fila,' ('+porNodo.corto+')'));
      else if(!ips.length)h.push(guiaIpHTML(z,ctx,draw,btn,fila));
      else if(!ipOk)h.push('<div style="margin-top:6px"><b>Ojo:</b> la IP que hay no es de '+esc(z.corto)+'.</div>'+guiaIpHTML(z,ctx,draw,btn,fila));
    }else if(ip){
      const otra=guiaZonas(fib?'wireless':'fibra').find(x=>ipsDe({ip}).some(i=>i.startsWith(x.red)));
      if(otra)h.push('<div style="margin-top:6px"><b>Ojo:</b> esa IP es de '+(fib?'una antena':'fibra')+' ('+esc(otra.corto)+'), no de '+(fib?'fibra':'una antena')+'.</div>');
    }
    const f=guiaFaltan({tec,nodo,nap,napPuerto:pu,ip},!!napSel,enCasa);
    h.push('<div class="small" style="margin-top:10px">'+(f.length?'Falta: '+f.map(esc).join(', ')+'.':enCasa||ips.length?'✔ Datos técnicos completos.':'✔ Por ahora no falta nada: la IP va después.')+'</div>');
    }
  }
  /* los datos del cliente: lo que la ficha todavía no tiene, con un botón para ir al campo (la ubicación se toma con el GPS) */
  const gp0=$('#cf-geo',el),cc=gp0?parseCoords(gp0.value):null,
    d={tec,nodo,ip,tel:g('cf-tel'),dir:g('cf-dir'),dni:g('cf-dni'),planId:g('cf-plan'),equipo:g('cf-equipo'),lat:cc?cc.lat:null,lng:cc?cc.lng:null},
    fc=guiaFaltanCliente(d,guiaCampos(el,null),enCasa);
  h.push('<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line,#ddd)"><b>Datos del cliente</b></div>'+(fc.length
    ?'<div class="small" style="margin-top:4px">Falta: '+fc.map(x=>esc(x[1])).join(', ')+'.</div>'+fila(fc.map(x=>x[0]==='geo'?btn('cli-gps','','Estoy en la casa: tomar la ubicación',true):btn('ir',x[3],x[4])).join(''))
    :'<div class="small" style="margin-top:4px">✔ Datos del cliente completos.</div>'));
  box.innerHTML=h.join('');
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
  const ctx={selfId,cap:null,capId:'',buscando:false,msg:''};
  const draw=()=>guiaRender(el,ctx);
  box.addEventListener('click',e=>{
    const b=e.target.closest('[data-g]');if(!b)return;
    const a=b.dataset.g,v=b.dataset.v,tecSel=$('#cf-tec',el),napSel=$('#cf-nap',el);
    if(a==='tec'&&tecSel){tecSel.value=v;tecSel.dispatchEvent(new Event('change',{bubbles:true}));}
    else if(a==='caja-quitar'&&napSel){napSel.value='';napSel.dispatchEvent(new Event('change',{bubbles:true}));}
    else if(a==='caja-usar'&&napSel){napSel.value=v;napSel.dispatchEvent(new Event('change',{bubbles:true}));}
    else if(a==='puerto'){const i=$('#cf-nap-puerto',el);if(i){i.value=v;i.dispatchEvent(new Event('input',{bubbles:true}));}}
    else if(a==='caja-geo'){guiaTomarGps(el,ctx,v,draw);return;}
    else if(a==='caja-geo-ok'){guiaGuardarGps(el,ctx,v,draw);return;}
    else if(a==='caja-geo-no'){ctx.cap=null;ctx.msg='';}
    else if(a==='zona'){const z=guiaZonas(tecSel?tecSel.value:'').find(x=>x.k===v);if(z)guiaPonerNodo(el,guiaNombreNodo(z));}
    else if(a==='cli-gps'){const gb=$('#cf-gps',el);if(gb){gb.scrollIntoView({block:'center'});gb.click();}return;}   /* el mismo botón del GPS de la ficha: llena la ubicación y la guía se redibuja sola */
    else if(a==='ir'){const n=$('#'+v,el);if(n){n.scrollIntoView({block:'center'});n.focus();}return;}
    else if(a==='pasos'){closeModal();abrirPasos(v);return;}
    else if(a==='ver-ip')ctx.verIp=true;
    else if(a==='ip'){const i=$('#cf-ip',el);if(i){i.value=v;i.dispatchEvent(new Event('input',{bubbles:true}));}}
    draw();
  });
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
