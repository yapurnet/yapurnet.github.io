/* ===== Señal de las ONU (potencia óptica recibida) =====
   Un lector dentro de la red consulta la OLT y manda las lecturas; acá se ven las ONU con mala señal (peor que el umbral, -27 dBm de arranque). */
const SENAL={d:null,t:0};
async function senalCargar(forzar,vec){
  if(!forzar&&SENAL.d&&Date.now()-SENAL.t<60e3&&(!vec||SENAL.vec))return SENAL.d;
  SENAL.d=await NET.api('GET','/api/olt'+(vec?'?vec=1':''));SENAL.t=Date.now();
  if(SENAL.d.cand)SENAL.cand=SENAL.d.cand;if(SENAL.d.desc)SENAL.desc=SENAL.d.desc;if(SENAL.d.sinOnu)SENAL.sinOnu=SENAL.d.sinOnu;
  if(SENAL.d.vec)SENAL.vec=SENAL.d.vec;   /* las vecinas de las ONU sin cliente solo vienen cuando la pantalla de Señal las pide: se guardan aparte para que el aviso de cada 15 min no las borre */
  senalBadge();return SENAL.d;
}
/* ONU sin cliente: quiénes están cerca en el mismo PON (los números de ONU se asignan en el orden en que se conectan) */
function senalVecinas(port){
  const l=(SENAL.vec||{})[port];if(!l||!l.length)return '';
  const pon=String(port).split('/')[0];
  return `<div class="small muted" style="margin-top:4px">Vecinas en el PON ${esc(pon)}: ${l.map(x=>`ONU ${x[0]} · ${esc(x[1])}${x[2]?' ('+esc(x[2])+')':''}`).join(' — ')}</div>`;
}
/* clientes que pueden ser el dueño de una ONU sin cliente, descartando a los que ya tienen su ONU (los calcula el servidor): se vincula tocándolo y confirmando */
function senalCand(o){
  const k=o.k,l=(SENAL.cand||{})[k]||[],m=/^(\d+)\/(\d+)$/.exec(o.port||''),pon=m?m[1]:'',id=m?+m[2]:0;
  const btn=(x,det)=>`<button class="btn small" type="button" data-cand="${esc(x.cid)}" data-k="${esc(k)}" style="display:block;width:100%;text-align:left;margin-top:4px;white-space:normal"><b>${esc(x.n)}</b>${x.ip?' · <span class="mono">'+esc(x.ip)+'</span>':''}<span class="muted small" style="display:block">${esc(det)}</span></button>`;
  /* si no hay una propuesta clara, igual se ven TODOS los clientes de ese PON que todavía no tienen ONU, los de IP más cerca del número de la ONU primero (el número de ONU y el final de la IP suelen seguir el orden de instalación) */
  const vistos=new Set(l.map(x=>x.cid)),resto=((SENAL.sinOnu||{})[pon]||[]).filter(x=>!vistos.has(x.cid)).sort((a,b)=>(a.ipn?Math.abs(a.ipn-id):1e3)-(b.ipn?Math.abs(b.ipn-id):1e3)||a.n.localeCompare(b.n));
  if(!l.length&&!resto.length)return '';
  return `<div class="sn-cand" style="margin-top:8px">${l.length?`<div class="small muted">Puede ser (clientes que todavía no tienen ONU):</div>${l.map(x=>btn(x,x.m+(x.dir?' · '+x.dir:''))).join('')}`:''}
    ${resto.length?`<details${l.length?'':' open'} style="margin-top:6px"><summary class="small"><b>${l.length?'Otros ':''}${resto.length} ${resto.length===1?'cliente':'clientes'} del PON ${esc(pon)} sin ONU</b> <span class="muted">(primero los de IP más cerca de ${id})</span></summary>${resto.map(x=>btn(x,'del PON '+pon+(x.dir?' · '+x.dir:''))).join('')}</details>`:''}</div>`;
}
function senalCandClic(cont,alVincular){
  cont.addEventListener('click',async ev=>{
    const bt=ev.target.closest('button[data-cand]');if(!bt)return;
    const c=S.clientes.get(bt.dataset.cand),o=((SENAL.d&&SENAL.d.sin)||[]).find(x=>x.k===bt.dataset.k)||{};
    const nom=c?c.nombre:bt.querySelector('b').textContent;
    if(!await askConfirm(`¿Vincular la ONU «${o.name||'sin nombre'}» (puerto ${o.port||'?'}, serie …${String(bt.dataset.k).slice(-6)}) con el cliente «${nom}»?`,'Sí, vincular'))return;
    try{await NET.api('POST','/api/olt/vincular',{cid:bt.dataset.cand,q:bt.dataset.k});toast('ONU vinculada a '+nom);SENAL.t=0;alVincular();}
    catch(err){toast(err.message,'bad');}
  });
}
/* por descarte: en cada PON, cuántas ONU quedan sin cliente y cuántos clientes (con IP de ese PON) quedan sin ONU */
function senalDescarte(){
  const d=SENAL.desc;if(!d)return '';
  const l=Object.keys(d).map(Number).sort((a,b)=>a-b);if(!l.length)return '';
  return `<p class="small muted" style="margin:6px 0">Por descarte (ya sin contar a los clientes que tienen su ONU): ${l.map(p=>`<b>PON ${p}</b>: ${d[p].onus} ${d[p].onus===1?'ONU':'ONU'} · ${d[p].clientes} ${d[p].clientes===1?'cliente':'clientes'}`).join(' — ')}.</p>`;
}
/* buscador para vincular una ONU suelta a la ficha de su cliente (lo usan la lista de «ONU sin cliente» y la ficha de la ONU) */
function senalBuscador(q,res,k,alVincular){
  const norm=t=>String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  q.addEventListener('input',()=>{
    const w=norm(q.value).split(/\s+/).filter(x=>x.length>1);res.innerHTML='';if(!w.length)return;
    const hit=[...S.clientes.values()].filter(c=>c.estado!=='baja'&&w.every(x=>norm(c.nombre).includes(x)||String(c.ip||'').includes(x))).slice(0,6);
    res.innerHTML=hit.length?hit.map(c=>`<button class="btn small" type="button" data-cid="${esc(c.id)}">${esc(c.nombre)}${c.ip?' · '+esc(c.ip):''}${c.dir?' · '+esc(c.dir):''}</button>`).join(''):'<span class="small muted">Ningún cliente con ese nombre.</span>';
  });
  res.addEventListener('click',async ev=>{
    const bt=ev.target.closest('button[data-cid]');if(!bt)return;
    try{await NET.api('POST','/api/olt/vincular',{cid:bt.dataset.cid,q:k});toast('ONU vinculada a '+bt.textContent.split(' · ')[0]);alVincular();}
    catch(err){toast(err.message,'bad');}
  });
}
/* ficha de una ONU que no es de ningún cliente (se abre tocando la tarjeta en «Con mala señal») */
function senalOnuSuelta(o,alVincular){
  const nombre=o.name||'(sin nombre en la OLT)',pon=String(o.port||'').split('/')[0],id=String(o.port||'').split('/')[1];
  openModal({title:'ONU sin cliente',html:`<div class="stack">
    <p><b>${esc(nombre)}</b>${o.rx!=null?` <span class="chip ${o.rx<(SENAL.d&&SENAL.d.umbral)?'bad':''}">${o.rx} dBm</span>`:''}</p>
    <p class="small muted">${o.port?`PON ${esc(pon)} · ONU ${esc(id)} · `:''}Serie <span class="mono">${esc(o.k)}</span>${o.est?' · '+esc(o.est):''}</p>
    ${o.name?'':'<p class="small muted">En la OLT no tiene ningún nombre cargado: buscala por la serie, o entrá al PON y mirá ese número de ONU.</p>'}
    ${senalCand(o)}${senalVecinas(o.port)||'<p class="small muted">No hay otras ONU con cliente cerca en este PON.</p>'}
    <p class="small muted">Buscá el cliente por su nombre o su IP y tocalo: la ONU queda vinculada y su potencia aparece en su ficha.</p>
    <input class="sn-q" placeholder="Buscar cliente por nombre o IP…" autocomplete="off"><div class="sn-res"></div></div>`,
    onMount:body=>{senalBuscador($('.sn-q',body),$('.sn-res',body),o.k,()=>{closeModal();alVincular();});senalCandClic(body,()=>{closeModal();alVincular();});}});
}
function senalBadge(){tabsHtml='';try{renderTabs();}catch(e){}}
/* aviso para todos los que ven la red: cada 15 minutos mientras la app está abierta */
function senalVigilar(){
  if(!can('red')||senalVigilar.on)return;senalVigilar.on=true;
  const go=()=>{if(document.hidden||!NET.token)return;senalCargar(true).catch(()=>{});};
  setTimeout(go,4000);setInterval(go,15*60e3);
}
const senalHace=ts=>{if(!ts)return 'nunca';const m=Math.round((Date.now()-ts)/6e4);return m<1?'recién':m<60?'hace '+m+' min':m<1440?'hace '+Math.round(m/60)+' h':'hace '+Math.round(m/1440)+' días';};
/* ----- caídas: duración legible, hora legible y gráficas simples en SVG (sin librerías) ----- */
const cdDur=ms=>{const m=Math.round(ms/6e4);if(m<1)return 'menos de 1 min';if(m<60)return m+' min';const h=Math.floor(m/60);if(h<24)return h+' h'+(m%60?' '+(m%60)+' min':'');const d=Math.floor(h/24);return d+' d'+(h%24?' '+(h%24)+' h':'');};
const cdFecha=ts=>{const d=new Date(ts-3*36e5),p=n=>String(n).padStart(2,'0');return p(d.getUTCDate())+'/'+p(d.getUTCMonth()+1)+' '+p(d.getUTCHours())+':'+p(d.getUTCMinutes());};
/* ----- caídas de un cliente en su ficha: última caída, historial y aviso si está caído ahora. h = {on, desde, n (caídas del período), min (minutos sin servicio), dias, ult[{ts,dur}]} ----- */
function cdBloque(tit,h){
  const ahora=Date.now(),on=h.on===true||h.on===1?1:h.on===-1?-1:0,ult=h.ult||[],cae=on===0,pl=h.n===1?'caída':'caídas';
  if(on===-1)return `<div style="margin-top:8px"><b>${esc(tit)}</b><p class="small muted" style="margin:4px 0 0">Todavía no hay mediciones.</p></div>`;
  const prev=cae?ult[1]:ult[0],vez=e=>`<b>${cdFecha(e.ts)}</b> · ${e.dur==null?'sigue caída':'duró '+esc(cdDur(e.dur))}`;
  const ultima=!ult.length?'Sin caídas registradas desde que se empezó a medir.':cae?(prev?'La anterior: '+vez(prev)+'.':'Es la primera que se registra.'):'Última caída: '+vez(prev)+'.';
  return `<div style="margin-top:8px"><div class="between"><b>${esc(tit)}</b>${cae?`<span class="chip${h.neutro?'':' '+(h.malo||'bad')}">${esc(h.txtOff||'Caída ahora')}</span>`:`<span class="chip${h.neutro?'':' ok'}">${esc(h.txtOn||'En línea')}</span>`}</div>
    ${h.sub?`<div class="small muted">${esc(h.sub)}</div>`:''}${h.viejo?`<div class="notice info" style="margin:6px 0">${esc(h.viejo)}</div>`:''}
    ${cae?`<div class="notice ${h.malo==='warn'||h.neutro?'info':'bad'}" style="margin:6px 0">${esc(h.txtDesde||'Sin servicio desde')} <b>${cdFecha(h.desde)}</b> (hace ${esc(cdDur(ahora-h.desde))})</div>`:''}
    <p class="small" style="margin:6px 0 2px">${ultima}</p>
    <p class="small muted" style="margin:0">${h.n} ${pl} en ${h.dias} días${h.n?' · '+esc(cdDur(h.min*6e4))+' sin servicio en total':''}</p>
    ${ult.length>1||(ult.length===1&&!cae)?`<details style="margin-top:4px"><summary class="small">Historial (${ult.length})</summary><ul class="small" style="margin:6px 0 0;padding-left:18px">${ult.map(e=>`<li>${cdFecha(e.ts)} · ${e.dur==null?'<b>sigue caída</b>':esc(cdDur(e.dur))+' sin respuesta'}</li>`).join('')}</ul></details>`:''}</div>`;
}
/* d = respuesta de /api/olt/cliente: la ONU del cliente (hist) y, si cuelga de un nodo medido, el nodo (el técnico no recibe datos de infraestructura) */
function cdFichaHtml(d,c){
  const partes=[],cl=d&&d.cli,medRato=cl&&cl.visto?Date.now()-cl.visto:null,leido=d&&d.leido,vieja=!!leido&&Date.now()-leido>40*6e4;
  const tr=cl&&cl.via==='trafico';
  if(cl)partes.push(cdBloque('Conexión del cliente',{on:cl.on,desde:cl.desde,n:cl.caidas,min:cl.min,dias:14,ult:cl.ult,sub:tr?'Su router no contesta ping: se sabe si está conectado porque pasa tráfico por su cola en ADMIN02 (se mira cada 5 minutos)':cl.ip?'Ping a '+cl.ip+' cada minuto':'',...(tr?{txtOff:'Sin respuesta',malo:'warn',txtDesde:'Sin tráfico desde'}:{txtOff:'Sin respuesta'}),viejo:medRato==null||medRato>15*6e4?'La medición de clientes no avisa desde hace '+(medRato==null?'un buen rato':cdDur(medRato))+': este dato puede estar desactualizado.':''}));
  /* la OLT se lee 2 veces por día: si la lectura es vieja, el estado de la ONU es el de esa lectura y no el de ahora, y se dice así (en gris, no en verde) */
  if(!cl&&c&&c.estado!=='baja'&&/^\d+\.\d+\.\d+\.\d+$/.test(String(c.ip||'').trim()))partes.push(`<div style="margin-top:8px"><div class="between"><b>Conexión del cliente</b><span class="chip">Sin dato</span></div><div class="small muted">Todavía no contestó ping ni se vio tráfico en su cola de ADMIN02: puede estar cortado, con el router apagado o sin cola.</div></div>`);
  if(d&&d.hist)partes.push(cdBloque('Fibra (ONU)',{on:d.hist.on,desde:d.hist.desde,n:d.hist.caidas,min:d.hist.min,dias:14,ult:d.hist.ult,...(vieja?{neutro:true,txtOn:'Lectura: en línea',txtOff:'Lectura: caída',txtDesde:'Caída según la lectura de la OLT desde',sub:'Estado de la última lectura de la OLT ('+senalHace(leido)+'; se lee 2 veces por día): no es el estado de ahora'+(d.cli&&d.cli.on===1&&d.hist.on===false?'. Si el cliente está en línea y su ONU figura caída, puede que esta ONU no sea la suya (revisá la serie) o que haya vuelto después de la lectura.':'.')}:{})}));
  if(d&&d.nodo&&S.role!=='tecnico')partes.push(cdBloque('Nodo '+d.nodo.n,{on:d.nodo.on,desde:d.nodo.desde,n:d.nodo.caidas7,min:d.nodo.min7,dias:7,ult:d.nodo.ult}));
  if(!partes.length)return '';
  return `<div class="head-row"><h3>Caídas</h3></div>${partes.join('')}<p class="small muted" style="margin:8px 0 0">La hora es la de la medición que la detectó. Un corte de luz en la casa también cuenta como caída${cl&&!tr?' (el cliente se da por caído cuando no contesta el ping durante 3 minutos seguidos)':''}${tr&&cl.on===0?'. Que no pase tráfico no es una caída confirmada: un router prendido casi siempre mueve algo, pero no siempre':''}${d.nodo&&S.role!=='tecnico'?'; si el nodo se cae, quedan sin servicio todos sus clientes':''}.</p>`;
}
const cdColor=p=>p<0?'var(--line)':p===0?'var(--ok)':p<90?'var(--warn)':'var(--bad)';   /* rojo solo si casi no volvió ningún ping (caída real); las pérdidas parciales van en amarillo */
function cdTira(tira,ahora){   /* 144 tramos de 10 minutos = las últimas 24 horas; verde sin pérdidas, amarillo con pérdidas, rojo sin respuesta, gris sin datos */
  const hs=[24,18,12,6,0].map(h=>h?cdFecha((ahora||Date.now())-h*36e5).slice(6):'ahora');
  return `<svg viewBox="0 0 144 12" preserveAspectRatio="none" style="width:100%;height:22px;display:block;border-radius:5px" role="img" aria-label="Estado de las últimas 24 horas">${tira.map((p,i)=>`<rect x="${i}" y="0" width="0.82" height="12" fill="${cdColor(p)}"><title>${cdFecha((ahora||Date.now())-(143-i)*6e5).slice(6)} · ${p<0?'sin datos':p===0?'sin pérdidas':p+'% de pérdidas'}</title></rect>`).join('')}${[36,72,108].map(x=>`<line x1="${x}" x2="${x}" y1="0" y2="12" stroke="var(--surface)" stroke-width=".35" opacity=".7"/>`).join('')}</svg><div class="between small muted" style="font-size:11px;margin-top:2px">${hs.map(t=>`<span>${t}</span>`).join('')}</div><div class="gleg"><span><i style="background:var(--ok)"></i>Sin pérdidas</span><span><i style="background:var(--warn)"></i>Con pérdidas (se perdió parte de los pings)</span><span><i style="background:var(--bad)"></i>Sin respuesta (caída)</span><span><i style="background:var(--line)"></i>Sin datos</span></div>`;
}
function cdBarras(dias){   /* caídas de ONU por día, últimos 14 días: con escala, promedio y el día de hoy resaltado */
  const max=Math.max(4,...dias.map(x=>x.n)),w=20,H=56,W=dias.length*w,top=max%2?max+1:max,avg=dias.reduce((a,x)=>a+x.n,0)/(dias.length||1),yv=v=>H-v/top*H;
  return `<svg viewBox="0 0 ${W+16} ${H+16}" style="width:100%;height:auto;display:block" role="img" aria-label="Caídas de ONU por día. Promedio ${avg.toFixed(1).replace('.',',')} por día">${[0,top/2,top].map(v=>`<line x1="0" x2="${W}" y1="${yv(v)}" y2="${yv(v)}" stroke="var(--line)" stroke-width=".6"${v?' stroke-dasharray="2 2"':''}/><text x="${W+3}" y="${yv(v)+2.5}" font-size="7" fill="currentColor" opacity=".6">${v}</text>`).join('')}${dias.map((x,i)=>{const h=Math.round(x.n/top*H),hoy=i===dias.length-1;return `<g><title>${x.d}: ${x.n}</title><rect x="${i*w+3}" y="${H-h}" width="${w-6}" height="${Math.max(h,x.n?2:1)}" rx="2" fill="${x.n?'var(--bad)':'var(--line)'}"${hoy&&x.n?' stroke="var(--ink)" stroke-width="1"':''}/>${x.n?`<text x="${i*w+w/2}" y="${H-h-2}" font-size="7" text-anchor="middle" fill="currentColor">${x.n}</text>`:''}<text x="${i*w+w/2}" y="${H+11}" font-size="7" text-anchor="middle" fill="currentColor" opacity="${hoy?1:.6}"${hoy?' font-weight="700"':''}>${hoy?'hoy':+x.d.slice(8)}</text></g>`;}).join('')}${avg>0?`<line x1="0" x2="${W}" y1="${yv(avg)}" y2="${yv(avg)}" stroke="var(--info)" stroke-width="1" stroke-dasharray="4 2.5"/>`:''}</svg><div class="gleg"><span><i style="background:var(--bad)"></i>Caídas</span>${avg>0?`<span><i style="background:var(--info);height:2px;vertical-align:3px"></i>Promedio ${avg.toFixed(1).replace('.',',')} por día</span>`:''}</div>`;
}
function cdPico(dias){const m=Math.max(...dias.map(x=>x.n),0);if(!m)return 'No hubo caídas en los últimos 14 días.';const d=dias.find(x=>x.n===m),h=dias[dias.length-1].n;return `Pico de ${m} ${m===1?'caída':'caídas'} el ${d.d.slice(8)}/${d.d.slice(5,7)}. Hoy ${h?'lleva '+h:'no hay caídas'}.`;}
function nodosHtml(c){
  const n=c.nodos||[];
  return `<div class="card">${n.length?n.map(x=>{
      const est=x.on===1?`<span class="chip ok">Activo hace ${cdDur(c.ahora-x.desde)}</span>`:x.on===0?`<span class="chip bad">Caído hace ${cdDur(c.ahora-x.desde)}</span>`:'<span class="chip">Sin respuesta desde que se empezó a medir</span>';
      const caidas=x.ult.filter(e=>e.ts>c.ahora-7*864e5);
      const dc=x.disp7==null?'':x.disp7>=99.5?'var(--ok)':x.disp7>=97?'var(--warn)':'var(--bad)';
      return `<div class="sn-nodo" style="margin:12px 0 18px;${x.on===0?'border:1px solid var(--bad);border-radius:12px;padding:10px':''}"><div class="between"><b>${esc(x.n)}</b>${est}</div><div class="gk" style="margin:8px 0"><div class="gt"><b${dc?` style="color:${dc}"`:''}>${x.disp7!=null?x.disp7+'%':'—'}</b><span>Disponibilidad 7 d</span></div><div class="gt"><b>${x.caidas7}</b><span>${x.caidas7===1?'Caída':'Caídas'} en 7 d</span></div><div class="gt"><b>${x.min7?cdDur(x.min7*6e4):'0'}</b><span>Sin servicio</span></div><div class="gt"><b>${x.ms!=null?x.ms+' ms':'—'}</b><span>Ping</span></div></div>${cdTira(x.tira,c.ahora)}${x.on===1?`<div class="small muted">Hace ${cdDur(c.ahora-x.visto)} la última medición</div>`:''}${caidas.length?`<ul class="small" style="margin:6px 0 0;padding-left:18px">${caidas.slice(0,4).map(e=>`<li>${cdFecha(e.ts)} · ${e.dur==null?'<b>sigue caído</b>':'estuvo '+cdDur(e.dur)+' sin respuesta'}</li>`).join('')}</ul>`:''}</div>`;
    }).join(''):`<p class="muted small">Todavía no llegan mediciones de los nodos. Para medirlos, el programa que corre en la PC de la EMS tiene que tener la lista de nodos (archivo <span class="mono">nodos.txt</span>) y estar instalado el «Monitor de nodos».</p>`}<p class="small muted">Se mide con un ping por minuto desde la red. Un nodo se da por caído cuando dos mediciones seguidas no tienen ninguna respuesta; si es un corte corto o un reinicio también queda anotado.</p></div>`;
}
/* clientes sin respuesta al ping ahora: los nombres salen de los clientes que ya tiene la app (el servidor solo manda el id y desde cuándo) */
function cdClientesHtml(k){
  if(!k||!k.medidos)return '';
  const ahora=Date.now(),rato=k.visto?ahora-k.visto:null,viejo=rato==null||rato>15*6e4,lista=(k.caidos||[]).map(x=>({x,c:S.clientes.get(x.id)})).filter(r=>r.c&&r.c.estado!=='baja').sort((a,b)=>b.x.desde-a.x.desde);
  const por={};lista.forEach(r=>{const n=(r.c.nodo||'').trim()||'Sin nodo';por[n]=(por[n]||0)+1;});
  const nodos=Object.entries(por).sort((a,b)=>b[1]-a[1]);
  return `<div class="card"><h3>Clientes sin respuesta ahora</h3><p class="small">${lista.length?`<span class="chip bad">${lista.length} ${lista.length===1?'cliente':'clientes'}</span> `:'<span class="chip ok">Todos responden</span> '}${k.medidos} clientes medidos con ping${rato!=null?' · última medición hace '+cdDur(rato):''}</p>${viejo?'<div class="notice bad" style="margin:6px 0">La medición de clientes no avisa desde hace un buen rato: revisá el servicio del contenedor (yapur-clientes).</div>':''}${lista.length>1&&nodos.length?`<p class="small">${nodos.slice(0,8).map(([n,q])=>`<span class="chip">${esc(n)} · ${q}</span>`).join(' ')}</p>`:''}${lista.length?`<div class="list">${lista.slice(0,30).map(r=>`<div class="sn-cd" data-cid="${esc(r.c.id||r.x.id)}"><div class="between"><b>${esc(r.c.nombre||'Cliente')}</b><span class="small muted">desde ${cdFecha(r.x.desde)}</span></div><div class="small muted">${esc((r.c.nodo||'').trim())}${r.c.ip?' · <span class="mono">'+esc(r.c.ip)+'</span>':''} · hace ${esc(cdDur(ahora-r.x.desde))}</div></div>`).join('')}</div>${lista.length>30?`<p class="small muted">y ${lista.length-30} más</p>`:''}`:''}<p class="small muted">Un cliente se da por caído cuando no contesta el ping durante 3 minutos seguidos. Si apagó el router o hubo un corte de luz en su casa, también figura acá. Si se cae un nodo, aparecen todos sus clientes.</p></div>`;
}
function caidasHtml(c){
  /* en «Ver como técnico» el servidor ve al administrador: lo que el técnico no debe ver se oculta también acá */
  const tec=S.role==='tecnico',o0=c.onus||{dias:[],top:[],ahoraCaidas:[]};
  const o=tec?Object.assign({},o0,{total:null,top:o0.top.filter(x=>x.cid),ahoraCaidas:o0.ahoraCaidas.filter(x=>x.cid),caidas:o0.ahoraCaidas.filter(x=>x.cid).length}):o0;
  let h=cdClientesHtml(c.clientes);
  const caidasTot=o.dias.reduce((a,d)=>a+d.n,0);
  h+=`<div class="card"><h3>Caídas de las ONU (14 días)</h3><p class="small">${o.caidas?`<span class="chip bad">${o.caidas} ${o.caidas===1?'caída ahora':'caídas ahora'}</span> `:'<span class="chip ok">Ninguna ONU caída ahora</span> '}${caidasTot} ${caidasTot===1?'caída':'caídas'} en 14 días${o.total!=null?' · '+o.total+' ONU controladas':''}</p>${cdBarras(o.dias)}<p class="small muted" style="margin:6px 0 0">${cdPico(o.dias)}</p>`;
  if(o.ahoraCaidas.length)h+=`<h4>Caídas ahora</h4><p class="small muted">Las que figuran desde la primera medición pueden estar caídas desde antes: se anota desde que se empezó a medir.</p><div class="list">${o.ahoraCaidas.map(x=>`<div class="sn-cd" data-cid="${esc(x.cid||'')}"><div class="between"><b>${esc(x.cn||x.name||'ONU sin cliente')}</b><span class="small muted">desde ${cdFecha(x.desde)} · ${cdDur(c.ahora-x.desde)}</span></div><div class="small muted">${x.port?'Puerto '+esc(x.port)+' · ':''}<span class="mono">${esc(x.k)}</span></div></div>`).join('')}</div>`;
  if(o.top.length)h+=`<h4>Las que más se cayeron (7 días)</h4><div class="list">${o.top.map(x=>`<div class="sn-cd" data-cid="${esc(x.cid||'')}"><div class="between"><b>${esc(x.cn||x.name||'ONU sin cliente')}</b><span class="chip ${x.caidas>=3?'bad':'warn'}">${x.caidas} ${x.caidas===1?'caída':'caídas'}</span></div><div class="small muted">${x.port?'Puerto '+esc(x.port)+' · ':''}${cdDur(x.min*6e4)} sin servicio en total</div></div>`).join('')}</div>`;
  h+=`<p class="small muted">Una ONU se da por caída cuando no responde en dos lecturas seguidas de la OLT (se leen dos veces por día). Un corte de luz en la casa del cliente también cuenta como caída.</p></div>`;
  return h;
}
VIEWS.senal={
  mount(el){this.el=el;el.innerHTML='<div class="head-row"><h2>Señal de las ONU</h2><button class="btn small" type="button" id="sn-re">Actualizar</button></div><div id="sn-cuerpo" class="muted">Cargando…</div>';$('#sn-re',el).addEventListener('click',()=>this.recargar(true));this.recargar(true);},
  update(){},
  async recargar(f){
    const el=this.el,box=el&&$('#sn-cuerpo',el);if(!box)return;
    try{const d=await senalCargar(f,S.role!=='tecnico');box.className='';box.innerHTML=this.html(d);this.bind(box,d);}
    catch(err){box.textContent=err.network?'No se pudo conectar con el servidor.':err.message;return;}
    const cd=$('#sn-caidas',box);if(cd)NET.api('GET','/api/caidas').then(c=>{cd.innerHTML=caidasHtml(c);$$('.sn-cd',cd).forEach(r=>r.addEventListener('click',()=>{const id=r.dataset.cid;if(id&&S.clientes.has(id))openClient(id);}));}).catch(()=>{cd.innerHTML='<div class="card"><p class="small muted">No se pudieron cargar las caídas.</p></div>';});
  },
  html(d){
    const viejo=d.visto&&Date.now()-d.visto>14*36e5,tec=S.role==='tecnico';   /* al técnico no se le muestran totales: solo las que tienen mala señal */
    let h=`<div class="card"><p>${d.visto?`Última lectura de la OLT: <b>${senalHace(d.visto)}</b>.${tec?'':' '+d.total+' ONU leídas.'}`:'Todavía no llegó ninguna lectura de la OLT.'}</p>
      ${viejo?'<p class="chip bad">Hace más de 14 horas que no llega ninguna lectura: revisá el lector.</p>':''}
      ${tec||!d.lector||d.lector.en_linea==null?'':d.lector.en_linea?`<p class="small muted">«Leer ahora»: el lector del servidor está en línea (última consulta hace ${senalSeg(d.lector.hace)}).</p>`:`<p class="aviso">«Leer ahora»: el lector del servidor no está consultando${d.lector.hace!=null?' desde hace '+senalSeg(d.lector.hace):''}. Los técnicos no reciben lecturas: revisá el servicio <span class="mono">yapur-pedidos</span> del contenedor.</p>`}
      <p class="small muted">Se avisa cuando una ONU recibe <b>peor que ${d.umbral} dBm</b> (por ejemplo -29). Una potencia mejor, como -20, está bien.${d.sinCliente&&!tec?` ${d.sinCliente} ONU leídas no coinciden con ningún cliente (revisá la serie o MAC cargada en su ficha).`:''}</p></div>`;
    if(d.visto){
      h+=d.lista.length?`<h3>Con mala señal (${d.lista.length})</h3><div class="list">${d.lista.map(o=>`<div class="card sn-row" data-cid="${esc(o.cid||'')}" data-k="${esc(o.k)}"><div class="between"><b>${esc(o.cn||'ONU sin cliente')}</b><span class="chip bad">${o.rx} dBm</span></div><div class="small muted">${o.cd?esc(o.cd)+' · ':''}${o.port?'Puerto '+esc(o.port)+' · ':''}<span class="mono">${esc(o.k)}</span>${o.est?' · '+esc(o.est):''}</div>${!o.cid&&!tec?senalVecinas(o.port)+'<div class="small" style="margin-top:4px"><b>Tocá para ver de quién puede ser y vincularla</b></div>':''}</div>`).join('')}</div>`
        :'<div class="card"><p>✔ Ninguna ONU está por debajo del límite.</p></div>';
    }
    if(!tec&&d.sin&&d.sin.length)h+=`<div class="card"><details><summary><b>ONU sin cliente (${d.sin.length})</b></summary><p class="small muted">Si aparece el cliente en «Puede ser», tocalo y confirmá. Si no, buscalo por su nombre o su IP y tocalo: la ONU queda vinculada y su potencia aparece en su ficha.</p>${senalDescarte()}<div class="list" id="sn-sin">${d.sin.map(o=>`<div class="sn-sin" data-k="${esc(o.k)}"><div class="between"><b>${esc(o.name||'(sin nombre en la OLT)')}</b>${o.rx!=null?`<span class="chip ${o.rx<d.umbral?'bad':''}">${o.rx} dBm</span>`:''}</div><div class="small muted">Puerto ${esc(o.port||'?')} · <span class="mono">${esc(o.k)}</span>${o.sinLectura?` · sin lectura hace ${senalSeg(o.sinLectura*3600)} (apagada o retirada)`:''}</div>${senalCand(o)}${senalVecinas(o.port)}<input class="sn-q" placeholder="Buscar cliente por nombre o IP…" autocomplete="off"><div class="sn-res"></div></div>`).join('')}</div></details></div>`;
    h+='<div id="sn-caidas"></div>';
    if(isAdmin())h+=`<div class="card"><h3>Configuración (administrador)</h3>
      ${F('Límite de alerta (dBm)','sn-um',`<input id="sn-um" inputmode="decimal" value="${d.umbral}">`,'Se avisa cuando la potencia recibida es peor (más negativa) que este valor.')}
      <div class="actions start"><button class="btn" type="button" id="sn-um-go">Guardar límite</button><button class="btn" type="button" id="sn-tok">${d.tok?'Generar otro token del lector':'Generar token del lector'}</button></div>
      <p class="small muted">El lector es un script dentro de tu red que consulta la OLT y manda las lecturas a <span class="mono">/api/olt/ingest</span> con este token (solo puede enviar, no leer nada). Al generar uno nuevo, el anterior deja de servir.</p><div id="sn-tokbox"></div></div>`;
    return h;
  },
  bind(box,d){
    const tec=S.role==='tecnico';
    $$('.sn-sin',box).forEach(fila=>{senalBuscador($('.sn-q',fila),$('.sn-res',fila),fila.dataset.k,()=>this.recargar(true));senalCandClic(fila,()=>this.recargar(true));});
    $$('.sn-row',box).forEach(r=>r.addEventListener('click',()=>{
      const id=r.dataset.cid;if(id&&S.clientes.has(id)){openClient(id);return;}
      const o=!id&&!tec&&d.lista.find(x=>x.k===r.dataset.k);if(o)senalOnuSuelta(Object.assign({name:((d.sin||[]).find(x=>x.k===o.k)||{}).name},o),()=>this.recargar(true));
    }));
    const um=$('#sn-um-go',box);if(um)um.addEventListener('click',async()=>{try{await NET.api('PUT','/api/olt/config',{umbral:num($('#sn-um',box).value)});toast('Límite guardado');this.recargar(true);}catch(err){toast(err.message,'bad');}});
    const tk=$('#sn-tok',box);if(tk)tk.addEventListener('click',async()=>{if(d.tok&&!confirm('El token anterior dejará de servir. ¿Generar uno nuevo?'))return;try{const r=await NET.api('POST','/api/olt/token',{});$('#sn-tokbox',box).innerHTML=`<p class="small">Copialo ahora, no se vuelve a mostrar:</p><p class="mono" style="word-break:break-all">${esc(r.token)}</p><button class="btn small" type="button" id="sn-cp">Copiar</button>`;$('#sn-cp',box).addEventListener('click',()=>copyText(r.token,'Token'));}catch(err){toast(err.message,'bad');}});
  }
};

