/* ===== cobranzas ===== */
const CB={sub:'cobrar',fecha:'',mq:'',dq:'',min:1};
const newRecibo=f=>'R'+f.replace(/-/g,'').slice(2)+'-'+Math.random().toString(36).slice(2,5).toUpperCase();
const paymentsOfReceipt=r=>[...S.pagos.values()].filter(p=>p.recibo===r);
const paymentsOn=d=>[...S.pagos.values()].filter(p=>p.fecha===d).sort((a,b)=>(b.hora||'').localeCompare(a.hora||''));
function allocate(sel,received){
  let left=received;const out=[];
  for(const p of sel){if(left<=0)break;const a=Math.min(p.rest,left);out.push(p.cid?{cid:p.cid,per:p.per,monto:a}:{per:p.per,monto:a});left-=a;}   /* cid: el servicio, cuando se cobra una cuenta con varios */
  if(left>0&&out.length)out[out.length-1].monto+=left;
  return out;
}
/* Datos del recibo (formato del recibo en papel): quién emite, a quién, qué se cobra y el período */
/* los renglones del recibo. En una cuenta con varios servicios, los que son iguales (mismo concepto, mismo mes y mismo precio) van en un solo renglón
   «… - 4 conexiones» con cantidad 4, así el recibo no se alarga con cada conexión y entra en media hoja; los distintos quedan cada uno con el nombre de su servicio */
function lineasDe(ps,multi,svc,cond){
  const mixto=new Set(ps.map(cond)).size>1;   /* varios medios en un recibo: cada renglón dice con cuál se pagó (en el celular la columna «Condición de pago» no entra) */
  const base=p=>(p.concepto==='mensualidad'?'Abono Mensual Servicio de Internet'+(p.per?' ('+monthLabel(p.per).toLowerCase()+')':''):(CONCEPTOS[p.concepto]||'Otro')+(p.nota?': '+p.nota:''))+(mixto?' - '+cond(p):'');
  const out=[],idx=new Map();
  for(const p of ps){
    const unit=Number(p.monto)||0,b=base(p),k=multi?b+'|'+unit+'|'+cond(p):null;
    if(k&&idx.has(k)){idx.get(k).cant++;continue;}
    const l={b,desc:b+(multi&&svc(p)?' - '+svc(p):''),cant:1,cond:cond(p),unit};
    out.push(l);if(k)idx.set(k,l);
  }
  return out.map(l=>({desc:l.cant>1?l.b+' - '+l.cant+' conexiones':l.desc,cant:l.cant,cond:l.cond,unit:l.unit}));
}
/* lo que le queda por pagar de cada mes después de este recibo: el precio del mes menos todo lo cobrado (sin anular) hasta este recibo.
   Es lo que hace falta para que el recibo de un pago parcial diga que queda un saldo. Un recibo anulado no lleva saldo. */
function saldosDeRecibo(ps){
  const mens=ps.filter(p=>p.concepto==='mensualidad'&&p.per&&!p.anulado);if(!mens.length)return [];
  const p0=mens[0],marca=(p0.fecha||'')+' '+(p0.hora||''),cl=new Map();
  mens.forEach(p=>cl.set(p.c+'|'+p.per,{cid:p.c,per:p.per}));
  const out=[];
  for(const {cid,per} of cl.values()){
    const c=S.clientes.get(cid);if(!c||c.sinCargo)continue;
    const precio=priceAt(c,per);if(!(precio>0))continue;
    let pagado=0;
    /* «hasta este recibo»: los del mismo recibo, y los hechos antes (por la hora del servidor; si falta, por fecha y hora y, empatados, por el id, que empieza con la hora en que se creó) */
    const antes=x=>x.recibo===p0.recibo||(x.srvTs&&p0.srvTs?x.srvTs<=p0.srvTs:(((x.fecha||'')+' '+(x.hora||''))<marca||(((x.fecha||'')+' '+(x.hora||''))===marca&&String(x.id||'')<=String(p0.id||''))));
    for(const x of S.pagos.values())if(x.c===cid&&x.per===per&&x.concepto==='mensualidad'&&!x.anulado&&antes(x))pagado+=Number(x.monto)||0;
    const falta=Math.round((precio-pagado)*100)/100,ahora=ps.filter(x=>x.c===cid&&x.per===per&&x.concepto==='mensualidad'&&!x.anulado).reduce((t,x)=>t+(Number(x.monto)||0),0);
    if(falta>0.005&&pagado>0)out.push({cid,per,precio,pagado,falta,antes:Math.round((pagado-ahora)*100)/100});
  }
  return out.sort((a,b)=>a.per.localeCompare(b.per));
}
/* Pago parcial: el recibo muestra el importe del mes completo (18.000), lo que se entregó hasta este recibo (17.000) y el saldo (1.000).
   Los renglones del mes parcial van al precio del mes (un solo renglón por mes y servicio) para que el importe coincida con la suma. Sin saldo, el recibo no cambia en nada. */
function pagosConImporte(ps,sd){
  if(!sd.length)return ps;
  const k=new Map(sd.map(x=>[x.cid+'|'+x.per,x])),visto=new Set();
  return ps.filter(p=>{const q=p.c+'|'+p.per;if(p.concepto!=='mensualidad'||!k.has(q))return true;if(visto.has(q))return false;visto.add(q);return true;})
    .map(p=>{const x=p.concepto==='mensualidad'&&k.get(p.c+'|'+p.per);return x?Object.assign({},p,{monto:x.precio}):p;});
}
function saldoLineas(d){
  const sd=d.saldos||[];if(!sd.length)return [];
  const falta=sd.reduce((t,x)=>t+x.falta,0),antes=sd.reduce((t,x)=>t+x.antes,0);
  /* «Pagado antes» solo aparece si el mes ya tenía pagos de recibos anteriores; la entrega es lo que se cobró en este recibo */
  return [...(antes>0.005?[['Pagado antes',antes]]:[]),['Entrega',d.total],['Saldo pendiente',falta]].map(([k,v])=>k+': '+fmtMoney(v));
}
function receiptData(recibo){
  const ps0=paymentsOfReceipt(recibo);if(!ps0.length)return null;
  /* un recibo de una cuenta con varios servicios lleva los datos de la cuenta principal y el nombre de cada servicio en su renglón */
  const multi=new Set(ps0.map(p=>p.c)).size>1,c0=S.clientes.get(ps0[0].c),head=multi?cuentaHead(c0):null,orden=new Map();
  if(multi&&head)cuentaMiembros(head).forEach((m,i)=>orden.set(m.id,i));
  const ps=ps0.sort((a,b)=>((orden.has(a.c)?orden.get(a.c):99)-(orden.has(b.c)?orden.get(b.c):99))||(a.per||'').localeCompare(b.per||''));
  const p0=ps[0],c=multi&&head?head:c0,R=S.ajustes.recibo||{};
  const svc=p=>{const m=S.clientes.get(p.c);return m?m.nombre:'';};
  const total=ps.reduce((s,p)=>s+(Number(p.monto)||0),0),sdo=saldosDeRecibo(ps),psL=pagosConImporte(ps,sdo);
  const cond=p=>p.metodo==='efectivo'?'Contado':(METODOS[p.metodo]||p.metodo||'');
  const conds=[...new Set(ps.map(cond))],medios=[...new Set(ps.map(p=>METODOS[p.metodo]||p.metodo||''))];   /* un recibo puede juntar varios medios de pago (efectivo + transferencia) */
  const mens=ps.filter(p=>p.concepto==='mensualidad'&&p.per);
  let periodo=null;
  if(mens.length){
    /* el período va del día en que empieza el ciclo del cliente al mismo día del mes siguiente, y el pago vence el día de vencimiento del ciclo en el mes siguiente
       (ciclo 1, noviembre: 01/11 al 01/12, vto. 10/12 · ciclo 2, noviembre: 13/11 al 13/12, vto. 20/12) */
    const pers=mens.map(p=>p.per).sort(),a=pers[0],z=addMonths(pers[pers.length-1],1),cfg=cicloCfg(cicloOf(c));
    periodo={desde:a+'-'+pad(Math.min(cfg.desde,daysIn(a))),hasta:z+'-'+pad(Math.min(cfg.desde,daysIn(z))),vto:z+'-'+pad(Math.min(cfg.hasta,daysIn(z)))};
  }
  return {
    nro:recibo,anulado:!!p0.anulado,fecha:p0.fecha,hora:p0.hora||'',total,cond:conds.join(' + '),periodo,
    emisor:{leyenda:String(R.leyenda||'').trim(),razon:String(R.razon||'').trim()||S.ajustes.empresa||'',cuit:String(R.cuit||'').trim(),iibb:String(R.iibb||'').trim(),dom:String(R.dom||'').trim(),
      tel:String(R.tel||'').trim(),web:String(R.web||'').trim(),pv:String(R.pv||'').trim(),alias:Array.isArray(R.alias)?R.alias.map(x=>String(x).trim()).filter(Boolean):[]},
    cliente:{nombre:c?c.nombre:'—',codigo:c&&c.codigo||'',dni:c&&c.dni||(multi?(ps.map(p=>S.clientes.get(p.c)).find(m=>m&&m.dni)||{}).dni||'':''),dir:c?[c.dir,c.loc].filter(Boolean).join(', '):'',iva:'Consumidor Final'},
    lineas:lineasDe(psL,multi,svc,cond),importe:psL.reduce((t,p)=>t+(Number(p.monto)||0),0),
    saldos:sdo,
    medio:medios.join(' + ')
  };
}
function receiptText(recibo){
  const d=receiptData(recibo);if(!d)return '';
  const e=d.emisor,c=d.cliente,L=[];
  if(d.anulado)L.push('*** RECIBO ANULADO: ESTE RECIBO NO TIENE VALIDEZ ***','');
  if(e.leyenda)L.push(e.leyenda);
  L.push(e.razon);
  const ident=[e.cuit&&'CUIT: '+e.cuit,e.iibb&&'Ingresos Brutos: '+e.iibb].filter(Boolean).join(' / ');if(ident)L.push(ident);
  if(e.dom)L.push(e.dom);
  const cont=[e.tel,e.web&&'Web: '+e.web].filter(Boolean).join(' / ');if(cont)L.push(cont);
  L.push('','RECIBO - NO VÁLIDO COMO FACTURA (ORIGINAL)',(e.pv?'Punto de venta: '+e.pv+'   ':'')+'Comp. Nro: '+d.nro,'Fecha de emisión: '+dmy(d.fecha)+(d.hora?' '+d.hora:''),'');
  L.push('Cliente: '+c.nombre+(c.codigo?' (#'+c.codigo+')':''));
  if(c.dni)L.push('DNI / CUIT / CUIL: '+c.dni);
  if(c.dir)L.push('Dirección: '+c.dir);
  L.push('Condición de venta: '+d.cond,'Condición frente al IVA: '+c.iva);
  if(d.periodo)L.push('Período facturado: '+dmy(d.periodo.desde)+' al '+dmy(d.periodo.hasta)+' · Vto. para el pago: '+dmy(d.periodo.vto));
  L.push('');
  d.lineas.forEach(l=>L.push(l.desc+(l.cant>1?'  x'+l.cant:'')+'  '+fmtMoney(l.unit*l.cant)));
  L.push('','IMPORTE TOTAL: '+fmtMoney(d.importe));
  saldoLineas(d).forEach(x=>L.push(x));
  if(e.alias.length)L.push('',...e.alias.map(a=>'Alias: '+a));
  if(d.anulado)L.push('','*** RECIBO ANULADO ***');
  return L.join('\n');
}
/* el recibo como en el papel: encabezado, datos del cliente, tabla y total */
const RC_CSS='.rc{background:#fff;color:#111;border:1px solid #222;font:13px/1.45 system-ui,sans-serif;max-width:640px;margin:0 auto;position:relative}.rc *{box-sizing:border-box}.rc .h{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;padding:10px 12px;border-bottom:1px solid #222}.rc .h b{font-size:15px}.rc .tt{text-align:center;font-weight:700;letter-spacing:.04em}.rc .nv{font-size:11px;text-align:right}.rc .b{padding:8px 12px;border-bottom:1px solid #222;overflow-wrap:anywhere}.rc .b div{margin:1px 0}.rc table{width:100%;table-layout:fixed;border-collapse:collapse}.rc .w1{width:12%}.rc .w2{width:20%}.rc .w3{width:19%}.rc th,.rc td{padding:5px 8px;border-bottom:1px solid #ccc;text-align:left;vertical-align:top}.rc th{background:#eee;font-size:11px;text-transform:uppercase}.rc .r{text-align:right;white-space:nowrap}.rc .tot{display:flex;justify-content:flex-end;gap:14px;padding:8px 12px;font-size:15px;font-weight:700;border-bottom:1px solid #222}.rc .tot.cs{border-bottom:0;padding-bottom:2px}.rc .sdo{text-align:right;padding:0 12px 7px;font-size:11px;line-height:1.4;color:#777;border-bottom:1px solid #222}.rc .sdo div:last-child{font-weight:600;color:#555}.rc .al{padding:8px 12px;font-size:12px}.rc .an{position:absolute;inset:40% 0 auto;text-align:center;font-size:34px;font-weight:800;color:#c00;transform:rotate(-12deg);opacity:.55;pointer-events:none}@media (max-width:520px){.rc{font-size:12.5px}.rc .h{display:block}.rc .tt,.rc .nv{text-align:left;margin-top:4px}.rc .cp{display:none}.rc .w1{width:13%}.rc .w2,.rc .w3{width:27%}.rc th,.rc td{padding:5px 5px}}';
function receiptHTML(d){
  const e=d.emisor,c=d.cliente;
  return `<style>${RC_CSS}</style><div class="rc">
    <div class="h"><div><b>${esc(e.leyenda||e.razon)}</b>${e.leyenda?`<div>${esc(e.razon)}</div>`:''}</div><div class="tt">RECIBO</div><div class="nv">ORIGINAL<br>NO VÁLIDO COMO FACTURA</div></div>
    <div class="b">${[e.cuit&&'CUIT: '+e.cuit,e.iibb&&'Ingresos Brutos: '+e.iibb].filter(Boolean).length?`<div>${esc([e.cuit&&'CUIT: '+e.cuit,e.iibb&&'Ingresos Brutos: '+e.iibb].filter(Boolean).join(' / '))}</div>`:''}
      ${e.dom?`<div>${esc(e.dom)}</div>`:''}${e.tel||e.web?`<div>${esc([e.tel,e.web&&'Web: '+e.web].filter(Boolean).join(' / '))}</div>`:''}
      <div>${e.pv?'Punto de venta: <b>'+esc(e.pv)+'</b> · ':''}Comp. Nro: <b>${esc(d.nro)}</b> · Fecha de emisión: <b>${esc(dmy(d.fecha))}</b>${d.hora?' '+esc(d.hora):''}</div></div>
    <div class="b"><div>Cliente: <b>${esc(c.nombre)}</b>${c.codigo?' (#'+esc(c.codigo)+')':''}</div>${c.dni?`<div>DNI / CUIT / CUIL: ${esc(c.dni)}</div>`:''}${c.dir?`<div>Dirección: ${esc(c.dir)}</div>`:''}
      <div>Condición de venta: ${esc(d.cond)} · Condición frente al IVA: ${esc(c.iva)}</div>
      ${d.periodo?`<div>Período facturado desde: ${esc(dmy(d.periodo.desde))} hasta: ${esc(dmy(d.periodo.hasta))} · Vto. para el pago: ${esc(dmy(d.periodo.vto))}</div>`:''}</div>
    <table><thead><tr><th>Producto / Servicio</th><th class="r w1">Cant.</th><th class="cp w2">Condición de pago</th><th class="r w3">Precio unit.</th><th class="r w3">Subtotal</th></tr></thead><tbody>
      ${d.lineas.map(l=>`<tr><td>${esc(l.desc)}</td><td class="r">${l.cant}</td><td class="cp">${esc(l.cond)}</td><td class="r">${esc(fmtMoney(l.unit))}</td><td class="r">${esc(fmtMoney(l.unit*l.cant))}</td></tr>`).join('')}</tbody></table>
    <div class="tot${d.saldos.length?' cs':''}"><span>Importe total:</span><span>${esc(fmtMoney(d.importe))}</span></div>${d.saldos.length?`<div class="sdo" data-saldo>${saldoLineas(d).map(x=>`<div>${esc(x)}</div>`).join('')}</div>`:''}
    ${e.alias.length?`<div class="al">${e.alias.map(a=>`<div>Alias: ${esc(a)}</div>`).join('')}</div>`:''}
    ${d.anulado?'<div class="an">ANULADO</div>':''}</div>`;
}
/* el recibo como imagen, igual que el papel: es lo que se manda por WhatsApp (un texto largo se ve feo y no parece un recibo) */
function receiptCanvas(d){
  const W=620,M=14,K=2,e=d.emisor,c=d.cliente,FONT='"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif',LN='#222';
  const render=(x,paint)=>{
    let y=0;
    const font=(s,b)=>{x.font=(b?'700 ':'400 ')+s+'px '+FONT;};
    /* parte un texto con tramos en negrita ([[texto,negrita],…]) en renglones del ancho w */
    const wrap=(segs,w,s)=>{
      const out=[];let cur=[],cx=0;
      segs.forEach(([t,b])=>String(t).split(' ').forEach(p=>{
        if(p==='')return;font(s,b);
        const pw=x.measureText(p).width,sp=cx?x.measureText(' ').width:0;
        if(cx&&cx+sp+pw>w){out.push(cur);cur=[];cx=0;}
        const px=cx?cx+x.measureText(' ').width:0;cur.push([p,b,px]);cx=px+pw;
      }));
      if(cur.length)out.push(cur);return out;
    };
    const text=(lines,x0,y0,s,lh)=>{if(paint)lines.forEach((ln,i)=>ln.forEach(([t,b,px])=>{font(s,b);x.textBaseline='middle';x.textAlign='left';x.fillStyle='#111';x.fillText(t,x0+px,y0+i*lh+lh/2);}));return lines.length*lh;};
    const rule=(yy,col)=>{if(paint){x.fillStyle=col||LN;x.fillRect(0,yy,W,1);}};
    const P=10;
    /* encabezado: emisor | RECIBO | original, no válido como factura */
    const hl=wrap([[e.leyenda||e.razon,true]],250,17);let hh=hl.length*22;
    const hr=e.leyenda?wrap([[e.razon,false]],250,13):[];hh+=hr.length*17;
    text(hl,P,y+P,17,22);text(hr,P,y+P+hl.length*22,13,17);
    if(paint){x.textBaseline='middle';x.fillStyle='#111';font(18,true);x.textAlign='center';x.fillText('RECIBO',W/2+10,y+P+11);
      font(10.5,false);x.textAlign='right';x.fillText('ORIGINAL',W-P,y+P+8);font(10.5,true);x.fillText('NO VÁLIDO COMO FACTURA',W-P,y+P+23);}
    y+=Math.max(hh,38)+P*2;rule(y);y+=1;
    /* datos del emisor y del comprobante */
    const ident=[e.cuit&&'CUIT: '+e.cuit,e.iibb&&'Ingresos Brutos: '+e.iibb].filter(Boolean).join(' / '),cont=[e.tel,e.web&&'Web: '+e.web].filter(Boolean).join(' / ');
    const b1=[];
    if(ident)b1.push([[ident,false]]);if(e.dom)b1.push([[e.dom,false]]);if(cont)b1.push([[cont,false]]);
    b1.push([...(e.pv?[['Punto de venta: ',false],[e.pv,true],[' · ',false]]:[]),['Comp. Nro: ',false],[d.nro,true],[' · Fecha de emisión: ',false],[dmy(d.fecha),true],[d.hora?' '+d.hora:'',false]]);
    y+=7;b1.forEach(sg=>{y+=text(wrap(sg,W-P*2,12.5),P,y,12.5,17);});y+=7;rule(y);y+=1;
    /* cliente */
    const b2=[[['Cliente: ',false],[c.nombre,true],[c.codigo?' (#'+c.codigo+')':'',false]]];
    if(c.dni)b2.push([['DNI / CUIT / CUIL: '+c.dni,false]]);if(c.dir)b2.push([['Dirección: '+c.dir,false]]);
    b2.push([['Condición de venta: '+d.cond+' · Condición frente al IVA: '+c.iva,false]]);
    if(d.periodo)b2.push([['Período facturado desde: '+dmy(d.periodo.desde)+' hasta: '+dmy(d.periodo.hasta)+' · Vto. para el pago: '+dmy(d.periodo.vto),false]]);
    y+=7;b2.forEach(sg=>{y+=text(wrap(sg,W-P*2,12.5),P,y,12.5,17);});y+=7;rule(y);y+=1;
    /* tabla: producto | cantidad | condición de pago | precio | subtotal */
    const cols=[[0,.36,'l'],[.36,.08,'r'],[.44,.2,'l'],[.64,.18,'r'],[.82,.18,'r']].map(([a,w,al])=>({x:Math.round(a*W),w:Math.round(w*W),al}));
    const heads=['PRODUCTO / SERVICIO','CANT.','CONDICIÓN DE PAGO','PRECIO UNIT.','SUBTOTAL'];
    if(paint){x.fillStyle='#eee';x.fillRect(0,y,W,24);}
    if(paint)heads.forEach((h,i)=>{const k=cols[i];font(9.5,true);x.textBaseline='middle';x.fillStyle='#333';x.textAlign=k.al==='r'?'right':'left';x.fillText(h,k.al==='r'?k.x+k.w-8:k.x+8,y+12);});
    y+=24;rule(y,'#ccc');y+=1;
    d.lineas.forEach(l=>{
      const dl=wrap([[l.desc,false]],cols[0].w-16,12.5),rh=Math.max(dl.length*17,17)+10;
      text(dl,cols[0].x+8,y+5,12.5,17);
      if(paint){x.fillStyle='#111';x.textBaseline='middle';font(12.5,false);
        x.textAlign='right';x.fillText(String(l.cant),cols[1].x+cols[1].w-8,y+5+8.5);
        x.textAlign='left';x.fillText(l.cond,cols[2].x+8,y+5+8.5);
        x.textAlign='right';x.fillText(fmtMoney(l.unit),cols[3].x+cols[3].w-8,y+5+8.5);x.fillText(fmtMoney(l.unit*l.cant),cols[4].x+cols[4].w-8,y+5+8.5);}
      y+=rh;rule(y,'#ccc');y+=1;
    });
    /* total */
    if(paint){x.fillStyle='#111';x.textBaseline='middle';x.textAlign='right';font(17,true);x.fillText(fmtMoney(d.importe),W-P-4,y+19);const tw=x.measureText(fmtMoney(d.importe)).width;font(15,true);x.fillText('Importe total:',W-P-4-tw-14,y+19);}
    y+=38;
    if(d.saldos.length){const sl=saldoLineas(d);sl.forEach((t,i)=>{if(paint){const u=i===sl.length-1;font(11.5,u);x.fillStyle=u?'#555':'#777';x.textAlign='right';x.textBaseline='middle';x.fillText(t,W-P-4,y+8+i*16);}});y+=2+16*sl.length;}
    rule(y);y+=1;
    if(e.alias.length){y+=7;e.alias.forEach(a=>{y+=text(wrap([['Alias: '+a,false]],W-P*2,12),P,y,12,16);});y+=7;}
    if(paint&&d.anulado){x.save();x.translate(W/2,y/2);x.rotate(-0.21);x.globalAlpha=.55;x.fillStyle='#c00';x.textAlign='center';x.textBaseline='middle';font(56,true);x.fillText('ANULADO',0,0);x.restore();}
    return y;
  };
  const mc=document.createElement('canvas').getContext('2d'),H=render(mc,false);
  const cv=document.createElement('canvas');cv.width=(W+M*2)*K;cv.height=(H+M*2)*K;
  const x=cv.getContext('2d');x.scale(K,K);x.fillStyle='#fff';x.fillRect(0,0,W+M*2,H+M*2);
  x.translate(M,M);render(x,true);
  x.setTransform(K,0,0,K,0,0);x.strokeStyle=LN;x.lineWidth=1;x.strokeRect(M+.5,M+.5,W-1,H-1);
  return cv;
}
/* cómo se manda el recibo como imagen según dónde esté la app (null = no se puede: se manda el texto, como antes):
   nativo (APK) abre el chat del cliente con la imagen adjunta · compartir (celular con navegador) abre el menú de compartir
   · portapapeles (computadora) copia la imagen y abre el chat para pegarla */
