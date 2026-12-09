package ar.net.yapur.gestion;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

/**
 * Pone en marcha (o hace preguntar ya mismo) el servicio de avisos de la oficina sin que nadie abra la app:
 *   · al terminar de arrancar el celular (BOOT_COMPLETED),
 *   · al actualizar la app a una versión nueva (MY_PACKAGE_REPLACED),
 *   · y cuando suena el reloj que deja el propio servicio (AvisosService.alarmaEn): si el servicio está andando, le avisa que pregunte;
 *     si el sistema lo había cerrado, lo arranca de nuevo.
 * Solo actúa si el usuario entró con su usuario, tiene los avisos activados y no cerró sesión (AvisosService.P_ACTIVO).
 */
public class AvisosReceptor extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        String a = i == null ? null : i.getAction();
        if (a == null) return;
        if (!Intent.ACTION_BOOT_COMPLETED.equals(a) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(a) && !AvisosService.ACCION_ALARMA.equals(a)) return;
        SharedPreferences sp = c.getSharedPreferences(AvisosService.PREFS, Context.MODE_PRIVATE);
        if (!sp.getBoolean(AvisosService.P_ACTIVO, false) || sp.getString(AvisosService.P_TOKEN, "").length() == 0) return;
        try {
            AvisosService s = AvisosService.yo;
            if (AvisosService.running && s != null) {
                s.pulso();
                return;
            }
            Intent it = new Intent(c, AvisosService.class);
            if (Build.VERSION.SDK_INT >= 26) {
                Context.class.getMethod("startForegroundService", Intent.class).invoke(c, it);
            } else {
                c.startService(it);
            }
        } catch (Throwable t) {
            /* Android no dejó arrancar el servicio desde segundo plano: se vuelve a intentar con la próxima alarma */
            AvisosService.alarmaEn(c, 15L * 60000L);
        }
    }
}
