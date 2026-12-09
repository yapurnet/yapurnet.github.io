package ar.net.yapur.gestion;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Avisos de la oficina («ONU conectada, falta levantarla») como notificación del celular, con la app cerrada.
 *
 * El navegador interno de la app no puede recibir avisos push (no trae PushManager) y no hay Firebase, así que este servicio le
 * pregunta al servidor, con la sesión del usuario, si hay avisos nuevos (GET /api/avisos/pendientes?desde=N, donde N es el número
 * del último que ya vio). El propio servidor dice cuándo volver a preguntar: cada 30 segundos mientras hay técnicos haciendo
 * instalaciones por etapas, cada 3 minutos si no hay movimiento.
 *
 * Es un servicio en primer plano (Android no deja que uno común viva con la app cerrada) con una notificación mínima, sin sonido y
 * sin ícono en la barra. Un reloj de Android (AlarmManager) lo despierta aunque el celular esté con la pantalla apagada, y AvisosReceptor
 * lo vuelve a poner en marcha al prender el celular o al actualizar la app. Lo que Android no permite sin Firebase: con el celular quieto,
 * con la pantalla apagada y la app «con restricción de batería», los relojes se espacian (hasta unos 9 minutos); por eso la app le pide al
 * usuario que la deje «sin restricción» (el mismo cuadro que ya usa la ubicación de los técnicos).
 *
 * Si la app está a la vista no se muestra la notificación (el aviso ya sale en pantalla por la conexión en vivo de la página).
 * Se detiene solo, y se borra la sesión guardada, si el servidor dice que la sesión ya no vale (401) o que el usuario ya no recibe avisos
 * de la oficina, y cuando el usuario cierra sesión (MainActivity.Bridge.stopAvisos).
 *
 * Se compila contra Android 6 (API 23): lo que es de versiones nuevas se llama por reflexión y solo en esas versiones.
 */
public class AvisosService extends Service {
    static final String ACCION_ALARMA = "ar.net.yapur.gestion.AVISOS_ALARMA";
    static final String PREFS = UbicacionService.PREFS;
    static final String P_ACTIVO = "av_activo";
    static final String P_TOKEN = "av_token";
    static final String P_DESDE = "av_desde";      // número del último aviso que ya se vio (-1 = todavía ninguno: la primera consulta solo lo averigua)
    static final String P_ULT_OK = "av_ult_ok";    // cuándo fue la última consulta que el servidor contestó bien
    static final String P_ULT_COD = "av_ult_cod";  // cómo terminó la última consulta (200, 401, -1 = sin conexión…)
    private static final String CANAL_AVISOS = "avisos_oficina";   // el aviso en sí: se nota (importancia alta)
    private static final String CANAL_ESPERA = "avisos_espera";    // la notificación fija del servicio: importancia mínima
    private static final int NOTIF_ID = 4120;
    private static final int NOTIF_BASE_ID = 5000;
    private static final int FOREGROUND_SERVICE_TYPE_DATA_SYNC = 1;   // Android 10+
    private static final long ALARMA_MIN_MS = 60000L;                 // un reloj de Android no se pide con menos de un minuto de diferencia
    private static final long ALARMA_MAX_MS = 5L * 60000L;
    private static final long REINTENTO_MS = 60000L;                  // sin conexión o con error: se vuelve a preguntar al minuto
    private static final long PROX_MIN_MS = 15000L;
    private static final long PROX_MAX_MS = 15L * 60000L;
    private static final long WAKE_MS = 30000L;                       // el celular no se duerme mientras dura una consulta (como mucho 30 s)

    static volatile String token = "";
    static volatile boolean running = false;
    static volatile boolean appVisible = false;   // la pantalla de la app está a la vista (la pone MainActivity)
    static volatile AvisosService yo = null;

    private Handler main;
    private ExecutorService net;
    private PowerManager.WakeLock wake;
    private boolean consultando = false;
    private String respaldoUrl = "";

    private final Runnable ciclo = new Runnable() {
        @Override
        public void run() {
            main.removeCallbacks(this);
            if (!running) return;
            consultar();
        }
    };

