const path = require("path");
const fs = require("fs");
const os = require("os");

// Paso 2 de "Mis cuentas": los correos de los bancos (los manda el script de
// Gmail, ver gmailScript.js). Los textos tienen el formato de los correos de
// verdad, como los entrega Gmail en texto (los datos son inventados).
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "correos-"));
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

const BCP = '"BCP Notificaciones" <notificaciones@notificacionesbcp.com.pe>';
const SIP = "Sip <no-reply@servicioalcliente.sip.pe>";
const YAPE = "YAPE Notificaciones <notificaciones@yape.pe>";
const INTERBANK = "Interbank Servicio al Cliente <servicioalcliente@netinterbank.com.pe>";

correrComo("prueba", () => {
  const saldo = (nombre) => cuentas.estado().cuentas.find((c) => c.nombre === nombre).saldo;
  const gastos = () => cashbox.getMovimientos().filter((m) => m.tipo === "gasto");
  const ultimo = () => cuentas.estado().movimientos[0];

  // (Regla de antes: todo consumo con tarjeta es gasto; ver anotar.prueba.js.)
  cuentas.setAjustes({ reglaAnotar: false });
  // Un correo que llegó antes de crear las cuentas: ya está en el saldo inicial.
  const antes = Date.now() - 3 * 3600 * 1000;
  cuentas.addCuenta({ nombre: "Yape", tipo: "billetera", saldoInicial: 600 });
  cuentas.addCuenta({ nombre: "Interbank", tipo: "debito", saldoInicial: 500, palabras: ["interbank", "plin"] });
  cuentas.addCuenta({ nombre: "Sip", tipo: "debito", saldoInicial: 1500, palabras: ["sip"] });
  cuentas.addCuenta({ nombre: "Sip crédito", tipo: "credito", saldoInicial: 1097.95, palabras: ["sip"], ultimos4: "8765" });
  cuentas.addCuenta({ nombre: "BCP", tipo: "debito", saldoInicial: 300, palabras: ["bcp"], ultimos4: "4321" });
  cuentas.setNombrePropio("Carlos Andres Quispe Mamani");
  let t = Date.now();
  const correo = (remitente, titulo, texto, ms) => cuentas.procesarAviso({ app: "Correo", remitente, titulo, texto, ms: ms || (t += 60000) });

  // ---------- BCP: consumo con la tarjeta de débito (con todo su pie) ----------
  const textoBcp =
    "Hola Carlos Andres, Realizaste un consumo de S/ 46.20 con tu Tarjeta de Débito BCP en RESTAURANTE EL PARADERO. Por tu seguridad, te enviamos los datos de tu operación. " +
    "Monto Total del consumo S/ 46.20 Datos de la operación Operación realizada Consumo Tarjeta de Débito Fecha y hora 29 de noviembre de 2026 - 10:55 PM " +
    "Número de Tarjeta de Débito ************4321 Empresa RESTAURANTE EL PARADERO Número de operación 111111 ¿No reconoces esta operación? Comunícate inmediatamente con nosotros al (01) 311-9898 anexo *911 para ayudarte a verificarla. " +
    "¡Seguimos mejorando para ti! Juntos somos más seguros El BCP nunca te solicitará datos confidenciales por correo, tales como tu clave secreta de cajero de 4 dígitos, para resolver supuestos problemas con tus cuentas o para participar en sorteos o promociones. " +
    "Nuestros e-mails no incluirán archivos adjuntos (a excepción del envío de los estados de cuenta u otros documentos solicitados y/o coordinados previamente con nosotros).";
  ok(correo(BCP, "Realizaste un consumo con tu Tarjeta de Débito BCP - Servicio de Notificaciones BCP", textoBcp, antes).resultado === "antes", "un correo de antes de crear la cuenta no se cuenta (ya está en el saldo inicial)");
  let r = correo(BCP, "Realizaste un consumo con tu Tarjeta de Débito BCP - Servicio de Notificaciones BCP", textoBcp);
  ok(r.resultado === "anotado" && r.cuenta === "BCP" && saldo("BCP") === 253.8, "BCP \"Realizaste un consumo de S/ 46.20\": BCP −46.20 (no lo frena el \"sorteos o promociones\" del pie)");
  const g = gastos().find((x) => x.monto === 46.2);
  ok(g && /RESTAURANTE EL PARADERO/.test(g.descripcion), "y es gasto: 💳 RESTAURANTE EL PARADERO");
  const consumoMs = t;
  r = cuentas.procesarAviso({ app: "Gmail", titulo: "BCP Notificaciones", texto: "Realizaste un consumo con tu Tarjeta de Débito BCP - Servicio de Notificaciones BCP Hola Carlos Andres, Realizaste un consumo de S/ 46.20 con tu Tarjeta de Débito BCP en RESTAURANTE EL PARADERO.", ms: consumoMs + 20 * 60000 });
  ok(r.resultado === "unido" && saldo("BCP") === 253.8 && gastos().filter((x) => x.monto === 46.2).length === 1, "el aviso de Gmail del mismo consumo (20 min después) no lo duplica");

  // ---------- Sip: consumo con la tarjeta de crédito ----------
  r = correo(SIP, "Sip, realizaste un consumo con tu Tarjeta de Crédito Sip",
    "Hola, CARLOS. Has realizado una transacción con tu Tarjeta de Crédito Sip. Tarjeta Titular: XXXXXXXXXXXX8765 Establecimiento: UNIVERSIDAD DEMO Monto: S/. 510.00 Fecha de operación: 30/11/2026 a las 10:04 Si no reconoces la operación, comunícate de inmediato al (01) 619-3100. Para tu seguridad: Sip jamás solicitará el número");
  ok(r.cuenta === "Sip crédito" && saldo("Sip crédito") === 1607.95 && saldo("Sip") === 1500, "Sip crédito ****8765: la deuda sube S/ 510 (la Sip de débito no cambia)");
  ok(gastos().some((x) => x.monto === 510 && /UNIVERSIDAD DEMO/.test(x.descripcion)), "y es gasto: 💳 UNIVERSIDAD DEMO");

  // ---------- Sip: pagó la tarjeta desde la Sip de débito ----------
  r = correo(SIP, "El pago de tu Tarjeta de Crédito Sip se realizó con éxito",
    "Hola, CARLOS Te enviamos la constancia de pago de tu Tarjeta de Crédito Sip, realizado desde tu Tarjeta de Débito Sip Número de operación: 000000012345678 Fecha de operación: 10:15 AM 30/11/2026 " +
    "Documento: 4******2 Titular: CARLOS QUISPE M. Correo: c**********s@gmail.com Número de cuenta Débito Sip 41******5555 Monto abonado: S/1097.95 Si no reconoces la operación, comunícate de inmediato al (01) 619-3100.");
  ok(r.resultado === "pago_tarjeta" && saldo("Sip crédito") === 510 && saldo("Sip") === 402.05, "\"pago de tu Tarjeta de Crédito… desde tu Tarjeta de Débito Sip\": deuda −1097.95 y Sip −1097.95");
  ok(!gastos().some((x) => x.monto === 1097.95), "pagar la tarjeta no es gasto (el gasto fueron los consumos)");
  ok(cuentas.estado().porRevisar.length === 0, "y no pregunta nada");

  // ---------- Sip: estado de cuenta (paso 3) ----------
  r = correo(SIP, "CARLOS, llegó el estado de cuenta de tu Tarjeta de Crédito Sip", "Hola CARLOS, tu estado de cuenta ya está disponible. Pago total del mes S/ 510.00 Pago mínimo S/ 51.00 Fecha de pago 15/12/2026");
  ok(r.resultado === "no_mueve" && saldo("Sip crédito") === 510, "el estado de cuenta no mueve nada");

  // ---------- Yape: los yapeos que hace él ----------
  r = correo(YAPE, "Por tu seguridad, te notificaremos por cada yapeo que realices",
    "*¡Hola, CARLOS ANDRES QUISPE M.!* *¡Acabas de yapear exitosamente!* *Monto de yapeo** S/ 50.00 Yapero CARLOS ANDRES QUISPE M. Tu número de celular XXXXXXXXX123 Fecha y Hora de la operación 30 noviembre 2026 - 12:04 p. m. " +
    "Celular del Beneficiario XXXXXXXXX512 Nombre del Beneficiario POLLERIA EL REY S.A.C. Nº de operación 4444444 *Por tu seguridad, te notificaremos por cada yapeo que realices. *Juntos somos más seguros* En nuestras comunicaciones nunca incluiremos links");
  ok(r.resultado === "anotado" && saldo("Yape") === 550 && ultimo().descripcion === "POLLERIA EL REY S.A.C.", "\"¡Acabas de yapear!\" S/ 50: Yape −50, a POLLERIA EL REY (lo que el celular no avisa)");
  ok(!gastos().some((x) => x.monto === 50), "Yape solo mueve el saldo: no es gasto");
  r = correo(YAPE, "Tu yapeo de servicio ha sido confirmado", "Hola, CARLOS ¡Tu pago fue realizado! Te recordamos los principales datos: Monto pagado S/ 489.60 Yapero(a) CARLOS ANDRES QUISPE MAMANI Número de celular *** *** 123 Fecha y hora 30 Nov, 2026 - 10:53");
  ok(r.resultado === "anotado" && saldo("Yape") === 60.4, "\"¡Tu pago fue realizado!\" S/ 489.60 (yapeo de servicio): Yape −489.60");
  r = correo(YAPE, "Envío Automático - Constancia de Transferencia - Yape", "Hola CARLOS, ¡Tu pago en Yape Promos fue exitoso! Monto total S/ 49.90 Fecha y hora: 27 nov. 2026 - 08:03 pm Titular: CARLOS ANDRES QUISPE MAMANI Celular: *** *** 123 Número de operación Yape:");
  ok(r.resultado === "anotado" && saldo("Yape") === 10.5, "\"Tu pago en Yape Promos fue exitoso\" S/ 49.90: Yape −49.90 (no es publicidad)");

  // ---------- Interbank: Plin a su propio Yape ----------
  r = correo(INTERBANK, "Constancia de Pago Plin",
    "Interbank Constancia de Pago Plin Hola, CARLOS, te enviamos tu Constancia de Pago Plin Te enviamos el detalle de tu operación Código de operación 22222222 Fecha y hora 23 Nov 2026 08:18 PM " +
    "Cuenta cargo Cuenta Simple Soles 200 1234567890 Destinatario Carlos A Quispe M Destino Yape Monto y moneda S/ 128.00 Realiza más operaciones como esta de manera rápida y simple desde Interbank APP");
  const plinMs = t;
  ok(r.resultado === "transferencia" && saldo("Interbank") === 372 && saldo("Yape") === 138.5, "Plin a \"Carlos A Quispe M\", destino Yape: Interbank −128 y Yape +128 (no lee \"Soles 200\" como monto)");
  ok(cuentas.estado().porRevisar.length === 0 && !gastos().some((x) => x.monto === 128), "entre sus cuentas: sin preguntar y sin gasto");
  r = cuentas.procesarAviso({ app: "Yape", titulo: "Confirmación de Pago", texto: "Yape! Carlos A Quispe M te envió un pago por S/ 128", ms: plinMs + 60000 });
  ok(r.resultado === "unido" && saldo("Yape") === 138.5, "y cuando Yape avisa que le llegaron los 128, no se suman dos veces");

  // ---------- Interbank: pagó un recibo ----------
  r = correo(INTERBANK, "Constancia de pago", "Hola Carlos, te enviamos tu Constancia de pago Código de operación 3333333 Fecha y hora 16 Nov 2026 05:02 PM Cuenta cargo Cuenta Simple Soles 200 1234567890 Empresa FINANCIERA DEMO SAC Recibo 12345 Monto S/ 250.00 Tu seguridad nos importa");
  ok(r.resultado === "anotado" && saldo("Interbank") === 122 && ultimo().descripcion === "FINANCIERA DEMO SAC", "\"Constancia de pago\" FINANCIERA DEMO S/ 250: Interbank −250");
  ok(!gastos().some((x) => x.monto === 250), "un recibo pagado desde la cuenta no se anota solo como gasto (lo anotas tú)");

  // ---------- BCP: transferencia a otro banco (a su propia Sip de débito) ----------
  // La Sip de débito tiene anotado el 7777 (el número de su cuenta en el
  // correo de BCP): igual la plata sale de BCP ("Desde Clasica **** 6666").
  const sipId = cuentas.estado().cuentas.find((c) => c.nombre === "Sip").id;
  cuentas.editCuenta(sipId, { ultimos4: "5555, 7777" });
  const antesSip = saldo("Sip");
  const antesBcp = saldo("BCP");
  r = correo(BCP, "Constancia de Transferencia a Otros Bancos - Servicio de Notificaciones BCP",
    "Hola Carlos Andres, Realizaste una transferencia de S/ 68.16 desde tu Clasica. A continuación, te enviamos los datos de tu operación. Montos Monto enviado S/ 68.16 Comisión S/ 0.00 Total cobrado S/ 68.16 " +
    "Datos de la operación Operación realizada Transferencia a otros bancos Fecha y hora 30 de Noviembre de 2026 - 10:09 AM Enviado a Carlos Andres Quispe M. **** 7777 Banco destino Sip Moneda Soles Tipo de envío Inmediato " +
    "Desde Clasica **** 6666 Mensaje Canal Banca Móvil BCP Número de operación 5555555 ¿No reconoces esta operación? Comunícate inmediatamente con nosotros al (01) 311-9898 anexo *911 para ayudarte a verificarla.");
  ok(r.resultado === "transferencia" && Math.round((antesBcp - saldo("BCP")) * 100) === 6816, "BCP \"Realizaste una transferencia de S/ 68.16 desde tu Clasica\": sale de BCP (no de la Sip por el **** 7777)");
  ok(Math.round((saldo("Sip") - antesSip) * 100) === 6816 && saldo("Sip crédito") === 510, "\"Enviado a\" su nombre, \"Banco destino Sip\": entra a la Sip de débito, no a la de crédito");
  ok(cuentas.estado().porRevisar.length === 0 && !gastos().some((x) => x.monto === 68.16), "entre sus cuentas: sin preguntar y sin gasto");
  r = cuentas.procesarAviso({ app: "Sip", titulo: "Tarjeta de Débito | Recibiste un pago", texto: "Carlos Andres Quispe Mamani te pagó S/68.16", ms: t + 60000 });
  ok(r.resultado === "unido" && Math.round((saldo("Sip") - antesSip) * 100) === 6816, "y cuando la app de Sip avisa que llegaron, no se suman dos veces");
  r = correo(SIP, "Código de Autenticación de compra Virtual", "Hola, CARLOS QUISPE. para continuar tu compra por S/ 30.00 en: TIENDA DEMO Ingresa este código de seguridad 123456");
  ok(r.resultado === "no_mueve", "el código para autorizar una compra (aunque diga el monto) no mueve nada");

  // ---------- Publicidad del banco ----------
  r = correo(INTERBANK, "¡Gana hasta S/ 500 en compras!", "Aprovecha: paga con tu Tarjeta Interbank y participa en el sorteo de S/ 500. Compra desde S/ 50.");
  ok(r.resultado === "publicidad" && saldo("Interbank") === 122, "la publicidad del banco no mueve nada");

  // ---------- Un remitente que no es banco ----------
  const UNIVERSIDAD = "Universidad Pagos <pagos@universidad.edu.pe>";
  r = correo(UNIVERSIDAD, "CONSTANCIA DE PAGO N° 000123456 :: UNIVERSIDAD - PAGOS EN LÍNEA", "Constancia de pago. Importe pagado S/ 510.00");
  ok(r.resultado === "otro_remitente" && saldo("Sip crédito") === 510, "un correo con plata que no es de un banco no mueve nada (el consumo ya lo avisó Sip)");
  const vistos = cuentas.estado().remitentes.vistos;
  ok(vistos.length === 1 && vistos[0].dominio === "universidad.edu.pe" && /CONSTANCIA DE PAGO/.test(vistos[0].asunto), "pero queda en \"remitentes vistos\" por si lo quiere sumar");
  correo('"Amazon" <ship-confirm@amazon.com>', "Tu pedido", "Hola, tu pedido llegará mañana.");
  ok(cuentas.estado().remitentes.vistos.length === 1, "los que no traen plata ni se anotan");

  // Caja Cusco (está en la lista) pero no tiene cuenta: queda por revisar,
  // y "recordar" hace que los próximos de ese remitente vayan solos.
  r = correo("appcajacusco@cmac-cusco.com.pe", "Caja Cusco - Wayki, Constancia de Transferencia",
    "Hola CARLOS ANDRES, Has realizado una transferencia, te enviamos el detalle de tu operación, si no reconoces la operación comunícate al 084-606100 opción 01, para el bloqueo de tu aplicativo: 28/11/2026 Monto transferido S/ 80.00 Cuenta destino 123");
  const rev = cuentas.estado().porRevisar.find((x) => x.dominio === "cmac-cusco.com.pe");
  ok(r.resultado === "por_revisar" && rev && rev.monto === 80 && rev.tipo === "salida", "Caja Cusco \"Has realizado una transferencia\" S/ 80 sin cuenta: por revisar (salida)");
  const caja = cuentas.addCuenta({ nombre: "Caja Cusco", tipo: "debito", saldoInicial: 200 });
  cuentas.resolverPorRevisar(rev.id, { accion: "anotar", cuentaId: caja.id, tipo: "salida", recordar: true });
  ok(cuentas.estado().cuentas.find((c) => c.id === caja.id).palabras.includes("cmac-cusco.com.pe"), "\"recordar\" guarda el remitente (no la palabra \"correo\")");
  r = correo("appcajacusco@cmac-cusco.com.pe", "Caja Cusco - Wayki, Constancia de Transferencia", "Hola CARLOS ANDRES, Has realizado una transferencia: Monto transferido S/ 20.00");
  ok(r.resultado === "anotado" && r.cuenta === "Caja Cusco" && saldo("Caja Cusco") === 100, "el siguiente de Caja Cusco ya va solo (200 − 80 − 20)");
  ok(!cuentas.estado().cuentas.find((c) => c.nombre === "Yape").palabras.includes("correo"), "y ninguna cuenta aprende la palabra \"correo\"");

  // ---------- Sumar un remitente ----------
  cuentas.setRemitentesExtra(["pagos@universidad.edu.pe", "basura"]);
  ok(JSON.stringify(cuentas.estado().remitentes.extra) === '["universidad.edu.pe"]' && cuentas.estado().remitentes.vistos.length === 0, "sumar un remitente: se guarda el dominio y sale de \"vistos\"");
  r = correo(UNIVERSIDAD, "CONSTANCIA DE PAGO N° 000123457 :: UNIVERSIDAD", "Constancia de pago. Importe pagado S/ 100.00");
  ok(r.resultado === "por_revisar", "y desde ahí sus correos se leen (sin cuenta: por revisar)");

  // ---------- El recorte del pie ----------
  ok(!/sorteos/.test(cuentas.recortarCorreo(textoBcp)) && /4321/.test(cuentas.recortarCorreo(textoBcp)), "el pie del correo se corta, los datos de la operación quedan");
  ok(cuentas.estado().ultimoCorreo && cuentas.estado().ultimoCorreo.dominio, "se guarda cuándo llegó el último correo");
});

fs.rmSync(CARPETA, { recursive: true, force: true });
console.log(fallos === 0 ? "\nTODO OK" : "\n" + fallos + " FALLAS");
process.exit(fallos === 0 ? 0 : 1);
