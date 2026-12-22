package pe.boxdelivery.voz;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/**
 * "Compartir mi ubicación": le manda al bot dónde está el celular, para que
 * "Mi asistente" (en el panel) muestre el mapa y aprenda dónde queda cada
 * local y dónde esperas pedidos.
 *
 * Cada 30 segundos cuando te mueves (o cada 20 m), y cada 5 minutos cuando
 * estás quieto. Los puntos se juntan y se mandan cada minuto; si no hay
 * internet se guardan y se mandan después. Mientras está prendido se ve un
 * aviso fijo: así siempre sabes que está compartiendo.
 */
public class UbicacionService extends Service {
    private static final String CANAL = "ubicacion_estado";
    private static final int NOTIF_ID = 2;
    private static final long CADA_MOVIENDOSE_MS = 30_000;
    private static final float CADA_METROS = 20f;
    private static final long CADA_QUIETO_MS = 5 * 60_000;
    private static final long ENVIAR_CADA_MS = 60_000;
    private static final int MAX_GUARDADOS = 500;

    static volatile boolean corriendo = false;
    static volatile long ultimoEnvioMs = 0;
    static volatile String estado = "Apagada";

    private LocationManager lm;
    private HandlerThread hilo;
    private Handler trabajo;
    private long ultimoPuntoMs = 0;
    private final JSONArray porMandar = new JSONArray();

    private final LocationListener oyente = new LocationListener() {
        @Override
        public void onLocationChanged(Location l) {
            anotar(l);
        }

        @Override
        public void onProviderEnabled(String p) {}

        @Override
        public void onProviderDisabled(String p) {
            if (LocationManager.GPS_PROVIDER.equals(p)) estado = "El GPS del celular está apagado: préndelo.";
        }
    };

