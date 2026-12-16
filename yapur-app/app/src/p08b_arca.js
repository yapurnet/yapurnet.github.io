/* Factura electrónica de ARCA. Los recibos siguen igual: la factura es un paso aparte que se pide desde el recibo, solo cuando hace falta.
   Ajustes (administrador): pedido de certificado, punto de venta y prueba de conexión. Recibo: «Emitir factura ARCA», ver / imprimir / enviar y nota de crédito. */
const FE_LETRA={1:'A',6:'B',3:'A',8:'B'},FE_COD={1:'001',6:'006',3:'003',8:'008'},FE_NOMBRE={1:'FACTURA',6:'FACTURA',3:'NOTA DE CRÉDITO',8:'NOTA DE CRÉDITO'};
const FE_COND={1:'Responsable Inscripto',4:'IVA Sujeto Exento',5:'Consumidor Final',6:'Responsable Monotributo',7:'Sujeto No Categorizado'};
const feNro=f=>String(f.pv).padStart(5,'0')+'-'+String(f.nro).padStart(8,'0');
const feVto=v=>/^\d{8}$/.test(v||'')?v.slice(6)+'/'+v.slice(4,6)+'/'+v.slice(0,4):v||'';
const feFecha=v=>/^\d{4}-\d{2}-\d{2}$/.test(v||'')?dmy(v):v||'';
const fePesos=n=>fmtMoney(Number(n)||0);

