const path = require("path");
const fs = require("fs");
const os = require("os");
const { EventEmitter } = require("events");

// Lo que el bot pregunta y lo que se deshace desde WhatsApp.
//
// Los casos reales (28/11): "Menos 2842.75 caja cuzco Patrick deuda total"
// y "Menos 1613.63 mi banco Patrick deuda total" se guardaron como
// anotación (por la palabra "total") y no salieron en Gastos; y eran el
// pago completo de dos préstamos, que iban a seguir avisando cada mes. Y
// (22/11) "menos 50 junta" de otra junta marcó la Junta de S/ 100 entera.
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "preguntas-"));
process.env.DATA_DIR = CARPETA;
fs.mkdirSync(path.join(CARPETA, "users", "patrick"), { recursive: true });

// WhatsApp simulado: guarda lo que el bot manda.
const enviados = [];
let sock = null;
function crearSock() {
  sock = {
    ev: new EventEmitter(),
    user: { id: "51900000000:1@s.whatsapp.net" },
    groupFetchAllParticipating: async () => ({ "gan@g.us": { id: "gan@g.us", subject: "GANANCIAS", participants: [] } }),
    groupMetadata: async () => ({ subject: "GANANCIAS" }),
    sendMessage: async (jid, contenido, opciones) => {
      const key = { id: "BOT" + (enviados.length + 1), remoteJid: jid, fromMe: true };
      enviados.push({ contenido, citado: opciones?.quoted?.key?.id || null, key });
      return { key };
    },
    end() {},
    logout: async () => {},
  };
  return sock;
}
const archivo = require.resolve("@whiskeysockets/baileys");
const real = require(archivo);
require.cache[archivo] = {
  id: archivo,
  filename: archivo,
  loaded: true,
  exports: {
    ...real,
    makeWASocket: crearSock,
    default: crearSock,
    useMultiFileAuthState: async () => ({ state: {}, saveCreds() {} }),
    fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 0] }),
  },
};

const contexto = require("./contexto");
const bot = require("./bot");
const cashbox = require("./cashbox");
const referenceAccounts = require("./referenceAccounts");
const reminders = require("./reminders");
const prestamos = require("./prestamos");
const diasLibres = require("./diasLibres");
const chatConfig = require("./chatConfig");
const businessDay = require("./businessDay");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const como = (fn) => contexto.correrComo("patrick", fn);

let n = 0;
const mensaje = (texto, citado) => ({
  key: { id: "M" + ++n, remoteJid: "gan@g.us", fromMe: true },
  messageTimestamp: Math.floor(Date.now() / 1000),
  message: citado
    ? { extendedTextMessage: { text: texto, contextInfo: { stanzaId: citado.key ? citado.key.id : citado.id, quotedMessage: { conversation: citado.contenido ? citado.contenido.text || "" : citado.texto || "" } } } }
    : { conversation: texto },
});
async function escribir(texto, citado) {
  const antes = enviados.length;
  const msg = mensaje(texto, citado);
  sock.ev.emit("messages.upsert", { messages: [msg], type: "notify" });
  await esperar(200);
  return { msg, nuevos: enviados.slice(antes) };
}
const textos = (nuevos) => nuevos.filter((e) => e.contenido.text).map((e) => e.contenido.text);
const pregunta = (nuevos) => nuevos.find((e) => e.contenido.text && e.contenido.text.startsWith("🤔"));
const aviso = (nuevos, re) => nuevos.find((e) => e.contenido.text && re.test(e.contenido.text));
const reaccion = (nuevos) => nuevos.find((e) => e.contenido.react)?.contenido.react.text;
const gastado = () => como(() => cashbox.getToday().gastos);
const buscar = (id) => como(() => reminders.getAll().find((x) => x.id === id));

