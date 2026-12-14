/* ===== Consumo de los clientes (lo que bajan y suben) =====
   Un programa en la PC de la EMS lee los contadores de las colas de ADMIN02 y manda los totales por día. Acá se ven los que más consumen,
   quién se pasa todo el tiempo al límite de su plan y quién casi no usa. Solo para quien administra o la oficina (el técnico no la ve). */
const CONS={d:null,dias:30,q:'',orden:'bi'};
const fmtB=b=>{b=Number(b)||0;if(b>=1e12)return (b/1e12).toFixed(2).replace('.',',')+' TB';if(b>=1e9)return (b/1e9).toFixed(b>=1e11?0:1).replace('.',',')+' GB';return Math.round(b/1e6)+' MB';};
const consIp=ip=>{const m=/^(\d+\.\d+\.\d+)\./.exec(ip||'');return m?m[1]+'.x':'sin IP';};
function consMapaIp(){   /* IP → ficha (la ficha puede traer varias IP); la primera que la tiene */
  const m=new Map();
  for(const c of S.clientes.values())for(const ip of ipsDe(c))if(!m.has(ip))m.set(ip,c);
  return m;
}
function consClienteDe(f,mapa){
  if(!f.ip)return null;
  return (mapa||consMapaIp()).get(f.ip)||null;
}
function consFilas(d){
  const mapa=consMapaIp();
  return d.clientes.map(f=>{
    const c=consClienteDe(f,mapa),pl=c&&c.planId?S.planes.get(c.planId):null,prom=f.dias?f.bi/f.dias:0;
    return Object.assign({},f,{c,plan:pl?pl.nombre:'',mb:pl?Number(pl.bajada)||0:0,prom,subProm:f.dias?f.bo/f.dias:0});
  });
}
function consEtiqueta(f){
  if(f.mb&&f.pk>=f.mb*0.9&&f.dias>=3)return '<span class="chip warn">Llega al límite de su plan</span>';
  if(f.dias>=5&&f.prom<2e8)return '<span class="chip">Casi no usa</span>';
  return '';
}
function consSpark(u7){
  const max=Math.max(1,...u7);
  return `<svg viewBox="0 0 28 10" style="width:56px;height:20px" role="img" aria-label="Últimos 7 días">${u7.map((v,i)=>`<rect x="${i*4}" y="${10-Math.round(v/max*10)}" width="3" height="${Math.max(1,Math.round(v/max*10))}" rx=".6" fill="${v?'var(--accent,#0a7c7c)':'var(--line)'}"/>`).join('')}</svg>`;
}
const gb1=b=>(b/1e9).toFixed(1).replace('.',',');
function consArea(serie,col,alto,unidad){   /* área de los totales por día (GB): con escala, promedio y el último día marcado */
  const n=serie.length;if(n<2)return '<p class="small muted">Todavía hay muy pocos días para dibujar la gráfica.</p>';
  const gbs=serie.map(x=>x[col]/1e9),mx0=Math.max(...gbs),paso=mx0>400?200:mx0>200?100:mx0>80?50:mx0>40?20:mx0>16?10:5,top=Math.max(paso,Math.ceil(mx0/paso)*paso),W=366,H=alto,P=8,yv=v=>H+P-v/top*H,xv=i=>i*W/(n-1),avg=gbs.reduce((a,v)=>a+v,0)/n;
  const ln=gbs.map((v,i)=>(i?'L':'M')+xv(i).toFixed(1)+','+yv(v).toFixed(1)).join(' '),colr=col==='bi'?'var(--accent)':'var(--info)',gid='ag'+col;
  const marcas=[0,1,2,3,4,5].map(k=>Math.round(k*(n-1)/5));
  return `<svg viewBox="0 0 400 ${H+P+16}" style="width:100%;height:auto;display:block" role="img" aria-label="${col==='bi'?'Bajada':'Subida'} por día en GB. Promedio ${gb1(avg*1e9)} GB por día. Hoy ${gb1(gbs[n-1]*1e9)} GB.">
    <defs><linearGradient id="${gid}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${colr}" stop-opacity=".28"/><stop offset="1" stop-color="${colr}" stop-opacity=".02"/></linearGradient></defs>
    ${[0,1,2,3].map(k=>{const v=top*k/3,y=yv(v);return `<line x1="0" x2="${W}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--line)" stroke-width="1"${k?' stroke-dasharray="2 3"':''}/><text x="${W+4}" y="${(y+3).toFixed(1)}" font-size="9" fill="currentColor" opacity=".6">${Math.round(v)}</text>`;}).join('')}
    <path d="${ln} L${W},${yv(0)} L0,${yv(0)} Z" fill="url(#${gid})"/><path d="${ln}" fill="none" stroke="${colr}" stroke-width="2" stroke-linejoin="round"/>
    <line x1="0" x2="${W}" y1="${yv(avg).toFixed(1)}" y2="${yv(avg).toFixed(1)}" stroke="var(--ink)" stroke-width="1.1" stroke-dasharray="5 3" opacity=".55"/>
    <circle cx="${W}" cy="${yv(gbs[n-1]).toFixed(1)}" r="4" fill="var(--surface)" stroke="${colr}" stroke-width="2"/>
    ${serie.map((x,i)=>`<rect x="${(xv(i)-W/(n-1)/2).toFixed(1)}" y="0" width="${(W/(n-1)).toFixed(1)}" height="${H+P}" fill="transparent"><title>${x.d.slice(8)}/${x.d.slice(5,7)}: ${gb1(x[col])} GB</title></rect>`).join('')}
    ${marcas.map((i,k)=>`<text x="${xv(i).toFixed(1)}" y="${H+P+13}" font-size="9" fill="currentColor"${i===n-1?' font-weight="700"':' opacity=".6"'} text-anchor="${k===0?'start':i===n-1?'end':'middle'}">${i===n-1?'hoy':serie[i].d.slice(8)+'/'+serie[i].d.slice(5,7)}</text>`).join('')}</svg>
    <div class="gleg"><span><i style="background:${colr}"></i>${col==='bi'?'Bajada':'Subida'} (${unidad})</span><span><i style="background:var(--ink);height:2px;vertical-align:3px;opacity:.55"></i>Promedio ${gb1(avg*1e9)} GB</span></div>`;
}
/* ----- conexiones del router que no están cargadas como cliente -----
   Una cola de ADMIN02 con consumo pero sin ninguna ficha con esa IP. Se resuelve en dos toques: crear el cliente (con la IP y el nombre ya puestos)
   o decir de qué ficha es (la ficha se queda con la IP). Lo que no es un cliente (un enlace de la red) se puede ocultar en este equipo. */
