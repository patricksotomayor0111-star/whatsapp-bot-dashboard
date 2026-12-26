const crypto = require("crypto");
const { crearAlmacen } = require("./almacenPorUsuario");
const businessDay = require("./businessDay");
const bitacora = require("./bitacora");

// "Mis cuentas": el saldo de cada cuenta (Yape, Interbank, Sip, BCP...) y la
// deuda de cada tarjeta de crédito, llevados solos con los avisos que llegan
// al celular (la app "MORA Avisos" los lee y los manda acá).
//
// Cómo se cuenta:
//   - Cada cuenta arranca con el saldo que puso el dueño (o lo que debe, si
//     es de crédito) y desde ahí suma y resta cada aviso.
//   - Yape y Plin que entran o salen solo mueven el saldo: no son ganancia
//     ni gasto (el cliente le yapea 55: 50 eran del local y 5 su delivery,
//     y la ganancia la sigue anotando él, "5 mister").
//   - Un consumo con tarjeta (débito o crédito) sí es gasto: se anota solo
//     en la caja. Si además lo escribe en el grupo, se unen (no se duplica).
//     El de crédito no saca plata ese día: suma a la deuda de la tarjeta.
//   - Plata que pasa entre sus propias cuentas (el aviso trae su nombre)
//     resta de una y suma en la otra, sin ser entrada ni gasto.
//   - Lo que no se puede saber solo (de qué cuenta es, si entró o salió)
//     queda "por revisar" en la app, en vez de adivinar.
//   - También llegan los correos de los bancos (app "Correo"): un script en
//     su Gmail (gmailScript.js) los manda cada 5 minutos. Solo se leen los
//     de remitentes de bancos; el pie de seguridad del correo se corta; los
//     estados de cuenta y la publicidad no mueven nada.
//   - Pagar la tarjeta de crédito desde otra cuenta suya baja la deuda y
//     resta de esa cuenta (como una transferencia entre sus cuentas).
//
// Tipos de cuenta: "billetera" (Yape, Plin), "debito" (cuenta o tarjeta de
// débito), "credito" (tarjeta de crédito: lleva deuda, no saldo).
const TIPOS = ["billetera", "debito", "credito"];
const MAX_MOVIMIENTOS = 3000;
const MAX_POR_REVISAR = 200;
const MAX_HUELLAS = 400;
// El mismo pago avisado por dos apps (la del banco y la Billetera de Google).
const VENTANA_DUPLICADO_MS = 10 * 60 * 1000;
// Una transferencia entre sus cuentas: la salida y la entrada llegan juntas.
const VENTANA_TRANSFERENCIA_MS = 15 * 60 * 1000;
// Un gasto escrito en el grupo y el consumo que avisó el banco.
const VENTANA_GASTO_MS = 24 * 60 * 60 * 1000;
// El correo del banco puede llegar un rato después que el aviso del celular.
const VENTANA_DUPLICADO_CORREO_MS = 60 * 60 * 1000;
const MAX_REMITENTES_VISTOS = 30;

// De quién se leen los correos (el dominio del remitente). Se pueden sumar
// otros desde la app ("Bancos que leo").
const REMITENTES_BANCO = [
  ["notificacionesbcp.com.pe", "BCP"],
  ["viabcp.com", "BCP"],
  ["sip.pe", "Sip"],
  ["netinterbank.com.pe", "Interbank"],
  ["interbank.pe", "Interbank"],
  ["yape.pe", "Yape"],
  ["cmac-cusco.com.pe", "Caja Cusco"],
  ["bbva.pe", "BBVA"],
  ["scotiabank.com.pe", "Scotiabank"],
  ["bancofalabella.com", "Falabella"],
  ["bancofalabella.com.pe", "Falabella"],
  ["bancoripley.com.pe", "Ripley"],
  ["mibanco.com.pe", "Mibanco"],
  ["cajahuancayo.com.pe", "Caja Huancayo"],
  ["cajaarequipa.pe", "Caja Arequipa"],
  ["banbif.com.pe", "BanBif"],
  ["pichincha.pe", "Pichincha"],
];

const almacen = crearAlmacen("cuentas-movil-data.json", function (parsed) {
  const p = parsed && typeof parsed === "object" ? parsed : {};
  return {
    cuentas: Array.isArray(p.cuentas) ? p.cuentas : [],
    movimientos: Array.isArray(p.movimientos) ? p.movimientos : [],
    porRevisar: Array.isArray(p.porRevisar) ? p.porRevisar : [],
    huellas: Array.isArray(p.huellas) ? p.huellas : [],
    nombrePropio: typeof p.nombrePropio === "string" ? p.nombrePropio : "",
    token: typeof p.token === "string" && p.token.length >= 20 ? p.token : null,
    ultimoAviso: p.ultimoAviso || null,
    ultimoCorreo: p.ultimoCorreo || null,
    // Correos: remitentes que sumó él, y los que mandaron plata sin estar
    // en la lista (para que pueda sumarlos).
    remitentesExtra: Array.isArray(p.remitentesExtra) ? p.remitentesExtra : [],
    remitentesVistos: p.remitentesVistos && typeof p.remitentesVistos === "object" ? p.remitentesVistos : {},
    // Seguridad, cuadre y respaldo (ver más abajo).
    ajustes: p.ajustes && typeof p.ajustes === "object" ? p.ajustes : {},
    alertasPendientes: Array.isArray(p.alertasPendientes) ? p.alertasPendientes : [],
    cuadres: Array.isArray(p.cuadres) ? p.cuadres : [],
    cuadreForzado: Boolean(p.cuadreForzado),
    avisosSalud: p.avisosSalud && typeof p.avisosSalud === "object" ? p.avisosSalud : {},
    ultimoRespaldoMes: typeof p.ultimoRespaldoMes === "string" ? p.ultimoRespaldoMes : null,
    // Pedidos de clientes pagados con tarjeta (no son gasto suyo).
    localesCliente: Array.isArray(p.localesCliente) ? p.localesCliente : [],
    preguntasConsumo: Array.isArray(p.preguntasConsumo) ? p.preguntasConsumo : [],
    resumenes: Array.isArray(p.resumenes) ? p.resumenes : [],
    // Hasta qué versión de las reglas se releyeron los "Por revisar".
    reglasReleidas: Number(p.reglasReleidas) || 0,
  };
});
const datos = almacen.datos;
const save = almacen.guardar;

// ---------- Utilidades ----------
const COMBINING_MARKS = new RegExp("[̀-ͯ]", "g");
function normalizar(t) {
  return String(t || "").normalize("NFD").replace(COMBINING_MARKS, "").toLowerCase().replace(/\s+/g, " ").trim();
}
function r2(n) {
  return Math.round(Number(n) * 100) / 100;
}
function nuevoId(prefijo) {
  return prefijo + "_" + Date.now().toString(36) + crypto.randomBytes(3).toString("hex");
}
function fechaHoraDe(ms) {
  const d = aPeru(new Date(ms));
  return { fecha: businessDay.businessDayLabelFor(d), hora: businessDay.horaLabel(d) };
}
function aPeru(fecha) {
  return new Date(fecha.getTime() + fecha.getTimezoneOffset() * 60000 - 5 * 3600000);
}

// "S/ 5", "S/1.00", "S/. 510.00", "PEN 16.54", "S/ 1,234.50"
function leerMonto(texto) {
  // "S/" o "PEN" mandan: en "Cuenta Simple Soles 200 1234567890 … S/ 128.00"
  // el monto es 128, no 200.
  const t = String(texto || "");
  const m = t.match(/(?:S\/\.?|\bPEN)\s*(\d[\d.,]*)/i) || t.match(/\bsoles?\s+(\d[\d.,]*)/i);
  if (!m) return null;
  let crudo = m[1].replace(/[.,]$/, "");
  // "1,234.50" -> 1234.50 ; "1.234,50" -> 1234.50 ; "80,20" -> 80.20
  if (/,\d{1,2}$/.test(crudo) && !/\.\d{1,2}$/.test(crudo)) crudo = crudo.replace(/\./g, "").replace(",", ".");
  else crudo = crudo.replace(/,/g, "");
  const n = Number(crudo);
  return Number.isFinite(n) && n > 0 ? r2(n) : null;
}

// Los últimos 4 de la tarjeta: "****4321", "XXXXXXXXXXXX8765", "•••• 4321", "terminada en 4321".
// En una transferencia vale el de "Desde Clasica **** 6666" (la cuenta de
// donde salió), nunca el de "Enviado a … **** 7777" (la cuenta del otro).
const RE_ULTIMOS4 = /(?:[*•xX·]{2,}\s*|terminad[ao]\s+en\s+|\.{3}\s*)(\d{4})\b/;
const RE_DESTINO_CON_NUMERO = /\b(?:enviado a|destinatario|beneficiario|cuenta destino|cuenta de destino|celular del beneficiario)\b[^\n]{0,60}?(?:[*•xX·]{2,}\s*|\.{3}\s*)\d{4}\b/gi;
function leerUltimos4(texto) {
  const t = String(texto || "");
  const desde = t.match(/\bdesde\b[^\d*•]{0,40}(?:[*•xX·]{2,}\s*)(\d{4})\b/i);
  if (desde) return desde[1];
  const m = t.replace(RE_DESTINO_CON_NUMERO, " ").match(RE_ULTIMOS4);
  return m ? m[1] : null;
}

// ---------- Leer un aviso ----------
// Devuelve { tipo: "entrada"|"salida"|null, monto, contraparte, comercio,
// ultimos4, esConsumo, credito, debito } o null si no trae plata.
const PALABRAS_ENTRADA = /\b(te envio|te ha plineado|te plineo|te pago|te yapeo|te transfirio|te deposito|recibiste|te abono|abono a tu|deposito en tu)\b/;
const PALABRAS_SALIDA =
  /\b(yapeaste|plineaste|pagaste|enviaste|transferiste|realizaste|has realizado|consumo|compra|cargo|retiro|retiraste|debito automatico|pago de servicio|acabas de yapear|pago fue realizado|constancia de pago|constancia de recarga|constancia de transferencia|pago plin)\b/;
// "¡Tu pago en Yape Promos fue exitoso!", "¡Yapeo aprobado! Tu pago en Papa
// Johns App 3 por S/26.9 fue exitoso." (el monto trae punto: no se corta ahí).
const PAGO_EXITOSO = /\btu pago (?:en [^!]{1,60}? )?fue (?:exitoso|realizado)\b|\byapeo aprobado\b/;
// Recompensas de la tarjeta (Sip): "¡Tu compra te devolvió plata! Acumulaste
// S/0.35 con tu tarjeta". Es plata que se junta aparte, no un gasto.
const RECOMPENSA = /\b(te devolvio plata|acumulaste (?:s\/|pen|soles))/;
const PALABRAS_CONSUMO = /\b(consumo|compra|transaccion|cargo|pago en|establecimiento)\b/;
// Pagos, recargas y transferencias: no son consumos con tarjeta aunque
// digan "Cuenta cargo".
const NO_ES_CONSUMO = /\b(cuenta cargo|constancia de (?:pago|recarga|transferencia)|pago plin|yapeo|yapear|transferencia)\b/;
// Pagar la tarjeta de crédito: baja la deuda (y sale de otra cuenta suya).
const PAGO_TARJETA = /\b(pago de (?:tu |la )?tarjeta de credito|pagaste (?:tu|la) tarjeta|pago a (?:tu|la) tarjeta)\b/;
// Traen plata pero no mueven saldo (se mira el asunto y el comienzo).
const NO_MUEVE =
  /\b(estado de cuenta|no adeudo|cancelacion de(?:l)? credito|datos de tu nueva tarjeta|solicitud de retiro|codigo de autenticacion|codigo de seguridad|codigo de verificacion|clave dinamica|agregaste una cuenta)\b/;