/* ----- Ajustes ----- */
function arcaAjustesCard(){
  return `<div class="card" id="arca-card"><h2>Factura electrónica ARCA</h2>
    <p class="muted small">Los recibos siguen como siempre. Si un cliente necesita factura, se pide desde su recibo con «Emitir factura ARCA». Sale a nombre de la razón social de Ajustes → Recibo, como Responsable Inscripto.</p>
    <div id="arca-st" class="hint">Mirando el estado…</div></div>`;
}
async function arcaAjustesMount(el){
  const root=$('#arca-st',el);if(!root)return;
  let a;try{a=await NET.api('GET','/api/arca');}catch(err){root.textContent=err.network?'No se pudo conectar con el servidor.':err.message;return;}
  const em=a.emisor||{};
  const falta=!em.cuit||em.cuit.length!==11;
  root.className='';
  root.innerHTML=`
    <div class="kv-lite"><div><b>Emisor:</b> ${esc(em.razon||'sin razón social')} · CUIT ${esc(em.cuit||'sin cargar')}</div>
    ${falta?'<div class="notice warn" style="margin-top:8px">Falta el CUIT. Cargalo en Ajustes → Recibo (son 11 números) y volvé acá.</div>':''}
    ${a.mock?'<div class="notice info" style="margin-top:8px">Este servidor está conectado a un ARCA de prueba simulado.</div>':''}</div>
    <h3 style="margin-top:14px">1. Certificado</h3>
    <div class="hint">${a.tieneCert?`Certificado cargado, vence el ${esc(dmy(a.certHasta||''))}. Faltando un mes conviene pedir otro.`:a.tieneClave?'Pedido de certificado listo: llevalo a ARCA (pasos abajo) y pegá acá el certificado que te devuelven.':'Todavía no hay certificado.'}</div>
    <div class="actions start"><button class="btn${a.tieneClave?'':' primary'}" type="button" id="arca-gen" ${falta?'disabled':''}>${a.tieneClave?'Generar un pedido nuevo':'Generar el pedido de certificado'}</button></div>
    <div id="arca-csr" ${a.tieneClave&&!a.tieneCert&&a.csr?'':'hidden'}>
      <div class="field"><label for="arca-csr-t">Pedido de certificado (CSR)</label><textarea id="arca-csr-t" rows="5" readonly class="mono small">${esc(a.csr||'')}</textarea></div>
      <div class="actions start"><button class="btn small" type="button" id="arca-csr-c">Copiar</button><button class="btn small" type="button" id="arca-csr-d">Descargar archivo .csr</button></div>
      <ol class="small" style="margin:10px 0 0 18px;line-height:1.5">
        <li>Entrá a ARCA con tu CUIT y tu clave fiscal, como siempre (esto lo hacés vos).</li>
        <li>Abrí el servicio <b>«Administración de Certificados Digitales»</b> (en el ambiente de pruebas se llama «WSASS – Autoservicio de Acceso a WSHomologación»). Agregá un alias, pegá el pedido de arriba y descargá el certificado (.crt).</li>
        <li>En <b>«Administrador de Relaciones de Clave Fiscal»</b> autorizá ese alias para el servicio <b>«Facturación Electrónica» (wsfe)</b>.</li>
        <li>En <b>«Administración de puntos de venta y domicilios»</b> creá un punto de venta del tipo <b>«RECE para aplicativo y web services»</b> y anotá su número.</li>
        <li>Abrí el certificado con el Bloc de notas, copiá todo el texto y pegalo acá abajo.</li></ol></div>
    <div id="arca-cert-box" ${a.tieneClave?'':'hidden'}>
      <div class="field"><label for="arca-cert">Certificado que devolvió ARCA</label><textarea id="arca-cert" rows="5" class="mono small" placeholder="-----BEGIN CERTIFICATE-----"></textarea></div>
      <div class="actions start"><button class="btn primary" type="button" id="arca-cert-g">Guardar certificado</button></div></div>
    <h3 style="margin-top:14px">2. Punto de venta y ambiente</h3>
    <div class="grid2">${F('Punto de venta (número)','arca-pv',`<input id="arca-pv" type="number" inputmode="numeric" min="1" max="99999" value="${esc(a.pv||'')}">`)}
      ${F('Ambiente','arca-amb',`<select id="arca-amb"><option value="homo"${a.amb!=='prod'?' selected':''}>Pruebas (facturas sin validez)</option><option value="prod"${a.amb==='prod'?' selected':''}>Producción (facturas reales)</option></select>`)}</div>
    ${F('Punto de venta de la otra actividad (opcional)','arca-pv2',`<input id="arca-pv2" type="number" inputmode="numeric" min="1" max="99999" value="${esc(a.pv2||'')}">`,'Mismo CUIT y razón social, otro punto de venta de ARCA. Esas ventas no aparecen en ningún informe de internet.')}
    <div class="actions start"><button class="btn" type="button" id="arca-pv-g">Guardar</button><button class="btn" type="button" id="arca-probar" ${a.tieneCert?'':'disabled'}>Probar conexión con ARCA</button></div>
    <div id="arca-res" class="hint" aria-live="polite"></div>
    ${a.pv2?'<div class="actions start" style="margin-top:12px"><button class="btn primary" type="button" id="ventas-abrir">Ventas de otra actividad</button></div>':''}
    <div class="small muted" style="margin-top:10px">${a.listo?(a.amb==='prod'?'<b>Listo para facturar de verdad.</b>':'<b>Listo para probar.</b> Cuando todo salga bien, probá con el ambiente «Producción» (y su propio certificado y punto de venta, que se piden aparte en ARCA).'):'Todavía falta completar los pasos de arriba.'} El certificado y la clave quedan guardados solo en el servidor y no se copian al servidor de respaldo.</div>`;
  const res=$('#arca-res',el),aviso=(t,mal)=>{res.className=mal?'notice bad':'notice ok';res.textContent=t;};
  const rec=()=>arcaAjustesMount(el);
  const gen=$('#arca-gen',el);
  if(gen)gen.addEventListener('click',async()=>{
    if(a.tieneClave&&!await askConfirm('Si generás un pedido nuevo, el certificado actual deja de servir y tenés que pedir otro en ARCA. ¿Seguimos?','Generar uno nuevo'))return;
    gen.disabled=true;
    try{await NET.api('POST','/api/arca/clave',{reemplazar:!!a.tieneClave});toast('Pedido de certificado creado');rec();}
    catch(err){gen.disabled=false;toast(err.network?'No se pudo conectar con el servidor':err.message,'bad');}
  });
  const cc=$('#arca-csr-c',el);if(cc)cc.addEventListener('click',()=>copyText(a.csr,'Pedido de certificado'));
  const cd=$('#arca-csr-d',el);if(cd)cd.addEventListener('click',()=>{const u=URL.createObjectURL(new Blob([a.csr],{type:'application/x-pem-file'})),l=document.createElement('a');l.href=u;l.download='yapur-pedido.csr';document.body.appendChild(l);l.click();l.remove();setTimeout(()=>URL.revokeObjectURL(u),20000);});
  const cg=$('#arca-cert-g',el);
  if(cg)cg.addEventListener('click',async()=>{
    cg.disabled=true;
    try{await NET.api('POST','/api/arca/certificado',{pem:$('#arca-cert',el).value});toast('Certificado guardado');rec();}
    catch(err){cg.disabled=false;aviso(err.network?'No se pudo conectar con el servidor.':err.message,true);}
  });
  $('#arca-pv-g',el).addEventListener('click',async()=>{
    try{await NET.api('PUT','/api/arca',{pv:$('#arca-pv',el).value?Number($('#arca-pv',el).value):null,amb:$('#arca-amb',el).value,pv2:$('#arca-pv2',el).value?Number($('#arca-pv2',el).value):null});toast('Guardado');rec();}
    catch(err){aviso(err.network?'No se pudo conectar con el servidor.':err.message,true);}
  });
  const vb=$('#ventas-abrir',el);if(vb)vb.addEventListener('click',ventasAbrir);
  const pb=$('#arca-probar',el);
  if(pb)pb.addEventListener('click',async()=>{
    pb.disabled=true;res.className='hint';res.textContent='Conectando con ARCA…';
    try{
      const r=await NET.api('POST','/api/arca/probar',{});
      const pts=(r.puntos||[]).map(p=>p.nro+(p.bloqueado?' (bloqueado)':'')).join(', ');
      const ok=!r.pvError&&!r.puntosError;
      aviso('Conexión con ARCA ('+(r.ambiente==='prod'?'producción':'pruebas')+') correcta. '+(pts?'Puntos de venta que ARCA ve: '+pts+'. ':(r.puntosError?'No pude leer los puntos de venta: '+r.puntosError+'. ':'ARCA no informó puntos de venta. '))+(r.pvError?'Problema con el punto de venta cargado: '+r.pvError:(r.ultimaB!=null?'Última factura B: '+r.ultimaB+' · última A: '+r.ultimaA+'.':''))+(r.pv2Error?' Problema con el punto de venta de la otra actividad: '+r.pv2Error:(r.pv2Ultima!=null?' Otra actividad: última factura B '+r.pv2Ultima+'.':'')),!ok);
    }catch(err){aviso(err.network?'No se pudo conectar con el servidor.':err.message,true);}
    pb.disabled=false;
  });
}