function reciboVia(){
  const b=window.YapurApp;
  if(b)return typeof b.shareImage==='function'?'nativo':null;
  try{
    if(/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)){
      if(navigator.canShare&&navigator.canShare({files:[new File(['x'],'r.png',{type:'image/png'})]}))return 'compartir';
      return null;
    }
    if(navigator.clipboard&&navigator.clipboard.write&&window.ClipboardItem)return 'portapapeles';
    if('download' in document.createElement('a')&&window.Blob&&window.URL&&URL.createObjectURL)return 'descarga';   /* navegadores viejos (Windows 8.1): no copian imágenes, pero sí descargan el archivo */
  }catch(e){}
  return null;
}
/* la pestaña de WhatsApp Web se reutiliza: cada recibo se abre en la misma pestaña (con otra pestaña, WhatsApp Web pide «Usar aquí» cada vez y la anterior se apaga) */
function abrirWhatsAppWeb(url){
  try{if(window.open(url,'yapur-wa'))return true;}catch(_){}
  NET.openExternal(url);return false;
}
/* en la computadora, los botones de WhatsApp reusan siempre la misma pestaña de WhatsApp Web (si no, cada mensaje abre una pestaña nueva y WhatsApp Web se queja de que ya está abierto) */
document.addEventListener('click',e=>{
  const a=e.target.closest&&e.target.closest('a[href^="https://web.whatsapp.com/send"]');
  if(!a||e.defaultPrevented||e.ctrlKey||e.metaKey||e.shiftKey||e.button)return;
  e.preventDefault();abrirWhatsAppWeb(a.href);
});
function mandarReciboWA(ev,d,tel,href){
  const nombre='Recibo-'+(d.anulado?'ANULADO-':'')+String(d.nro).replace(/[^A-Za-z0-9_-]/g,'')+'.png',cap=(d.anulado?'RECIBO ANULADO (sin validez) ':'Recibo ')+d.nro+' · '+(d.cliente.nombre||'')+' · '+fmtMoney(d.total);   /* el texto que acompaña la imagen dice a nombre de quién es: el abonado */
  mandarImagenWA(ev,tel,href,nombre,cap,()=>receiptCanvas(d));
}
/* manda una imagen (recibo o factura) por WhatsApp según dónde esté la app; hacerCanvas devuelve el canvas o una promesa de él.
   Si no se puede, se abre el enlace de WhatsApp con el texto (href) y no se pierde el envío. */
function mandarImagenWA(ev,tel,href,nombre,cap,hacerCanvas){
  const via=reciboVia(),afuera=()=>NET.openExternal(href);
  if(!via){if(window.YapurApp){ev.preventDefault();afuera();}return;}   /* sin imagen posible: el enlace con el texto (en el APK lo abre el puente) */
  ev.preventDefault();
  const seguir=cv=>{
  try{
    if(via==='nativo'){
      const r=String(window.YapurApp.shareImage(nombre,cv.toDataURL('image/png').split(',')[1],waNumber(tel),cap)||'');
      if(r!=='ok'){toast(r||'No se pudo abrir WhatsApp','bad');afuera();}
      return;
    }
    cv.toBlob(async blob=>{
      try{
        if(!blob)throw new Error('sin imagen');
        if(via==='compartir')await navigator.share({files:[new File([blob],nombre,{type:'image/png'})],text:cap});
        else if(via==='descarga'){   /* el navegador no copia imágenes: se baja el recibo y se abre el chat para adjuntarlo con el clip */
          const u=URL.createObjectURL(blob),a=document.createElement('a');a.href=u;a.download=nombre;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),30000);
          toast('Se descargó el recibo ('+nombre+'). En WhatsApp Web tocá el clip, elegí «Fotos y videos» y seleccioná ese archivo.');
          abrirWhatsAppWeb(waWebUrl(tel,cap));
        }else{await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);try{window.postMessage({yapurWA:{png:cv.toDataURL('image/png'),nombre}},'*');}catch(_){}   /* si la extensión de la oficina está instalada, pega sola la imagen en WhatsApp Web */
          toast('Recibo copiado como imagen: pegalo en el chat (Ctrl+V)');abrirWhatsAppWeb(waWebUrl(tel,cap));}
      }catch(err){if(err&&err.name==='AbortError')return;afuera();}
    },'image/png');
  }catch(err){afuera();}
  };
  try{const r=hacerCanvas();if(r&&typeof r.then==='function')r.then(seguir,afuera);else seguir(r);}catch(err){afuera();}
}
/* al imprimir, el recibo entra en media hoja A4 (210 × 148 mm): se imprime arriba y la hoja se corta al medio */
const RC_PRINT_CSS='@page{size:A4 portrait;margin:8mm 10mm}html,body{margin:0;background:#fff}.rc{max-width:none;width:100%;font-size:9pt;line-height:1.2;border-color:#000}.rc .h{display:flex;padding:4px 8px}.rc .h b{font-size:12pt}.rc .tt,.rc .nv{margin-top:0}.rc .tt{text-align:center}.rc .nv{text-align:right;font-size:8pt}.rc .b{padding:3px 8px}.rc .b div{margin:0}.rc th,.rc td{padding:1.5px 6px}.rc td{font-size:9pt}.rc th{font-size:7.5pt}.rc .cp{display:table-cell}.rc .w1{width:7%}.rc .w2{width:15%}.rc .w3{width:14%}.rc .tot{padding:4px 8px;font-size:11pt}.rc .tot.cs{padding-bottom:1px}.rc .sdo{padding:0 8px 3px;font-size:8pt}.rc .al{padding:4px 8px;font-size:8.5pt}.rc .al div{margin:0}';
/* imprime solo el recibo, en una hoja aparte (desde la computadora de la oficina) */
function printReceipt(d){
  const html='<!doctype html><meta charset="utf-8"><title>Recibo '+esc(d.nro)+'</title>'+receiptHTML(d)+'<style>'+RC_PRINT_CSS+'</style>',b=window.YapurApp;
  if(b){   /* APK: la ventana de la app no imprime sola; Android arma la impresión (elegís impresora o «Guardar como PDF») */
    if(typeof b.printHtml!=='function')return toast('Para imprimir desde el celular instalá la última versión de la app.','bad');
    let r='';try{r=String(b.printHtml(html,'Recibo '+d.nro)||'');}catch(_){r='No se pudo abrir la impresión.';}
    if(r!=='ok')toast(r||'No se pudo abrir la impresión.','bad');
    return;
  }
  try{
    const f=document.createElement('iframe');f.style.cssText='position:fixed;right:0;bottom:0;width:0;height:0;border:0';document.body.appendChild(f);
    const w=f.contentWindow,doc=w.document;doc.open();doc.write(html);doc.close();
    setTimeout(()=>{try{w.focus();w.print();}catch(_){toast('Este navegador no puede imprimir. Copiá el recibo.','bad');}setTimeout(()=>f.remove(),2000);},150);
  }catch(_){toast('Este navegador no puede imprimir. Copiá el recibo.','bad');}
}
function openReceipt(recibo){
  const d=receiptData(recibo);if(!d)return toast('No se encontró el recibo','bad');
  const txt=receiptText(recibo),ps=paymentsOfReceipt(recibo),c0=S.clientes.get(ps[0].c),gm=c0&&new Set(ps.map(x=>x.c)).size>1?cuentaMiembros(c0):[],c=gm.length?(gm.find(x=>x.tel)||gm[0]):c0,pc=ps.find(x=>x.comp);   /* recibo de una cuenta: el WhatsApp de la principal, o el de algún servicio */
  const w=(ps.find(x=>x.wa)||{}).wa||null,oficina=can('cobrar')||can('caja'),solo=soloCampo();
  const sale=solo&&S.ajustes.waActivo&&!waFalla(w);   /* al técnico le sale solo: no tiene que mandarlo él (el cliente lo recibiría dos veces) */
  openModal({title:'Recibo '+recibo,html:`${receiptHTML(d)}
    ${sale&&!d.anulado?'<div class="notice ok" style="margin-top:12px">El recibo le llega solo al cliente por WhatsApp.</div>':''}
    ${oficina||solo?waEstadoHTML(w):''}
    ${arcaReciboHTML(ps)}
    ${!sale&&((reciboVia()==='portapapeles')||(reciboVia()==='descarga'))&&(!d.anulado||oficina)?`<div class="hint" id="rc-pc" style="margin-top:12px">${reciboVia()==='portapapeles'?'En la computadora: se copia el recibo y se abre WhatsApp Web con el chat del cliente. Hacé clic en el cuadro de mensaje, pegalo con <b>Ctrl+V</b> y mandalo.':'Este navegador no puede copiar imágenes: se descarga el recibo (archivo PNG) y se abre WhatsApp Web con el chat del cliente. En el chat tocá el <b>clip</b>, elegí «Fotos y videos» y seleccioná el archivo descargado.'}</div>`:''}
    <div class="actions start" style="margin-top:12px">${(d.anulado&&!oficina)||sale?'':c&&c.tel?`<a class="btn primary" id="rc-wa" data-wa-img target="_blank" rel="noopener" href="${waUrl(c.tel,txt)}">${d.anulado?'Enviar recibo anulado por WhatsApp':'Enviar por WhatsApp'}</a>`:`<button class="btn primary" type="button" id="rc-wa">${d.anulado?'Enviar recibo anulado por WhatsApp':'Enviar por WhatsApp'}</button>`}${oficina&&!d.anulado&&S.ajustes.waActivo&&w?`<button class="btn" type="button" id="rc-wa-re">${w.e==='enviado'?'Volver a enviar solo':'Reintentar envío'}</button>`:''}<button class="btn" type="button" data-copy="${esc(txt)}" data-copy-label="Recibo">Copiar recibo</button>
    <button class="btn" type="button" id="rc-print">Imprimir</button>
    ${ps[0].anulado||!can('anular')?'':`<button class="btn danger" type="button" id="rc-anular">Anular</button>`}<button class="btn ghost" type="button" data-close>Cerrar</button></div>
    ${pc&&puedeVerComp(pc)?`<div class="actions start"><button class="btn" type="button" id="rc-comp">Ver comprobante de la transferencia</button></div><div class="hint" id="rc-comp-st"></div><img id="rc-comp-img" class="comp-full" alt="Comprobante de la transferencia" hidden>`:''}
    <div id="rc-tel" class="card flat" hidden><p class="small muted" style="margin:0 0 8px">Este cliente no tiene teléfono cargado. Escribí su número de WhatsApp (con el código de área, sin 0 ni 15) y se abre el chat con el recibo listo para mandar.</p>
      ${F('WhatsApp del cliente','rc-num','<input id="rc-num" type="tel" inputmode="tel" autocomplete="off" placeholder="3844 56-2605">')}
      ${c&&(can('editarClientes')||can('cobrar'))?'<label class="per"><input type="checkbox" id="rc-save" checked><span class="grow">Guardar este número en la ficha del cliente</span></label>':''}
      <div class="actions"><a class="btn primary" id="rc-wa-go" data-wa-img target="_blank" rel="noopener" href="#">Abrir WhatsApp</a></div></div>`,
    onMount(el){
      arcaReciboMount(el,recibo);
      const bc=$('#rc-comp',el);if(bc)bc.addEventListener('click',()=>{bc.disabled=true;verComprobante(pc.comp,$('#rc-comp-img',el),$('#rc-comp-st',el)).finally(()=>{bc.disabled=false;});});
      const b=$('#rc-anular',el);if(b)b.addEventListener('click',()=>openAnular(recibo));$('#rc-print',el).addEventListener('click',()=>printReceipt(d));
      if(sale&&!d.anulado&&!w)setTimeout(async()=>{
        if(!el.isConnected)return;
        await loadMisCobros();
        const w2=(paymentsOfReceipt(recibo).find(x=>x.wa)||{}).wa;
        if(el.isConnected&&waFalla(w2)){closeModal();openReceipt(recibo);}
      },3500);
      const re=$('#rc-wa-re',el);
      if(re)re.addEventListener('click',async()=>{
        if(w&&w.e==='enviado'&&!await askConfirm('Ya se le mandó este recibo por WhatsApp. ¿Se lo mandamos de nuevo?','Volver a enviar'))return;
        re.disabled=true;
        try{const r=await NET.api('POST','/api/recibos/reenviar',{recibo});toast(r.ok?'Recibo enviado por WhatsApp':'No se pudo enviar: '+((r.wa&&r.wa.err)||'probá de nuevo'),r.ok?'':'bad');closeModal();}
        catch(err){toast(err.message||'No se pudo reenviar','bad');re.disabled=false;}
      });
      const wa=$('#rc-wa',el);
      if(wa&&wa.tagName==='A')wa.addEventListener('click',ev=>mandarReciboWA(ev,d,c.tel,wa.href));
      if(wa&&wa.tagName==='BUTTON'){   /* sin teléfono cargado: se pide el número en el momento */
        const box=$('#rc-tel',el),inp=$('#rc-num',el),go=$('#rc-wa-go',el);
        const num2=()=>waNumber(inp.value),ok=()=>{const n=num2();return n.length>=12&&n.length<=14;};
        const sync=()=>{go.href=ok()?waUrl(inp.value,txt):'#';};
        wa.addEventListener('click',()=>{box.hidden=false;inp.focus();});
        inp.addEventListener('input',sync);
        go.addEventListener('click',e=>{
          if(!ok()){e.preventDefault();return toast('Escribí el número con el código de área (por ejemplo 3844 56-2605)','bad');}
          const sv=$('#rc-save',el);
          if(c&&sv&&sv.checked)saveClient(c,{tel:inp.value.trim()}).then(()=>toast('Número guardado en la ficha')).catch(dbError);
          mandarReciboWA(e,d,inp.value,go.href);
        });
      }
    }});
}
function openAnular(recibo){
  openModal({title:'Anular recibo',html:`<p>El recibo <span class="mono">${esc(recibo)}</span> queda marcado como anulado y los meses vuelven a figurar como pendientes. No se borra, queda en la caja del día.</p>
    ${F('Motivo *','an-mot','<input id="an-mot" autocomplete="off" placeholder="Error de monto, cobro duplicado…">')}
    <div class="actions"><button class="btn ghost" type="button" data-close>Volver</button><button class="btn danger" type="button" id="an-go">Anular recibo</button></div>`,
    onMount(el){$('#an-go',el).addEventListener('click',async()=>{
      const m=$('#an-mot',el).value.trim();if(!m)return toast('Escribí el motivo','bad');
      const by={};paymentsOfReceipt(recibo).forEach(p=>{(by[p._doc]=by[p._doc]||{})[p.id]={anulado:true,anuladoMotivo:m,anuladoFecha:todayStr()+' '+nowTime(),anuladoPor:S.uid||null};});
      try{for(const d of Object.keys(by))await putMany('pagos',d,by[d]);toast('Recibo anulado');closeModal();}catch(err){dbError(err);}
    });}});
}
/* «Instalación» se cobra una sola vez por cliente; si ya se le cobró y vuelve a pedir una instalación, es una mudanza y se cobra «Reinstalación».
   La señal es lo cobrado, no el estado del cliente: la oficina carga al abonado nuevo como «activo» y el técnico ni siquiera ve ese estado.
   El técnico solo ve sus propios cobros, así que acá es una ayuda; el servidor es el que controla de verdad. */
