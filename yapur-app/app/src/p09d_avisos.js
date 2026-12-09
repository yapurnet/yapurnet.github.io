/* ===== avisos al celular (push) ===== */
/* La oficina y el administrador reciben un aviso en el celular cuando un técnico avisa «la ONU está conectada» (falta levantarla), aunque la app esté cerrada.
   Funciona en Chrome del celular y en la app instalada desde Chrome («Agregar a la pantalla de inicio»). El APK no puede recibir avisos push (su navegador interno no los trae):
   el APK nuevo los recibe con su propio servicio, que le pregunta al servidor si hay avisos nuevos y los muestra como notificación (ver AvisosService.java). */
const avisosSoporte=()=>!!(('serviceWorker' in navigator)&&!!window.PushManager&&!!window.Notification&&(location.protocol==='https:'||location.hostname==='localhost'||location.hostname==='127.0.0.1'));
/* quién recibe avisos de la oficina: lo mismo que decide el servidor */
const avisosAplican=()=>!!S.me&&(S.me.role==='admin'||can('editarClientes'));
/* el APK nuevo trae el servicio de avisos; uno anterior no (tiene YapurApp pero no startAvisos) */
const avisosNativo=()=>{const b=window.YapurApp;return b&&typeof b.startAvisos==='function'?b:null;};
const avisosApkApagado=()=>lsGet('yr_av_apk')==='0';
function avisosApkEstado(){
  const b=avisosNativo();if(!b)return null;
  try{const e=JSON.parse(String(b.avisosEstado()));return e&&e.v===1?e:null;}catch(e){return null;}
}
/* le pasa la sesión al servicio del APK (si ya andaba, no cambia nada); si el usuario los apagó en este celular, lo deja parado */
function avisosApkArrancar(){
  const b=avisosNativo();if(!b||!NET.token)return;
  try{if(avisosAplican()&&!avisosApkApagado())b.startAvisos(NET.token);else b.stopAvisos();}catch(e){}
}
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
  if(avisosNativo()){
    avisosApkArrancar();
    if(!avisosSincronizar.v){avisosSincronizar.v=1;document.addEventListener('visibilitychange',()=>{if(!document.hidden)avisosApkArrancar();});}   // al volver a la app, el servicio recibe la sesión de nuevo
    return;
  }
  if(!avisosAplican()||!avisosSoporte()||Notification.permission!=='granted')return;
  try{const sub=await avisosSub();if(sub)await avisosEnviar(sub);}catch(e){}
}
/* el aviso llega por el WebSocket cuando la app está abierta: dura más que un toast común, porque es algo que hay que ir a mirar */
function avisosEnPantalla(m){
  if(!m||!m.t||!avisosAplican())return;
  toast(m.t+(m.b?'. '+m.b:''),'',12000);
}
/* la tarjeta de «Mi cuenta» */
/* la tarjeta del APK nuevo: el servicio propio de la app */
function avisosTarjetaApk(box){
  const b=avisosNativo(),e=avisosApkEstado()||{},apag=avisosApkApagado();
  let h='<h3>Avisos en este celular</h3><p class="muted small">Te avisamos cuando un técnico conecta una ONU y hay que levantarla, aunque tengas la app cerrada.</p>';
  if(apag)h+='<div class="notice warn">Los avisos están <b>apagados</b> en este celular.</div><div class="actions start"><button class="btn primary" type="button" data-av="on">Activar avisos</button></div>';
  else{
    if(e.notif===false)h+='<div class="notice bad">Android tiene bloqueadas las notificaciones de esta app: no vas a ver ningún aviso.</div><div class="actions start"><button class="btn small" type="button" data-av="ajustes">Abrir los ajustes de notificaciones</button></div>';
    else if(e.corre===false)h+='<div class="notice warn">El servicio de avisos no está andando en este momento.</div><div class="actions start"><button class="btn small" type="button" data-av="on">Volver a ponerlo en marcha</button></div>';
    else h+='<div class="notice ok">Los avisos están <b>activados</b> en este celular'+(e.ult?' · última consulta al servidor '+esc(haceTxt(e.ult)):'')+'.</div>';
    if(e.bateria===false)h+='<div class="notice warn" style="margin-top:8px">Con la pantalla apagada el celular puede demorar los avisos varios minutos. Dejá la app <b>sin restricción de batería</b>.</div><div class="actions start"><button class="btn small" type="button" data-av="bateria">Dejar sin restricción de batería</button></div>';
    h+='<div class="actions start" style="margin-top:8px"><button class="btn small" type="button" data-av="prueba">Mandarme un aviso de prueba</button><button class="btn small ghost" type="button" data-av="off">Apagar los avisos</button></div>';
  }
  box.innerHTML=h+'<div class="hint" data-av-msg></div>';
  const msg=t=>{const n=$('[data-av-msg]',box);if(n)n.textContent=t||'';};
  box.onclick=async ev=>{
    const x=ev.target.closest('[data-av]');if(!x)return;
    x.disabled=true;
    try{
      const a=x.dataset.av;
      if(a==='on'){lsSet('yr_av_apk','1');avisosApkArrancar();toast('Avisos activados');setTimeout(()=>avisosTarjetaApk(box),800);return;}
      if(a==='off'){lsSet('yr_av_apk','0');avisosApkArrancar();toast('Avisos apagados');avisosTarjetaApk(box);return;}
      if(a==='ajustes'){b.avisosAjustes();return;}
      if(a==='bateria'){b.avisosBateria();return;}
      if(a==='prueba'){
        msg('Mandando…');
        avisosApkArrancar();
        const r=await NET.api('POST','/api/avisos/prueba',{});
        try{b.avisosAhora();}catch(er){}
        msg(r&&r.ok?'Salió. Tendría que sonar en unos segundos; si no suena, revisá las notificaciones de la app en los ajustes de Android.':'No salió.');
      }
    }catch(err){msg(err.message||'No se pudo.');}
    x.disabled=false;
  };
}
async function avisosTarjeta(box){
  if(!box)return;
  if(avisosNativo()){avisosTarjetaApk(box);return;}
  if(!avisosSoporte()){
    box.innerHTML='<h3>Avisos en este celular</h3><div class="hint">'+(window.YapurApp?'Esta versión de la app instalada (APK) es anterior y no puede recibir avisos. Instalá el APK más nuevo o, mientras tanto, abrí YAPUR.NET desde Chrome en el celular y activalos desde «Mi cuenta».':'Este navegador no permite avisos. Probá desde Chrome en el celular.')+'</div>';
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
