const crypto = require("crypto");
const { crearAlmacen } = require("./almacenPorUsuario");
const businessDay = require("./businessDay");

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
// "¡Tu pago en Yape Promos fue exitoso!"
const PAGO_EXITOSO = /\btu pago (?:en [^.!]{1,40} )?fue (?:exitoso|realizado)\b/;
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
  if (PALABRAS_ENTRADA.test(n)) tipo = "entrada";
  else if (PALABRAS_SALIDA.test(n) || PAGO_EXITOSO.test(n) || esBilleteraGoogle) tipo = "salida";

  let ignorar = null;
  if (NO_MUEVE.test(normalizar(`${titulo} ${String(texto).slice(0, 200)}`))) ignorar = "no_mueve";
  else if (PUBLICIDAD.test(normalizar(cercaDelMonto(completo)))) ignorar = "publicidad";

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
    tipo === "salida" && !pagoTarjeta && !NO_ES_CONSUMO.test(n) && (esBilleteraGoogle || PALABRAS_CONSUMO.test(n) || Boolean(comercio)) && !contraparte;
  return {
    tipo,
    ignorar,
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
  return c;
}

function removeCuenta(id) {
  datos().cuentas = datos().cuentas.filter((c) => c.id !== id);
  datos().movimientos = datos().movimientos.filter((m) => m.cuentaId !== id);
  save();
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
    agregarMovimiento({ cuentaId: id, tipo: "ajuste", monto: diferencia, descripcion: "Ajuste de saldo", origen: "ajuste" });
  }
  return saldoDe(c);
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
    ...(m.app ? { app: m.app } : {}),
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
  let candidatas = cuentas.filter((c) => (c.palabras || []).some((p) => donde.includes(p)));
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

function huellaDe(aviso) {
  return normalizar(`${aviso.app}|${aviso.titulo}|${aviso.texto}`) + "|" + Math.round((aviso.ms || 0) / 120000);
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

// El mismo movimiento ya avisado por otra app (la del banco, la Billetera
// de Google, el correo).
function buscarDuplicado(cuentaId, tipo, monto, ms, app) {
  return (
    datos().movimientos.find((m) => {
      if (m.cuentaId !== cuentaId || m.tipo !== tipo || Math.abs(m.monto - monto) >= 0.005) return false;
      if (m.origen !== "aviso" || m.app === app) return false;
      const ventana = esCorreo(app) || esCorreo(m.app) ? VENTANA_DUPLICADO_CORREO_MS : VENTANA_DUPLICADO_MS;
      return Math.abs(m.ms - ms) < ventana;
    }) || null
  );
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

  // Consumo con tarjeta (no Yape/Plin a una persona): también es gasto.
  if (leido.tipo === "salida" && leido.esConsumo && cuenta.tipo !== "billetera") {
    anotarGasto(mov, cuenta, `💳 ${descripcion}`);
  }
  save();
  return { resultado: "anotado", movimientoId: mov.id, cuenta: cuenta.nombre };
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
  return true;
}

function addMovimientoManual({ cuentaId, tipo, monto, descripcion, fecha } = {}) {
  const c = getCuenta(cuentaId);
  if (!c) throw new Error("Elige la cuenta.");
  if (!["entrada", "salida"].includes(tipo)) throw new Error("¿Entró o salió?");
  const n = Number(monto);
  if (!Number.isFinite(n) || n <= 0) throw new Error("¿De cuánto fue?");
  return agregarMovimiento({ cuentaId, tipo, monto: n, descripcion, origen: "manual", ...(fecha ? { fecha } : {}) });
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

function estado() {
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
  TIPOS,
  leerAviso,
  leerMonto,
  addCuenta,
  editCuenta,
  removeCuenta,
  ajustarSaldo,
  procesarAviso,
  editMovimiento,
  removeMovimiento,
  addMovimientoManual,
  resolverPorRevisar,
  unirGastoEscrito,
  estado,
  setNombrePropio,
  setRemitentesExtra,
  recortarCorreo,
  textoSaldos,
  getToken,
  cambiarToken,
  tokenValido,
};
