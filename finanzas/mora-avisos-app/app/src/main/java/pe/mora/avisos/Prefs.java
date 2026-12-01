package pe.mora.avisos;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/** Lo que la app recuerda: a qué MORA está vinculada, qué apps lee y cómo le fue al mandar. */
final class Prefs {
    private static final String ARCHIVO = "avisos";

    private Prefs() {}

    static SharedPreferences p(Context c) {
        return c.getApplicationContext().getSharedPreferences(ARCHIVO, Context.MODE_PRIVATE);
    }

    static String url(Context c) {
        return p(c).getString("url", "");
    }

    static String llave(Context c) {
        return p(c).getString("llave", "");
    }

    static boolean vinculada(Context c) {
        return !url(c).isEmpty() && !llave(c).isEmpty();
    }

    static void vincular(Context c, String url, String llave) {
        String limpia = url.trim();
        while (limpia.endsWith("/")) limpia = limpia.substring(0, limpia.length() - 1);
        p(c).edit().putString("url", limpia).putString("llave", llave.trim()).remove("error").apply();
    }

    // ---------- Qué apps se leen: lo que eligió él, o lo de siempre ----------
    /** null = no eligió (vale lo de siempre); true/false = lo que marcó. */
    static Boolean eleccion(Context c, String paquete) {
        Set<String> si = p(c).getStringSet("apps_si", new HashSet<>());
        Set<String> no = p(c).getStringSet("apps_no", new HashSet<>());
        if (si.contains(paquete)) return Boolean.TRUE;
        if (no.contains(paquete)) return Boolean.FALSE;
        return null;
    }

    static void elegir(Context c, String paquete, boolean leer) {
        Set<String> si = new HashSet<>(p(c).getStringSet("apps_si", new HashSet<>()));
        Set<String> no = new HashSet<>(p(c).getStringSet("apps_no", new HashSet<>()));
        si.remove(paquete);
        no.remove(paquete);
        (leer ? si : no).add(paquete);
        p(c).edit().putStringSet("apps_si", si).putStringSet("apps_no", no).apply();
    }

    // ---------- Apps que mostraron plata (para poder elegirlas) ----------
    static synchronized JSONObject vistas(Context c) {
        try {
            return new JSONObject(p(c).getString("vistas", "{}"));
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    static synchronized void verApp(Context c, String paquete, String nombre, String muestra) {
        JSONObject v = vistas(c);
        try {
            JSONObject app = new JSONObject();
            app.put("nombre", nombre);
            app.put("muestra", muestra.length() > 120 ? muestra.substring(0, 120) + "…" : muestra);
            app.put("ms", System.currentTimeMillis());
            v.put(paquete, app);
        } catch (JSONException ignorado) {
        }
        p(c).edit().putString("vistas", v.toString()).apply();
    }

    // ---------- Para no mandar dos veces el mismo aviso ----------
    static synchronized boolean yaVisto(Context c, String huella) {
        JSONArray lista;
        try {
            lista = new JSONArray(p(c).getString("huellas", "[]"));
        } catch (JSONException e) {
            lista = new JSONArray();
        }
        for (int i = 0; i < lista.length(); i++) {
            if (huella.equals(lista.optString(i))) return true;
        }
        lista.put(huella);
        while (lista.length() > 300) lista.remove(0);
        p(c).edit().putString("huellas", lista.toString()).apply();
        return false;
    }

    // ---------- Cómo le fue ----------
    static void envioBien(Context c, int cuantos) {
        SharedPreferences.Editor e = p(c).edit();
        e.putLong("ultimoEnvio", System.currentTimeMillis());
        e.putInt("enviados", p(c).getInt("enviados", 0) + cuantos);
        e.remove("error");
        e.apply();
    }

    static void envioMal(Context c, String error) {
        p(c).edit().putString("error", error).putLong("ultimoError", System.currentTimeMillis()).apply();
    }

    static String error(Context c) {
        return p(c).getString("error", "");
    }

    static long ultimoEnvio(Context c) {
        return p(c).getLong("ultimoEnvio", 0);
    }

    static int enviados(Context c) {
        return p(c).getInt("enviados", 0);
    }

    /** Los últimos avisos que leyó (para verlos en la pantalla). */
    static synchronized void anotarLeido(Context c, String linea) {
        JSONArray lista;
        try {
            lista = new JSONArray(p(c).getString("leidos", "[]"));
        } catch (JSONException e) {
            lista = new JSONArray();
        }
        lista.put(linea);
        while (lista.length() > 15) lista.remove(0);
        p(c).edit().putString("leidos", lista.toString()).apply();
    }

    static synchronized JSONArray leidos(Context c) {
        try {
            return new JSONArray(p(c).getString("leidos", "[]"));
        } catch (JSONException e) {
            return new JSONArray();
        }
    }
}
