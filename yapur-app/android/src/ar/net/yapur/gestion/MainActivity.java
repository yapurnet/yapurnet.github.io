package ar.net.yapur.gestion;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.location.LocationManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.Charset;
import java.util.Locale;

/**
 * Envoltura de Android de Gestión YAPUR.NET: una ventana de navegador (WebView) que abre el sistema desde su dirección en Cloudflare.
 * La app web (con el service worker) vive en el servidor, así que se actualiza sola; acá solo está lo que el navegador no puede hacer:
 * guardar archivos en Descargas, abrir WhatsApp / mapas / teléfono, elegir un archivo y el botón «atrás».
 * Sin lambdas ni librerías externas, para poder armarse con javac + dx + aapt (igual que la app de FAVL).
 */
public class MainActivity extends Activity {
    private static final int REQ_FILE = 1;
    private static final int REQ_STORAGE = 2;
    private static final int REQ_LOC = 3;
    private static final int REQ_NOTIF = 4;
    private static final int REQ_BG = 5;
    private static final int REQ_FOTO = 6;
    private static final String OFFLINE = "file:///android_asset/offline.html";
    private static final String[] OPENABLE = {"http", "https", "tel", "mailto", "geo", "whatsapp", "waze", "sms", "smsto"};

    private WebView web;
    private ValueCallback<Uri[]> fileCb;
    private String serverHost = "";
    private String pendName;
    private String pendMime;
    private byte[] pendData;
    private GeolocationPermissions.Callback geoCb;
    private String geoOrigin;
    private boolean notifAsked;
    private boolean bateriaAsked;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        try { serverHost = Uri.parse(Config.SERVER_URL).getHost(); } catch (Exception e) { serverHost = ""; }
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        FrameLayout root = new FrameLayout(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setGeolocationEnabled(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " YapurApp/" + Config.VERSION);
        CookieManager.getInstance().setAcceptCookie(true);

        web.addJavascriptInterface(new Bridge(), "YapurApp");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());