    static boolean tienePermiso(Context c) {
        return c.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || c.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    static void prender(Context c) {
        Prefs.setUbicacion(c, true);
        c.startForegroundService(new Intent(c, UbicacionService.class));
    }

    static void apagar(Context c) {
        Prefs.setUbicacion(c, false);
        c.stopService(new Intent(c, UbicacionService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel canal = new NotificationChannel(CANAL, "Compartiendo ubicación", NotificationManager.IMPORTANCE_LOW);
        canal.setDescription("Aviso fijo mientras la app le manda tu ubicación al bot.");
        canal.setShowBadge(false);
        nm.createNotificationChannel(canal);
        lm = getSystemService(LocationManager.class);
        hilo = new HandlerThread("ubicacion");
        hilo.start();
        trabajo = new Handler(hilo.getLooper());
        cargarGuardados();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification n = aviso();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIF_ID, n);
        }
        if (!tienePermiso(this) || !Prefs.vinculada(this)) {
            estado = !Prefs.vinculada(this) ? "Primero vincula la app." : "Falta el permiso de ubicación.";
            Prefs.setUbicacion(this, false);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!corriendo) empezar();
        return START_STICKY;
    }

    private void empezar() {
        corriendo = true;
        estado = "Buscando tu ubicación…";
        try {
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, CADA_MOVIENDOSE_MS, CADA_METROS, oyente, hilo.getLooper());
            } else {
                estado = "El GPS del celular está apagado: préndelo.";
            }
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 60_000, 50f, oyente, hilo.getLooper());
            }
        } catch (SecurityException e) {
            estado = "Falta el permiso de ubicación.";
        }
        trabajo.postDelayed(quieto, CADA_QUIETO_MS);
        trabajo.postDelayed(enviar, ENVIAR_CADA_MS);
    }

    // Quieto, el GPS no avisa nada (no se movió 20 m): cada 5 minutos se
    // manda igual dónde está, para que el bot sepa que sigue ahí.
    private final Runnable quieto = new Runnable() {
        @Override
        public void run() {
            if (!corriendo) return;
            if (System.currentTimeMillis() - ultimoPuntoMs >= CADA_QUIETO_MS - 5_000) {
                try {
                    Location l = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                    if (l == null) l = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
                    if (l != null) {
                        Location copia = new Location(l);
                        copia.setTime(System.currentTimeMillis());
                        copia.setSpeed(0f);
                        anotar(copia);
                    }
                } catch (SecurityException ignorado) {
                }
            }
            trabajo.postDelayed(this, CADA_QUIETO_MS);
        }
    };

    private final Runnable enviar = new Runnable() {
        @Override
        public void run() {
            if (!corriendo) return;
            mandar();
            trabajo.postDelayed(this, ENVIAR_CADA_MS);
        }
    };

    private void anotar(Location l) {
        // Lecturas de antena muy imprecisas no sirven si ya hay GPS.
        if (l.hasAccuracy() && l.getAccuracy() > 150) return;
        try {
            JSONObject p = new JSONObject();
            p.put("ms", l.getTime() > 0 ? l.getTime() : System.currentTimeMillis());
            p.put("lat", l.getLatitude());
            p.put("lng", l.getLongitude());
            if (l.hasAccuracy()) p.put("acc", Math.round(l.getAccuracy()));
            if (l.hasSpeed()) p.put("vel", l.getSpeed());
            synchronized (porMandar) {
                porMandar.put(p);
                while (porMandar.length() > MAX_GUARDADOS) porMandar.remove(0);
            }
            ultimoPuntoMs = System.currentTimeMillis();
            if (ultimoEnvioMs == 0) estado = "Compartiendo tu ubicación.";
        } catch (Exception ignorado) {
        }
    }

    private void mandar() {
        String cuerpo;
        int cuantos;
        synchronized (porMandar) {
            cuantos = porMandar.length();
            if (cuantos == 0) return;
            cuerpo = "{\"puntos\":" + porMandar.toString() + "}";
        }
        HttpURLConnection c = null;
        try {
            URL url = new URL(Prefs.url(this) + "/voz/ubicacion?t=" + URLEncoder.encode(Prefs.llave(this), "UTF-8"));
            c = (HttpURLConnection) url.openConnection();
            c.setConnectTimeout(15_000);
            c.setReadTimeout(20_000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            try (OutputStream o = c.getOutputStream()) {
                o.write(cuerpo.getBytes(StandardCharsets.UTF_8));
            }
            int codigo = c.getResponseCode();
            if (codigo == 200) {
                synchronized (porMandar) {
                    for (int i = 0; i < cuantos && porMandar.length() > 0; i++) porMandar.remove(0);
                }
                ultimoEnvioMs = System.currentTimeMillis();
                estado = "Compartiendo tu ubicación.";
            } else if (codigo == 401) {
                estado = "El bot no reconoce la llave: vuelve a vincular la app.";
            } else {
                estado = "El bot respondió " + codigo + ". Se reintenta solo.";
            }
        } catch (Exception e) {
            estado = "Sin internet: se guarda y se manda después.";
        } finally {
            if (c != null) c.disconnect();
            guardarPendientes();
        }
    }

    private void cargarGuardados() {
        try {
            JSONArray guardados = new JSONArray(Prefs.ubicacionesPendientes(this));
            for (int i = 0; i < guardados.length(); i++) porMandar.put(guardados.get(i));
        } catch (Exception ignorado) {
        }
    }

    private void guardarPendientes() {
        synchronized (porMandar) {
            Prefs.setUbicacionesPendientes(this, porMandar.toString());
        }
    }

    private Notification aviso() {
        PendingIntent abrir = PendingIntent.getActivity(this, 2, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this, CANAL)
                .setSmallIcon(R.drawable.ic_voz)
                .setContentTitle("📍 Compartiendo tu ubicación con el bot")
                .setContentText("Toca para abrir la app y apagarlo.")
                .setContentIntent(abrir)
                .setOngoing(true)
                .build();
    }

    @Override
    public void onDestroy() {
        corriendo = false;
        estado = "Apagada";
        try {
            lm.removeUpdates(oyente);
        } catch (Exception ignorado) {
        }
        trabajo.removeCallbacksAndMessages(null);
        // Lo último que quedó por mandar sale antes de cerrar.
        Thread ultimo = new Thread(this::mandar);
        ultimo.start();
        hilo.quitSafely();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
