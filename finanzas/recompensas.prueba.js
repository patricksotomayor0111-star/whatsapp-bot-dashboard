const path = require("path");
const fs = require("fs");
const os = require("os");

// Recompensas de Sip ("Tu compra te devolvió plata"): van solas a una cuenta
// aparte. El yapeo aprobado de una compra por web es una salida de Yape. Y
// lo que quedó "Por revisar" con las reglas viejas se relee solo.
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "recompensas-"));
process.env.DATA_DIR = CARPETA;
fs.mkdirSync(path.join(CARPETA, "users", "prueba"), { recursive: true });

const { correrComo } = require("./contexto");
const c = require("./cuentasMovil");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

correrComo("prueba", () => {
  c.setAjustes({ reglaAnotar: false, alertas: false });
  const yape = c.addCuenta({ nombre: "BCP / YAPE", tipo: "debito", palabras: "yape,bcp", ultimos4: "1111", saldoInicial: 100 });
  c.addCuenta({ nombre: "SIP CREDITO", tipo: "credito", palabras: "sip", ultimos4: "2222", saldoInicial: 0 });
  const sipDeb = c.addCuenta({ nombre: "SIP DEBITO", tipo: "debito", palabras: "otra", ultimos4: "3333", saldoInicial: 300 });
  const ahora = Date.now();
  const saldo = (id) => c.estado().cuentas.find((x) => x.id === id).saldo;

  // ---------- Recompensas ----------
  const r1 = c.procesarAviso({ app: "Sip", titulo: "¡Tu compra te devolvió plata!", texto: "Acumulaste S/0.35 con tu tarjeta ¡Úsala en tu siguiente compra!", ms: ahora });
  ok(r1.resultado === "anotado" && r1.cuenta === "RECOMPENSAS SIP", "la recompensa crea y usa RECOMPENSAS SIP");
  const rec = c.estado().cuentas.find((x) => x.nombre === "RECOMPENSAS SIP");
  ok(rec && rec.saldo === 0.35, "suma S/ 0.35");
  const r2 = c.procesarAviso({ app: "Sip", titulo: "¡Tu compra te devolvió plata!", texto: "Acumulaste S/0.35 con tu tarjeta ¡Úsala en tu siguiente compra!", ms: ahora + 2000 });
  ok(r2.resultado === "unido", "el mismo aviso repetido al toque no suma dos veces");
  c.procesarAviso({ app: "Sip", titulo: "¡Tu compra te devolvió plata!", texto: "Acumulaste S/0.28 con tu tarjeta ¡Úsala en tu siguiente compra!", ms: ahora + 60000 });
  ok(saldo(rec.id) === 0.63, "otra recompensa suma: S/ 0.63");
  ok(!c.estado().movimientos?.some?.((m) => m.cuentaId === rec.id && m.tipo === "salida"), "no la cuenta como gasto");

  // ---------- Yapeo aprobado (compra por web) ----------
  const y = c.procesarAviso({ app: "Yape", titulo: "¡Yapeo aprobado!", texto: "Tu pago en Papa Johns App 3 por S/26.9 fue exitoso.", ms: ahora + 90000 });
  ok(y.resultado === "anotado" && y.cuenta === "BCP / YAPE", "el yapeo aprobado sale de BCP / YAPE");
  ok(saldo(yape.id) === 73.1, "BCP / YAPE baja a S/ 73.10");

  // ---------- Débito de Sip por el nombre de la cuenta ----------
  const d = c.procesarAviso({ app: "Sip", titulo: "Operación exitosa con tu Tarjeta de Débito", texto: "Realizaste una operación por S/52.00", ms: ahora + 120000 });
  ok(d.resultado === "anotado" && d.cuenta === "SIP DEBITO", "el débito de Sip va a SIP DEBITO");
  ok(saldo(sipDeb.id) === 248, "SIP DEBITO baja a S/ 248");
});

// ---------- Releer lo que quedó Por revisar con las reglas viejas ----------
const CARPETA2 = path.join(CARPETA, "users", "vieja");
fs.mkdirSync(CARPETA2, { recursive: true });
const t = Date.now();
fs.writeFileSync(
  path.join(CARPETA2, "cuentas-movil-data.json"),
  JSON.stringify({
    cuentas: [{ id: "cta_y", nombre: "BCP / YAPE", tipo: "debito", saldoInicial: 50, desdeMs: t - 3600000, palabras: ["yape"], ultimos4: [] }],
    porRevisar: [
      { id: "rev_1", ms: t - 1000, app: "Sip", texto: "¡Tu compra te devolvió plata! Acumulaste S/0.35 con tu tarjeta ¡Úsala en tu siguiente compra!", monto: 0.35, tipo: "salida", motivo: "sin_cuenta" },
      { id: "rev_2", ms: t - 900, app: "Sip", texto: "¡Tu compra te devolvió plata! Acumulaste S/0.35 con tu tarjeta ¡Úsala en tu siguiente compra!", monto: 0.35, tipo: "salida", motivo: "sin_cuenta" },
      { id: "rev_3", ms: t - 800, app: "Yape", texto: "¡Yapeo aprobado! Tu pago en Papa Johns App 3 por S/26.9 fue exitoso.", monto: 26.9, tipo: null, motivo: "sin_tipo" },
      { id: "rev_4", ms: t - 700, app: "Otra", texto: "Algo raro por S/ 10", monto: 10, tipo: null, motivo: "sin_tipo" },
    ],
  })
);
correrComo("vieja", () => {
  const e = c.estado();
  const ids = e.porRevisar.map((r) => r.id);
  ok(ids.length === 1 && ids[0] === "rev_4", "relee: se resuelven solos los que ahora entiende, queda el raro");
  const rec = e.cuentas.find((x) => x.nombre === "RECOMPENSAS SIP");
  ok(rec && rec.saldo === 0.35, "las dos recompensas repetidas suman una sola vez");
  ok(e.cuentas.find((x) => x.id === "cta_y").saldo === 23.1, "el yapeo de Papa Johns se descuenta");
  c.estado();
  ok(c.estado().porRevisar.length === 1, "no vuelve a releer ni duplica");
});

console.log(fallos ? `\n${fallos} prueba(s) fallaron` : "\nTODO OK");
process.exit(fallos ? 1 : 0);