const instCobrada=c=>!!c&&[...S.pagos.values()].some(p=>p.c===c.id&&p.concepto==='instalacion'&&!p.anulado);
/* lo que falta cobrar de la instalación cuando el cliente pagó solo una parte: el pago parcial guarda el precio de lista (lista) y el saldo es lo que queda hasta llegar a él */
/* por cliente con el índice: rápido también en la lista de 5.000 */
const instSaldo=c=>{if(!c)return 0;let lista=0,pagado=0;const f=p=>{if(p.c===c.id&&p.concepto==='instalacion'&&!p.anulado){pagado+=Number(p.monto)||0;if(Number(p.lista)>lista)lista=Number(p.lista);}};if(S.payByClient)(S.payByClient.get(c.id)||[]).forEach(f);else S.pagos.forEach(f);return lista>pagado+0.005?Math.round((lista-pagado)*100)/100:0;};
/* lo que el cliente debe de la instalación: el saldo si pagó una parte, o el precio entero si la orden se cerró «sin cobrar» y todavía no hay ningún pago de instalación.
   Va aparte de las mensualidades: no genera cortes ni figura como moroso. Sin los pagos cargados no se sabe, así que no se dice nada. */
const instDeuda=c=>{
  if(!c||c.estado==='baja'||!S.loaded.pagos||S.errors.pagos)return 0;
  const s=instSaldo(c);if(s>0)return s;
  if(!S.instSC||!S.instSC.has(c.id))return 0;
  return (S.payByClient.get(c.id)||[]).some(p=>p.concepto==='instalacion'&&!p.anulado)?0:(precioFijo('instalacion')||0);
};
const instalacionAbierta=c=>!!c&&[...S.ordenes.values()].some(o=>o.clientId===c.id&&o.tipo==='instalacion'&&ORD_OPEN(o));
/* ¿hay una instalación por hacer? (cliente «Por instalar», o con una orden de instalación abierta y sin instalación cobrada) */
const porInstalar=c=>!!c&&!instCobrada(c)&&(c.estado==='pendiente'||instalacionAbierta(c));
function conceptosCobro(c,campo){
  return Object.keys(CONCEPTOS).filter(k=>k!=='mensualidad'&&k!=='deuda_anterior'&&(k==='reconexion'?!campo&&conDeuda(c):(!campo||(k==='instalacion'?porInstalar(c):k==='reinstalacion'?!(c&&c.estado==='pendiente'):true))));
}
function openCobro(clientId,con1,pre){
  const c=S.clientes.get(clientId);if(!c)return toast('No se encontró el cliente','bad');
  if(!can('cobrar')&&!can('cobrarCampo'))return toast('Tu perfil no puede registrar cobros','bad');
  const campo=soloCampo();   /* quien cobra en la calle: solo instalaciones, reinstalaciones, reclamos y otros (a precio fijo la instalación y la reinstalación) */
  const b=campo?{aplica:false,periods:[],price:0}:billing(c,true),cur=todayStr().slice(0,7),cl=campo?null:cutLine(c);
  /* cuenta unificada: se cobran juntos los meses de todos sus servicios (un solo recibo) */
  const grp=campo?[]:cuentaMiembros(c),gm=grp.length>1,head=gm?grp[0]:c;
  const bm=(gm?grp:[c]).map(m=>({m,b:m===c?b:billing(m,true)})).map(x=>Object.assign(x,{open:x.b.periods.filter(p=>p.rest>0)}));
  const open=[].concat(...bm.map(x=>x.open)),priceTot=bm.reduce((s,x)=>s+(x.b.aplica?x.b.price:0),0);
  const mens=(gm?bm.some(x=>x.b.aplica):b.aplica)&&!campo,daRest=campo?0:deudaAntRest(c),da=c.deudaAnt&&c.deudaAnt.det?String(c.deudaAnt.det):'';
  /* los servicios adicionales (Multimedia, Multimedia Net…): para cobrar el primer mes aparte cuando el técnico lo anota después de cerrar la orden. Salen todos (los del cliente primero); el técnico no los ve */
  const svcs=campo||!veServicios()?[]:serviciosList().filter(s=>s.activo!==false).sort((a,b)=>(extrasOf(c).includes(b)?1:0)-(extrasOf(c).includes(a)?1:0)),svcDe=extrasOf(c);
  const permitidos=conceptosCobro(c,campo),con0=con1==='deuda_anterior'&&daRest>0?'deuda_anterior':con1==='instalacion'&&permitidos.includes('instalacion')?'instalacion':mens?'mensualidad':(campo&&!porInstalar(c)?'reclamo':'instalacion');   /* «Cobrar el saldo» de una instalación abre «Instalación» aunque el cliente ya esté activo */
  const html=`<div><div style="font-weight:700;font-size:17px;overflow-wrap:anywhere">${esc(head.nombre)}${head.codigo?` <span class="muted mono small">#${esc(head.codigo)}</span>`:''}${gm?' <span class="chip info">Cuenta unificada</span>':''}</div>
    <div class="small muted">${gm?`${grp.length} servicios${mens?` · ${fmtMoney(priceTot)} por mes · Ciclo ${cicloOf(c)}`:''}`:esc(servicioTxt(c))+(mens?` · ${fmtMoney(b.price)} por mes · Ciclo ${cicloOf(c)} ${billChip(c)}`:(estLabel(c)?` · ${esc(estLabel(c))}`:''))}</div></div>
    ${cl?`<div class="notice ${cl.cls}">${esc(cl.txt)}</div>`:''}
    ${!campo&&c.sinCargo?`<div class="notice info"><b>Servicio sin cargo${c.sinCargoMotivo&&isAdmin()?': '+esc(c.sinCargoMotivo):''}.</b> No se le cobra mensualidad.</div>`:''}
    ${!campo&&!pre&&tieneDeuda(c)?'<div class="actions start"><button class="btn small" type="button" id="cb-deuda">Pagar todo o la deuda (escribir el monto, varios medios)</button></div>':''}
    <div class="seg" id="cb-con">${Object.entries(CONCEPTOS).filter(([k])=>k==='mensualidad'?mens:k==='deuda_anterior'?daRest>0:permitidos.includes(k)).map(([k,v])=>`<button type="button" data-con="${k}" aria-pressed="${k===con0}">${v}</button>`).join('')}</div>
    ${campo?`<div class="hint">${porInstalar(c)?'Es una instalación nueva: se cobra «Instalación». ':'«Instalación» es para un abonado nuevo; si un cliente ya instalado se mudó, cobrá «Reinstalación (mudanza)». '}Queda registrado a tu nombre y suma a la caja del día.</div>`:''}
    <div id="cb-mens" class="list"${con0==='mensualidad'?'':' hidden'}>${!campo&&open.length&&instSaldo(c)>0?`<label class="per"><input type="checkbox" id="cb-sinst"> Cobrar también el saldo de la instalación (faltan ${fmtMoney(instSaldo(c))})</label>`:''}${open.length?bm.filter(x=>x.open.length).map(x=>(gm?`<div class="small" style="margin:8px 0 2px;overflow-wrap:anywhere"><b>${esc(x.m.nombre)}</b> <span class="muted">· ${esc(servicioTxt(x.m))}${x.m.dir?' · '+esc(x.m.dir):''}</span></div>`:'')+x.open.map(p=>`<label class="per"><input type="checkbox" data-cid="${esc(x.m.id)}" data-per="${p.per}" data-rest="${p.rest}"${p.per<=cur?' checked':''}><span class="grow"><b>${esc(monthLabel(p.per))}</b><br><span class="small muted">plazo hasta el ${esc(dm(p.due))} · corte ${esc(dm(p.cut))}${p.paid?' · ya pagó '+fmtMoney(p.paid):''}</span></span>${p.venc&&p.per<=cur?'<span class="chip bad">Vencido</span>':(p.per>cur?'<span class="chip">Adelantado</span>':'<span class="chip info">A vencer</span>')}<b class="tnum">${fmtMoney(p.rest)}</b></label>`).join('')).join(''):'<div class="notice info">No hay meses pendientes.</div>'}</div>
    <div id="cb-otro"${con0==='mensualidad'?' hidden':''}>${gm?`<div class="hint">Este cobro se registra en el servicio ${esc(c.nombre)}.</div>`:''}${svcs.length?`<div id="cb-svc" hidden><div class="hint">Servicio adicional (se cobra desde el primer día, aunque la mensualidad empiece después). Tocá el que cobrás${svcDe.length?'; los que ya tiene el cliente van primero':''}:</div><div class="actions start" style="flex-wrap:wrap;gap:6px;margin-bottom:8px">${svcs.map(s=>`<button class="btn small" type="button" data-svc="${esc(s.id)}">${esc(s.nombre)} · ${esc(fmtMoney(histPrice(s,cur)))}</button>`).join('')}</div></div>`:''}${F('Detalle','cb-nota-o','<input id="cb-nota-o" autocomplete="off">')}</div>
    <div class="grid2">${F('Medio de pago','cb-met',`<select id="cb-met">${Object.entries(METODOS).map(([k,v])=>opt(k,v,k==='efectivo')).join('')}</select>`)}${F('Fecha del cobro','cb-fecha',`<input id="cb-fecha" type="date" value="${todayStr()}"${campo?' disabled':''}>`)}</div>
    ${campo?compHTML('cb'):''}
    ${F('Monto recibido','cb-monto','<input id="cb-monto" type="text" inputmode="decimal" autocomplete="off">')}
    <div class="hint" id="cb-sum"></div>
    ${dividirHTML('cb')}
    <div class="actions"><button class="btn ghost" type="button" data-close>Cancelar</button><button class="btn primary" type="button" id="cb-go">Registrar cobro</button></div>`;
  openModal({title:'Cobrar',html,onMount(el){
    let con=con0,manual=false;
    const bd=$('#cb-deuda',el);if(bd)bd.addEventListener('click',()=>{closeModal();openPagarDeuda(c.id);});
    let dv=null;   /* el reparto en 2 medios (se arma más abajo): si está activo, el medio que cuenta para el comprobante es el del reparto */
    const comp=campo?mountComp(el,'cb',()=>(dv&&dv.metodo())||$('#cb-met',el).value):null;
    if(comp){$('#cb-met',el).addEventListener('change',comp.sync);comp.sync();}
    dv=mountDividir(el,'cb',{ocultar:()=>[$('#cb-met',el).closest('.field'),$('#cb-monto',el).closest('.field')],total:()=>campo?precioFijo(con):null,onChange:()=>{if(comp)comp.sync();if(typeof sum==='function')sum();}});
    dv.habilitar(true);
    const ord=new Map(grp.map((m,i)=>[m.id,i]));
    const sel=()=>$$('[data-per]',el).filter(i=>i.checked).map(i=>({cid:i.dataset.cid||c.id,per:i.dataset.per,rest:Number(i.dataset.rest)})).sort((a,b)=>a.per.localeCompare(b.per)||((ord.get(a.cid)||0)-(ord.get(b.cid)||0)));
    const total=()=>sel().reduce((s,p)=>s+p.rest,0);
    const sum=()=>{
      const m=$('#cb-monto',el),h=$('#cb-sum',el);
      if(con==='mensualidad'){
        const ex=$('#cb-sinst',el)&&$('#cb-sinst',el).checked?instSaldo(c):0;
        if(!manual)m.value=(total()+ex)||'';
        const rd=dv&&dv.activo()?dv.leer():null,r=rd&&!rd.error?rd.total:num(m.value)||0,t=total()+ex;
        h.className='hint'+(r<t?' bad':'');
        h.textContent=!sel().length?(gm?'Marcá lo que paga.':'Marcá los meses que paga.'):r===t?(gm?`Cubre ${sel().length} ${sel().length===1?'mensualidad':'mensualidades'}.`:`Cubre ${sel().length} ${sel().length===1?'mes':'meses'}.`):r<t?`Pago parcial: faltan ${fmtMoney(t-r)}. Se aplica a los meses más viejos primero.`:`Sobran ${fmtMoney(r-t)}: quedan como saldo a favor en el último mes marcado.`;
      }else if(con==='deuda_anterior'){
        const rd=dv&&dv.activo()?dv.leer():null,r=rd&&!rd.error?rd.total:num(m.value)||0;h.className='hint'+(r>daRest?' bad':'');
        h.textContent=r>daRest?`Es más que lo que debe: faltan ${fmtMoney(daRest)}.`:r===daRest?`Cancela la deuda anterior (${fmtMoney(daRest)}).`:`Debe ${fmtMoney(daRest)} de deuda anterior${r>0?`: quedan ${fmtMoney(daRest-r)} después de este cobro`:''}.`;
      }else{
        const pf=precioFijo(con);
        h.className='hint';
        if(con==='reconexion')h.textContent='Se cobra porque el cliente tiene deuda. Cargá la reconexión antes que el pago de la deuda: cuando la deuda queda en cero ya no se puede cobrar.';
        else{
          const sd=con==='instalacion'&&!campo?instSaldo(c):0,r=num(m.value)||0;
          if(sd)h.textContent=`Ya pagó una parte de la instalación: faltan ${fmtMoney(sd)}.`+(r>0&&r<sd?` Con este cobro todavía quedan ${fmtMoney(sd-r)}.`:'');
          else if(pf&&!campo&&r>0&&r<pf&&(con==='instalacion'||con==='reinstalacion'))h.textContent=`Precio de lista: ${fmtMoney(pf)}. Es un pago parcial: quedan ${fmtMoney(pf-r)} por cobrar.`;
          else h.textContent=pf?(campo?`Precio fijo: ${fmtMoney(pf)}. Lo define el administrador.`:`Precio de lista: ${fmtMoney(pf)}.`):'';
        }
      }
    };
    /* instalación y reinstalación: el monto lo pone el sistema (el técnico no puede cambiarlo; la oficina lo ve ya completado y puede ajustarlo) */
    const precio=()=>{const m=$('#cb-monto',el),pf=precioFijo(con),sd=con==='instalacion'&&!campo?instSaldo(c):0;if(sd){m.value=sd;m.readOnly=false;}else if(pf){m.value=pf;m.readOnly=!!campo;}else m.readOnly=false;};
    $('#cb-con',el).addEventListener('click',e=>{const x=e.target.closest('[data-con]');if(!x)return;con=x.dataset.con;manual=false;
      $$('#cb-con button',el).forEach(b=>b.setAttribute('aria-pressed',String(b===x)));
      $('#cb-mens',el).hidden=con!=='mensualidad';$('#cb-otro',el).hidden=con==='mensualidad';
      const sv=$('#cb-svc',el);if(sv)sv.hidden=con!=='otro';
      $('#cb-monto',el).value=con==='deuda_anterior'?daRest:'';$('#cb-nota-o',el).value=con==='deuda_anterior'?da:'';precio();sum();
      dv.habilitar(true);dv.reiniciar();});
    const svB=$('#cb-svc',el);
    if(svB)svB.addEventListener('click',e=>{const b2=e.target.closest('[data-svc]');const s=b2&&svcs.find(x=>x.id===b2.dataset.svc);if(!s)return;
      $('#cb-nota-o',el).value=s.nombre+' ('+monthLabel(cur).toLowerCase()+')';$('#cb-monto',el).value=histPrice(s,cur);manual=true;sum();});
    $('#cb-mens',el).addEventListener('change',()=>{manual=false;sum();});
    $('#cb-monto',el).addEventListener('input',()=>{manual=true;sum();});
    if(con==='deuda_anterior'){$('#cb-monto',el).value=daRest;$('#cb-nota-o',el).value=da;}
    precio();sum();
    if(pre){   /* cobro ya completado (por ejemplo desde el reporte del técnico) */
      const bt=$('[data-con="'+pre.concepto+'"]',el);if(bt)bt.click();
      if(METODOS[pre.metodo]){$('#cb-met',el).value=pre.metodo;if(comp)comp.sync();}
      if(pre.monto)$('#cb-monto',el).value=pre.monto;if(pre.nota)$('#cb-nota-o',el).value=pre.nota;sum();
    }
    $('#cb-go',el).addEventListener('click',async()=>{
      const rp=dv.activo()?dv.leer():null;if(rp&&rp.error)return toast(rp.error,'bad');   /* cobro repartido entre 2 medios */
      const monto=rp?rp.total:campo&&precioFijo(con)?precioFijo(con):num($('#cb-monto',el).value);if(!monto||monto<=0)return toast('Ingresá el monto recibido','bad');
      const sinFoto=comp?comp.falta():'';if(sinFoto)return toast(sinFoto,'bad');
      const fecha=campo?todayStr():($('#cb-fecha',el).value||todayStr()),metodo=rp?rp.medios[0].metodo:$('#cb-met',el).value,recibo=newRecibo(fecha),hora=nowTime();
      const base={c:c.id,metodo,fecha,hora,recibo,por:S.uid||null,porNombre:(S.me&&S.me.nombre)||''};
      if(comp&&comp.id())base.comp=comp.id();
      const items={};
      if(con==='deuda_anterior'&&monto>daRest+0.005)return toast('Es más que la deuda anterior: faltan '+fmtMoney(daRest),'bad');
      if(con==='mensualidad'){
        if(!mens)return toast('Este cliente todavía no paga mensualidad','bad');
        const s=sel();if(!s.length)return toast('Marcá al menos un mes','bad');
        /* cobro junto: primero se cubre el saldo de la instalación y el resto va a los meses, todo en el mismo recibo */
        const sdI=$('#cb-sinst',el)&&$('#cb-sinst',el).checked&&!campo?instSaldo(c):0;let q0=null;
        if(sdI){
          if(monto<=sdI+0.005)return toast('Con ese monto solo alcanza para el saldo de la instalación: usá «Cobrar el saldo»','bad');
          q0=(rp?rp.medios:[{metodo,monto}]).map(m=>({metodo:m.metodo,r:Math.round(m.monto*100)}));
          let need=Math.round(sdI*100),n0=0;
          for(const x of q0){if(need<=0)break;const t=Math.min(need,x.r);if(t>0){const it=Object.assign({concepto:'instalacion',per:null,monto:t/100,nota:''},base,{metodo:x.metodo});if(!COMP_METODOS.includes(x.metodo))delete it.comp;items[newId()+'i'+(n0++).toString(36)]=it;x.r-=t;need-=t;}}
        }
        if(rp||sdI){   /* 2 medios: lo que cubre cada mes se reparte entre los medios en orden; un renglón por mes y medio, mismo recibo */
          const q=q0||rp.medios.map(m=>({metodo:m.metodo,r:Math.round(m.monto*100)}));let k=0,n=0;
          allocate(s,monto-sdI).forEach(a=>{let r=Math.round(a.monto*100);
            while(r>0&&k<q.length){if(q[k].r<=0){k++;continue;}const t=Math.min(r,q[k].r),it=Object.assign({concepto:'mensualidad',per:a.per,monto:t/100},base,{metodo:q[k].metodo,c:a.cid||c.id});
              if(!COMP_METODOS.includes(q[k].metodo))delete it.comp;items[newId()+a.per.slice(5)+(n++).toString(36)]=it;r-=t;q[k].r-=t;}});
        }else allocate(s,monto-sdI).forEach(a=>{items[newId()+a.per.slice(5)]=Object.assign({concepto:'mensualidad',per:a.per,monto:a.monto},base,{c:a.cid||c.id});});
      }else if(rp){
        /* un registro por medio, mismo recibo; la foto del comprobante va solo en el de la transferencia */
        rp.medios.forEach((m,i)=>{const it=Object.assign({concepto:con,per:null,nota:$('#cb-nota-o',el).value.trim()},base,{metodo:m.metodo,monto:m.monto});if(!COMP_METODOS.includes(m.metodo))delete it.comp;items[newId()+i.toString(36)]=it;});
      }else items[newId()]=Object.assign({concepto:con,per:null,monto,nota:$('#cb-nota-o',el).value.trim()},base);
      /* instalación o reinstalación cobrada en parte: queda anotado el precio de lista para saber cuánto falta */
      if(con==='instalacion'||con==='reinstalacion'){
        const pf2=precioFijo(con),sd2=con==='instalacion'?instSaldo(c):0,tot=Object.values(items).reduce((t,x)=>t+(Number(x.monto)||0),0);
        if(!campo&&pf2&&(sd2?tot<sd2-0.005:tot<pf2-0.005))Object.values(items).forEach(x=>{x.lista=sd2?undefined:pf2;if(sd2)x.lista=Math.max(...[...S.pagos.values()].filter(p=>p.c===c.id&&p.concepto==='instalacion'&&!p.anulado).map(p=>Number(p.lista)||0));});
      }
      const go=$('#cb-go',el);go.disabled=true;
      /* una cuenta con varios servicios guarda todo el recibo en un solo bloque (el de la cuenta principal): se graba entero o no se graba */
      const doc=payShard(fecha,gm?head.id:c.id);
      try{await putMany('pagos',doc,items);toast('Cobro registrado');
        const ids=Object.keys(items);
        // El recibo se muestra con los datos recién escritos aunque la suscripción tarde en llegar.
        ids.forEach(k=>{S.pagos.set(k,Object.assign({},items[k],{id:k,_doc:doc}));});rebuildDerived();dataChanged('pagos');
        const sdo=saldosDeRecibo(paymentsOfReceipt(recibo));
        if(sdo.length)toast('Queda un saldo de '+fmtMoney(sdo.reduce((t,x)=>t+x.falta,0))+' de '+(sdo.length===1?mesCorto(sdo[0].per):'la mensualidad')+': figura en el recibo','',5200);
        openReceipt(recibo);
        const c2=S.clientes.get(c.id);if(!campo&&c2)await reconectarAlPagar(c2);
      }catch(err){dbError(err);go.disabled=false;}
    });
  }});
}
/* ===== pagar deuda =====
   Se escribe cuánto paga el cliente y, si hace falta, se reparte entre varios medios (15.000 en efectivo + 4.000 por transferencia): un solo recibo.
   Lo que paga se aplica a lo más viejo primero: la deuda anterior y después los meses hasta el actual. */
function deudaDe(c){
  const cur=todayStr().slice(0,7),grp=cuentaMiembros(c),gm=grp.length>1,head=gm?grp[0]:c,ord=new Map(grp.map((m,i)=>[m.id,i])),meses=[];
  (gm?grp:[c]).forEach(m=>{const b=billing(m,true);if(b.aplica)b.periods.forEach(q=>{if(q.per<=cur&&q.rest>0)meses.push({cid:m.id,per:q.per,rest:q.rest,nombre:m.nombre,venc:!!q.venc,due:q.due});});});
  meses.sort((a,b)=>a.per.localeCompare(b.per)||((ord.get(a.cid)||0)-(ord.get(b.cid)||0)));
  const da=deudaAntRest(c),r2=v=>Math.round(v*100)/100;
  /* deuda = deuda anterior + meses ya vencidos. El mes en curso que todavía no vence («Mes a vencer») no es deuda: se puede sumar al pago, pero no se pide */
  return {gm,head,meses,da,total:r2(da+meses.filter(x=>x.venc).reduce((t,x)=>t+x.rest,0)),max:r2(da+meses.reduce((t,x)=>t+x.rest,0))};
}
const tieneDeuda=c=>{try{return !!c&&deudaDe(c).total>0;}catch(e){return false;}};
/* reparte lo que se paga (una lista de medios con su monto) entre lo adeudado, de lo más viejo a lo más nuevo; trabaja en centavos para que no sobren ni falten */
function repartirDeuda(d,medios){
  const cola=[];
  if(d.da>0)cola.push({k:'da',left:Math.round(d.da*100)});
  d.meses.forEach(x=>cola.push({k:'mes',cid:x.cid,per:x.per,nombre:x.nombre,left:Math.round(x.rest*100)}));
  const out=[];let i=0;
  for(const m of medios){
    let a=Math.round(m.monto*100);
    while(a>0&&i<cola.length){
      const q=cola[i],t=Math.min(a,q.left);
      out.push({k:q.k,cid:q.cid,per:q.per,nombre:q.nombre,metodo:m.metodo,monto:t/100});
      a-=t;q.left-=t;if(q.left<=0)i++;
    }
  }
  return out;
}
/* ===== importe de cada mes (solo administración) =====
   Cuando un cliente debe meses viejos, no todos valían lo mismo: acá se cambia el importe de cada mes anterior (cliente.mesImp) y desde qué mes se cobra.
   Lo que ya pagó no se toca. El mes en curso no se edita: sale del plan. */
function openImportesMeses(clientId,volver){
  const c=S.clientes.get(clientId);if(!c)return toast('No se encontró el cliente','bad');
  if(!can('precios')||!can('editarClientes'))return toast('Tu perfil no puede cambiar los importes','bad');
  const b=billing(c);if(!b.aplica)return toast('Este cliente no genera deuda (sin cargo, de baja o sin activar)','bad');
  const cur=curMonth(),piso=addMonths(cur,-35),per0=b.periods.length?b.periods[0].per:cur,pagado=S.paidIdx.get(c.id)||new Map();
  const fm=v=>{const r=Math.round(v*100)/100;return String(r).replace('.',',');};
  const baseDe=per=>priceBaseSinMes(c,per);                      /* lo que vale el mes sin el importe puesto a mano */
  const typed=new Map();                                           /* lo escrito en cada fila (por mes), para no perderlo si se cambia el mes de inicio */
  const meses=desde=>{const l=[];for(let p=desde;p<cur;p=addMonths(p,1))l.push(p);return l;};
  openModal({title:'Deuda mes por mes',html:`<div><div style="font-weight:700;font-size:17px;overflow-wrap:anywhere">${esc(c.nombre)}</div>
    <div class="hint">Cambiá lo que se le cobra cada mes anterior (si pagaba otro valor, o 0 si ese mes no corresponde). Lo que ya pagó queda como está. El mes en curso no se toca: sale del plan.</div>
    ${F('Cobrar desde (mes)','im-desde',`<input id="im-desde" type="month" min="${piso}" max="${cur}" value="${esc(per0)}">`,'Antes de este mes no se genera deuda. Podés ir hasta 35 meses atrás.')}
    <div class="field"><label for="im-todos">El mismo importe para todos los meses</label><div class="pd-row" style="grid-template-columns:minmax(0,1fr) auto"><input id="im-todos" type="text" inputmode="decimal" autocomplete="off" placeholder="14000"><button class="btn small" type="button" id="im-aplicar">Poner en todos</button></div></div>
    <div class="pd-deuda" id="im-filas"></div>
    <div class="hint" id="im-res"></div>
    <div class="actions"><button class="btn ghost" type="button" data-close>Cancelar</button><button class="btn primary" type="button" id="im-go">Guardar</button></div></div>`,
  onMount(el){
    const filas=$('#im-filas',el),res=$('#im-res',el),dIn=$('#im-desde',el);
    const valorDe=per=>typed.has(per)?typed.get(per):fm(priceAt(c,per));
    const dibujar=()=>{
      const d=dIn.value&&/^\d{4}-\d{2}$/.test(dIn.value)?dIn.value:per0,l=meses(d<piso?piso:d);
      filas.innerHTML=l.length?l.map(per=>{const pg=pagado.get(per)||0;
        return `<div class="pd-l" data-per="${per}" style="align-items:center"><label for="im-${per}" style="flex:1">${esc(monthLabel(per))}${pg>0?`<span class="small muted"> · ya pagó ${esc(fmtMoney(pg))}</span>`:''}</label><input id="im-${per}" data-imp type="text" inputmode="decimal" autocomplete="off" style="width:118px;text-align:right" value="${esc(valorDe(per))}"></div>`;}).join(''):'<div class="hint">No hay meses anteriores para cobrar: se cobra desde el mes en curso.</div>';
      resumen();
    };
    const leer=()=>[...$$('[data-imp]',filas)].map(i=>({per:i.closest('[data-per]').dataset.per,n:num(i.value)}));
    const resumen=()=>{
      const l=leer();let debe=0,mal=false;
      for(const x of l){if(x.n===null||x.n<0||x.n>1e7){mal=true;continue;}debe+=Math.max(0,x.n-(pagado.get(x.per)||0));}
      res.className='hint'+(mal?' bad':'');
      res.textContent=mal?'Revisá los importes: tienen que ser números de 0 en adelante.':`Con estos importes debe ${fmtMoney(Math.round(debe*100)/100)} de meses anteriores${b.periods.some(p=>p.per===cur)?' (sin contar el mes en curso)':''}.`;
    };
    filas.addEventListener('input',e=>{const i=e.target.closest('[data-imp]');if(!i)return;typed.set(i.closest('[data-per]').dataset.per,i.value);resumen();});
    dIn.addEventListener('change',dibujar);
    $('#im-aplicar',el).addEventListener('click',()=>{
      const n=num($('#im-todos',el).value);if(n===null||n<0||n>1e7)return toast('Escribí un importe válido para poner en todos los meses','bad');
      $$('[data-imp]',filas).forEach(i=>{i.value=fm(n);typed.set(i.closest('[data-per]').dataset.per,i.value);});resumen();
    });
    $('#im-go',el).addEventListener('click',async()=>{
      const desde=dIn.value;
      if(!/^\d{4}-\d{2}$/.test(desde)||desde>cur||desde<piso)return toast('Elegí desde qué mes se cobra (hasta 35 meses atrás)','bad');
      const l=leer(),nuevo={};let cambios=0;
      for(const x of l){
        if(x.n===null||x.n<0||x.n>1e7)return toast('El importe de '+monthLabel(x.per)+' no se entiende','bad');
        if(Math.abs(x.n-baseDe(x.per))>0.004){nuevo[x.per]=Math.round(x.n*100)/100;}
      }
      const ant=c.mesImp&&typeof c.mesImp==='object'?c.mesImp:{},fuera={};   /* lo de meses que no se ven en la lista (antes del «desde» nuevo) queda guardado */
      for(const k in ant)if(!l.some(x=>x.per===k)&&hasNum(ant[k])&&Number(ant[k])>=0)fuera[k]=Number(ant[k]);
      const todo=Object.assign({},fuera,nuevo);
      const keys=Object.keys(todo).sort();
      if(keys.length>60)return toast('Son demasiados meses con importe propio','bad');
      const igual=JSON.stringify(Object.keys(ant).sort().map(k=>[k,Number(ant[k])]))===JSON.stringify(keys.map(k=>[k,todo[k]]));
      const dCambia=desde!==per0;
      if(igual&&!dCambia){closeModal();return toast('No cambiaste nada');}
      const patch={mesImp:keys.length?Object.fromEntries(keys.map(k=>[k,todo[k]])):null};
      if(dCambia){patch.desde=desde;patch.desdeOk=true;}
      const partes=[];
      if(dCambia)partes.push('cobra desde '+monthLabel(desde).toLowerCase());
      if(!igual){const n=keys.length;partes.push(n?n+(n===1?' mes con importe propio':' meses con importe propio'):'importes por mes quitados');}
      patch.hist=(Array.isArray(c.hist)?c.hist:[]).concat([{f:todayStr(),t:'importes',d:partes.join('; ').slice(0,120)}]).slice(-80);
      const go=$('#im-go',el);go.disabled=true;
      try{
        await saveClient(c,patch);
        toast('Deuda actualizada');closeModal();
        if(volver)setTimeout(()=>{const c2=S.clientes.get(clientId);if(c2&&tieneDeuda(c2))openPagarDeuda(clientId);},700);
      }catch(err){dbError(err);go.disabled=false;}
    });
    dibujar();
  }});
}
function openPagarDeuda(clientId){
  const c=S.clientes.get(clientId);if(!c)return toast('No se encontró el cliente','bad');
  if(!can('cobrar')||soloCampo())return toast('Tu perfil no puede registrar cobros','bad');
  const d=deudaDe(c);
  if(d.total<=0)return toast('Este cliente no debe nada');
  const head=d.head,det=c.deudaAnt&&c.deudaAnt.det?String(c.deudaAnt.det):'';
  const fm=v=>{const r=Math.round(v*100)/100;return r?String(r).replace('.',','):'';};   /* 4000,5: así lo lee num() */
  const lineas=[].concat(d.da>0?[`<div class="pd-l"><span>Deuda anterior${det?' ('+esc(det)+')':''}</span><b class="tnum">${fmtMoney(d.da)}</b></div>`]:[],
    d.meses.filter(x=>x.venc).map(x=>`<div class="pd-l"><span>${esc(monthLabel(x.per))}${d.gm?' · '+esc(x.nombre):''}</span><b class="tnum">${fmtMoney(x.rest)}</b></div>`)).join('');
  const encurso=d.meses.filter(x=>!x.venc),extra=encurso.length?`<div class="hint" style="margin-top:6px">${encurso.map(x=>esc(monthLabel(x.per))+(d.gm?' · '+esc(x.nombre):'')+' ('+fmtMoney(x.rest)+') todavía no vence: no es deuda.').join(' ')} Si el cliente también lo paga, tocá «Pagar todo».</div>`:'';
  const hayExtra=d.max>d.total+0.005;
  openModal({title:'Pagar deuda',html:`<div><div style="font-weight:700;font-size:17px;overflow-wrap:anywhere">${esc(head.nombre)}${head.codigo?` <span class="muted mono small">#${esc(head.codigo)}</span>`:''}${d.gm?' <span class="chip info">Cuenta unificada</span>':''}</div></div>
    <div class="pd-deuda">${lineas}<div class="pd-l pd-t"><span>Total que debe</span><b class="tnum">${fmtMoney(d.total)}</b></div></div>${can('precios')&&can('editarClientes')&&!d.gm?'<div class="actions start"><button class="btn small" type="button" id="pd-imp">Cambiar el importe de cada mes</button></div>':''}${extra}
    ${hayExtra?`<div class="actions start" id="pd-alcance"><button class="btn small primary" type="button" data-meta="todo">Pagar todo (${fmtMoney(d.max)})</button><button class="btn small" type="button" data-meta="deuda">Solo la deuda (${fmtMoney(d.total)})</button></div>`:''}
    <div class="hint">Escribí cuánto paga. Si lo reparte entre varios medios, tocá «Agregar otro medio de pago». Se aplica primero a lo más viejo.</div>
    <div id="pd-rows"></div>
    <div class="actions start"><button class="btn small" type="button" id="pd-add">Agregar otro medio de pago</button></div>
    <div class="hint" id="pd-sum"></div>
    <div class="card flat" id="pd-prev" hidden><div class="legend small muted">Así queda registrado</div><div id="pd-prev-l" class="small"></div></div>
    ${F('Fecha del cobro','pd-fecha',`<input id="pd-fecha" type="date" value="${todayStr()}">`)}
    <div class="actions"><button class="btn ghost" type="button" data-close>Cancelar</button><button class="btn primary" type="button" id="pd-go">Registrar pago</button></div>`,
  onMount(el){
    const bi=$('#pd-imp',el);if(bi)bi.addEventListener('click',()=>openImportesMeses(c.id,true));
    let meta=d.total;   /* lo que completa solo la fila automática: la deuda, o «todo» (deuda + mes en curso) */
    const rows=[{metodo:'efectivo',monto:fm(meta),auto:true}];
    const val=r=>num(r.monto)||0,suma=()=>Math.round(rows.reduce((t,r)=>t+val(r),0)*100)/100;
    /* la fila «automática» (la última que se agregó) completa sola lo que falta */
    const balancear=()=>{const a=rows.find(r=>r.auto);if(!a)return;a.monto=fm(Math.max(0,meta-rows.filter(r=>r!==a).reduce((t,r)=>t+val(r),0)));};
    const dibujar=()=>{$('#pd-rows',el).innerHTML=rows.map((r,i)=>`<div class="pd-row" data-i="${i}"><select data-met aria-label="Medio de pago">${Object.entries(METODOS).map(([k,v])=>opt(k,v,k===r.metodo)).join('')}</select><input data-monto type="text" inputmode="decimal" autocomplete="off" value="${esc(r.monto)}" aria-label="Monto en ${esc(METODOS[r.metodo])}">${rows.length>1?`<button class="btn small ghost" type="button" data-quitar="${i}">Quitar</button>`:'<span></span>'}</div>`).join('');refrescar();};
    const refrescar=()=>{
      const r=suma(),h=$('#pd-sum',el),sobra=r>d.max+0.005;
      h.className='hint'+(sobra?' bad':'');
      h.textContent=r<=0?'Escribí cuánto paga.':sobra?`Es más que lo que se puede cobrar acá (máximo ${fmtMoney(d.max)}).`:r>d.total+0.005?(d.total>0?`Cubre toda la deuda y ${fmtMoney(Math.round((r-d.total)*100)/100)} del mes en curso.`:`Se aplica al mes en curso.`):r>=d.total-0.005?'Cubre toda la deuda.':`Paga ${fmtMoney(r)}: quedan ${fmtMoney(Math.round((d.total-r)*100)/100)} de deuda.`;
      const prev=$('#pd-prev',el);
      if(r<=0||sobra){prev.hidden=true;return;}
      const g=new Map();
      repartirDeuda(d,rows.map(x=>({metodo:x.metodo,monto:val(x)}))).forEach(x=>{const k=x.k==='da'?'da':x.cid+'|'+x.per;if(!g.has(k))g.set(k,{t:x.k==='da'?'Deuda anterior':monthLabel(x.per)+(d.gm?' · '+x.nombre:''),p:[]});g.get(k).p.push(fmtMoney(x.monto)+' '+METODOS[x.metodo].toLowerCase());});
      $('#pd-prev-l',el).innerHTML=[...g.values()].map(x=>`<div>${esc(x.t)}: ${esc(x.p.join(' + '))}</div>`).join('');
      prev.hidden=false;
    };
    const filaDe=e=>{const f=e.target.closest('.pd-row');return f?rows[Number(f.dataset.i)]:null;};
    $('#pd-rows',el).addEventListener('input',e=>{
      const r=filaDe(e);if(!r||!e.target.matches('[data-monto]'))return;
      r.monto=e.target.value;r.auto=false;
      const a=rows.find(x=>x.auto);
      if(a){balancear();const f=$('#pd-rows .pd-row[data-i="'+rows.indexOf(a)+'"] [data-monto]',el);if(f)f.value=a.monto;}
      refrescar();
    });
    $('#pd-rows',el).addEventListener('change',e=>{
      const r=filaDe(e);if(!r||!e.target.matches('[data-met]'))return;
      r.metodo=e.target.value;const i=rows.indexOf(r),inp=$('#pd-rows .pd-row[data-i="'+i+'"] [data-monto]',el);if(inp)inp.setAttribute('aria-label','Monto en '+METODOS[r.metodo]);refrescar();
    });
    $('#pd-rows',el).addEventListener('click',e=>{
      const q=e.target.closest('[data-quitar]');if(!q)return;
      const i=Number(q.dataset.quitar);rows.splice(i,1);
      if(rows.length===1)rows[0].auto=false;
      else if(!rows.some(r=>r.auto))rows[rows.length-1].auto=true;
      balancear();dibujar();
    });
    const al=$('#pd-alcance',el);
    if(al)al.addEventListener('click',e=>{
      const b=e.target.closest('[data-meta]');if(!b)return;
      meta=b.dataset.meta==='todo'?d.max:d.total;
      al.querySelectorAll('[data-meta]').forEach(x=>x.classList.toggle('primary',x===b));
      rows.forEach(r=>{r.auto=false;});
      /* si lo que ya escribió en las otras filas pasa del nuevo monto, se vuelve a una sola fila */
      if(rows.length>1&&rows.slice(0,-1).reduce((t,r)=>t+val(r),0)>meta+0.005)rows.splice(1);
      rows[rows.length-1].auto=true;   /* la última fila completa lo que falta */
      balancear();dibujar();
    });
    $('#pd-add',el).addEventListener('click',()=>{
      if(rows.length>=Object.keys(METODOS).length)return toast('Ya están todos los medios de pago','bad');
      const libre=['transferencia','mercadopago','otro','efectivo'].find(k=>!rows.some(r=>r.metodo===k))||'transferencia';
      rows.forEach(r=>{r.auto=false;});
      rows.push({metodo:libre,monto:'',auto:true});balancear();dibujar();
      const f=$('#pd-rows .pd-row:last-child [data-monto]',el);if(f)f.focus();
    });
    $('#pd-go',el).addEventListener('click',async()=>{
      const medios=rows.map(r=>({metodo:r.metodo,monto:val(r)})).filter(r=>r.monto>0),t=Math.round(medios.reduce((x,r)=>x+r.monto,0)*100)/100;
      if(!t)return toast('Escribí cuánto paga','bad');
      if(t>d.max+0.005)return toast('Es más que lo que se puede cobrar acá: máximo '+fmtMoney(d.max),'bad');
      const fecha=$('#pd-fecha',el).value||todayStr(),recibo=newRecibo(fecha),hora=nowTime(),items={};
      let n=0;
      repartirDeuda(d,medios).forEach(x=>{
        const base={metodo:x.metodo,fecha,hora,recibo,por:S.uid||null,porNombre:(S.me&&S.me.nombre)||''};
        items[newId()+(n++).toString(36)]=x.k==='da'?Object.assign({c:c.id,concepto:'deuda_anterior',per:null,monto:x.monto,nota:det},base):Object.assign({c:x.cid||c.id,concepto:'mensualidad',per:x.per,monto:x.monto},base);
      });
      const go=$('#pd-go',el);go.disabled=true;
      const doc=payShard(fecha,d.gm?head.id:c.id);   /* una cuenta con varios servicios guarda todo el recibo en un solo bloque: se graba entero o no se graba */
      try{await putMany('pagos',doc,items);toast('Pago registrado');
        Object.keys(items).forEach(k=>{S.pagos.set(k,Object.assign({},items[k],{id:k,_doc:doc}));});rebuildDerived();dataChanged('pagos');
        openReceipt(recibo);
        const c2=S.clientes.get(c.id);if(c2)await reconectarAlPagar(c2);
      }catch(err){dbError(err);go.disabled=false;}
    });
    dibujar();
    const f=$('#pd-rows [data-monto]',el);if(f){f.focus();f.select();}
  }});
}
/* quién registró el cobro: el servidor guarda su nombre junto al pago (los cobros viejos no lo tienen) */
function cobradorName(p){
  if(p.porNombre)return p.porNombre;
  if(p.por&&S.me&&p.por===S.me.id)return S.me.nombre;
  const u=p.por&&ACC.users.find(x=>x.id===p.por);
  return u?u.nombre:'';
}
/* ===== foto del comprobante de una transferencia =====
   Quien cobra en la calle y recibe una transferencia tiene que adjuntar la foto del comprobante: el servidor no registra el cobro sin ella.
   La foto se reduce en el celular (lado mayor 1400 px, JPEG de menos de 400 KB) y se sube apenas se elige; el cobro lleva solo su número. */
const COMP_METODOS=['transferencia'];
const pideComp=metodo=>soloCampo()&&COMP_METODOS.includes(metodo);
function fotoJpeg(file){
  return new Promise((ok,mal)=>{
    const url=URL.createObjectURL(file),img=new Image();
    img.onload=()=>{
      try{
        const k=Math.min(1,1400/Math.max(img.naturalWidth,img.naturalHeight)),w=Math.max(1,Math.round(img.naturalWidth*k)),h=Math.max(1,Math.round(img.naturalHeight*k));
        const cv=document.createElement('canvas');cv.width=w;cv.height=h;
        const cx=cv.getContext('2d');cx.fillStyle='#fff';cx.fillRect(0,0,w,h);cx.drawImage(img,0,0,w,h);
        let q=0.8,d=cv.toDataURL('image/jpeg',q);
        while(d.length*0.75>400e3&&q>0.35){q-=0.1;d=cv.toDataURL('image/jpeg',q);}
        URL.revokeObjectURL(url);
        if(d.length*0.75>440e3)mal(new Error('La foto es demasiado grande. Sacala de nuevo más cerca del comprobante.'));else ok(d);
      }catch(e){URL.revokeObjectURL(url);mal(e);}
    };
    img.onerror=()=>{URL.revokeObjectURL(url);mal(new Error('No se pudo leer la foto. Sacala de nuevo o elegí otra imagen (JPG o PNG).'));};
    img.src=url;
  });
}
function compHTML(px){
  return `<div class="fgroup" id="${px}-comp" hidden><div class="legend">Comprobante de la transferencia *</div>
    <div class="hint">Sacale una foto al comprobante con la cámara, o elegí la captura que te mandó el cliente. Sin la foto no se registra el cobro.</div>
    <div class="actions start"><button class="btn small primary" type="button" id="${px}-comp-k">Sacar foto con la cámara</button><button class="btn small" type="button" id="${px}-comp-b">Elegir una foto</button>
      <input id="${px}-comp-c" type="file" accept="image/*" capture="environment" hidden><input id="${px}-comp-f" type="file" hidden></div>
    <img id="${px}-comp-img" class="comp-thumb" alt="Foto del comprobante" hidden><div class="hint" id="${px}-comp-st"></div></div>`;
}
function mountComp(el,px,getMetodo){
  const box=$('#'+px+'-comp',el),f=$('#'+px+'-comp-f',el),cam=$('#'+px+'-comp-c',el),img=$('#'+px+'-comp-img',el),st=$('#'+px+'-comp-st',el);
  let id=null,busy=false;
  /* «Sacar foto con la cámara» abre la cámara directo (atributo capture); «Elegir una foto» abre el selector de archivos */
  $('#'+px+'-comp-k',el).addEventListener('click',()=>cam.click());
  $('#'+px+'-comp-b',el).addEventListener('click',()=>f.click());
  const subir=async inp=>{
    const file=inp.files&&inp.files[0];inp.value='';if(!file)return;
    busy=true;id=null;img.hidden=true;st.className='hint';st.textContent='Subiendo la foto…';
    try{
      const d=await fotoJpeg(file),r=await NET.api('POST','/api/comprobante',{img:d},{timeout:60000});
      id=r.id;img.src=d;img.hidden=false;st.className='hint ok';st.textContent='Foto lista. Si salió mal, sacala o elegila de nuevo.';
    }catch(e){st.className='hint bad';st.textContent=e.network?'No hay conexión: no se pudo subir la foto. Probá de nuevo.':(e.message||'No se pudo subir la foto.');}
    finally{busy=false;}
  };
  f.addEventListener('change',()=>subir(f));
  cam.addEventListener('change',()=>subir(cam));
  /* antes de registrar el cobro: devuelve el texto del problema, o '' si está todo bien */
  const falta=()=>!pideComp(getMetodo())?'':busy?'Esperá: se está subiendo la foto del comprobante':id?'':'Adjuntá la foto del comprobante de la transferencia';
  return {sync:()=>{box.hidden=!pideComp(getMetodo());},id:()=>pideComp(getMetodo())?id:null,falta};
}
/* lo ven quienes pueden mirar los cobros y quien lo cobró */
const puedeVerComp=p=>can('cobrar')||can('caja')||can('anular')||can('promesas')||can('resumen')||(!!p.por&&p.por===S.uid);
/* mostrar el comprobante (la foto se pide con la sesión: no es un enlace público) */
async function verComprobante(id,img,st){
  st.textContent='Cargando…';
  try{
    const r=await fetch(NET.base+'/api/comprobante/'+encodeURIComponent(id),{headers:{Authorization:'Bearer '+NET.token}});
    if(!r.ok){let m='';try{m=(await r.json()).error;}catch(e){}throw new Error(m||'No se pudo abrir el comprobante.');}
    img.src=URL.createObjectURL(await r.blob());img.hidden=false;st.textContent='';
  }catch(e){st.textContent=(e&&e.message)||'No se pudo abrir el comprobante.';}
}
/* ===== cobro repartido entre 2 medios de pago =====
   Una instalación de 65.000 puede pagarse 50.000 por transferencia y 15.000 en efectivo: queda un solo recibo con un registro por medio (igual que «Pagar deuda»).
   Si el concepto tiene precio fijo, lo que se escribe en un medio completa solo el otro; los dos tienen que sumar justo ese precio (el servidor también lo exige). */
const DV_OTRO={efectivo:'transferencia',transferencia:'efectivo',mercadopago:'efectivo',otro:'efectivo'};
const dvFm=v=>{const r=Math.round(v*100)/100;return r>0?String(r).replace('.',','):'';};   /* 15000,5: así lo lee num() */
function dividirHTML(px){
  const ops=k=>Object.entries(METODOS).map(([v,t])=>opt(v,t,v===k)).join('');
  return `<div class="actions start" id="${px}-dv-box"><button class="btn small" type="button" id="${px}-dv-on">Cobrar con 2 medios de pago</button></div>
    <div class="fgroup" id="${px}-dv" hidden><div class="legend">Cobro en 2 medios de pago</div>
      <div class="pd-row" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)"><select id="${px}-dv-m1" aria-label="Primer medio de pago">${ops('transferencia')}</select><input id="${px}-dv-a1" type="text" inputmode="decimal" autocomplete="off" aria-label="Monto del primer medio"></div>
      <div class="pd-row" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)"><select id="${px}-dv-m2" aria-label="Segundo medio de pago">${ops('efectivo')}</select><input id="${px}-dv-a2" type="text" inputmode="decimal" autocomplete="off" aria-label="Monto del segundo medio"></div>
      <div class="hint" id="${px}-dv-st"></div>
      <div class="actions start"><button class="btn small ghost" type="button" id="${px}-dv-off">Cobrar con un solo medio</button></div></div>`;
}
/* ocultar: los campos que se reemplazan mientras está activo (el medio y el monto de siempre) · total(): el precio fijo del concepto, o null si el monto es libre */
function mountDividir(el,px,{ocultar,total,onChange}){
  const box=$('#'+px+'-dv-box',el),g=$('#'+px+'-dv',el),m1=$('#'+px+'-dv-m1',el),m2=$('#'+px+'-dv-m2',el),a1=$('#'+px+'-dv-a1',el),a2=$('#'+px+'-dv-a2',el),st=$('#'+px+'-dv-st',el);
  let on=false,habilitado=true;
  const cents=v=>Math.round((num(v)||0)*100);
  const estado=()=>{
    const t=total(),x=cents(a1.value),y=cents(a2.value),mal=(t?!(x>0&&y>0&&x+y===Math.round(t*100)):!(x>0&&y>0));
    if(m1.value===m2.value)return {error:'Elegí dos medios de pago distintos.'};
    if(!x||!y)return {error:t?`Escribí cuánto va en cada medio: tienen que sumar ${fmtMoney(t)}.`:'Escribí cuánto va en cada medio.'};
    if(mal)return {error:`Los dos montos tienen que sumar ${fmtMoney(t)}: ahora suman ${fmtMoney((x+y)/100)}.`};
    return {medios:[{metodo:m1.value,monto:x/100},{metodo:m2.value,monto:y/100}],total:(x+y)/100};
  };
  const pintar=()=>{const r=estado();st.className='hint'+(r.error?' bad':' ok');st.textContent=r.error||`${METODOS[m1.value]} ${fmtMoney(r.medios[0].monto)} + ${METODOS[m2.value]} ${fmtMoney(r.medios[1].monto)} = ${fmtMoney(r.total)}`;if(onChange)onChange();};
  /* el otro monto completa lo que falta del precio fijo */
  const completar=(de,para)=>{const t=total();if(!t)return;const r=Math.round(t*100)-cents(de.value);para.value=r>0?dvFm(r/100):'';};
  a1.addEventListener('input',()=>{completar(a1,a2);pintar();});
  a2.addEventListener('input',()=>{completar(a2,a1);pintar();});
  m1.addEventListener('change',()=>{if(m2.value===m1.value)m2.value=DV_OTRO[m1.value];pintar();});
  m2.addEventListener('change',()=>{if(m1.value===m2.value)m1.value=DV_OTRO[m2.value];pintar();});
  const poner=v=>{on=v;g.hidden=!v;box.hidden=v||!habilitado;ocultar().forEach(x=>{x.hidden=v;});if(onChange)onChange();};
  $('#'+px+'-dv-on',el).addEventListener('click',()=>{
    /* arranca con el medio que ya había elegido arriba; los montos los escribe quien cobra */
    const pm=$('#'+px+'-met',el);if(pm&&METODOS[pm.value]){m1.value=pm.value;m2.value=DV_OTRO[pm.value];}
    a1.value='';a2.value='';poner(true);pintar();a1.focus();
  });
  $('#'+px+'-dv-off',el).addEventListener('click',()=>poner(false));
  return {
    activo:()=>on,
    /* los medios con su monto, o el texto de lo que falta */
    leer:()=>estado(),
    /* cambió el concepto o el precio: se vuelven a escribir los montos */
    reiniciar:()=>{a1.value='';a2.value='';if(on)pintar();},
    /* ahora también la mensualidad y la deuda anterior se pueden repartir en 2 medios (para más de 2 está «Pagar deuda») */
    habilitar:v=>{habilitado=!!v;if(!habilitado&&on)poner(false);box.hidden=on||!habilitado;},
    /* el medio que decide si hace falta la foto del comprobante: si alguno de los dos es transferencia, la pide */
    metodo:()=>on?(m1.value==='transferencia'||m2.value==='transferencia'?'transferencia':m1.value):null
  };
}
/* cobro que no es mensualidad (instalación, reinstalación, reclamo, otro): lo usan «Cobrar» y el cierre de una orden */
async function cobrarOtro(c,o){
  const fecha=o.fecha||todayStr(),recibo=newRecibo(fecha),id=newId(),doc=payShard(fecha,c.id);
  const hora=nowTime(),base={c:c.id,fecha,hora,recibo,por:S.uid||null,porNombre:(S.me&&S.me.nombre)||'',concepto:o.concepto,per:null,nota:o.nota||''};
  /* repartido entre varios medios: un registro por medio, todos con el mismo recibo; la foto del comprobante va en el de la transferencia */
  const lista=o.medios&&o.medios.length>1?o.medios:[{metodo:o.metodo||'efectivo',monto:o.monto}],items={};
  lista.forEach((m,i)=>{
    const it=Object.assign({},base,{metodo:m.metodo,monto:m.monto});
    if(o.lista)it.lista=o.lista;
    if(o.comp&&(lista.length===1||COMP_METODOS.includes(m.metodo)))it.comp=o.comp;
    items[i?id+i.toString(36):id]=it;
  });
  /* servicios adicionales cobrados junto con el trabajo (Multimedia con la instalación): mismo recibo, mismo medio, un renglón por servicio */
  (o.extras||[]).forEach((x,j)=>{
    const m0=lista[0].metodo,it=Object.assign({},base,{metodo:m0,monto:x.monto,concepto:x.concepto||'otro',nota:x.nota||'',svc:x.svc});
    if(o.comp&&COMP_METODOS.includes(m0))it.comp=o.comp;
    items[id+'s'+j]=it;
  });
  await putMany('pagos',doc,items);
  Object.keys(items).forEach(k=>S.pagos.set(k,Object.assign({},items[k],{id:k,_doc:doc})));rebuildDerived();dataChanged('pagos');
  return recibo;
}
/* recibos de los técnicos que no llegaron a salir por WhatsApp: se ven y se reintentan desde acá */
function cajaWaAviso(ok){
  const malos=new Set(ok.filter(p=>waFalla(p.wa)).map(p=>p.recibo));
  if(!malos.size)return '';
  return `<div class="notice bad" style="margin-top:12px" id="cb-wa-aviso"><b>${malos.size===1?'1 recibo no llegó':malos.size+' recibos no llegaron'} al cliente por WhatsApp.</b> Abrí cada uno para ver el motivo (si falta el teléfono, cargalo en la ficha del cliente).${S.ajustes.waActivo?'<div class="actions start" style="margin-top:8px"><button class="btn small" type="button" id="cb-wa-re">Reintentar los que fallaron</button></div>':''}</div>`;
}
async function waReintentarTodos(b){
  b.disabled=true;
  try{const r=await NET.api('POST','/api/recibos/reenviar',{todos:true});toast(r.intentados?`Se reintentaron ${r.intentados}: ${r.enviados} ${r.enviados===1?'enviado':'enviados'}`:'No había nada para reintentar',r.intentados&&r.enviados<r.intentados?'bad':'');}
  catch(err){toast(err.message||'No se pudo reintentar','bad');}
  b.disabled=false;
}
function paymentRow(p,grp){
  /* grp===true: la fila es de un recibo entero (suma de todos sus renglones y todos los medios de pago); sin eso, de un solo pago */
  const c=S.clientes.get(p.c),ps=grp===true?paymentsOfReceipt(p.recibo):[p],monto=ps.reduce((t,x)=>t+(Number(x.monto)||0),0),medios=[...new Set(ps.map(x=>METODOS[x.metodo]||x.metodo))].join(' + ');
  return `<button class="item" type="button" data-receipt="${esc(p.recibo)}"><div><div class="t">${esc(c?c.nombre:'(cliente eliminado)')}</div><div class="s">${esc(p.concepto==='mensualidad'&&p.per?monthLabel(p.per):CONCEPTOS[p.concepto]||'')}${ps.length>1?' y '+(ps.length-1)+' más':''} · ${esc(medios)}</div><div class="s small">${esc(p.hora||'')}${cobradorName(p)?' · cobró '+esc(cobradorName(p)):''} · <span class="mono">${esc(p.recibo)}</span></div></div>
    <div class="side"><b class="tnum"${p.anulado?' style="text-decoration:line-through"':''}>${fmtMoney(monto)}</b>${p.anulado?'<span class="chip bad">Anulado</span>':''}${p.comp?'<span class="chip info">Con comprobante</span>':''}${waChip(p)}</div></button>`;
}
/* el aviso automático por WhatsApp de los cobros en la calle */
const waChip=p=>!p.wa||p.anulado?'':p.wa.e==='enviado'?'<span class="chip ok">WhatsApp enviado</span>':p.wa.e==='pendiente'&&Date.now()-(p.wa.ts||0)<5*60e3?'<span class="chip">Enviando…</span>':'<span class="chip bad">WhatsApp: no se envió</span>';
const waFalla=w=>!!w&&(w.e==='error'||w.e==='sin_tel'||(w.e==='pendiente'&&Date.now()-(w.ts||0)>=5*60e3));
function waEstadoHTML(w){
  if(!w)return '';
  const d2=w.ts?new Date(w.ts):null,p2=n=>String(n).padStart(2,'0'),cuando=d2?p2(d2.getDate())+'/'+p2(d2.getMonth()+1)+' a las '+p2(d2.getHours())+':'+p2(d2.getMinutes()):'';
  if(w.e==='enviado')return `<div class="notice ok" id="rc-wa-st">Enviado por WhatsApp${w.tel?' a +'+esc(w.tel):''}${cuando?' el '+esc(cuando):''}.</div>`;
  if(w.e==='pendiente'&&!waFalla(w))return '<div class="notice info" id="rc-wa-st">Enviándose por WhatsApp…</div>';
  if(w.e==='sin_tel')return `<div class="notice bad" id="rc-wa-st">No se envió por WhatsApp: ${esc(w.err||'el cliente no tiene teléfono')}</div>`;
  return `<div class="notice bad" id="rc-wa-st">No se pudo enviar por WhatsApp${w.err?': '+esc(w.err):'.'}</div>`;
}
/* nombre completo para los mensajes a clientes: tal como está cargado, prolijo (sin espacios de más y con mayúscula inicial en cada palabra) */
const nomMsg=c=>String((c&&c.nombre)||'').trim().replace(/\s+/g,' ').toLowerCase().replace(/(^|[\s.\-'])(\p{L})/gu,(m,a,b)=>a+b.toUpperCase());
/* ===== mensajes cordiales a clientes por WhatsApp =====
   Se abren en WhatsApp con el texto ya escrito y siempre se pueden corregir antes de mandar: nunca se envían solos. El saludo cambia con la hora. */
const msgSaludo=c=>{const n=nomMsg(c);return saludoHora().replace(/!$/,'')+(n?', '+n:'')+'!';};
/* cómo pagar, con los alias y el domicilio de la oficina que están en Ajustes (si no hay ninguno cargado, no dice nada) */
function msgComoPagar(){
  const R=S.ajustes.recibo||{},al=(R.alias||[]).map(x=>String(x).trim()).filter(Boolean),dom=String(R.dom||'').trim();
  if(al.length&&dom)return ` Podés abonar por transferencia al alias ${al.join(' o ')} o acercándote a nuestra oficina en ${dom}.`;
  if(al.length)return ` Podés abonar por transferencia al alias ${al.join(' o ')}.`;
  if(dom)return ` Podés abonar acercándote a nuestra oficina en ${dom}.`;
  return '';
}
function deudaAntMsg(c,r){
  const d=c.deudaAnt&&c.deudaAnt.det;
  return `${msgSaludo(c)} Te escribimos de ${S.ajustes.empresa}. Tenés una deuda anterior pendiente de ${fmtMoney(r)}${d?' ('+d+')':''}.${msgComoPagar()} Si ya abonaste, avisanos y lo revisamos. ¡Muchas gracias por elegirnos!`;
}
function morosoMsg(c,b,suspendido){
  const meses=b.periods.filter(p=>p.rest>0&&p.venc&&p.per<=todayStr().slice(0,7)).map(p=>monthLabel(p.per)),emp=S.ajustes.empresa;
  if(suspendido)return `${msgSaludo(c)} Te escribimos de ${emp}. Tu servicio de internet está suspendido por falta de pago: ${meses.join(', ')} (total ${fmtMoney(b.deuda)}).${msgComoPagar()} Apenas se acredite el pago lo reactivamos enseguida. Si ya abonaste, avisanos y lo revisamos. ¡Muchas gracias!`;
  return `${msgSaludo(c)} Te escribimos de ${emp}. Queremos recordarte, con mucho gusto, que tenés pendiente el pago del servicio: ${meses.join(', ')} (total ${fmtMoney(b.deuda)}).${msgComoPagar()} Si ya abonaste, avisanos y lo revisamos. ¡Muchas gracias por elegirnos!`;
}
/* primer contacto: quien escribe (Mauro, Brenda…) se presenta con su nombre, deja el medio abierto para cualquier consulta y avisa que por acá se va a comunicar si necesita algo.
   Es el equivalente del «Avisar que salgo» de los técnicos para la oficina y el administrador. Firma el usuario que está usando la app. */
function msgPresentacion(c){
  const emp=S.ajustes.empresa,yo=String(actorName()||'').trim(),sal=msgSaludo(c);
  /* mismo tono que el «Avisar que salgo» de los técnicos: de usted, cordial y con el nombre de quien escribe */
  return `${sal} ${yo?'Soy '+yo+', de '+emp+'.':'Le escribimos de '+emp+'.'} Le escribo para presentarme y ponerme a su disposición: si necesita algo o tiene cualquier inconveniente con su servicio, escríbame por este medio y lo resolvemos enseguida. Por acá también le avisaré si necesito coordinar algo con usted. ¡Muchas gracias por confiar en ${emp}! Un cordial saludo.`;
}
/* pedir permiso para pasar por el domicilio (mantenimiento o visita técnica): de usted, cordial y breve, con la pregunta de cuándo le queda cómodo.
   Firma con el primer nombre de quien escribe («Soy Lucas»): lo manda el técnico o la oficina desde la orden, y siempre se puede corregir en WhatsApp antes de enviarlo */
function msgVisita(c,tipo){
  const emp=S.ajustes.empresa,yo=String(actorName()||'').trim().split(/\s+/)[0],sal=msgSaludo(c);
  const motivo=tipo==='falla'?'para revisar su servicio de internet y solucionarle el inconveniente':'para hacerle un mantenimiento a su servicio de internet y dejarlo funcionando lo mejor posible';
  return `${sal} ${yo?'Soy '+yo+', de '+emp+'.':'Le escribimos de '+emp+'.'} Quería consultarle si podríamos pasar unos minutos por su domicilio ${motivo}. ¿Qué día y en qué horario le queda más cómodo? Nos adaptamos a usted. ¡Muchas gracias y que tenga un lindo día!`;
}
/* el mensaje que corresponde a la situación del cliente: el que cobra ve el de deuda o suspensión; a quien no maneja plata (un técnico) nunca le sale un monto */
function msgCliente(c){
  const emp=S.ajustes.empresa,sal=msgSaludo(c),b=can('cobrar')||can('caja')?billing(c):null;
  if(b&&b.aplica&&b.deuda>0){
    if(c.estado==='suspendido')return morosoMsg(c,b,true);
    if(b.vencidos>0)return morosoMsg(c,b);
  }
  if(c.estado==='pendiente')return `${sal} Te escribimos de ${emp} para coordinar la instalación de tu servicio de internet. ¿Qué día y en qué horario te queda cómodo que pasemos? ¡Muchas gracias!`;
  if(c.estado==='baja')return `${sal} Te escribimos de ${emp} para saludarte. Si hay algo en lo que podamos ayudarte, escribinos por acá y con gusto lo vemos. ¡Muchas gracias!`;
  return `${sal} Te escribimos de ${emp} para saludarte y saber cómo te viene funcionando el servicio. Si necesitás algo o tenés algún inconveniente, escribinos por acá y te ayudamos. ¡Que tengas un lindo día!`;
}

/* ===== promesas de pago ===== */
const actorName=()=>S.preview&&S.perfil?S.perfil.nombre:(S.me&&S.me.nombre)||ROLE_NAME[S.realRole]||'';
const diasHasta=h=>{const [y,m,d]=h.split('-').map(Number),[y2,m2,d2]=todayStr().split('-').map(Number);return Math.round((new Date(y,m-1,d)-new Date(y2,m2-1,d2))/864e5);};
function openPromesa(id){
  const c=S.clientes.get(id);if(!c)return toast('No se encontró el cliente','bad');
  if(!can('promesas'))return toast('Tu perfil no puede dar promesas de pago','bad');
  const b=billing(c),today=todayStr(),cur=today.slice(0,7);
  const owed=b.periods.filter(p=>p.per<=cur&&p.rest>0);
  if(!b.aplica||!owed.length)return toast('Este cliente no tiene deuda para prometer','bad');
  const max=isAdmin()?60:(Number(S.ajustes.promesaMax)||10),pr=promesaActual(c),vig=cutState(c).k==='promesa';
  const quick=[2,3,5,7,10].filter(n=>n<=max),def=Math.min(5,max);
  const total=owed.reduce((t,p)=>t+p.rest,0);
  openModal({title:'Promesa de pago',html:`<div id="pm-main"><div style="font-weight:700;font-size:17px;overflow-wrap:anywhere">${esc(c.nombre)}</div>
    <div class="small muted">Debe ${owed.map(p=>esc(monthLabel(p.per))).join(', ')} · ${fmtMoney(total)}</div>
    ${vig?`<div class="notice" style="margin-top:8px">Ya tiene una promesa hasta el ${esc(dmy(pr.h))}. La nueva la reemplaza.</div>`:''}
    <div class="form" style="margin-top:12px"><div class="field"><label for="pm-dias">¿Cuántos días le das para pagar?</label>
      <div class="seg" id="pm-quick">${quick.map(n=>`<button type="button" data-d="${n}" aria-pressed="${n===def}">${n} días</button>`).join('')}</div>
      <input id="pm-dias" type="number" min="1" max="${max}" step="1" inputmode="numeric" value="${def}" style="margin-top:8px">
      <div class="hint" id="pm-hint"></div></div>
      ${F('Nota (opcional)','pm-nota','<input id="pm-nota" autocomplete="off" placeholder="Cobra el viernes, pidió hablar con…">')}
      ${c.estado==='suspendido'?'<label class="per"><input id="pm-recon" type="checkbox" checked><span class="grow"><b>Reconectar ahora</b><br><span class="small muted">Está suspendido: queda activo mientras dure la promesa.</span></span></label>':''}
      <div class="actions"><button class="btn ghost" type="button" data-close>Cancelar</button><button class="btn primary" type="button" id="pm-go">Registrar promesa</button></div></div></div>`,
    onMount(el){
      const inp=$('#pm-dias',el),hint=$('#pm-hint',el);
      const val=()=>Math.floor(Number(inp.value)||0);
      const draw=()=>{
        const d=val(),ok=d>=1&&d<=max;
        $$('#pm-quick button',el).forEach(b2=>b2.setAttribute('aria-pressed',String(Number(b2.dataset.d)===d)));
        hint.className='hint'+(ok?'':' bad');
        hint.textContent=ok?`Tiene tiempo hasta el ${dateLabel(dateAdd(today,d))}. Si no paga, se suspende el ${dateLabel(dateAdd(today,d+1))}.`:`Poné entre 1 y ${max} días.`;
      };
      inp.addEventListener('input',draw);
      $('#pm-quick',el).addEventListener('click',e=>{const x=e.target.closest('[data-d]');if(!x)return;inp.value=x.dataset.d;draw();});
      draw();
      $('#pm-go',el).addEventListener('click',async()=>{
        const d=val();if(d<1||d>max)return toast(`Poné entre 1 y ${max} días`,'bad');
        const cc=S.clientes.get(id)||c,h=dateAdd(today,d),nota=$('#pm-nota',el).value.trim();
        const entry={f:today,h,d,por:actorName()};if(nota)entry.n=nota;
        const patch={promesas:[...(Array.isArray(cc.promesas)?cc.promesas:[]).slice(-7),entry]};
        const rc=$('#pm-recon',el);if(rc&&rc.checked)Object.assign(patch,{estado:'activo',corteMora:null,reconectado:today});
        const go=$('#pm-go',el);go.disabled=true;
        try{
          await saveClient(cc,patch);toast('Promesa registrada');
          const msg=`Hola ${nomMsg(c)}, te confirmamos tu promesa de pago: tenés tiempo hasta el ${dmy(h)} para abonar. Pasada esa fecha el servicio se suspende automáticamente. ¡Muchas gracias por elegirnos! - ${S.ajustes.empresa}`;
          $('#pm-main',el).innerHTML=`<div class="notice ok">Promesa registrada hasta el <b>${esc(dmy(h))}</b>${rc&&rc.checked?'. El cliente quedó activo.':'.'}</div>
            <div class="actions start" style="margin-top:12px">${c.tel&&can('telefono')?`<a class="btn primary" target="_blank" rel="noopener" href="${waUrl(c.tel,msg)}">Avisarle por WhatsApp</a>`:''}<button class="btn ghost" type="button" data-close>Listo</button></div>`;
        }catch(err){dbError(err);go.disabled=false;}
      });
    }});
}
async function anularPromesa(id){
  const c=S.clientes.get(id);if(!c)return;
  if(!can('promesas'))return toast('Tu perfil no puede anular promesas','bad');
  const pr=promesaActual(c);if(!pr)return;
  if(!await askConfirm(`¿Anular la promesa de ${c.nombre} (hasta el ${dmy(pr.h)})? Si sigue debiendo, queda para cortar.`,'Anular promesa',true))return;
  try{await saveClient(c,{promesas:c.promesas.map(x=>x===pr?Object.assign({},x,{x:1,xf:todayStr()}):x)});toast('Promesa anulada');closeModal();}catch(err){dbError(err);}
}

/* Suspender o reconectar a un cliente desde su ficha (antes solo se podía por Editar → Estado o con «Marcar suspendido» en la lista de Cortes).
   Suspender lo pasa a suspendido y el servidor le manda la orden de corte a los routers que tengan el script de cortes (agregan su IP a «Clientes Cortados» con su nombre); Reconectar lo pasa a activo y esos routers borran la entrada. */
async function suspenderCliente(id){
  const c=S.clientes.get(id);if(!c||c.estado!=='activo')return;
  if(!can('editarClientes'))return toast('Tu perfil no puede cambiar el estado de los clientes','bad');
  const cp=ipCompartida(c);   /* el router corta por IP: con una IP repetida se cortarían los dos */
  if(cp.length)return toast('No se corta: comparte la IP '+cp[0].ip+' con '+ipDeQuien(cp[0])+' y se cortarían los dos. Corregí la IP repetida (Clientes → IP repetida).','bad');
  if(!await askConfirm(`¿Suspender a ${c.nombre}? Se le corta el internet: los routers con cortes automáticos le agregan la IP a «Clientes Cortados» en menos de un minuto; en los demás cortalo a mano (Cortes → Copiar script MikroTik).`,'Suspender y cortar',true))return;
  if(await setSuspension([c],true,true)){toast('Suspendido: se corta en menos de un minuto');closeModal();}
}
async function reconectarCliente(id){
  const c=S.clientes.get(id);if(!c||c.estado!=='suspendido')return;
  if(!can('editarClientes'))return toast('Tu perfil no puede cambiar el estado de los clientes','bad');
  const debe=tieneDeuda(c),cs0=ipCompartida(c).filter(o=>o.c.estado==='suspendido')[0];
  if(!await askConfirm(`¿Reconectar a ${c.nombre}? Pasa a activo y los routers con cortes automáticos le borran la entrada de «Clientes Cortados» en menos de un minuto; en los demás, reactivalo a mano.${cs0?` Ojo: comparte la IP ${cs0.ip} con ${ipDeQuien(cs0)}, que sigue suspendido: al borrar la entrada también recupera el internet.`:''}${debe?' Ojo: todavía debe y va a volver a figurar en «A cortar». Para darle plazo usá «Dar promesa de pago».':''}`,'Reconectar'))return;
  if(await setSuspension([c],false,true)){toast('Reconectado');closeModal();}
}

/* ===== cortes y reconexiones ===== */
function cortesData(){
  const cortar=[],reconectar=[],promesas=[];
  const vis=can('clientesTodos')?null:visibleSet();
  for(const c of S.clientes.values()){
    if(c.estado!=='activo'&&c.estado!=='suspendido')continue;
    if(vis&&!vis.has(c.id))continue;
    const s=cutState(c);
    if(c.estado==='activo'&&s.k==='cortar')cortar.push({c,s});
    else if(aReconectar(c))reconectar.push({c,s});
    if(s.k==='promesa')promesas.push({c,s});
  }
  const byName=(a,b)=>norm(a.c.nombre).localeCompare(norm(b.c.nombre));
  cortar.sort((a,b)=>a.s.desde.localeCompare(b.s.desde)||byName(a,b));
  reconectar.sort(byName);
  promesas.sort((a,b)=>a.s.hasta.localeCompare(b.s.hasta)||byName(a,b));
  return {cortar,reconectar,promesas};
}
async function setSuspension(clients,on,quiet){
  if(!can('editarClientes'))return toast('Tu perfil no puede cambiar el estado de los clientes','bad');
  const by={},now=Date.now(),today=todayStr();
  clients.forEach(c=>{
    const o=Object.assign(stripInternal(c),on?{estado:'suspendido',corteMora:today}:{estado:'activo',corteMora:null,reconectado:today},{mod:now});
    (by[clientShard(c.id)]=by[clientShard(c.id)]||{})[c.id]=o;
  });
  try{for(const sh of Object.keys(by))await putMany('clientes',sh,by[sh]);if(!quiet)toast(on?`${clients.length} marcados como suspendidos`:`${clients.length} reconectados`);return true;}
  catch(err){dbError(err);return false;}
}
/* Al registrar un pago: si el cliente (o su cuenta unificada) estaba suspendido y ya no debe, se lo reconecta solo: pasa a activo y el servidor lo manda a los routers
   (ver «reconexión automática»). Si quien cobra no puede cambiar clientes, queda en «Para reconectar» como antes. */
async function reconectarAlPagar(c){
  const l=(enCuenta(c)?cuentaMiembros(c):[c]).map(x=>S.clientes.get(x.id)||x).filter(aReconectar);
  if(!l.length)return;
  if(!can('editarClientes'))return toast('Pagó: figura en «A cortar», sección Para reconectar');
  if(await setSuspension(l,false,true))toast(l.length>1?`Pagó: se reconectan ${l.length} servicios solos`:'Pagó: se reconecta solo (el router lo reactiva en menos de un minuto)');
}
/* script de MikroTik para clientes con usuario PPPoE cargado */
function mikrotikScript(list,enable){
  const withU=list.filter(c=>c.usuario&&String(c.usuario).trim());
  const q=u=>String(u).trim().replace(/["\\$\r\n]/g,'');
  const lines=[`# ${enable?'Reconexiones':'Cortes'} ${S.ajustes.empresa} - ${dmy(todayStr())} - revisalo antes de pegarlo`];
  withU.forEach(c=>lines.push(`/ppp secret ${enable?'enable':'disable'} [find name="${q(c.usuario)}"]`));
  if(!enable)withU.forEach(c=>lines.push(`/ppp active remove [find name="${q(c.usuario)}"]`));
  return {text:lines.join('\n'),n:withU.length,sin:list.length-withU.length};
}
function copyScript(list,enable){
  const r=mikrotikScript(list,enable);
  if(!r.n)return toast('Ninguno tiene usuario cargado','bad');
  copyText(r.text,'Script');
  if(r.sin)setTimeout(()=>toast(`${r.sin} sin usuario quedaron afuera`,'bad'),900);
}
function copyUsers(list){
  const u=list.map(c=>String(c.usuario||'').trim()).filter(Boolean);
  if(!u.length)return toast('Ninguno tiene usuario cargado','bad');
  copyText(u.join('\n'),'Usuarios');
}
async function bulkCortes(kind){
  const cd=cortesData();
  let cs=(kind==='susp'||kind==='script-off'||kind==='users-off')?cd.cortar.map(x=>x.c):cd.reconectar.map(x=>x.c);
  if(!cs.length)return;
  let rep=[];
  if(kind==='susp'){rep=cs.filter(x=>ipCompartida(x).length);cs=cs.filter(x=>!ipCompartida(x).length);   /* IP repetida: cortar a uno cortaría también al otro */
    if(!cs.length)return toast('No se corta a nadie: todos comparten la IP con otro cliente. Corregí las IP repetidas (Clientes → IP repetida).','bad');}
  if(kind==='script-off')return copyScript(cs,false);
  if(kind==='script-on')return copyScript(cs,true);
  if(kind==='users-off'||kind==='users-on')return copyUsers(cs);
  const on=kind==='susp';
  if(!await askConfirm(on?`¿Suspender y cortar a ${cs.length} cliente${cs.length===1?'':'s'}? Pasan a Suspendidos y los routers con cortes automáticos les cortan el internet en menos de un minuto; en los demás hacelo a mano (Copiar script MikroTik).${cs.length>=30?' Son muchos: revisá bien la lista antes de confirmar.':''}${rep.length?` No se cortan ${rep.length} por tener la IP repetida con otro cliente (${rep.slice(0,3).map(x=>x.nombre).join(', ')}${rep.length>3?'…':''}): corregí su IP.`:''}`:`¿Reconectar a ${cs.length} cliente${cs.length===1?'':'s'}? Pasan a Activos y los routers con cortes automáticos les borran la entrada de «Clientes Cortados» en menos de un minuto.`,on?'Suspender y cortar':'Reconectar',on))return;
  await setSuspension(cs,on);
}
function cutRow(c,s,kind){
  const tel=c.tel&&can('telefono');
  const sub=(c.usuario?`<span class="mono">${esc(c.usuario)}</span>`:'<span class="chip warn">Sin usuario</span>')+(c.dir?' · '+esc(c.dir):'');
  let side='',btns='';
  if(kind==='cortar'){
    side=`<b class="tnum">${fmtMoney(s.b.deuda)}</b><span class="chip bad">${esc(s.motivo)}</span>`;
    btns=(can('editarClientes')?`<button class="btn small primary" type="button" data-susp="${esc(c.id)}">Suspender y cortar</button>`:'')+(can('cobrar')?`<button class="btn small" type="button" data-cobrar="${esc(c.id)}">Cobrar</button>`:'')+(can('promesas')?`<button class="btn small" type="button" data-prom="${esc(c.id)}">Promesa</button>`:'');
  }else if(kind==='reconectar'){
    side=s.k==='promesa'?`<span class="chip warn">Promesa hasta ${dm(s.hasta)}</span>`:'<span class="chip ok">Ya no debe</span>';
    btns=(can('editarClientes')?`<button class="btn small primary" type="button" data-recon="${esc(c.id)}">Marcar reconectado</button>`:'');
  }else{
    const d=diasHasta(s.hasta);
    side=`<span class="chip warn">Hasta el ${dm(s.hasta)}</span><span class="small muted">${d===0?'vence hoy':d===1?'queda 1 día':'quedan '+d+' días'}</span>`;
    btns=(can('cobrar')?`<button class="btn small" type="button" data-cobrar="${esc(c.id)}">Cobrar</button>`:'');
  }
  return `<div class="item" style="cursor:default"><div><div class="t">${esc(c.nombre)}${c.codigo?` <span class="muted mono small">#${esc(c.codigo)}</span>`:''}</div><div class="s">${sub}</div></div><div class="side">${side}</div>
    <div class="tags">${btns}${kind!=='reconectar'&&tel?`<a class="btn small" target="_blank" rel="noopener" href="${waChat(c.tel,morosoMsg(c,s.b,c.estado==='suspendido'))}">WhatsApp</a>`:''}<button class="btn small ghost" type="button" data-open-client="${esc(c.id)}">Ficha</button></div></div>`;
}
function calendarHTML(){
  return [1,2].map(cy=>{const p=proximoCorte(cy);
    return `<div class="per cal"><span class="grow"><b>Ciclo ${cy}</b><br><span class="small muted">${esc(cicloTxt(cy))}</span></span><span class="small cal-next">Próximo corte<br><b>${esc(dateLabel(p.fecha))}</b></span>${p.nota?`<span class="small muted cal-note">El ${dm(p.nota.raw)} es ${esc(p.nota.why)}: el corte pasa al día siguiente hábil.</span>`:''}</div>`;}).join('');
}
function drawCortes(body){
  const cd=cortesData(),cap=100;
  const sect=(title,rows,kind,tools,empty)=>`<div class="card"><div class="head-row"><h3>${title} (${rows.length})</h3></div>${rows.length?`${tools?`<div class="actions start">${tools}</div>`:''}<div class="list">${rows.slice(0,cap).map(x=>cutRow(x.c,x.s,kind)).join('')}</div>${rows.length>cap?`<div class="hint">Se muestran los primeros ${cap} de ${rows.length}.</div>`:''}`:`<div class="hint">${empty}</div>`}</div>`;
  const toolsCut=(can('editarClientes')?`<button class="btn small primary" type="button" data-bulk="susp">Suspender y cortar a los ${cd.cortar.length}</button>`:'')+`<button class="btn small" type="button" data-bulk="script-off">Copiar script MikroTik</button><button class="btn small" type="button" data-bulk="users-off">Copiar usuarios</button>`;
  const toolsRec=(can('editarClientes')?`<button class="btn small primary" type="button" data-bulk="recon">Reconectar a los ${cd.reconectar.length}</button>`:'')+`<button class="btn small" type="button" data-bulk="script-on">Copiar script MikroTik</button>`;
  body.innerHTML=`<div class="card"><h3>Calendario de cortes</h3><div class="list">${calendarHTML()}</div><div class="hint">Si el día de corte cae sábado, domingo o feriado, pasa al siguiente día hábil. La promesa vencida se suspende al día siguiente, sin esperar.</div></div>
    ${sect('Para cortar',cd.cortar,'cortar',toolsCut,'Nadie para cortar por ahora.')}
    ${sect('Para reconectar',cd.reconectar,'reconectar',toolsRec,'Nadie para reconectar.')}
    ${sect('Promesas vigentes',cd.promesas,'promesa','','No hay promesas de pago vigentes.')}
    <div id="cx-reco"></div>
    <div class="notice info">La app te dice a quién cortar y a quién reconectar. Al <b>suspender</b> a un cliente (botón en su ficha o en esta lista), los routers con el script de cortes le agregan la IP a <span class="mono">Clientes Cortados</span> con su nombre, en menos de un minuto. Al <b>reconectarlo</b> (pago, promesa de pago o el botón Reconectar) le borran la entrada. En un router sin el script (<b>Ajustes → Routers → Script de cortes</b>) se sigue haciendo a mano con <b>Copiar script MikroTik</b>.</div>`;
  drawRecoEstado($('#cx-reco',body));
}
/* estado de los cortes y reconexiones automáticos: si los routers están consultando y cuáles de las últimas órdenes ya se hicieron */
async function drawRecoEstado(box){
  if(!box||!can('editarClientes'))return;
  let j;try{j=await NET.api('GET','/api/reco');}catch(_){return;}
  if(!box.isConnected)return;
  if(!j.routers.length){box.innerHTML='<div class="notice warn"><b>Los cortes y reconexiones automáticos todavía no están activados.</b> Para que los routers corten y reconecten solos, en <b>Ajustes → Routers</b> tocá <b>Script de cortes</b> en cada router y pegalo en WinBox.</div>';return;}
  const vivo=r=>r.visto&&Date.now()-r.visto<150e3,caidos=j.routers.filter(r=>!vivo(r));
  const filas=j.items.slice(0,8).map(it=>{
    const esp=Array.isArray(it.esperan)?it.esperan:j.routers.map(r=>r.id),falta=j.routers.filter(r=>esp.includes(r.id)&&!it.hechos.includes(r.id)),corte=it.acc==='c';
    const est=!esp.length?`<span style="color:var(--bad)">ningún router atiende ${it.nodo?'el nodo '+esc(it.nodo):'a los clientes sin nodo'}: cortalo a mano o marcá el nodo en Ajustes → Routers</span>`
      :falta.length?'<span style="color:var(--bad)">falta en '+esc(falta.map(r=>r.nombre).join(', '))+'</span>'
      :`<span style="color:var(--ok)">${corte?'cortado':'reconectado'} en ${esp.length>1?'todos los routers que le tocan':esc((j.routers.find(r=>r.id===esp[0])||{}).nombre||'el router')}</span>`;
    return `<div class="small"><span class="chip ${corte?'bad':'ok'}">${corte?'Cortar':'Reconectar'}</span> <b>${esc(it.nombre||'Cliente')}</b> <span class="muted">${esc(it.ip||it.usuario||'')} · ${esc(rtAgo(it.ts))}</span> · ${est}</div>`;}).join('');
  box.innerHTML=`<div class="card"><h3>Cortes y reconexión automáticos</h3><div class="small">${j.routers.map(r=>vivo(r)?`<span class="chip ok">${esc(r.nombre)}: atendiendo</span>`:`<span class="chip bad">${esc(r.nombre)}: no consulta</span>`).join(' ')}</div>${caidos.length?'<div class="hint bad">Un router que no consulta no corta ni reconecta a nadie: revisá que tenga el script y la programación.</div>':''}${filas?'<div style="margin-top:8px">'+filas+'</div>':'<div class="hint">Todavía no se cortó ni reconectó a nadie desde que está activado.</div>'}</div>`;
}

/* cierre de caja: lo que cobró cada persona (para contar el efectivo que tiene que entregar cada una) */
function cajaPorCobrador(ok){
  const by={};
  ok.forEach(p=>{const k=p.por||'';const o=by[k]||(by[k]={nom:'',rec:new Set(),efectivo:0,otros:0,total:0});if(!o.nom)o.nom=cobradorName(p);const m=Number(p.monto)||0;o.rec.add(p.recibo);o.total+=m;if(p.metodo==='efectivo')o.efectivo+=m;else o.otros+=m;});
  const rows=Object.entries(by).sort((a,b)=>b[1].total-a[1].total);
  if(!rows.length)return '';
  return `<div class="card" style="margin-top:12px"><h3>Por cobrador</h3><div class="tbl-wrap"><table><thead><tr><th>Cobró</th><th class="right">Recibos</th><th class="right">Efectivo</th><th class="right">Otros medios</th><th class="right">Total</th></tr></thead><tbody>${rows.map(([k,o])=>`<tr><td>${esc(o.nom||'Sin dato')}</td><td class="right tnum">${o.rec.size}</td><td class="right tnum">${fmtMoney(o.efectivo)}</td><td class="right tnum">${fmtMoney(o.otros)}</td><td class="right tnum"><b>${fmtMoney(o.total)}</b></td></tr>`).join('')}</tbody></table></div><div class="hint">El efectivo de cada persona es lo que tiene que entregar en el día.</div></div>`;
}

/* ===== Mis cobros (quien cobra en la calle) ===== */
const MC={err:''};
async function loadMisCobros(){
  try{
    const j=await NET.api('GET','/api/mis-cobros?dias=7');
    (j.docs||[]).forEach(d=>{const it=(d.data||{}).items||{};for(const k in it)S.pagos.set(k,Object.assign({},it[k],{id:k,_doc:d.id}));});
    MC.err='';rebuildDerived();dataChanged('pagos');
    /* el recibo por WhatsApp sale a los pocos segundos: se vuelve a mirar para mostrar si salió */
    if([...S.pagos.values()].some(p=>p.wa&&p.wa.e==='pendiente'&&Date.now()-(p.wa.ts||0)<120e3)&&(MC.tries=(MC.tries||0)+1)<=8)setTimeout(loadMisCobros,4000);else MC.tries=0;
  }catch(e){MC.err=e&&e.network?'Sin conexión: se muestran los cobros que ya se cargaron.':'No se pudieron actualizar tus cobros.';dataChanged('pagos');}
}
VIEWS.miscobros={
  mount(el){
    el.innerHTML=`<div class="card"><h2>¿A quién le cobrás?</h2><div id="mc-pick"></div></div><div id="mc-body" class="wrap" style="padding:0"></div>`;
    mountClientPicker($('#mc-pick',el),{filter:c=>c.estado!=='baja',onPick:c=>openCobro(c.id),placeholder:'Buscar tu cliente por nombre, calle o N° de cliente'});
    $('#mc-body',el).addEventListener('click',e=>{const r=e.target.closest('[data-receipt]');if(r)openReceipt(r.dataset.receipt);});
    loadMisCobros();this.update();
  },
  update(){
    const body=$('#mc-body');if(!body)return;
    const yo=(S.preview&&S.perfil&&S.perfil.id)||S.uid,mine=[...S.pagos.values()].filter(p=>p.por===yo).sort((a,b)=>(b.fecha+(b.hora||'')).localeCompare(a.fecha+(a.hora||'')));
    const today=todayStr(),days=[...new Set(mine.map(p=>p.fecha))].slice(0,7);
    const sum=(l,f)=>l.filter(p=>!p.anulado&&(!f||f(p))).reduce((t,p)=>t+(Number(p.monto)||0),0);
    const hoy=mine.filter(p=>p.fecha===today);
    body.innerHTML=`${MC.err?`<div class="notice">${esc(MC.err)}</div>`:''}
      <div class="kpis"><div class="kpi"><span class="n">${fmtMoney(sum(hoy))}</span><span class="l">Cobrado hoy</span></div><div class="kpi"><span class="n">${fmtMoney(sum(hoy,p=>p.metodo==='efectivo'))}</span><span class="l">Efectivo a entregar hoy</span></div></div>
      ${days.length?days.map(d=>{const l=mine.filter(p=>p.fecha===d),seen=new Set(),rows=l.filter(p=>seen.has(p.recibo)?false:(seen.add(p.recibo),true));
        return `<div class="card"><div class="head-row"><h3>${d===today?'Hoy':esc(dateLabel(d))}</h3><b class="tnum">${fmtMoney(sum(l))}</b></div><div class="list">${rows.map(r=>paymentRow(r,true)).join('')}</div></div>`;}).join(''):'<div class="empty"><b>Todavía no cobraste nada</b><span>Buscá al cliente arriba y tocá «Cobrar». También podés registrar el cobro al terminar una orden.</span></div>'}`;
  }
};

VIEWS.cobranzas={
  mount(el){
    if(!CB.fecha)CB.fecha=todayStr();
    const subs=[['cobrar','Cobrar'],['caja','Caja del día'],['morosos','Morosos'],['inst','Instalaciones'],['dant','Deuda anterior'],['cortes','A cortar'],['egresos','Egresos']].filter(([k])=>k==='cobrar'?can('cobrar'):k==='inst'?(can('cobrar')||can('caja')):can('caja'));
    if(!subs.some(s=>s[0]===CB.sub))CB.sub=subs.length?subs[0][0]:'cobrar';
    el.innerHTML=`<div class="seg" id="cb-sub">${subs.map(([k,l])=>`<button type="button" data-s="${k}" aria-pressed="${CB.sub===k}">${l}</button>`).join('')}</div><div id="cb-body" class="wrap" style="padding:0"></div>`;
    $('#cb-sub',el).addEventListener('click',e=>{const b=e.target.closest('[data-s]');if(!b)return;CB.sub=b.dataset.s;$$('#cb-sub button',el).forEach(x=>x.setAttribute('aria-pressed',String(x===b)));this.draw(true);});
    $('#cb-body',el).addEventListener('click',e=>{
      const wr=e.target.closest('#cb-wa-re');if(wr)return waReintentarTodos(wr);
      const r=e.target.closest('[data-receipt]');if(r)return openReceipt(r.dataset.receipt);
      const k=e.target.closest('[data-cobrar]');if(k)return openCobro(k.dataset.cobrar);
      const o=e.target.closest('[data-open-client]');if(o)return openClient(o.dataset.openClient);
      const sb=e.target.closest('[data-susp]');if(sb)return suspenderCliente(sb.dataset.susp);
      const rb=e.target.closest('[data-recon]');if(rb)return setSuspension([S.clientes.get(rb.dataset.recon)].filter(Boolean),false);
      const pb=e.target.closest('[data-prom]');if(pb)return openPromesa(pb.dataset.prom);
      const bk=e.target.closest('[data-bulk]');if(bk)return bulkCortes(bk.dataset.bulk);
      const da=e.target.closest('[data-cobrar-da]');if(da)return openCobro(da.dataset.cobrarDa,'deuda_anterior');
      const ci=e.target.closest('[data-cobrar-inst]');if(ci)return openCobro(ci.dataset.cobrarInst,'instalacion');
    });
    this.draw(true);
  },
  update(){this.draw(false);},
  draw(full){
    const body=$('#cb-body');if(!body)return;
    if(!S.loaded.pagos&&(can('cobrar')||can('caja'))){body.innerHTML='<div class="notice">Cargando los cobros del servidor… Sin conexión no se pueden ver ni cargar cobros.</div>';return;}
    if(S.errors.pagos&&(can('cobrar')||can('caja'))){body.innerHTML='<div class="notice bad">No tenés permiso para ver los pagos. Pedile al dueño permiso de edición sobre este archivo.</div>';return;}
    if(CB.sub==='cobrar'){
      if(full||!$('#cb-pick')){
        body.innerHTML=`<div class="card"><h2>¿A quién le cobrás?</h2><div id="cb-pick"></div></div><div class="card"><div class="head-row"><h3>Cobrado hoy</h3><b id="cb-hoy" class="tnum"></b></div><div class="list" id="cb-hoylist"></div></div>`;
        const pk=mountClientPicker($('#cb-pick',body),{filter:c=>c.estado!=='baja',onPick:c=>openCobro(c.id)});pk.focus();
      }
      const ps=paymentsOn(todayStr()),tot=ps.filter(p=>!p.anulado).reduce((s,p)=>s+(Number(p.monto)||0),0);
      $('#cb-hoy',body).textContent=fmtMoney(tot);
      const seen=new Set(),rows=ps.filter(p=>seen.has(p.recibo)?false:(seen.add(p.recibo),true));
      $('#cb-hoylist',body).innerHTML=rows.length?rows.slice(0,6).map(r=>paymentRow(r,true)).join(''):'<div class="hint">Todavía no hay cobros hoy.</div>';
    }else if(CB.sub==='caja'){
      if(full||!$('#cb-fecha-caja')){
        body.innerHTML=`<div class="card"><div class="head-row"><h2>Caja</h2><input id="cb-fecha-caja" type="date" style="width:auto" value="${esc(CB.fecha)}" aria-label="Fecha de la caja"></div><div id="cb-caja"></div></div>`;
        $('#cb-fecha-caja',body).addEventListener('change',e=>{CB.fecha=e.target.value||todayStr();this.draw(false);});
      }
      const ps=paymentsOn(CB.fecha),ok=ps.filter(p=>!p.anulado),tot=ok.reduce((s,p)=>s+(Number(p.monto)||0),0);
      const byM={};ok.forEach(p=>{byM[p.metodo]=(byM[p.metodo]||0)+(Number(p.monto)||0);});
      const recs=new Set(ok.map(p=>p.recibo)).size;
      $('#cb-caja',body).innerHTML=`<div class="kpis"><div class="kpi"><span class="n">${fmtMoney(tot)}</span><span class="l">Total cobrado · ${recs} ${recs===1?'recibo':'recibos'}</span></div>
        ${Object.entries(METODOS).filter(([k])=>byM[k]).map(([k,v])=>`<div class="kpi"><span class="n">${fmtMoney(byM[k])}</span><span class="l">${v}</span></div>`).join('')}${(()=>{const eh=egresosHoy(CB.fecha).filter(e=>!e.anulado),te=eh.reduce((x,e)=>x+Number(e.m),0);return te?`<div class="kpi"><span class="n">${fmtMoney(te)}</span><span class="l">Egresos de efectivo del día</span></div><div class="kpi"><span class="n">${fmtMoney((byM.efectivo||0)-te)}</span><span class="l">Efectivo que debería quedar</span></div>`:'';})()}</div>
        ${cajaWaAviso(ok)}
        ${cajaPorCobrador(ok)}
        <div class="list" style="margin-top:12px">${ps.length?ps.map(paymentRow).join(''):'<div class="empty"><b>Sin movimientos</b><span>No hay cobros registrados en esta fecha.</span></div>'}</div>`;
    }else if(CB.sub==='egresos'){
      egresosDraw(body,full);
    }else if(CB.sub==='cortes'){
      drawCortes(body);
    }else if(CB.sub==='inst'){
      if(full||!$('#cb-iq')){
        body.innerHTML=`<p class="muted small">Instalaciones que todavía no se cobraron del todo: las que se cerraron «sin cobrar» y las cobradas en parte. Va aparte de las mensualidades: no genera cortes ni figura como moroso.</p>
          <div class="toolbar"><div class="line"><input id="cb-iq" class="search" type="search" placeholder="Buscar por nombre, teléfono o domicilio" value="${esc(CB.iq||'')}"></div></div><div id="cb-itot" class="hint"></div><div class="list" id="cb-ilist"></div>`;
        $('#cb-iq',body).addEventListener('input',e=>{CB.iq=e.target.value;this.draw(false);});
      }
      const rows=searchClients(CB.iq||'',c=>instDeuda(c)>0).sort((a,b)=>instDeuda(b)-instDeuda(a)||norm(a.nombre).localeCompare(norm(b.nombre)));
      const todos=[...S.clientes.values()].filter(c=>instDeuda(c)>0),tot=todos.reduce((s,c)=>s+instDeuda(c),0);
      $('#cb-itot',body).textContent=todos.length?`${todos.length} ${todos.length===1?'cliente':'clientes'} · ${fmtMoney(tot)} por cobrar`:'Todas las instalaciones están cobradas.';
      $('#cb-ilist',body).innerHTML=rows.length?rows.slice(0,80).map(c=>{
        const d=instDeuda(c),o=S.instSC.get(c.id),par=instSaldo(c)>0,mot=o?(SIN_COBRO[o.sinCobro]||o.sinCobro||'').replace(/^El cliente va a /,'Va a '):'';
        return `<div class="item" style="cursor:default"><div><div class="t">${esc(c.nombre)}${c.codigo?` <span class="muted mono small">#${esc(c.codigo)}</span>`:''}</div><div class="s">${can('telefono')?esc(c.tel||'Sin teléfono')+' · ':''}${esc(c.dir||'')}</div>${par?'<div class="s small">Cobrada en parte</div>':o?`<div class="s small">${esc(mot)}${o.cierre?' · instalada el '+esc(dmy(o.cierre)):''}${o.sinCobroNota?' · '+esc(o.sinCobroNota):''}</div>`:''}</div>
        <div class="side"><b class="tnum">${fmtMoney(d)}</b></div>
        <div class="tags">${can('cobrar')?`<button class="btn small primary" type="button" data-cobrar-inst="${esc(c.id)}">Cobrar</button>`:''}<button class="btn small ghost" type="button" data-open-client="${esc(c.id)}">Ficha</button></div></div></div>`;}).join('')+(rows.length>80?'<div class="hint">Se muestran los primeros 80. Usá el buscador para ver el resto.</div>':''):'<div class="hint">No hay instalaciones por cobrar'+(CB.iq?' con esa búsqueda':'')+'.</div>';
    }else if(CB.sub==='dant'){
      if(full||!$('#cb-dq')){
        body.innerHTML=`<p class="muted small">Lo que cada cliente debía antes de empezar a cobrar de cero. Va aparte de las mensualidades: no genera cortes ni figura como moroso.</p>
          <div class="toolbar"><div class="line"><input id="cb-dq" class="search" type="search" placeholder="Buscar por nombre, teléfono o domicilio" value="${esc(CB.dq||'')}"></div></div><div id="cb-dtot" class="hint"></div><div class="list" id="cb-dlist"></div>`;
        $('#cb-dq',body).addEventListener('input',e=>{CB.dq=e.target.value;this.draw(false);});
      }
      const rows=searchClients(CB.dq||'',c=>deudaAntRest(c)>0).sort((a,b)=>deudaAntRest(b)-deudaAntRest(a)||norm(a.nombre).localeCompare(norm(b.nombre)));
      const all=[...S.clientes.values()].filter(c=>c.deudaAnt&&Number(c.deudaAnt.m)>0);
      const orig=all.reduce((s,c)=>s+Number(c.deudaAnt.m),0),rest=all.reduce((s,c)=>s+deudaAntRest(c),0);
      $('#cb-dtot',body).textContent=all.length?`${all.filter(c=>deudaAntRest(c)>0).length} con deuda · ${fmtMoney(rest)} por cobrar${orig>rest?` (se cobraron ${fmtMoney(orig-rest)} de ${fmtMoney(orig)})`:''}`:'Nadie tiene deuda anterior cargada. Para dejar a todos en cero usá Ajustes, «Empezar a cobrar de cero».';
      $('#cb-dlist',body).innerHTML=rows.length?rows.slice(0,80).map(c=>{const r=deudaAntRest(c);return `<div class="item" style="cursor:default"><div><div class="t">${esc(c.nombre)}${c.codigo?` <span class="muted mono small">#${esc(c.codigo)}</span>`:''}</div><div class="s">${can('telefono')?esc(c.tel||'Sin teléfono')+' · ':''}${esc(c.dir||'')}</div>${c.deudaAnt.det?`<div class="s small">${esc(c.deudaAnt.det)}</div>`:''}</div>
        <div class="side"><b class="tnum">${fmtMoney(r)}</b>${r<Number(c.deudaAnt.m)?`<span class="chip">Pagó ${fmtMoney(Number(c.deudaAnt.m)-r)}</span>`:''}</div>
        <div class="tags">${can('cobrar')?`<button class="btn small primary" type="button" data-cobrar-da="${esc(c.id)}">Cobrar</button>`:''}${c.tel&&can('telefono')?`<a class="btn small" target="_blank" rel="noopener" href="${waChat(c.tel,deudaAntMsg(c,r))}">Recordar por WhatsApp</a>`:''}<button class="btn small ghost" type="button" data-open-client="${esc(c.id)}">Ficha</button></div></div>`;}).join('')+(rows.length>80?`<div class="hint">Se muestran los primeros 80. Usá el buscador para ver el resto.</div>`:''):'<div class="empty"><b>Sin deuda anterior</b><span>Ningún cliente tiene deuda anterior pendiente.</span></div>';
    }else{
      if(full||!$('#cb-mq')){
        body.innerHTML=`<div class="toolbar"><div class="line"><input id="cb-mq" class="search" type="search" placeholder="Buscar moroso por nombre, teléfono o domicilio" value="${esc(CB.mq)}"></div>
          <div class="seg" id="cb-min">${[[1,'1 mes o más'],[2,'2 meses o más'],[3,'3 meses o más']].map(([k,l])=>`<button type="button" data-m="${k}" aria-pressed="${CB.min===k}">${l}</button>`).join('')}</div></div><div id="cb-mtot" class="hint"></div><div class="list" id="cb-mlist"></div>`;
        $('#cb-mq',body).addEventListener('input',e=>{CB.mq=e.target.value;this.draw(false);});
        $('#cb-min',body).addEventListener('click',e=>{const x=e.target.closest('[data-m]');if(!x)return;CB.min=Number(x.dataset.m);$$('#cb-min button',body).forEach(y=>y.setAttribute('aria-pressed',String(y===x)));this.draw(false);});
      }
      const rows=searchClients(CB.mq,c=>billing(c).vencidos>=CB.min).sort((a,b)=>billing(b).vencidos-billing(a).vencidos||billing(b).deuda-billing(a).deuda);
      const tot=rows.reduce((s,c)=>s+billing(c).deuda,0);
      $('#cb-mtot',body).textContent=`${rows.length} ${rows.length===1?'cliente':'clientes'} · ${fmtMoney(tot)} vencido`;
      $('#cb-mlist',body).innerHTML=rows.length?rows.slice(0,80).map(c=>{const b=billing(c);return `<div class="item" style="cursor:default"><div><div class="t">${esc(c.nombre)}${c.codigo?` <span class="muted mono small">#${esc(c.codigo)}</span>`:''}</div><div class="s">${can('telefono')?esc(c.tel||'Sin teléfono')+' · ':''}${esc(c.dir||'')}</div></div>
        <div class="side"><b class="tnum">${fmtMoney(b.deuda)}</b><span class="chip bad">${b.vencidos} ${b.vencidos===1?'mes':'meses'}</span></div>
        <div class="tags">${can('cobrar')?`<button class="btn small primary" type="button" data-cobrar="${esc(c.id)}">Cobrar</button>`:''}${c.tel&&can('telefono')?`<a class="btn small" target="_blank" rel="noopener" href="${waChat(c.tel,morosoMsg(c,b,c.estado==='suspendido'))}">Recordar por WhatsApp</a>`:''}<button class="btn small ghost" type="button" data-open-client="${esc(c.id)}">Ficha</button>${c.estado==='suspendido'?'<span class="chip bad">Suspendido</span>':''}</div></div>`;}).join('')+(rows.length>80?`<div class="hint">Se muestran los primeros 80 de ${rows.length}. Usá el buscador para ver otros.</div>`:''):'<div class="empty"><b>Nadie con deuda vencida</b><span>Los clientes activos están al día con los meses que vencieron.</span></div>';
    }
  }
};