        if (saved == null || web.restoreState(saved) == null) {
            web.loadUrl(Config.SERVER_URL + "/");
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null) web.saveState(out);
    }

    @Override
    protected void onResume() {
        super.onResume();
        AvisosService.appVisible = true;   // con la pantalla a la vista los avisos salen en la página y no como notificación
        if (web != null) { web.onResume(); web.resumeTimers(); }
        if (pendArch != null) {   /* se volvió del chat que se abrió primero: ahora sí va el recibo */
            final File f = pendArch;
            final String n = pendNum, c = pendCap;
            final boolean fresco = System.currentTimeMillis() - pendT < 180000;
            pendArch = null;
            pendNum = "";
            pendCap = "";
            if (fresco && f.exists() && web != null) {
                marcarChatListo(n);
                web.postDelayed(new Runnable() {
                    @Override
                    public void run() { enviarImagen(f, n, c); }
                }, 300);
            }
        }
    }

    @Override
    protected void onPause() {
        AvisosService.appVisible = false;
        if (web != null) { web.onPause(); CookieManager.getInstance().flush(); }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            ViewGroup p = (ViewGroup) web.getParent();
            if (p != null) p.removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    /* «atrás»: primero lo atiende la app (cierra una hoja o vuelve a la primera pestaña); si no, se sale */
    @Override
    public void onBackPressed() {
        String cur = web == null ? null : web.getUrl();
        if (web == null || cur == null || cur.startsWith("file:")) { finish(); return; }
        web.evaluateJavascript("(function(){try{return window.yapurBack?window.yapurBack():false}catch(e){return false}})()", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String v) {
                if (!"true".equals(v)) finish();
            }
        });
    }

    /* ---------- navegación ---------- */

    private boolean isOurs(Uri u) {
        String sc = u.getScheme();
        if (sc == null) return false;
        sc = sc.toLowerCase(Locale.US);
        if (sc.equals("file")) return u.toString().startsWith("file:///android_asset/");
        if (!(sc.equals("https") || sc.equals("http"))) return false;
        String h = u.getHost();
        if (h == null) return false;
        if (serverHost != null && serverHost.length() > 0 && serverHost.equalsIgnoreCase(h)) return true;
        /* el servidor de respaldo (otra cuenta de Cloudflare) que el servicio aprendió del principal */
        try {
            String r = getSharedPreferences(UbicacionService.PREFS, Context.MODE_PRIVATE).getString(UbicacionService.P_RESPALDO, "");
            return sc.equals("https") && r.length() > 0 && h.toLowerCase(Locale.US).endsWith(".workers.dev") && r.equalsIgnoreCase("https://" + h);
        } catch (Exception e) { return false; }
    }

    /* devuelve true si el enlace ya se atendió afuera (no hay que cargarlo en la ventana) */
    private boolean handleUrl(String url) {
        Uri u;
        try { u = Uri.parse(url); } catch (Exception e) { return true; }
        if (isOurs(u)) return false;
        openOutside(u);
        return true;
    }

    private void openOutside(Uri u) {
        String sc = u.getScheme();
        if (sc == null) return;
        sc = sc.toLowerCase(Locale.US);
        boolean ok = false;
        for (int i = 0; i < OPENABLE.length; i++) if (OPENABLE[i].equals(sc)) ok = true;
        if (!ok) return;
        try {
            Intent it = new Intent(Intent.ACTION_VIEW, u);
            it.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(it);
        } catch (ActivityNotFoundException e) {
            toast("No hay una aplicación para abrir este enlace.");
        } catch (Exception e) {
            toast("No se pudo abrir el enlace.");
        }
    }

    private void toast(final String msg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() { Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show(); }
        });
    }

    private void showOffline() {
        if (web != null) web.loadUrl(OFFLINE);
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView v, String url) {
            return handleUrl(url);
        }

        /* Android 7+ llama a esta; se declara sin @Override para poder compilar contra Android 6 */
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            return handleUrl(r.getUrl().toString());
        }

        @Override
        public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
            if (r.isForMainFrame()) showOffline();
        }

        @Override
        public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse resp) {
            if (r.isForMainFrame() && resp.getStatusCode() >= 500) showOffline();
        }
    }

    private final class Chrome extends WebChromeClient {
        /* elegir un archivo (importar clientes, restaurar una copia) */
        @Override
        public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (fileCb != null) { fileCb.onReceiveValue(null); fileCb = null; }
            fileCb = cb;
            /* «Sacar foto con la cámara» (input con capture): se abre la cámara directo; si no se puede, cae al selector de archivos */
            if (p.isCaptureEnabled() && abrirCamara()) return true;
            try {
                startActivityForResult(p.createIntent(), REQ_FILE);
            } catch (Exception e) {
                fileCb = null;
                toast("No se pudo abrir el selector de archivos.");
                return false;
            }
            return true;
        }

        /* GPS: solo para nuestro servidor y solo cuando la página lo pide (botón «Usar mi ubicación actual») */
        @Override
        public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
            boolean mine = false;
            try { mine = isOurs(Uri.parse(origin)); } catch (Exception e) { mine = false; }
            if (!mine) { cb.invoke(origin, false, false); return; }
            if (hasLocationPermission()) { cb.invoke(origin, true, false); return; }
            if (geoCb != null) { geoCb.invoke(geoOrigin, false, false); }
            geoCb = cb;
            geoOrigin = origin;
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOC);
        }

        @Override
        public void onGeolocationPermissionsHidePrompt() {
            geoCb = null;
            geoOrigin = null;
        }
    }

    /* Android 13+: sin este permiso el servicio igual funciona, pero la notificación «ubicación activa» no se vería en la barra */
    private void pedirNotificaciones() {
        if (Build.VERSION.SDK_INT < 33 || notifAsked) return;
        if (checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED) return;
        notifAsked = true;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try { requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIF); } catch (Exception e) { /* nada */ }
            }
        });
    }

    /* Que el celular no duerma ni cierre la app con la pantalla apagada: es la causa más común de que la ubicación se corte.
       Es el cuadro del propio Android («¿Permitir que Gestión YAPUR se ejecute siempre en segundo plano?»); el técnico elige.
       Solo se muestra con la app abierta y a la vista (no encima de otro cuadro), una vez por sesión de la app y, si dice que no,
       no se vuelve a preguntar hasta pasados 3 días. Si ya la dejó sin restricción, no hace nada. */
    private static final long BATERIA_CADA_MS = 3L * 86400000L;

    private void pedirSinRestriccionBateria() {
        if (Build.VERSION.SDK_INT < 23 || bateriaAsked) return;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (bateriaAsked || !hasWindowFocus()) return;   // otro cuadro está en pantalla: se intenta de nuevo en el próximo minuto
                    android.os.PowerManager pm = (android.os.PowerManager) getSystemService(Context.POWER_SERVICE);
                    if (pm == null || pm.isIgnoringBatteryOptimizations(getPackageName())) { bateriaAsked = true; return; }
                    android.content.SharedPreferences sp = getSharedPreferences("yapur", Context.MODE_PRIVATE);
                    long ahora = System.currentTimeMillis(), ultima = sp.getLong("bateria_pedida", 0L);
                    if (ultima <= ahora && ahora - ultima < BATERIA_CADA_MS) { bateriaAsked = true; return; }
                    bateriaAsked = true;
                    sp.edit().putLong("bateria_pedida", ahora).apply();
                    try {
                        startActivity(new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
                    } catch (ActivityNotFoundException e) {
                        startActivity(new Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));   // algunos celulares no traen el cuadro directo
                    }
                } catch (Throwable t) { /* el pedido es una ayuda: si falla, la ubicación sigue como antes */ }
            }
        });
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /* Ubicación «todo el tiempo» (ACCESS_BACKGROUND_LOCATION): existe desde Android 10; antes, el permiso de ubicación ya la incluye */
    private boolean tieneUbicacionSiempre() {
        if (Build.VERSION.SDK_INT < 29) return hasLocationPermission();
        return checkSelfPermission("android.permission.ACCESS_BACKGROUND_LOCATION") == PackageManager.PERMISSION_GRANTED;
    }

    /* la vista que arma el documento a imprimir: se guarda para que el sistema no la recoja antes de terminar */
    private WebView printWeb;

    private void imprimirHtml(String html, final String title) {
        try {
            final boolean[] hecho = {false};
            WebView w = new WebView(this);
            w.setWebViewClient(new WebViewClient() {
                @Override
                public void onPageFinished(WebView v, String url) {
                    if (hecho[0]) return;
                    hecho[0] = true;
                    try {
                        PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                        PrintDocumentAdapter ad = v.createPrintDocumentAdapter(title);
                        pm.print(title, ad, new PrintAttributes.Builder()
                                .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                                .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                                .build());
                    } catch (Throwable e) {
                        toast("No se pudo abrir la impresión.");
                    }
                }
            });
            printWeb = w;
            w.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
        } catch (Throwable e) {
            toast("No se pudo abrir la impresión.");
        }
    }

    /* WhatsApp solo adjunta la imagen en el chat directo si ya conoce ese chat. Con un número que nunca abrió, abre el chat vacío y descarta
       la imagen (la segunda vez sí la trae). Por eso, la primera vez con cada número se abre primero su chat, y apenas se vuelve a la app
       (flecha «atrás») se manda la imagen; de ahí en más va directo. */
    private File pendArch;
    private String pendNum = "", pendCap = "";
    private long pendT;

    private boolean chatListo(String num) {
        try {
            return getSharedPreferences("yapur", Context.MODE_PRIVATE).getStringSet("wa_listos", new java.util.HashSet<String>()).contains(num);
        } catch (Throwable t) {
            return true;   /* si no se puede leer, se manda directo como antes */
        }
    }

    private void marcarChatListo(String num) {
        try {
            android.content.SharedPreferences sp = getSharedPreferences("yapur", Context.MODE_PRIVATE);
            java.util.Set<String> s = new java.util.HashSet<String>(sp.getStringSet("wa_listos", new java.util.HashSet<String>()));
            if (s.size() > 2000) s.clear();
            s.add(num);
            sp.edit().putStringSet("wa_listos", s).apply();
        } catch (Throwable t) {
            /* no es grave: la próxima vez se vuelve a abrir el chat primero */
        }
    }

    /* abre el chat de ese número en WhatsApp (o WhatsApp Business), sin texto */
    private boolean abrirChat(String num) {
        String[] paquetes = {"com.whatsapp", "com.whatsapp.w4b"};
        for (String p : paquetes) {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/" + num));
                i.setPackage(p);
                startActivity(i);
                return true;
            } catch (Exception e) {
                /* ese WhatsApp no está: se prueba con el siguiente */
            }
        }
        return false;
    }

    private void compartirImagen(File f, String num, String cap) {
        if (num.length() >= 10 && !chatListo(num) && abrirChat(num)) {
            pendArch = f;
            pendNum = num;
            pendCap = cap;
            pendT = System.currentTimeMillis();
            toast("Primera vez con este número: se abre su chat. Volvé atrás (←) y se abre el recibo listo para mandar.");
            return;
        }
        enviarImagen(f, num, cap);
    }

    /* manda una imagen por WhatsApp (o WhatsApp Business); con el número del cliente se abre directo su chat. Si no hay WhatsApp, el menú de compartir */
    private void enviarImagen(File f, String num, String cap) {
        Uri u = FotoProvider.uriDe(f);
        String[] paquetes = {"com.whatsapp", "com.whatsapp.w4b", null};
        for (String p : paquetes) {
            try {
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType("image/png");
                i.putExtra(Intent.EXTRA_STREAM, u);
                if (cap.length() > 0) i.putExtra(Intent.EXTRA_TEXT, cap);
                i.setClipData(ClipData.newRawUri("recibo", u));
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                if (p != null) {
                    i.setPackage(p);
                    if (num.length() >= 10) i.putExtra("jid", num + "@s.whatsapp.net");
                    startActivity(i);
                } else {
                    startActivity(Intent.createChooser(i, "Enviar recibo"));
                }
                return;
            } catch (Exception e) {
                /* ese WhatsApp no está: se prueba con el siguiente */
            }
        }
        toast("No se pudo abrir WhatsApp.");
    }

    /* abre la cámara del celular para sacar la foto del comprobante; la foto se guarda en un archivo temporal de la app (FotoProvider) */
    private File fotoArch;

    private boolean abrirCamara() {
        try {
            File d = FotoProvider.dir(this);
            File[] viejas = d.listFiles();
            if (viejas != null) for (File x : viejas) x.delete();
            fotoArch = new File(d, "comprobante_" + System.currentTimeMillis() + ".jpg");
            Uri u = FotoProvider.uriDe(fotoArch);
            Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            i.putExtra(MediaStore.EXTRA_OUTPUT, u);
            i.setClipData(ClipData.newRawUri("foto", u));
            i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(i, REQ_FOTO);
            return true;
        } catch (Exception e) {
            fotoArch = null;
            return false;
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FOTO) {
            if (fileCb != null) {
                Uri[] r = null;
                if (res == Activity.RESULT_OK && fotoArch != null && fotoArch.length() > 0) r = new Uri[]{FotoProvider.uriDe(fotoArch)};
                fileCb.onReceiveValue(r);
                fileCb = null;
            }
            return;
        }
        if (req == REQ_FILE) {
            if (fileCb != null) {
                Uri[] r = null;
                try { r = WebChromeClient.FileChooserParams.parseResult(res, data); } catch (Exception e) { r = null; }
                fileCb.onReceiveValue(r);
                fileCb = null;
            }
            return;
        }
        super.onActivityResult(req, res, data);
    }

    /* ---------- guardar en Descargas ---------- */

    private static String safeName(String name) {
        String n = name == null ? "" : name.replaceAll("[^A-Za-z0-9._-]", "_");
        if (n.length() > 80) n = n.substring(n.length() - 80);
        if (n.length() == 0) n = "archivo.txt";
        if (n.charAt(0) == '.') n = "_" + n;
        return n;
    }

    private static File uniqueFile(File dir, String name) {
        File f = new File(dir, name);
        if (!f.exists()) return f;
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i < 1000; i++) {
            f = new File(dir, base + " (" + i + ")" + ext);
            if (!f.exists()) return f;
        }
        return new File(dir, base + "-" + System.currentTimeMillis() + ext);
    }

    /* devuelve null si se guardó, o el texto del problema */
    private String writeDownload(String name, String mime, byte[] data) {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                ContentResolver cr = getContentResolver();
                ContentValues v = new ContentValues();
                v.put("_display_name", name);
                v.put("mime_type", mime);
                v.put("relative_path", Environment.DIRECTORY_DOWNLOADS);
                Uri uri = cr.insert(Uri.parse("content://media/external/downloads"), v);
                if (uri == null) return "No se pudo crear el archivo en Descargas.";
                OutputStream os = cr.openOutputStream(uri);
                if (os == null) return "No se pudo escribir el archivo en Descargas.";
                try { os.write(data); } finally { os.close(); }
                return null;
            }
            File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            if (!dir.exists() && !dir.mkdirs()) return "No se pudo abrir la carpeta Descargas.";
            File f = uniqueFile(dir, name);
            FileOutputStream os = new FileOutputStream(f);
            try { os.write(data); } finally { os.close(); }
            MediaScannerConnection.scanFile(this, new String[]{f.getAbsolutePath()}, new String[]{mime}, null);
            return null;
        } catch (Exception e) {
            return "No se pudo guardar el archivo: " + e.getMessage();
        }
    }

    private String saveDownload(String name, String mime, String text) {
        String safe = safeName(name);
        String mt = "application/json".equals(mime) || "text/csv".equals(mime) ? mime : "application/octet-stream";
        byte[] data = (text == null ? "" : text).getBytes(Charset.forName("UTF-8"));
        if (Build.VERSION.SDK_INT < 29 && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            pendName = safe; pendMime = mt; pendData = data;
            runOnUiThread(new Runnable() {
                @Override
                public void run() { requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE); }
            });
            return "Aceptá el permiso de almacenamiento y se guarda el archivo.";
        }
        String err = writeDownload(safe, mt, data);
        return err == null ? "ok:Descargas" : err;
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] grants) {
        if (req == REQ_LOC) {
            boolean ok = false;
            for (int i = 0; i < grants.length; i++) if (grants[i] == PackageManager.PERMISSION_GRANTED) ok = true;
            if (geoCb != null) {
                geoCb.invoke(geoOrigin, ok, false);
                geoCb = null;
                geoOrigin = null;
            }
            if (!ok) toast("Sin el permiso de ubicación no se puede usar el GPS.");
            return;
        }
        if (req == REQ_NOTIF) return;   // da igual lo que conteste: el servicio no depende de esto
        if (req == REQ_BG) return;      // la página vuelve a preguntar (ubicacionSiempre) cada minuto: no hace falta avisarle
        if (req == REQ_STORAGE) {
            byte[] d = pendData;
            String n = pendName, m = pendMime;
            pendData = null; pendName = null; pendMime = null;
            if (d != null && grants.length > 0 && grants[0] == PackageManager.PERMISSION_GRANTED) {
                String err = writeDownload(n, m, d);
                toast(err == null ? "Guardado en Descargas: " + n : err);
            } else {
                toast("Sin ese permiso no se puede guardar el archivo.");
            }
            return;
        }
        super.onRequestPermissionsResult(req, perms, grants);
    }

    /* ---------- lo que la página puede pedirle a Android (window.YapurApp) ---------- */

    private final class Bridge {
        @JavascriptInterface
        public String saveFile(String name, String mime, String text) {
            try { return saveDownload(name, mime, text); } catch (Throwable t) { return "No se pudo guardar el archivo."; }
        }

        /* El recibo como imagen (PNG en base64): se abre WhatsApp con la imagen adjunta, directo en el chat del cliente si hay número.
           Devuelve «ok» o el motivo. */
        @JavascriptInterface
        public String shareImage(String name, String b64, String tel, String caption) {
            try {
                byte[] data = android.util.Base64.decode(b64 == null ? "" : b64, android.util.Base64.DEFAULT);
                if (data.length < 100 || data.length > 8 * 1024 * 1024) return "No se pudo preparar la imagen del recibo.";
                String n = name == null ? "" : name.replaceAll("[^A-Za-z0-9_.-]", "_");
                if (n.length() > 60) n = n.substring(0, 60);
                if (n.length() == 0 || n.startsWith(".")) n = "recibo";
                if (!n.endsWith(".png")) n += ".png";
                File d = FotoProvider.dir(MainActivity.this);
                File[] viejos = d.listFiles();
                if (viejos != null) for (File x : viejos) x.delete();
                final File f = new File(d, n);
                FileOutputStream o = new FileOutputStream(f);
                try { o.write(data); } finally { o.close(); }
                final String num = tel == null ? "" : tel.replaceAll("[^0-9]", "");
                final String cap = caption == null ? "" : caption;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() { compartirImagen(f, num, cap); }
                });
                return "ok";
            } catch (Throwable t) {
                return "No se pudo preparar la imagen del recibo.";
            }
        }

        /* Imprime el recibo (HTML ya armado en media hoja A4): se abre la impresión de Android, donde se elige la impresora
           o «Guardar como PDF». Devuelve «ok» o el motivo. */
        @JavascriptInterface
        public String printHtml(final String html, String title) {
            if (html == null || html.length() < 20 || html.length() > 2000000) return "No se pudo preparar el recibo para imprimir.";
            final String t = title == null || title.trim().length() == 0 ? "Recibo" : title.trim();
            runOnUiThread(new Runnable() {
                @Override
                public void run() { imprimirHtml(html, t); }
            });
            return "ok";
        }

        @JavascriptInterface
        public boolean openUrl(final String url) {
            if (url == null) return false;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Uri u = Uri.parse(url);
                        /* «Abrir el respaldo»: el servidor de respaldo se abre en esta misma ventana (con la sesión que viaja en el enlace) */
                        String h = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.US);
                        if ("https".equalsIgnoreCase(u.getScheme()) && h.endsWith(".workers.dev") && h.length() > 12 && web != null) {
                            getSharedPreferences(UbicacionService.PREFS, Context.MODE_PRIVATE).edit()
                                .putString(UbicacionService.P_RESPALDO, "https://" + h).apply();
                            web.loadUrl(url);
                        } else openOutside(u);
                    } catch (Exception e) { /* enlace inválido */ }
                }
            });
            return true;
        }

        @JavascriptInterface
        public String serverUrl() { return Config.SERVER_URL; }

        @JavascriptInterface
        public String version() { return Config.VERSION; }

        /* Ubicación del técnico en horario laboral (la página ya mostró el aviso y el técnico lo aceptó).
           Devuelve «ok» cuando el servicio quedó andando; si no, la causa, y la página sigue con el GPS de la ventana.
           El servicio queda «residente»: sigue vivo con la app cerrada y vuelve solo (ver UbicacionService); el horario de cada día
           se lo pide él mismo al servidor. Las dos formas con horario son de las versiones anteriores de la página: el horario que
           traen solo vale hasta que el servicio lo consulta. */
        @JavascriptInterface
        public String startLocation(String token, int desde, int hasta) {
            if (desde < 0 || hasta > 24 || desde >= hasta) return "horario";
            return arrancarUbicacion(token, desde, hasta, null);
        }

        /* Igual, pero con el horario del día en uno o dos tramos: «8-20» (de corrido) o «8-13,17-22» (cortado, con siesta). */
        @JavascriptInterface
        public String startLocationTramos(String token, String tramos) {
            if (tramos == null || !tramos.matches("[0-9]{1,2}-[0-9]{1,2}(,[0-9]{1,2}-[0-9]{1,2})?")) return "horario";
            try {
                String[] p = tramos.split(",");
                int prevFin = 0;
                for (int i = 0; i < p.length; i++) {
                    String[] x = p[i].split("-");
                    int a = Integer.parseInt(x[0]), b = Integer.parseInt(x[1]);
                    if (a < 0 || b > 24 || a >= b || a < prevFin) return "horario";
                    prevFin = b;
                }
                String[] primero = p[0].split("-"), ultimo = p[p.length - 1].split("-");
                return arrancarUbicacion(token, Integer.parseInt(primero[0]), Integer.parseInt(ultimo[1]), tramos);
            } catch (Throwable t) {
                return "horario";
            }
        }

        /* La forma nueva: solo la sesión, a cualquier hora (el servicio decide solo cuándo tomar posiciones). La página la llama cada
           minuto con la app abierta, y así el servicio también se entera si cambió la sesión. */
        @JavascriptInterface
        public String startLocationSiempre(String token) {
            return arrancarUbicacion(token, -1, -1, null);
        }

        /* El latido (ubicación prendida, permiso y batería, sin posiciones) arranca recién cuando la página confirma que el técnico ya vio el aviso.
           Devuelve «si» (también sirve para saber que este APK sabe mandar latidos: los anteriores no tienen este método). */
        @JavascriptInterface
        public String activarLatido(boolean si) {
            try {
                getSharedPreferences(UbicacionService.PREFS, Context.MODE_PRIVATE).edit().putBoolean(UbicacionService.P_LATIDO, si).apply();
                return "si";
            } catch (Throwable t) {
                return "error";
            }
        }

        /* «si» / «no»: si la app tiene el permiso de ubicación «todo el tiempo» (sin él, con la app cerrada puede no poder leer el GPS) */
        @JavascriptInterface
        public String ubicacionSiempre() {
            try { return tieneUbicacionSiempre() ? "si" : "no"; } catch (Throwable t) { return "no"; }
        }

        /* Pide «Permitir todo el tiempo». Desde Android 11 el sistema no muestra un cuadro: abre la pantalla de permisos de la app,
           donde el técnico elige «Permitir todo el tiempo». Devuelve «ya» (ya estaba), «pedido» o «permiso» (primero falta el permiso común). */
        @JavascriptInterface
        public String pedirUbicacionSiempre() {
            try {
                if (!hasLocationPermission()) return "permiso";
                if (tieneUbicacionSiempre()) return "ya";
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try { requestPermissions(new String[]{"android.permission.ACCESS_BACKGROUND_LOCATION"}, REQ_BG); } catch (Throwable t) { /* nada */ }
                    }
                });
                return "pedido";
            } catch (Throwable t) {
                return "error";
            }
        }

        /* Lo que Android sabe con certeza (no lo que la página pudo o no pudo leer con el GPS del navegador): si la app tiene el
           permiso de ubicación y si la ubicación del celular está prendida (GPS o red). Dos caracteres, «1»/«0»: permiso primero,
           ubicación después (por ejemplo «10» = con permiso, pero con la ubicación apagada). La página usa esto para no dejar
           usar la app en horario de trabajo si falta alguna de las dos. */
        @JavascriptInterface
        public String ubicEstado() {
            try {
                boolean perm = hasLocationPermission();
                boolean gps = true;
                try {
                    LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
                    if (lm != null) {
                        if (Build.VERSION.SDK_INT >= 28) {
                            // isLocationEnabled() refleja la llave general «Ubicación» tal cual la ve el técnico, sin depender de
                            // qué proveedor exista o esté registrado en este celular en particular (isProviderEnabled(NETWORK_PROVIDER)
                            // es conocido por quedar en «prendido» aunque la ubicación esté apagada en varios equipos, sobre todo
                            // MIUI/Xiaomi, muy comunes acá). Se compila contra el android.jar de la API 23 (el minSdkVersion de la
                            // app), que no tiene este método todavía: se llama por reflexión, como ya se hace en el resto del archivo.
                            gps = (Boolean) LocationManager.class.getMethod("isLocationEnabled").invoke(lm);
                        } else {
                            gps = lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
                        }
                    }
                } catch (Throwable t) { gps = true; }   // sin dato: no se bloquea por las dudas
                return (perm ? "1" : "0") + (gps ? "1" : "0");
            } catch (Throwable t) {
                return "11";   // sin dato: no se bloquea por las dudas
            }
        }

        /* Lleva directo a la pantalla de Android donde se prende o apaga la ubicación (no a los Ajustes en general): un solo toque
           menos que «Ajustes → Ubicación». La usa el técnico desde el bloqueo cuando tiene el GPS apagado. */
        @JavascriptInterface
        public void abrirAjustesUbicacion() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try { startActivity(new Intent(android.provider.Settings.ACTION_LOCATION_SOURCE_SETTINGS)); } catch (Throwable t) { /* nada */ }
                }
            });
        }

        /* Lleva directo a la ficha de la app en Ajustes (Permisos está a un toque de ahí), en vez de dejar que el técnico tenga que
           ir buscando «Ajustes → Aplicaciones → Gestión YAPUR → Permisos». La usa el bloqueo cuando falta el permiso de ubicación. */
        @JavascriptInterface
        public void abrirAjustesPermiso() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try { startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))); } catch (Throwable t) { /* nada */ }
                }
            });
        }

        private String arrancarUbicacion(String token, int desde, int hasta, String tramos) {
            try {
                if (token == null || token.length() < 8 || token.length() > 1000) return "token";
                if (!hasLocationPermission()) return "permiso";   // el permiso lo pide la página con el GPS de la ventana; al minuto vuelve a intentar
                /* la sesión queda guardada (solo en la memoria privada de la app) para que el servicio pueda volver solo si el celular se reinicia */
                getSharedPreferences(UbicacionService.PREFS, Context.MODE_PRIVATE).edit()
                    .putBoolean(UbicacionService.P_ACTIVO, true).putString(UbicacionService.P_TOKEN, token).apply();
                UbicacionService.token = token;
                if (!UbicacionService.running) {
                    Intent it = new Intent(MainActivity.this, UbicacionService.class);
                    if (desde >= 0) {
                        it.putExtra(UbicacionService.EXTRA_DESDE, desde);
                        it.putExtra(UbicacionService.EXTRA_HASTA, hasta);
                    }
                    if (tramos != null) it.putExtra(UbicacionService.EXTRA_TRAMOS, tramos);
                    if (Build.VERSION.SDK_INT >= 26) {
                        Context.class.getMethod("startForegroundService", Intent.class).invoke(MainActivity.this, it);
                    } else {
                        startService(it);
                    }
                }
                pedirNotificaciones();
                pedirSinRestriccionBateria();
                return "ok";
            } catch (Throwable t) {
                return "error";
            }
        }

        /* ---- avisos de la oficina (administrador y oficina): notificaciones con la app cerrada ---- */

        /* La página lo llama al entrar y cada vez que vuelve a verse, con la sesión. Arranca el servicio de avisos (si ya está andando, solo le pasa la sesión)
           y pide, una vez, el permiso de notificaciones y que la app quede sin restricción de batería. Devuelve «ok», «token» o «error». */
        @JavascriptInterface
        public String startAvisos(String token) {
            try {
                if (token == null || token.length() < 8 || token.length() > 1000) return "token";
                getSharedPreferences(AvisosService.PREFS, Context.MODE_PRIVATE).edit()
                    .putBoolean(AvisosService.P_ACTIVO, true).putString(AvisosService.P_TOKEN, token).apply();
                AvisosService.token = token;
                if (!AvisosService.running) {
                    Intent it = new Intent(MainActivity.this, AvisosService.class);
                    if (Build.VERSION.SDK_INT >= 26) {
                        Context.class.getMethod("startForegroundService", Intent.class).invoke(MainActivity.this, it);
                    } else {
                        startService(it);
                    }
                }
                pedirNotificaciones();
                pedirSinRestriccionBateria();
                return "ok";
            } catch (Throwable t) {
                return "error";
            }
        }

        /* El usuario cerró sesión, o apagó los avisos en este celular */
        @JavascriptInterface
        public void stopAvisos() {
            AvisosService.desactivar(MainActivity.this);
            try { stopService(new Intent(MainActivity.this, AvisosService.class)); } catch (Throwable t) { /* ya estaba parado */ }
        }

        /* «Mandarme un aviso de prueba»: el servicio pregunta ya mismo, sin esperar al próximo turno */
        @JavascriptInterface
        public void avisosAhora() {
            try {
                AvisosService s = AvisosService.yo;
                if (AvisosService.running && s != null) s.pulso();
            } catch (Throwable t) { /* nada */ }
        }

        /* Cómo está el servicio, para la tarjeta de «Mi cuenta»: {"corre":…,"activo":…,"notif":…,"bateria":…,"ult":ms de la última consulta bien,"cod":cómo terminó la última} */
        @JavascriptInterface
        public String avisosEstado() {
            try {
                SharedPreferences sp = getSharedPreferences(AvisosService.PREFS, Context.MODE_PRIVATE);
                boolean notif = true;
                if (Build.VERSION.SDK_INT >= 24) {
                    NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                    notif = Boolean.TRUE.equals(NotificationManager.class.getMethod("areNotificationsEnabled").invoke(nm));
                }
                boolean bat = true;
                android.os.PowerManager pm = (android.os.PowerManager) getSystemService(Context.POWER_SERVICE);
                if (Build.VERSION.SDK_INT >= 23 && pm != null) bat = pm.isIgnoringBatteryOptimizations(getPackageName());
                return "{\"v\":1,\"corre\":" + AvisosService.running + ",\"activo\":" + sp.getBoolean(AvisosService.P_ACTIVO, false)
                    + ",\"notif\":" + notif + ",\"bateria\":" + bat + ",\"ult\":" + sp.getLong(AvisosService.P_ULT_OK, 0L)
                    + ",\"cod\":" + sp.getInt(AvisosService.P_ULT_COD, 0) + "}";
            } catch (Throwable t) {
                return "{\"v\":1,\"corre\":false,\"activo\":false,\"notif\":true,\"bateria\":true,\"ult\":0,\"cod\":0}";
            }
        }

        /* Abre el cuadro de Android para dejar la app «sin restricción» de batería (sin el límite de tiempo entre pedidos de la ubicación) */
        @JavascriptInterface
        public String avisosBateria() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        try {
                            startActivity(new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
                        } catch (ActivityNotFoundException e) {
                            startActivity(new Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                        }
                    } catch (Throwable t) { /* el celular no tiene esa pantalla */ }
                }
            });
            return "ok";
        }

        /* Abre las notificaciones de la app en los ajustes de Android (para cuando están bloqueadas) */
        @JavascriptInterface
        public String avisosAjustes() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent i = new Intent("android.settings.APP_NOTIFICATION_SETTINGS");
                        i.putExtra("android.provider.extra.APP_PACKAGE", getPackageName());
                        startActivity(i);
                    } catch (Throwable t) {
                        try {
                            startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
                        } catch (Throwable t2) { /* nada */ }
                    }
                }
            });
            return "ok";
        }

        /* Cierre de sesión (o el servidor dijo que ya no vale): el servicio se detiene y se borra la sesión guardada */
        @JavascriptInterface
        public void stopLocation() {
            UbicacionService.desactivar(MainActivity.this);
            try { stopService(new Intent(MainActivity.this, UbicacionService.class)); } catch (Throwable t) { /* ya estaba parado */ }
        }

        @JavascriptInterface
        public void reload() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() { if (web != null) web.loadUrl(Config.SERVER_URL + "/"); }
            });
        }
    }
}
