const path = require("path");
const fs = require("fs");
const os = require("os");

// La regla del dueño: un consumo con tarjeta que anota en el grupo es gasto
// suyo; el que no anota es un pedido de cliente (paga con su tarjeta y el
// cliente le devuelve la plata más el delivery). Lo anota con otro nombre y
// a veces con unos soles de diferencia (margen, S/ 5). A las 3 am, con el
// cierre, le llega la lista de lo que no anotó, por si alguno era suyo.
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "anotar-"));
process.env.DATA_DIR = CARPETA;
fs.mkdirSync(path.join(CARPETA, "users", "prueba"), { recursive: true });

const { correrComo } = require("./contexto");
const cuentas = require("./cuentasMovil");
const cashbox = require("./cashbox");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}
const H = 3600 * 1000;
function aLas(hora, diasDespues = 0) {
  let t = Date.now() + diasDespues * 24 * H;
  for (let i = 0; i < 48; i++, t += H) {
    const d = new Date(t + new Date(t).getTimezoneOffset() * 60000 - 5 * H);
    if (d.getHours() === hora) return t - d.getMinutes() * 60000 + 5 * 60000;
  }
  return t;
}

correrComo("prueba", () => {
  const bot = require("./bot");
  const escribir = (t) => bot.handleCashboxEntries(bot.parseCashboxMessage(t));
  const gastos = () => cashbox.getMovimientos().filter((m) => m.tipo === "gasto");
  const saldo = (n) => cuentas.estado().cuentas.find((c) => c.nombre === n).saldo;
  const mov = (re) => cuentas.estado().movimientos.find((m) => re.test(m.descripcion));
  let t = Date.now();
  const consumo = (comercio, monto, ultimos4 = "4321") =>
    cuentas.procesarAviso({ app: "Billetera de Google", titulo: comercio, texto: `PEN ${monto.toFixed(2)} con Visa •••• ${ultimos4}`, ms: (t += 1000) });

  cuentas.addCuenta({ nombre: "BCP / YAPE", tipo: "debito", saldoInicial: 1000, palabras: ["yape", "bcp"], ultimos4: "4321" });
  cuentas.addCuenta({ nombre: "SIP CREDITO", tipo: "credito", saldoInicial: 0, palabras: ["sip"], ultimos4: "8765" });

  // ---------- No lo anota: pedido de cliente ----------
  consumo("REST BRUCE S BAR", 52, "8765");
  let m = mov(/BRUCE/);
  ok(m.paraCliente && m.porConfirmar && !m.gastoId, "consumo de S/ 52 que no anotó: pedido de cliente (por confirmar)");
  ok(gastos().length === 0 && saldo("SIP CREDITO") === 52, "no es gasto, pero la deuda de la tarjeta sí sube S/ 52");

  // ---------- Lo anota después, con otro nombre y otro monto (dentro del margen) ----------
  consumo("IZI*PEQUE MUNDO", 55);
  escribir("menos 56 juguetes mia");
  m = mov(/PEQUE MUNDO/);
  ok(m.gastoId && !m.paraCliente && gastos().length === 1 && gastos()[0].descripcion === "juguetes mia", "\"menos 56 juguetes mia\" después del cobro de S/ 55: es gasto suyo, con su nombre");
  ok(m.unidoConDiferencia === 1, "y queda anotado que escribió S/ 1 más que el banco");
  ok(!mov(/BRUCE/).gastoId, "(el de BRUCE, S/ 52, no se tocó: el de S/ 55 estaba más cerca de 56)");

  // ---------- Lo anota antes del cobro ----------
  escribir("menos 30 gasolina");
  consumo("GRIFO PRIMAX", 30.5);
  m = mov(/PRIMAX/);
  ok(m.gastoId && gastos().some((g) => g.descripcion === "gasolina" && g.id === m.gastoId), "escribió \"menos 30 gasolina\" y después llegó el cobro de S/ 30.50: se juntan");
  ok(gastos().length === 2, "sin duplicar el gasto");

  // ---------- Fuera del margen: no se junta ----------
  escribir("menos 100 mercado");
  consumo("PLAZA VEA", 120);
  ok(mov(/PLAZA VEA/).porConfirmar && gastos().some((g) => g.descripcion === "mercado" && !cuentas.estado().movimientos.some((x) => x.gastoId === g.id)), "S/ 100 anotado y S/ 120 cobrado (S/ 20 de diferencia): no se juntan");

  // ---------- Dos anotados igual de cerca: no adivina ----------
  escribir("menos 18 almuerzo");
  escribir("menos 22 taxi");
  consumo("TAMBO", 20);
  m = mov(/TAMBO/);
  ok(m.porConfirmar && m.ambiguo && !m.gastoId, "cobro de S/ 20 con \"18\" y \"22\" anotados: no adivina, lo deja para el resumen");

  // ---------- El margen se cambia ----------
  cuentas.setAjustes({ margenUnion: 0 });
  consumo("OXXO", 10);
  escribir("menos 9 gaseosa");
  ok(mov(/OXXO/).porConfirmar, "con margen S/ 0: S/ 9 y S/ 10 no se juntan");
  cuentas.setAjustes({ margenUnion: 5 });

  // ---------- El resumen de las 3 am ----------
  ok(cuentas.resumenPorMandar(aLas(15)) === null, "el resumen no sale a otra hora");
  const resumen = cuentas.resumenPorMandar(aLas(3, 1));
  ok(resumen && /no anotaste/.test(resumen.texto) && /REST BRUCE S BAR/.test(resumen.texto) && /PLAZA VEA/.test(resumen.texto) && /TAMBO/.test(resumen.texto) && /OXXO/.test(resumen.texto), "a las 3 am: la lista de lo que no anotó");
  ok(/⚠️ anotaste dos montos parecidos/.test(resumen.texto), "(el de TAMBO avisa que había dos parecidos)");
  ok(!/PEQUE MUNDO|PRIMAX/.test(resumen.texto), "lo que anotó no aparece");
  cuentas.resumenMandado("MSG-RESUMEN-1", resumen);
  ok(cuentas.resumenPorMandar(aLas(3, 1) + 60000) === null, "una sola vez por noche");
  const numero = (re) => String(resumen.movimientos.findIndex((id) => re.test(cuentas.estado().movimientos.find((x) => x.id === id).descripcion)) + 1);
  ok(cuentas.responderResumen("2", null, { permitirSuelto: false }) === null, "un número suelto con otra pregunta del bot abierta: no lo toma");
  const r = cuentas.responderResumen(`${numero(/PLAZA VEA/)} ${numero(/OXXO/)}`, "MSG-RESUMEN-1");
  ok(r && /Anoté como gasto tuyo/.test(r.texto) && /PLAZA VEA/.test(r.texto) && /OXXO/.test(r.texto), "responde con los números de PLAZA VEA y OXXO: pasan a ser gasto suyo");
  ok(gastos().some((g) => g.monto === 120) && gastos().some((g) => g.monto === 10) && !mov(/PLAZA VEA/).paraCliente, "y quedan en la caja como gasto");
  ok(mov(/BRUCE/).paraCliente && !mov(/BRUCE/).gastoId, "los demás siguen como pedido de cliente");
  ok(cuentas.responderResumen("9", "MSG-RESUMEN-1").texto.includes("No encontré"), "un número que no está: lo dice");

  // ---------- Con la regla apagada: como antes ----------
  cuentas.setAjustes({ reglaAnotar: false });
  consumo("CINE", 25);
  ok(mov(/CINE/).gastoId && gastos().some((g) => g.monto === 25), "con la regla apagada, todo consumo es gasto (como antes)");
  ok(cuentas.resumenPorMandar(aLas(3, 2)) === null, "y no hay resumen");
  let error = null;
  try {
    cuentas.setAjustes({ horaResumen: 25 });
  } catch (e) {
    error = e.message;
  }
  ok(error && /0 a 23/.test(error), "la hora del resumen va de 0 a 23");
});

fs.rmSync(CARPETA, { recursive: true, force: true });
console.log(fallos === 0 ? "\nTODO OK" : "\n" + fallos + " FALLAS");
process.exit(fallos === 0 ? 0 : 1);
