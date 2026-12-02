const path = require("path");
const fs = require("fs");
const os = require("os");

// Lo que pasó el 1/12: la Billetera de Google repitió el aviso de IZI*PEQUE
// MUNDO (S/ 55) dos veces más, 44 minutos después; y en HM pagó dos veces
// S/ 69.95 seguidas (la app de Sip mandó dos avisos idénticos). Su app de
// Sip decía: debes S/ 194.90 = 55 + 69.95 + 69.95. MORA tenía 234.95.
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "duplicados-"));
process.env.DATA_DIR = CARPETA;
fs.mkdirSync(path.join(CARPETA, "users", "prueba"), { recursive: true });

const { correrComo } = require("./contexto");
const cuentas = require("./cuentasMovil");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

correrComo("prueba", () => {
  const deuda = () => cuentas.estado().cuentas.find((c) => c.nombre === "SIP CREDITO").saldo;
  const porRevisar = () => cuentas.estado().porRevisar.filter((r) => r.motivo === "repetido");
  cuentas.addCuenta({ nombre: "SIP CREDITO", tipo: "credito", saldoInicial: 0, palabras: ["sip"], ultimos4: "8765" });
  const base = Date.now() + 1000;
  const min = 60 * 1000;
  const billetera = (comercio, monto, ms) => cuentas.procesarAviso({ app: "Billetera de Google", titulo: comercio, texto: `PEN ${monto.toFixed(2)} con Visa •••• 8765`, ms });
  const appSip = (comercio, monto, ms) =>
    cuentas.procesarAviso({ app: "Sip", titulo: "Tarjeta de Crédito | Consumo", texto: `Has realizado una transacción con tu Tarjeta de Crédito Sip ****8765 en ${comercio} por S/ ${monto.toFixed(2)}`, ms });
  const correoSip = (comercio, monto, ms) =>
    cuentas.procesarAviso({
      app: "Correo",
      remitente: "Sip <no-reply@servicioalcliente.sip.pe>",
      titulo: "Sip, realizaste un consumo con tu Tarjeta de Crédito Sip",
      texto: `Hola. Has realizado una transacción con tu Tarjeta de Crédito Sip. Tarjeta Titular: XXXXXXXXXXXX8765 Establecimiento: ${comercio} Monto: S/. ${monto.toFixed(2)} Fecha de operación: ${new Date(ms).toISOString()}`,
      ms,
    });

  // IZI a las 8:08: lo avisan la Billetera y el correo (una sola compra).
  billetera("IZI*PEQUE MUNDO", 55, base);
  let r = correoSip("IZI*PEQUE MUNDO", 55, base + 1 * min);
  ok(r.resultado === "unido" && deuda() === 55, "IZI por la Billetera y por el correo: una sola compra (S/ 55)");

  // HM a las 8:52: dos compras de 69.95 seguidas, la app de Sip avisa las dos con el mismo texto.
  appSip("PE0013 HM MEGAPLAZA ICA", 69.95, base + 44 * min);
  r = appSip("PE0013 HM MEGAPLAZA ICA", 69.95, base + 44 * min + 40 * 1000);
  ok(r.resultado === "posible_repetido" && deuda() === 124.95, "segundo aviso idéntico de HM: no se pierde (antes se juntaba), queda por revisar");
  const alerta = cuentas.alertasPorMandar().find((x) => /dos veces el mismo aviso/.test(x.texto));
  ok(alerta && /HM MEGAPLAZA/.test(alerta.texto), "y avisa por WhatsApp: \"¿te cobraron dos veces?\"");

  // La Billetera repite el aviso de IZI a las 8:52 y 8:53.
  r = billetera("IZI*PEQUE MUNDO", 55, base + 44 * min + 10 * 1000);
  const r2 = billetera("IZI*PEQUE MUNDO", 55, base + 45 * min);
  ok(r.resultado === "posible_repetido" && r2.resultado === "posible_repetido" && deuda() === 124.95, "la Billetera repite el aviso de IZI dos veces: no se cuentan (quedan por revisar)");

  // Llegan los dos correos de Sip de HM: confirman que fueron dos compras.
  r = correoSip("PE0013 HM MEGAPLAZA ICA", 69.95, base + 45 * min);
  ok(r.resultado === "unido" && deuda() === 124.95, "primer correo de HM: es la primera compra");
  r = correoSip("PE0013 HM MEGAPLAZA ICA", 69.95, base + 45 * min + 30 * 1000);
  ok(r.resultado === "anotado" && r.confirmado && deuda() === 194.9, "segundo correo de HM: confirma la segunda compra sola → debes S/ 194.90, como tu app de Sip");
  ok(porRevisar().length === 2 && porRevisar().every((x) => /IZI/.test(x.descripcion)), "por revisar quedan solo los dos avisos repetidos de IZI");

  // Él dice que los de IZI eran el mismo aviso.
  for (const item of porRevisar()) cuentas.resolverPorRevisar(item.id, { accion: "ignorar" });
  ok(porRevisar().length === 0 && deuda() === 194.9, "\"Es el mismo (no contar)\": la deuda sigue en S/ 194.90");

  // Si hubiera sido otra compra de verdad: "Fue otra compra".
  billetera("TAMBO", 12, base + 60 * min);
  billetera("TAMBO", 12, base + 70 * min);
  const tambo = porRevisar()[0];
  cuentas.resolverPorRevisar(tambo.id, { accion: "otra" });
  ok(deuda() === 218.9, "\"Fue otra compra\": se cuenta (S/ 12 + S/ 12)");

  // Un reintento de la app (el mismo aviso, mismo momento): sigue sin contar.
  r = billetera("TAMBO", 12, base + 70 * min);
  ok(r.resultado === "repetido" && deuda() === 218.9, "el mismo aviso reenviado por la app (mismo momento): no cuenta");

  // Añadir a mano una compra con tarjeta.
  const id = cuentas.estado().cuentas[0].id;
  cuentas.addMovimientoManual({ cuentaId: id, tipo: "salida", monto: 69.95, descripcion: "HM", esConsumo: true });
  const manual = cuentas.estado().movimientos.find((m) => m.origen === "manual");
  ok(manual && manual.paraCliente && manual.porConfirmar && deuda() === 288.85, "añadir a mano una compra con tarjeta: suma a la deuda y sigue la regla (sin anotar = de cliente)");
});

fs.rmSync(CARPETA, { recursive: true, force: true });
console.log(fallos === 0 ? "\nTODO OK" : "\n" + fallos + " FALLAS");
process.exit(fallos === 0 ? 0 : 1);