    @Override
    public IBinder onBind(Intent i) { return null; }

    @Override
    public void onCreate() {
        super.onCreate();
        yo = this;
    }

    @Override
    public int onStartCommand(Intent it, int flags, int startId) {
        SharedPreferences sp = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (token.length() == 0) token = sp.getString(P_TOKEN, "");
        respaldoUrl = direccionValida(sp.getString(UbicacionService.P_RESPALDO, ""));
        /* Android exige llamar a startForeground enseguida después de startForegroundService, aunque después no haya nada que hacer:
           por eso va primero, antes de cualquier salida (si no, en algunas versiones se cierra toda la aplicación). */
        if (!enPrimerPlano()) {
            alarmaEn(this, 15L * 60000L);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!sp.getBoolean(P_ACTIVO, false) || token.length() == 0) { desactivar(this); stopSelf(); return START_NOT_STICKY; }
        if (!running) {
            running = true;
            main = new Handler(Looper.getMainLooper());
            net = Executors.newSingleThreadExecutor();
        }
        tomarWake();
        alarmaEn(this, ALARMA_MAX_MS);   // por las dudas, hasta que la primera consulta diga cuándo
        main.post(ciclo);                // arranque, o aviso de la alarma, o «probar ahora»: se pregunta ya mismo
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        yo = null;
        if (main != null) main.removeCallbacks(ciclo);
        if (net != null) net.shutdown();
        soltarWake();
        try { stopForeground(true); } catch (Throwable t) { /* nada */ }
        super.onDestroy();
    }

    /* Android 15 corta los servicios «dataSync» a las 6 horas, pero solo si la app apunta a Android 15 o más (esta apunta a 14). Por si algún día
       cambia: se detiene en el acto (si no, el sistema cierra la app) y el reloj de control lo vuelve a poner en marcha cuando se pueda. */
    public void onTimeout(int startId) { cortarPorTiempo(); }
    public void onTimeout(int startId, int fgsType) { cortarPorTiempo(); }

    private void cortarPorTiempo() {
        alarmaEn(this, 15L * 60000L);
        stopSelf();
    }

    /** Lo llama la alarma cuando el servicio ya está andando: pregunta ya mismo. */
    void pulso() {
        if (main == null || !running) return;
        tomarWake();   // la consulta arranca recién cuando termina el aviso de la alarma: hasta entonces el celular no puede dormirse
        main.post(ciclo);
    }

    /* ---------- estado guardado: lo que permite volver solo después de un reinicio ---------- */

    /** Sin sesión guardada y sin servicio: el usuario cerró sesión, o el servidor dijo que ya no vale. */
    static void desactivar(Context c) {
        token = "";
        try { c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(P_ACTIVO, false).remove(P_TOKEN).remove(P_DESDE).apply(); } catch (Throwable t) { /* nada */ }
        cancelarAlarma(c);
    }

    /* ---------- la consulta ---------- */

    private void consultar() {
        if (consultando || net == null || token.length() == 0) return;
        consultando = true;
        tomarWake();
        final String tk = token;
        final long desde = getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(P_DESDE, -1L);
        net.execute(new Runnable() {
            @Override
            public void run() {
                final Resp r = llamar("/api/avisos/pendientes" + (desde >= 0 ? "?desde=" + desde : ""), tk);
                main.post(new Runnable() {
                    @Override
                    public void run() { resultado(r); }
                });
            }
        });
    }

