const path = require("path");
const fs = require("fs");
const os = require("os");

// Deshacer desde el Historial de cambios: cada tipo de cambio vuelve atrás
// y se puede volver a hacer. Se corre con: node deshacerBitacora.prueba.js
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "deshacer-"));
process.env.DATA_DIR = CARPETA;
fs.mkdirSync(path.join(CARPETA, "users", "prueba"), { recursive: true });

const contexto = require("./contexto");
const bitacora = require("./bitacora");
const cashbox = require("./cashbox");
const shortfalls = require("./shortfalls");
const custodias = require("./custodias");
const debts = require("./debts");
const prestamos = require("./prestamos");
const cuentasMovil = require("./cuentasMovil");
const conteos = require("./conteos");
const deshacer = require("./deshacerBitacora");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

// Cada "paso" es como un pedido del panel: su propio grupo. Devuelve las
// líneas que dejó (las que viajan en X-Bitacora).
function paso(fn) {
  contexto.nuevoGrupo();
  const r = fn();
  return { r, ids: contexto.cambiosDelPedido().slice() };
}
function deshacerPaso(ids) {
  return paso(() => deshacer.deshacerEntradas(ids));
}
const esperado = () => cashbox.getToday().esperado;

contexto.correrComo("prueba", () => {
  contexto.marcarOrigen("panel");

  // ---------- Movimientos ----------
  const base = esperado();
  const g = paso(() => cashbox.addMovimientoManual("ganancia", 100, "delivery"));
  ok(esperado() === base + 100 && g.ids.length === 1, "ganancia anotada (1 línea en el historial)");
  const d1 = deshacerPaso(g.ids);
  ok(esperado() === base && !cashbox.getMovimientos().some((m) => m.id === g.r), "deshacer: la ganancia se va");
  ok(bitacora.getEntrada(g.ids[0]).deshecha, "la línea queda marcada como deshecha");
  deshacerPaso(d1.ids);
  ok(esperado() === base + 100 && cashbox.getMovimientos().some((m) => m.id === g.r), "rehacer: vuelve con el mismo id");
  ok(!bitacora.getEntrada(g.ids[0]).deshecha, "y la línea original vuelve a estar viva");

  const e = paso(() => cashbox.editMovimientoPorId(g.r, { monto: 80, descripcion: "delivery corregido" }));
  ok(esperado() === base + 80, "corregir a 80");
  deshacerPaso(e.ids);
  const mov = cashbox.getMovimientos().find((m) => m.id === g.r);
  ok(mov.monto === 100 && mov.descripcion === "delivery" && esperado() === base + 100, "deshacer la corrección: vuelve a 100 y su texto");

  const b = paso(() => cashbox.removeMovimientoPorId(g.r));
  ok(esperado() === base, "borrar");
  deshacerPaso(b.ids);
  ok(esperado() === base + 100 && cashbox.getMovimientos().some((m) => m.id === g.r), "deshacer el borrado: vuelve igual");

  // Dos correcciones: la vieja no se deshace antes que la nueva.
  const e1 = paso(() => cashbox.editMovimientoPorId(g.r, { monto: 90 }));
  paso(() => cashbox.editMovimientoPorId(g.r, { monto: 70 }));
  let error = "";
  try {
    deshacer.deshacerEntradas(e1.ids);
  } catch (err) {
    error = err.message;
  }
  ok(/deshaz primero/.test(error), "una corrección vieja con otra encima: pide deshacer primero la nueva");

  // ---------- Faltante (con su gasto enlazado) ----------
  const antesF = esperado();
  const f = paso(() => {
    const movId = cashbox.addGasto(20, "falto");
    shortfalls.addFaltante(20, "falto", movId);
  });
  ok(f.ids.length === 2 && shortfalls.getTotal() === 20 && esperado() === antesF - 20, "faltante: gasto + faltante (2 líneas, un grupo)");
  const grupoF = bitacora.getEntrada(f.ids[0]).grupo;
  ok(grupoF && grupoF === bitacora.getEntrada(f.ids[1]).grupo, "las dos líneas van en el mismo grupo");
  paso(() => deshacer.deshacerGrupo(f.ids[1]));
  ok(shortfalls.getTotal() === 0 && esperado() === antesF, "deshacer desde el historial: se van los dos");

  const f2 = paso(() => {
    const movId = cashbox.addGasto(15, "falto");
    shortfalls.addFaltante(15, "falto", movId);
  });
  const idF2 = shortfalls.getMovimientos()[0].id;
  const bf = paso(() => {
    const quitado = shortfalls.removeMovimientoPorId(idF2);
    cashbox.removeMovimientoPorId(quitado.movimientoId);
  });
  ok(shortfalls.getTotal() === 0 && esperado() === antesF, "borrar el faltante (y su gasto)");
  deshacerPaso(bf.ids);
  ok(shortfalls.getTotal() === 15 && esperado() === antesF - 15, "deshacer el borrado: vuelven el faltante y el gasto");
  deshacerPaso(f2.ids);

  // ---------- Custodia ----------
  custodias.addPersona("Ana");
  custodias.addPersona("Bea");
  const c = paso(() => custodias.registrar("ana", "guardo", 50, "ahorro"));
  const saldoAna = () => custodias.getPersonas().find((p) => p.clave === "ana").saldo;
  ok(saldoAna() === 50, "custodia: Ana 50");
  const movAna = custodias.getMovimientos("ana")[0].id;
  const ce = paso(() => custodias.editMovimientoPorId("ana", movAna, { monto: 60 }));
  deshacerPaso(ce.ids);
  ok(saldoAna() === 50, "custodia: deshacer la corrección");
  const cm = paso(() => custodias.moverMovimiento("ana", movAna, "bea"));
  ok(saldoAna() === 0, "custodia: pasado a Bea");
  deshacerPaso(cm.ids);
  ok(saldoAna() === 50, "custodia: deshacer el pase, vuelve a Ana");
  const cb = paso(() => custodias.removeMovimientoPorId("ana", movAna));
  deshacerPaso(cb.ids);
  ok(saldoAna() === 50 && custodias.getMovimientos("ana")[0].id === movAna, "custodia: deshacer el borrado");
  deshacerPaso(c.ids);
  ok(saldoAna() === 0, "custodia: deshacer lo anotado");

  // ---------- Me deben ----------
  const dd = paso(() => debts.addDebt("Bruno", 40, "pedido"));
  const saldoBruno = () => debts.getDeudas().find((x) => x.key === "bruno").saldo;
  const pg = paso(() => debts.payDebt("Bruno", 10, ""));
  ok(saldoBruno() === 30, "me deben: Bruno 40, pagó 10");
  deshacerPaso(pg.ids);
  ok(saldoBruno() === 40, "me deben: deshacer el pago");
  const movB = debts.getMovimientos("bruno")[0].id;
  const de = paso(() => debts.editMovimientoPorId("bruno", movB, { monto: 45 }));
  deshacerPaso(de.ids);
  ok(saldoBruno() === 40, "me deben: deshacer la corrección");
  const db = paso(() => debts.removeMovimientoPorId("bruno", movB));
  ok(saldoBruno() === 0, "me deben: borrado");
  deshacerPaso(db.ids);
  ok(saldoBruno() === 40, "me deben: deshacer el borrado");
  deshacerPaso(dd.ids);
  ok(saldoBruno() === 0, "me deben: deshacer la deuda");

  // ---------- Lo que debo ----------
  const pr = paso(() => prestamos.addPrestamo({ label: "Banco", recibido: 500, aDevolver: 600 }));
  const id = pr.r.id;
  const pe = paso(() => prestamos.editPrestamo(id, { aDevolver: 650, label: "Banco BCP" }));
  deshacerPaso(pe.ids);
  let p = prestamos.getAll().find((x) => x.id === id);
  ok(p.aDevolver === 600 && p.label === "Banco", "lo que debo: deshacer la corrección");
  const pp = paso(() => prestamos.registrarPago(id, { monto: 100 }));
  deshacerPaso(pp.ids);
  ok(prestamos.getAll().find((x) => x.id === id).pagos.length === 0, "lo que debo: deshacer un pago");
  paso(() => prestamos.registrarPago(id, { monto: 100 }));
  const pagoId = prestamos.getAll().find((x) => x.id === id).pagos[0].id;
  const qp = paso(() => prestamos.quitarPago(id, pagoId));
  deshacerPaso(qp.ids);
  ok(prestamos.getAll().find((x) => x.id === id).pagos[0].id === pagoId, "lo que debo: deshacer el borrado de un pago");
  const pb = paso(() => prestamos.removePrestamo(id));
  deshacerPaso(pb.ids);
  p = prestamos.getAll().find((x) => x.id === id);
  ok(p && p.pagos.length === 1, "lo que debo: deshacer el borrado del préstamo (con sus pagos)");
  deshacerPaso(pr.ids);
  ok(!prestamos.getAll().some((x) => x.id === id), "lo que debo: deshacer el préstamo");

  // ---------- Mis cuentas ----------
  cuentasMovil.setAjustes({ reglaAnotar: false, alertas: false });
  const bcp = cuentasMovil.addCuenta({ nombre: "BCP", tipo: "debito", palabras: "yape", saldoInicial: 100 });
  const saldoBcp = () => cuentasMovil.estado().cuentas.find((x) => x.id === bcp.id).saldo;
  const mm = paso(() => cuentasMovil.addMovimientoManual({ cuentaId: bcp.id, tipo: "salida", monto: 30, descripcion: "pago" }));
  ok(saldoBcp() === 70, "mis cuentas: salió 30");
  const me = paso(() => cuentasMovil.editMovimiento(mm.r.id, { monto: 35 }));
  deshacerPaso(me.ids);
  ok(saldoBcp() === 70, "mis cuentas: deshacer la corrección");
  const mb = paso(() => cuentasMovil.removeMovimiento(mm.r.id));
  ok(saldoBcp() === 100, "mis cuentas: borrado");
  deshacerPaso(mb.ids);
  ok(saldoBcp() === 70, "mis cuentas: deshacer el borrado");
  const aj = paso(() => cuentasMovil.ajustarSaldo(bcp.id, 50));
  deshacerPaso(aj.ids);
  ok(saldoBcp() === 70, "mis cuentas: deshacer un ajuste de saldo");
  const ec = paso(() => cuentasMovil.editCuenta(bcp.id, { nombre: "BCP / YAPE" }));
  deshacerPaso(ec.ids);
  ok(cuentasMovil.getCuenta(bcp.id).nombre === "BCP", "mis cuentas: deshacer el cambio de nombre");
  const rc = paso(() => cuentasMovil.removeCuenta(bcp.id));
  deshacerPaso(rc.ids);
  ok(cuentasMovil.getCuenta(bcp.id) && saldoBcp() === 70, "mis cuentas: deshacer borrar la cuenta (con sus movimientos)");

  // ---------- Conteo (lo grande se deshace junto) ----------
  const antesC = esperado();
  const ct = paso(() => conteos.aplicar(conteos.leerMensaje("480 efectivo\n50 yape\ntotal 530")));
  ok(ct.ids.length === 1 && esperado() === 530, "conteo: 1 línea arriba (la caja va adentro)");
  const internas = bitacora.delGrupo(bitacora.getEntrada(ct.ids[0]).grupo).filter((x) => x.interna);
  ok(internas.some((x) => x.que === "caja"), "la caja del conteo queda anotada como parte del conteo");
  const dc = deshacerPaso(ct.ids);
  ok(esperado() === antesC, "conteo: deshacer");
  deshacerPaso(dc.ids);
  ok(esperado() === 530, "conteo: rehacer");
  const ultimo = conteos.estado().conteos.find((x) => !x.deshecho);
  const corr = paso(() => conteos.corregir(ultimo.id, { lineas: [{ cuenta: "efectivo", saldo: 500 }, { cuenta: "yape", saldo: 50 }], totalEscrito: 550 }));
  ok(esperado() === 550 && corr.ids.length === 1, "conteo: corregido a 550 (1 línea)");
  deshacerPaso(corr.ids);
  ok(esperado() === 530, "conteo: deshacer la corrección vuelve a 530");
  const vivo = conteos.estado().conteos.find((x) => !x.deshecho);
  const bc = paso(() => conteos.borrar(vivo.id));
  ok(esperado() === antesC, "conteo: borrado");
  deshacerPaso(bc.ids);
  ok(esperado() === 530 && conteos.estado().conteos.some((x) => !x.deshecho), "conteo: deshacer el borrado lo vuelve a aplicar");

  // ---------- Listas de ajustes (con foto) ----------
  const tasks = require("./tasks");
  const pedido = (fn) =>
    paso(() => {
      contexto.activarFotos();
      const r = fn();
      deshacer.anotarAjustesDelPedido();
      return r;
    });
  const antesT = JSON.stringify(tasks.getAll ? tasks.getAll() : []);
  const t = pedido(() => tasks.addTask("comprar casco"));
  ok(t.ids.length === 1 && bitacora.getEntrada(t.ids[0]).que === "ajuste", "tareas: el cambio queda anotado (con foto)");
  ok(/Tareas/.test(bitacora.getEntrada(t.ids[0]).resumen), "dice qué lista cambió");
  const vuelta = pedido(() => deshacer.deshacerEntradas(t.ids));
  ok(JSON.stringify(tasks.getAll ? tasks.getAll() : []) === antesT, "tareas: deshacer la deja como estaba");
  pedido(() => deshacer.deshacerEntradas(vuelta.ids));
  ok(JSON.stringify(tasks.getAll ? tasks.getAll() : []) !== antesT, "tareas: rehacer vuelve a ponerla");
  const nada = pedido(() => tasks.getAll && tasks.getAll());
  ok(nada.ids.length === 0, "solo mirar no deja nada en el historial");

  // ---------- El historial para el panel ----------
  const lista = bitacora.getEntradas({ limite: 50 }).map(deshacer.conEstado);
  ok(lista.every((x) => x.deshacer === undefined), "el panel no recibe lo guardado para deshacer");
  ok(lista.some((x) => x.puedeDeshacer) && lista.some((x) => x.deshecha && !x.puedeDeshacer), "con botón solo lo que se puede deshacer");
  const cierre = paso(() => bitacora.registrar({ que: "dia", accion: "cerro", ref: "2026-01-01", resumen: "cerraste" }));
  ok(!deshacer.conEstado(bitacora.getEntrada(cierre.ids[0])).puedeDeshacer, "cerrar el día no tiene deshacer");
});

console.log(fallos ? `\n${fallos} prueba(s) fallaron` : "\nTODO OK");
process.exit(fallos ? 1 : 0);
