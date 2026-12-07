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
const guiaZonas=tec=>tec==='fibra'?GUIA_PONS:GUIA_ANTENAS;
/* el nombre con el que ya figura ese nodo en los clientes (PON_7, Central…); si todavía no hay ninguno, el de siempre */
const guiaNombreNodo=z=>nodosConocidos().find(n=>z.re.test(norm(n)))||z.nombre;
/* qué zona (PON o nodo) dicen el nodo y la IP: {porNodo, porIp, z} */
function guiaZonaDe(tec,nodo,ip){
  const zs=guiaZonas(tec),nn=norm(nodo||'').trim(),ips=ipsDe({ip});
  const porNodo=nn?zs.find(x=>x.re.test(nn))||null:null,porIp=ips.length?zs.find(x=>ips.some(i=>i.startsWith(x.red)))||null:null;
  return {porNodo,porIp,z:porNodo||porIp};
}
/* la primera IP libre de la red (los clientes dados de baja dejan su IP libre). Solo se calcula con la lista completa de clientes: un técnico que ve apenas los de sus órdenes
   no puede saber cuáles están usadas, así que a él no se le sugiere una (la oficina se la dice). La última palabra la tiene el router. */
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
function guiaCajaCerca(from){
  if(!from||!hasGeo(from))return null;
  let best=null;
  for(const p of redList()){
    if(p.tipo!=='nap'||!hasGeo(p)||(p.puertos&&napUsed(p.id)>=p.puertos))continue;
    const d=distM(from,p);
    if(!best||d<best.d)best={p,d};
  }
  return best;
}
/* qué le falta cargar a un cliente que se está instalando (c: tec, nodo, ip, nap, napPuerto); conCaja: el perfil puede cargar la caja */
function guiaFaltan(c,conCaja){
  const f=[];
  if(!c.tec)f.push('si es por fibra o por antena');
  else if(c.tec==='fibra'){
    if(conCaja&&!c.nap)f.push('la caja NAP');
    else if(conCaja&&!c.napPuerto)f.push('el puerto de la caja');
    if(!String(c.nodo||'').trim())f.push('el PON');
  }else if(!String(c.nodo||'').trim())f.push('el nodo al que apunta la antena');
  if(c.tec&&!ipsDe(c).length)f.push('la IP');
  return f;
}
/* el aviso de la tarjeta de una orden de instalación abierta */
function guiaOrdenHTML(c){
  if(!c||!(can('editarClientes')||can('ubicacion')))return '';
  const f=guiaFaltan(c,can('red'));
  if(!f.length)return '';
  return `<div class="notice info" data-guia-orden><b>Antes de instalar:</b> falta cargar ${f.map(esc).join(', ')}. <button class="btn small" type="button" data-oact="guia">Completar</button></div>`;
}