    private void resultado(Resp r) {
        consultando = false;
        soltarWake();
        if (!running) return;
        SharedPreferences sp = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        sp.edit().putInt(P_ULT_COD, r.code).apply();
        long prox = REINTENTO_MS;
        if (r.code == 401) { desactivar(this); stopSelf(); return; }
        if (r.code == 200) {
            try {
                JSONObject j = new JSONObject(r.body);
                if (!j.optBoolean("aplica", true)) { desactivar(this); stopSelf(); return; }
                long desde = sp.getLong(P_DESDE, -1L), ultimo = j.optLong("ultimo", 0L);
                JSONArray a = j.optJSONArray("avisos");
                if (a != null) {
                    for (int i = 0; i < a.length(); i++) {
                        JSONObject x = a.optJSONObject(i);
                        if (x == null) continue;
                        long id = x.optLong("id", 0L);
                        if (id <= desde) continue;
                        if (!appVisible || x.optInt("f", 0) == 1) notificar(id, x.optString("t", ""), x.optString("b", ""));
                    }
                }
                /* se vio todo hasta «ultimo» (también lo que el servidor no manda: los avisos propios y los más viejos de 10) */
                sp.edit().putLong(P_DESDE, ultimo).putLong(P_ULT_OK, System.currentTimeMillis()).apply();
                prox = j.optLong("prox", 180L) * 1000L;
                if (prox < PROX_MIN_MS) prox = PROX_MIN_MS;
                if (prox > PROX_MAX_MS) prox = PROX_MAX_MS;
            } catch (Throwable t) { prox = REINTENTO_MS; }
        }
        main.removeCallbacks(ciclo);
        main.postDelayed(ciclo, prox);
        long reloj = prox < ALARMA_MIN_MS ? ALARMA_MIN_MS : prox > ALARMA_MAX_MS ? ALARMA_MAX_MS : prox;
        alarmaEn(this, reloj);
    }

    /* ---------- conexión: servidor principal y, si no responde por el tope del plan gratis, el de respaldo ---------- */

    private static final class Resp {
        int code = -1;
        String body = "";
    }