const CN_IGN_KEY='yapur_cn_ocultas';
const cnOcultas=()=>{try{const l=JSON.parse(localStorage.getItem(CN_IGN_KEY)||'[]');return new Set(Array.isArray(l)?l:[]);}catch(e){return new Set();}};
/* conexiones que NO son clientes (un servidor, un enlace…): las anota el administrador para todos los equipos, con qué son (ajustes.redOcultas = {ip:{n,nota}}) */
const cnRed=()=>S.ajustes&&S.ajustes.redOcultas&&typeof S.ajustes.redOcultas==='object'?S.ajustes.redOcultas:{};
const cnOcultar=(ip,si)=>{try{const s=cnOcultas();si?s.add(ip):s.delete(ip);localStorage.setItem(CN_IGN_KEY,JSON.stringify([...s]));}catch(e){}};
const cnPuedeEditar=()=>can('editarClientes');
/* «Municipalidad Dante-378» / «MUNICIPALIDAD DANTE» → «Municipalidad Dante» */
function cnNombreLimpio(n){
  let t=String(n||'').replace(/[-_ ]\d{1,4}$/,'').replace(/_/g,' ').replace(/\s+/g,' ').trim();
  if(t&&t===t.toUpperCase())t=t.toLowerCase().replace(/(^|\s)(\S)/g,(m,a,b)=>a+b.toUpperCase());
  return t;
}
const cnTecDe=ip=>/^192\.168\.10[0-3]\./.test(ip)?'wireless':/^10\.20\./.test(ip)?'fibra':'';
const CN_POCO=new Set(['esuco','municipalidad','municipal','posta','casa','libre','nuevo','oficina','dpto','depto','del','las','los','con','sin']);
function cnEdit(a,b){   /* distancia de edición, cortando si ya pasó de 2 */
  if(Math.abs(a.length-b.length)>2)return 3;
  let prev=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){const cur=[i];for(let j=1;j<=b.length;j++)cur[j]=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));prev=cur;}
  return prev[b.length];
}
function cnParecidas(nombre,conIp){   /* fichas SIN IP (o, con conIp, las que ya tienen otra IP: el cliente cambió de IP, por ejemplo de antena a fibra) que se parecen al nombre de la conexión, las más parecidas primero */
  const tok=t=>norm(t).replace(/[^a-z ]/g,' ').split(/\s+/).filter(w=>w.length>=3);
  const tq=tok(cnNombreLimpio(nombre)),fq=tq.filter(a=>!CN_POCO.has(a)),out=[];
  if(!fq.length||(fq.length===1&&fq[0].length<5))return out;   /* un solo nombre corto («Jose») parece a cualquiera: no se sugiere */
  const igual=(a,b)=>a===b||(a.length>=4&&b.startsWith(a))||(b.length>=4&&a.startsWith(b))||(a.length>=5&&b.length>=5&&cnEdit(a,b)<=(a.length>=8?2:1));   /* Santi/Santiago, Velloso/Veloso */
  const piden=Math.min(2,fq.length);   /* con dos palabras fuertes o más tienen que coincidir dos: un apellido o un nombre solos dan falsas coincidencias */
  for(const c of S.clientes.values()){
    if(!!c.ip!==!!conIp||c.estado==='baja')continue;
    const tc=tok(c.nombre);let fuertes=0,pts=0;
    for(const a of tq){
      if(!tc.some(b=>igual(a,b)))continue;
      if(CN_POCO.has(a))pts+=.4;else{pts+=2;fuertes++;}
    }
    if(fuertes>=piden)out.push({c,pts});
  }
  return out.sort((x,y)=>y.pts-x.pts).slice(0,conIp?2:3).map(x=>x.c);
}
function cnSinCliente(f){return f.filter(x=>!x.c&&x.ip).sort((a,b)=>b.bi-a.bi);}
/* colas viejas: IP que una ficha tuvo antes de migrar (antena ↔ fibra) y que ya no usa; la cola sigue en el router hasta que alguien la borre */
function cnMapaViejas(){
  const m=new Map();
  for(const c of S.clientes.values()){
    if(c.estado==='baja'||!Array.isArray(c.migraciones))continue;
    const act=new Set(ipsDe(c));
    for(const g of c.migraciones)for(const ip of String(g&&g.ipAnt||'').split(/[\s,;\/]+/).filter(Boolean))if(!act.has(ip)&&!m.has(ip))m.set(ip,c);
  }
  /* cambió de nodo sin cambiar de tecnología (antena → antena): lo anota el administrador en los ajustes compartidos, con el id de la ficha */
  for(const [ip,r] of Object.entries(cnRed())){const c=r&&r.cid?S.clientes.get(r.cid):null;if(c&&c.estado!=='baja'&&!m.has(ip)&&!ipsDe(c).includes(ip))m.set(ip,c);}
  return m;
}
function cnHtml(f){
  const todas=cnSinCliente(f),mv=cnMapaViejas();
  return cnHtmlSin(todas.filter(x=>!mv.has(x.ip)))+cnHtmlViejas(todas.filter(x=>mv.has(x.ip)),mv);
}
function cnHtmlViejas(lista,mv){
  if(!lista.length)return '';
  const fila=x=>{const c=mv.get(x.ip);
    return `<div class="cn-sc" data-ip="${esc(x.ip)}" style="padding:10px 0;border-top:1px solid var(--line)">
      <div class="between"><div style="min-width:0"><b>${esc(cnNombreLimpio(x.n)||x.n)}</b><div class="small muted"><span class="mono">${esc(x.ip)}</span> · ${x.bi<1e9?'casi sin uso':'baja '+fmtB(x.bi/Math.max(1,x.dias))+' al día (promedio de la semana)'}</div>
      <div class="small">Ahora: <b>${esc(c.nombre)}</b> (<span class="mono">${esc(ipsDe(c).join(', ')||'—')}</span>)</div></div>
      <div class="actions start" style="gap:6px;flex-wrap:wrap"><button class="btn small ghost" type="button" data-sc="ficha" data-cid="${esc(c.id)}">Ver ficha</button>${isAdmin()&&x.ip in cnRed()?'<button class="btn small ghost" type="button" data-sc="red-quitar">Volver a mostrar</button>':''}</div></div></div>`;};
  return `<div class="card" id="cn-cv-card"><details><summary style="cursor:pointer"><b>${lista.length} ${lista.length===1?'cola vieja de un cliente que ya migró o cambió de nodo':'colas viejas de clientes que ya migraron o cambiaron de nodo'}</b></summary>
    <p class="small muted" style="margin:6px 0 0">Esa gente ya tiene su IP nueva en la ficha (pasó a fibra o a otro nodo); estas colas quedaron en el router. Cuando quieras, borralas ahí (la app no toca el router).</p>
    <div>${lista.map(fila).join('')}</div></details></div>`;
}
function cnHtmlSin(lista){
  if(!lista.length)return '';
  const ocu=cnOcultas(),red=cnRed(),delaRed=lista.filter(x=>x.ip in red),resto=lista.filter(x=>!(x.ip in red));
  const ver=resto.filter(x=>!ocu.has(x.ip)),tapadas=resto.length-ver.length;
  if(!ver.length&&!tapadas&&!delaRed.length)return '';
  const edit=cnPuedeEditar(),conTrafico=ver.filter(x=>x.bi>=1e9).length;
  const fila=x=>{
    const sug=edit?cnParecidas(x.n):[],yaTiene=edit?cnParecidas(x.n,true):[],poco=x.bi<1e9;
    return `<div class="cn-sc" data-ip="${esc(x.ip)}" style="padding:10px 0;border-top:1px solid var(--line)">
      <div class="between"><div style="min-width:0"><b>${esc(cnNombreLimpio(x.n)||x.n)}</b><div class="small muted"><span class="mono">${esc(x.ip)}</span> · ${poco?'casi sin uso':'baja '+fmtB(x.bi/Math.max(1,x.dias))+' al día'}</div></div></div>
      ${edit?`<div class="actions start" style="margin-top:6px;flex-wrap:wrap;gap:6px">
        <button class="btn small primary" type="button" data-sc="crear">Crear cliente</button>
        ${sug.map(c=>`<button class="btn small" type="button" data-sc="pone" data-cid="${esc(c.id)}">Es «${esc(c.nombre)}»</button>`).join('')}
        ${yaTiene.map(c=>`<button class="btn small" type="button" data-sc="mismo" data-cid="${esc(c.id)}">Ya es cliente: «${esc(c.nombre)}» (${esc(ipsDe(c).join(', '))})${cnPago(c)}</button>`).join('')}
        <button class="btn small ghost" type="button" data-sc="otra">Es otra ficha…</button>
        <button class="btn small ghost" type="button" data-sc="ocultar">No es un cliente</button></div>`:''}</div>`;
  };
  const redHtml=delaRed.length?`<div style="${ver.length||tapadas?'margin-top:10px;padding-top:6px;border-top:1px solid var(--line)':''}"><div class="small muted"><b>Equipos de la red (no son clientes)</b></div>${delaRed.map(x=>{const r=red[x.ip]||{};return `<div class="cn-sc between" data-ip="${esc(x.ip)}" style="padding:6px 0"><div class="small" style="min-width:0"><b>${esc(r.n||cnNombreLimpio(x.n)||x.n)}</b> · <span class="mono">${esc(x.ip)}</span>${r.nota?' · '+esc(r.nota):''}</div>${isAdmin()?'<button class="btn small ghost" type="button" data-sc="red-quitar">Volver a mostrar</button>':''}</div>`;}).join('')}</div>`:'';
  return `<div class="card" id="cn-sc-card">${ver.length||tapadas?`<details${ver.length&&ver.length<=12?' open':''}><summary style="cursor:pointer"><b>${ver.length} ${ver.length===1?'conexión del router sin cliente':'conexiones del router sin cliente'}</b> <span class="small muted">${conTrafico} con tráfico</span></summary>
    <p class="small muted" style="margin:6px 0 0">Consumen internet pero no hay ninguna ficha con su IP. Cargalas como clientes o decí de qué ficha son.</p>
    <div>${ver.map(fila).join('')}</div>
    ${tapadas?`<p class="small muted" style="margin:8px 0 0">${tapadas} ${tapadas===1?'oculta':'ocultas'} en este equipo. <a href="#" data-sc="mostrar">Mostrarlas</a></p>`:''}
</details>`:''}${redHtml}</div>`;
}
/* «No es un cliente»: el administrador lo anota para todos (y puede decir qué es, por ejemplo «Servidor Multimedia»); quien no es administrador lo oculta solo en su equipo */
function cnAbrirRed(x){
  const nom=(cnNombreLimpio(x.n)||x.n).slice(0,60);
  openModal({title:'No es un cliente',html:`<div class="stack">
    <p class="hint">«${esc(nom)}» (<span class="mono">${esc(x.ip)}</span>) deja de figurar como conexión sin cliente en todos los equipos. Podés volver a mostrarla cuando quieras.</p>
    <div class="field"><label for="cn-red-nota">¿Qué es? (opcional)</label><input id="cn-red-nota" maxlength="80" autocomplete="off" placeholder="Servidor Multimedia, enlace, router…"></div>
    <div class="actions start"><button class="btn primary" type="button" id="cn-red-ok">Guardar</button><button class="btn ghost" type="button" data-close>Cancelar</button></div></div>`,
    onMount(el){$('#cn-red-ok',el).addEventListener('click',()=>{const nota=$('#cn-red-nota',el).value.trim().slice(0,80);closeModal();cnRedGuardar(x.ip,{n:nom,nota});});}});
}
async function cnRedGuardar(ip,v,msg){
  try{
    const r=Object.assign({},cnRed());if(v)r[ip]=v;else delete r[ip];
    await saveAjustes({redOcultas:Object.keys(r).length?r:null});
    S.ajustes=Object.assign({},S.ajustes,{redOcultas:Object.keys(r).length?r:null});
    if(VIEWS.consumo&&VIEWS.consumo.pintar)VIEWS.consumo.pintar();
    toast(v?(msg||'Listo: ya no figura como cliente en ningún equipo'):'Vuelve a figurar en la lista');
  }catch(err){dbError(err);}
}
async function cnPonerIp(c,ip,nombreRouter){
  if(!cnPuedeEditar())return toast('Tu perfil no puede editar clientes','bad');
  if([...S.clientes.values()].some(x=>x.ip===ip&&x.id!==c.id))return toast('Esa IP ya está en otra ficha','bad');
  if(c.ip&&c.ip!==ip&&!await askConfirm(`${c.nombre} ya tiene la IP ${c.ip}. ¿Cambiarla por ${ip}?`,'Cambiar IP'))return;
  if(!c.ip&&!await askConfirm(`La conexión «${cnNombreLimpio(nombreRouter)||nombreRouter}» (${ip}) es de ${c.nombre}: la ficha se queda con esa IP y empieza a mostrar su consumo.`,'Poner la IP'))return;
  try{
    const patch={ip};if(!c.tec){const t=cnTecDe(ip);if(t)patch.tec=t;}
    await saveClient(c,patch);
    S.clientes.set(c.id,Object.assign({},c,patch,{mod:Date.now()}));dataChanged('clientes');
    toast('IP puesta a '+c.nombre);
  }catch(err){dbError(err);}
}
/* cómo está de pagos (solo para quien cobra; el técnico no ve pagos) */
function cnPagoChip(c){
  if(!can('cobrar')||soloCampo())return '';
  try{const d=deudaDe(c);return d.total>0?`<span class="chip bad">Debe ${esc(fmtMoney(d.total))}</span>`:'<span class="chip ok">Al día</span>';}catch(e){return '';}
}
const cnPago=c=>{if(!can('cobrar')||soloCampo())return '';try{return deudaDe(c).total>0?' · debe':' · al día';}catch(e){return '';}};
/* la ficha ya existe con otra IP: sumarle esta (el cliente tiene las dos) */
async function cnSumarIp(c,ip){
  if(!cnPuedeEditar())return toast('Tu perfil no puede editar clientes','bad');
  const oc=ipOcupada(ip,c.id);if(oc)return toast('Esa IP ya está en '+oc.c.nombre,'bad');
  const ips=ipsDe(c);if(ips.includes(ip))return;
  try{
    const patch={ip:ips.concat(ip).join(', ')};
    await saveClient(c,patch);
    S.clientes.set(c.id,Object.assign({},c,patch,{mod:Date.now()}));dataChanged('clientes');
    toast(c.nombre+' ahora tiene '+patch.ip);
  }catch(err){dbError(err);}
}
/* la conexión es la cola vieja de un cliente que ya migró: se anota en su historial de migraciones (IP de antes y de ahora) y esa cola deja de figurar como «sin cliente» */
async function cnAnotarMigracion(c,x,t){
  if(!cnPuedeEditar())return toast('Tu perfil no puede editar clientes','bad');
  try{
    const mig={f:todayStr(),ts:Date.now(),de:t.de,a:t.a,ipAnt:x.ip,ip:ipsDe(c).join(', ').slice(0,80),obs:'Anotada desde las conexiones del router sin cliente'};
    const patch={migraciones:(Array.isArray(c.migraciones)?c.migraciones:[]).concat([mig])};if(!c.tec)patch.tec=t.a;
    await saveClient(c,patch);
    S.clientes.set(c.id,Object.assign({},c,patch,{mod:Date.now()}));dataChanged('clientes');
    toast('Listo: la cola '+x.ip+' quedó como la vieja de '+c.nombre);
  }catch(err){dbError(err);}
}
/* una conexión del router que se parece a una ficha que ya tiene IP: se ve la ficha (plan, domicilio, si pagó) y se decide sin volver a cargar nada */
function cnAbrirMismo(x,c){
  const pl=c.planId?S.planes.get(c.planId):null,ips=ipsDe(c),nom=cnNombreLimpio(x.n)||x.n;
  const dato=[pl?pl.nombre:'',c.dir||'',c.tel||'',c.estado==='suspendido'?'Suspendido':''].filter(Boolean).map(esc).join(' · ');
  /* la IP de la conexión es de otra tecnología que la de la ficha (antena ↔ fibra): es la cola que dejó al migrar */
  const tV=cnTecDe(x.ip),tN=cnTecDe(ips[0]||''),tMig=tV&&tN&&tV!==tN?{de:tV,a:tN}:null;
  /* misma tecnología y la ficha ya tiene otra IP: puede ser que se mudó o cambió de nodo y esta IP quedó libre (solo el administrador, se guarda en los ajustes) */
  const nodo=!tMig&&isAdmin()&&ips.length>0&&!ips.includes(x.ip),poco=x.bi<1e9;
  openModal({title:'Ya es cliente: '+c.nombre,html:`<div class="stack">
    <p class="hint">La conexión «${esc(nom)}» (<span class="mono">${esc(x.ip)}</span>) se parece a esta ficha, que ya tiene otra IP.</p>
    <div class="card flat"><div class="between"><b>${esc(c.nombre)}</b>${cnPagoChip(c)}</div>
      ${dato?`<div class="small muted">${dato}</div>`:''}
      <div class="small">IP de la ficha: <span class="mono">${esc(ips.join(', ')||'—')}</span></div></div>
    <div class="actions start" style="flex-wrap:wrap;gap:6px">
      ${tMig?`<button class="btn primary" type="button" id="cn-mm-mig">Ya pasó a ${tMig.a==='fibra'?'fibra':'antena'}: es su cola vieja</button>`:''}
      ${nodo&&poco?'<button class="btn primary" type="button" id="cn-mm-vieja">Cambió de nodo: es su cola vieja</button>':''}
      <button class="btn${tMig||(nodo&&poco)?'':' primary'}" type="button" id="cn-mm-suma">Es el mismo: sumar ${esc(x.ip)}</button>
      ${nodo&&!poco?'<button class="btn" type="button" id="cn-mm-vieja">Cambió de nodo: es su cola vieja</button>':''}
      <button class="btn" type="button" id="cn-mm-cambia">Cambiarle la IP por ${esc(x.ip)}</button>
      <button class="btn ghost" type="button" id="cn-mm-ficha">Abrir la ficha</button>
      <button class="btn ghost" type="button" data-close>Cancelar</button></div></div>`,
    onMount(el){
      const mg=$('#cn-mm-mig',el);if(mg)mg.addEventListener('click',()=>{closeModal();cnAnotarMigracion(c,x,tMig);});
      const vj=$('#cn-mm-vieja',el);if(vj)vj.addEventListener('click',()=>{closeModal();cnRedGuardar(x.ip,{n:nom.slice(0,60),nota:'Cola vieja de '+c.nombre.slice(0,50),cid:c.id},'Listo: la cola '+x.ip+' quedó como la vieja de '+c.nombre);});
      $('#cn-mm-suma',el).addEventListener('click',()=>{closeModal();cnSumarIp(c,x.ip);});
      $('#cn-mm-cambia',el).addEventListener('click',()=>{closeModal();cnPonerIp(c,x.ip,x.n);});
      $('#cn-mm-ficha',el).addEventListener('click',()=>{closeModal();openClient(c.id);});
    }});
}
function cnAbrirOtra(x){
  openModal({title:'¿De qué ficha es «'+(cnNombreLimpio(x.n)||x.n)+'»?',html:`<p class="hint">IP ${esc(x.ip)}. Buscá la ficha por nombre: aparecen también las que ya tienen otra IP.</p><div id="cn-pick"></div><div class="actions"><button class="btn ghost" type="button" data-close>Cancelar</button></div>`,
    onMount(el){
      const p=mountClientPicker($('#cn-pick',el),{placeholder:'Buscar la ficha por nombre',filter:c=>c.estado!=='baja',onPick:c=>{closeModal();if(c.ip)cnAbrirMismo(x,c);else cnPonerIp(c,x.ip,x.n);}});
      setTimeout(()=>p.focus(),50);
    }});
}
function consHtml(d){
  const f=consFilas(d);
  if(!f.length)return `<div class="card"><p>Todavía no llegan mediciones de consumo.</p><p class="small muted">Para medirlo, el programa que corre en la PC de la EMS tiene que estar instalado («Consumo clientes YAPUR»). El primer dato aparece en la primera hora.</p></div>`;
  const tot=f.reduce((a,x)=>a+x.bi,0),tots=f.reduce((a,x)=>a+x.bo,0),dd=Math.max(1,...f.map(x=>x.dias));
  const redes=new Map();for(const x of f){const k=consIp(x.ip),r=redes.get(k)||{k,n:0,bi:0,pk:0};r.n++;r.bi+=x.bi;redes.set(k,r);}
  const rl=[...redes.values()].sort((a,b)=>b.bi-a.bi);
  const q=CONS.q.trim().toLowerCase(),vis=f.filter(x=>!q||(x.n+' '+x.ip).toLowerCase().includes(q)).sort((a,b)=>CONS.orden==='pk'?b.pk-a.pk:CONS.orden==='nom'?a.n.localeCompare(b.n):b.bi-a.bi);
  const lim=f.filter(x=>x.mb&&x.pk>=x.mb*0.9&&x.dias>=3).length,poco=f.filter(x=>x.dias>=5&&x.prom<2e8).length;
  const se=d.serie||[],pico=se.length?se.reduce((m,x)=>x.bi>m.bi?x:m,se[0]):null,hoyBi=se.length?se[se.length-1].bi:0,avgBi=se.length?se.reduce((a,x)=>a+x.bi,0)/se.length:0;
  let h=`<div class="gk g2 big"><div class="gt"><b>${f.length}</b><span>clientes medidos</span></div><div class="gt"><b>${fmtB(tot/f.length/dd)}</b><span>promedio por cliente al día</span></div><div class="gt"><b style="color:var(--accent)">${fmtB(tot)}</b><span>bajaron en total</span></div><div class="gt"><b style="color:var(--info)">${fmtB(tots)}</b><span>subieron en total</span></div></div>
    ${lim||poco?`<p class="small" style="margin:0">${lim?`<span class="chip warn">${lim} llegan al límite de su plan</span> `:''}${poco?`<span class="chip">${poco} casi no usan</span>`:''}</p>`:''}
    ${cnHtml(f)}`;
  if(se.length>1)h+=`<div class="card"><div class="between"><h3 style="margin:0">Tráfico por día</h3><span class="small muted">GB de todos los clientes</span></div>${consArea(se,'bi',118,'GB')}<p class="small muted" style="margin:6px 0 0">${pico&&pico.d===se[se.length-1].d?'Hoy fue el día de mayor bajada del período':'Mayor bajada: el '+pico.d.slice(8)+'/'+pico.d.slice(5,7)+' ('+gb1(pico.bi)+' GB)'}. Promedio ${gb1(avgBi)} GB por día.</p>
    <div style="border-top:1px solid var(--line);margin-top:10px;padding-top:8px"><div class="between"><b class="small">Subida</b><span class="small muted">hoy ${gb1(se[se.length-1].bo)} GB</span></div>${consArea(se,'bo',50,'GB')}</div></div>`;
  const maxr=Math.max(1,...rl.map(r=>r.bi));
  h+=`<div class="card"><div class="between"><h3 style="margin:0">Por red</h3><span class="small muted">Bajada del período</span></div><div style="margin-top:4px">${rl.map(r=>`<div class="gnet"><span><b class="mono small">${esc(r.k)}</b><br><span class="small muted">${r.n} ${r.n===1?'cliente':'clientes'}</span></span><div class="gtrk"><i style="width:${Math.max(2,Math.round(r.bi/maxr*100))}%"></i></div><span style="text-align:right"><b>${fmtB(r.bi)}</b><br><span class="small muted">${Math.round(r.bi/Math.max(1,tot)*100)} %</span></span></div>`).join('')}</div><p class="small muted" style="margin:6px 0 0">${rl.length>1?'La red '+esc(rl[0].k)+' concentra el '+Math.round(rl[0].bi/Math.max(1,tot)*100)+' % del tráfico. ':''}Sirve para ver en qué red se concentra antes de que se sature.</p></div>`;
  h+=`<div class="card"><div class="between"><h3 style="margin:0">Clientes</h3><div><select id="cn-ord"><option value="bi"${CONS.orden==='bi'?' selected':''}>Más consumo</option><option value="pk"${CONS.orden==='pk'?' selected':''}>Mayor pico</option><option value="nom"${CONS.orden==='nom'?' selected':''}>Nombre</option></select></div></div>
    <input id="cn-q" placeholder="Buscar por nombre o IP…" autocomplete="off" value="${esc(CONS.q)}" style="margin:8px 0">
    <div>${vis.slice(0,120).map(x=>{const pc=x.mb?Math.min(100,Math.round(x.pk/x.mb*100)):0,col=pc>=90?'var(--warn)':'var(--accent)';return `<div class="cn-row" data-k="${esc(x.k)}" style="padding:10px 0;border-top:1px solid var(--line);cursor:pointer"><div class="between"><div style="min-width:0"><b>${esc(x.c?x.c.nombre:x.n)}</b><div class="small muted">Baja ${fmtB(x.prom)} al día · sube ${fmtB(x.subProm)}${x.c?'':' · <i>sin cliente con esa IP</i>'}</div></div>${consSpark(x.u7)}</div>${x.mb?`<div class="gmeter"><i style="width:${pc}%;background:${col}"></i><u></u></div><div class="between small"><span class="muted">Pico <b style="color:var(--ink)">${x.pk}</b> de ${x.mb} Mbps (${pc} %)${x.plan?' · '+esc(x.plan):''}</span>${consEtiqueta(x)}</div>`:`<div class="small muted">Pico ${x.pk} Mbps · sin plan asignado ${consEtiqueta(x)}</div>`}</div>`;}).join('')||'<p class="muted small">Ningún cliente coincide.</p>'}</div>
    ${vis.length>120?`<p class="small muted">Se muestran los primeros 120 de ${vis.length}: usá el buscador.</p>`:''}</div>
    <p class="small muted">La bajada es lo que descargó el cliente de internet y la subida lo que mandó. El pico es la velocidad más alta medida en un tramo de 5 minutos. La marca negra de la barra es el 90 % de la velocidad del plan. «Llega al límite» significa que en algún tramo usó el 90% o más de la velocidad de su plan.</p>`;
  return h;
}
/* ----- «En línea» / «Sin respuesta» en la tarjeta del cliente (lista de Clientes) -----
   Sale del ping a la IP de cada cliente que hace el programa del contenedor. Se pide la lista de ids (liviana, el servidor la tiene en memoria) y se renueva cada 90 segundos mientras
   está abierta la lista. Si el programa dejó de avisar hace más de 15 minutos no se muestra nada: un «En línea» viejo engaña. */
