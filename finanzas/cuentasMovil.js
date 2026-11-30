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
  const m = String(texto || "").match(/(?:S\/\.?|PEN|soles?\s)\s*([\d][\d.,]*)/i);
  if (!m) return null;
  let crudo = m[1].replace(/[.,]$/, "");
  // "1,234.50" -> 1234.50 ; "1.234,50" -> 1234.50 ; "80,20" -> 80.20
  if (/,\d{1,2}$/.test(crudo) && !/\.\d{1,2}$/.test(crudo)) crudo = crudo.replace(/\./g, "").replace(",", ".");
  else crudo = crudo.replace(/,/g, "");
  const n = Number(crudo);
  return Number.isFinite(n) && n > 0 ? r2(n) : null;
}

// Los últimos 4 de la tarjeta: "****1855", "XXXXXXXXXXXX5921", "•••• 1855", "terminada en 1855".
function leerUltimos4(texto) {
  const m = String(texto || "").match(/(?:[*•xX·]{2,}\s*|terminad[ao]\s+en\s+|\.{3}\s*)(\d{4})\b/);
  return m ? m[1] : null;
}

// ---------- Leer un aviso ----------
// Devuelve { tipo: "entrada"|"salida"|null, monto, contraparte, comercio,
// ultimos4, esConsumo, credito, debito } o null si no trae plata.
const PALABRAS_ENTRADA = /\b(te envio|te ha plineado|te plineo|te pago|te yapeo|te transfirio|te deposito|recibiste|te abono|abono a tu|deposito en tu)\b/;
const PALABRAS_SALIDA =
  /\b(yapeaste|plineaste|pagaste|enviaste|transferiste|realizaste|has realizado|consumo|compra|cargo|retiro|retiraste|debito automatico|pago de servicio)\b/;
const PALABRAS_CONSUMO = /\b(consumo|compra|transaccion|cargo|pago en|establecimiento)\b/;

function leerAviso({ app = "", titulo = "", texto = "" } = {}) {
  const completo = `${titulo} ${texto}`;
  const monto = leerMonto(completo);
  if (!monto) return null;
  const n = normalizar(completo);
  const appN = normalizar(app);
  const esBilleteraGoogle = /billetera|wallet|google pay/.test(appN);

  let tipo = null;
  if (PALABRAS_ENTRADA.test(n)) tipo = "entrada";
  else if (PALABRAS_SALIDA.test(n) || esBilleteraGoogle) tipo = "salida";

  // Quién le mandó: "Yape! Norma Elizabeth Fuentes Vasquez te envió un pago
  // por S/ 5" -> "Norma Elizabeth Fuentes Vasquez".
  let contraparte = null;
  // (Sin \b al final: después de "ó" no hay "límite de palabra" en JS.)
  const mEntrada = String(texto).match(/^(?:yape!?\s*)?(.+?)\s+te\s+(?:envi[oó]|ha\s+plineado|pline[oó]|pag[oó]|yape[oó]|transfiri[oó]|deposit[oó])(?![a-z])/i);
  if (mEntrada) contraparte = mEntrada[1].trim();
  const mA = String(texto).match(/\b(?:a|para)\s+([A-ZÁÉÍÓÚÑ][^\d,.]{2,60}?)(?:\s+por\b|\s+S\/|[.,]|$)/);
  if (!contraparte && tipo === "salida" && mA && !/tarjeta|cuenta/i.test(mA[1])) contraparte = mA[1].trim();

  // Dónde: "en RESTAURANTE EL PARADERO", "Establecimiento: UPSJB", o en la
  // Billetera de Google el título es el comercio.
  let comercio = null;
  const mEn = String(completo).match(/\ben\s+([A-Z0-9*][A-Z0-9*&.\- ]{2,60})/);
  const mEst = String(completo).match(/establecimiento:?\s*([^\n]+?)(?:\s{2,}|\n|monto|$)/i);
  if (mEst) comercio = mEst[1].trim();
  else if (mEn) comercio = mEn[1].split(/\.\s|\.$/)[0].trim();
  else if (esBilleteraGoogle && titulo && !leerMonto(titulo)) comercio = String(titulo).trim();

  const esConsumo = tipo === "salida" && (esBilleteraGoogle || PALABRAS_CONSUMO.test(n) || Boolean(comercio)) && !contraparte;
  return {
    tipo,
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
  const donde = normalizar(`${aviso.app} ${aviso.titulo}`);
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
  // "Lansf Patrick Sotomayor Lozano" vs "Lansf P. Sotomayor": 2 palabras iguales alcanzan.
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

// ---------- Procesar los avisos que manda el celular ----------
// aviso: { app, titulo, texto, ms }. Devuelve qué se hizo con él.
function procesarAviso(aviso) {
  const ms = Number(aviso.ms) || Date.now();
  const a = { app: String(aviso.app || ""), titulo: String(aviso.titulo || ""), texto: String(aviso.texto || ""), ms };
  const huella = huellaDe(a);
  if (datos().huellas.includes(huella)) return { resultado: "repetido" };
  datos().huellas.push(huella);
  if (datos().huellas.length > MAX_HUELLAS) datos().huellas.splice(0, datos().huellas.length - MAX_HUELLAS);
  datos().ultimoAviso = { ms: Date.now(), app: a.app };

  const leido = leerAviso(a);
  if (!leido) {
    save();
    return { resultado: "sin_monto" };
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
    });
    return { resultado: "por_revisar" };
  }

  // El mismo pago avisado por otra app (la del banco y la Billetera de
  // Google): ya está.
  const duplicado = datos().movimientos.find(
    (m) => m.cuentaId === cuenta.id && m.tipo === leido.tipo && Math.abs(m.monto - leido.monto) < 0.005 && Math.abs(m.ms - ms) < VENTANA_DUPLICADO_MS && m.app !== a.app && m.origen === "aviso"
  );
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
    // mismo monto en otra cuenta, recién). Si no aparece, se pregunta de
    // dónde salió (o a dónde fue).
    const opuesto = leido.tipo === "entrada" ? "salida" : "entrada";
    const pareja = datos().movimientos.find(
      (m) => m.id !== mov.id && m.cuentaId !== cuenta.id && m.tipo === opuesto && Math.abs(m.monto - mov.monto) < 0.005 && Math.abs(m.ms - ms) < VENTANA_TRANSFERENCIA_MS && (m.transferencia === "pendiente" || !m.gastoId)
    );
    if (pareja) {
      const t = nuevoId("trf");
      mov.transferencia = t;
      pareja.transferencia = t;
      datos().porRevisar = datos().porRevisar.filter((r) => r.movimientoId !== pareja.id);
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
    if (recordar && item.app) {
      const p = normalizar(item.app);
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
  textoSaldos,
  getToken,
  cambiarToken,
  tokenValido,
};
