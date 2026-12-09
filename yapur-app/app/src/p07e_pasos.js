/* ===== Instalación por etapas (fibra): el técnico va de a una etapa y el sistema le muestra solo lo que toca =====
   Casa → Caja → Tendido → Potencia → ONU (la levanta la oficina) → IP.
   Lo que ya está cargado se da por hecho (una etapa hecha no se vuelve a pedir); lo que solo pasa en la calle (tendido, potencia, ONU conectada) queda anotado en la orden:
   etpTend, etpPot, etpOnu (el técnico avisó que la ONU está conectada) y etpLev (la oficina levantó la ONU). Todo es una guía: no bloquea terminar la orden. */
const PASOS=[['casa','Casa'],['caja','Caja'],['tendido','Tendido'],['potencia','Potencia'],['onu','ONU'],['ip','IP']];
const PASOS_TIT={casa:'La casa del cliente',caja:'La caja NAP',tendido:'El tendido de la fibra',potencia:'La potencia',onu:'La ONU',ip:'La IP del cliente'};
/* corre solo para instalaciones por fibra que el técnico ya empezó («Llegué, empiezo»); las demás órdenes siguen con la guía de antes */
const pasosAplican=(c,o)=>!!c&&!!o&&o.tipo==='instalacion'&&o.estado==='en_curso'&&c.tec==='fibra'&&(can('editarClientes')||can('ubicacion'));
/* cada etapa con su estado; ctx.sinGeoCaja: el técnico siguió sin geolocalizar la caja (solo vale mientras tiene abierta la pantalla) */
function pasosEstado(c,o,ctx){
  ctx=ctx||{};
  const nap=c.nap?redGet(c.nap):null,pon=guiaZonaDe('fibra',c.nodo,'').porNodo;
  const ok={
    casa:hasGeo(c),
    caja:!!(pon&&c.nap&&nap&&c.napPuerto&&(hasGeo(nap)||ctx.sinGeoCaja)),
    tendido:!!o.etpTend,
    potencia:!!o.etpPot,
    onu:!!(o.etpLev&&!guiaVacio(c.equipo)),
    ip:ipsDe(c).length>0};
  return PASOS.map(([k,t])=>({k,t,ok:ok[k]}));
}
const pasosTira=st=>{const cur=st.findIndex(x=>!x.ok);return st.map((x,i)=>`<span class="chip ${x.ok?'ok':i===cur?'accent':''}">${x.ok?'✔':i+1} ${esc(x.t)}</span>`).join(' ');};
/* la tarjeta de la orden: en qué etapa va y el botón para seguir; la oficina ve además el aviso de «levantar la ONU» */
function pasosCardHTML(c,o){
  let h='';
  if(o.etpOnu&&!o.etpLev&&can('editarClientes')){
    const nap=c.nap?redGet(c.nap):null;
    h+=`<div class="notice warn" data-lev><div><b>La ONU está conectada: falta levantarla.</b> ${esc(c.nombre||'')} · serie <span class="mono">${esc(c.equipo||'sin cargar')}</span>${c.nodo?' · '+esc(c.nodo):''}${nap?' · '+esc(nap.nombre)+(c.napPuerto?' puerto '+esc(c.napPuerto):''):''}.</div><button class="btn block primary" type="button" data-oact="lev" style="margin-top:8px">Ya la levanté</button></div>`;
  }
  if(!pasosAplican(c,o))return h;
  const st=pasosEstado(c,o),cur=st.findIndex(x=>!x.ok);
  if(cur<0)return h+`<div class="notice info" data-pasos><div><b>Instalación: todo listo.</b> Ya podés terminar la orden.</div><div class="small" style="margin-top:4px">${pasosTira(st)}</div><button class="btn block" type="button" data-oact="pasos" style="margin-top:8px">Ver los pasos</button></div>`;
  return h+`<div class="notice info" data-pasos><div><b>Instalación · paso ${cur+1} de ${st.length}: ${esc(PASOS_TIT[st[cur].k])}</b></div><div class="small" style="margin-top:4px">${pasosTira(st)}</div><button class="btn block primary" type="button" data-oact="pasos" style="margin-top:8px">${st.some(x=>x.ok)?'Seguir la instalación':'Empezar la instalación'}</button></div>`;
}
const pasosMsgHora=ts=>ts?new Date(ts).toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit',hour12:false}):'';
/* ----- los paneles, uno por etapa ----- */
function pasosPanel(k,c,o,ctx){
  const btn=(a,v,txt,on)=>`<button class="btn${on?' primary':' small'}" type="button" data-ps="${a}" data-v="${esc(v)}">${esc(txt)}</button>`;
  const fila=h=>`<div class="actions start" style="margin-top:8px">${h}</div>`;
  const aviso=ctx.msg?`<div class="small" style="margin-top:8px"><b>${esc(ctx.msg)}</b></div>`:'';
  const gps=(kind,id,txtBtn,guardar)=>{
    if(ctx.cap&&ctx.capKind===kind&&ctx.capId===id){
      const base=kind==='caja'&&hasGeo(c)?distM(c,ctx.cap):null;
      return `<div style="margin-top:8px">Tomé tu ubicación (precisión ${esc(Math.round(ctx.cap.acc))} m)${base!=null?'; queda a <b>'+esc(fmtDist(base))+'</b> de la casa del cliente'+(base>GUIA_LEJOS?'. <b>Es lejos: ¿seguro que estás frente a la caja?</b>':''):''}.</div>`+fila(btn(guardar,id,'Guardar la ubicación',true)+btn('gps-no','','Volver a tomar'));
    }
    if(ctx.buscando)return `<div style="margin-top:8px">${esc(ctx.msg||'Buscando tu ubicación…')}</div>`;
    return aviso+fila(btn('gps-'+kind,id,txtBtn,true));
  };
  if(k==='casa'){
    if(!(can('ubicacion')||can('editarClientes')))return '<p>Pedile a la oficina que cargue la ubicación del cliente.</p>';
    return `<p><b>¿Ya encontraste la casa del cliente?</b> Pará frente a la casa y guardá su ubicación: queda para los próximos reclamos y visitas.</p>`+gps('casa',c.id,'Estoy en la casa: tomar la ubicación','guardar-casa');
  }
  if(k==='caja'){
    const pon=guiaZonaDe('fibra',c.nodo,'').porNodo,nap=c.nap?redGet(c.nap):null,from=hasGeo(c)?c:null;
    if(!pon||ctx.verPon){
      const sug=nap?guiaPonDeCaja(nap.id):0;
      return `<p><b>¿De qué PON sale?</b> Con el PON elegido, la lista de cajas muestra solo las de ese PON.</p>${sug?`<div class="small">La caja que figura es del <b>PON ${sug}</b>.</div>`:''}`+fila(GUIA_PONS.map(x=>btn('pon',x.k,x.corto,pon&&pon.k===x.k||(!pon&&sug===x.n))).join(''));
    }
    const cab=`<div class="small">PON <b>${pon.n}</b> · las IP son ${esc(pon.red)}X <button class="btn small ghost" type="button" data-ps="pon-cambiar">Cambiar</button></div>`;
    if(!nap){
      const cerca=guiaCajaCerca(from,pon.n);
      let t='<b>Vamos a la caja.</b> Elegí de cuál sale el cliente (hace falta un puerto libre).';
      if(!from)t+=' Falta la ubicación del cliente.';
      else if(cerca)t+=' La más cercana con lugar es <b>'+esc(cerca.p.nombre)+'</b>'+(napRef(cerca.p)?' ('+esc(napRef(cerca.p))+')':'')+', a '+esc(fmtDist(cerca.d))+'.'+(cerca.d>GUIA_LEJOS?' Queda lejos: puede que falte cargar la caja de esta zona.':'');
      else t+=' Ninguna caja de este PON con ubicación tiene un puerto libre: puede que falte cargar la caja de esta zona (se carga en la pestaña Red).';
      return cab+`<p style="margin-top:8px">${t}</p>`+(cerca?fila(btn('caja',cerca.p.id,'Usar la más cercana',true)):'')+
        `<div class="field" style="margin-top:8px"><label for="ps-nap">Caja NAP</label><select id="ps-nap">${napOptionsHTML('',from,'Elegí la caja',pon.n,ctx.todas)}</select><div class="hint" id="ps-nap-pon">${napPonHint('',pon.n,ctx.todas)}</div></div>`;
    }
    const cajaTxt=`<div>✔ Caja: <b>${esc(nap.nombre)}</b>${napRef(nap)?' ('+esc(napRef(nap))+')':''}${c.napPuerto?' · puerto <b>'+esc(c.napPuerto)+'</b>':''} <button class="btn small ghost" type="button" data-ps="caja-cambiar">Cambiar caja</button></div>`;
    if(!c.napPuerto){
      const pl=guiaPuertosLibres(nap.id,c.id,8);
      let h=cab+'<p style="margin-top:8px">'+cajaTxt+'</p>';
      if(pl&&pl.llena)h+='<p><b>Esa caja está llena.</b> Elegí otra.</p>'+fila(btn('caja-cambiar','','Elegir otra caja',true));
      else{
        if(pl&&pl.libres.length)h+='<p><b>¿Qué puerto usaste?</b> Puertos libres: '+pl.libres.join(', ')+'.</p>'+fila(pl.libres.map((n,i)=>btn('puerto',n,i?String(n):'Usar el puerto '+n+' (libre)',!i)).join(''));
        else h+='<p><b>¿Qué puerto usaste?</b></p>';
        h+=`<div class="field" style="margin-top:8px"><label for="ps-pu">Otro puerto</label><input id="ps-pu" type="number" min="1" max="${esc(nap.puertos||288)}" inputmode="numeric" value="${esc(ctx.pu||'')}"></div>`+fila(btn('puerto-otro','','Guardar ese puerto'));
      }
      return h+aviso;
    }
    if(!hasGeo(nap)&&!ctx.sinGeoCaja){
      const puede=can('red');
      return cab+'<p style="margin-top:8px">'+cajaTxt+'</p><p><b>La caja no está geolocalizada.</b> '+(puede?'Si estás frente a ella, guardá su ubicación y queda para los próximos que se instalen.':'Hay que geolocalizarla (se hace en la pestaña Red, estando frente a la caja).')+'</p>'+(puede?gps('caja',nap.id,'Estoy frente a la caja: tomar su ubicación','guardar-caja'):'')+fila(btn('sin-geo-caja','','Seguir sin geolocalizarla'));
    }
    return cab+'<p style="margin-top:8px">'+cajaTxt+'</p>';
  }
  if(k==='tendido'){
    const nap=c.nap?redGet(c.nap):null;
    return `<p><b>Hacé el tendido</b> de la fibra desde ${nap?'<b>'+esc(nap.nombre)+'</b>'+(c.napPuerto?' (puerto '+esc(c.napPuerto)+')':''):'la caja'} hasta la casa del cliente.</p><p class="small">Cuando la fibra esté tendida y pasada hasta adentro, tocá el botón.</p>`+fila(btn('tendido','','Tendido hecho',true));
  }
  if(k==='potencia'){
    return `<p><b>Medí la potencia</b> con el medidor, en la punta de la fibra que llega a la casa (todavía sin conectar la ONU).</p>
      <div class="field"><label for="ps-pot">Potencia medida (dBm)</label><input id="ps-pot" inputmode="decimal" autocomplete="off" placeholder="-19,5" value="${esc(ctx.pot||'')}"><div class="hint" id="ps-pot-st" aria-live="polite"></div></div>`+aviso+
      fila(btn('potencia','','Guardar la medida',true)+btn('potencia-sin','','No tengo medidor: seguir'));
  }
  if(k==='onu'){
    const sn=String(c.equipo||'').trim();
    if(!sn||ctx.editSn)return `<p><b>Serie de la ONU.</b> Está en la etiqueta del equipo (empieza con TPLG). La oficina la necesita para levantarla.</p>
      <div class="field"><label for="ps-sn">Serie de la ONU</label><input id="ps-sn" class="mono" autocapitalize="characters" autocomplete="off" placeholder="TPLG…" value="${esc(ctx.sn!=null?ctx.sn:sn)}"></div>`+aviso+fila(btn('serie','','Guardar la serie',true)+(sn?btn('serie-no','','Cancelar'):''));
    if(!o.etpOnu)return `<p><b>Conectá la ONU</b> a la fibra y enchufala.</p><div class="small">Serie <span class="mono">${esc(sn)}</span> <button class="btn small ghost" type="button" data-ps="serie-cambiar">Cambiar</button></div><p style="margin-top:8px"><b>¿Ya está conectada?</b> Al avisar, la oficina la levanta y vos esperás acá.</p>`+fila(btn('onu','','Sí, la ONU está conectada',true));
    return `<p><b>Esperando que la oficina levante la ONU…</b></p><div class="small">Serie <span class="mono">${esc(sn)}</span> · avisaste a las ${esc(pasosMsgHora(o.etpOnu))} hs. Esta pantalla sigue sola apenas esté levantada.</div>`+
      (can('editarClientes')?fila(btn('lev','','Ya la levanté',true)):'')+fila(btn('onu-no','','Todavía no está conectada'));
  }
  if(k==='ip'){
    const ips=ipsDe(c);
    if(ips.length)return `<p><b>La ONU ya está levantada.</b></p><p>IP del cliente: <b class="mono">${esc(ips.join(', '))}</b></p>`;
    return `<p><b>La ONU ya está levantada.</b></p><p>Todavía no hay una IP en la ficha del cliente: la oficina la carga cuando la ve en el DHCP.</p>`+
      (can('editarClientes')?`<div class="field"><label for="ps-ip">IP del cliente</label><input id="ps-ip" class="mono" inputmode="decimal" autocomplete="off" value="${esc(ctx.ip||'')}"></div>`+aviso+fila(btn('ip','','Guardar la IP',true)):'')+
      fila(btn('terminar','','Terminar la orden igual',!can('editarClientes')));
  }
  return '';
}
/* lo que se muestra cuando ya no falta ninguna etapa */
function pasosFinHTML(c,o){
  const f=guiaFaltanCliente(c,guiaCampos(null,c),true).filter(x=>x[0]!=='equipo'&&x[0]!=='pot');
  return `<p><b>✔ Instalación completa.</b> Ya podés terminar la orden.</p>${f.length?`<div class="notice info"><div>Antes de irte, falta: ${f.map(x=>esc(x[1])).join(', ')}.</div><button class="btn small" type="button" data-ps="datos" style="margin-top:6px">Completar los datos del cliente</button></div>`:''}<div class="actions start" style="margin-top:8px"><button class="btn primary" type="button" data-ps="terminar">Terminar la orden</button></div>`;
}
function pasosDibujar(root,ctx){
  const o=S.ordenes.get(ctx.oid),c=o&&S.clientes.get(o.clientId);
  if(!o||!c){root.innerHTML='<p>No encuentro esta orden.</p>';return;}
  if(!ORD_OPEN(o)){root.innerHTML='<p>Esta orden ya está cerrada.</p>';return;}
  const st=pasosEstado(c,o,ctx),cur=st.findIndex(x=>!x.ok);
  root.innerHTML=`<div><b>${esc(c.nombre||'')}</b><div class="small muted">${esc((c.dir||'')+(c.loc?', '+c.loc:''))}</div></div><div>${pasosTira(st)}</div>`+
    `<div class="notice info" id="ps-panel">${cur<0?pasosFinHTML(c,o):`<div class="small muted" style="margin-bottom:6px">Paso ${cur+1} de ${st.length}</div>`+pasosPanel(st[cur].k,c,o,ctx)}</div>`;
  const pot=$('#ps-pot',root);if(pot)pasosPotAviso(root,ctx);
}
function pasosPotAviso(root,ctx){
  const st=$('#ps-pot-st',root),inp=$('#ps-pot',root);if(!st||!inp)return;
  const v=num(inp.value);
  if(!inp.value.trim()||!(v<0&&v>-60)){st.className='hint';st.textContent='';return;}
  const mala=ctx.umbral!=null&&v<ctx.umbral;
  st.className='hint'+(mala?' bad':'');
  st.textContent=mala?'Es peor que '+String(ctx.umbral).replace('.',',')+' dBm: revisá los conectores y la fibra.':'Está bien.';
}
/* toma el GPS y deja la lectura en ctx.cap para que el técnico la confirme (no se guarda sola) */
async function pasosGps(ctx,kind,id,draw){
  if(ctx.buscando)return;
  ctx.buscando=true;ctx.cap=null;ctx.msg=kind==='caja'?'Buscando tu ubicación… quedate al lado de la caja.':'Buscando tu ubicación… quedate frente a la casa.';draw();
  try{const r=await gpsStart(b=>{ctx.msg='Buscando tu ubicación… precisión '+Math.round(b.acc)+' m.';draw();}).promise;ctx.cap=r;ctx.capKind=kind;ctx.capId=id;ctx.msg='';}
  catch(e){ctx.msg=e&&e.code===1?'No tengo permiso para usar la ubicación del celular: activala y probá de nuevo.':'No pude tomar tu ubicación. Probá de nuevo, mejor al aire libre.';}
  ctx.buscando=false;
}
const pasosSerie=t=>String(t||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
async function pasosAccion(ctx,a,v,root){
  const o=S.ordenes.get(ctx.oid),c=o&&S.clientes.get(o.clientId);if(!o||!c)return;
  const cli=patch=>putItem('clientes',clientShard(c.id),c.id,Object.assign({},patch,{mod:Date.now()}));
  const nueva=()=>{ctx.msg='';};
  if(a==='gps-casa'||a==='gps-caja'){await pasosGps(ctx,a.slice(4),v,()=>pasosDibujar(root,ctx));return;}
  if(a==='gps-no'){ctx.cap=null;nueva();return;}
  if(a==='guardar-casa'){const r=ctx.cap;if(!r)return;await cli({lat:Math.round(r.lat*1e6)/1e6,lng:Math.round(r.lng*1e6)/1e6});ctx.cap=null;nueva();toast('Ubicación del cliente guardada');return;}
  if(a==='guardar-caja'){const r=ctx.cap;if(!r||!can('red'))return;await putItem('red','puntos',v,{lat:Math.round(r.lat*1e6)/1e6,lng:Math.round(r.lng*1e6)/1e6,mod:Date.now()});await esperarRed(v,x=>hasGeo(x));ctx.cap=null;nueva();toast('Ubicación de la caja guardada');return;}
  if(a==='pon'){const z=GUIA_PONS.find(x=>x.k===v);if(z){await cli({nodo:guiaNombreNodo(z)});ctx.verPon=false;nueva();}return;}
  if(a==='pon-cambiar'){ctx.verPon=true;return;}
  if(a==='caja'){await cli({nap:v,napPuerto:null});nueva();return;}
  if(a==='caja-cambiar'){await cli({nap:null,napPuerto:null});ctx.sinGeoCaja=false;nueva();return;}
  if(a==='puerto'||a==='puerto-otro'){
    const n=a==='puerto'?parseInt(v,10):parseInt(($('#ps-pu',root)||{}).value,10),nap=c.nap?redGet(c.nap):null;ctx.pu=($('#ps-pu',root)||{}).value||'';
    if(!(n>=1)){ctx.msg='El puerto tiene que ser un número.';return;}
    if(nap&&nap.puertos&&n>nap.puertos){ctx.msg=nap.nombre+' tiene '+nap.puertos+' puertos: el '+n+' no existe.';return;}
    const otro=napClients(c.nap).find(x=>x.id!==c.id&&parseInt(x.napPuerto,10)===n);
    if(otro){ctx.msg='El puerto '+n+' ya figura usado'+(clientVisible(otro)?' por '+otro.nombre:' por otro cliente')+'. Revisalo.';return;}
    await cli({napPuerto:n});ctx.pu='';nueva();return;
  }
  if(a==='sin-geo-caja'){ctx.sinGeoCaja=true;return;}
  if(a==='tendido'){await saveOrder(o,{etpTend:Date.now()});return;}
  if(a==='potencia'||a==='potencia-sin'){
    if(a==='potencia-sin'){await saveOrder(o,{etpPot:Date.now(),etpPotSin:true});return;}
    const inp=$('#ps-pot',root),t=inp?inp.value.trim():'';ctx.pot=t;
    const rx=num(t);
    if(!t||!(rx<0&&rx>-60)){ctx.msg='La potencia va en dBm y en negativo, por ejemplo -19,5.';return;}
    const quien=(tecById(S.tecId)||{}).nombre,cur=S.clientes.get(c.id)||c,h=Array.isArray(cur.hist)?cur.hist:[];
    const d=('Instalación · '+potFmt(rx)+' dBm · medida con medidor'+(quien?' · '+quien:'')).slice(0,120);
    await cli({hist:h.concat([{f:todayStr(),t:'potencia',d}]).slice(-80)});
    await saveOrder(o,{etpPot:Date.now(),etpPotRx:rx});ctx.pot='';nueva();return;
  }
  if(a==='serie'){
    const inp=$('#ps-sn',root),sn=pasosSerie(inp?inp.value:'');ctx.sn=inp?inp.value:'';
    if(sn.length<6){ctx.msg='Escribí la serie completa de la etiqueta (por ejemplo TPLGC70AD1B2).';return;}
    const otro=[...S.clientes.values()].find(x=>x.id!==c.id&&x.estado!=='baja'&&!guiaVacio(x.equipo)&&pasosSerie(x.equipo)===sn);
    if(otro&&clientVisible(otro)){ctx.msg='Esa serie ya figura en '+otro.nombre+'. Revisala.';return;}
    await cli({equipo:sn});ctx.editSn=false;ctx.sn=null;nueva();return;
  }
  if(a==='serie-cambiar'){ctx.editSn=true;ctx.sn=null;return;}
  if(a==='serie-no'){ctx.editSn=false;ctx.sn=null;nueva();return;}
  if(a==='onu'){await saveOrder(o,{etpOnu:Date.now(),etpOnuPor:S.tecId||null});return;}
  if(a==='onu-no'){await saveOrder(o,{etpOnu:null});return;}
  if(a==='lev'){if(!can('editarClientes'))return;await saveOrder(o,{etpLev:Date.now()});toast('ONU levantada');return;}
  if(a==='ip'){
    const inp=$('#ps-ip',root),t=inp?inp.value.trim():'';ctx.ip=t;
    const ip=ipUnica(t);
    if(!ip){ctx.msg='Escribí una IP válida, por ejemplo 10.20.43.57.';return;}
    const otro=[...S.clientes.values()].find(x=>x.id!==c.id&&x.estado!=='baja'&&ipsDe(x).includes(ip));
    if(otro&&clientVisible(otro)){ctx.msg='Esa IP ya figura en '+otro.nombre+'.';return;}
    await cli({ip});ctx.ip='';nueva();return;
  }
  if(a==='datos'){closeModal();GUIA_FORZAR=c.id;openClientForm(c.id);guiaMostrar();return;}
  if(a==='terminar'){closeModal();openFinishOrder(o);return;}
}
function abrirPasos(oid){
  const o=S.ordenes.get(oid);if(!o)return;
  const ctx={oid,msg:'',cap:null,capKind:'',capId:'',buscando:false,umbral:null,pot:'',sn:null,pu:'',verPon:false,todas:false,sinGeoCaja:false,editSn:false,ip:''};
  let subs=[];
  openModal({title:'Instalación paso a paso',html:'<div class="stack" id="ps-root"></div>',onClose:()=>{subs.forEach(f=>f());subs=[];},
    onMount(el){
      const root=$('#ps-root',el),draw=()=>{if(root.isConnected)pasosDibujar(root,ctx);};
      NET.api('GET','/api/olt/cliente/'+encodeURIComponent(o.clientId)).then(d=>{if(d&&d.umbral!=null){ctx.umbral=d.umbral;pasosPotAviso(root,ctx);}}).catch(()=>{});
      /* las novedades de las órdenes, los clientes y la red (por ejemplo, la oficina levantó la ONU) redibujan la pantalla, salvo si el técnico está escribiendo */
      const escribiendo=()=>{const a=document.activeElement;return !!a&&root.contains(a)&&/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName);};
      subs=['ordenes','clientes','red'].map(n=>S.db.collection(n).onSnapshot(()=>{if(!escribiendo())draw();}));
      root.addEventListener('click',async e=>{
        const t=e.target.closest('[data-nap-pon]');
        if(t){ctx.todas=t.dataset.napPon==='0';draw();return;}
        const b=e.target.closest('[data-ps]');if(!b||b.disabled)return;
        b.disabled=true;
        try{await pasosAccion(ctx,b.dataset.ps,b.dataset.v,root);}catch(err){dbError(err);}
        draw();
      });
      root.addEventListener('input',e=>{
        if(e.target.id==='ps-pot'){ctx.pot=e.target.value;pasosPotAviso(root,ctx);}
        else if(e.target.id==='ps-sn')ctx.sn=e.target.value;
        else if(e.target.id==='ps-pu')ctx.pu=e.target.value;
      });
      root.addEventListener('change',async e=>{
        if(e.target.id!=='ps-nap'||!e.target.value)return;
        const o2=S.ordenes.get(ctx.oid);if(!o2)return;
        try{await putItem('clientes',clientShard(o2.clientId),o2.clientId,{nap:e.target.value,napPuerto:null,mod:Date.now()});}catch(err){dbError(err);}
        draw();
      });
      draw();
    }});
}