/* ----- Factura para imprimir / PDF ----- */
const FE_CSS='.fe{background:#fff;color:#111;border:1.5px solid #222;font:12.5px/1.4 Arial,Helvetica,sans-serif;max-width:760px;margin:0 auto 14px;page-break-after:always;break-after:page}.fe:last-child{page-break-after:auto;break-after:auto}.fe *{box-sizing:border-box}.fe .cp{text-align:center;font-weight:700;font-size:17px;padding:5px;border-bottom:1.5px solid #222}.fe .h{display:grid;grid-template-columns:1fr 70px 1fr;border-bottom:1.5px solid #222}.fe .h>div{padding:10px 14px}.fe .l{text-align:center;border:0;padding:0!important;display:flex;flex-direction:column;align-items:center}.fe .l .bx{border:1.5px solid #222;border-top:0;width:60px;padding:3px 0 4px;background:#fff;margin-top:-1px}.fe .l b{font-size:32px;line-height:1;display:block}.fe .l span{font-size:9.5px;font-weight:700}.fe .l .vl{flex:1;width:0;border-left:1.5px solid #222}.fe .h .iz .t2{text-align:center;margin:8px 0 22px}.fe .h .dr .t3{font-size:23px;font-weight:700;margin-bottom:6px}.fe .per{border-radius:0;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:7px 14px;border-bottom:1.5px solid #222}.fe .b{padding:8px 14px;border-bottom:1.5px solid #222}.fe .b div{margin:2px 0}.fe table{width:100%;border-collapse:collapse}.fe thead th{text-transform:none;letter-spacing:0;color:#111;font-weight:700;background:#d9d9d9;border:1px solid #222;border-left:0;border-right:0;padding:5px 6px;font-size:11.5px;text-align:center}.fe td{padding:4px 6px;font-size:12px;vertical-align:top}.fe .r{text-align:right}.fe .det{min-height:200px}.fe .tot{border-top:1.5px solid #222;border-bottom:1.5px solid #222;padding:10px 14px;display:grid;grid-template-columns:1fr auto auto;gap:3px 14px;align-items:baseline;min-height:120px}.fe .tot .lb{grid-column:2;text-align:right;font-weight:700}.fe .tot .vl{text-align:right;font-weight:700;min-width:90px}.fe .tf{border-bottom:1.5px solid #222;padding:6px 14px}.fe .pie{display:flex;gap:14px;align-items:center;padding:10px 14px}.fe .pie svg{flex:none}.fe .pie .cae{margin-left:auto;text-align:right}.fe .arca{font-weight:800;font-size:22px;letter-spacing:1px;line-height:1}.fe .arca small{display:block;font-size:6.5px;font-weight:400;letter-spacing:0}.fe .t2{font-size:15px;font-weight:700}.fe .small{font-size:10.5px}.fe .prueba{background:#fde8e8;color:#8a1111;text-align:center;font-weight:700;padding:6px}';
function facturaCopia(fe,ps,copia){
  const R=S.ajustes.recibo||{},esNc=!!fe.esNc,A=FE_LETRA[fe.tipo]==='A';
  const act=ps.filter(p=>!p.anulado);
  const items=esNc?[[`Anulación de la factura ${feNro(fe.orig)}`,fe.total]]:fe.det?[[fe.det,fe.total]]:act.map(p=>[p.concepto==='mensualidad'?'ABONO MENSUAL DE INTERNET':(CONCEPTOS[p.concepto]||p.concepto||'Servicio').toUpperCase()+(p.nota?': '+p.nota:''),Number(p.monto)||0]);
  const qr=QR.svg('https://www.arca.gob.ar/fe/qr/?p='+btoa(JSON.stringify({ver:1,fecha:fe.fecha,cuit:Number(fe.cuit),ptoVta:fe.pv,tipoCmp:fe.tipo,nroCmp:fe.nro,importe:fe.total,moneda:'PES',ctz:1,tipoDocRec:fe.docTipo,nroDocRec:Number(fe.docNro),tipoCodAut:'E',codAut:Number(fe.cae)})),110);
  const doc=fe.docTipo===80?'CUIT':fe.docTipo===96?'DNI':'Doc.';
  const f=feFecha(fe.fecha),desde=feFecha(fe.desde||fe.fecha),hasta=feFecha(fe.hasta||fe.fecha),vp=feFecha(fe.vp||fe.fecha);
  const m2=n=>esc(fePesos(n).replace(/^\$\s?/,''));
  const fila=([d,m])=>{const u=A?Math.round(m/1.21*100)/100:m;return `<tr><td></td><td>${esc(d)}</td><td class="r">1,00</td><td>unidades</td><td class="r">${m2(u)}</td><td class="r">0,00</td><td class="r">0,00</td>${A?'<td class="r">21%</td>':''}<td class="r">${m2(u)}</td></tr>`;};
  return `<div class="fe">${fe.amb!=='prod'?'<div class="prueba">COMPROBANTE DE PRUEBA · SIN VALIDEZ FISCAL</div>':''}
    <div class="cp">${copia}</div>
    <div class="h"><div class="iz"><div class="t2">${esc(R.razon||'')}</div><div><b>Razón Social:</b> ${esc(R.razon||'')}</div><div style="margin-top:8px"><b>Domicilio Comercial:</b> ${esc(R.dom||'')}</div><div style="margin-top:6px"><b>Condición frente al IVA: IVA Responsable Inscripto</b></div></div>
      <div class="l"><div class="bx"><b>${FE_LETRA[fe.tipo]}</b><span>COD. ${FE_COD[fe.tipo]}</span></div><div class="vl"></div></div>
      <div class="dr"><div class="t3">${FE_NOMBRE[fe.tipo]}</div><div><b>Punto de Venta: ${String(fe.pv).padStart(5,'0')} &nbsp; Comp. Nro: ${String(fe.nro).padStart(8,'0')}</b></div><div><b>Fecha de Emisión: ${esc(f)}</b></div><div style="margin-top:8px"><b>CUIT:</b> ${esc(fe.cuit)}</div>${R.iibb?`<div><b>Ingresos Brutos:</b> ${esc(R.iibb)}</div>`:''}${R.inicio?`<div><b>Fecha de Inicio de Actividades:</b> ${esc(R.inicio)}</div>`:''}</div></div>
    ${fe.conc===1?'':`<div class="per"><span><b>Período Facturado Desde:</b> ${esc(desde)} &nbsp; <b>Hasta:</b> ${esc(hasta)}</span><span><b>Fecha de Vto. para el pago:</b> ${esc(vp)}</span></div>`}
    <div class="b"><div><b>${doc}:</b> ${fe.docTipo===99?'—':esc(fe.docNro)} &nbsp;&nbsp; <b>Apellido y Nombre / Razón Social:</b> ${esc(fe.nombre)}</div><div><b>Condición frente al IVA:</b> ${esc(FE_COND[fe.condIva]||'')}${fe.dom?` &nbsp;&nbsp; <b>Domicilio:</b> ${esc(fe.dom)}`:''}</div><div><b>Condición de venta:</b> ${fe.cv?esc(fe.cv)+(fe.pago&&fe.pago.tarj?' · '+esc(fe.pago.tarj)+(fe.pago.u4?' ****'+esc(fe.pago.u4):''):''):act.length&&act.every(p=>p.metodo==='efectivo')?'Contado':'Otros medios de pago electrónico'}</div></div>
    <div class="det"><table><thead><tr><th>Código</th><th style="text-align:left">Producto / Servicio</th><th>Cantidad</th><th>U. Medida</th><th>Precio Unit.</th><th>% Bonif</th><th>Imp. Bonif.</th>${A?'<th>% IVA</th>':''}<th>Subtotal</th></tr></thead><tbody>${items.map(fila).join('')}</tbody></table></div>
    <div class="tot">${A?`<span></span><span class="lb">Importe Neto Gravado: $</span><span class="vl">${m2(fe.neto)}</span><span></span><span class="lb">IVA 21%: $</span><span class="vl">${m2(fe.iva)}</span>`:`<span></span><span class="lb">Subtotal: $</span><span class="vl">${m2(fe.total)}</span>`}<span></span><span class="lb">Importe Otros Tributos: $</span><span class="vl">0,00</span><span></span><span class="lb">Importe Total: $</span><span class="vl">${m2(fe.total)}</span></div>
    ${A?'':`<div class="tf"><b><i>Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)</i></b><div style="margin-top:3px"><b>IVA Contenido: $ ${m2(fe.iva)}</b></div></div>`}
    <div class="pie">${qr}<div><div class="arca">ARCA<small>AGENCIA DE RECAUDACIÓN Y CONTROL ADUANERO</small></div><div style="margin-top:8px"><b><i>Comprobante Autorizado</i></b></div><div class="small"><b><i>Esta Agencia no se responsabiliza por los datos ingresados en el detalle de la operación</i></b></div></div><div class="cae"><div><b>Pág. 1/1</b></div><div style="margin-top:8px"><b>CAE N°:</b> ${esc(fe.cae)}</div><div><b>Fecha de Vto. de CAE:</b> ${esc(feVto(fe.vto))}</div></div></div></div>`;
}
function facturaHTML(fe,ps,todas){
  return `<style>${FE_CSS}</style>`+(todas?['ORIGINAL','DUPLICADO'].map(c=>facturaCopia(fe,ps,c)).join(''):facturaCopia(fe,ps,'ORIGINAL'));
}
function imprimirHTML(html,titulo){
  const b=window.YapurApp;
  if(b){
    if(typeof b.printHtml!=='function')return toast('Para imprimir desde el celular instalá la última versión de la app.','bad');
    let r='';try{r=String(b.printHtml(html,titulo)||'');}catch(_){r='No se pudo abrir la impresión.';}
    if(r!=='ok')toast(r||'No se pudo abrir la impresión.','bad');
    return;
  }
  try{
    const f=document.createElement('iframe');f.style.cssText='position:fixed;right:0;bottom:0;width:0;height:0;border:0';document.body.appendChild(f);
    const w=f.contentWindow,doc=w.document;doc.open();doc.write('<!doctype html><meta charset="utf-8"><title>'+esc(titulo)+'</title><style>@page{size:A4 portrait;margin:10mm}html,body{margin:0;background:#fff}</style>'+html);doc.close();
    setTimeout(()=>{try{w.focus();w.print();}catch(_){toast('Este navegador no puede imprimir.','bad');}setTimeout(()=>f.remove(),2000);},150);
  }catch(_){toast('Este navegador no puede imprimir.','bad');}
}
/* la factura como imagen PNG (para mandarla por WhatsApp): se dibuja el mismo HTML que se imprime, con su QR, sin pedir nada a internet.
   Devuelve una promesa del canvas. */
