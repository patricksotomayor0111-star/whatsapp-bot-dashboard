package pe.mora.avisos;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Manda a MORA (/movil/avisos) lo que hay en la cola. */
final class Enviador {
    private static final int LOTE = 50;
    private static final int ID_REINTENTO = 4071;
    private static final ExecutorService HILO = Executors.newSingleThreadExecutor();

    private Enviador() {}

    /** Manda en segundo plano; si no se pudo, queda programado el reintento. */
    static void enviarPronto(Context c) {
        Context app = c.getApplicationContext();
        HILO.execute(() -> {
            if (enviarAhora(app)) programarReintento(app);
        });
    }

    /** Devuelve true si quedó algo sin mandar (para volver a intentar). */
    static synchronized boolean enviarAhora(Context c) {
        if (!Prefs.vinculada(c)) return false; // se manda cuando la vincule
        while (true) {
            JSONArray cola = Cola.leer(c);
            if (cola.length() == 0) return false;
            int n = Math.min(LOTE, cola.length());
            JSONArray lote = new JSONArray();
            for (int i = 0; i < n; i++) lote.put(cola.opt(i));
            int codigo;
            try {
                JSONObject cuerpo = new JSONObject();
                cuerpo.put("avisos", lote);
                codigo = pedir(c, "POST", "/movil/avisos", cuerpo.toString()).codigo;
            } catch (IOException | JSONException e) {
                Prefs.envioMal(c, "Sin conexión con MORA (" + e.getClass().getSimpleName() + "). Se manda solo cuando vuelva el internet.");
                return true;
            }
            if (codigo == 200) {
                Cola.quitarPrimeros(c, n);
                Prefs.envioBien(c, n);
                continue;
            }
            if (codigo == 401) {
                Prefs.envioMal(c, "La llave no sirve: vuelve a vincular la app desde MORA → Mis cuentas.");
                return false;
            }
            if (codigo == 400 || codigo == 413) {
                // Ese lote no lo va a aceptar nunca: se descarta para no trabar los que siguen.
                Cola.quitarPrimeros(c, n);
                Prefs.envioMal(c, "MORA no aceptó " + n + " avisos (error " + codigo + ").");
                continue;
            }
            Prefs.envioMal(c, "MORA no respondió bien (error " + codigo + "). Se vuelve a intentar solo.");
            return true;
        }
    }

    static void programarReintento(Context c) {
        JobScheduler js = c.getSystemService(JobScheduler.class);
        if (js == null) return;
        JobInfo job = new JobInfo.Builder(ID_REINTENTO, new ComponentName(c, ReintentoJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setMinimumLatency(30_000)
                .setBackoffCriteria(60_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
                .setPersisted(true)
                .build();
        try {
            js.schedule(job);
        } catch (RuntimeException ignorado) {
        }
    }

    // ---------- Probar la conexión (botón de la pantalla) ----------
    /** Devuelve el nombre de la cuenta de MORA, o lanza el error para mostrarlo. */
    static String probar(Context c) throws IOException {
        if (!Prefs.vinculada(c)) throw new IOException("Primero vincula la app.");
        Respuesta r = pedir(c, "GET", "/movil/ping", null);
        if (r.codigo == 401) throw new IOException("La llave no sirve: vuelve a vincular desde MORA → Mis cuentas.");
        if (r.codigo != 200) throw new IOException("MORA respondió con error " + r.codigo + ".");
        try {
            return new JSONObject(r.cuerpo).optString("nombre", "");
        } catch (JSONException e) {
            throw new IOException("Esa dirección no es MORA.");
        }
    }

    private static final class Respuesta {
        final int codigo;
        final String cuerpo;

        Respuesta(int codigo, String cuerpo) {
            this.codigo = codigo;
            this.cuerpo = cuerpo;
        }
    }

    private static Respuesta pedir(Context c, String metodo, String ruta, String cuerpo) throws IOException {
        String direccion = Prefs.url(c) + ruta + "?t=" + Uri.encode(Prefs.llave(c));
        HttpURLConnection con = (HttpURLConnection) new URL(direccion).openConnection();
        try {
            con.setConnectTimeout(15_000);
            con.setReadTimeout(20_000);
            con.setRequestMethod(metodo);
            con.setRequestProperty("X-Llave", Prefs.llave(c));
            con.setRequestProperty("Accept", "application/json");
            if (cuerpo != null) {
                byte[] bytes = cuerpo.getBytes(StandardCharsets.UTF_8);
                con.setDoOutput(true);
                con.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                con.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = con.getOutputStream()) {
                    out.write(bytes);
                }
            }
            int codigo = con.getResponseCode();
            InputStream in = codigo < 400 ? con.getInputStream() : con.getErrorStream();
            return new Respuesta(codigo, in == null ? "" : leerTodo(in));
        } finally {
            con.disconnect();
        }
    }

    private static String leerTodo(InputStream in) throws IOException {
        try (InputStream i = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = i.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > 64_000) break;
            }
            return out.toString("UTF-8");
        }
    }
}