const ONL={d:null,next:0,pide:false,t:0};
function onlinePedir(){
  if(ONL.pide||Date.now()<ONL.next)return;
  ONL.pide=true;
  const repintar=()=>{try{if(S.tab==='clientes'&&VIEWS.clientes)VIEWS.clientes.update();}catch(e){}};
  NET.api('GET','/api/clientes/online',undefined,{noKick:true,timeout:10000}).then(d=>{
    const u=d.onu||{};
    ONL.d={on:new Set(d.on||[]),off:new Map(d.off||[]),visto:d.visto||0,ahora:d.ahora||Date.now(),uOn:new Set(u.on||[]),uOff:new Map(u.off||[]),uVisto:u.visto||0,tOn:new Set((d.tr&&d.tr.on)||[]),tOff:new Map((d.tr&&d.tr.off)||[])};ONL.next=Date.now()+85e3;ONL.pide=false;repintar();
    if(!ONL.t)ONL.t=setTimeout(()=>{ONL.t=0;if(S.tab==='clientes')onlinePedir();},90e3);
  }).catch(()=>{ONL.next=Date.now()+60e3;ONL.pide=false;});
}
const onlineVigente=()=>!!ONL.d&&ONL.d.visto&&Date.now()-ONL.d.visto<15*6e4;
/* Clientes que no contestan ping (router con el ping apagado): se mira si pasa tráfico por su cola en ADMIN02 (el programa de consumo ya la lee cada 5 minutos) y, para caídas largas, la ONU.
   Para el que mira es lo mismo: «En línea» o «Sin respuesta». Si es por falta de tráfico (no es una caída confirmada: un router prendido casi siempre mueve algo, pero no siempre) el chip va en amarillo.
   La ONU la lee la OLT solo 2 veces por día: «ONU caída» sirve para cortes largos (vale hasta 14 h después de la lectura) y «ONU en línea» solo los 40 minutos que siguen a la lectura. */
