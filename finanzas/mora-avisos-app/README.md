# MORA Avisos (app Android)

Lee las notificaciones de Yape, Plin, Interbank, Sip, BCP, la Billetera de
Google, Gmail y los SMS, y manda a MORA (`/movil/avisos`) las que traen plata
("S/ 5", "PEN 16.54"). MORA las suma o resta en "Mis cuentas"
(ver `finanzas/cuentasMovil.js`).

- Solo lee las apps marcadas en su pantalla (de entrada: las de bancos y
  billeteras conocidas, y cualquier app que se llame como banco). WhatsApp nunca.
- Gmail y SMS: solo si además hablan de consumo, compra, pago, abono, etc.
- Si no hay internet, guarda los avisos en cola (`cola.json`) y los manda
  cuando vuelve (JobScheduler).
- Se vincula desde MORA: 🏦 Mis cuentas → App del celular → "2. Vincular la
  app" (abre `moraavisos://vincular?u=<dirección>&t=<llave>`), o a mano.
- El instalador que descarga el panel es `dist/mora-avisos.apk`.

## Armar el instalador

Necesita el Android SDK (platform 35 y build-tools 35):

```
echo "sdk.dir=/ruta/al/android-sdk" > local.properties
gradle assembleRelease
cp app/build/outputs/apk/release/app-release.apk dist/mora-avisos.apk
```

Va firmada con la llave de depuración de la máquina donde se arma: si se arma
en otra, para actualizarla hay que desinstalar la anterior y volver a vincular
(y volver a dar el permiso de leer notificaciones).
