package pe.mora.avisos;

import android.app.Notification;
import android.content.ComponentName;
import android.os.Bundle;
import android.os.Parcelable;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import org.json.JSONException;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Lee cada notificación que llega. Solo pasa a MORA las de las apps elegidas
 * (Yape, Interbank, Sip, BCP, Billetera de Google…) y que traen plata
 * ("S/ 5", "PEN 16.54"). Lo demás (WhatsApp, mensajes, etc.) ni se guarda.
 */
public class LectorAvisos extends NotificationListenerService {
    static volatile boolean conectado = false;

    @Override
    public void onListenerConnected() {
        conectado = true;
        Enviador.enviarPronto(this);
    }

    @Override
    public void onListenerDisconnected() {
        conectado = false;
        try {
            requestRebind(new ComponentName(this, LectorAvisos.class));
        } catch (RuntimeException ignorado) {
        }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        try {
            leer(sbn);
        } catch (RuntimeException ignorado) {
            // Un aviso raro nunca tiene que tumbar el lector.
        }
    }

    private void leer(StatusBarNotification sbn) {
        String paquete = sbn.getPackageName();
        if (paquete == null || Apps.nunca(paquete)) return;
        Notification n = sbn.getNotification();
        if (n == null || n.extras == null) return;
        // El resumen de un grupo repite lo de sus avisos; los fijos ("Yape
        // está activo") no son pagos.
        if ((n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
        if ((n.flags & Notification.FLAG_ONGOING_EVENT) != 0) return;

        Bundle e = n.extras;
        String titulo = texto(e.getCharSequence(Notification.EXTRA_TITLE_BIG));
        if (titulo.isEmpty()) titulo = texto(e.getCharSequence(Notification.EXTRA_TITLE));
        String cuerpo = texto(e.getCharSequence(Notification.EXTRA_BIG_TEXT));
        if (cuerpo.isEmpty()) cuerpo = texto(e.getCharSequence(Notification.EXTRA_TEXT));
        if (cuerpo.isEmpty()) {
            CharSequence[] lineas = e.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
            if (lineas != null && lineas.length > 0) cuerpo = texto(lineas[lineas.length - 1]);
        }
        if (cuerpo.isEmpty()) cuerpo = ultimoMensaje(e);
        String completo = (titulo + " " + cuerpo).trim();
        if (!Apps.tienePlata(completo)) return;

        String nombre = Apps.nombre(this, paquete);
        Prefs.verApp(this, paquete, nombre, completo);
        if (!Apps.seLee(this, paquete, nombre)) return;
        if (Apps.esCorreoOSms(paquete) && !Apps.hablaDeBanco(completo)) return;

        long ahora = System.currentTimeMillis();
        long ms = n.when > 0 && n.when <= ahora + 60_000 && n.when > ahora - 7L * 24 * 3600_000 ? n.when : sbn.getPostTime();
        // El mismo aviso actualizado o repetido por Android: una sola vez.
        String marca = n.when > 0 ? String.valueOf(n.when) : sbn.getKey() + "|" + (sbn.getPostTime() / 600_000);
        String huella = paquete + "|" + titulo + "|" + cuerpo + "|" + marca;
        if (Prefs.yaVisto(this, Integer.toHexString(huella.hashCode()) + ":" + huella.length())) return;

        JSONObject aviso = new JSONObject();
        try {
            aviso.put("app", nombre);
            aviso.put("paquete", paquete);
            aviso.put("titulo", titulo);
            aviso.put("texto", cuerpo);
            aviso.put("ms", ms);
        } catch (JSONException ex) {
            return;
        }
        Cola.agregar(this, aviso);
        String hora = new SimpleDateFormat("dd/MM HH:mm", new Locale("es", "PE")).format(new Date(ms));
        Prefs.anotarLeido(this, hora + " · " + nombre + ": " + (completo.length() > 110 ? completo.substring(0, 110) + "…" : completo));
        Enviador.enviarPronto(this);
    }

    private static String texto(CharSequence cs) {
        return cs == null ? "" : cs.toString().trim();
    }

    /** Las apps de mensajes (SMS) ponen el texto en una conversación. */
    private static String ultimoMensaje(Bundle e) {
        Parcelable[] mensajes = e.getParcelableArray(Notification.EXTRA_MESSAGES);
        if (mensajes == null || mensajes.length == 0) return "";
        Parcelable ultimo = mensajes[mensajes.length - 1];
        return ultimo instanceof Bundle ? texto(((Bundle) ultimo).getCharSequence("text")) : "";
    }
}
