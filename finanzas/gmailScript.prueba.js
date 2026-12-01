const path = require("path");
const fs = require("fs");
const os = require("os");
const vm = require("vm");

// El script de Gmail (gmailScript.js), corrido con un Gmail de mentira:
// instala el disparador, manda solo lo nuevo y con plata, reintenta si MORA
// no responde y no repite lo que ya mandó.
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "gmail-script-"));
process.env.DATA_DIR = CARPETA;
fs.mkdirSync(path.join(CARPETA, "users", "prueba"), { recursive: true });

const { correrComo } = require("./contexto");
const cuentas = require("./cuentasMovil");
const { armar } = require("./gmailScript");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

const URL = "https://mora.ejemplo.app";
const LLAVE = "abcdefghijklmnopqrstuvwxyz012345";

// ---------- El Gmail de mentira ----------
const correos = [];
function correo(id, minutosAtras, remitente, asunto, cuerpo) {
  correos.push({ id, ms: Date.now() - minutosAtras * 60000, remitente, asunto, cuerpo });
}
const consultas = [];
const GmailApp = {
  search(q, inicio, max) {
    consultas.push(q);
    const despues = Number(/after:(\d+)/.exec(q)[1]) * 1000;
    return correos
      .filter((c) => c.ms >= despues)
      .slice(0, max)
      .map((c) => ({
        getMessages: () => [
          {
            getId: () => c.id,
            getDate: () => new Date(c.ms),
            getSubject: () => c.asunto,
            getFrom: () => c.remitente,
            getPlainBody: () => c.cuerpo,
          },
        ],
      }));
  },
};
const enviados = [];
let respuestaMora = 200;
const UrlFetchApp = {
  fetch(url, op = {}) {
    if (url.includes("/movil/ping")) return { getResponseCode: () => (url.includes(encodeURIComponent(LLAVE)) ? 200 : 401) };
    if (respuestaMora === 200) enviados.push({ url, op, avisos: JSON.parse(op.payload).avisos });
    return { getResponseCode: () => respuestaMora };
  },
};
const props = new Map();
const PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, String(v)) }) };
let disparadores = [];
const ScriptApp = {
  getProjectTriggers: () => disparadores.slice(),
  deleteTrigger: (t) => (disparadores = disparadores.filter((x) => x !== t)),
  newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: (n) => ({ create: () => disparadores.push({ fn, n }) }) }) }),
};
const LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) };
const registro = [];
const Logger = { log: (m) => registro.push(String(m)) };

const codigo = armar(URL + "/", LLAVE);
ok(codigo.includes('var MORA_URL = "https://mora.ejemplo.app";') && codigo.includes(LLAVE) && !codigo.includes("__MORA"), "el código sale con la dirección y la llave de la cuenta");
let error = null;
try {
  armar('https://x.com"; robar()', LLAVE);
} catch (e) {
  error = e.message;
}
ok(error && /inválida/.test(error), "una dirección rara no se mete en el código");

const contexto = vm.createContext({ GmailApp, UrlFetchApp, PropertiesService, ScriptApp, LockService, Logger, JSON, Date, Math, Number, String, encodeURIComponent });
vm.runInContext(codigo, contexto);

// ---------- Correos: viejos, nuevos, sin plata, de un banco y de otro ----------
correo("viejo", 300, '"BCP Notificaciones" <notificaciones@notificacionesbcp.com.pe>', "Realizaste un consumo con tu Tarjeta de Débito BCP", "Realizaste un consumo de S/ 99.00 con tu Tarjeta de Débito BCP en VIEJO. ************4321");
correo("bcp", 20, '"BCP Notificaciones" <notificaciones@notificacionesbcp.com.pe>', "Realizaste un consumo con tu Tarjeta de Débito BCP - Servicio de Notificaciones BCP",
  "Hola Carlos Andres,\n\n Realizaste un consumo de S/ 46.20 con tu Tarjeta de Débito BCP en RESTAURANTE EL PARADERO.\n| Número de Tarjeta de Débito | ************4321 |\n Ver más https://www.viabcp.com/x?y=1");
