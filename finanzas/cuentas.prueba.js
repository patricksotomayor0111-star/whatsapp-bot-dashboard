const path = require("path");
const fs = require("fs");
const os = require("os");

// "Mis cuentas": los saldos de Yape, Interbank, Sip, BCP y la tarjeta de
// crédito, llevados solos con los avisos del celular. Con el formato de los
// avisos de verdad (los datos son inventados).
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "cuentas-"));
process.env.DATA_DIR = CARPETA;
fs.mkdirSync(path.join(CARPETA, "users", "prueba"), { recursive: true });

const { correrComo } = require("./contexto");
const cuentas = require("./cuentasMovil");
const cashbox = require("./cashbox");
const lugares = require("./lugaresDinero");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

correrComo("prueba", () => {
  const bot = require("./bot");
  const saldo = (nombre) => cuentas.estado().cuentas.find((c) => c.nombre === nombre).saldo;
  const gastosCaja = () => cashbox.getMovimientos().filter((m) => m.tipo === "gasto");
  let t = Date.now();
  const aviso = (app, titulo, texto) => cuentas.procesarAviso({ app, titulo, texto, ms: (t += 1000) });

  // (Acá se prueba la regla de antes: todo consumo con tarjeta es gasto. La
  // de "lo que no anoto es pedido de cliente" está en anotar.prueba.js.)
  cuentas.setAjustes({ reglaAnotar: false });

  // ---------- Arranca con los saldos que pone él ----------
  cuentas.addCuenta({ nombre: "Yape", tipo: "billetera", saldoInicial: 100 });
  cuentas.addCuenta({ nombre: "Interbank", tipo: "debito", saldoInicial: 50, palabras: ["interbank", "plin"] });
  cuentas.addCuenta({ nombre: "Sip", tipo: "debito", saldoInicial: 20, palabras: ["sip"] });
  cuentas.addCuenta({ nombre: "Sip crédito", tipo: "credito", saldoInicial: 0, palabras: ["sip"], ultimos4: ["8765"] });
  cuentas.addCuenta({ nombre: "BCP", tipo: "debito", saldoInicial: 300, palabras: ["bcp"], ultimos4: "4321" });
  cuentas.setNombrePropio("Carlos Andres Quispe Mamani");
  ok(saldo("Yape") === 100 && saldo("BCP") === 300, "cada cuenta arranca con su saldo");
  let error = null;
  try {
    cuentas.addCuenta({ nombre: "yape", tipo: "billetera" });
  } catch (e) {
    error = e.message;
  }
  ok(error && /Ya tienes/.test(error), "no deja dos cuentas con el mismo nombre");

  // ---------- Yape: te pagan ----------
  let r = aviso("Yape", "Confirmación de Pago", "Yape! Rosa Maria Flores Huaman te envió un pago por S/ 5");
  ok(r.resultado === "anotado" && saldo("Yape") === 105, "\"Norma… te envió un pago por S/ 5\": Yape +5");
  ok(gastosCaja().length === 0 && cashbox.getToday().ganancias === 0, "y no es ganancia ni gasto (la ganancia la anota él)");
  ok(cuentas.estado().movimientos[0].descripcion === "Rosa Maria Flores Huaman", "queda quién pagó");
  r = cuentas.procesarAviso({ app: "Yape", titulo: "Confirmación de Pago", texto: "Yape! Rosa Maria Flores Huaman te envió un pago por S/ 5", ms: t });
  ok(r.resultado === "repetido" && saldo("Yape") === 105, "el mismo aviso repetido no suma dos veces");

  // ---------- Yape: pagas al local ----------
  aviso("Yape", "Yape", "Yapeaste S/ 50 a Pollería El Rey");
  ok(saldo("Yape") === 55 && gastosCaja().length === 0, "\"Yapeaste S/ 50\": Yape −50, sin gasto (era del cliente)");

  // ---------- Entre sus cuentas ----------
  r = aviso("Interbank", "Interbank", "Carlos Andres Quispe Mamani te ha plineado S/ 1.00");
  ok(r.resultado === "transferencia" && saldo("Interbank") === 51, "plin con su propio nombre: Interbank +1, como transferencia");
  let rev = cuentas.estado().porRevisar.find((x) => x.motivo === "transferencia");
  ok(rev, "y pregunta de qué cuenta salió");
  const yapeId = cuentas.estado().cuentas.find((c) => c.nombre === "Yape").id;
  cuentas.resolverPorRevisar(rev.id, { accion: "transferencia", cuentaId: yapeId });
  ok(saldo("Yape") === 54 && !cuentas.estado().porRevisar.some((x) => x.id === rev.id), "respondiendo \"de Yape\": Yape −1");

  r = aviso("Sip", "Tarjeta de Débito | Recibiste un pago", "Carlos Andres Quispe Mamani te pagó S/1.00");
  ok(r.resultado === "transferencia" && saldo("Sip") === 21 && saldo("Sip crédito") === 0, "Sip \"Tarjeta de Débito\": va a la Sip de débito, no a la de crédito");
  // La otra mitad llega después (salida de BCP con su nombre): se juntan solas.
  r = aviso("BCP", "BCP", "Transferiste S/ 1.00 a Carlos Andres Quispe Mamani");
  const enRevision = cuentas.estado().porRevisar.filter((x) => x.motivo === "transferencia");
  ok(r.resultado === "transferencia" && saldo("BCP") === 299 && enRevision.length === 0, "la salida de BCP se junta con esa entrada: ya no pregunta");

  // ---------- Consumo con tarjeta: es gasto ----------
  r = aviso("Billetera de Google", "IZI*TU MARKET", "PEN 16.54 con Visa •••• 4321");
  ok(r.resultado === "anotado" && r.cuenta === "BCP" && saldo("BCP") === 282.46, "Billetera de Google, ****4321: BCP −16.54");
  let g = gastosCaja();
  ok(g.length === 1 && g[0].monto === 16.54 && /IZI\*TU MARKET/.test(g[0].descripcion), "y se anota como gasto en la caja");
  const lugarBCP = lugares.getAll().find((l) => l.label === "BCP");
  ok(lugarBCP && g[0].lugarId === lugarBCP.id, "en el lugar BCP: no descuenta del efectivo");
  r = aviso("Gmail", "BCP Notificaciones", "Realizaste un consumo de S/ 16.54 con tu Tarjeta de Débito BCP en IZI*TU MARKET. ************4321");
  ok(r.resultado === "unido" && saldo("BCP") === 282.46 && gastosCaja().length === 1, "el mismo consumo avisado por el correo del banco no se duplica");

  // Él lo escribe en el grupo: queda el suyo, el automático se va.
  bot.handleCashboxEntries(bot.parseCashboxMessage("menos 16.54 market"));
  g = gastosCaja();
  ok(g.length === 1 && g[0].descripcion === "market" && g[0].lugarId === lugarBCP.id, "\"menos 16.54 market\" en el grupo: queda uno solo (el suyo, en BCP)");

  // Escribió primero y después llegó el aviso: también se unen.
  bot.handleCashboxEntries(bot.parseCashboxMessage("menos 80.20 paradero"));
  aviso("Gmail", "BCP Notificaciones", "Realizaste un consumo de S/ 80.20 con tu Tarjeta de Débito BCP en RESTAURANTE EL PARADERO. ************4321");
  g = gastosCaja().filter((x) => x.monto === 80.2);
  ok(g.length === 1 && g[0].descripcion === "paradero" && g[0].lugarId === lugarBCP.id && saldo("BCP") === 202.26, "escrito antes que el aviso: un solo gasto, y BCP −80.20");

  // ---------- Tarjeta de crédito: suma a la deuda ----------
  aviso("Gmail", "Sip", "Has realizado una transacción con tu Tarjeta de Crédito Sip. Tarjeta Titular: XXXXXXXXXXXX8765 Establecimiento: UNIVERSIDAD DEMO Monto: S/. 510.00");
  ok(saldo("Sip crédito") === 510 && saldo("Sip") === 21, "Sip crédito ****8765: debes S/ 510 (la Sip de débito no cambia)");
  ok(gastosCaja().some((x) => x.monto === 510), "y también es gasto");
  ok(cuentas.estado().totalDeuda === 510, "total que debes en tarjetas: S/ 510");

  // ---------- Lo que no sabe: por revisar ----------
  r = aviso("BBVA", "BBVA", "Recibiste S/ 30.00 en tu cuenta");
  rev = cuentas.estado().porRevisar.find((x) => x.app === "BBVA");
  ok(r.resultado === "por_revisar" && rev && rev.monto === 30 && rev.motivo === "sin_cuenta", "una app sin cuenta: queda por revisar (no adivina)");
  const interbankId = cuentas.estado().cuentas.find((c) => c.nombre === "Interbank").id;
  cuentas.resolverPorRevisar(rev.id, { accion: "anotar", cuentaId: interbankId, tipo: "entrada", recordar: true });
  ok(saldo("Interbank") === 81, "se la asigna a Interbank: +30");
  aviso("BBVA", "BBVA", "Recibiste S/ 10.00 en tu cuenta");
  ok(saldo("Interbank") === 91, "y la próxima de esa app ya va sola");
  ok(aviso("Yape", "Yape", "Tienes un nuevo mensaje").resultado === "sin_monto", "un aviso sin plata se ignora");

  // ---------- Corregir desde la app ----------
  cuentas.ajustarSaldo(yapeId, 60);
  ok(saldo("Yape") === 60, "\"Ajustar saldo\": Yape queda en lo que dice la app de Yape");
  const yapeo = cuentas.estado().movimientos.find((m) => m.descripcion === "Pollería El Rey");
  cuentas.editMovimiento(yapeo.id, { cuentaId: interbankId });
  ok(saldo("Interbank") === 41 && saldo("Yape") === 110, "mover un movimiento a otra cuenta");
  error = null;
  try {
    cuentas.editMovimiento(yapeo.id, { categoriaId: "comida" });
  } catch (e) {
    error = e.message;
  }
  ok(error && /solo para los consumos/.test(error), "la categoría es solo para consumos");
  const sipConsumo = cuentas.estado().movimientos.find((m) => m.monto === 510);
  cuentas.editMovimiento(sipConsumo.id, { categoriaId: "universidad" });
  ok(cashbox.getMovimientos().find((m) => m.id === sipConsumo.gastoId).categoriaId === "universidad", "cambiar la categoría de un consumo la cambia en la caja");
  cuentas.editMovimiento(sipConsumo.id, { monto: 500 });
  ok(saldo("Sip crédito") === 500 && cashbox.getMovimientos().find((m) => m.id === sipConsumo.gastoId).monto === 500, "editar el monto de un consumo automático lo corrige también en la caja");
  cuentas.removeMovimiento(sipConsumo.id);
  ok(saldo("Sip crédito") === 0 && !cashbox.getMovimientos().some((m) => m.id === sipConsumo.gastoId), "eliminarlo saca también su gasto automático");
  // Borró de la caja el gasto de un consumo: el movimiento del banco queda, suelto.
  const paradero = cuentas.estado().movimientos.find((m) => m.monto === 80.2);
  cashbox.removeMovimientoPorId(paradero.gastoId);
  const suelto = cuentas.estado().movimientos.find((m) => m.id === paradero.id);
  ok(suelto && !suelto.gastoId && saldo("BCP") === 202.26, "gasto borrado de la caja: el consumo sigue en BCP, ya sin gasto");
  error = null;
  try {
    cuentas.editMovimiento(paradero.id, { categoriaId: "comida" });
  } catch (e) {
    error = e.message;
  }
  ok(error && /solo para los consumos/.test(error), "y no intenta tocar un gasto que ya no está");
  cuentas.addMovimientoManual({ cuentaId: yapeId, tipo: "salida", monto: 10, descripcion: "pasaje" });
  ok(saldo("Yape") === 100, "añadir uno a mano");

  // ---------- Cierre de las 3 am y la llave ----------
  const texto = cuentas.textoSaldos();
  ok(/🏦 Tus cuentas: Yape S\/ 100/.test(texto) && /💳 Sip crédito: debes S\/ 0/.test(texto), "el cierre trae los saldos");
  const token = cuentas.getToken();
  ok(cuentas.tokenValido(token) && !cuentas.tokenValido((token[0] === "x" ? "y" : "x") + token.slice(1)), "la llave de la app se valida");
});

fs.rmSync(CARPETA, { recursive: true, force: true });
console.log(fallos === 0 ? "\nTODO OK" : "\n" + fallos + " FALLAS");
process.exit(fallos === 0 ? 0 : 1);