function facturaCanvas(fe,ps){
  return new Promise((ok,mal)=>{
    const W=780,K=2,host=document.createElement('div');
    host.style.cssText='position:fixed;left:-10000px;top:0;width:'+W+'px;padding:10px;box-sizing:border-box;background:#fff';
    host.innerHTML=facturaHTML(fe,ps);
    document.body.appendChild(host);
    try{
      const H=Math.ceil(host.getBoundingClientRect().height);
      host.style.cssText='width:'+W+'px;padding:10px;box-sizing:border-box;background:#fff';   /* sin la posición de afuera de pantalla, para que se dibuje */
      const xml=new XMLSerializer().serializeToString(host);
      host.remove();
      const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+W+'" height="'+H+'"><foreignObject x="0" y="0" width="'+W+'" height="'+H+'">'+xml+'</foreignObject></svg>';
      const img=new Image();
      img.onload=()=>{try{const cv=document.createElement('canvas');cv.width=W*K;cv.height=H*K;const x=cv.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,cv.width,cv.height);x.scale(K,K);x.drawImage(img,0,0,W,H);ok(cv);}catch(e){mal(e);}};
      img.onerror=()=>mal(new Error('no se pudo dibujar la factura'));
      img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
    }catch(e){host.remove();mal(e);}
  });
}
function openFactura(recibo,verNc){
  const ps=paymentsOfReceipt(recibo),p0=ps.find(x=>x.fe&&x.fe.cae);if(!p0)return toast('Este recibo no tiene factura','bad');
  const f0=p0.fe,fe=verNc&&f0.nc?Object.assign({},f0.nc,{esNc:true,orig:f0}):f0;
  const R=S.ajustes.recibo||{},c=S.clientes.get(ps[0].c),tel=c&&c.tel;
  const cab=`${R.leyenda||R.razon||'YAPUR'} · ${FE_NOMBRE[fe.tipo]} ${FE_LETRA[fe.tipo]} ${feNro(fe)}`,
    corto=`${cab} por ${fePesos(fe.total)}. CAE ${fe.cae}.`,   /* lo que va por WhatsApp: sin el enlace de verificación (es larguísimo y feo en el chat; la factura ya trae su QR) */
    cap=`${cab} · ${fe.nombre?fe.nombre+' · ':''}${fePesos(fe.total)}`,
    archivo='Factura-'+(fe.esNc?'NC-':'')+FE_LETRA[fe.tipo]+'-'+feNro(fe).replace(/[^0-9-]/g,'')+'.png',
    txt=`${corto} Podés verificarla en https://www.arca.gob.ar/fe/qr/?p=${btoa(JSON.stringify({ver:1,fecha:fe.fecha,cuit:Number(fe.cuit),ptoVta:fe.pv,tipoCmp:fe.tipo,nroCmp:fe.nro,importe:fe.total,moneda:'PES',ctz:1,tipoDocRec:fe.docTipo,nroDocRec:Number(fe.docNro),tipoCodAut:'E',codAut:Number(fe.cae)}))}`;
  openModal({title:(verNc?'Nota de crédito ':'Factura ')+feNro(fe),wide:true,html:`${facturaHTML(fe,ps)}
    <div class="actions start" style="margin-top:12px"><button class="btn primary" type="button" id="fe-print">Imprimir o guardar como PDF</button>${tel?`<a class="btn" id="fe-wa" data-wa-img target="_blank" rel="noopener" href="${waUrl(tel,corto)}">Mandar por WhatsApp</a>`:''}<button class="btn" type="button" id="fe-copy">Copiar datos</button><button class="btn ghost" type="button" data-close>Cerrar</button></div>`,
    onMount(el){
      $('#fe-print',el).addEventListener('click',()=>imprimirHTML(facturaHTML(fe,ps,true),'Factura '+feNro(fe)));
      $('#fe-copy',el).addEventListener('click',()=>copyText(txt,'Datos de la factura'));
      const wa=$('#fe-wa',el);if(wa)wa.addEventListener('click',ev=>mandarImagenWA(ev,tel,wa.href,archivo,cap,()=>facturaCanvas(fe,ps)));   /* la factura como imagen, igual que el recibo */
    }});
}