correo("hola", 15, "Mamá <mama@gmail.com>", "Hola hijo", "¿Vienes a almorzar?");
correo("yape", 10, "YAPE Notificaciones <notificaciones@yape.pe>", "Por tu seguridad, te notificaremos por cada yapeo que realices",
  "*¡Acabas de yapear exitosamente!*\n\n*Monto de yapeo**\n\nS/ 12.00\n\nNombre del Beneficiario JUAN PEREZ Nº de operación 1");

// ---------- Instalar ----------
vm.runInContext("instalar()", contexto);
ok(disparadores.length === 1 && disparadores[0].fn === "revisarCorreos" && disparadores[0].n === 5, "\"instalar\" deja un disparador cada 5 minutos");
ok(enviados.length === 1 && enviados[0].url === URL + "/movil/avisos" && enviados[0].op.headers["X-Llave"] === LLAVE, "y manda de una vez a MORA, con la llave");
const mandados = enviados[0].avisos;
ok(mandados.length === 2 && mandados.every((a) => a.app === "Correo"), "solo los nuevos con plata (no el de hace 5 horas, no el de mamá)");
const bcp = mandados.find((a) => /BCP/.test(a.remitente));
ok(bcp && bcp.remitente.includes("notificacionesbcp.com.pe") && !/https?:/.test(bcp.texto) && !/\|/.test(bcp.texto) && !/\n/.test(bcp.texto), "con el remitente, sin links, sin | ni saltos de línea");
ok(/-category:promotions/.test(consultas[0]) && /-in:spam/.test(consultas[0]) && /after:\d+/.test(consultas[0]), "busca sin promociones ni spam, desde la última vez");
vm.runInContext("instalar()", contexto);
ok(disparadores.length === 1, "instalar dos veces no duplica el disparador");

// ---------- Lo que llega a MORA ----------
correrComo("prueba", () => {
  cuentas.addCuenta({ nombre: "Yape", tipo: "billetera", saldoInicial: 100 });
  cuentas.addCuenta({ nombre: "BCP", tipo: "debito", saldoInicial: 300, ultimos4: "4321" });
  // (los correos de la prueba son de "hace un rato": se cuentan como de después de crear las cuentas)
  const resultados = mandados.map((a) => cuentas.procesarAviso({ ...a, ms: Date.now() + 1000 }).resultado);
  const saldo = (n) => cuentas.estado().cuentas.find((c) => c.nombre === n).saldo;
  ok(resultados.join() === "anotado,anotado" && saldo("BCP") === 253.8 && saldo("Yape") === 88, "en MORA: BCP −46.20 y Yape −12");
});

// ---------- Corre solo: lo ya mandado no se repite ----------
const antes = enviados.length;
vm.runInContext("revisarCorreos()", contexto);
ok(enviados.length === antes, "a los 5 minutos, sin correos nuevos: no manda nada");
correo("bcp2", 1, '"BCP Notificaciones" <notificaciones@notificacionesbcp.com.pe>', "Realizaste un consumo", "Realizaste un consumo de S/ 10.00 con tu Tarjeta de Débito BCP en TAMBO. ************4321");
respuestaMora = 503;
vm.runInContext("revisarCorreos()", contexto);
ok(enviados.length === antes && registro.some((l) => /503/.test(l)), "si MORA no responde, lo anota y no lo da por mandado");
respuestaMora = 200;
vm.runInContext("revisarCorreos()", contexto);
ok(enviados.length === antes + 1 && enviados[enviados.length - 1].avisos.length === 1 && /TAMBO/.test(enviados[enviados.length - 1].avisos[0].texto), "a la siguiente vuelta lo manda (solo ese)");
vm.runInContext("revisarCorreos()", contexto);
ok(enviados.length === antes + 1, "y ya no lo vuelve a mandar");
ok(JSON.parse(props.get("vistos")).length <= 300, "recuerda pocos ids (Google limita el tamaño)");

// ---------- Llave mala ----------
const malo = vm.createContext({ ...contexto });
vm.runInContext(armar(URL, "llave-que-no-es-0000000000"), malo);
error = null;
try {
  vm.runInContext("instalar()", malo);
} catch (e) {
  error = e.message;
}
ok(error && /no reconoce la llave/.test(error), "con una llave vieja, \"instalar\" avisa que hay que volver a copiar el código");

fs.rmSync(CARPETA, { recursive: true, force: true });
console.log(fallos === 0 ? "\nTODO OK" : "\n" + fallos + " FALLAS");
process.exit(fallos === 0 ? 0 : 1);