// Publicidad: se mira solo cerca del monto (el pie de los correos reales
// también dice "sorteos o promociones").
const PUBLICIDAD = /\b(gana|ganar|sorteo|sorteos|descuento|descuentos|dscto|oferta|ofertas|promocion|promociones|campana|aprovecha|participa|preaprobad[oa]|cashback)\b/;
// Los correos traen los datos en filas: "Destinatario Carlos A Quispe M",
// "Nombre del Beneficiario …", "Destino Yape", "Empresa FINANCIERA DEMO".
const RE_BENEFICIARIO =
  /(?:nombre del beneficiario|beneficiario|destinatario|enviado a)\s*:?\s*([A-Za-zÁÉÍÓÚÑáéíóúñ][A-Za-zÁÉÍÓÚÑáéíóúñ.' ]{2,60}?)(?=\s*[*•]|\s+(?:celular|destino|monto|n[º°o]\.?\s*de|fecha|cuenta|banco|tipo|c[oó]digo|moneda)\b|\s*$)/i;
const RE_DESTINO =
  /\bdestino\s*:?\s*([A-Za-zÁÉÍÓÚÑáéíóúñ]{2,20}(?:\s+[A-Za-zÁÉÍÓÚÑáéíóúñ]{2,20})?)(?=\s+(?:monto|fecha|cuenta|c[oó]digo|n[º°o]|moneda|tipo|mensaje|canal|desde)\b|\s*$)/i;
const RE_EMPRESA = /\b[Ee]mpresa\s*:?\s*([A-Z0-9][A-Z0-9&.\- ]{2,40}?)(?=\s+(?:[Rr]ecibo|[Ss]ervicio|[Cc][oó]digo|N[º°o]|[Mm]onto|[Ff]echa|[Cc]uenta|[Tt]itular|[Ss]uministro)\b|\s*$)/;

// El pedazo de texto alrededor del primer monto.
function cercaDelMonto(texto) {
  const m = /(?:S\/\.?|\bPEN)\s*\d/i.exec(texto);
  if (!m) return texto.slice(0, 200);
  return texto.slice(Math.max(0, m.index - 120), m.index + 80);
}

function leerAviso({ app = "", titulo = "", texto = "" } = {}) {
  const completo = `${titulo} ${texto}`;
  const monto = leerMonto(completo);
  if (!monto) return null;
  const n = normalizar(completo);
  const appN = normalizar(app);
  const esBilleteraGoogle = /billetera|wallet|google pay/.test(appN);

  let tipo = null;
  const recompensa = RECOMPENSA.test(n);
  if (recompensa || PALABRAS_ENTRADA.test(n)) tipo = "entrada";
  else if (PALABRAS_SALIDA.test(n) || PAGO_EXITOSO.test(n) || esBilleteraGoogle) tipo = "salida";

  let ignorar = null;
  if (NO_MUEVE.test(normalizar(`${titulo} ${String(texto).slice(0, 200)}`))) ignorar = "no_mueve";
  else if (!recompensa && PUBLICIDAD.test(normalizar(cercaDelMonto(completo)))) ignorar = "publicidad";

  // Quién le mandó: "Yape! Rosa Maria Flores Huaman te envió un pago
  // por S/ 5" -> "Rosa Maria Flores Huaman".
  let contraparte = null;
  // (Sin \b al final: después de "ó" no hay "límite de palabra" en JS.)
  const mEntrada = String(texto).match(/^(?:yape!?\s*)?(.+?)\s+te\s+(?:envi[oó]|ha\s+plineado|pline[oó]|pag[oó]|yape[oó]|transfiri[oó]|deposit[oó])(?![a-z])/i);
  if (mEntrada) contraparte = mEntrada[1].trim();
  const mBenef = String(completo).match(RE_BENEFICIARIO);
  if (!contraparte && mBenef) contraparte = mBenef[1].trim();
  const mDestino = String(texto).match(RE_DESTINO);
  const mA = String(texto).match(/\b(?:a|para)\s+([A-ZÁÉÍÓÚÑ][^\d,.]{2,60}?)(?:\s+por\b|\s+S\/|[.,]|$)/);
  if (!contraparte && tipo === "salida" && mA && !/tarjeta|cuenta/i.test(mA[1])) contraparte = mA[1].trim();

  // Dónde: "en RESTAURANTE EL PARADERO", "Establecimiento: UNIVERSIDAD DEMO", o en la
  // Billetera de Google el título es el comercio.
  let comercio = null;
  const mEn = String(completo).match(/\ben\s+([A-Z0-9*][A-Z0-9*&.\- ]{2,60})/);
  const mEst = String(completo).match(/establecimiento:?\s*([^\n]+?)(?:\s{2,}|\n|monto|$)/i);
  const mEmpresa = String(completo).match(RE_EMPRESA);
  if (mEst) comercio = mEst[1].trim();
  else if (mEn) comercio = mEn[1].split(/\.\s|\.$/)[0].trim();
  else if (mEmpresa) comercio = mEmpresa[1].trim();
  else if (esBilleteraGoogle && titulo && !leerMonto(titulo)) comercio = String(titulo).trim();

  const pagoTarjeta = PAGO_TARJETA.test(n);
  const esConsumo =
    !recompensa &&
    tipo === "salida" && !pagoTarjeta && !NO_ES_CONSUMO.test(n) && (esBilleteraGoogle || PALABRAS_CONSUMO.test(n) || Boolean(comercio)) && !contraparte;
  return {
    tipo,
    ignorar,
    recompensa,
    pagoTarjeta,
    destino: mDestino ? mDestino[1].trim() : null,
    monto,
    contraparte,
    comercio,
    ultimos4: leerUltimos4(completo),
    esConsumo,
    credito: /\bcredito\b/.test(n),
    debito: /\bdebito\b/.test(n),
  };
}

// ---------- Cuentas ----------
function getCuenta(id) {
  return datos().cuentas.find((c) => c.id === id) || null;
}

function validarTipo(tipo) {
  if (!TIPOS.includes(tipo)) throw new Error("Elige si es billetera (Yape, Plin), débito o crédito.");
}

function palabrasDe(lista) {
  return [...new Set((Array.isArray(lista) ? lista : String(lista || "").split(",")).map(normalizar).filter(Boolean))];
}

function ultimos4De(lista) {
  return [...new Set((Array.isArray(lista) ? lista : String(lista || "").split(",")).map((x) => String(x).replace(/\D/g, "")).filter((x) => x.length === 4))];
}

function addCuenta({ nombre, tipo, saldoInicial, palabras, ultimos4 } = {}) {
  const n = String(nombre || "").trim();
  if (!n) throw new Error("Ponle un nombre a la cuenta.");
  validarTipo(tipo);
  if (datos().cuentas.some((c) => normalizar(c.nombre) === normalizar(n))) throw new Error("Ya tienes una cuenta con ese nombre.");
  const cuenta = {
    id: nuevoId("cta"),
    nombre: n,
    tipo,
    saldoInicial: r2(Number(saldoInicial) || 0),
    desdeMs: Date.now(),
    // Con qué se reconocen sus avisos: el nombre de la app ("yape",
    // "interbank") y los últimos 4 de la tarjeta.
    palabras: palabrasDe(palabras && palabras.length ? palabras : [n.split(/\s+/)[0]]),
    ultimos4: ultimos4De(ultimos4),
  };
  datos().cuentas.push(cuenta);
  save();
  return cuenta;
}

function editCuenta(id, cambios = {}) {
  const c = getCuenta(id);
  if (!c) throw new Error("Esa cuenta ya no está.");
  const antes = JSON.parse(JSON.stringify(c));
  if (cambios.nombre !== undefined && String(cambios.nombre).trim()) c.nombre = String(cambios.nombre).trim();
  if (cambios.tipo !== undefined) {
    validarTipo(cambios.tipo);
    c.tipo = cambios.tipo;
  }
  if (cambios.palabras !== undefined) c.palabras = palabrasDe(cambios.palabras);
  if (cambios.ultimos4 !== undefined) c.ultimos4 = ultimos4De(cambios.ultimos4);
  // Cambiar el saldo inicial vuelve a contar desde ahora.
  if (cambios.saldoInicial !== undefined) {
    c.saldoInicial = r2(Number(cambios.saldoInicial) || 0);
    c.desdeMs = Date.now();
  }
  save();
  bitacora.registrar({ que: "cuenta", accion: "edito", ref: c.id, resumen: "Cambiaste la cuenta " + c.nombre, deshacer: { cuenta: antes } });
  return c;
}

function removeCuenta(id) {
  const c = getCuenta(id);
  const movs = datos().movimientos.filter((m) => m.cuentaId === id);
  datos().cuentas = datos().cuentas.filter((c) => c.id !== id);
  datos().movimientos = datos().movimientos.filter((m) => m.cuentaId !== id);
  save();
  if (c) {
    bitacora.registrar({
      que: "cuenta",
      accion: "borro",
      ref: id,
      resumen: "Borraste la cuenta " + c.nombre + (movs.length ? ` (con ${movs.length} movimientos)` : ""),
      deshacer: { cuenta: c, movimientos: movs },
    });
  }
}

// Los "deshacer" de Mis cuentas: todo vuelve tal cual (mismos ids).
function restaurarCuenta(cuenta, movimientos = []) {
  if (!cuenta || !cuenta.id) throw new Error("no sé qué cuenta devolver");
  const existente = getCuenta(cuenta.id);
  if (existente) {
    // Era una edición: vuelven los datos de antes, sin tocar los movimientos.
    Object.keys(existente).forEach((k) => delete existente[k]);
    Object.assign(existente, JSON.parse(JSON.stringify(cuenta)));
  } else {
    datos().cuentas.push(JSON.parse(JSON.stringify(cuenta)));
    const ids = new Set(datos().movimientos.map((m) => m.id));
    for (const m of movimientos) if (!ids.has(m.id)) datos().movimientos.push(JSON.parse(JSON.stringify(m)));
    datos().movimientos.sort((a, b) => (a.ms || 0) - (b.ms || 0));
  }
  save();
  bitacora.registrar({
    que: "cuenta",
    accion: existente ? "edito" : "creo",
    ref: cuenta.id,
    resumen: (existente ? "La cuenta " + cuenta.nombre + " volvió a como estaba" : "Volvió la cuenta " + cuenta.nombre),
    deshacer: existente ? { cuenta: JSON.parse(JSON.stringify(existente)) } : { cuentaNueva: cuenta.id },
  });
  return getCuenta(cuenta.id);
}

function restaurarMovimiento(mov) {
  if (!mov || !mov.id) throw new Error("no sé qué movimiento devolver");
  if (!getCuenta(mov.cuentaId)) throw new Error("esa cuenta ya no está");
  if (datos().movimientos.some((m) => m.id === mov.id)) throw new Error("ese movimiento ya está");
  datos().movimientos.push(JSON.parse(JSON.stringify(mov)));
  datos().movimientos.sort((a, b) => (a.ms || 0) - (b.ms || 0));
  save();
  bitacora.registrar({
    que: "cuenta",
    accion: "creo",
    ref: mov.id,
    refs: [mov.cuentaId],
    resumen: "Volvió un movimiento de " + (getCuenta(mov.cuentaId)?.nombre || "una cuenta") + " · S/ " + mov.monto,
    deshacer: { movId: mov.id },
  });
  return mov;
}

// Saldo (o deuda, si es de crédito): lo inicial más lo que pasó desde ahí.
function saldoDe(c) {
  let total = Number(c.saldoInicial) || 0;
  for (const m of datos().movimientos) {
    if (m.cuentaId !== c.id || m.ms < c.desdeMs) continue;
    if (m.tipo === "ajuste") total += m.monto;
    else if (c.tipo === "credito") total += m.tipo === "salida" ? m.monto : -m.monto;
    else total += m.tipo === "entrada" ? m.monto : -m.monto;
  }
  return r2(total);
}

// "Ajustar saldo": lo que ve en la app del banco. Se anota la diferencia.
function ajustarSaldo(id, real) {
  const c = getCuenta(id);
  if (!c) throw new Error("Esa cuenta ya no está.");
  const objetivo = Number(real);
  if (!Number.isFinite(objetivo)) throw new Error("¿Cuánto tienes de verdad?");
  const diferencia = r2(objetivo - saldoDe(c));
  if (diferencia !== 0) {
    const mov = agregarMovimiento({ cuentaId: id, tipo: "ajuste", monto: diferencia, descripcion: "Ajuste de saldo", origen: "ajuste" });
    bitacora.registrar({
      que: "cuenta",
      accion: "creo",
      ref: mov.id,
      refs: [id],
      resumen: `Ajustaste ${c.nombre} a S/ ${r2(objetivo)}`,
      deshacer: { movId: mov.id },
    });
  }
  return saldoDe(c);
}

// Un conteo ("352.13 - 1 yape"): pone el saldo real y dice si el último
// movimiento que anotó coincide con el último que tiene MORA (si no, puede
// que se haya perdido un aviso).
function ajustarPorConteo(id, real, ultimoAnotado) {
  const c = getCuenta(id);
  if (!c) return null;
  const antes = saldoDe(c);
  const previos = datos()
    .movimientos.filter((m) => m.cuentaId === id && m.tipo !== "ajuste" && !m.antes)
    .sort((a, b) => (a.ms || 0) - (b.ms || 0));
  const ultimo = previos[previos.length - 1] || null;
  const diferencia = r2(Number(real) - antes);
  let movId = null;
  if (diferencia !== 0) {
    movId = agregarMovimiento({ cuentaId: id, tipo: "ajuste", monto: diferencia, descripcion: "Tu conteo", origen: "ajuste" }).id;
  }
  const coincide =
    ultimoAnotado === null || ultimoAnotado === undefined || !ultimo ? null : Math.abs(Math.abs(ultimo.monto) - Number(ultimoAnotado)) < 0.01;
  return {
    cuentaId: id,
    nombre: c.nombre,
    tipo: c.tipo,
    antes: r2(antes),
    despues: r2(saldoDe(c)),
    movId,
    ultimoMora: ultimo ? { monto: Math.abs(ultimo.monto), descripcion: ultimo.descripcion, fecha: ultimo.fecha } : null,
    coincide,
  };
}

// Qué cuenta de "Mis cuentas" corresponde a una anotación: "yape" → la
// que tiene la palabra yape (BCP / YAPE), "plin" → Interbank, "sip" → la
// de débito con "sip", "sip credito" → la de crédito.
function cuentaParaAnotacion(nombre, esDeuda) {
  const palabras = normalizar(nombre)
    .split(/[^a-z0-9]+/)
    .filter((p) => p && p !== "credito" && p !== "debito" && p !== "tarjeta");
  if (!palabras.length) return null;
  const candidatas = datos().cuentas.filter((c) => !c.recompensasDe && (esDeuda ? c.tipo === "credito" : c.tipo !== "credito"));
  const tiene = (c) =>
    palabras.some((p) => (c.palabras || []).includes(p) || normalizar(c.nombre).split(/[^a-z0-9]+/).includes(p));
  const porNombre = candidatas.filter((c) => palabras.some((p) => normalizar(c.nombre).split(/[^a-z0-9]+/).includes(p)));
  const lista = porNombre.length ? porNombre : candidatas.filter(tiene);
  return lista[0] || null;
}

// ---------- Movimientos ----------
function agregarMovimiento(m) {
  const ms = m.ms || Date.now();
  const { fecha, hora } = fechaHoraDe(ms);
  const mov = {
    id: nuevoId("mov"),
    cuentaId: m.cuentaId,
    tipo: m.tipo,
    monto: m.tipo === "ajuste" ? r2(m.monto) : r2(Math.abs(m.monto)),
    descripcion: String(m.descripcion || "").trim(),
    ms,
    fecha: m.fecha || fecha,
    hora: m.hora || hora,
    origen: m.origen || "manual",
    ...(m.app ? { app: m.app, fuentes: [m.app] } : {}),
    ...(m.texto ? { texto: String(m.texto).slice(0, 300) } : {}),
    ...(m.transferencia ? { transferencia: m.transferencia } : {}),
  };
  datos().movimientos.push(mov);
  if (datos().movimientos.length > MAX_MOVIMIENTOS) datos().movimientos.splice(0, datos().movimientos.length - MAX_MOVIMIENTOS);
  save();
  return mov;
}

function getMovimiento(id) {
  return datos().movimientos.find((m) => m.id === id) || null;
}

// ---------- El gasto en la caja (solo consumos con tarjeta) ----------
// Se pide adentro para no armar requires circulares al arrancar.
const caja = () => require("./cashbox");

// El lugar de la caja donde cae el gasto ("Dónde está la plata"): uno por
// cuenta, así un consumo con tarjeta no descuenta del efectivo.
function lugarDe(c) {
  const lugares = require("./lugaresDinero");
  if (c.lugarId && lugares.getAll().some((l) => l.id === c.lugarId)) return c.lugarId;
  const existente = lugares.getAll().find((l) => normalizar(l.label) === normalizar(c.nombre));
  const lugar = existente || lugares.addLugar({ label: c.nombre, keywords: [] });
  c.lugarId = lugar.id;
  save();
  return lugar.id;
}

function gastosYaUnidos() {
  return new Set(datos().movimientos.map((m) => m.gastoId).filter(Boolean));
}

// Un gasto de la caja con el mismo monto, de cerca de esa hora, que no esté
// ya unido a otro consumo: es el mismo (lo escribió en el grupo).
function buscarGastoEscrito(monto, ms) {
  const unidos = gastosYaUnidos();
  const { fecha } = fechaHoraDe(ms);
  const fechas = new Set([fecha, businessDay.addDays(fecha, -1), businessDay.addDays(fecha, 1)]);
  return (
    caja()
      .getMovimientos()
      .find((g) => g.tipo === "gasto" && Math.abs(g.monto - monto) < 0.005 && fechas.has(g.fecha) && !unidos.has(g.id)) || null
  );
}

// Lo que anotó en el grupo ese día laboral con un monto parecido (hasta el
// margen). Gana el más cercano; si hay dos igual de cerca, no se adivina.
function buscarGastoParecido(monto, fecha) {
  const margen = getAjustes().margenUnion;
  const unidos = gastosYaUnidos();
  const candidatos = caja()
    .getMovimientos()
    .filter((g) => g.tipo === "gasto" && g.fecha === fecha && !unidos.has(g.id) && Math.abs(g.monto - monto) <= margen + 0.005)
    .map((g) => ({ g, dif: Math.abs(g.monto - monto) }))
    .sort((a, b) => a.dif - b.dif);
  if (!candidatos.length) return { gasto: null, ambiguo: false };
  if (candidatos.length > 1 && Math.abs(candidatos[0].dif - candidatos[1].dif) < 0.005) return { gasto: null, ambiguo: true };
  return { gasto: candidatos[0].g, ambiguo: false };
}

function unirConGasto(mov, c, gasto) {
  mov.gastoId = gasto.id;
  mov.gastoAuto = false;
  delete mov.paraCliente;
  delete mov.porConfirmar;
  delete mov.ambiguo;
  if (Math.abs(gasto.monto - mov.monto) >= 0.005) mov.unidoConDiferencia = r2(gasto.monto - mov.monto);
  try {
    // Lo pagó con tarjeta: no salió del efectivo.
    caja().editMovimientoPorId(gasto.id, { lugarId: lugarDe(c) });
  } catch (err) {
    console.error("No se pudo poner el lugar del gasto:", err.message);
  }
}

function anotarGasto(mov, c, descripcion) {
  const escrito = buscarGastoEscrito(mov.monto, mov.ms);
  if (escrito) {
    mov.gastoId = escrito.id;
    mov.gastoAuto = false;
    // Lo pagó con tarjeta: no salió del efectivo.
    try {
      caja().editMovimientoPorId(escrito.id, { lugarId: lugarDe(c) });
    } catch (err) {
      console.error("No se pudo poner el lugar del gasto:", err.message);
    }
  } else {
    const id = caja().addMovimientoManual("gasto", mov.monto, descripcion, mov.fecha, mov.hora);
    try {
      caja().editMovimientoPorId(id, { lugarId: lugarDe(c) });
    } catch (err) {
      console.error("No se pudo poner el lugar del consumo:", err.message);
    }
    mov.gastoId = id;
    mov.gastoAuto = true;
  }
  save();
}

// Lo llama el bot cuando escribe un gasto en el grupo ("menos 80.20
// paradero"): si ese consumo ya había llegado solo por el aviso del banco,
// se queda el que escribió él (con su descripción) y se borra el automático.
function unirGastoEscrito(gastoId, monto) {
  const ahora = Date.now();
  // Un consumo con tarjeta que todavía no había anotado (quedó como pedido
  // de cliente): con lo que escribe pasa a ser gasto suyo. Monto parecido
  // (hasta el margen), del mismo día laboral; gana el más cercano.
  const gasto = caja()
    .getMovimientos()
    .find((g) => g.id === gastoId);
  const fecha = gasto ? gasto.fecha : fechaHoraDe(ahora).fecha;
  const margen = getAjustes().margenUnion;
  const sinAnotar = datos()
    .movimientos.filter((m) => m.porConfirmar && m.paraCliente && !m.gastoId && m.fecha === fecha && Math.abs(m.monto - monto) <= margen + 0.005)
    .sort((a, b) => Math.abs(a.monto - monto) - Math.abs(b.monto - monto));
  if (sinAnotar.length && gasto) {
    const c = getCuenta(sinAnotar[0].cuentaId);
    if (c) {
      unirConGasto(sinAnotar[0], c, gasto);
      save();
      return sinAnotar[0];
    }
  }
  const mov = datos().movimientos.find(
    (m) => m.gastoAuto && m.gastoId && Math.abs(m.monto - monto) < 0.005 && Math.abs(ahora - m.ms) < VENTANA_GASTO_MS
  );
  if (!mov) return null;
  caja().removeMovimientoPorId(mov.gastoId);
  mov.gastoId = gastoId;
  mov.gastoAuto = false;
  const c = getCuenta(mov.cuentaId);
  if (c) {
    try {
      caja().editMovimientoPorId(gastoId, { lugarId: lugarDe(c) });
    } catch (err) {
      console.error("No se pudo poner el lugar del gasto:", err.message);
    }
  }
  save();
  return mov;
}

// ---------- A qué cuenta va un aviso ----------
function cuentaParaAviso(aviso, leido) {
  const cuentas = datos().cuentas;
  if (leido.ultimos4) {
    const porTarjeta = cuentas.find((c) => (c.ultimos4 || []).includes(leido.ultimos4));
    if (porTarjeta) return porTarjeta;
  }
  const donde = normalizar(`${aviso.app} ${aviso.titulo} ${aviso.remitente || ""}`);
  const normales = cuentas.filter((c) => !c.recompensasDe);
  let candidatas = normales.filter((c) => (c.palabras || []).some((p) => donde.includes(p)));
  // También por el nombre: un aviso de "Sip" puede ir a las cuentas que se
  // llaman "SIP …" aunque no tengan la palabra puesta.
  const app = normalizar(aviso.app);
  if (app.length >= 3 && !esCorreo(aviso.app)) {
    const porNombre = normales.filter((c) => !candidatas.includes(c) && normalizar(c.nombre).split(" ").includes(app));
    const tipoCalza = (c) => (leido.credito ? c.tipo === "credito" : leido.debito ? c.tipo !== "credito" : true);
    // Solo se suman si hacen falta: si no había ninguna, o si el aviso dice
    // débito/crédito y ninguna de las que había es de ese tipo.
    if (!candidatas.length || ((leido.credito || leido.debito) && !candidatas.some(tipoCalza))) candidatas = candidatas.concat(porNombre);
  }
  if (candidatas.length > 1 && (leido.credito || leido.debito)) {
    const porTipo = candidatas.filter((c) => (leido.credito ? c.tipo === "credito" : c.tipo !== "credito"));
    if (porTipo.length) candidatas = porTipo;
  }
  return candidatas.length === 1 ? candidatas[0] : null;
}

function esNombrePropio(nombre) {
  const propio = normalizar(datos().nombrePropio);
  const otro = normalizar(nombre);
  if (!propio || !otro) return false;
  if (otro.includes(propio) || propio.includes(otro)) return true;
  // "Carlos Andres Quispe Mamani" vs "Carlos A. Quispe": 2 palabras iguales alcanzan.
  const palabrasPropias = new Set(propio.split(" ").filter((p) => p.length > 2));
  return otro.split(" ").filter((p) => palabrasPropias.has(p)).length >= 2;
}

// El mismo aviso reenviado (reintento de la app o del Gmail): mismo texto y
// mismo momento exacto. Dos compras iguales seguidas tienen otro momento y
// no se pierden (antes se juntaban si caían en los mismos 2 minutos).
function huellaDe(aviso) {
  return normalizar(`${aviso.app}|${aviso.titulo}|${aviso.texto}`) + "|" + (aviso.ms || 0);
}

function agregarPorRevisar(item) {
  const lista = datos().porRevisar;
  lista.push({ id: nuevoId("rev"), ...item });
  if (lista.length > MAX_POR_REVISAR) lista.splice(0, lista.length - MAX_POR_REVISAR);
  save();
}

// ---------- Correos de los bancos ----------
// "BCP Notificaciones" <notificaciones@notificacionesbcp.com.pe>
function partesRemitente(remitente) {
  const s = String(remitente || "");
  const m = s.match(/<([^>]+)>/);
  const correo = (m ? m[1] : s).trim().toLowerCase();
  const nombre = (m ? s.slice(0, m.index) : "").replace(/["']/g, "").trim();
  const dominio = correo.includes("@") ? correo.split("@").pop() : "";
  return { correo, nombre, dominio };
}

function dominioCalza(dominio, lista) {
  return lista.some((d) => dominio === d || dominio.endsWith("." + d));
}

function remitenteLeido(dominio) {
  if (!dominio) return false;
  return dominioCalza(dominio, REMITENTES_BANCO.map(([d]) => d)) || dominioCalza(dominio, datos().remitentesExtra);
}

// Un remitente que mandó plata y no está en la lista: se anota para que él
// lo pueda sumar desde la app (no se guarda el correo, solo quién y el asunto).
function verRemitente(rem, asunto) {
  const vistos = datos().remitentesVistos;
  const previo = vistos[rem.dominio] || { n: 0 };
  vistos[rem.dominio] = { nombre: rem.nombre || previo.nombre || "", asunto: String(asunto || "").slice(0, 80), n: previo.n + 1, ms: Date.now() };
  const claves = Object.keys(vistos).sort((a, b) => vistos[a].ms - vistos[b].ms);
  while (claves.length > MAX_REMITENTES_VISTOS) delete vistos[claves.shift()];
}

function setRemitentesExtra(lista) {
  const limpios = (Array.isArray(lista) ? lista : String(lista || "").split(","))
    .map((d) => String(d).trim().toLowerCase().replace(/^.*@/, "").replace(/^www\./, ""))
    .filter((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d));
  datos().remitentesExtra = [...new Set(limpios)];
  for (const d of datos().remitentesExtra) delete datos().remitentesVistos[d];
  save();
  return datos().remitentesExtra;
}

// El pie de seguridad de los correos ("¿No reconoces esta operación?",
// "Juntos somos más seguros"…) trae otras palabras y nombres que confunden:
// se corta desde ahí (siempre después del monto: Caja Cusco lo pone antes).
const PIE_CORREO =
  /(¿\s*no reconoces|si no reconoces|por tu seguridad, te notificaremos|juntos somos m[aá]s seguros|tu seguridad nos importa|para tu seguridad|realiza m[aá]s operaciones|para cualquier consulta)/i;
function recortarCorreo(texto) {
  const t = String(texto || "").replace(/\s+/g, " ").trim();
  const m = /(?:S\/\.?|\bPEN)\s*\d/i.exec(t);
  if (!m) return t.slice(0, 1500);
  const resto = t.slice(m.index);
  const corte = resto.search(PIE_CORREO);
  return (corte >= 0 ? t.slice(0, m.index + corte) : t).slice(0, 1500).trim();
}

// ---------- Procesar los avisos que manda el celular ----------
function esCorreo(app) {
  return normalizar(app) === "correo";
}

// Quiénes avisaron un movimiento (la app de Sip, el correo, la Billetera…).
function fuentesDe(m) {
  return Array.isArray(m.fuentes) ? m.fuentes : m.app ? [m.app] : [];
}

// El mismo movimiento ya avisado por OTRA fuente (la app del banco, la
// Billetera de Google, el correo): cada fuente avisa una vez por compra, así
// que si esta fuente ya lo avisó, es otra compra (o un aviso repetido). Se
// une y queda anotada la fuente.
const VENTANA_REPETIDO_MS = 3 * 3600 * 1000;
function buscarDuplicado(cuentaId, tipo, monto, ms, app) {
  const candidatos = datos().movimientos.filter((m) => {
    if (m.cuentaId !== cuentaId || m.tipo !== tipo || Math.abs(m.monto - monto) >= 0.005) return false;
    if (m.origen !== "aviso" || fuentesDe(m).includes(app)) return false;
    const ventana = esCorreo(app) || fuentesDe(m).some(esCorreo) ? VENTANA_DUPLICADO_CORREO_MS : VENTANA_DUPLICADO_MS;
    return Math.abs(m.ms - ms) < ventana;
  });
  if (!candidatos.length) return null;
  candidatos.sort((x, y) => Math.abs(x.ms - ms) - Math.abs(y.ms - ms));
  const m = candidatos[0];
  m.fuentes = [...fuentesDe(m), app];
  return m;
}

// La misma fuente avisa otra vez lo mismo (mismo local, mismo monto, en
// menos de 3 horas): ¿otra compra igual, o la Billetera de Google repitió el
// aviso? No se cuenta de frente: queda por revisar.
function buscarRepetido(cuentaId, tipo, monto, ms, app, descripcion) {
  const d = limpiarNombre(descripcion);
  return (
    datos().movimientos.find(
      (m) =>
        m.cuentaId === cuentaId &&
        m.tipo === tipo &&
        Math.abs(m.monto - monto) < 0.005 &&
        fuentesDe(m).includes(app) &&
        Math.abs(m.ms - ms) < VENTANA_REPETIDO_MS &&
        limpiarNombre(m.descripcion) === d
    ) || null
  );
}

// Un aviso por revisar "¿otra compra o repetido?" que OTRA fuente confirma
// (llegan dos correos de Sip por las dos compras en HM): eran dos compras.
function repetidoQueConfirma(cuentaId, tipo, monto, ms, app) {
  return (
    datos().porRevisar.find(
      (r) =>
        r.motivo === "repetido" &&
        r.cuentaId === cuentaId &&
        r.tipo === tipo &&
        Math.abs(r.monto - monto) < 0.005 &&
        r.app !== app &&
        Math.abs(r.ms - ms) < VENTANA_DUPLICADO_CORREO_MS
    ) || null
  );
}

function crearDesdeRepetido(item, otraFuente) {
  const cuenta = getCuenta(item.cuentaId);
  if (!cuenta) throw new Error("Esa cuenta ya no está.");
  const mov = agregarMovimiento({ cuentaId: cuenta.id, tipo: item.tipo, monto: item.monto, descripcion: item.descripcion, ms: item.ms, origen: "aviso", app: item.app, texto: item.texto });
  if (otraFuente) mov.fuentes = [...fuentesDe(mov), otraFuente];
  datos().porRevisar = datos().porRevisar.filter((r) => r.id !== item.id);
  if (item.tipo === "salida" && item.esConsumo && cuenta.tipo !== "billetera") aplicarConsumo(mov, cuenta, item.descripcion);
  save();
  return mov;
}

// La otra mitad de una transferencia entre sus cuentas, si ya llegó.
function buscarPareja(mov, tipo, excluirCuentaId) {
  return (
    datos().movimientos.find(
      (m) =>
        m.id !== mov.id &&
        m.cuentaId !== excluirCuentaId &&
        m.tipo === tipo &&
        Math.abs(m.monto - mov.monto) < 0.005 &&
        Math.abs(m.ms - mov.ms) < VENTANA_TRANSFERENCIA_MS &&
        (!m.transferencia || m.transferencia === "pendiente") &&
        !m.gastoId
    ) || null
  );
}

// "Destino Yape" -> la cuenta Yape (si es una sola).
function cuentaPorNombre(texto, excluirId) {
  const n = normalizar(texto);
  let candidatas = datos().cuentas.filter((c) => c.id !== excluirId && (c.palabras || []).some((p) => n.includes(p)));
  // Sip débito y Sip crédito: la plata que se transfiere entra a la de
  // débito (pagar la tarjeta llega con su propio correo).
  if (candidatas.length > 1) candidatas = candidatas.filter((c) => c.tipo !== "credito");
  return candidatas.length === 1 ? candidatas[0] : null;
}

// aviso: { app, titulo, texto, ms, remitente? }. Devuelve qué se hizo con él.
// ---------- Recompensas (Sip: "Tu compra te devolvió plata") ----------
// Van a una cuenta aparte, "RECOMPENSAS SIP", que se crea sola la primera
// vez. Suma con cada aviso; se resta a mano (o con el aviso de pagar con
// recompensas, cuando sepamos cómo llega).
function cuentaRecompensas(app) {
  const clave = normalizar(app) || "banco";
  let c = datos().cuentas.find((x) => x.recompensasDe === clave);
  if (c) return c;
  const base = `RECOMPENSAS ${String(app || "").trim().toUpperCase() || "BANCO"}`;
  let nombre = base;
  for (let i = 2; datos().cuentas.some((x) => normalizar(x.nombre) === normalizar(nombre)); i++) nombre = `${base} ${i}`;
  c = addCuenta({ nombre, tipo: "billetera", saldoInicial: 0 });
  c.recompensasDe = clave;
  c.palabras = [];
  c.desdeMs = 0; // cuenta nueva: todo lo acumulado entra
  save();
  return c;
}

function anotarRecompensa(a, leido) {
  const cuenta = cuentaRecompensas(a.app);
  // El celular a veces repite el mismo aviso: mismo monto en 5 minutos es el mismo.
  const igual = datos().movimientos.find(
    (m) => m.cuentaId === cuenta.id && m.tipo === "entrada" && Math.abs(m.monto - leido.monto) < 0.005 && Math.abs(m.ms - a.ms) < 5 * 60 * 1000
  );
  if (igual) {
    save();
    return { resultado: "unido", movimientoId: igual.id };
  }
  const mov = agregarMovimiento({
    cuentaId: cuenta.id,
    tipo: "entrada",
    monto: leido.monto,
    descripcion: "Recompensa por compra",
    ms: a.ms,
    origen: "aviso",
    app: a.app,
    texto: `${a.titulo} ${a.texto}`.trim(),
  });
  return { resultado: "anotado", movimientoId: mov.id, cuenta: cuenta.nombre, recompensa: true };
}

// Cuando cambian las reglas de lectura, los avisos que quedaron en "Por
// revisar" sin cuenta o sin saber si entró o salió se vuelven a leer: los
// que ahora se entienden se anotan solos. (Los de correo no: les falta el
// remitente original.)
const VERSION_REGLAS = 2;
function releerPorRevisar() {
  if (datos().reglasReleidas >= VERSION_REGLAS) return 0;
  const releer = datos().porRevisar.filter((r) => (r.motivo === "sin_cuenta" || r.motivo === "sin_tipo") && !esCorreo(r.app) && r.texto);
  let resueltos = 0;
  for (const r of releer) {
    const leido = leerAviso({ app: r.app, titulo: "", texto: r.texto });
    if (!leido || !leido.tipo || leido.ignorar) continue;
    if (!leido.recompensa && !cuentaParaAviso({ app: r.app, titulo: "" }, leido)) continue;
    datos().porRevisar = datos().porRevisar.filter((x) => x.id !== r.id);
    const hecho = procesarAviso({ app: r.app, titulo: "", texto: r.texto, ms: r.ms });
    if (hecho.resultado !== "por_revisar") resueltos++;
  }
  datos().reglasReleidas = VERSION_REGLAS;
  save();
  return resueltos;
}

function procesarAviso(aviso) {
  const ms = Number(aviso.ms) || Date.now();
  const a = { app: String(aviso.app || ""), titulo: String(aviso.titulo || ""), texto: String(aviso.texto || ""), ms, remitente: String(aviso.remitente || "") };
  const huella = huellaDe(a);
  if (datos().huellas.includes(huella)) return { resultado: "repetido" };
  datos().huellas.push(huella);
  if (datos().huellas.length > MAX_HUELLAS) datos().huellas.splice(0, datos().huellas.length - MAX_HUELLAS);

  let rem = null;
  if (esCorreo(a.app)) {
    rem = partesRemitente(a.remitente);
    datos().ultimoCorreo = { ms: Date.now(), dominio: rem.dominio };
    if (!remitenteLeido(rem.dominio)) {
      if (leerMonto(`${a.titulo} ${a.texto}`)) verRemitente(rem, a.titulo);
      save();
      return { resultado: "otro_remitente" };
    }
    a.texto = recortarCorreo(a.texto);
  } else {
    datos().ultimoAviso = { ms: Date.now(), app: a.app };
  }

  const leido = leerAviso(a);
  if (!leido) {
    save();
    return { resultado: "sin_monto" };
  }
  if (leido.ignorar) {
    save();
    return { resultado: leido.ignorar };
  }
  if (leido.pagoTarjeta) {
    const hecho = procesarPagoTarjeta(a, leido);
    if (hecho) return hecho;
  }
  if (leido.recompensa) return anotarRecompensa(a, leido);
  const cuenta = cuentaParaAviso(a, leido);
  const resumen = `${a.titulo} ${a.texto}`.trim();
  if (!cuenta || !leido.tipo) {
    agregarPorRevisar({
      ms,
      app: a.app,
      texto: resumen.slice(0, 300),
      monto: leido.monto,
      tipo: leido.tipo,
      descripcion: leido.comercio || leido.contraparte || "",
      esConsumo: leido.esConsumo,
      motivo: !cuenta ? "sin_cuenta" : "sin_tipo",
      ...(rem ? { dominio: rem.dominio, remitente: rem.nombre || rem.correo } : {}),
    });
    return { resultado: "por_revisar" };
  }
  // De antes del saldo que puso al crear la cuenta: ya está contado ahí.
  if (ms < cuenta.desdeMs) {
    save();
    return { resultado: "antes" };
  }

  const duplicado = buscarDuplicado(cuenta.id, leido.tipo, leido.monto, ms, a.app);
  if (duplicado) {
    save();
    return { resultado: "unido", movimientoId: duplicado.id };
  }

  const propio = leido.contraparte && esNombrePropio(leido.contraparte);
  const descripcion = leido.comercio || leido.contraparte || a.titulo || a.app;

  // Otra fuente confirma una compra que quedó en duda: eran dos compras.
  const enDuda = repetidoQueConfirma(cuenta.id, leido.tipo, leido.monto, ms, a.app);
  if (enDuda) {
    const confirmado = crearDesdeRepetido(enDuda, a.app);
    return { resultado: "anotado", movimientoId: confirmado.id, cuenta: cuenta.nombre, confirmado: true };
  }
  // La misma fuente repite el mismo aviso: ¿otra compra o repetido?
  const previo = buscarRepetido(cuenta.id, leido.tipo, leido.monto, ms, a.app, descripcion);
  if (previo) {
    agregarPorRevisar({
      ms,
      app: a.app,
      texto: resumen.slice(0, 300),
      monto: leido.monto,
      tipo: leido.tipo,
      cuentaId: cuenta.id,
      descripcion,
      esConsumo: leido.esConsumo,
      originalId: previo.id,
      motivo: "repetido",
    });
    const a2 = getAjustes();
    if (a2.alertas && a2.alertaDoble && Date.now() - ms < 6 * 3600 * 1000) {
      encolarAlerta(
        `⚠️ Me llegó dos veces el mismo aviso: ${fmtSoles(leido.monto)} en ${descripcion} (${cuenta.nombre}, ${a.app}).\n` +
          "¿Te cobraron dos veces, o es el mismo aviso repetido? Revísalo en tu app del banco y respóndelo en Mis cuentas → Por revisar. Si no fuiste tú, llama a tu banco."
      );
      save();
    }
    return { resultado: "posible_repetido", movimientoId: previo.id };
  }
  const mov = agregarMovimiento({ cuentaId: cuenta.id, tipo: leido.tipo, monto: leido.monto, descripcion, ms, origen: "aviso", app: a.app, texto: resumen });
  // Si el mismo pago estaba por revisar (llegó primero sin cuenta), ya no.
  datos().porRevisar = datos().porRevisar.filter((r) => !(Math.abs(r.monto - leido.monto) < 0.005 && Math.abs(r.ms - ms) < VENTANA_DUPLICADO_MS && r.motivo === "sin_cuenta"));

  if (propio) {
    // Entre sus cuentas: se busca la otra mitad (una salida o entrada del
    // mismo monto en otra cuenta, recién). Si el aviso dice a dónde fue
    // ("Destino Yape"), se anota ahí. Si no, se pregunta.
    const opuesto = leido.tipo === "entrada" ? "salida" : "entrada";
    const pareja = buscarPareja(mov, opuesto, cuenta.id);
    const destino = !pareja && leido.tipo === "salida" && leido.destino ? cuentaPorNombre(leido.destino, cuenta.id) : null;
    if (pareja) {
      const t = nuevoId("trf");
      mov.transferencia = t;
      pareja.transferencia = t;
      datos().porRevisar = datos().porRevisar.filter((r) => r.movimientoId !== pareja.id);
    } else if (destino) {
      const t = nuevoId("trf");
      mov.transferencia = t;
      if (ms >= destino.desdeMs) {
        agregarMovimiento({ cuentaId: destino.id, tipo: "entrada", monto: mov.monto, descripcion: `Desde ${cuenta.nombre}`, ms, origen: "aviso", app: a.app, transferencia: t });
      }
    } else {
      mov.transferencia = "pendiente";
      agregarPorRevisar({ ms, app: a.app, texto: resumen.slice(0, 300), monto: mov.monto, tipo: mov.tipo, movimientoId: mov.id, motivo: "transferencia" });
    }
    save();
    return { resultado: "transferencia", movimientoId: mov.id };
  }

  if (leido.tipo === "salida" && leido.esConsumo && cuenta.tipo !== "billetera") aplicarConsumo(mov, cuenta, descripcion);
  save();
  return { resultado: "anotado", movimientoId: mov.id, cuenta: cuenta.nombre };
}

// Consumo con tarjeta (no Yape/Plin a una persona): ¿gasto suyo o pedido de
// un cliente? En un local de clientes, nunca es gasto; con la regla "lo que
// no anoto es de cliente", es gasto solo si lo anotó; si no, como antes.
function aplicarConsumo(mov, cuenta, descripcion, { alertas = true } = {}) {
  const revisar = (opciones) => {
    if (alertas) revisarConsumo(mov, cuenta, opciones);
  };
  {
    if (esLocalDeCliente(descripcion)) {
      mov.paraCliente = true;
      revisar({ cliente: true });
    } else if (getAjustes().reglaAnotar) {
      // Si ya lo anotó en el grupo (monto parecido, mismo día) es gasto suyo;
      // si no, queda como pedido de cliente hasta que lo anote o lo diga en
      // el resumen.
      const { gasto, ambiguo } = buscarGastoParecido(mov.monto, mov.fecha);
      if (gasto) unirConGasto(mov, cuenta, gasto);
      else {
        mov.paraCliente = true;
        mov.porConfirmar = true;
        if (ambiguo) mov.ambiguo = true;
      }
      revisar({ sinAnotar: !gasto });
    } else {
      anotarGasto(mov, cuenta, `💳 ${descripcion}`);
      revisar({ preguntar: mov.gastoAuto === true });
    }
  }
}

// "Te enviamos la constancia de pago de tu Tarjeta de Crédito Sip,
// realizado desde tu Tarjeta de Débito Sip … Monto abonado: S/1097.95":
// la deuda de la tarjeta baja y la plata sale de la otra cuenta. Si no se
// sabe cuál es la tarjeta, sigue el camino de siempre (queda por revisar).
function procesarPagoTarjeta(a, leido) {
  const cuentas = datos().cuentas;
  const donde = normalizar(`${a.app} ${a.titulo} ${a.remitente || ""}`);
  const porTarjeta = leido.ultimos4 ? cuentas.find((c) => (c.ultimos4 || []).includes(leido.ultimos4)) : null;
  let credito = porTarjeta && porTarjeta.tipo === "credito" ? porTarjeta : null;
  if (!credito) {
    const candidatas = cuentas.filter((c) => c.tipo === "credito" && (c.palabras || []).some((p) => donde.includes(p)));
    if (candidatas.length === 1) credito = candidatas[0];
  }
  if (!credito) return null;
  const ms = a.ms;
  if (ms < credito.desdeMs) {
    save();
    return { resultado: "antes" };
  }
  const duplicado = buscarDuplicado(credito.id, "entrada", leido.monto, ms, a.app);
  if (duplicado) {
    save();
    return { resultado: "unido", movimientoId: duplicado.id };
  }

  // De dónde salió: los últimos 4 de esa cuenta, o "desde tu Tarjeta de Débito Sip".
  let origen = porTarjeta && porTarjeta.tipo !== "credito" ? porTarjeta : null;
  if (!origen) {
    const texto = normalizar(`${a.titulo} ${a.texto}`);
    const i = texto.indexOf("desde ");
    if (i >= 0) {
      const tramo = texto.slice(i, i + 80);
      const candidatas = cuentas.filter((c) => c.tipo !== "credito" && (c.palabras || []).some((p) => tramo.includes(p)));
      if (candidatas.length === 1) origen = candidatas[0];
    }
  }

  const resumen = `${a.titulo} ${a.texto}`.trim();
  const mov = agregarMovimiento({ cuentaId: credito.id, tipo: "entrada", monto: leido.monto, descripcion: "Pago de la tarjeta", ms, origen: "aviso", app: a.app, texto: resumen });
  if (origen) {
    const t = nuevoId("trf");
    mov.transferencia = t;
    // Si esa salida ya llegó por otro aviso (la app del banco), se junta.
    const yaEsta = buscarPareja(mov, "salida", credito.id);
    if (yaEsta && yaEsta.cuentaId === origen.id) yaEsta.transferencia = t;
    else if (ms >= origen.desdeMs) {
      agregarMovimiento({ cuentaId: origen.id, tipo: "salida", monto: mov.monto, descripcion: `Pago de ${credito.nombre}`, ms, origen: "aviso", app: a.app, transferencia: t });
    }
  } else {
    mov.transferencia = "pendiente";
    agregarPorRevisar({ ms, app: a.app, texto: resumen.slice(0, 300), monto: mov.monto, tipo: "entrada", movimientoId: mov.id, motivo: "transferencia" });
  }
  save();
  return { resultado: "pago_tarjeta", movimientoId: mov.id, cuenta: credito.nombre };
}

// ---------- Lo que se corrige desde la app ----------
function editMovimiento(id, cambios = {}) {
  soltarGastosBorrados();
  const mov = getMovimiento(id);
  if (!mov) throw new Error("Ese movimiento ya no está.");
  const antes = JSON.parse(JSON.stringify(mov));
  const cambiosGasto = {};
  if (cambios.monto !== undefined) {
    const n = Number(cambios.monto);
    if (!Number.isFinite(n) || (mov.tipo !== "ajuste" && n <= 0)) throw new Error("¿De cuánto fue?");
    mov.monto = mov.tipo === "ajuste" ? r2(n) : r2(Math.abs(n));
    cambiosGasto.monto = mov.monto;
  }
  if (cambios.descripcion !== undefined) {
    mov.descripcion = String(cambios.descripcion).trim();
    cambiosGasto.descripcion = `💳 ${mov.descripcion}`;
  }
  if (cambios.tipo !== undefined && ["entrada", "salida"].includes(cambios.tipo) && mov.tipo !== "ajuste") mov.tipo = cambios.tipo;
  if (cambios.fecha !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(cambios.fecha)) {
    mov.fecha = cambios.fecha;
    cambiosGasto.fecha = cambios.fecha;
  }
  // Mover a otra cuenta ("lo puso en Yape y era Plin de Interbank").
  if (cambios.cuentaId !== undefined && cambios.cuentaId !== mov.cuentaId) {
    const destino = getCuenta(cambios.cuentaId);
    if (!destino) throw new Error("Esa cuenta no existe.");
    mov.cuentaId = destino.id;
    if (mov.gastoId && destino.tipo !== "billetera") cambiosGasto.lugarId = lugarDe(destino);
  }
  // Mover de categoría (solo los consumos, que son gasto en la caja).
  if (cambios.categoriaId !== undefined) {
    if (!mov.gastoId) throw new Error("La categoría es solo para los consumos con tarjeta (los que cuentan como gasto).");
    cambiosGasto.categoriaId = cambios.categoriaId || null;
  }
  if (mov.gastoId && Object.keys(cambiosGasto).length) {
    // Del gasto que escribió él en el grupo solo se toca lugar y categoría.
    const permitidos = mov.gastoAuto ? cambiosGasto : { lugarId: cambiosGasto.lugarId, categoriaId: cambiosGasto.categoriaId };
    Object.keys(permitidos).forEach((k) => permitidos[k] === undefined && delete permitidos[k]);
    if (Object.keys(permitidos).length) caja().editMovimientoPorId(mov.gastoId, permitidos);
  }
  save();
  bitacora.registrar({
    que: "cuenta",
    accion: "edito",
    ref: mov.id,
    refs: [mov.cuentaId],
    resumen: "Corregiste un movimiento de " + (getCuenta(mov.cuentaId)?.nombre || "una cuenta") + " · S/ " + mov.monto,
    antes: { monto: antes.monto, descripcion: antes.descripcion, tipo: antes.tipo, fecha: antes.fecha },
    despues: { monto: mov.monto, descripcion: mov.descripcion, tipo: mov.tipo, fecha: mov.fecha },
    deshacer: { antes },
  });
  return mov;
}

function removeMovimiento(id) {
  soltarGastosBorrados();
  const mov = getMovimiento(id);
  if (!mov) return false;
  // El gasto que se anotó solo se va con él; el que escribió en el grupo, no.
  if (mov.gastoId && mov.gastoAuto) caja().removeMovimientoPorId(mov.gastoId);
  datos().movimientos = datos().movimientos.filter((m) => m.id !== id);
  datos().porRevisar = datos().porRevisar.filter((r) => r.movimientoId !== id);
  save();
  bitacora.registrar({
    que: "cuenta",
    accion: "borro",
    ref: mov.id,
    refs: [mov.cuentaId, ...(mov.gastoId && mov.gastoAuto ? [mov.gastoId] : [])],
    resumen: "Borraste un movimiento de " + (getCuenta(mov.cuentaId)?.nombre || "una cuenta") + " · S/ " + mov.monto,
    antes: { monto: mov.monto, descripcion: mov.descripcion, tipo: mov.tipo, fecha: mov.fecha },
    deshacer: { mov, gastoId: mov.gastoId && mov.gastoAuto ? mov.gastoId : null },
  });
  return true;
}

function addMovimientoManual({ cuentaId, tipo, monto, descripcion, fecha, esConsumo } = {}) {
  const c = getCuenta(cuentaId);
  if (!c) throw new Error("Elige la cuenta.");
  if (!["entrada", "salida"].includes(tipo)) throw new Error("¿Entró o salió?");
  const n = Number(monto);
  if (!Number.isFinite(n) || n <= 0) throw new Error("¿De cuánto fue?");
  const mov = agregarMovimiento({ cuentaId, tipo, monto: n, descripcion, origen: "manual", ...(fecha ? { fecha } : {}) });
  bitacora.registrar({
    que: "cuenta",
    accion: "creo",
    ref: mov.id,
    refs: [cuentaId],
    resumen: `Anotaste en ${c.nombre}: ${tipo === "entrada" ? "entró" : "salió"} S/ ${mov.monto}`,
    deshacer: { movId: mov.id },
  });
  // Una compra con tarjeta que no avisó nadie: gasto suyo si lo anotó en el
  // grupo; si no, pedido de cliente (sin alertas: la está anotando él).
  if (esConsumo && tipo === "salida" && c.tipo !== "billetera") {
    aplicarConsumo(mov, c, mov.descripcion, { alertas: false });
    save();
  }
  return mov;
}

// Lo que quedó por revisar: se le dice qué era.
//   accion "anotar": { cuentaId, tipo, esGasto, recordar } -> va a esa cuenta
//        (y "recordar" hace que los avisos de esa app vayan solos ahí);
//   accion "transferencia": { cuentaId } -> la otra cuenta suya de la
//        transferencia (de dónde salió o a dónde fue);
//   accion "ignorar".
function resolverPorRevisar(id, { accion, cuentaId, tipo, esGasto, recordar } = {}) {
  const item = datos().porRevisar.find((r) => r.id === id);
  if (!item) throw new Error("Eso ya se revisó.");
  if (accion === "ignorar") {
    // Si era la mitad de una transferencia, el movimiento queda como estaba.
  } else if (accion === "transferencia") {
    const mov = getMovimiento(item.movimientoId);
    const otra = getCuenta(cuentaId);
    if (!mov || !otra) throw new Error("Elige la otra cuenta.");
    const t = nuevoId("trf");
    mov.transferencia = t;
    agregarMovimiento({ cuentaId: otra.id, tipo: mov.tipo === "entrada" ? "salida" : "entrada", monto: mov.monto, descripcion: `Entre mis cuentas`, ms: mov.ms, origen: "manual", transferencia: t });
  } else if (accion === "otra") {
    if (item.motivo !== "repetido") throw new Error("¿Qué hago con eso?");
    crearDesdeRepetido(item);
    return true;
  } else if (accion === "anotar") {
    const c = getCuenta(cuentaId);
    if (!c) throw new Error("Elige la cuenta.");
    const t = tipo || item.tipo;
    if (!["entrada", "salida"].includes(t)) throw new Error("¿Entró o salió?");
    const mov = agregarMovimiento({ cuentaId: c.id, tipo: t, monto: item.monto, descripcion: item.descripcion || item.app, ms: item.ms, origen: "aviso", app: item.app, texto: item.texto });
    if (t === "salida" && esGasto && c.tipo !== "billetera") anotarGasto(mov, c, `💳 ${mov.descripcion}`);
    // Los próximos de esa app (o de ese remitente de correo) van solos ahí.
    if (recordar && (item.dominio || item.app)) {
      const p = item.dominio || normalizar(item.app);
      if (p && !c.palabras.includes(p)) c.palabras.push(p);
    }
  } else {
    throw new Error("¿Qué hago con eso?");
  }
  datos().porRevisar = datos().porRevisar.filter((r) => r.id !== id);
  save();
  return true;
}


// ---------- Seguridad, cuadre y respaldo ----------
// El bot (bot.js, cada 30 s) pregunta acá qué tiene que mandar al grupo:
//   - alertas de consumos con tarjeta (crédito, montos grandes, doble cobro,
//     madrugada), para llamar al banco si no fue él;
//   - aviso si la app del celular o el Gmail dejan de mandar;
//   - el cuadre cada N días: los saldos, y él responde "ok" o el saldo real
//     ("interbank 150"), que queda como ajuste en el historial;
//   - el respaldo en Excel, el 1 de cada mes.
const AJUSTES_BASE = {
  alertas: true,
  alertaCredito: true,
  alertaMonto: 100,
  alertaDoble: true,
  alertaMadrugada: true,
  avisoDetenida: true,
  cuadreCadaDias: 3,
  // Lo que no anota en el grupo es pedido de cliente; lo que anota, gasto suyo.
  reglaAnotar: true,
  margenUnion: 5, // S/: lo que anota y lo que cobró el banco pueden diferir hasta esto
  horaResumen: 3, // el resumen de lo no anotado (3 am = junto al cierre del día)
  preguntarConsumos: false, // (la pregunta por cada consumo; reemplazada por el resumen)
};
const HORA_CUADRE = 20; // 8 pm
const HORAS_SIN_APP = 24;
const HORAS_SIN_CORREO = 48;
const VENTANA_DOBLE_COBRO_MS = 10 * 60 * 1000;
const MAX_CUADRES = 60;

function fmtSoles(n) {
  return "S/ " + Number(n).toLocaleString("es-PE", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}
function ddmmDe(ms) {
  const d = aPeru(new Date(ms));
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function horaPeruDe(ms) {
  return aPeru(new Date(ms)).getHours();
}

function getAjustes() {
  return { ...AJUSTES_BASE, ...(datos().ajustes || {}) };
}

function setAjustes(cambios = {}) {
  const a = getAjustes();
  for (const k of ["alertas", "alertaCredito", "alertaDoble", "alertaMadrugada", "avisoDetenida", "preguntarConsumos", "reglaAnotar"]) {
    if (cambios[k] !== undefined) a[k] = Boolean(cambios[k]);
  }
  if (cambios.alertaMonto !== undefined) {
    const n = Number(String(cambios.alertaMonto).replace(",", "."));
    if (!Number.isFinite(n) || n < 0) throw new Error("Pon el monto de la alerta, por ejemplo 100.");
    a.alertaMonto = r2(n);
  }
  if (cambios.margenUnion !== undefined) {
    const n = Number(String(cambios.margenUnion).replace(",", "."));
    if (!(n >= 0 && n <= 100)) throw new Error("El margen va de S/ 0 a S/ 100.");
    a.margenUnion = r2(n);
  }
  if (cambios.horaResumen !== undefined) {
    const n = Math.round(Number(cambios.horaResumen));
    if (!(n >= 0 && n <= 23)) throw new Error("La hora del resumen va de 0 a 23.");
    a.horaResumen = n;
  }
  if (cambios.cuadreCadaDias !== undefined) {
    const n = Math.round(Number(cambios.cuadreCadaDias));
    if (!(n >= 0 && n <= 30)) throw new Error("El cuadre va cada 1 a 30 días (0 = nunca).");
    a.cuadreCadaDias = n;
  }
  datos().ajustes = a;
  save();
  return a;
}

function encolarAlerta(texto) {
  const lista = datos().alertasPendientes;
  lista.push({ id: nuevoId("al"), ms: Date.now(), texto });
  if (lista.length > 30) lista.splice(0, lista.length - 30);
}

/** Lo que el bot tiene que mandar al grupo (lo de más de un día ya no). */
function alertasPorMandar() {
  const ahora = Date.now();
  const vivas = datos().alertasPendientes.filter((a) => ahora - a.ms < 24 * 3600 * 1000);
  if (vivas.length !== datos().alertasPendientes.length) {
    datos().alertasPendientes = vivas;
    save();
  }
  return vivas.slice();
}

function alertaMandada(id, mensajeId) {
  const alerta = datos().alertasPendientes.find((a) => a.id === id);
  datos().alertasPendientes = datos().alertasPendientes.filter((a) => a.id !== id);
  // Si preguntaba "¿es gasto tuyo?", se recuerda a qué consumo, para la respuesta.
  if (alerta && alerta.movimientoId && mensajeId) {
    const lista = datos().preguntasConsumo;
    lista.push({ mensajeId, movimientoId: alerta.movimientoId, ms: Date.now() });
    if (lista.length > 50) lista.splice(0, lista.length - 50);
  }
  save();
}

// ---------- Pedidos de clientes pagados con tarjeta ----------
// Paga con su tarjeta el pedido del cliente (S/ 52 en el restaurante) y el
// cliente le devuelve eso más el delivery en efectivo: no es gasto suyo.
// La deuda de la tarjeta (o la salida del débito) sí queda: es real.
function esLocalDeCliente(descripcion) {
  const n = limpiarNombre(descripcion);
  return Boolean(n) && datos().localesCliente.some((l) => n.includes(l) || l.includes(n));
}

function setLocalesCliente(lista) {
  const limpios = (Array.isArray(lista) ? lista : String(lista || "").split(","))
    .map((x) => limpiarNombre(x))
    .filter((x) => x.length >= 3);
  datos().localesCliente = [...new Set(limpios)];
  save();
  return datos().localesCliente;
}

/** Ese consumo era un pedido de cliente: se saca el gasto que anotó MORA. */
function marcarParaCliente(id, { siempre = false } = {}) {
  soltarGastosBorrados();
  const mov = getMovimiento(id);
  if (!mov) throw new Error("Ese consumo ya no está.");
  if (mov.gastoId && !mov.gastoAuto) {
    throw new Error("Ese gasto lo escribiste tú en el grupo: si no era gasto, bórralo con \"borra\" citándolo, o desde Movimientos.");
  }
  if (mov.gastoId) caja().removeMovimientoPorId(mov.gastoId);
  delete mov.gastoId;
  delete mov.gastoAuto;
  delete mov.porConfirmar;
  mov.paraCliente = true;
  if (siempre && mov.descripcion) {
    const local = limpiarNombre(mov.descripcion);
    if (local.length >= 3 && !datos().localesCliente.includes(local)) datos().localesCliente.push(local);
  }
  save();
  return mov;
}

/** Al revés: sí era gasto suyo. */
function marcarGastoPropio(id) {
  const mov = getMovimiento(id);
  if (!mov) throw new Error("Ese consumo ya no está.");
  const cuenta = getCuenta(mov.cuentaId);
  if (!cuenta) throw new Error("Esa cuenta ya no está.");
  delete mov.paraCliente;
  delete mov.porConfirmar;
  delete mov.ambiguo;
  if (!mov.gastoId) anotarGasto(mov, cuenta, `💳 ${mov.descripcion}`);
  mov.consumoConfirmado = true;
  save();
  return mov;
}

/**
 * Respuesta a "¿Es gasto tuyo?": 1 / "mio", 2 / "cliente", 3 (cliente, y
 * ese local siempre). Citando la pregunta; sin citar solo si hay una sola
 * esperando (de las últimas 2 horas) y el bot no tiene otra pregunta abierta.
 */
function responderConsumo(texto, citadoId, { permitirSuelto = false } = {}) {
  const n = normalizar(texto).trim().replace(/[.!]+$/, "");
  const opcion = /^[123]$/.test(n)
    ? Number(n)
    : /^(mio|es mio|mio nomas|gasto mio)$/.test(n)
      ? 1
      : /^(cliente|de cliente|del cliente|pedido|pedido de cliente|era de cliente)$/.test(n)
        ? 2
        : null;
  if (!opcion) return null;
  const lista = datos().preguntasConsumo;
  let p = citadoId ? lista.find((x) => x.mensajeId === citadoId) : null;
  if (!p) {
    if (citadoId || !permitirSuelto) return null;
    const abiertas = lista.filter((x) => !x.respondida && Date.now() - x.ms < 2 * 3600 * 1000);
    if (abiertas.length !== 1) return null;
    p = abiertas[0];
  }
  p.respondida = true;
  save();
  const mov = getMovimiento(p.movimientoId);
  if (!mov) return { texto: "Ese consumo ya no está en Mis cuentas." };
  if (opcion === 1) {
    marcarGastoPropio(mov.id);
    return { texto: `✅ Queda como gasto tuyo: ${fmtSoles(mov.monto)} en ${mov.descripcion}.` };
  }
  try {
    marcarParaCliente(mov.id, { siempre: opcion === 3 });
  } catch (err) {
    return { texto: err.message };
  }
  const cuenta = getCuenta(mov.cuentaId);
  const deuda = cuenta && cuenta.tipo === "credito" ? ` Igual debes ${fmtSoles(saldoDe(cuenta))} en tu ${cuenta.nombre}: la plata que te dio el cliente es para pagarla.` : "";
  const siempre = opcion === 3 ? `\nDesde ahora, lo de ${mov.descripcion} nunca cuenta como gasto (lo cambias en Mis cuentas → Alertas y cuadre).` : "";
  return { texto: `✅ Listo: saqué ${fmtSoles(mov.monto)} de tus gastos (pedido de cliente).${deuda}${siempre}` };
}

// Un consumo con tarjeta recién anotado: ¿hay que avisar o preguntar?
function revisarConsumo(mov, cuenta, { preguntar = false, cliente = false, sinAnotar = false } = {}) {
  const a = getAjustes();
  // Avisos viejos (la app o el Gmail se pusieron al día): no se alerta.
  if (Date.now() - mov.ms > 6 * 3600 * 1000) return;
  const motivos = [];
  if (!a.alertas) {
    // Sin alertas, igual se pregunta si es gasto suyo.
  } else {
  if (a.alertaCredito && cuenta.tipo === "credito") motivos.push(`💳 Es con tu tarjeta de crédito: ahora debes ${fmtSoles(saldoDe(cuenta))}.`);
  if (a.alertaMonto > 0 && mov.monto >= a.alertaMonto) motivos.push(`💰 Es de ${fmtSoles(a.alertaMonto)} o más.`);
  if (a.alertaDoble) {
    const otro = datos().movimientos.find(
      (m) => m.id !== mov.id && m.cuentaId === cuenta.id && m.tipo === "salida" && Math.abs(m.monto - mov.monto) < 0.005 && Math.abs(m.ms - mov.ms) < VENTANA_DOBLE_COBRO_MS
    );
    if (otro) motivos.push(`⚠️ A las ${otro.hora} hubo otro cobro igual: ¿te cobraron dos veces?`);
  }
  if (a.alertaMadrugada && horaPeruDe(mov.ms) < 5) motivos.push("🌙 Fue de madrugada.");
  }
  const pregunta = preguntar && a.preguntarConsumos;
  if (!motivos.length && !pregunta) return;
  const donde = mov.descripcion ? ` en ${mov.descripcion}` : "";
  const lineas = [`${motivos.length ? "🔔" : "💳"} Consumo con tu ${cuenta.nombre}: ${fmtSoles(mov.monto)}${donde} (${ddmmDe(mov.ms)} ${mov.hora}).`, ...motivos];
  if (motivos.length) lineas.push("Si no fuiste tú, llama a tu banco ya.");
  if (cliente && motivos.length) lineas.push("🍽️ Lo tomé como pedido de cliente (no es gasto tuyo).");
  if (sinAnotar && motivos.length) lineas.push("🍽️ Todavía no lo anotaste: si es gasto tuyo, anótalo en el grupo; si no, queda como pedido de cliente.");
  if (pregunta) {
    lineas.push(
      "",
      "¿Es gasto tuyo? Responde citando este mensaje:",
      "1 = sí, es mío",
      "2 = no, era pedido de un cliente",
      `3 = pedido de cliente, y ${mov.descripcion || "ese local"} siempre`
    );
  }
  const lista = datos().alertasPendientes;
  lista.push({ id: nuevoId("al"), ms: Date.now(), texto: lineas.join("\n"), ...(pregunta ? { movimientoId: mov.id } : {}) });
  if (lista.length > 30) lista.splice(0, lista.length - 30);
}

function textoHoras(h) {
  return h < 48 ? `${h} horas` : `${Math.floor(h / 24)} días`;
}

// ¿La app del celular o el Gmail dejaron de mandar? Un aviso por día, de 8 am a 10 pm.
function revisarSalud(ahora = Date.now()) {
  if (!getAjustes().avisoDetenida || !datos().cuentas.length) return;
  const hora = horaPeruDe(ahora);
  if (hora < 8 || hora >= 22) return;
  const salud = datos().avisosSalud;
  const revisar = (clave, ultimo, horas, texto) => {
    if (!ultimo || !ultimo.ms) return; // nunca se conectó: no hay a quién extrañar
    const sin = ahora - ultimo.ms;
    if (sin < horas * 3600 * 1000) {
      if (salud[clave]) {
        delete salud[clave];
        save();
      }
      return;
    }
    if (salud[clave] && ahora - salud[clave] < 24 * 3600 * 1000) return;
    salud[clave] = ahora;
    encolarAlerta(texto(Math.floor(sin / 3600000)));
    save();
  };
  revisar(
    "app",
    datos().ultimoAviso,
    HORAS_SIN_APP,
    (h) =>
      `⚠️ La app MORA Avisos no me manda nada desde hace ${textoHoras(h)}.\nSi tuviste Yapes o pagos en ese tiempo, ábrela: Xiaomi pudo haberla cerrado. Si dice "Todavía no puede leer", dale el permiso otra vez.`
  );
  revisar(
    "correo",
    datos().ultimoCorreo,
    HORAS_SIN_CORREO,
    (h) =>
      `⚠️ No me llegan correos de tus bancos desde hace ${textoHoras(h)}.\nSi hiciste yapeos o compras en ese tiempo, revisa en Google Apps Script que "MORA CORREOS" siga instalado.`
  );
}

// ---------- Resumen de los consumos que no anotó ----------
/** null, o { texto, movimientos } si toca mandar el resumen ahora. */
function resumenPorMandar(ahora = Date.now()) {
  const a = getAjustes();
  if (!a.reglaAnotar) return null;
  if (horaPeruDe(ahora) !== a.horaResumen) return null;
  const dia = fechaHoraDe(ahora - 3600 * 1000).fecha; // el día laboral que se cierra
  if (datos().resumenes.some((r) => r.dia === dia)) return null;
  const pendientes = datos().movimientos.filter((m) => m.porConfirmar && m.paraCliente && !m.gastoId && !m.resumido && m.fecha <= dia);
  if (!pendientes.length) return null;
  const lineas = pendientes.map((m, i) => {
    const c = getCuenta(m.cuentaId);
    return `${i + 1}. ${fmtSoles(m.monto)} en ${m.descripcion || "?"} (${c ? c.nombre : "?"}, ${ddmmDe(m.ms)} ${m.hora})${m.ambiguo ? " ⚠️ anotaste dos montos parecidos ese día" : ""}`;
  });
  return {
    dia,
    movimientos: pendientes.map((m) => m.id),
    texto: [
      "🍽️ Consumos con tarjeta que no anotaste: los tomé como pedidos de clientes (no son gasto tuyo).",
      ...lineas,
      "",
      "Si alguno era gasto tuyo, responde citando este mensaje con su número (ej: 2, o 1 3). Si era todo de clientes, no respondas.",
    ].join("\n"),
  };
}

function resumenMandado(mensajeId, resumen) {
  datos().resumenes.push({ dia: resumen.dia, mensajeId: mensajeId || null, movimientos: resumen.movimientos, ms: Date.now() });
  if (datos().resumenes.length > 60) datos().resumenes.splice(0, datos().resumenes.length - 60);
  for (const id of resumen.movimientos) {
    const m = getMovimiento(id);
    if (m) m.resumido = true;
  }
  save();
}

/**
 * Respuesta al resumen: los números de los que sí eran gasto suyo ("2",
 * "1 3", "1, 3", "todos"). Citando; sin citar solo si hay un resumen de las
 * últimas 12 horas sin responder y el bot no tiene otra pregunta abierta.
 */
function responderResumen(texto, citadoId, { permitirSuelto = false } = {}) {
  const n = normalizar(texto).trim();
  const todos = /^(todos|todas|todo)$/.test(n);
  if (!todos && !/^\d{1,2}([\s,y]+\d{1,2})*$/.test(n)) return null;
  const lista = datos().resumenes;
  let r = citadoId ? lista.find((x) => x.mensajeId && x.mensajeId === citadoId) : null;
  if (!r) {
    if (citadoId || !permitirSuelto) return null;
    const ultimo = lista[lista.length - 1];
    if (!ultimo || ultimo.respondido || Date.now() - ultimo.ms > 12 * 3600 * 1000) return null;
    r = ultimo;
  }
  const numeros = todos ? r.movimientos.map((_, i) => i + 1) : [...new Set(n.split(/[\s,y]+/).filter(Boolean).map(Number))];
  const hechos = [];
  const malos = [];
  for (const k of numeros) {
    const id = r.movimientos[k - 1];
    const mov = id ? getMovimiento(id) : null;
    if (!mov) {
      malos.push(k);
      continue;
    }
    marcarGastoPropio(mov.id);
    delete mov.porConfirmar;
    hechos.push(`• ${fmtSoles(mov.monto)} en ${mov.descripcion}`);
  }
  r.respondido = true;
  save();
  if (!hechos.length) return { texto: `No encontré ${malos.length === 1 ? "ese número" : "esos números"} en el resumen (van del 1 al ${r.movimientos.length}).` };
  return { texto: ["✅ Anoté como gasto tuyo:", ...hechos, ...(malos.length ? [`(No encontré: ${malos.join(", ")})`] : [])].join("\n") };
}

// ---------- El cuadre ----------
function textoCuadre(saldos) {
  const lineas = saldos.map((x) => (x.tipo === "credito" ? `• ${x.nombre}: debes ${fmtSoles(x.saldo)}` : `• ${x.nombre}: ${fmtSoles(x.saldo)}`));
  const n = datos().porRevisar.length;
  return [
    "🏦 Cuadre de tus cuentas",
    ...lineas,
    ...(n ? [`🔎 Tienes ${n} aviso${n === 1 ? "" : "s"} por revisar en Mis cuentas.`] : []),
    "",
    "¿Cuadra con tus apps? Responde citando este mensaje:",
    "• ok → si todo cuadra",
    "• interbank 150 → si una cuenta tiene otro saldo (puedes poner varias: bcp 1280, sip debito 6)",
  ].join("\n");
}

/** null, o { texto, saldos } si toca mandar el cuadre ahora. */
function cuadrePorMandar(ahora = Date.now()) {
  const cuentas = datos().cuentas;
  if (!cuentas.length) return null;
  if (!datos().cuadreForzado) {
    const dias = getAjustes().cuadreCadaDias;
    if (!dias) return null;
    const hora = horaPeruDe(ahora);
    if (hora < HORA_CUADRE || hora >= 23) return null;
    const ultimo = datos().cuadres[datos().cuadres.length - 1];
    if (ultimo && ahora - ultimo.ms < dias * 24 * 3600 * 1000 - 3 * 3600 * 1000) return null;
  }
  const saldos = cuentas.map((c) => ({ cuentaId: c.id, nombre: c.nombre, tipo: c.tipo, saldo: saldoDe(c) }));
  return { texto: textoCuadre(saldos), saldos };
}

function cuadreMandado(mensajeId, saldos) {
  datos().cuadres.push({ id: nuevoId("cdr"), ms: Date.now(), mensajeId: mensajeId || null, saldos, estado: "pendiente", ajustes: [] });
  if (datos().cuadres.length > MAX_CUADRES) datos().cuadres.splice(0, datos().cuadres.length - MAX_CUADRES);
  datos().cuadreForzado = false;
  save();
}

function pedirCuadre() {
  if (!datos().cuentas.length) throw new Error("Primero agrega tus cuentas.");
  datos().cuadreForzado = true;
  save();
}

function aNumero(crudo) {
  let t = String(crudo || "").replace(/[.,]$/, "");
  if (/,\d{1,2}$/.test(t) && !/\.\d{1,2}$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  else t = t.replace(/,/g, "");
  const n = Number(t);
  return Number.isFinite(n) ? r2(n) : null;
}

function limpiarNombre(t) {
  return normalizar(t).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

// "interbank", "sip debito", "yape" (palabra de BCP / YAPE)…
function cuentaParaCuadre(nombre) {
  const n = limpiarNombre(nombre);
  if (!n) return null;
  const cuentas = datos().cuentas;
  let candidatas = cuentas.filter((c) => limpiarNombre(c.nombre) === n);
  if (!candidatas.length) {
    candidatas = cuentas.filter((c) => {
      const nom = limpiarNombre(c.nombre);
      return nom.split(" ").includes(n) || nom.includes(n) || n.includes(nom) || (c.palabras || []).includes(n);
    });
  }
  if (candidatas.length > 1) {
    const filtradas = candidatas.filter((c) => (/credito/.test(n) ? c.tipo === "credito" : /debito/.test(n) ? c.tipo !== "credito" : true));
    if (filtradas.length) candidatas = filtradas;
  }
  return candidatas.length === 1 ? candidatas[0] : null;
}

const OK_CUADRE = /^(ok|okey|okay|oki|cuadra|todo cuadra|todo ok|todo bien|si cuadra|si|correcto|esta bien|bien)[.! ]*$/;

/**
 * Respuesta al cuadre. Citando el mensaje del cuadre: "ok" o "interbank 150,
 * bcp 1280". Sin citar solo vale "ok", y solo si hay un cuadre esperando
 * respuesta de las últimas 12 horas. Devuelve null si el mensaje no es para
 * el cuadre (sigue su camino: caja, preguntas…), o { texto } para responder.
 */
function responderCuadre(texto, citadoId) {
  const cuadres = datos().cuadres;
  const n = normalizar(texto).trim();
  let c = citadoId ? cuadres.find((x) => x.mensajeId && x.mensajeId === citadoId) : null;
  if (!c) {
    const ultimo = cuadres[cuadres.length - 1];
    if (!ultimo || ultimo.estado !== "pendiente" || Date.now() - ultimo.ms > 12 * 3600 * 1000) return null;
    if (!OK_CUADRE.test(n)) return null;
    c = ultimo;
  }
  if (OK_CUADRE.test(n)) {
    if (c.estado === "pendiente") c.estado = "ok";
    c.respuestaMs = Date.now();
    save();
    return { texto: c.estado === "ok" ? `✅ Anotado: el cuadre del ${ddmmDe(c.ms)} cuadró.` : "✅ Listo." };
  }
  const hechos = [];
  const noEntendi = [];
  for (const parte of n.split(/[,;\n]|\sy\s/).map((x) => x.trim()).filter(Boolean)) {
    const m = parte.match(/^(.+?)\s*(?:s\/\.?|:|=)?\s*(-?\d[\d.,]*)$/);
    const cuenta = m ? cuentaParaCuadre(m[1]) : null;
    const real = m ? aNumero(m[2]) : null;
    if (!cuenta || real === null) {
      noEntendi.push(parte);
      continue;
    }
    const antes = saldoDe(cuenta);
    ajustarSaldo(cuenta.id, real);
    const diferencia = r2(real - antes);
    c.ajustes.push({ cuentaId: cuenta.id, nombre: cuenta.nombre, antes, real, diferencia, ms: Date.now() });
    const signo = diferencia >= 0 ? "+" : "−";
    hechos.push(`• ${cuenta.nombre}: ${fmtSoles(antes)} → ${fmtSoles(real)} (${signo}${fmtSoles(Math.abs(diferencia))})`);
  }
  const ayuda = noEntendi.length ? `No reconocí: ${noEntendi.join(", ")}. Usa el nombre de la cuenta (por ejemplo: sip debito 6).` : null;
  if (!hechos.length) {
    return { texto: ["No entendí. Responde citando el cuadre:", "• ok → si todo cuadra", "• interbank 150 → el saldo real de una cuenta", ...(ayuda ? [ayuda] : [])].join("\n") };
  }
  c.estado = "ajustado";
  c.respuestaMs = Date.now();
  save();
  return { texto: ["⚖️ Ajusté:", ...hechos, ...(ayuda ? [ayuda] : []), "Si la diferencia es grande, revisa en Mis cuentas → Movimientos qué aviso faltó."].join("\n") };
}

// ---------- Respaldo en Excel ----------
function nombreCuenta(id) {
  const c = getCuenta(id);
  return c ? c.nombre : "(cuenta borrada)";
}

async function armarExcel() {
  const ExcelJS = require("exceljs");
  const libro = new ExcelJS.Workbook();
  libro.creator = "MORA";
  const negrita = (hoja) => {
    hoja.getRow(1).font = { bold: true };
    hoja.views = [{ state: "frozen", ySplit: 1 }];
  };

  const movs = libro.addWorksheet("Movimientos");
  movs.columns = [
    { header: "Fecha", key: "fecha", width: 12 },
    { header: "Hora", key: "hora", width: 9 },
    { header: "Cuenta", key: "cuenta", width: 18 },
    { header: "Tipo", key: "tipo", width: 10 },
    { header: "Monto (S/)", key: "monto", width: 13, style: { numFmt: "#,##0.00" } },
    { header: "Descripción", key: "descripcion", width: 40 },
    { header: "De dónde vino", key: "origen", width: 18 },
  ];
  for (const m of [...datos().movimientos].sort((a, b) => a.ms - b.ms)) {
    movs.addRow({
      fecha: m.fecha,
      hora: m.hora,
      cuenta: nombreCuenta(m.cuentaId),
      tipo: m.tipo === "entrada" ? "Entró" : m.tipo === "salida" ? "Salió" : "Ajuste",
      monto: m.tipo === "salida" ? -m.monto : m.monto,
      descripcion:
        (m.descripcion || "") + (m.transferencia ? " (entre mis cuentas)" : "") + (m.gastoId ? " (gasto en caja)" : "") + (m.paraCliente ? " (pedido de cliente)" : ""),
      origen: m.origen === "aviso" ? (m.app === "Correo" ? "Correo" : `Celular: ${m.app || "?"}`) : m.origen === "ajuste" ? "Ajuste" : "A mano",
    });
  }
  negrita(movs);

  const saldos = libro.addWorksheet("Saldos");
  saldos.columns = [
    { header: "Cuenta", key: "cuenta", width: 20 },
    { header: "Tipo", key: "tipo", width: 26 },
    { header: "Saldo / deuda (S/)", key: "saldo", width: 18, style: { numFmt: "#,##0.00" } },
  ];
  for (const c of datos().cuentas) {
    saldos.addRow({ cuenta: c.nombre, tipo: c.tipo === "credito" ? "Tarjeta de crédito (debes)" : c.tipo === "billetera" ? "Billetera" : "Débito", saldo: saldoDe(c) });
  }
  saldos.addRow({});
  saldos.addRow({ cuenta: "Al", tipo: new Date().toLocaleString("es-PE", { timeZone: "America/Lima" }) });
  negrita(saldos);

  const cuadres = libro.addWorksheet("Cuadres");
  cuadres.columns = [
    { header: "Fecha", key: "fecha", width: 12 },
    { header: "Resultado", key: "estado", width: 16 },
    { header: "Ajustes", key: "ajustes", width: 70 },
  ];
  for (const c of datos().cuadres) {
    cuadres.addRow({
      fecha: ddmmDe(c.ms) + "/" + aPeru(new Date(c.ms)).getFullYear(),
      estado: c.estado === "ok" ? "Cuadró" : c.estado === "ajustado" ? "Ajustado" : "Sin respuesta",
      ajustes: c.ajustes.map((x) => `${x.nombre}: ${fmtSoles(x.antes)} → ${fmtSoles(x.real)}`).join(" · "),
    });
  }
  negrita(cuadres);
  return Buffer.from(await libro.xlsx.writeBuffer());
}

// El 1 de cada mes (desde las 9 am) se manda el respaldo. La primera vez
// solo se anota el mes, para no mandarlo apenas se prende esto.
function respaldoPorMandar(ahora = Date.now()) {
  if (!datos().cuentas.length) return null;
  const d = aPeru(new Date(ahora));
  const clave = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  if (!datos().ultimoRespaldoMes) {
    datos().ultimoRespaldoMes = clave;
    save();
    return null;
  }
  if (datos().ultimoRespaldoMes === clave || d.getHours() < 9) return null;
  const anterior = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  return { clave, archivo: `${anterior.getFullYear()}-${String(anterior.getMonth() + 1).padStart(2, "0")}` };
}

function respaldoMandado(clave) {
  datos().ultimoRespaldoMes = clave;
  save();
}

// ---------- Para la pantalla y el cierre ----------
// Un gasto que se borró de la caja (desde Movimientos o con "borra" en
// WhatsApp): el movimiento de la cuenta queda (la plata sí salió), pero ya
// no apunta a ese gasto.
function soltarGastosBorrados() {
  const conGasto = datos().movimientos.filter((m) => m.gastoId);
  if (!conGasto.length) return;
  const enCaja = new Set(caja().getMovimientos().map((g) => g.id));
  let cambio = false;
  for (const m of conGasto) {
    if (enCaja.has(m.gastoId)) continue;
    delete m.gastoId;
    delete m.gastoAuto;
    cambio = true;
  }
  if (cambio) save();
}

// Todos los movimientos (estado() manda solo los últimos 300): para buscar.
function todosLosMovimientos() {
  return datos().movimientos;
}

function estado() {
  releerPorRevisar();
  soltarGastosBorrados();
  const cuentas = datos().cuentas.map((c) => ({ ...c, saldo: saldoDe(c) }));
  return {
    cuentas,
    totalCuentas: r2(cuentas.filter((c) => c.tipo !== "credito").reduce((s, c) => s + c.saldo, 0)),
    totalDeuda: r2(cuentas.filter((c) => c.tipo === "credito").reduce((s, c) => s + c.saldo, 0)),
    // "antes": es de antes del saldo inicial de su cuenta (ya está
    // contado en ese saldo), así que no lo mueve.
    movimientos: datos()
      .movimientos.slice(-300)
      .reverse()
      .map((m) => {
        const c = getCuenta(m.cuentaId);
        return c && m.ms < c.desdeMs ? { ...m, antes: true } : m;
      }),
    porRevisar: datos().porRevisar.slice().reverse(),
    nombrePropio: datos().nombrePropio,
    ultimoAviso: datos().ultimoAviso,
    ultimoCorreo: datos().ultimoCorreo,
    ajustes: getAjustes(),
    localesCliente: datos().localesCliente,
    cuadres: datos().cuadres.slice(-20).reverse(),
    remitentes: {
      banco: REMITENTES_BANCO.map(([dominio, nombre]) => ({ dominio, nombre })),
      extra: datos().remitentesExtra,
      vistos: Object.entries(datos().remitentesVistos)
        .map(([dominio, v]) => ({ dominio, ...v }))
        .sort((x, y) => y.ms - x.ms),
    },
  };
}

function setNombrePropio(nombre) {
  datos().nombrePropio = String(nombre || "").trim();
  save();
  return datos().nombrePropio;
}

// Para el cierre de las 3 am. "" si no tiene cuentas.
function textoSaldos() {
  const cuentas = datos().cuentas;
  if (!cuentas.length) return "";
  const fmt = (n) => "S/ " + Number(n).toLocaleString("es-PE", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const partes = cuentas.map((c) => (c.tipo === "credito" ? `💳 ${c.nombre}: debes ${fmt(saldoDe(c))}` : `${c.nombre} ${fmt(saldoDe(c))}`));
  let texto = `\n\n🏦 Tus cuentas: ${partes.join(" · ")}`;
  const n = datos().porRevisar.length;
  if (n) texto += `\n🔎 ${n} aviso${n === 1 ? "" : "s"} por revisar en la app (Mis cuentas).`;
  return texto;
}

// ---------- La llave de la app del celular ----------
function getToken() {
  if (!datos().token) {
    datos().token = crypto.randomBytes(18).toString("base64url");
    save();
  }
  return datos().token;
}

function cambiarToken() {
  datos().token = crypto.randomBytes(18).toString("base64url");
  save();
  return datos().token;
}

function tokenValido(token) {
  const propio = datos().token;
  if (!propio || !token) return false;
  const a = Buffer.from(String(token));
  const b = Buffer.from(propio);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  restaurarCuenta,
  restaurarMovimiento,
  TIPOS,
  leerAviso,
  leerMonto,
  addCuenta,
  editCuenta,
  removeCuenta,
  ajustarSaldo,
  procesarAviso,
  releerPorRevisar,
  ajustarPorConteo,
  cuentaParaAnotacion,
  getCuenta,
  todosLosMovimientos,
  editMovimiento,
  removeMovimiento,
  addMovimientoManual,
  resolverPorRevisar,
  unirGastoEscrito,
  estado,
  setNombrePropio,
  setRemitentesExtra,
  recortarCorreo,
  getAjustes,
  setAjustes,
  setLocalesCliente,
  marcarParaCliente,
  marcarGastoPropio,
  responderConsumo,
  resumenPorMandar,
  resumenMandado,
  responderResumen,
  alertasPorMandar,
  alertaMandada,
  revisarSalud,
  cuadrePorMandar,
  cuadreMandado,
  pedirCuadre,
  responderCuadre,
  armarExcel,
  respaldoPorMandar,
  respaldoMandado,
  textoSaldos,
  getToken,
  cambiarToken,
  tokenValido,
};