/* la factura llega a la pantalla con el aviso del servidor: se espera un instante a que figure en el pago antes de abrirla */
function arcaEsperar(recibo,cond,fin){
  let n=0;const t=setInterval(()=>{
    const p=paymentsOfReceipt(recibo).find(x=>x.fe&&x.fe.cae);
    if((p&&cond(p.fe))||++n>20){clearInterval(t);fin();}
  },150);
}
/* ----- En el recibo ----- */
function arcaReciboHTML(ps){
  const p0=ps.find(x=>x.fe&&x.fe.cae),oficina=can('cobrar')||can('caja');
  if(p0){
    const f=p0.fe;
    return `<div class="card flat" id="rc-fe" style="margin-top:12px"><div><b>${FE_NOMBRE[f.tipo]} ${FE_LETRA[f.tipo]} ${esc(feNro(f))}</b> · ${esc(fePesos(f.total))}${f.amb!=='prod'?' <span class="chip warn">prueba</span>':''}${f.nc?' <span class="chip">anulada con nota de crédito</span>':''}</div>
      <div class="small muted">CAE ${esc(f.cae)} · vence ${esc(feVto(f.vto))}</div>
      <div class="actions start" style="margin-top:8px"><button class="btn small" type="button" id="fe-ver">Ver factura</button>${f.nc?'<button class="btn small" type="button" id="fe-ver-nc">Ver nota de crédito</button>':(oficina&&can('anular')?'<button class="btn small danger" type="button" id="fe-nc">Anular con nota de crédito</button>':'')}</div></div>`;
  }
  if(!S.ajustes.arcaListo||!oficina||ps.every(x=>x.anulado))return '';
  return `<div class="actions start" id="rc-fe" style="margin-top:8px"><button class="btn" type="button" id="fe-emitir">Emitir factura ARCA</button></div>`;
}
function arcaReciboMount(el,recibo){
  const ps=paymentsOfReceipt(recibo),q=s=>$(s,el);
  const ver=q('#fe-ver');if(ver)ver.addEventListener('click',()=>openFactura(recibo));
  const vnc=q('#fe-ver-nc');if(vnc)vnc.addEventListener('click',()=>openFactura(recibo,true));
  const nc=q('#fe-nc');
  if(nc)nc.addEventListener('click',async()=>{
    if(!await askConfirm('Se emite una nota de crédito en ARCA por el total de la factura, y la factura queda anulada. No se puede deshacer. ¿Seguimos?','Emitir nota de crédito'))return;
    nc.disabled=true;
    try{await NET.api('POST','/api/arca/emitir',{doc:ps[0]._doc,recibo,nc:true});toast('Nota de crédito emitida');closeModal();arcaEsperar(recibo,f=>f.nc,()=>openReceipt(recibo));}
    catch(err){nc.disabled=false;toast(err.network?'No se pudo conectar con el servidor':err.message,'bad');}
  });
  const em=q('#fe-emitir');
  if(em)em.addEventListener('click',()=>arcaPedir(recibo,ps));
}
function arcaPedir(recibo,ps){
  const c=S.clientes.get(ps[0].c),head=c&&cuentaHead?cuentaHead(c):c,cli=head||c||{},total=ps.filter(p=>!p.anulado).reduce((s,p)=>s+(Number(p.monto)||0),0);
  const dni=String(cli.dni||'').replace(/\D/g,'');
  openModal({title:'Emitir factura ARCA',html:`<p class="small muted">Se factura el recibo <b>${esc(recibo)}</b> por <b>${esc(fePesos(total))}</b> (el IVA ya está incluido en el precio). Una vez emitida no se modifica: si hay un error, se anula con una nota de crédito.</p>
    ${F('Nombre o razón social','fe-nom','<input id="fe-nom" maxlength="100" value="'+esc(cli.nombre||'')+'">')}
    ${F('DNI o CUIT del cliente','fe-doc','<input id="fe-doc" inputmode="numeric" maxlength="13" value="'+esc(dni)+'">','Si queda vacío sale a «Consumidor final». Con CUIT: a un Responsable Inscripto le sale Factura A; si elegís Consumidor final, Exento o No categorizado, sale Factura B (con el CUIL de una persona, B con su DNI).')}
    <div id="fe-cuit" hidden>${F('Condición del cliente frente al IVA','fe-iva','<select id="fe-iva"><option value="5">Consumidor final</option><option value="1">Responsable Inscripto</option><option value="6">Monotributista</option><option value="4">IVA Sujeto Exento</option><option value="7">No categorizado</option></select>')}
      <div id="fe-tipo-box">${F('Tipo de factura','fe-tipo','<select id="fe-tipo"><option value="1">Factura A (IVA discriminado)</option><option value="6">Factura B</option></select>')}</div></div>
    ${F('Domicilio del cliente (opcional)','fe-dom','<input id="fe-dom" maxlength="120" value="'+esc(cli.dir||'')+'">')}
    <div class="notice ${S.ajustes.arcaProd?'info':'warn'}" style="margin-top:8px">${S.ajustes.arcaProd?'Es una factura real: ARCA la registra.':'Ambiente de pruebas: la factura no tiene validez.'}</div>
    <div class="actions"><button class="btn primary" type="button" id="fe-go">Emitir factura</button><button class="btn ghost" type="button" data-close>Cancelar</button></div>`,
    onMount(el){
      const doc=$('#fe-doc',el),box=$('#fe-cuit',el),iva=$('#fe-iva',el),tb=$('#fe-tipo-box',el);let ivaAnt='';const tipoSel=()=>{
        /* la A para el responsable inscripto (la B la rechaza ARCA), la A o la B para el monotributista, y la B para el resto */
        const v=iva.value,ab=['1','6'].includes(v),ts=$('#fe-tipo',el);tb.hidden=!ab;
        if(!ab)ts.value='6';else if(v!==ivaAnt)ts.value='1';
        ts.options[1].disabled=v==='1';ivaAnt=v;
      };
      let ult='';
      /* con un número de 11 dígitos aparece la condición frente al IVA: para una persona (CUIL 20/23/24/27) arranca en «Consumidor final»; para una empresa, en «Responsable Inscripto» */
      const sync=()=>{const d=doc.value.replace(/\D/g,'');box.hidden=d.length!==11;if(d.length===11&&d!==ult){iva.value=['20','23','24','27'].includes(d.slice(0,2))?'5':'1';tipoSel();}ult=d;};
      doc.addEventListener('input',sync);iva.addEventListener('change',tipoSel);sync();tipoSel();
      $('#fe-go',el).addEventListener('click',async ev=>{
        const b=ev.currentTarget,dn=doc.value.replace(/\D/g,'');
        if(dn&&dn.length!==11&&(dn.length<7||dn.length>8))return toast('El DNI tiene 7 u 8 números y el CUIT 11.','bad');
        b.disabled=true;
        try{
          const r=await NET.api('POST','/api/arca/emitir',{doc:ps[0]._doc,recibo,nombre:$('#fe-nom',el).value,docNro:dn,condIva:Number($('#fe-iva',el).value),tipo:Number($('#fe-tipo',el).value),dom:$('#fe-dom',el).value});
          toast('Factura emitida: '+FE_NOMBRE[r.fe.tipo]+' '+FE_LETRA[r.fe.tipo]+' '+feNro(r.fe));
          closeModal();
          arcaEsperar(recibo,()=>true,()=>openFactura(recibo));
        }catch(err){b.disabled=false;toast(err.network?'No se pudo conectar con el servidor':err.message,'bad');}
      });
    }});
}

