package pe.mora.avisos;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/**
 * Los avisos que todavía no llegaron a MORA (sin internet, servidor
 * reiniciando…). Se guardan en un archivo: si Android cierra la app, no se
 * pierden.
 */
final class Cola {
    private static final int MAXIMO = 500;

    private Cola() {}

    private static File archivo(Context c) {
        return new File(c.getApplicationContext().getFilesDir(), "cola.json");
    }

    static synchronized JSONArray leer(Context c) {
        File f = archivo(c);
        if (!f.exists()) return new JSONArray();
        try {
            return new JSONArray(new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8));
        } catch (IOException | JSONException e) {
            return new JSONArray();
        }
    }

    private static void escribir(Context c, JSONArray lista) {
        File f = archivo(c);
        File tmp = new File(f.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(lista.toString().getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        } catch (IOException e) {
            return;
        }
        if (!tmp.renameTo(f)) tmp.delete();
    }

    static synchronized void agregar(Context c, JSONObject aviso) {
        JSONArray lista = leer(c);
        lista.put(aviso);
        while (lista.length() > MAXIMO) lista.remove(0);
        escribir(c, lista);
    }

    /** Saca los primeros n (los que ya llegaron). */
    static synchronized void quitarPrimeros(Context c, int n) {
        JSONArray lista = leer(c);
        JSONArray resto = new JSONArray();
        for (int i = n; i < lista.length(); i++) {
            try {
                resto.put(lista.get(i));
            } catch (JSONException ignorado) {
            }
        }
        escribir(c, resto);
    }

    static int cuantos(Context c) {
        return leer(c).length();
    }
}