function guiaRender(el,ctx){
  const box=$('#cf-guia',el);if(!box)return;
  const g=i=>{const n=$('#'+i,el);return n?n.value.trim():'';};
  const tec=g('cf-tec'),nodo=g('cf-nodo'),ip=g('cf-ip'),napSel=$('#cf-nap',el),nap=napSel?napSel.value:'',pu=g('cf-nap-puerto');
  const btn=(act,v,txt,on)=>`<button class="btn small${on?' primary':''}" type="button" data-g="${act}" data-v="${esc(v)}">${esc(txt)}</button>`;
  const fila=h=>`<div class="actions start" style="margin-top:6px">${h}</div>`;
  const h=[];
  if(!tec){
    h.push('<div><b>¿La instalación es por fibra o por antena?</b></div>'+fila(btn('tec','fibra','Fibra óptica')+btn('tec','wireless','Antena wireless')));
  }else{
    const zs=guiaZonas(tec),{porNodo,porIp,z}=guiaZonaDe(tec,nodo,ip),fib=tec==='fibra';
    if(fib&&napSel){
      if(nap){
        const p=redGet(nap);
        h.push('<div>✔ Caja: <b>'+esc(p?p.nombre:'elegida')+'</b>'+(pu?' · puerto '+esc(pu):'. <b>Falta el puerto.</b>')+'</div>');
        const ponCaja=guiaPonDeCaja(nap);
        if(ponCaja&&!(z&&z.n===ponCaja))h.push('<div style="margin-top:6px">Esa caja es del <b>PON '+ponCaja+'</b>.</div>'+fila(btn('zona','pon'+ponCaja,'Usar PON '+ponCaja)));
      }else{
        h.push('<div><b>¿Ya tenés designada y localizada la caja NAP?</b></div>'+fila(btn('caja-si','','Sí, elegirla')+btn('caja-no','','Todavía no',ctx.cajaNo)));
        if(ctx.cajaNo){
          const gp=$('#cf-geo',el),cerca=guiaCajaCerca(gp&&parseCoords(gp.value));
          h.push('<div class="small" style="margin-top:6px">Pedile a la oficina que te designe la caja antes de instalar: hace falta un puerto libre.'+(cerca?' La más cercana con lugar es <b>'+esc(cerca.p.nombre)+'</b>, a '+esc(fmtDist(cerca.d))+'.':' Cargá la ubicación del cliente y te muestro la más cercana.')+'</div>'+(cerca?fila(btn('caja-usar',cerca.p.id,'Usar esa caja')):''));
        }
      }
    }
    h.push('<div style="margin-top:'+(h.length?'10':'0')+'px"><b>'+(fib?'¿De qué PON sale?':'¿A qué nodo apunta la antena?')+'</b></div>'+fila(zs.map(x=>btn('zona',x.k,x.corto,z&&z.k===x.k)).join('')));
    if(z){
      const ips=ipsDe({ip}),ipOk=ips.some(i=>i.startsWith(z.red));
      h.push('<div class="small" style="margin-top:6px">'+(fib?'PON':'Nodo')+' <b>'+esc(z.corto)+'</b> · las IP son <b>'+esc(z.red)+'X</b>.</div>');
      if(porNodo&&porIp&&porNodo!==porIp){const libre=guiaIpLibre(z.red,ctx.selfId);h.push('<div style="margin-top:6px"><b>Ojo:</b> el nodo dice <b>'+esc(porNodo.corto)+'</b> y la IP es de <b>'+esc(porIp.corto)+'</b>. Revisá cuál es.</div>'+(libre?fila(btn('ip',libre,'Usar la IP libre '+libre+' ('+porNodo.corto+')')):''));}
      else if(!ips.length){const libre=guiaIpLibre(z.red,ctx.selfId);h.push(libre?fila(btn('ip',libre,'Usar la IP libre '+libre)):'<div class="small" style="margin-top:6px">Pedile a la oficina la IP que sigue libre en esa red.</div>');}
      else if(!ipOk){const libre=guiaIpLibre(z.red,ctx.selfId);h.push('<div style="margin-top:6px"><b>Ojo:</b> la IP que hay no es de '+esc(z.corto)+'.</div>'+(libre?fila(btn('ip',libre,'Usar la IP libre '+libre)):''));}
    }else if(ip){
      const otra=guiaZonas(fib?'wireless':'fibra').find(x=>ipsDe({ip}).some(i=>i.startsWith(x.red)));
      if(otra)h.push('<div style="margin-top:6px"><b>Ojo:</b> esa IP es de '+(fib?'una antena':'fibra')+' ('+esc(otra.corto)+'), no de '+(fib?'fibra':'una antena')+'.</div>');
    }
    const f=guiaFaltan({tec,nodo,nap,napPuerto:pu,ip},!!napSel);
    h.push('<div class="small" style="margin-top:10px">'+(f.length?'Falta cargar: '+f.map(esc).join(', ')+'.':'✔ Datos técnicos completos.')+'</div>');
  }
  box.innerHTML=h.join('');
}
function guiaPonerNodo(el,nombre){
  const s=$('#cf-nodo-sel',el),t=$('#cf-nodo',el);if(!s||!t)return;
  let o=[...s.options].find(x=>x.value!==NODO_OTRO&&x.value&&norm(x.value)===norm(nombre));
  if(!o){o=new Option(nombre,nombre);s.insertBefore(o,[...s.options].find(x=>x.value===NODO_OTRO)||null);}
  s.value=o.value;t.hidden=true;t.value=o.value;
}
function bindGuia(el,selfId){
  const box=$('#cf-guia',el);if(!box)return;
  const ctx={cajaNo:false,selfId};
  const draw=()=>guiaRender(el,ctx);
  box.addEventListener('click',e=>{
    const b=e.target.closest('[data-g]');if(!b)return;
    const a=b.dataset.g,v=b.dataset.v,tecSel=$('#cf-tec',el),napSel=$('#cf-nap',el);
    if(a==='tec'&&tecSel){tecSel.value=v;tecSel.dispatchEvent(new Event('change',{bubbles:true}));}
    else if(a==='caja-si'&&napSel){napSel.scrollIntoView({block:'center'});napSel.focus();}
    else if(a==='caja-no'){ctx.cajaNo=true;}
    else if(a==='caja-usar'&&napSel){napSel.value=v;napSel.dispatchEvent(new Event('change',{bubbles:true}));}
    else if(a==='zona'){const z=guiaZonas(tecSel?tecSel.value:'').find(x=>x.k===v);if(z)guiaPonerNodo(el,guiaNombreNodo(z));}
    else if(a==='ip'){const i=$('#cf-ip',el);if(i){i.value=v;i.dispatchEvent(new Event('input',{bubbles:true}));}}
    draw();
  });
  ['cf-tec','cf-nodo-sel','cf-nap'].forEach(i=>{const n=$('#'+i,el);if(n)n.addEventListener('change',draw);});
  ['cf-ip','cf-nodo','cf-nap-puerto','cf-geo'].forEach(i=>{const n=$('#'+i,el);if(n)n.addEventListener('input',draw);});
  draw();
}