const onuCaidaVig=()=>!!ONL.d&&ONL.d.uVisto&&Date.now()-ONL.d.uVisto<14*36e5;
const onuEnLineaVig=()=>!!ONL.d&&ONL.d.uVisto&&Date.now()-ONL.d.uVisto<40*6e4;
const onlinePing=c=>onlineVigente()&&(ONL.d.on.has(c.id)||ONL.d.off.has(c.id));
const onlineTrafico=c=>onlineVigente()&&(ONL.d.tOn.has(c.id)||ONL.d.tOff.has(c.id));
const onlineSinResp=c=>c.estado!=='baja'&&((onlineVigente()&&(ONL.d.off.has(c.id)||ONL.d.tOff.has(c.id)))||(!onlinePing(c)&&!onlineTrafico(c)&&onuCaidaVig()&&ONL.d.uOff.has(c.id)));
function onlineChip(c){
  if(c.estado==='baja')return '';
  if(onlineVigente()){
    if(ONL.d.off.has(c.id))return `<span class="chip bad" title="Sin respuesta al ping desde ${esc(cdFecha(ONL.d.off.get(c.id)))}">Sin respuesta · hace ${esc(cdDur(Date.now()-ONL.d.off.get(c.id)))}</span>`;
    if(ONL.d.on.has(c.id))return '<span class="chip ok">En línea</span>';
    if(ONL.d.tOff.has(c.id))return `<span class="chip warn" title="Este cliente no contesta ping y por su cola en ADMIN02 no pasa tráfico desde ${esc(cdFecha(ONL.d.tOff.get(c.id)))}: probablemente está apagado o sin conexión, pero no es una caída confirmada (amarillo).">Sin respuesta · hace ${esc(cdDur(Date.now()-ONL.d.tOff.get(c.id)))}</span>`;
    if(ONL.d.tOn.has(c.id))return '<span class="chip ok" title="Este cliente no contesta ping, pero pasa tráfico por su cola en ADMIN02 (se mira cada 5 minutos): está conectado.">En línea</span>';
  }
  if(onuCaidaVig()&&ONL.d.uOff.has(c.id))return `<span class="chip bad" title="La ONU está sin conexión con la OLT desde ${esc(cdFecha(ONL.d.uOff.get(c.id)))} (según la lectura de la OLT de hace ${esc(cdDur(Date.now()-ONL.d.uVisto))}, que se hace 2 veces por día). Este cliente no contesta ping.">ONU caída · hace ${esc(cdDur(Date.now()-ONL.d.uOff.get(c.id)))}</span>`;
  if(onuEnLineaVig()&&ONL.d.uOn.has(c.id))return '<span class="chip ok" title="La ONU está conectada a la OLT. Este cliente no contesta ping: no se sabe si su router navega.">ONU en línea</span>';
  return '';
}
/* ----- consumo y señal en la tarjeta del cliente (lista de Clientes) -----
   Se pide una sola vez el resumen de 7 días y se renueva cada 10 minutos como mucho (el programa de la EMS lo actualiza una vez por hora);
   se cruza con cada cliente por IP. La señal sale de la misma lectura que la app ya baja cada 15 minutos para la pestaña Señal: no suma pedidos. */
