const path = require("path");
const fs = require("fs");
const os = require("os");

// "Mis cuentas": alertas de tarjetas, aviso si la app o el Gmail dejan de
// mandar, el cuadre por WhatsApp (ok / "interbank 150") y el respaldo Excel.
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "seguridad-"));
process.env.DATA_DIR = CARPETA;
fs.mkdirSync(path.join(CARPETA, "users", "prueba"), { recursive: true });

const { correrComo } = require("./contexto");
const cuentas = require("./cuentasMovil");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

// Un momento de Lima a tal hora (hoy o los días que se pidan después).
const H = 3600 * 1000;
function aLas(hora, diasDespues = 0) {
  let t = Date.now() + diasDespues * 24 * H;
  for (let i = 0; i < 48; i++, t += H) {
    const d = new Date(t + new Date(t).getTimezoneOffset() * 60000 - 5 * H);
    if (d.getHours() === hora) return t - d.getMinutes() * 60000 + 5 * 60000;
  }
  return t;
}

(async () => {
  await correrComo("prueba", async () => {
    const saldo = (n) => cuentas.estado().cuentas.find((c) => c.nombre === n).saldo;
    const alertas = () => cuentas.alertasPorMandar().map((a) => a.texto);
    const limpiarAlertas = () => cuentas.alertasPorMandar().forEach((a) => cuentas.alertaMandada(a.id));
    const BCP = '"BCP Notificaciones" <notificaciones@notificacionesbcp.com.pe>';

    cuentas.addCuenta({ nombre: "BCP / YAPE", tipo: "debito", saldoInicial: 1000, palabras: ["yape", "bcp"], ultimos4: "4321" });
    cuentas.addCuenta({ nombre: "Interbank", tipo: "debito", saldoInicial: 140, palabras: ["plin", "interbank"] });
    cuentas.addCuenta({ nombre: "SIP DEBITO", tipo: "debito", saldoInicial: 5, palabras: ["sip"], ultimos4: "8300" });
    cuentas.addCuenta({ nombre: "SIP CREDITO", tipo: "credito", saldoInicial: 0, palabras: ["sip"], ultimos4: "8765" });
    const a = cuentas.getAjustes();
    ok(a.alertas && a.alertaMonto === 100 && a.cuadreCadaDias === 3 && a.avisoDetenida, "de entrada: alertas prendidas, S/ 100, cuadre cada 3 días");
    ok(a.reglaAnotar && a.margenUnion === 5 && a.horaResumen === 3 && !a.preguntarConsumos, "y la regla \"lo que no anoto es de cliente\", margen S/ 5, resumen a las 3 am");
    // (Acá: la pregunta por cada consumo, con la regla de antes. La nueva, en anotar.prueba.js.)
    cuentas.setAjustes({ reglaAnotar: false, preguntarConsumos: true });

    // ---------- Alertas de tarjetas ----------
    const tarde = aLas(15) - 24 * H; // ayer 3 pm (reciente, de día)
    const ahoraTarde = Math.max(tarde, Date.now() - 5 * H);
    cuentas.procesarAviso({ app: "Billetera de Google", titulo: "TAMBO", texto: "PEN 12.50 con Visa •••• 4321", ms: Date.now() + 1000 });
    const chico = alertas().length;
    cuentas.procesarAviso({ app: "Billetera de Google", titulo: "SAGA FALABELLA", texto: "PEN 250.00 con Visa •••• 4321", ms: Date.now() + 2000 });
    let l = alertas();
    const madrugadaAhora = (() => {
      const d = new Date(Date.now() + new Date().getTimezoneOffset() * 60000 - 5 * H);
      return d.getHours() < 5;
    })();
    ok(madrugadaAhora || chico === 1, "un consumo chico de día con débito: sin alerta, solo la pregunta");
    ok(madrugadaAhora || !/llama a tu banco/.test(alertas()[0]), "(la pregunta sola no dice \"llama a tu banco\")");
    ok(l.some((t) => /S\/ 250/.test(t) && /SAGA FALABELLA/.test(t) && /S\/ 100 o más/.test(t) && /llama a tu banco/.test(t)), "consumo de S/ 250: alerta \"es de S/ 100 o más\"");
    limpiarAlertas();
    cuentas.procesarAviso({ app: "Correo", remitente: "Sip <no-reply@servicioalcliente.sip.pe>", titulo: "Sip, realizaste un consumo con tu Tarjeta de Crédito Sip", texto: "Has realizado una transacción con tu Tarjeta de Crédito Sip. Tarjeta Titular: XXXXXXXXXXXX8765 Establecimiento: UNIVERSIDAD DEMO Monto: S/. 45.00", ms: Date.now() + 3000 });
    l = alertas();
    ok(l.length === 1 && /tarjeta de crédito: ahora debes S\/ 45/.test(l[0]), "consumo con la de crédito: alerta con cuánto debes");
    limpiarAlertas();
    cuentas.procesarAviso({ app: "Correo", remitente: BCP, titulo: "Realizaste un consumo", texto: "Realizaste un consumo de S/ 30.00 con tu Tarjeta de Débito BCP en GRIFO DEMO. ************4321", ms: Date.now() + 4000 });
    cuentas.procesarAviso({ app: "Correo", remitente: BCP, titulo: "Realizaste un consumo", texto: "Realizaste un consumo de S/ 30.00 con tu Tarjeta de Débito BCP en GRIFO DEMO. ************4321 Número de operación 2", ms: Date.now() + 5000 });
    l = alertas();
    ok(l.some((t) => /dos veces/.test(t)), "dos cobros iguales en minutos: alerta de doble cobro");
    limpiarAlertas();
    // Madrugada: el reloj se pone a las 3 am de Lima (mañana) por un momento.
    const tresAm = aLas(3, 1);
    const ahoraReal = Date.now;
    Date.now = () => tresAm + 60000;
    cuentas.procesarAviso({ app: "Billetera de Google", titulo: "BAR DEMO", texto: "PEN 20.00 con Visa •••• 4321", ms: tresAm });
    Date.now = ahoraReal;
    l = alertas();
    ok(l.length === 1 && /madrugada/.test(l[0]) && /BAR DEMO/.test(l[0]), "un consumo a las 3 am: alerta de madrugada");
    limpiarAlertas();
    cuentas.procesarAviso({ app: "Billetera de Google", titulo: "VIEJO", texto: "PEN 900.00 con Visa •••• 4321", ms: Date.now() - 8 * H });
    ok(alertas().length === 0, "un consumo de hace 8 horas (la app se puso al día): sin alerta");
    cuentas.setAjustes({ alertas: false });
    cuentas.procesarAviso({ app: "Billetera de Google", titulo: "OTRO", texto: "PEN 500.00 con Visa •••• 4321", ms: Date.now() + 6000 });
    ok(alertas().length === 1 && !/llama a tu banco/.test(alertas()[0]) && /Es gasto tuyo/.test(alertas()[0]), "con las alertas apagadas: solo la pregunta \"¿es gasto tuyo?\"");
    limpiarAlertas();
    cuentas.setAjustes({ alertas: true, alertaMonto: "50" });
    ok(cuentas.getAjustes().alertaMonto === 50, "el monto de la alerta se cambia desde el panel");
    let error = null;
    try {
      cuentas.setAjustes({ cuadreCadaDias: 99 });
    } catch (e) {
      error = e.message;
    }
    ok(error && /1 a 30/.test(error), "cuadre cada 99 días: no");

    // ---------- ¿Es gasto tuyo o pedido de cliente? ----------
    const cajaMod = require("./cashbox");
    const gastos = () => cajaMod.getMovimientos().filter((m) => m.tipo === "gasto");
    const mandarAlertas = () => cuentas.alertasPorMandar().map((x, i) => { cuentas.alertaMandada(x.id, "MSG-C" + i + "-" + x.id); return { id: "MSG-C" + i + "-" + x.id, texto: x.texto }; });
    cuentas.procesarAviso({ app: "Correo", remitente: "Sip <no-reply@servicioalcliente.sip.pe>", titulo: "Sip, realizaste un consumo con tu Tarjeta de Crédito Sip", texto: "Has realizado una transacción con tu Tarjeta de Crédito Sip. Tarjeta Titular: XXXXXXXXXXXX8765 Establecimiento: REST BRUCE S BAR Monto: S/. 52.00", ms: Date.now() + 7000 });
    let enviados = mandarAlertas();
    const preguntaBruce = enviados.find((x) => /REST BRUCE S BAR/.test(x.texto));
    ok(preguntaBruce && /Es gasto tuyo/.test(preguntaBruce.texto) && /2 = no, era pedido de un cliente/.test(preguntaBruce.texto), "consumo en un restaurante: pregunta si es gasto suyo o pedido de cliente");
    ok(gastos().some((g) => g.monto === 52), "mientras no responde, queda como gasto");
    const deudaAntes = saldo("SIP CREDITO");
    let rc = cuentas.responderConsumo("3", preguntaBruce.id);
    ok(rc && /saqué S\/ 52 de tus gastos/.test(rc.texto) && /debes/.test(rc.texto), "responde 3: sale de los gastos, y le recuerda que igual debe en la tarjeta");
    ok(!gastos().some((g) => g.monto === 52) && saldo("SIP CREDITO") === deudaAntes, "el gasto se va; la deuda de la tarjeta se queda (es real)");
    ok(cuentas.estado().localesCliente.includes("rest bruce s bar"), "y REST BRUCE S BAR queda como local de clientes");
    cuentas.procesarAviso({ app: "Correo", remitente: "Sip <no-reply@servicioalcliente.sip.pe>", titulo: "Sip, realizaste un consumo con tu Tarjeta de Crédito Sip", texto: "Has realizado una transacción con tu Tarjeta de Crédito Sip. Tarjeta Titular: XXXXXXXXXXXX8765 Establecimiento: REST BRUCE S BAR Monto: S/. 38.00", ms: Date.now() + 8000 });
    enviados = mandarAlertas();
    ok(!gastos().some((g) => g.monto === 38) && !enviados.some((x) => /Es gasto tuyo/.test(x.texto)), "el siguiente en REST BRUCE S BAR: no es gasto y no pregunta");
    ok(enviados.some((x) => /pedido de cliente \(no es gasto tuyo\)/.test(x.texto)), "(la alerta de crédito avisa que lo tomó como pedido de cliente)");
    cuentas.procesarAviso({ app: "Billetera de Google", titulo: "IZI*PEQUE MUNDO", texto: "PEN 55.00 con Visa •••• 4321", ms: Date.now() + 9000 });
    enviados = mandarAlertas();
    const preguntaIzi = enviados.find((x) => /PEQUE MUNDO/.test(x.texto));
    rc = cuentas.responderConsumo("1", null, { permitirSuelto: true });
    ok(rc && /Queda como gasto tuyo/.test(rc.texto) && gastos().some((g) => g.monto === 55), "\"1\" sin citar (una sola pregunta abierta): queda como gasto suyo");
    ok(cuentas.responderConsumo("1", null, { permitirSuelto: true }) === null, "otro \"1\" suelto ya no es para eso (va a otras preguntas)");
    ok(cuentas.responderConsumo("2", preguntaIzi.id) !== null && !gastos().some((g) => g.monto === 55), "cambia de idea citándola: \"2\" lo saca de los gastos");
    const izi = cuentas.estado().movimientos.find((m) => /PEQUE MUNDO/.test(m.descripcion));
    cuentas.marcarGastoPropio(izi.id);
    ok(gastos().some((g) => g.monto === 55) && !cuentas.estado().movimientos.find((m) => m.id === izi.id).paraCliente, "desde el panel: \"sí era gasto mío\" lo vuelve a anotar");
    cuentas.marcarParaCliente(izi.id);
    ok(!gastos().some((g) => g.monto === 55), "y \"era de cliente\" desde el panel lo saca");
    ok(cuentas.responderConsumo("cliente", null, { permitirSuelto: false }) === null, "\"cliente\" suelto con otra pregunta del bot abierta: no lo toma");
    cuentas.setLocalesCliente(["Pollería El Rey", "x"]);
    ok(JSON.stringify(cuentas.estado().localesCliente) === '["polleria el rey"]', "la lista de locales se edita desde el panel");

    // ---------- La app o el Gmail dejan de mandar ----------
    const mediodiaManana = aLas(12, 1) + 2 * H > Date.now() + 24 * H ? aLas(12, 1) : aLas(12, 2);
    cuentas.revisarSalud(mediodiaManana);
    l = alertas();
    ok(l.some((t) => /MORA Avisos no me manda nada desde hace/.test(t)), "24 h sin avisos del celular: avisa que abra la app");
    ok(!l.some((t) => /correos/.test(t)), "el Gmail nunca se conectó: de eso no avisa");
    limpiarAlertas();
    cuentas.revisarSalud(mediodiaManana + 60000);
    ok(alertas().length === 0, "y no repite el aviso en el mismo día");
    cuentas.revisarSalud(aLas(23, 2));
    ok(alertas().length === 0, "de noche no avisa");

    // ---------- El cuadre ----------
    ok(cuentas.cuadrePorMandar(aLas(10)) === null, "el cuadre no sale de día");
    let cuadre = cuentas.cuadrePorMandar(aLas(20));
    ok(cuadre && /Cuadre de tus cuentas/.test(cuadre.texto) && /SIP CREDITO: debes/.test(cuadre.texto) && /interbank 150/.test(cuadre.texto), "a las 8 pm sale el cuadre con los saldos y cómo responder");
    cuentas.cuadreMandado("MSG-CUADRE-1", cuadre.saldos);
    ok(cuentas.cuadrePorMandar(aLas(20, 1)) === null, "al día siguiente no se repite (cada 3 días)");
    ok(cuentas.cuadrePorMandar(aLas(20, 3)) !== null, "a los 3 días toca otra vez");
    ok(cuentas.responderCuadre("100 mister", null) === null, "\"100 mister\" sin citar no es para el cuadre (va a la caja)");
    ok(cuentas.responderCuadre("interbank 150", null) === null, "un ajuste sin citar tampoco (podría ser otra cosa)");
    const antesInterbank = saldo("Interbank");
    let r = cuentas.responderCuadre("interbank 150, sip debito 6", "MSG-CUADRE-1");
    ok(r && /Ajusté/.test(r.texto) && saldo("Interbank") === 150 && saldo("SIP DEBITO") === 6, "citando: \"interbank 150, sip debito 6\" ajusta las dos");
    const c1 = cuentas.estado().cuadres[0];
    ok(c1.estado === "ajustado" && c1.ajustes.length === 2 && c1.ajustes[0].antes === antesInterbank && c1.ajustes[0].real === 150, "y queda en el historial con el antes y el después");
    r = cuentas.responderCuadre("sip 9", "MSG-CUADRE-1");
    ok(r && /No reconocí: sip/.test(r.texto), "\"sip 9\" con dos Sip: pide que diga cuál");
    r = cuentas.responderCuadre("yape 1000", "MSG-CUADRE-1");
    ok(saldo("BCP / YAPE") === 1000, "\"yape 1000\" encuentra BCP / YAPE");
    r = cuentas.responderCuadre("sip credito 45", "MSG-CUADRE-1");
    ok(saldo("SIP CREDITO") === 45, "\"sip credito 45\": la deuda de la tarjeta");

    cuentas.pedirCuadre();
    cuadre = cuentas.cuadrePorMandar(aLas(10));
    ok(cuadre !== null, "\"Mandarme el cuadre ahora\": sale aunque sea de día");
    cuentas.cuadreMandado("MSG-CUADRE-2", cuadre.saldos);
    r = cuentas.responderCuadre("ok", null);
    ok(r && /cuadró/.test(r.texto) && cuentas.estado().cuadres[0].estado === "ok", "\"ok\" (sin citar, recién mandado): cuadró");
    ok(cuentas.responderCuadre("ok", null) === null, "otro \"ok\" suelto ya no es para el cuadre");

    // ---------- Respaldo Excel ----------
    const excel = await cuentas.armarExcel();
    ok(Buffer.isBuffer(excel) && excel.slice(0, 2).toString() === "PK" && excel.length > 4000, "el Excel se arma (.xlsx)");
    const ExcelJS = require("exceljs");
    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load(excel);
    const movs = libro.getWorksheet("Movimientos");
    ok(movs && movs.rowCount > 5 && libro.getWorksheet("Saldos") && libro.getWorksheet("Cuadres").rowCount === 3, "con hojas Movimientos, Saldos y Cuadres");
    ok(cuentas.respaldoPorMandar(aLas(10)) === null, "la primera vez solo anota el mes (no lo manda al toque)");
    const d = new Date();
    const unoDelMes = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 15, 0); // 10 am de Lima del 1 del mes que viene
    const resp = cuentas.respaldoPorMandar(unoDelMes);
    ok(resp && /^\d{4}-\d{2}$/.test(resp.archivo), "el 1 del mes siguiente toca mandarlo");
    cuentas.respaldoMandado(resp.clave);
    ok(cuentas.respaldoPorMandar(unoDelMes + H) === null, "y una sola vez por mes");
  });

  fs.rmSync(CARPETA, { recursive: true, force: true });
  console.log(fallos === 0 ? "\nTODO OK" : "\n" + fallos + " FALLAS");
  process.exit(fallos === 0 ? 0 : 1);
})();
