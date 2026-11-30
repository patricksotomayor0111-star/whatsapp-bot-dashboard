// El script de Google Apps Script que el dueño pega en su Gmail (paso 2 de
// "Mis cuentas"). Cada 5 minutos busca los correos nuevos y manda a MORA los
// que traen plata (/movil/avisos, app "Correo"). MORA decide cuáles son de
// un banco (cuentasMovil.js): así la lista de bancos se cambia desde la app,
// sin volver a pegar el código.
//
// Los correos de Yape (cada yapeo que hace) e Interbank (cada Plin) caen en
// la pestaña "Notificaciones" de Gmail, que no avisa en el celular: por eso
// la app del celular no los ve y hace falta esto.
//
// Solo lee. No borra, no mueve, no marca como leído, no manda correos.

const PLANTILLA = String.raw`// MORA · Correos de tus bancos
// Lee los correos nuevos de tu Gmail cada 5 minutos y manda a MORA los que
// traen plata (Yape, Plin, BCP, Sip, Interbank…), para llevar el saldo de
// tus cuentas. Solo lee: no borra, no mueve, no responde ni manda correos.
//
// Cómo se instala (una sola vez):
//   1. Arriba, en la lista de funciones, elige "instalar".
//   2. Toca ▶ Ejecutar y acepta los permisos.
// Listo: desde ahí corre solo.

var MORA_URL = "__MORA_URL__";
var MORA_LLAVE = "__MORA_LLAVE__";

var MINUTOS = 5;
var PLATA = /(S\/\.?\s*\d|\bPEN\s*\d|\bsoles?\s+\d)/i;

function instalar() {
  var r = UrlFetchApp.fetch(MORA_URL + "/movil/ping?t=" + encodeURIComponent(MORA_LLAVE), { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) {
    throw new Error("MORA no reconoce la llave. Vuelve a copiar el código desde MORA (Mis cuentas → Correos de tus bancos).");
  }
  ScriptApp.getProjectTriggers().forEach(function (t) {
    ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("revisarCorreos").timeBased().everyMinutes(MINUTOS).create();
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty("desde")) props.setProperty("desde", String(Date.now() - 2 * 60 * 60 * 1000));
  revisarCorreos();
  Logger.log("Listo ✅ Cada " + MINUTOS + " minutos revisa tus correos y manda a MORA los de tus bancos.");
}

function revisarCorreos() {
  var candado = LockService.getScriptLock();
  if (!candado.tryLock(1000)) return;
  try {
    revisar_();
  } finally {
    candado.releaseLock();
  }
}

function revisar_() {
  var props = PropertiesService.getScriptProperties();
  var desde = Number(props.getProperty("desde")) || Date.now() - 2 * 60 * 60 * 1000;
  var vistos = JSON.parse(props.getProperty("vistos") || "[]");
  // Un margen hacia atrás por si un correo llega con la hora un poco antes.
  var margen = 30 * 60 * 1000;
  var consulta = "after:" + Math.floor((desde - margen) / 1000) + " -in:spam -in:trash -in:sent -in:drafts -category:promotions -category:social -category:forums";
  var hilos = GmailApp.search(consulta, 0, 100);
  var avisos = [];
  var nuevos = [];
  var hasta = desde;
  hilos.forEach(function (hilo) {
    hilo.getMessages().forEach(function (m) {
      var ms = m.getDate().getTime();
      var id = m.getId();
      if (ms < desde - margen || vistos.indexOf(id) >= 0) return;
      nuevos.push(id);
      if (ms > hasta) hasta = ms;
      var asunto = m.getSubject() || "";
      var texto = limpiar_(m.getPlainBody());
      if (!PLATA.test(asunto + " " + texto)) return;
      avisos.push({ app: "Correo", remitente: m.getFrom(), titulo: asunto, texto: texto.slice(0, 3000), ms: ms });
    });
  });
  for (var i = 0; i < avisos.length; i += 40) {
    var r = UrlFetchApp.fetch(MORA_URL + "/movil/avisos", {
      method: "post",
      contentType: "application/json",
      headers: { "X-Llave": MORA_LLAVE },
      payload: JSON.stringify({ avisos: avisos.slice(i, i + 40) }),
      muteHttpExceptions: true,
    });
    if (r.getResponseCode() !== 200) {
      // No se marca nada: en 5 minutos se vuelve a intentar (MORA no cuenta dos veces).
      Logger.log("MORA respondió " + r.getResponseCode() + ". Se vuelve a intentar en " + MINUTOS + " minutos.");
      return;
    }
  }
  props.setProperty("vistos", JSON.stringify(vistos.concat(nuevos).slice(-300)));
  props.setProperty("desde", String(hasta));
}

function limpiar_(texto) {
  return String(texto || "")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
`;

const URL_VALIDA = /^https?:\/\/[A-Za-z0-9.\-]+(:\d+)?$/;
const LLAVE_VALIDA = /^[A-Za-z0-9_\-]{20,}$/;

/** El código listo para pegar, con la dirección de MORA y la llave de esta cuenta. */
function armar(url, llave) {
  const u = String(url || "").replace(/\/+$/, "");
  if (!URL_VALIDA.test(u)) throw new Error("Dirección de MORA inválida.");
  if (!LLAVE_VALIDA.test(String(llave || ""))) throw new Error("Llave inválida.");
  return PLANTILLA.replace("__MORA_URL__", u).replace("__MORA_LLAVE__", llave);
}

module.exports = { armar };
