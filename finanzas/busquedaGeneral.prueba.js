const path = require("path");
const fs = require("fs");
const os = require("os");

// "Buscar en todo" y "buscar 50" por WhatsApp: busca en Registros, Mis
// cuentas, Me deben, Custodia y Faltantes a la vez. Se corre con:
// node busquedaGeneral.prueba.js
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "buscar-todo-"));
process.env.DATA_DIR = CARPETA;
fs.mkdirSync(path.join(CARPETA, "users", "prueba"), { recursive: true });

const { correrComo } = require("./contexto");
const cashbox = require("./cashbox");
const cuentasMovil = require("./cuentasMovil");
const debts = require("./debts");
const custodias = require("./custodias");
const shortfalls = require("./shortfalls");
const B = require("./busquedaGeneral");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

correrComo("prueba", () => {
  cashbox.addMovimientoManual("gasto", 50, "Gasolina moto");
  cashbox.addMovimientoManual("gasto", 50.1, "Almuerzo");
  cashbox.addMovimientoManual("ganancia", 150, "Bumanguesa");
  cuentasMovil.setAjustes({ reglaAnotar: false, alertas: false });
  const c = cuentasMovil.addCuenta({ nombre: "SIP CREDITO", tipo: "credito", palabras: "sip", saldoInicial: 0 });
  cuentasMovil.addMovimientoManual({ cuentaId: c.id, tipo: "salida", monto: 55, descripcion: "IZI Peque Mundo" });
  debts.addDebt("Ana", 49, "jogger");
  custodias.addPersona("Mamá");
  custodias.registrar(custodias.getPersonas()[0].clave, "guardo", 200, "ahorro");
  shortfalls.addFaltante(5, "caja corta");

  const r = B.buscarEnTodo("50");
  const sec = (id) => r.secciones.find((s) => s.id === id);
  ok(sec("registros") && sec("registros").resultados[0].monto === 50 && sec("registros").resultados[0].exacto, "Registros: el 50 exacto primero");
  ok(sec("registros").resultados[1].monto === 50.1, "luego el 50.10");
  ok(!sec("registros").resultados.some((f) => f.monto === 150), "el 150 no sale entre los parecidos");
  ok(sec("cuentas") && sec("cuentas").resultados[0].texto === "IZI Peque Mundo", "Mis cuentas: el IZI de 55 (parecido a 50)");
  ok(sec("deudas") && /Ana/.test(sec("deudas").resultados[0].texto), "Me deben: Ana 49");
  ok(!sec("custodia"), "Custodia: el 200 está lejos, no sale");

  const r2 = B.buscarEnTodo("ana");
  ok(r2.secciones.length === 1 && r2.secciones[0].id === "deudas", "por nombre: Ana solo en Me deben");
  const r3 = B.buscarEnTodo("mama");
  ok(r3.secciones.some((s) => s.id === "custodia"), "Mamá (sin tilde) en Custodia");
  ok(B.buscarEnTodo("faltante").secciones.some((s) => s.id === "faltantes"), "Faltantes");

  const w = B.respuestaWhatsApp("50");
  console.log(w.split("\n").map((l) => "     " + l).join("\n"));
  ok(/📒 Registros:/.test(w) && /S\/ 50 · Gasolina moto/.test(w), "WhatsApp: lista los de Registros");
  ok(/\+S\/ 0\.10/.test(w), "WhatsApp: con la diferencia");
  ok(/💳 Mis cuentas/.test(w) && /🤝 Me deben/.test(w), "WhatsApp: y lo de otras secciones");
  ok(/No encontré nada/.test(B.respuestaWhatsApp("zzzzqqq")), "WhatsApp: si no hay nada, lo dice");
});

console.log(fallos ? `\n${fallos} prueba(s) fallaron` : "\nTODO OK");
process.exit(fallos ? 1 : 0);