/* ----- Ventas de otra actividad (factura suelta con otro punto de venta; nada de esto entra en el sistema de internet) ----- */
const VENTA_PAGO={contado:'Contado',transferencia:'Transferencia',debito:'Tarjeta de débito',credito:'Tarjeta de crédito'};
function ventaFE(v,nc){return nc?Object.assign({},v.nc,{esNc:true,orig:v.fe}):v.fe;}
function ventaVer(v,nc,onAnular){
  const fe=ventaFE(v,nc),R=S.ajustes.recibo||{};
  const cab=`${R.leyenda||R.razon||'YAPUR'} · ${FE_NOMBRE[fe.tipo]} ${FE_LETRA[fe.tipo]} ${feNro(fe)}`,txt=`${cab} por ${fePesos(fe.total)}. CAE ${fe.cae}.`,
    cap=`${cab} · ${fe.nombre?fe.nombre+' · ':''}${fePesos(fe.total)}`,
    archivo='Factura-'+(fe.esNc?'NC-':'')+FE_LETRA[fe.tipo]+'-'+feNro(fe).replace(/[^0-9-]/g,'')+'.png';
  openModal({title:(nc?'Nota de crédito ':'Factura ')+feNro(fe),wide:true,html:`${facturaHTML(fe,[])}
    <div class="actions start" style="margin-top:12px"><button class="btn primary" type="button" id="fe-print">Imprimir o guardar como PDF</button><a class="btn" id="fe-wa" data-wa-img target="_blank" rel="noopener" href="${waUrl('',txt)}">Mandar por WhatsApp</a><button class="btn" type="button" id="fe-copy">Copiar datos</button>${!nc&&!v.nc?'<button class="btn danger" type="button" id="fe-nc">Anular con nota de crédito</button>':''}<button class="btn ghost" type="button" data-close>Cerrar</button></div>`,
    onMount(el){
      $('#fe-print',el).addEventListener('click',()=>imprimirHTML(facturaHTML(fe,[],true),'Factura '+feNro(fe)));
      $('#fe-copy',el).addEventListener('click',()=>copyText(txt,'Datos de la factura'));
      /* la venta no tiene cliente cargado (no hay teléfono): se manda la factura como imagen y en WhatsApp se elige a quién */
      const wa=$('#fe-wa',el);if(wa)wa.addEventListener('click',ev=>mandarImagenWA(ev,'',wa.href,archivo,cap,()=>facturaCanvas(fe,[])));
      const b=$('#fe-nc',el);if(b)b.addEventListener('click',async()=>{
        if(!await askConfirm('Se emite una nota de crédito contra ARCA por '+fePesos(fe.total)+' y la venta queda anulada. No se puede deshacer.','Anular venta'))return;
        b.disabled=true;
        try{await NET.api('POST','/api/ventas/emitir',{nc:v.id});toast('Nota de crédito emitida');closeModal();onAnular();}
        catch(err){b.disabled=false;toast(err.network?'No se pudo conectar con el servidor':err.message,'bad');}
      });
    }});
}
function ventasCuerpo(d,recargar){
  const lista=d.ventas||[];
  return {html:`<p class="small muted">Punto de venta ${esc(String(d.pv2||'—'))}. Mismo CUIT y razón social. Estas ventas no suman a la caja, los cobros ni los informes de internet.</p>
    <div class="actions start"><button class="btn primary" type="button" id="vt-nueva">Nueva venta</button></div>
    <div class="tbl-wrap" style="margin-top:10px"><table class="tbl"><thead><tr><th>Fecha</th><th>Comprobante</th><th>Cliente</th><th>Pago</th><th class="r">Importe</th><th></th></tr></thead><tbody>${lista.length?lista.map((v,i)=>`<tr><td>${esc(dmy(v.fe.fecha))}</td><td>${FE_LETRA[v.fe.tipo]} ${esc(feNro(v.fe))}${v.nc?' <span class="chip warn">Anulada</span>':''}</td><td>${esc(v.fe.nombre)}</td><td>${esc(VENTA_PAGO[v.fe.pago&&v.fe.pago.m]||'')}</td><td class="r">${esc(fePesos(v.fe.total))}</td><td><button class="btn small" type="button" data-v="${i}">Ver</button></td></tr>`).join(''):'<tr><td colspan="6" class="muted">Todavía no hay ventas.</td></tr>'}</tbody></table></div>`,
    mount(el){
      $('#vt-nueva',el).addEventListener('click',()=>ventaNueva(recargar));
      el.querySelectorAll('[data-v]').forEach(b=>b.addEventListener('click',()=>ventaVer(lista[Number(b.dataset.v)],false,recargar)));
    }};
}
async function ventasAbrir(){
  let d;try{d=await NET.api('GET','/api/ventas');}catch(err){return toast(err.network?'No se pudo conectar con el servidor':err.message,'bad');}
  const c=ventasCuerpo(d,ventasAbrir);
  openModal({title:'Ventas de otra actividad',wide:true,html:c.html+'<div class="actions"><button class="btn ghost" type="button" data-close>Cerrar</button></div>',onMount:c.mount});
}
/* pestaña «Ventas» (usuarios con permiso, y el administrador) */
VIEWS.ventas={
  mount(el){this.el=el;el.innerHTML='<div class="head-row"><h2>Ventas</h2></div><div id="vt-cuerpo" class="muted">Cargando…</div>';this.recargar();},
  update(){},
  async recargar(){
    const el=this.el,box=el&&$('#vt-cuerpo',el);if(!box)return;
    try{const d=await NET.api('GET','/api/ventas');const c=ventasCuerpo(d,()=>VIEWS.ventas.recargar());box.className='';box.innerHTML=c.html;c.mount(box);}
    catch(err){box.textContent=err.network?'No se pudo conectar con el servidor.':err.message;}
  }
};
function ventaNueva(recargar){
  openModal({title:'Nueva venta',html:`<p class="small muted">Se emite una factura real por el punto de venta de la otra actividad. Una vez emitida no se modifica: si hay un error se anula con una nota de crédito.</p>
    ${F('Descripción','vt-det','<input id="vt-det" maxlength="100" value="VENTA">')}
    ${F('DNI o CUIT del cliente','vt-doc','<input id="vt-doc" inputmode="numeric" maxlength="13">','Si queda vacío sale a «Consumidor final». Con CUIT: a un Responsable Inscripto le sale Factura A; con Consumidor final, Exento o No categorizado sale Factura B.')}
    ${F('Nombre o razón social','vt-nom','<input id="vt-nom" maxlength="100" placeholder="Consumidor final">')}<div class="hint" id="vt-nom-h" role="status" style="margin-top:-8px">Con el DNI o el CUIT el nombre se completa solo desde ARCA. Si queda vacío sale «Consumidor final».</div>
    <div id="vt-cuit" hidden>${F('Condición del cliente frente al IVA','vt-iva','<select id="vt-iva"><option value="5">Consumidor final</option><option value="1">Responsable Inscripto</option><option value="6">Monotributista</option><option value="4">IVA Sujeto Exento</option><option value="7">No categorizado</option></select>')}
      <div id="vt-tipo-box">${F('Tipo de factura','vt-tipo','<select id="vt-tipo"><option value="1">Factura A (IVA discriminado)</option><option value="6">Factura B</option></select>')}</div></div>
    ${F('Importe (con IVA incluido)','vt-monto','<input id="vt-monto" inputmode="decimal" placeholder="0,00">')}
    ${F('Forma de pago','vt-pago',`<select id="vt-pago">${Object.keys(VENTA_PAGO).map(k=>`<option value="${k}">${VENTA_PAGO[k]}</option>`).join('')}</select>`)}
    <div id="vt-tj" hidden><div class="grid2">${F('Qué tarjeta es','vt-tarj','<input id="vt-tarj" maxlength="30" placeholder="Visa, Mastercard…">')}${F('Últimos 4 números','vt-u4','<input id="vt-u4" inputmode="numeric" maxlength="4">','Solo los últimos 4: no se guarda el número completo.')}</div></div>
    <div class="actions"><button class="btn primary" type="button" id="vt-go">Emitir factura</button><button class="btn ghost" type="button" data-close>Cancelar</button></div>`,
    onMount(el){
      const doc=$('#vt-doc',el),iva=$('#vt-iva',el),pago=$('#vt-pago',el);
      let ult='',ivaAnt='';
      const sync=()=>{const d=doc.value.replace(/\D/g,'');$('#vt-cuit',el).hidden=d.length!==11;if(d.length===11&&d!==ult)iva.value=['20','23','24','27'].includes(d.slice(0,2))?'5':'1';ult=d;const v=iva.value,ab=['1','6'].includes(v),ts=$('#vt-tipo',el);$('#vt-tipo-box',el).hidden=!ab;if(!ab)ts.value='6';else if(v!==ivaAnt)ts.value='1';ts.options[1].disabled=v==='1';ivaAnt=v;$('#vt-tj',el).hidden=!['debito','credito'].includes(pago.value);};
      [doc,iva,pago].forEach(x=>x.addEventListener('input',sync));sync();
      /* con el DNI (o CUIT/CUIL) escrito busca el nombre en el padrón de ARCA: lo completa solo si el nombre está vacío (o es uno que puso ARCA antes), y si ya hay otro lo ofrece */
      const nomIn=$('#vt-nom',el),nomH=$('#vt-nom-h',el),base=nomH.textContent;let tm=0,visto='',auto='',tk=0;
      const poner=n=>{nomIn.value=n;auto=n;};
      const mostrar=(ps,d)=>{
        nomH.className='hint';
        if(!ps.length){nomH.textContent='ARCA no tiene a nadie con ese '+(d.length===11?'CUIT/CUIL':'DNI')+'. Escribí el nombre a mano o dejalo vacío: sale «Consumidor final».';return;}
        const vacio=!nomIn.value.trim()||nomIn.value===auto;
        if(ps.length===1&&vacio){poner(ps[0].nombre);nomH.className='hint ok';nomH.textContent='✔ Nombre completado desde ARCA: '+ps[0].nombre+'. Revisalo con el cliente.';return;}
        if(ps.length===1&&norm(nomIn.value)===norm(ps[0].nombre)){nomH.className='hint ok';nomH.textContent='✔ El nombre coincide con ARCA.';return;}
        nomH.innerHTML=(ps.length===1?'ARCA dice:':'Hay '+ps.length+' personas con ese número, elegí una:')+ps.map((p,i)=>' <button type="button" class="btn small" data-pn="'+i+'">'+esc(p.nombre)+(ps.length>1?' ('+esc(p.doc)+')':'')+'</button>').join('');
        nomH.onclick=e=>{const b=e.target.closest('[data-pn]');if(!b)return;poner(ps[Number(b.dataset.pn)].nombre);nomH.className='hint ok';nomH.textContent='✔ Nombre completado desde ARCA: '+nomIn.value+'.';};
      };
      const buscar=async d=>{
        if(d===visto)return;visto=d;const mi=++tk;nomH.className='hint';nomH.onclick=null;nomH.textContent='Buscando el nombre en ARCA…';
        try{const r=await NET.api('GET','/api/padron?doc='+d,undefined,{noKick:true,timeout:30000});if(mi!==tk)return;mostrar(r.personas||[],d);}
        catch(e){if(mi!==tk)return;visto='';nomH.className='hint bad';nomH.textContent=((e&&e.message)||'No se pudo buscar el nombre en ARCA.')+' Escribí el nombre a mano o dejalo vacío: sale «Consumidor final».';}
      };
      doc.addEventListener('input',()=>{
        clearTimeout(tm);const d=docDigits(doc.value);
        if(d!==visto&&auto&&nomIn.value===auto){nomIn.value='';auto='';}   /* el nombre que puso ARCA era de otro número: no se factura a nombre de otro */
        if(!(d.length===8||d.length===7||(d.length===11&&cuitOk(doc.value)))){tk++;visto='';nomH.className='hint';nomH.onclick=null;nomH.textContent=base;return;}
        tm=setTimeout(()=>buscar(d),d.length===7?1200:300);
      });
      $('#vt-go',el).addEventListener('click',async ev=>{
        const b=ev.currentTarget,dn=doc.value.replace(/\D/g,''),monto=num($('#vt-monto',el).value);
        if(dn&&dn.length!==11&&(dn.length<7||dn.length>8))return toast('El DNI tiene 7 u 8 números y el CUIT 11.','bad');
        if(!(monto>0))return toast('Escribí el importe.','bad');
        b.disabled=true;
        try{
          const r=await NET.api('POST','/api/ventas/emitir',{det:$('#vt-det',el).value,docNro:dn,nombre:$('#vt-nom',el).value,condIva:Number(iva.value),tipo:Number($('#vt-tipo',el).value),monto,pago:pago.value,tarj:$('#vt-tarj',el).value,u4:$('#vt-u4',el).value});
          toast('Factura emitida: '+FE_LETRA[r.venta.fe.tipo]+' '+feNro(r.venta.fe));
          closeModal();ventaVer(r.venta,false,recargar||ventasAbrir);
        }catch(err){b.disabled=false;toast(err.network?'No se pudo conectar con el servidor':err.message,'bad');}
      });
    }});
}