const CCARD={por:null,next:0,pide:false,senPide:false,sen:null,senSrc:null};
const consCardVe=()=>can('red')&&S.role!=='tecnico';   /* igual que la pestaña Consumo: el técnico no lo ve */
function consCardPedir(){
  const repintar=()=>{try{if(S.tab==='clientes'&&VIEWS.clientes)VIEWS.clientes.update();}catch(e){}};
  if(consCardVe()&&!CCARD.pide&&Date.now()>=CCARD.next){
    CCARD.pide=true;
    NET.api('GET','/api/consumo?dias=7').then(d=>{
      const m=new Map();for(const f of (d&&d.clientes)||[])if(f.ip&&f.dias)m.set(f.ip,f);
      CCARD.por=m;CCARD.next=Date.now()+10*60e3;CCARD.pide=false;repintar();
    }).catch(()=>{CCARD.next=Date.now()+60e3;CCARD.pide=false;});
  }
  if(can('red')&&!SENAL.d&&!CCARD.senPide){CCARD.senPide=true;senalCargar().then(repintar).catch(()=>{});}
  if(CCARD.senSrc!==SENAL.d){CCARD.senSrc=SENAL.d;CCARD.sen=new Map(((SENAL.d&&SENAL.d.lista)||[]).filter(o=>o.cid&&o.rx!=null).map(o=>[o.cid,o]));}
}
function consCardDatos(c){   /* lo que se sabe de este cliente: {sen, f, mb, prom, et} (cada parte puede faltar) */
  const sen=can('red')&&CCARD.sen?CCARD.sen.get(c.id)||null:null,f=consCardVe()&&CCARD.por&&c.ip?CCARD.por.get(c.ip)||null:null;
  if(!sen&&!f)return null;
  let mb=0,prom=0,et='';
  if(f){const pl=c.planId?S.planes.get(c.planId):null;mb=pl?Number(pl.bajada)||0:0;prom=f.bi/f.dias;et=consEtiqueta({mb,pk:f.pk,dias:f.dias,prom});}
  return {sen,f,mb,prom,et};
}
const consCardLim=c=>{const d=c.estado!=='baja'?consCardDatos(c):null;return !!d&&/límite/.test(d.et);};   /* llega al límite de su plan: la misma regla de la pestaña Consumo */
const consCardRx=rx=>rx.toFixed(1).replace('.',',');   /* siempre con un decimal: -31,0 y no -31 */
function consCardChips(c){
  const d=consCardDatos(c);if(!d)return '';
  return (d.sen?`<span class="chip bad">Señal ${consCardRx(d.sen.rx)} dBm</span>`:'')+d.et;
}
function consCardLinea(c){
  const d=consCardDatos(c);if(!d||!d.f)return '';
  const f=d.f;
  return `<div class="cstat">${consSpark(f.u7)}<span><b>${fmtB(d.prom)}</b> por día</span></div>`;
}
async function consDetalle(k,nombre,mb){
  let r;try{r=await NET.api('GET','/api/consumo/cliente?'+(/^\d/.test(k)?'ip=':'n=')+encodeURIComponent(k));}catch(err){toast(err.message,'bad');return;}
  const dias=(r.dias||[]).slice().reverse(),fd=d=>d.slice(8)+'/'+d.slice(5,7);
  if(!dias.length){openModal({title:'Consumo · '+nombre,html:'<div class="stack"><p class="muted">Todavía no hay datos de este cliente.</p><div class="actions"><button class="btn ghost" type="button" data-close>Cerrar</button></div></div>'});return;}
  const n=dias.length,mxg=Math.max(...dias.map(x=>x.bi))/1e9,paso=mxg>40?20:mxg>16?10:mxg>8?5:2,top=Math.max(paso*2,Math.ceil(mxg/paso)*paso),H=118,P=8,W=366,bw=W/n,yv=v=>H+P-v/top*H;
  const avgBi=dias.reduce((a,x)=>a+x.bi,0)/n,avgBo=dias.reduce((a,x)=>a+x.bo,0)/n,pkMax=Math.max(...dias.map(x=>x.pk)),mx=dias.reduce((m,x)=>x.bi>m.bi?x:m,dias[0]);
  const marcas=[0,Math.round((n-1)/2),n-1].filter((v,i,a)=>a.indexOf(v)===i);
  const eje=marcas.map(i=>`<text x="${(i*bw+bw/2).toFixed(1)}" y="${H+P+13}" font-size="9" fill="currentColor"${i===n-1?' font-weight="700"':' opacity=".6"'} text-anchor="${i===0?'start':i===n-1?'end':'middle'}">${i===n-1?'hoy':fd(dias[i].d)}</text>`).join('');
  const barras=`<svg viewBox="0 0 400 ${H+P+16}" style="width:100%;height:auto;display:block" role="img" aria-label="Bajada y subida por día en GB. Promedio ${gb1(avgBi)} GB de bajada por día.">${[0,1,2,3].map(q=>{const v=top*q/3,y=yv(v);return `<line x1="0" x2="${W}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--line)" stroke-width="1"${q?' stroke-dasharray="2 3"':''}/><text x="${W+4}" y="${(y+3).toFixed(1)}" font-size="9" fill="currentColor" opacity=".6">${Math.round(v)}</text>`;}).join('')}${dias.map((x,i)=>{const h=Math.max(1,x.bi/1e9/top*H),h2=Math.max(1,x.bo/1e9/top*H),bx=i*bw+Math.min(2,bw*.15),w=Math.max(2,bw-2*Math.min(2,bw*.15));return `<g><title>${fd(x.d)}: baja ${fmtB(x.bi)}, sube ${fmtB(x.bo)}, pico ${Math.round(x.pk)} Mbps</title><rect x="${bx.toFixed(1)}" y="${(H+P-h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="var(--accent)"${i===n-1?'':' fill-opacity=".5"'}/><rect x="${(bx+w*.25).toFixed(1)}" y="${(H+P-h2).toFixed(1)}" width="${(w*.5).toFixed(1)}" height="${h2.toFixed(1)}" rx="1" fill="var(--info)"/></g>`;}).join('')}<line x1="0" x2="${W}" y1="${yv(avgBi/1e9).toFixed(1)}" y2="${yv(avgBi/1e9).toFixed(1)}" stroke="var(--ink)" stroke-width="1.1" stroke-dasharray="5 3" opacity=".6"/>${eje}</svg><div class="gleg"><span><i style="background:var(--accent)"></i>Bajada</span><span><i style="background:var(--info)"></i>Subida</span><span><i style="background:var(--ink);height:2px;vertical-align:3px;opacity:.6"></i>Promedio ${gb1(avgBi)} GB</span></div>`;
  const ptop=Math.max(10,Math.ceil(Math.max(pkMax,mb||0)*1.1/10)*10),py=v=>H+P-v/ptop*H,xp=i=>i*bw+bw/2;
  const dentro=mb?dias.filter(x=>x.pk>=mb*.9).length:0;
  const linea=`<svg viewBox="0 0 400 ${H+P+16}" style="width:100%;height:auto;display:block" role="img" aria-label="Pico de velocidad por día en Mbps${mb?' contra el límite del plan de '+mb+' Mbps':''}.">${mb?`<rect x="0" y="${py(mb).toFixed(1)}" width="${W}" height="${(py(mb*.9)-py(mb)).toFixed(1)}" fill="var(--warn)" opacity=".16"/>`:''}${[0,1,2,3].map(q=>{const v=ptop*q/3,y=py(v);return `<line x1="0" x2="${W}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--line)" stroke-width="1"${q?' stroke-dasharray="2 3"':''}/><text x="${W+4}" y="${(y+3).toFixed(1)}" font-size="9" fill="currentColor" opacity=".6">${Math.round(v)}</text>`;}).join('')}${mb?`<line x1="0" x2="${W}" y1="${py(mb).toFixed(1)}" y2="${py(mb).toFixed(1)}" stroke="var(--bad)" stroke-width="1.5"/>`:''}<path d="${dias.map((x,i)=>(i?'L':'M')+xp(i).toFixed(1)+','+py(x.pk).toFixed(1)).join(' ')}" fill="none" stroke="var(--accent)" stroke-width="1.8" stroke-linejoin="round"/>${dias.map((x,i)=>mb&&x.pk>=mb*.9?`<circle cx="${xp(i).toFixed(1)}" cy="${py(x.pk).toFixed(1)}" r="3.3" fill="var(--surface)" stroke="var(--warn)" stroke-width="1.8"><title>${fd(x.d)}: pico ${Math.round(x.pk)} Mbps</title></circle>`:'').join('')}<circle cx="${xp(n-1).toFixed(1)}" cy="${py(dias[n-1].pk).toFixed(1)}" r="3.6" fill="var(--accent)"/>${eje}</svg><div class="gleg"><span><i style="background:var(--accent)"></i>Pico del día</span>${mb?`<span><i style="background:var(--bad);height:2px;vertical-align:3px"></i>Límite del plan (${mb})</span><span><i style="background:var(--warn);opacity:.45"></i>Zona 90 %</span>`:''}</div>${mb?`<p class="small muted" style="margin:6px 0 0">${dentro?`Tocó la zona del 90 % en ${dentro} ${dentro===1?'día':'días'}.${dentro>=3?' Si se repite, conviene ofrecerle un plan mayor.':''}`:'No llegó al 90 % de su plan en ningún día.'}</p>`:'<p class="small muted" style="margin:6px 0 0">El cliente no tiene plan asignado, por eso no se dibuja el límite.</p>'}`;
  openModal({title:'Consumo · '+nombre,html:`<div class="stack"><div class="gk g3"><div class="gt"><b>${fmtB(avgBi)}</b><span>baja por día</span></div><div class="gt"><b style="color:var(--info)">${fmtB(avgBo)}</b><span>sube por día</span></div><div class="gt"><b${mb&&pkMax>=mb*.9?' style="color:var(--warn)"':''}>${mb?Math.min(100,Math.round(pkMax/mb*100))+' %':Math.round(pkMax)+' Mbps'}</b><span>${mb?'pico del plan':'pico máximo'}</span></div></div>
    <div style="margin-top:12px"><div class="between"><b>Consumo por día</b><span class="small muted">GB · ${n} días</span></div>${barras}<p class="small muted" style="margin:6px 0 0">Mayor consumo: el ${fd(mx.d)}, con ${gb1(mx.bi)} GB.</p></div>
    <div style="margin-top:12px"><div class="between"><b>Pico de velocidad${mb?' vs. plan':''}</b><span class="small muted">Mbps</span></div>${linea}</div>
    <div style="margin-top:12px"><b>Últimos 7 días</b><table style="width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums;margin-top:4px"><tr class="small muted"><th style="text-align:left;font-weight:600">Día</th><th style="text-align:right;font-weight:600">Bajada</th><th style="text-align:right;font-weight:600">Subida</th><th style="text-align:right;font-weight:600">Pico</th></tr>${dias.slice().reverse().slice(0,7).map((x,i)=>`<tr style="border-top:1px solid var(--line)"><td style="padding:5px 0">${i===0&&x.d===dias[n-1].d?'Hoy':fd(x.d)}</td><td style="text-align:right">${x.bi===mx.bi?`<b style="color:var(--warn)">${fmtB(x.bi)}</b>`:fmtB(x.bi)}</td><td style="text-align:right">${fmtB(x.bo)}</td><td style="text-align:right">${Math.round(x.pk)} Mbps</td></tr>`).join('')}</table></div>
    <div class="actions"><button class="btn ghost" type="button" data-close>Cerrar</button></div></div>`});
}
VIEWS.consumo={
  mount(el){
    this.el=el;el.innerHTML=`<div class="head-row"><h2>Consumo</h2><div><select id="cn-dias"><option value="30"${CONS.dias===30?' selected':''}>30 días</option><option value="7"${CONS.dias===7?' selected':''}>7 días</option></select> <button class="btn small" type="button" id="cn-re">Actualizar</button></div></div><div id="cn-cuerpo" class="muted">Cargando…</div>`;
    $('#cn-re',el).addEventListener('click',()=>this.recargar());
    $('#cn-dias',el).addEventListener('change',e=>{CONS.dias=+e.target.value;this.recargar();});
    this.recargar();
  },
  update(){if(CONS.d&&this.el&&$('#cn-cuerpo',this.el))this.pintar();},   /* si se creó o completó una ficha, la lista de «sin cliente» se actualiza sola */
  async recargar(){
    const box=this.el&&$('#cn-cuerpo',this.el);if(!box)return;
    try{CONS.d=await NET.api('GET','/api/consumo?dias='+CONS.dias);box.className='';this.pintar();}
    catch(err){box.textContent=err.network?'No se pudo conectar con el servidor.':err.message;}
  },
  pintar(){
    const box=$('#cn-cuerpo',this.el);if(!box||!CONS.d)return;
    const foco=document.activeElement&&document.activeElement.id==='cn-q',pos=foco?document.activeElement.selectionStart:0;
    box.innerHTML=consHtml(CONS.d);
    const q=$('#cn-q',box);if(q){q.addEventListener('input',()=>{CONS.q=q.value;this.pintar();});if(foco){q.focus();q.setSelectionRange(pos,pos);}}
    const o=$('#cn-ord',box);if(o)o.addEventListener('change',()=>{CONS.orden=o.value;this.pintar();});
    $$('#cn-sc-card,#cn-cv-card',box).forEach(sc=>sc.addEventListener('click',e=>{
      const b=e.target.closest('[data-sc]');if(!b)return;e.preventDefault();
      const row=b.closest('.cn-sc'),ip=row&&row.dataset.ip,x=ip&&CONS.d.clientes.find(y=>y.ip===ip),acc=b.dataset.sc;
      if(acc==='mostrar'){try{localStorage.removeItem(CN_IGN_KEY);}catch(err){}this.pintar();return;}
      if(!x)return;
      if(acc==='crear'){openClientForm(null,{nombre:cnNombreLimpio(x.n),ip:x.ip,tec:cnTecDe(x.ip)||null,notas:'Cargado desde el router: «'+x.n+'» ('+x.ip+').'});}
      else if(acc==='pone'){const c=S.clientes.get(b.dataset.cid);if(c)cnPonerIp(c,x.ip,x.n);}
      else if(acc==='mismo'){const c=S.clientes.get(b.dataset.cid);if(c)cnAbrirMismo(x,c);}
      else if(acc==='otra')cnAbrirOtra(x);
      else if(acc==='ficha'){const c=S.clientes.get(b.dataset.cid);if(c)openClient(c.id);}
      else if(acc==='ocultar'){if(isAdmin())cnAbrirRed(x);else{cnOcultar(x.ip,true);this.pintar();toast('Oculta en este equipo');}}
      else if(acc==='red-quitar')cnRedGuardar(x.ip,null);
    }));
    $$('.cn-row',box).forEach(r=>r.addEventListener('click',()=>{const f=CONS.d.clientes.find(x=>x.k===r.dataset.k);if(f){const fl=consFilas(CONS.d).find(x=>x.k===f.k)||{};consDetalle(f.k,(consClienteDe(f)||{}).nombre||f.n,fl.mb);}}));
  }
};
