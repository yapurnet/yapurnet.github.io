/* ===== avisos al celular (push) ===== */
/* La oficina y el administrador reciben un aviso en el celular cuando un técnico avisa «la ONU está conectada» (falta levantarla), aunque la app esté cerrada.
   Funciona en Chrome del celular y en la app instalada desde Chrome («Agregar a la pantalla de inicio»). El APK no puede recibir avisos push (su navegador interno no los trae). */
const avisosSoporte=()=>!!(('serviceWorker' in navigator)&&!!window.PushManager&&!!window.Notification&&(location.protocol==='https:'||location.hostname==='localhost'||location.hostname==='127.0.0.1'));
/* quién recibe avisos de la oficina: lo mismo que decide el servidor */
const avisosAplican=()=>!!S.me&&(S.me.role==='admin'||can('editarClientes'));
const avisosU8=t=>{const s=atob(String(t).replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(String(t).length/4)*4,'='));const a=new Uint8Array(s.length);for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return a;};
async function avisosSub(){
  if(!avisosSoporte())return null;
  try{const reg=await navigator.serviceWorker.ready;return await reg.pushManager.getSubscription();}catch(e){return null;}
}
/* le entrega al servidor la dirección de este celular (si ya la tiene, no cambia nada) */
async function avisosEnviar(sub){
  const j=sub.toJSON();
  return NET.api('POST','/api/push/sub',{endpoint:j.endpoint,keys:j.keys,ua:(navigator.userAgent||'').slice(0,120)});
}
async function avisosActivar(){
  if(!avisosSoporte())throw new Error('Este navegador no permite avisos.');
  const perm=Notification.permission==='granted'?'granted':await Notification.requestPermission();
  if(perm!=='granted')throw new Error(perm==='denied'?'Los avisos están bloqueados para esta página. Se desbloquean desde los permisos del navegador.':'No aceptaste los avisos.');
  const reg=await navigator.serviceWorker.ready,k=await NET.api('GET','/api/push/key'),clave=avisosU8(k.key);
  let sub=await reg.pushManager.getSubscription();
  if(sub){   // una suscripción hecha con otra clave del servidor no sirve: se rehace
    const ak=sub.options&&sub.options.applicationServerKey?new Uint8Array(sub.options.applicationServerKey):null;
    if(ak&&(ak.length!==clave.length||ak.some((x,i)=>x!==clave[i]))){await sub.unsubscribe();sub=null;}
  }
  if(!sub)sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:clave});
  await avisosEnviar(sub);
  return sub;
}
async function avisosDesactivar(){
  const sub=await avisosSub();
  if(!sub)return;
  const ep=sub.endpoint;
  try{await NET.api('POST','/api/push/baja',{endpoint:ep});}catch(e){}
  try{await sub.unsubscribe();}catch(e){}
}
/* al entrar: si ya tenía los avisos activados, se le recuerda la dirección al servidor (por si el navegador la cambió) */
async function avisosSincronizar(){
  if(!avisosAplican()||!avisosSoporte()||Notification.permission!=='granted')return;
  try{const sub=await avisosSub();if(sub)await avisosEnviar(sub);}catch(e){}
}
/* el aviso llega por el WebSocket cuando la app está abierta: dura más que un toast común, porque es algo que hay que ir a mirar */
function avisosEnPantalla(m){
  if(!m||!m.t||!avisosAplican())return;
  toast(m.t+(m.b?'. '+m.b:''),'',12000);
}
/* la tarjeta de «Mi cuenta» */
async function avisosTarjeta(box){
  if(!box)return;
  if(!avisosSoporte()){
    box.innerHTML='<h3>Avisos en este celular</h3><div class="hint">'+(window.YapurApp?'Esta es la app instalada (APK) y no puede recibir avisos. Para recibirlos, abrí YAPUR.NET desde Chrome en el celular y activalos desde «Mi cuenta».':'Este navegador no permite avisos. Probá desde Chrome en el celular.')+'</div>';
    return;
  }
  const sub=await avisosSub(),perm=Notification.permission;
  box.innerHTML='<h3>Avisos en este celular</h3><p class="muted small">Te avisamos cuando un técnico conecta una ONU y hay que levantarla, aunque tengas la app cerrada.</p>'+
    (sub&&perm==='granted'
      ?'<div class="notice ok">Los avisos están <b>activados</b> en este celular.</div><div class="actions start"><button class="btn small" type="button" data-av="prueba">Mandarme un aviso de prueba</button><button class="btn small ghost" type="button" data-av="off">Desactivar</button></div>'
      :perm==='denied'
        ?'<div class="notice warn">Los avisos están bloqueados para esta página. Se desbloquean desde los permisos del navegador (el candado de la barra de direcciones).</div>'
        :'<div class="actions start"><button class="btn primary" type="button" data-av="on">Activar avisos</button></div>')+'<div class="hint" data-av-msg></div>';
  const msg=t=>{const n=$('[data-av-msg]',box);if(n)n.textContent=t||'';};
  box.onclick=async e=>{
    const b=e.target.closest('[data-av]');if(!b)return;
    b.disabled=true;
    try{
      if(b.dataset.av==='on'){await avisosActivar();toast('Avisos activados');await avisosTarjeta(box);return;}
      if(b.dataset.av==='off'){await avisosDesactivar();toast('Avisos desactivados');await avisosTarjeta(box);return;}
      if(b.dataset.av==='prueba'){msg('Mandando…');const r=await NET.api('POST','/api/push/prueba',{});msg(r&&r.ok?'Salió. Tendría que aparecer en unos segundos.':'No salió: desactivá los avisos y volvé a activarlos.');}
    }catch(err){msg(err.message||'No se pudo.');}
    b.disabled=false;
  };
}