    private Resp una(String base, String ruta, String tk) {
        Resp r = new Resp();
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(base + ruta).openConnection();
            c.setRequestMethod("GET");
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            c.setRequestProperty("Authorization", "Bearer " + tk);
            r.code = c.getResponseCode();
            InputStream in = null;
            try { in = r.code >= 400 ? c.getErrorStream() : c.getInputStream(); } catch (Throwable t) { in = null; }
            if (in != null) {
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                byte[] buf = new byte[2048];
                int n, total = 0;
                while ((n = in.read(buf)) > 0 && total < 40000) { bo.write(buf, 0, n); total += n; }
                in.close();
                r.body = bo.toString("UTF-8");
            }
            c.disconnect();
        } catch (Throwable t) { r.code = -1; }
        /* un respaldo en espera contesta 409 «respaldo_espera»: no es que la sesión no valga, solo hay que esperar */
        if (r.code == 409 && r.body.indexOf("respaldo_espera") >= 0) r.code = -1;
        return r;
    }

    /* corre en el hilo de red: primero el servidor de siempre y, si no responde (tope del plan o sin conexión con él), el de respaldo que avisó la ubicación */
    private Resp llamar(String ruta, String tk) {
        Resp r = una(Config.SERVER_URL, ruta, tk);
        if (r.code != -1 && r.code != 503) return r;
        if (respaldoUrl.length() == 0) return r;
        Resp r2 = una(respaldoUrl, ruta, tk);
        return (r2.code == -1 || r2.code == 503) ? r : r2;
    }

    /* solo se acepta una dirección https de workers.dev sin ruta (lo que avisa el servidor principal) */
    private static String direccionValida(String u) {
        if (u == null) return "";
        try {
            java.net.URI x = new java.net.URI(u.trim());
            String h = x.getHost();
            String p = x.getPath();
            if (!"https".equalsIgnoreCase(x.getScheme()) || h == null || !h.toLowerCase(Locale.US).endsWith(".workers.dev")) return "";
            if (p != null && p.length() > 1) return "";
            if (x.getUserInfo() != null || x.getQuery() != null) return "";
            return "https://" + h.toLowerCase(Locale.US) + (x.getPort() > 0 ? ":" + x.getPort() : "");
        } catch (Throwable t) { return ""; }
    }

    /* ---------- que el celular no se duerma en medio de una consulta ---------- */

    private void tomarWake() {
        try {
            if (wake == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "yapur:avisos");
                wake.setReferenceCounted(false);
            }
            wake.acquire(WAKE_MS);
        } catch (Throwable t) { /* sin esto la consulta igual se hace, solo que el celular podría dormirse antes de terminarla */ }
    }

    private void soltarWake() {
        try { if (wake != null && wake.isHeld()) wake.release(); } catch (Throwable t) { /* ya estaba suelto */ }
    }

    /* ---------- el reloj de Android ---------- */

    static PendingIntent pendienteAlarma(Context c) {
        Intent i = new Intent(c, AvisosReceptor.class).setAction(ACCION_ALARMA);
        return PendingIntent.getBroadcast(c, 7, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void alarmaEn(Context c, long ms) {
        try {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            long cuando = System.currentTimeMillis() + ms;
            if (Build.VERSION.SDK_INT >= 23) am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, cuando, pendienteAlarma(c));
            else am.set(AlarmManager.RTC_WAKEUP, cuando, pendienteAlarma(c));
        } catch (Throwable t) { /* sin reloj: el servicio sigue andando igual, solo pierde este control */ }
    }

    static void cancelarAlarma(Context c) {
        try { ((AlarmManager) c.getSystemService(Context.ALARM_SERVICE)).cancel(pendienteAlarma(c)); } catch (Throwable t) { /* nada */ }
    }

    /* ---------- notificaciones ---------- */

    private boolean enPrimerPlano() {
        try {
            Notification n = notificacionFija();
            if (Build.VERSION.SDK_INT >= 29) {
                Service.class.getMethod("startForeground", int.class, Notification.class, int.class)
                    .invoke(this, NOTIF_ID, n, FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIF_ID, n);
            }
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    /* Android obliga a dejar una notificación mientras el servicio vive, pero puede ser la más discreta que existe:
       importancia mínima (1) = sin sonido, sin ícono en la barra de arriba y abajo de todo en el panel. */
    private Notification notificacionFija() throws Exception {
        Notification.Builder b = constructor(this, CANAL_ESPERA, 1);
        b.setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Gestión YAPUR")
            .setContentText("Avisos de la oficina activados")
            .setOngoing(true)
            .setShowWhen(false)
            .setContentIntent(abrirApp(this, 6))
            .setPriority(Notification.PRIORITY_MIN)                       // Android 7 o anterior (desde la 8 manda el canal)
            .setVisibility(Notification.VISIBILITY_SECRET)
            .setCategory(Notification.CATEGORY_SERVICE);
        return b.build();
    }

    /* el aviso en sí: suena y se ve en pantalla (importancia 4 = IMPORTANCE_HIGH), porque es algo que hay que ir a mirar */
    private void notificar(long id, String titulo, String texto) {
        try {
            if (titulo.length() == 0) titulo = "Gestión YAPUR";
            Notification.Builder b = constructor(this, CANAL_AVISOS, 4);
            b.setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(titulo)
                .setContentText(texto)
                .setStyle(new Notification.BigTextStyle().bigText(texto))
                .setAutoCancel(true)
                .setShowWhen(true)
                .setWhen(System.currentTimeMillis())
                .setPriority(Notification.PRIORITY_HIGH)                  // Android 7 o anterior
                .setDefaults(Notification.DEFAULT_ALL)
                .setContentIntent(abrirApp(this, 5));
            ((NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE)).notify(NOTIF_BASE_ID + (int) (id % 900L), b.build());
        } catch (Throwable t) { /* sin notificación: el aviso igual se ve en la app la próxima vez que se abra */ }
    }

    private static PendingIntent abrirApp(Context c, int codigo) {
        Intent open = new Intent(c, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, codigo, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Constructor de notificaciones con su canal (los canales son de Android 8+: por reflexión, porque se compila contra Android 6). */
    private static Notification.Builder constructor(Context c, String canal, int importancia) throws Exception {
        if (Build.VERSION.SDK_INT >= 26) {
            Class<?> chC = Class.forName("android.app.NotificationChannel");
            String nombre = CANAL_AVISOS.equals(canal) ? "Avisos de la oficina" : "Avisos de la oficina (servicio activo)";
            Object ch = chC.getConstructor(String.class, CharSequence.class, int.class).newInstance(canal, nombre, importancia);
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            NotificationManager.class.getMethod("createNotificationChannel", chC).invoke(nm, ch);
            return Notification.Builder.class.getConstructor(Context.class, String.class).newInstance(c, canal);
        }
        return new Notification.Builder(c);
    }
}
