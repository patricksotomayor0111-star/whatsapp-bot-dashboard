package pe.mora.avisos;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ComponentName;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.text.InputType;
import android.text.format.DateUtils;
import android.util.TypedValue;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * La pantalla: el permiso para leer las notificaciones, con qué MORA está
 * vinculada, qué apps lee, los pasos para que Xiaomi no la cierre y lo
 * último que mandó.
 */
public class MainActivity extends Activity {
    private static final int VERDE = Color.parseColor("#16A34A");
    private static final int GRIS = Color.parseColor("#64748B");
    private static final int ROJO = Color.parseColor("#B91C1C");
    private static final int AMBAR = Color.parseColor("#B45309");
    private static final int TEXTO = Color.parseColor("#0F172A");
    private static final int SUAVE = Color.parseColor("#64748B");

    private final Handler handler = new Handler(Looper.getMainLooper());
    private TextView txtEstado;
    private Button btnPermiso;
    private TextView txtVinculo;
    private Button btnBateria;
    private Button btnEnviar;
    private LinearLayout listaApps;
    private TextView txtLeidos;

    private final Runnable refrescar = new Runnable() {
        @Override
        public void run() {
            pintar();
            handler.postDelayed(this, 2000);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(armarPantalla());
        getWindow().setStatusBarColor(VERDE);
        leerVinculo(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        leerVinculo(intent);
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Xiaomi a veces suelta el lector: se le pide a Android que lo vuelva a enganchar.
        if (permisoDado() && !LectorAvisos.conectado) {
            try {
                NotificationListenerService.requestRebind(new ComponentName(this, LectorAvisos.class));
            } catch (RuntimeException ignorado) {
            }
        }
        if (Cola.cuantos(this) > 0) Enviador.enviarPronto(this);
        pintarApps();
        handler.post(refrescar);
    }

    @Override
    protected void onPause() {
        handler.removeCallbacks(refrescar);
        super.onPause();
    }

    // ---------- Vincular (el botón de MORA abre moraavisos://vincular?u=...&t=...) ----------
    private void leerVinculo(Intent intent) {
        Uri datos = intent != null ? intent.getData() : null;
        if (datos == null || !"moraavisos".equals(datos.getScheme())) return;
        String url = datos.getQueryParameter("u");
        String llave = datos.getQueryParameter("t");
        if (!urlValida(url) || llave == null || llave.trim().isEmpty()) {
            Toast.makeText(this, "El link de vincular está incompleto. Usa \"Vincular a mano\".", Toast.LENGTH_LONG).show();
            return;
        }
        Prefs.vincular(this, url, llave);
        probarConexion(true);
        pintar();
    }

    private static boolean urlValida(String url) {
        return url != null && (url.startsWith("https://") || url.startsWith("http://")) && url.length() > 10;
    }

    private void vincularAMano() {
        LinearLayout caja = new LinearLayout(this);
        caja.setOrientation(LinearLayout.VERTICAL);
        caja.setPadding(dp(20), dp(8), dp(20), 0);
        EditText url = new EditText(this);
        url.setHint("Dirección (https://…)");
        url.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        url.setText(Prefs.url(this));
        EditText llave = new EditText(this);
        llave.setHint("Llave");
        llave.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        llave.setText(Prefs.llave(this));
        caja.addView(url);
        caja.addView(llave);
        new AlertDialog.Builder(this)
                .setTitle("Vincular a mano")
                .setMessage("Copia los dos datos de MORA: 🏦 Mis cuentas → App del celular → \"Vincular a mano\".")
                .setView(caja)
                .setPositiveButton("Guardar", (d, w) -> {
                    String u = url.getText().toString().trim();
                    String t = llave.getText().toString().trim();
                    if (!urlValida(u) || t.isEmpty()) {
                        Toast.makeText(this, "Falta la dirección (https://…) o la llave.", Toast.LENGTH_LONG).show();
                        return;
                    }
                    Prefs.vincular(this, u, t);
                    probarConexion(true);
                    pintar();
                })
                .setNegativeButton("Cancelar", null)
                .show();
    }

    private void probarConexion(boolean recienVinculada) {
        new Thread(() -> {
            String mensaje;
            try {
                String nombre = Enviador.probar(this);
                mensaje = (recienVinculada ? "Vinculada ✅" : "✅ Conectada")
                        + (nombre.isEmpty() ? "" : " a la cuenta de " + nombre)
                        + (permisoDado() ? "." : ". Ahora dale el permiso de leer notificaciones (botón 1).");
                Enviador.enviarPronto(this);
            } catch (Exception e) {
                mensaje = "No se pudo conectar: " + e.getMessage();
            }
            String m = mensaje;
            runOnUiThread(() -> {
                Toast.makeText(this, m, Toast.LENGTH_LONG).show();
                pintar();
            });
        }).start();
    }

    // ---------- Permisos ----------
    private boolean permisoDado() {
        String activos = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        if (activos == null) return false;
        String propio = new ComponentName(this, LectorAvisos.class).flattenToString();
        for (String s : activos.split(":")) {
            if (propio.equals(s) || s.startsWith(getPackageName() + "/")) return true;
        }
        return false;
    }

    private void darPermiso() {
        try {
            startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
        } catch (RuntimeException e) {
            abrirAjustesDeLaApp();
        }
    }

    private boolean sinAhorroDeBateria() {
        PowerManager pm = getSystemService(PowerManager.class);
        return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
    }

    private void quitarAhorroDeBateria() {
        try {
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + getPackageName())));
        } catch (RuntimeException e) {
            abrirAjustesDeLaApp();
        }
    }

    private void inicioAutomaticoXiaomi() {
        Intent xiaomi = new Intent().setComponent(new ComponentName("com.miui.securitycenter",
                "com.miui.permcenter.autostart.AutoStartManagementActivity"));
        try {
            startActivity(xiaomi);
        } catch (RuntimeException e) {
            abrirAjustesDeLaApp();
        }
    }

    private void abrirAjustesDeLaApp() {
        startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + getPackageName())));
    }

    // ---------- Lo que se ve ----------
    private void pintar() {
        boolean permiso = permisoDado();
        boolean vinculada = Prefs.vinculada(this);
        int enCola = Cola.cuantos(this);
        String error = Prefs.error(this);

        StringBuilder estado = new StringBuilder();
        int color;
        if (!permiso) {
            estado.append("⚠️ Todavía no puede leer tus notificaciones: toca el botón 1.");
            color = ROJO;
        } else if (!vinculada) {
            estado.append("⚠️ Falta vincularla con MORA (paso 2).");
            color = ROJO;
        } else if (!error.isEmpty() && enCola > 0) {
            estado.append("⏳ ").append(error);
            color = AMBAR;
        } else if (!error.isEmpty()) {
            estado.append("⚠️ ").append(error);
            color = AMBAR;
        } else {
            estado.append("✅ Leyendo tus avisos y mandándolos a MORA.");
            color = VERDE;
        }
        estado.append("\n\nMandados a MORA: ").append(Prefs.enviados(this));
        long ultimo = Prefs.ultimoEnvio(this);
        if (ultimo > 0) {
            estado.append(" (el último ").append(DateUtils.getRelativeTimeSpanString(ultimo, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS)).append(")");
        }
        if (enCola > 0) estado.append("\nEsperando para mandar: ").append(enCola);
        txtEstado.setText(estado.toString());
        txtEstado.setTextColor(color);

        btnPermiso.setText(permiso ? "✅ 1. Permiso para leer notificaciones" : "1. Dar permiso para leer notificaciones");
        fondo(btnPermiso, permiso ? VERDE : Color.parseColor("#2563EB"), 12);

        if (vinculada) {
            txtVinculo.setText("✅ Vinculada a " + Uri.parse(Prefs.url(this)).getHost());
            txtVinculo.setTextColor(VERDE);
        } else {
            txtVinculo.setText("Sin vincular. En MORA (en este celular): 🏦 Mis cuentas → App del celular → \"2. Vincular la app\".");
            txtVinculo.setTextColor(ROJO);
        }
        btnBateria.setText(sinAhorroDeBateria() ? "✅ Ahorro de batería quitado" : "Quitar el ahorro de batería");
        btnEnviar.setVisibility(enCola > 0 && vinculada ? View.VISIBLE : View.GONE);

        JSONArray leidos = Prefs.leidos(this);
        StringBuilder sb = new StringBuilder();
        for (int i = leidos.length() - 1; i >= 0; i--) {
            if (sb.length() > 0) sb.append("\n\n");
            sb.append(leidos.optString(i));
        }
        txtLeidos.setText(sb.length() == 0 ? "Nada todavía. Cuando te llegue un Yape o un consumo, aparece acá." : sb.toString());
    }

    /** Las apps que se pueden leer: las conocidas instaladas y las que ya mostraron plata. */
    private void pintarApps() {
        listaApps.removeAllViews();
        Map<String, String[]> apps = new LinkedHashMap<>(); // paquete -> {nombre, muestra}
        for (Map.Entry<String, String> e : Apps.CONOCIDAS.entrySet()) {
            if (Apps.instalada(this, e.getKey())) apps.put(e.getKey(), new String[]{Apps.nombre(this, e.getKey()), ""});
        }
        JSONObject vistas = Prefs.vistas(this);
        Iterator<String> it = vistas.keys();
        while (it.hasNext()) {
            String paquete = it.next();
            JSONObject v = vistas.optJSONObject(paquete);
            if (v == null || Apps.nunca(paquete)) continue;
            apps.put(paquete, new String[]{v.optString("nombre", paquete), v.optString("muestra", "")});
        }
        if (apps.isEmpty()) {
            listaApps.addView(texto("Todavía no vi ninguna app de banco. Cuando llegue un aviso con plata, aparece acá.", 13, SUAVE));
            return;
        }
        for (Map.Entry<String, String[]> e : apps.entrySet()) {
            String paquete = e.getKey();
            String nombre = e.getValue()[0];
            String muestra = e.getValue()[1];
            CheckBox cb = new CheckBox(this);
            cb.setText(nombre);
            cb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
            cb.setTextColor(TEXTO);
            cb.setChecked(Apps.seLee(this, paquete, nombre));
            cb.setOnCheckedChangeListener((b, marcado) -> Prefs.elegir(this, paquete, marcado));
            listaApps.addView(cb, margen(4));
            if (!muestra.isEmpty()) {
                TextView m = texto("Último aviso: " + muestra, 12, SUAVE);
                m.setPadding(dp(32), 0, 0, 0);
                listaApps.addView(m);
            }
        }
    }

    private View armarPantalla() {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Color.parseColor("#F8FAFC"));
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(18), dp(20), dp(18), dp(32));
        scroll.addView(col);

        TextView titulo = texto("🏦 MORA Avisos", 26, TEXTO);
        titulo.setTypeface(Typeface.DEFAULT_BOLD);
        col.addView(titulo);
        col.addView(texto("Lee los avisos de Yape, Plin, tus bancos y tus tarjetas, y los manda a MORA para llevar el saldo de "
                + "cada cuenta solo. Solo manda los avisos con plata (\"S/ 5\") de las apps marcadas abajo; lo demás no lo toca.", 14, SUAVE), margen(4));

        txtEstado = texto("", 15, SUAVE);
        LinearLayout tarjeta = new LinearLayout(this);
        tarjeta.setOrientation(LinearLayout.VERTICAL);
        tarjeta.setPadding(dp(14), dp(12), dp(14), dp(12));
        fondo(tarjeta, Color.WHITE, 14);
        tarjeta.addView(txtEstado);
        col.addView(tarjeta, margen(16));

        btnEnviar = boton("Mandar ahora lo que espera", Color.parseColor("#2563EB"));
        btnEnviar.setOnClickListener(v -> {
            Enviador.enviarPronto(this);
            Toast.makeText(this, "Mandando…", Toast.LENGTH_SHORT).show();
        });
        col.addView(btnEnviar, margen(8));

        col.addView(subtitulo("Para que funcione"), margen(22));
        btnPermiso = boton("1. Dar permiso para leer notificaciones", GRIS);
        btnPermiso.setOnClickListener(v -> darPermiso());
        col.addView(btnPermiso, margen(8));
        col.addView(texto("Busca \"MORA Avisos\" en la lista y actívalo. Si Android dice \"Ajuste restringido\": toca el botón de abajo, "
                + "luego los 3 puntitos ⋮ de arriba a la derecha → \"Permitir ajustes restringidos\", y vuelve al botón 1.", 13, SUAVE), margen(6));
        Button restringido = boton("Si sale \"Ajuste restringido\"", GRIS);
        restringido.setOnClickListener(v -> abrirAjustesDeLaApp());
        col.addView(restringido, margen(8));

        txtVinculo = texto("", 14, SUAVE);
        col.addView(txtVinculo, margen(14));
        LinearLayout fila = new LinearLayout(this);
        fila.setOrientation(LinearLayout.HORIZONTAL);
        Button aMano = boton("2. Vincular a mano", GRIS);
        aMano.setOnClickListener(v -> vincularAMano());
        Button probar = boton("Probar conexión", GRIS);
        probar.setOnClickListener(v -> probarConexion(false));
        LinearLayout.LayoutParams mitad = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        LinearLayout.LayoutParams mitad2 = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        mitad2.leftMargin = dp(8);
        fila.addView(aMano, mitad);
        fila.addView(probar, mitad2);
        col.addView(fila, margen(8));

        col.addView(subtitulo("Para que Xiaomi no la cierre"), margen(22));
        col.addView(texto("Hazlo una sola vez:", 13, SUAVE));
        btnBateria = boton("Quitar el ahorro de batería", GRIS);
        btnBateria.setOnClickListener(v -> quitarAhorroDeBateria());
        col.addView(btnBateria, margen(8));
        Button autoinicio = boton("Inicio automático (Xiaomi): actívalo", GRIS);
        autoinicio.setOnClickListener(v -> inicioAutomaticoXiaomi());
        col.addView(autoinicio, margen(8));
        Button ajustes = boton("Ahorro de batería de Xiaomi → \"Sin restricciones\"", GRIS);
        ajustes.setOnClickListener(v -> abrirAjustesDeLaApp());
        col.addView(ajustes, margen(8));

        col.addView(subtitulo("Apps que lee"), margen(22));
        col.addView(texto("Marcadas = sus avisos con plata van a MORA. Si una app de banco no sale, aparece sola cuando te llegue su primer aviso.", 13, SUAVE));
        listaApps = new LinearLayout(this);
        listaApps.setOrientation(LinearLayout.VERTICAL);
        col.addView(listaApps, margen(6));

        col.addView(subtitulo("Lo último que leyó"), margen(22));
        txtLeidos = texto("", 13, TEXTO);
        col.addView(txtLeidos, margen(6));
        return scroll;
    }

    private TextView texto(String s, int sp, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setLineSpacing(0, 1.15f);
        return t;
    }

    private TextView subtitulo(String s) {
        TextView t = texto(s, 17, TEXTO);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private Button boton(String s, int color) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        fondo(b, color, 12);
        return b;
    }

    private void fondo(View v, int color, int radioDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(radioDp));
        v.setBackground(g);
    }

    private LinearLayout.LayoutParams margen(int arribaDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(arribaDp);
        return lp;
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