/* «Leer ahora» de una ONU ya cargada, o «buscarla» en la OLT cuando es nueva (se la encuentra por el final de su serie): pide la lectura y espera el resultado.
   Cualquier falla se muestra en segundos (ONU apagada, serie que no está, lector de la OLT desconectado) en vez de dejar al técnico esperando. Devuelve la ficha de señal con la lectura nueva, o null. */
const SENAL_FALLO={
  'no-esta':'La OLT no tiene ninguna ONU con esa serie. Revisá la serie de la etiqueta (o la de «Equipo» en la ficha) y que la ONU esté encendida y conectada.',
  'ambigua':'Hay más de una ONU que termina así. Escribí más caracteres de la serie.',
  'sin-potencia':'La OLT ve la ONU pero no recibe su señal: está apagada, sin fibra o desconectada. Revisá el equipo y la fibra en el domicilio.',
  'olt':'La OLT no contestó en este momento. Probá de nuevo; si sigue igual avisale a la oficina.'};
const senalSeg=s=>s==null?'':s<90?s+' s':s<5400?Math.round(s/60)+' min':Math.round(s/3600)+' h';
async function senalLeerAhora(id,box,{btn,st,q}){
  const msg=(txt,mal)=>{st.className=mal?'small aviso':'small';st.textContent=txt;};
  btn.disabled=true;msg('Pidiendo la lectura…');
  try{
    const r=await NET.api('POST','/api/olt/leer-ahora',{cid:id,q:q||undefined});
    if(r.lector&&r.lector.en_linea===false){msg('El lector de la OLT no está conectado'+(r.lector.hace!=null?' (última consulta hace '+senalSeg(r.lector.hace)+')':'')+'. Avisale a la oficina. Mientras tanto medí con el medidor y cargá la medida a mano.',true);return null;}
    const t0=Date.now(),tope=(r.buscando?90:60)*1000;
    while(Date.now()-t0<tope){
      await new Promise(res=>setTimeout(res,1500));
      if(!box.isConnected)return null;
      msg((r.buscando?'Buscando la ONU en la OLT… ':'Leyendo la ONU… ')+Math.round((Date.now()-t0)/1000)+' s');
      let n=await NET.api('GET','/api/olt/cliente/'+encodeURIComponent(id)+(q?'?q='+encodeURIComponent(q):''));
      if(n.fallo&&n.fallo.ts>=r.desde){msg(SENAL_FALLO[n.fallo.motivo]||SENAL_FALLO['sin-potencia'],true);return null;}
      if(q&&n.hallada){   /* la encontró: se la vincula a este cliente y se trae la lectura */
        await NET.api('POST','/api/olt/vincular',{cid:id,q});
        n=await NET.api('GET','/api/olt/cliente/'+encodeURIComponent(id));
      }
      if(n.ts>=r.desde&&n.rx!=null&&!n.manual)return n;
    }
    msg('No llegó la lectura. Puede ser que la ONU esté apagada o que el lector de la OLT no esté conectado. Probá de nuevo y, si sigue igual, avisale a la oficina.',true);
    return null;
  }catch(err){msg(err.message,true);return null;}
  finally{btn.disabled=false;}
}
/* ----- atajo en la caja: «Leer potencia de la caja» pide a la OLT la potencia de todas las ONU de la caja de una vez y las muestra en una lista, por puerto ----- */
const SENAL_FALLO_CORTO={'no-esta':'No está en la OLT','ambigua':'Serie ambigua','sin-potencia':'Sin señal: apagada o sin fibra','olt':'La OLT no contestó'};
async function senalLeerCaja(napId){
  const p=redGet(napId);if(!p)return;
  const cl=napClients(napId).filter(clientVisible).sort((a,b)=>((parseInt(a.napPuerto,10)||999)-(parseInt(b.napPuerto,10)||999))||String(a.nombre).localeCompare(String(b.nombre))).slice(0,16);   /* el servidor atiende hasta 20 pedidos a la vez */
  if(!cl.length){toast('Esta caja no tiene clientes','bad');return;}
  const filas=cl.map(c=>({c,est:'esp',txt:'En espera',cls:'quiet',desde:0}));
  let vivo=true,corriendo=false,umbral=null;
  const dormir=ms=>new Promise(r=>setTimeout(r,ms));
  openModal({title:'Potencia de la caja',html:`<div class="stack"><div><b style="overflow-wrap:anywhere">${esc(p.nombre)}</b> · ${cl.length} ${cl.length===1?'cliente':'clientes'}</div>
    <div class="list" id="sc-l"></div><p class="small muted" id="sc-r" aria-live="polite"></p>
    <div class="actions"><button class="btn" type="button" id="sc-de" disabled>Leer de nuevo</button></div></div>`,
    onClose:()=>{vivo=false;setTimeout(()=>{if(redGet(napId))openRed(napId);},0);},
    onMount(el){
      const lista=$('#sc-l',el),res=$('#sc-r',el),de=$('#sc-de',el);
      const dibuja=()=>{lista.innerHTML=filas.map(f=>`<div class="item" data-sc="${esc(f.c.id)}"><div><div class="t">${f.c.napPuerto?'Puerto '+esc(f.c.napPuerto)+' · ':''}${esc(f.c.nombre)}</div></div><div class="side"><span class="chip ${f.cls}">${esc(f.txt)}</span></div></div>`).join('');};
      const fin=(f,txt,cls)=>{f.est='fin';f.txt=txt;f.cls=cls;};
      const leer=async()=>{
        if(corriendo)return;corriendo=true;de.disabled=true;res.textContent='Pidiendo la lectura…';
        filas.forEach(f=>{f.est='pide';f.txt='Pidiendo…';f.cls='quiet';f.rx=null;});dibuja();
        let lector=null;
        for(const f of filas){   /* 1) se piden todas */
          if(!vivo)return;
          try{const r=await NET.api('POST','/api/olt/leer-ahora',{cid:f.c.id});f.desde=r.desde;f.est='lee';f.txt='Leyendo…';lector=r.lector||lector;}
          catch(err){fin(f,/ONU vinculada/.test(String(err.message||''))?'Sin la MAC de la ONU en la ficha':'No se pudo pedir','bad');}
          dibuja();
        }
        if(lector&&lector.en_linea===false){
          filas.filter(f=>f.est==='lee').forEach(f=>fin(f,'Lector desconectado','bad'));dibuja();
          res.textContent='El lector de la OLT no está conectado'+(lector.hace!=null?' (última consulta hace '+senalSeg(lector.hace)+')':'')+'. Avisale a la oficina.';
          corriendo=false;de.disabled=false;return;
        }
        const t0=Date.now(),tope=Math.min(150,45+8*filas.length)*1000;
        while(vivo&&filas.some(f=>f.est==='lee')&&Date.now()-t0<tope){   /* 2) se esperan las lecturas, una por una */
          await dormir(2000);if(!vivo)return;
          res.textContent='Leyendo… '+Math.round((Date.now()-t0)/1000)+' s';
          for(const f of filas.filter(x=>x.est==='lee')){
            if(!vivo)return;
            let n;try{n=await NET.api('GET','/api/olt/cliente/'+encodeURIComponent(f.c.id));}catch(err){continue;}
            if(n.umbral!=null)umbral=n.umbral;
            if(n.fallo&&n.fallo.ts>=f.desde)fin(f,SENAL_FALLO_CORTO[n.fallo.motivo]||SENAL_FALLO_CORTO['sin-potencia'],'bad');
            else if(n.ts>=f.desde&&n.rx!=null&&!n.manual){f.rx=n.rx;const u=n.umbral!=null?n.umbral:umbral;fin(f,n.rx+' dBm',u==null?'':n.rx<u?'bad':n.rx<u+3?'warn':'ok');}
          }
          dibuja();
        }
        filas.filter(f=>f.est==='lee').forEach(f=>fin(f,'No llegó la lectura','bad'));dibuja();
        const ok=filas.filter(f=>f.rx!=null),mala=filas.filter(f=>f.cls==='bad'&&f.rx!=null);
        res.textContent=ok.length+' de '+filas.length+(filas.length===1?' leída':' leídas')+(mala.length?' · '+mala.length+' con mala señal':'')+'.';
        SENAL.t=0;corriendo=false;de.disabled=false;
      };
      de.addEventListener('click',leer);
      dibuja();leer();
    }});
}
/* ----- el técnico en el cliente: ver la última potencia de su ONU y cargar la que midió (EMS o medidor) ----- */
async function openSenalCliente(id){
  const c=S.clientes.get(id);if(!c)return;
  let d;try{d=await NET.api('GET','/api/olt/cliente/'+encodeURIComponent(id));}catch(err){toast(err.message,'bad');return;}
  const est=rx=>rx==null?'':rx<d.umbral?'bad':rx<d.umbral+3?'warn':'ok';
  const fresca=d.rx!=null&&!d.manual&&Date.now()-d.ts<36e5;
  const campo_=F('Potencia medida (dBm)','sg-rx','<input id="sg-rx" inputmode="decimal" placeholder="-22,5">',(S.realRole==='tecnico'?`Medí con el medidor de potencia óptica, en la fibra que llega a la ONU. Va en negativo. Por debajo de ${d.umbral} dBm se avisa a todos.`:`Se ve en la EMS: ONU → «Onu Basic Information» → Received OpticalPower, o con el medidor de potencia. Va en negativo. Por debajo de ${d.umbral} dBm se avisa a todos.`));
  const ult=d.rx!=null?`<p>Última potencia: <span class="chip ${est(d.rx)}">${d.rx} dBm</span> · ${senalHace(d.ts)}${d.manual?' · cargada a mano'+(d.por?' por '+esc(d.por):''):' · leída de la OLT'}</p>${d.rx<d.umbral?`<p class="chip bad">Peor que ${d.umbral} dBm: tiene mala señal.</p>`:''}`:'<p class="muted">Todavía no hay ninguna lectura de esta ONU.</p>';
  openModal({title:'Potencia de la ONU · '+c.nombre,html:`<div class="stack">
    ${ult}
    ${d.hist?`<div class="stack"><p class="small"><b>Caídas en 14 días: ${d.hist.caidas}</b>${d.hist.caidas?` · ${cdDur(d.hist.min*6e4)} sin servicio en total`:''}${d.hist.on?'':' · <span class="chip bad">caída ahora, desde '+cdFecha(d.hist.desde)+'</span>'}</p>${d.hist.ult.length?`<ul class="small muted" style="margin:0;padding-left:18px">${d.hist.ult.map(e=>`<li>${cdFecha(e.ts)} · ${e.dur==null?'sigue caída':cdDur(e.dur)+' sin respuesta'}</li>`).join('')}</ul>`:''}</div>`:''}
    ${d.sn?'':'<div id="sg-sug"></div>'}
    ${d.sn?'':`<div class="stack"><p class="small">Para ver la potencia automática, vinculá la ONU: escribí los últimos 6 caracteres de la serie (están en la etiqueta de la ONU, empieza con TPLG).</p><input id="sg-sn" placeholder="Ej: C70AD" autocapitalize="characters" autocomplete="off"><div class="actions"><button class="btn" type="button" id="sg-vinc">Vincular ONU</button></div><p class="small muted" id="sg-vs">Si la ONU es nueva y todavía no aparece en la lista, se la busca directamente en la OLT.</p></div>`}
    <p class="small muted">${d.sn?`Serie <span class="mono">${esc(d.sn)}</span>`:'Este cliente no tiene la serie de la ONU cargada (campo «Equipo» en su ficha).'}${d.port?` · Puerto/ID en la OLT: <b>${esc(d.port)}</b>`:''}</p>
    ${fresca?`<p class="small muted">Lectura reciente de la OLT. No hace falta medir.</p><details><summary class="small">Cargar una medida a mano</summary>${campo_}</details>`:campo_}
    ${d.sn?`<div class="stack"><button class="btn" type="button" id="sg-ahora">Leer ahora</button><p class="small muted" id="sg-lr">${d.port?'Pide la potencia a la OLT en este momento (tarda unos segundos), sin esperar la lectura automática.':'Esta ONU es nueva para la app (la lista de la OLT se actualiza dos veces por día): «Leer ahora» la busca directamente en la OLT y puede tardar unos 20 segundos.'}</p></div>`:''}
    <div class="actions"><button class="btn primary" type="button" id="sg-go">Guardar medida</button></div></div>`,
  onClose:()=>setTimeout(()=>{if(S.clientes.has(id))openClient(id);},0),
  onMount(box){
    const la=$('#sg-ahora',box);if(la)la.addEventListener('click',async()=>{
      const st=$('#sg-lr',box),n=await senalLeerAhora(id,box,{btn:la,st});
      if(n){st.className='small';st.innerHTML=`Lectura nueva: <span class="chip ${est(n.rx)}">${n.rx} dBm</span> · recién leída de la OLT${n.port?' · PON '+esc(n.port):''}`;SENAL.t=0;}
    });
    /* ONU que parecen ser de este cliente (nombre parecido en la OLT, o recién aparecidas si el cliente es nuevo): se confirma con un toque */
    const sg=$('#sg-sug',box);if(sg)NET.api('GET','/api/olt/sugerir/'+encodeURIComponent(id)).then(r=>{
      if(!box.isConnected||!r.sug||!r.sug.length)return;
      sg.innerHTML=`<div class="notice"><b>¿Es alguna de estas ONU?</b> Tocá la que corresponda para vincularla.</div><div class="list">${r.sug.map(o=>`<button class="btn" type="button" data-k="${esc(o.k)}" style="text-align:left"><b>${esc(o.name||'(sin nombre)')}</b> · ${o.port?'PON '+esc(o.port)+' · ':''}${o.rx!=null?o.rx+' dBm · ':''}<span class="mono">${esc(o.k)}</span><br><span class="small muted">${esc(o.motivo)}</span></button>`).join('')}</div>`;
      sg.addEventListener('click',async ev=>{const b=ev.target.closest('button[data-k]');if(!b)return;b.disabled=true;
        try{const v=await NET.api('POST','/api/olt/vincular',{cid:id,q:b.dataset.k});toast('ONU vinculada · puerto/ID '+(v.port||'?'));SENAL.t=0;closeModal();}
        catch(err){toast(err.message,'bad');b.disabled=false;}});
    }).catch(()=>{});
    const vb=$('#sg-vinc',box);if(vb)vb.addEventListener('click',async()=>{
      const q=$('#sg-sn',box).value;
      try{const r=await NET.api('POST','/api/olt/vincular',{cid:id,q});toast('ONU vinculada · puerto/ID '+(r.port||'?'));SENAL.t=0;closeModal();}
      catch(err){
        if(!/no está en la OLT/.test(String(err.message||''))){toast(err.message,'bad');return;}
        /* no está en la lista de la app: puede ser una ONU instalada hace un rato; se la busca directo en la OLT */
        const n=await senalLeerAhora(id,box,{btn:vb,st:$('#sg-vs',box),q:String(q).toUpperCase().replace(/[^A-Z0-9]/g,'')});
        if(n){toast('ONU vinculada · '+n.rx+' dBm · PON '+(n.port||'?'));SENAL.t=0;closeModal();}
      }
    });
    $('#sg-go',box).addEventListener('click',async()=>{
      const v=num($('#sg-rx',box).value);if(!(v<0)){toast('Escribí la potencia en dBm, en negativo (por ejemplo -22,5)','bad');return;}
      try{const r=await NET.api('POST','/api/olt/medida',{cid:id,rx:v});toast(r.mala?'Guardada: mala señal, se avisa a todos':'Medida guardada');SENAL.t=0;closeModal();}
      catch(err){toast(err.message,'bad');}
    });
  }});
}

/* ===== Nodos: estado y caídas de los routers de la red (solo quien administra; el técnico no ve esta pestaña) ===== */
VIEWS.nodos={
  mount(el){
    this.el=el;el.innerHTML='<div class="head-row"><h2>Nodos</h2><button class="btn small" type="button" id="nd-re">Actualizar</button></div><div id="nd-cuerpo" class="muted">Cargando…</div>';
    $('#nd-re',el).addEventListener('click',()=>this.recargar());this.recargar();
    clearInterval(this.iv);this.iv=setInterval(()=>{if(S.tab==='nodos'&&!document.hidden)this.recargar();else if(S.tab!=='nodos')clearInterval(this.iv);},60e3);
  },
  update(){},
  async recargar(){
    const box=this.el&&$('#nd-cuerpo',this.el);if(!box)return;
    try{const c=await NET.api('GET','/api/caidas');box.className='';box.innerHTML=nodosHtml(c);}
    catch(err){box.textContent=err.network?'No se pudo conectar con el servidor.':err.message;}
  }
};