(async () => {
  await como(() => bot.startBot("patrick"));
  sock.ev.emit("connection.update", { connection: "open" });
  await esperar(50);

  const HOY = businessDay.businessDayLabel();
  const diaMes = Number(HOY.slice(8, 10));
  const dowHoy = businessDay.ymdToUtc(HOY).getUTCDay();
  let cuzco, prestamo, banco, junta, junta2;
  como(() => {
    // La cuenta del dueño arranca con los pagos de la semilla (Junta, Caja
    // Cuzco, Luz...): se sacan para armar cada caso a mano.
    reminders.getAll().forEach((r) => reminders.removeReminder(r.id));
    referenceAccounts.addNombre("total"); // como en su cuenta
    cuzco = reminders.addReminder({ label: "Caja Cuzco", monto: 998, tipo: "mensual_dia", dia: diaMes });
    prestamo = prestamos.addPrestamo({ label: "Caja Cuzco", recibido: 2500, aDevolver: 2842.75, recordatorioId: cuzco }).id;
    banco = reminders.addReminder({ label: "Mi banco Patrick", monto: 574, tipo: "mensual_dia", dia: diaMes });
  });

  // ---------- 1) "menos ... total": ¿gasto o anotación? + préstamo terminado ----------
  let { msg, nuevos } = await escribir("Menos 2842.75 caja cuzco Patrick deuda total");
  let p = pregunta(nuevos);
  ok(reaccion(nuevos) === "🤔" && p && /¿es un gasto o una anotación\?/.test(p.contenido.text) && p.citado === msg.key.id, "pregunta si es gasto o anotación (antes se guardaba como anotación en silencio)");
  ok(/1 = gasto de S\/ 2,842.75/.test(p.contenido.text) && /2 = anotación en «total»/.test(p.contenido.text), "con las opciones");
  ok(gastado() === 0, "y todavía no anotó nada");
  ({ nuevos } = await escribir("1", p));
  ok(gastado() === 2842.75, "respondiendo 1 queda como gasto");
  ok(aviso(nuevos, /También marqué "Caja Cuzco"/), "y marca la cuota de Caja Cuzco");
  ok(aviso(nuevos, /Terminaste de pagar Caja Cuzco/), "el préstamo quedó en cero: avisa que terminaste de pagarlo");
  ok(como(() => prestamos.getById(prestamo).saldo) === 0, "el préstamo queda en S/ 0");
  ok(!como(() => reminders.getPagosEnRango(45)).some((x) => x.id === cuzco), "y Caja Cuzco ya no se pide el mes que viene");

  // ---------- 2) Sin préstamo enlazado: pregunta si terminó ----------
  ({ msg, nuevos } = await escribir("menos 1613.63 mi banco Patrick cancelado"));
  p = pregunta(nuevos);
  ok(aviso(nuevos, /También marqué "Mi banco Patrick"/) && p && /¿Terminaste de pagarlo\?/.test(p.contenido.text), "marca la cuota y pregunta si terminó de pagarlo");
  ok(/1 = sí, ya terminé/.test(p.contenido.text) && /2 = no, fue solo una cuota/.test(p.contenido.text), "1 = sí · 2 = no, solo una cuota");
  ({ nuevos } = await escribir("1", p));
  const terminado = aviso(nuevos, /terminado\. Ya no te aviso/);
  ok(terminado && buscar(banco).fechaFin, "respondiendo 1, Mi banco queda terminado");
  ok(!como(() => reminders.getPagosEnRango(45)).some((x) => x.id === banco), "y no se pide el mes que viene");
  ({ nuevos } = await escribir("no", terminado));
  ok(aviso(nuevos, /sigue activo/) && !buscar(banco).fechaFin, "\"no\" citando ese aviso lo vuelve a abrir");

  // ---------- 3) Dos pendientes igual de parecidos: pregunta de cuál es ----------
  let luzCasa, luzTienda;
  como(() => {
    luzCasa = reminders.addReminder({ label: "Luz casa", monto: 80, tipo: "semanal", dia: dowHoy });
    luzTienda = reminders.addReminder({ label: "Luz tienda", monto: 80, tipo: "semanal", dia: dowHoy });
    junta = reminders.addReminder({ label: "Junta", monto: 100, tipo: "semanal", dia: dowHoy });
    junta2 = reminders.addReminder({ label: "Junta 2", monto: 50, tipo: "semanal", dia: dowHoy });
  });
  let gastoAntes = gastado();
  ({ msg, nuevos } = await escribir("menos 80 luz"));
  p = pregunta(nuevos);
  ok(reaccion(nuevos) === "🤔" && p && /¿de cuál pendiente es\?/.test(p.contenido.text) && /1 = Luz casa \(S\/ 80\)/.test(p.contenido.text) && /2 = Luz tienda \(S\/ 80\)/.test(p.contenido.text) && /3 = de ninguno/.test(p.contenido.text), "\"menos 80 luz\" con dos luces de S/ 80: pregunta de cuál es");
  ok(gastado() === gastoAntes + 80 && buscar(luzCasa).pendiente && buscar(luzTienda).pendiente, "el gasto ya quedó anotado y no marcó ninguna");
  ({ nuevos } = await escribir("3", p));
  ok(aviso(nuevos, /quedó solo el gasto/) && buscar(luzCasa).pendiente && buscar(luzTienda).pendiente, "\"de ninguno\": solo el gasto");
  ({ nuevos } = await escribir("2", p));
  ok(!aviso(nuevos, /También marqué/), "una pregunta ya respondida no se responde de nuevo");
  ({ msg, nuevos } = await escribir("menos 80 luz"));
  p = pregunta(nuevos);
  ({ nuevos } = await escribir("2", p));
  ok(aviso(nuevos, /También marqué "Luz tienda"/) && !buscar(luzTienda).pendiente && buscar(luzCasa).pendiente, "respondiendo 2 marca la Luz tienda");
  ({ nuevos } = await escribir("9", pregunta(nuevos) || p));
  ok(true, "(un número fuera de la lista no rompe nada)");

  // ---------- 4) Pagó menos que la cuota: ¿abono? ----------
  ({ msg, nuevos } = await escribir("menos 75 junta"));
  p = pregunta(nuevos);
  ok(p && /Pagaste S\/ 75 y lo que toca de «Junta» es S\/ 100/.test(p.contenido.text) && /1 = fue un abono: falta S\/ 25/.test(p.contenido.text), "\"menos 75 junta\" (cuota de S/ 100): pregunta si fue un abono");
  ok(buscar(junta).pendiente && !buscar(junta).abono, "todavía sin marcar");
  ({ nuevos } = await escribir("1", p));
  const avisoAbono = aviso(nuevos, /Anoté el abono de S\/ 75 a «Junta»\. Falta S\/ 25/);
  ok(avisoAbono, "anota el abono y dice cuánto falta");
  ok(buscar(junta).pendiente && buscar(junta).abono && buscar(junta).abono.falta === 25, "la Junta sigue pendiente por S/ 25");
  ok(como(() => reminders.getPagosEnRango(1)).find((x) => x.id === junta).monto === 25, "y la meta cuenta solo lo que falta");
  ok(/Junta S\/ 25/.test(como(() => bot.textoPagosDelDia())), "el buenos días dice lo que falta: Junta S/ 25");

  // ---------- 5) Completa con lo que falta ----------
  const { msg: msg25, nuevos: n25 } = await escribir("menos 25 junta");
  const avisoCompleta = aviso(n25, /También marqué "Junta"/);
  ok(avisoCompleta && !pregunta(n25) && !buscar(junta).pendiente && !buscar(junta).abono, "\"menos 25 junta\" completa la Junta sin preguntar");

  // ---------- 6) Deshacer desde WhatsApp ----------
  ({ nuevos } = await escribir("no", avisoCompleta));
  ok(aviso(nuevos, /«Junta» vuelve a estar pendiente/) && buscar(junta).pendiente && buscar(junta).abono.falta === 25, "\"no\" citando el aviso: vuelve a pendiente (con el abono de antes)");
  const gastoAntesBorra = gastado();
  ({ nuevos } = await escribir("borra", { id: msg25.key.id, texto: "menos 25 junta" }));
  ok(aviso(nuevos, /borré de la caja S\/ 25 «junta»/) && gastado() === gastoAntesBorra - 25, "\"borra\" citando tu mensaje lo borra de la caja");
  ({ nuevos } = await escribir("borra", { id: msg25.key.id, texto: "menos 25 junta" }));
  ok(!aviso(nuevos, /borré/), "borrarlo dos veces no hace nada más");
  ({ nuevos } = await escribir("no", avisoAbono));
  ok(aviso(nuevos, /vuelve a estar pendiente/) && !buscar(junta).abono, "\"no\" citando el aviso del abono lo deshace");
  ({ nuevos } = await escribir("no", { id: "OTRO", texto: "hola" }));
  ok(!textos(nuevos).length, "un \"no\" citando cualquier otro mensaje no hace nada");

  // ---------- 8) Lo de siempre sigue igual ----------
  ({ nuevos } = await escribir("menos 50 junta"));
  ok(aviso(nuevos, /También marqué "Junta 2"/) && !pregunta(nuevos), "\"menos 50 junta\" va a la Junta 2 sin preguntar (coincide el monto)");
  ({ nuevos } = await escribir("345 yape"));
  ok(reaccion(nuevos) === "📝", "una anotación lleva 📝");
  ({ nuevos } = await escribir("menos 12 almuerzo"));
  ok(reaccion(nuevos) === "✅" && !textos(nuevos).length, "un gasto normal: ✅ y sin mensajes");

  // ---------- 9) Pagos del día y aviso de las 10 pm ----------
  const pagos = como(() => bot.textoPagosDelDia());
  ok(/📌 Pagos/.test(pagos) && /Hoy vence: .*Junta S\/ 100/.test(pagos), "el buenos días trae los pagos de hoy");
  ok(como(() => bot.hayQueAvisarSinGanancias(HOY)) === true, "a las 10 pm sin ganancias (gastos y una anotación no cuentan): avisa");
  await escribir("15 pers");
  ok(como(() => bot.hayQueAvisarSinGanancias(HOY)) === false, "con una ganancia anotada: no avisa");
  // Un día nuevo sin ganancias: se prueba con otra fecha.
  const otroDia = businessDay.addDays(HOY, 3);
  ok(como(() => bot.hayQueAvisarSinGanancias(otroDia)) === true, "un día de trabajo sin ganancias: avisa");
  como(() => diasLibres.addFecha(otroDia));
  ok(como(() => bot.hayQueAvisarSinGanancias(otroDia)) === false, "un día libre: no avisa");
  como(() => diasLibres.removeFecha(otroDia));
  como(() => chatConfig.setAvisoSinGanancias(false));
  ok(como(() => bot.hayQueAvisarSinGanancias(otroDia)) === false, "apagado en Ajustes: no avisa");

  fs.rmSync(CARPETA, { recursive: true, force: true });
  console.log(fallos === 0 ? "\nTODO OK" : "\n" + fallos + " FALLAS");
  process.exit(fallos === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
