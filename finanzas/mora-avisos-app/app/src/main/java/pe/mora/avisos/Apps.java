package pe.mora.avisos;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;

import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/** Qué apps se leen y qué avisos traen plata. */
final class Apps {
    private Apps() {}

    /** Las que se leen de entrada (después se puede apagar cualquiera). */
    static final Map<String, String> CONOCIDAS = new LinkedHashMap<>();

    static {
        CONOCIDAS.put("com.bcp.innovacxion.yapeapp", "Yape");
        CONOCIDAS.put("com.bcp.bank.bcp", "BCP");
        CONOCIDAS.put("pe.com.interbank.mobilebanking", "Interbank");
        CONOCIDAS.put("com.google.android.apps.walletnfcrel", "Billetera de Google");
        CONOCIDAS.put("com.bbva.nxt_peru", "BBVA");
        CONOCIDAS.put("pe.com.scotiabank.blpm.android.client", "Scotiabank");
        CONOCIDAS.put("com.google.android.gm", "Gmail");
        CONOCIDAS.put("com.google.android.apps.messaging", "Mensajes");
        CONOCIDAS.put("com.android.mms", "Mensajes");
        CONOCIDAS.put("com.samsung.android.messaging", "Mensajes");
    }

    /** Correo y SMS: llegan de todo, así que además tienen que hablar de plata. */
    private static final Set<String> CORREO_Y_SMS = new HashSet<>(Arrays.asList(
            "com.google.android.gm", "com.google.android.apps.messaging", "com.android.mms",
            "com.samsung.android.messaging", "com.microsoft.office.outlook"));

    /** WhatsApp ya lo lee MORA por su lado: acá nunca. */
    private static final Set<String> NUNCA = new HashSet<>(Arrays.asList(
            "com.whatsapp", "com.whatsapp.w4b", "pe.mora.avisos"));

    // "S/ 5", "S/. 510.00", "PEN 16.54", "soles 20"
    private static final Pattern PLATA = Pattern.compile("(?i)(S/\\.?\\s*\\d|\\bPEN\\s*\\d|\\bsoles?\\s+\\d)");
    private static final Pattern DE_BANCO = Pattern.compile(
            "(?i)(consumo|compra|transacci|tarjeta|cargo|abono|dep[oó]sit|transfer|yape|plin|pago|retir|recibiste|enviaste|operaci)");
    // Una app que no está en la lista pero se llama como banco o billetera.
    private static final Pattern NOMBRE_DE_BANCO = Pattern.compile(
            "(?i)\\b(yape|plin|sip|bcp|interbank|bbva|scotiabank|banco|bank|banca|billetera|wallet|caja|financiera|tunki|agora|ligo)\\b");

    static boolean nunca(String paquete) {
        return NUNCA.contains(paquete);
    }

    static boolean tienePlata(String texto) {
        return PLATA.matcher(texto).find();
    }

    static boolean esCorreoOSms(String paquete) {
        return CORREO_Y_SMS.contains(paquete);
    }

    static boolean hablaDeBanco(String texto) {
        return DE_BANCO.matcher(texto).find();
    }

    /** ¿Se leen los avisos de esta app? */
    static boolean seLee(Context c, String paquete, String nombre) {
        if (nunca(paquete)) return false;
        Boolean eligio = Prefs.eleccion(c, paquete);
        if (eligio != null) return eligio;
        return CONOCIDAS.containsKey(paquete) || pareceBanco(nombre);
    }

    static boolean pareceBanco(String nombre) {
        return NOMBRE_DE_BANCO.matcher(nombre).find();
    }

    static String nombre(Context c, String paquete) {
        try {
            PackageManager pm = c.getPackageManager();
            ApplicationInfo info = pm.getApplicationInfo(paquete, 0);
            CharSequence n = pm.getApplicationLabel(info);
            if (n != null && n.length() > 0) return n.toString();
        } catch (PackageManager.NameNotFoundException | RuntimeException ignorado) {
        }
        String conocida = CONOCIDAS.get(paquete);
        return conocida != null ? conocida : paquete;
    }

    static boolean instalada(Context c, String paquete) {
        try {
            c.getPackageManager().getApplicationInfo(paquete, 0);
            return true;
        } catch (PackageManager.NameNotFoundException | RuntimeException e) {
            return false;
        }
    }
}
