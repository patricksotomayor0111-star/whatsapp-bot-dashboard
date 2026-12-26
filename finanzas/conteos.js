// El conteo: cuánta plata tiene de verdad en cada lado, escrito en un solo
// mensaje del grupo:
//
//   480 efectivo
//   352.13 - 1 yape          ← saldo 352.13, último movimiento 1
//   4 - 1 plin                  (el guion solo separa los dos números)
//   0.67 - 29 sip            ← "sip" solo es la de débito
//   251 - 50 sip credito     ← tarjeta de crédito: lo que debe (no suma)
//   total 836.8
//
// Con eso MORA:
//   - guarda cada línea en Anotaciones, en su cuenta;
//   - revisa que la suma dé el total que escribió;
//   - pone esos saldos en Mis cuentas (BCP/YAPE, Interbank, SIP…) y avisa
//     si el último movimiento no coincide (puede faltar un aviso);
//   - pone cada lado en "Dónde está tu plata";
//   - si el conteo está completo (trae el total, o todas las cuentas), la
//     caja pasa a ser ese total: lo que falte se descuenta, lo que sobre
//     se suma;
//   - dice de quién es la plata (tuyo, de Ana, prestado del banco).
// Todo se puede deshacer (respondiendo "deshacer" o desde el panel).
const crypto = require("crypto");
const { crearAlmacen } = require("./almacenPorUsuario");
const referenceAccounts = require("./referenceAccounts");
const cashbox = require("./cashbox");
const cuentasMovil = require("./cuentasMovil");
const lugaresDinero = require("./lugaresDinero");
const custodias = require("./custodias");
const prestamos = require("./prestamos");
const bitacora = require("./bitacora");
const contexto = require("./contexto");

const MAX_CONTEOS = 400;

const almacen = crearAlmacen("conteos-data.json", function (p) {
  const d = p && typeof p === "object" ? p : {};
  return {
    // Por cuenta: { tipo: "dinero"|"deuda", cuentaMovil: id|"auto"|"ninguna", lugar: id|"auto"|"ninguno" }
    cuentas: d.cuentas && typeof d.cuentas === "object" ? d.cuentas : {},
    recordatorio: d.recordatorio && typeof d.recordatorio === "object" ? d.recordatorio : { activo: true, hora: "23:00" },
    ultimoRecordatorio: typeof d.ultimoRecordatorio === "string" ? d.ultimoRecordatorio : null,
    conteos: Array.isArray(d.conteos) ? d.conteos : [],
  };
});
const datos = almacen.datos;
const save = almacen.guardar;

const COMBINING = new RegExp("[\u0300-\u036f]", "g");
function normalizar(t) {
  return String(t || "").normalize("NFD").replace(COMBINING, "").toLowerCase().replace(/\s+/g, " ").trim();
}
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const PERU = 5 * 3600 * 1000;
function fechaHora(ms = Date.now()) {
  const d = new Date(ms - PERU).toISOString();
  return { fecha: d.slice(0, 10), hora: d.slice(11, 16) };
}
function soles(n) {
  const v = Number(n || 0);
  const dec = Math.round(v * 100) % 100 !== 0 ? 2 : 0;
  return "S/ " + v.toLocaleString("es-PE", { minimumFractionDigits: dec, maximumFractionDigits: 2 });
}
function etiqueta(nombre) {
  const n = String(nombre || "");
  if (n === "yape") return "Yape / BCP";
  if (n === "sip") return "Sip";
  if (n === "sip credito") return "Sip crédito";
  return n.charAt(0).toUpperCase() + n.slice(1);
}

// ---------- Cómo es cada cuenta ----------
function esDeudaPorNombre(nombre) {
  return /\b(credito|tarjeta)\b/.test(normalizar(nombre));
}

function configDe(nombre) {
  const c = datos().cuentas[nombre] || {};
  return {
    tipo: c.tipo === "deuda" || c.tipo === "dinero" ? c.tipo : esDeudaPorNombre(nombre) ? "deuda" : "dinero",
    cuentaMovil: c.cuentaMovil || "auto",
    lugar: c.lugar || "auto",
  };
}

function cuentaMovilDe(nombre) {
  const cfg = configDe(nombre);
  if (cfg.cuentaMovil === "ninguna") return null;
  if (cfg.cuentaMovil !== "auto") return cuentasMovil.getCuenta(cfg.cuentaMovil);
  if (normalizar(nombre) === "efectivo") return null;
  return cuentasMovil.cuentaParaAnotacion(nombre, cfg.tipo === "deuda");
}

// El lugar de "Dónde está tu plata": por nombre ("Yape"), o por palabra
// (el lugar Yape trae la palabra "plin": Plin cae ahí). El efectivo no se
// toca: es lo que queda.
function lugarDe(nombre) {
  const cfg = configDe(nombre);
  if (cfg.lugar === "ninguno") return null;
  const lugares = lugaresDinero.getAll();
  if (cfg.lugar !== "auto") return lugares.find((l) => l.id === cfg.lugar) || null;
  const n = normalizar(nombre);
  if (n === "efectivo") return null;
  const deuda = cfg.tipo === "deuda";
  const calza = (l) => /credito/.test(normalizar(l.label)) === deuda && !l.esEfectivo;
  return (
    lugares.find((l) => calza(l) && normalizar(l.label) === n) ||
    lugares.find((l) => calza(l) && normalizar(l.label).split(/[^a-z0-9]+/).includes(n.split(" ")[0]) && (!deuda || /credito/.test(normalizar(l.label)))) ||
    lugares.find((l) => calza(l) && (l.keywords || []).includes(n)) ||
    null
  );
}

function setConfig(nombre, cambios = {}) {
  const actual = datos().cuentas[nombre] || {};
  if (cambios.tipo !== undefined) actual.tipo = cambios.tipo === "deuda" ? "deuda" : "dinero";
  if (cambios.cuentaMovil !== undefined) actual.cuentaMovil = String(cambios.cuentaMovil || "auto");
  if (cambios.lugar !== undefined) actual.lugar = String(cambios.lugar || "auto");
  datos().cuentas[nombre] = actual;
  save();
  return configDe(nombre);
}

function setRecordatorio({ activo, hora } = {}) {
  const r = datos().recordatorio;
  if (activo !== undefined) r.activo = Boolean(activo);
  if (hora !== undefined && /^\d{2}:\d{2}$/.test(String(hora))) r.hora = String(hora);
  save();
  return { ...r };
}

// ---------- Leer el mensaje ----------
const NUMERO = /\d+(?:[.,]\d+)?/g;

// Un conteo es un mensaje donde TODAS las líneas son cuentas de
// anotaciones (o "total"), cada una con su saldo. Si alguna línea es otra
// cosa (un gasto, una ganancia), no es un conteo: sigue el camino de siempre.
function leerMensaje(texto) {
  const lineas = String(texto || "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lineas.length) return null;
  const lectura = { lineas: [], totalEscrito: null };
  for (const original of lineas) {
    const norm = normalizar(original);
    const numeros = (norm.match(NUMERO) || []).map((n) => Number(n.replace(",", ".")));
    if (!numeros.length) return null;
    if (/^total\b|\btotal$/.test(norm.replace(NUMERO, "").replace(/[^a-z ]/g, " ").trim())) {
      if (lectura.totalEscrito !== null) return null;
      lectura.totalEscrito = numeros[0];
      continue;
    }
    // Solo palabras de la cuenta (y "-", "s/", "debo"): "menos 20 yape" o
    // "20 yape almuerzo" no son un conteo.
    const cuenta = referenceAccounts.matchNombre(norm);
    if (!cuenta) return null;
    const sobra = norm
      .replace(NUMERO, " ")
      .replace(new RegExp(`\\b${cuenta.replace(/\s+/g, "\\s+")}\\b`), " ")
      .replace(/\b(s|soles|debo|debe|saldo|tengo|ultimo|ult)\b/g, " ")
      .replace(/[-–—:/.,|=]/g, " ")
      .trim();
    if (sobra) return null;
    if (numeros.length > 2) return null;
    if (lectura.lineas.some((l) => l.cuenta === cuenta)) return null;
    lectura.lineas.push({ cuenta, saldo: numeros[0], ultimo: numeros.length > 1 ? numeros[1] : null, original });
  }
  if (!lectura.lineas.length) return null;
  return lectura;
}

// ---------- Aplicar ----------
function nuevoId() {
  return "cnt_" + Date.now().toString(36) + crypto.randomBytes(3).toString("hex");
}

function sumaDinero(lineas) {
  return r2(lineas.filter((l) => configDe(l.cuenta).tipo === "dinero").reduce((s, l) => s + l.saldo, 0));
}

// ¿Trae todo? Con el total escrito, o con todas las cuentas de dinero.
function estaCompleto(lectura) {
  if (lectura.totalEscrito !== null) return true;
  const dinero = referenceAccounts.getNombres().filter((n) => configDe(n).tipo === "dinero" && n !== "total");
  return dinero.length > 0 && dinero.every((n) => lectura.lineas.some((l) => l.cuenta === n));
}

function deQuien(total) {
  const personas = custodias.getPersonas().filter((p) => (p.saldo || 0) > 0);
  const debes = prestamos.getTotales().debes || 0;
  const ajenos = personas.reduce((s, p) => s + p.saldo, 0);
  return {
    total: r2(total),
    tuyo: r2(total - ajenos - debes),
    personas: personas.map((p) => ({ nombre: p.label, monto: r2(p.saldo) })),
    prestado: r2(debes),
  };
}

function ultimoConteo(antesDe = Infinity) {
  return datos()
    .conteos.filter((c) => !c.deshecho && c.ms < antesDe)
    .sort((a, b) => b.ms - a.ms)[0];
}

// El último saldo conocido de una cuenta (del último conteo que la trajo).
function ultimoSaldo(cuenta, antesDe = Infinity) {
  const c = datos()
    .conteos.filter((x) => !x.deshecho && x.ms < antesDe && x.lineas.some((l) => l.cuenta === cuenta))
    .sort((a, b) => b.ms - a.ms)[0];
  return c ? c.lineas.find((l) => l.cuenta === cuenta).saldo : null;
}

function aplicar(lectura, { origen = "whatsapp", mensajeId = null, ms = Date.now() } = {}) {
  const id = nuevoId();
  const { fecha, hora } = fechaHora(ms);
  const lineas = lectura.lineas.map((l) => ({ ...l, tipo: configDe(l.cuenta).tipo }));
  const completo = estaCompleto(lectura);
  // Con el total pero sin alguna cuenta: esa cuenta entra con su último
  // saldo. Si no, la caja quedaría solo con lo que escribiste.
  const previos = completo
    ? referenceAccounts
        .getNombres()
        .filter((n) => n !== "total" && configDe(n).tipo === "dinero" && !lineas.some((l) => l.cuenta === n))
        .map((n) => ({ cuenta: n, saldo: ultimoSaldo(n, ms) }))
        .filter((x) => x.saldo !== null && x.saldo !== 0)
    : [];
  const suma = r2(sumaDinero(lineas) + previos.reduce((s, x) => s + x.saldo, 0));
  const conteo = {
    id,
    ms,
    fecha,
    hora,
    origen,
    mensajeId,
    lineas: lineas.map(({ cuenta, saldo, ultimo, tipo }) => ({ cuenta, saldo, ultimo, tipo })),
    totalEscrito: lectura.totalEscrito,
    suma,
    completo,
    previos,
    cambios: [],
    cuentas: [],
    lugares: [],
    caja: null,
  };

  // Cambio desde el último conteo, por cuenta.
  for (const l of conteo.lineas) {
    const previo = ultimoSaldo(l.cuenta, ms);
    if (previo !== null && r2(l.saldo - previo) !== 0) conteo.cambios.push({ cuenta: l.cuenta, diferencia: r2(l.saldo - previo) });
  }

  // Anotaciones: cada línea en su cuenta.
  for (const l of lectura.lineas) {
    referenceAccounts.addEntrada(l.cuenta, l.saldo, l.original, { ultimo: l.ultimo, conteoId: id, fecha, hora });
  }

  // Un conteo de otro día (al volver uno viejo) queda solo en el registro:
  // la caja y tus cuentas de hoy no se tocan con números de ayer.
  const esDeHoy = fecha === fechaHora().fecha;
  if (!esDeHoy) conteo.soloRegistro = true;

  // Mis cuentas.
  const usadas = new Set();
  for (const l of esDeHoy ? conteo.lineas : []) {
    const c = cuentaMovilDe(l.cuenta);
    if (!c || usadas.has(c.id)) continue;
    usadas.add(c.id);
    const r = cuentasMovil.ajustarPorConteo(c.id, l.saldo, l.ultimo);
    if (r) conteo.cuentas.push({ cuenta: l.cuenta, ...r });
  }

  // Dónde está tu plata: se suma lo que cae en cada lugar.
  const porLugar = new Map();
  for (const l of esDeHoy ? conteo.lineas : []) {
    const lugar = lugarDe(l.cuenta);
    if (!lugar) continue;
    const objetivo = l.tipo === "deuda" ? -l.saldo : l.saldo;
    porLugar.set(lugar.id, r2((porLugar.get(lugar.id) || 0) + objetivo));
  }
  for (const [lugarId, objetivo] of porLugar) {
    const r = lugaresDinero.fijarSaldo(lugarId, objetivo, cashbox.getMovimientos());
    if (r) conteo.lugares.push(r);
  }

  // La caja (el total), solo si el conteo está completo.
  if (completo && esDeHoy) {
    // Es parte del conteo: se deshace con él, no por separado.
    const r = contexto.comoParte(() => cashbox.setCaja(suma, "tu conteo"));
    conteo.caja = { antes: r2(r.esperadoAntes), despues: suma, diferencia: r.diferencia, movId: r.movId, cajaInicialAntes: r.cajaInicialAntes, dia: r.dia };
  }

  conteo.deQuien = deQuien(suma);
  datos().conteos.push(conteo);
  if (datos().conteos.length > MAX_CONTEOS) datos().conteos.splice(0, datos().conteos.length - MAX_CONTEOS);
  save();
  bitacora.registrar({
    que: "conteo",
    accion: "creo",
    ref: id,
    resumen: `Conteo: ${conteo.lineas.map((l) => `${etiqueta(l.cuenta)} ${soles(l.saldo)}`).join(" · ")}${completo ? ` = ${soles(suma)}` : ""}`,
    despues: conteo,
  });
  return conteo;
}

// ---------- Deshacer / corregir / borrar ----------
function getConteo(id) {
  return datos().conteos.find((c) => c.id === id) || null;
}

function deshacer(id) {
  const c = getConteo(id);
  if (!c) throw new Error("ese conteo ya no está");
  if (c.deshecho) throw new Error("ese conteo ya estaba deshecho");
  const avisos = [];
  contexto.comoParte(() => {
    if (c.caja) {
      try {
        cashbox.deshacerConteoCaja(c.caja);
      } catch (err) {
        avisos.push(`la caja no se pudo volver atrás: ${err.message}`);
      }
    }
    for (const cu of c.cuentas || []) if (cu.movId) cuentasMovil.removeMovimiento(cu.movId);
  });
  for (const l of [...(c.lugares || [])].reverse()) lugaresDinero.restaurarAjuste(l.lugarId, l.ajusteAntes);
  referenceAccounts.removeConteo(id);
  c.deshecho = true;
  c.deshechoMs = Date.now();
  save();
  bitacora.registrar({ que: "conteo", accion: "deshizo", ref: id, resumen: "Deshiciste un conteo", antes: c });
  return { conteo: c, avisos };
}

// Corregir: se deshace y se vuelve a aplicar con los números nuevos (en
// el mismo momento que el original).
function corregir(id, { lineas, totalEscrito } = {}) {
  const c = getConteo(id);
  if (!c) throw new Error("ese conteo ya no está");
  const lectura = {
    lineas: (lineas || []).map((l) => ({
      cuenta: String(l.cuenta),
      saldo: Number(l.saldo) || 0,
      ultimo: l.ultimo === null || l.ultimo === undefined || l.ultimo === "" ? null : Number(l.ultimo),
      original: `${l.saldo}${l.ultimo !== null && l.ultimo !== undefined && l.ultimo !== "" ? ` - ${l.ultimo}` : ""} ${l.cuenta}`,
    })),
    totalEscrito: totalEscrito === null || totalEscrito === undefined || totalEscrito === "" ? null : Number(totalEscrito),
  };
  if (!lectura.lineas.length) throw new Error("el conteo necesita al menos una cuenta");
  // Un conteo de otro día, o que ya tiene otro después: se corrige solo el
  // registro. Volver a ajustar la caja o tus cuentas con números viejos
  // pisaría lo que pasó después.
  const ultimoVivo = ultimoConteo();
  const vigente = !c.deshecho && c.fecha === fechaHora().fecha && ultimoVivo && ultimoVivo.id === id;
  if (!vigente && !c.deshecho) return corregirSoloRegistro(c, lectura);
  const viejo = JSON.parse(JSON.stringify(c));
  const nuevo = contexto.comoParte(() => {
    if (!c.deshecho) deshacer(id);
    return aplicar(lectura, { origen: "panel", ms: c.ms });
  });
  datos().conteos = datos().conteos.filter((x) => x.id !== id);
  save();
  bitacora.registrar({
    que: "conteo",
    accion: "edito",
    ref: nuevo.id,
    refs: [id],
    resumen: `Corregiste tu conteo: ${nuevo.lineas.map((l) => `${etiqueta(l.cuenta)} ${soles(l.saldo)}`).join(" · ")}${nuevo.completo ? ` = ${soles(nuevo.suma)}` : ""}`,
    deshacer: { tipo: "corregir", viejo, nuevoId: nuevo.id },
  });
  return nuevo;
}

// Volver atrás una corrección: se va el corregido y vuelve el de antes con
// sus números (y la caja y tus cuentas con ellos).
function lecturaDe(c) {
  return {
    lineas: c.lineas.map((l) => ({
      cuenta: l.cuenta,
      saldo: l.saldo,
      ultimo: l.ultimo,
      original: `${l.saldo}${l.ultimo !== null && l.ultimo !== undefined ? ` - ${l.ultimo}` : ""} ${l.cuenta}`,
    })),
    totalEscrito: c.totalEscrito,
  };
}

function deshacerCorreccion({ viejo, nuevoId }) {
  const nuevo = getConteo(nuevoId);
  if (!nuevo) throw new Error("ese conteo ya no está");
  if (getConteo(viejo.id)) throw new Error("el conteo de antes ya está");
  const copiaNuevo = JSON.parse(JSON.stringify(nuevo));
  const vuelto = contexto.comoParte(() => {
    if (!nuevo.deshecho) deshacer(nuevoId);
    datos().conteos = datos().conteos.filter((x) => x.id !== nuevoId);
    if (viejo.deshecho) {
      datos().conteos.push(JSON.parse(JSON.stringify(viejo)));
      return getConteo(viejo.id);
    }
    return aplicar(lecturaDe(viejo), { origen: viejo.origen, mensajeId: viejo.mensajeId, ms: viejo.ms });
  });
  save();
  bitacora.registrar({
    que: "conteo",
    accion: "edito",
    ref: vuelto.id,
    refs: [nuevoId],
    resumen: "Tu conteo volvió a como estaba",
    deshacer: { tipo: "corregir", viejo: copiaNuevo, nuevoId: vuelto.id },
  });
  return vuelto;
}

function corregirSoloRegistro(c, lectura) {
  const antes = JSON.parse(JSON.stringify(c));
  c.lineas = lectura.lineas.map((l) => ({ cuenta: l.cuenta, saldo: l.saldo, ultimo: l.ultimo, tipo: configDe(l.cuenta).tipo }));
  c.totalEscrito = lectura.totalEscrito;
  c.previos = c.completo
    ? referenceAccounts
        .getNombres()
        .filter((n) => n !== "total" && configDe(n).tipo === "dinero" && !c.lineas.some((l) => l.cuenta === n))
        .map((n) => ({ cuenta: n, saldo: ultimoSaldo(n, c.ms) }))
        .filter((x) => x.saldo !== null && x.saldo !== 0)
    : [];
  c.suma = r2(sumaDinero(c.lineas) + c.previos.reduce((s, x) => s + x.saldo, 0));
  c.cambios = [];
  for (const l of c.lineas) {
    const previo = ultimoSaldo(l.cuenta, c.ms);
    if (previo !== null && r2(l.saldo - previo) !== 0) c.cambios.push({ cuenta: l.cuenta, diferencia: r2(l.saldo - previo) });
  }
  c.soloRegistro = true;
  referenceAccounts.removeConteo(c.id);
  for (const l of lectura.lineas) {
    referenceAccounts.addEntrada(l.cuenta, l.saldo, l.original, { ultimo: l.ultimo, conteoId: c.id, fecha: c.fecha, hora: c.hora });
  }
  save();
  bitacora.registrar({
    que: "conteo",
    accion: "edito",
    ref: c.id,
    resumen: `Corregiste el conteo del ${c.fecha} ${c.hora} (solo el registro)`,
    antes,
    despues: c,
    deshacer: { antes },
  });
  return c;
}

// El deshacer de "corregir solo el registro": el registro y sus
// anotaciones vuelven a como estaban.
function restaurarRegistro(antes) {
  const c = getConteo(antes && antes.id);
  if (!c) throw new Error("ese conteo ya no está");
  if (c.deshecho) throw new Error("ese conteo ya está deshecho");
  const previo = JSON.parse(JSON.stringify(c));
  Object.keys(c).forEach((k) => delete c[k]);
  Object.assign(c, JSON.parse(JSON.stringify(antes)));
  referenceAccounts.removeConteo(c.id);
  for (const l of c.lineas) {
    referenceAccounts.addEntrada(l.cuenta, l.saldo, `${l.saldo}${l.ultimo !== null && l.ultimo !== undefined ? ` - ${l.ultimo}` : ""} ${l.cuenta}`, {
      ultimo: l.ultimo,
      conteoId: c.id,
      fecha: c.fecha,
      hora: c.hora,
    });
  }
  save();
  bitacora.registrar({
    que: "conteo",
    accion: "edito",
    ref: c.id,
    resumen: `El conteo del ${c.fecha} ${c.hora} volvió a como estaba`,
    deshacer: { antes: previo },
  });
  return c;
}

function borrar(id) {
  const c = getConteo(id);
  if (!c) return false;
  const copia = JSON.parse(JSON.stringify(c));
  contexto.comoParte(() => {
    if (!c.deshecho) deshacer(id);
  });
  datos().conteos = datos().conteos.filter((x) => x.id !== id);
  save();
  bitacora.registrar({
    que: "conteo",
    accion: "borro",
    ref: id,
    resumen: `Borraste el conteo del ${c.fecha} ${c.hora}`,
    deshacer: { conteo: copia },
  });
  return true;
}

// Deshacer un borrado: vuelve a la lista, y si estaba aplicado, se aplica.
function restaurarBorrado(copia) {
  if (!copia || !copia.id) throw new Error("no sé qué conteo devolver");
  if (getConteo(copia.id)) throw new Error("ese conteo ya está");
  if (copia.deshecho) {
    datos().conteos.push(JSON.parse(JSON.stringify(copia)));
    save();
    bitacora.registrar({ que: "conteo", accion: "deshizo", ref: copia.id, resumen: "Volvió a la lista un conteo deshecho" });
    return getConteo(copia.id);
  }
  return aplicar(lecturaDe(copia), { origen: copia.origen, mensajeId: copia.mensajeId, ms: copia.ms });
}

// Un conteo deshecho se puede volver a aplicar tal cual (ahora).
function rehacer(id) {
  const c = getConteo(id);
  if (!c) throw new Error("ese conteo ya no está");
  if (!c.deshecho) throw new Error("ese conteo sigue aplicado");
  const lectura = {
    lineas: c.lineas.map((l) => ({
      cuenta: l.cuenta,
      saldo: l.saldo,
      ultimo: l.ultimo,
      original: `${l.saldo}${l.ultimo !== null && l.ultimo !== undefined ? ` - ${l.ultimo}` : ""} ${l.cuenta}`,
    })),
    totalEscrito: c.totalEscrito,
  };
  const nuevo = aplicar(lectura, { origen: c.origen, mensajeId: c.mensajeId });
  datos().conteos = datos().conteos.filter((x) => x.id !== id);
  save();
  return nuevo;
}

// Desde el panel ("+ Nuevo conteo").
function crearDesdePanel({ lineas, totalEscrito } = {}) {
  const lectura = {
    lineas: (lineas || [])
      .filter((l) => l && l.cuenta && l.saldo !== "" && l.saldo !== null && l.saldo !== undefined)
      .map((l) => ({
        cuenta: String(l.cuenta),
        saldo: Number(l.saldo) || 0,
        ultimo: l.ultimo === null || l.ultimo === undefined || l.ultimo === "" ? null : Number(l.ultimo),
        original: `${l.saldo} ${l.cuenta}`,
      })),
    totalEscrito: totalEscrito === null || totalEscrito === undefined || totalEscrito === "" ? null : Number(totalEscrito),
  };
  if (!lectura.lineas.length) throw new Error("Pon al menos un saldo.");
  return aplicar(lectura, { origen: "panel" });
}

// ---------- Lo que se responde por WhatsApp ----------
function respuesta(c) {
  if (c.soloRegistro) {
    return "✏️ Corregí el registro de ese conteo. Como no es el último de hoy, no moví tu caja ni tus cuentas.";
  }
  const dinero = c.lineas.filter((l) => l.tipo === "dinero");
  const deudas = c.lineas.filter((l) => l.tipo === "deuda");
  const partes = ["🧮 *Conteo anotado*"];
  partes.push(dinero.map((l) => `• ${etiqueta(l.cuenta)}: ${soles(l.saldo)}`).join("\n"));
  if (c.completo) {
    let linea = `= *${soles(c.suma)}*`;
    if (c.totalEscrito !== null && Math.abs(c.totalEscrito - c.suma) >= 0.01) {
      linea += `\n🤔 Escribiste total ${soles(c.totalEscrito)}, pero la suma da ${soles(c.suma)}. Usé la suma; si está mal, corrige la línea que no va.`;
    } else if (c.totalEscrito !== null) {
      linea += " ✓ (cuadra con tu total)";
    }
    partes.push(linea);
  }
  for (const x of c.previos || []) partes.push(`ℹ️ No pusiste ${etiqueta(x.cuenta)}: usé tu último saldo (${soles(x.saldo)}).`);
  for (const d of deudas) partes.push(`💳 ${etiqueta(d.cuenta)}: debes ${soles(d.saldo)}`);
  if (c.caja) {
    partes.push(
      c.caja.diferencia === 0
        ? `💰 Tu caja cuadra: ${soles(c.caja.despues)}.`
        : `💰 Ajusté tu caja: ${soles(c.caja.antes)} → ${soles(c.caja.despues)} (${c.caja.diferencia > 0 ? "sobraban" : "faltaban"} ${soles(Math.abs(c.caja.diferencia))}).`
    );
  }
  const cuentas = (c.cuentas || []).filter((x) => x.antes !== x.despues);
  if (cuentas.length) partes.push("🏦 Mis cuentas: " + cuentas.map((x) => `${x.nombre} ${soles(x.antes)} → ${soles(x.despues)}`).join(" · "));
  for (const x of (c.cuentas || []).filter((x) => x.coincide === false)) {
    partes.push(
      `⚠️ ${x.nombre}: anotaste último movimiento ${soles(c.lineas.find((l) => l.cuenta === x.cuenta)?.ultimo)}, pero el último que tengo es ${soles(x.ultimoMora.monto)}${x.ultimoMora.descripcion ? ` (${x.ultimoMora.descripcion})` : ""}. Puede que se haya perdido un aviso.`
    );
  }
  if (c.cambios && c.cambios.length) {
    partes.push("📊 Desde tu último conteo: " + c.cambios.map((x) => `${etiqueta(x.cuenta)} ${x.diferencia > 0 ? "+" : "−"}${soles(Math.abs(x.diferencia))}`).join(" · "));
  }
  if (c.completo && c.deQuien && (c.deQuien.personas.length || c.deQuien.prestado)) {
    const q = c.deQuien;
    const trozos = [`tuyo ${soles(q.tuyo)}`, ...q.personas.map((p) => `de ${p.nombre} ${soles(p.monto)}`)];
    if (q.prestado) trozos.push(`prestado del banco ${soles(q.prestado)}`);
    partes.push("👤 De quién es: " + trozos.join(" · "));
  }
  partes.push("Si algo no es así, responde *deshacer* a este mensaje.");
  return partes.join("\n");
}

// "conteo" en el grupo: las cuentas listas para llenar, con lo último.
function plantilla() {
  const nombres = referenceAccounts.getNombres().filter((n) => n !== "total");
  const lineas = nombres.map((n) => {
    const previo = ultimoSaldo(n);
    return `${previo !== null ? previo : 0}${n === "efectivo" ? "" : " - 0"} ${n}`;
  });
  return ["📋 Copia, cambia los números y mándalo:", "", ...lineas, "total 0"].join("\n");
}

// ---------- Recordatorio ----------
function recordatorioPorMandar(ahora = Date.now()) {
  const r = datos().recordatorio;
  if (!r.activo) return null;
  const { fecha, hora } = fechaHora(ahora);
  if (hora < r.hora) return null;
  if (datos().ultimoRecordatorio === fecha) return null;
  if (datos().conteos.some((c) => !c.deshecho && c.fecha === fecha)) return null;
  // Solo a quien manda conteos: si no mandó ninguno en 2 semanas, no se le insiste.
  if (!datos().conteos.some((c) => !c.deshecho && ahora - c.ms < 14 * 86400000)) return null;
  return { fecha, texto: "🧮 Hoy todavía no me mandaste tu conteo. Escribe *conteo* y te paso la plantilla." };
}

function recordatorioMandado(fecha) {
  datos().ultimoRecordatorio = fecha;
  save();
}

// ---------- Para el panel ----------
function estado() {
  const nombres = referenceAccounts.getNombres().filter((n) => n !== "total");
  const entradas = referenceAccounts.getEntradas().map((e, index) => ({ ...e, index }));
  const vivos = datos().conteos.filter((c) => !c.deshecho).sort((a, b) => a.ms - b.ms);
  const cuentas = nombres.map((n) => {
    const cfg = configDe(n);
    const historia = vivos
      .filter((c) => c.lineas.some((l) => l.cuenta === n))
      .map((c) => ({ fecha: c.fecha, hora: c.hora, saldo: c.lineas.find((l) => l.cuenta === n).saldo }));
    const ultimo = historia[historia.length - 1] || null;
    const anterior = historia[historia.length - 2] || null;
    const cm = cuentaMovilDe(n);
    const lugar = lugarDe(n);
    return {
      nombre: n,
      etiqueta: etiqueta(n),
      ...cfg,
      cuentaMovilNombre: cm ? cm.nombre : null,
      cuentaMovilId: cm ? cm.id : null,
      lugarNombre: lugar ? lugar.label : null,
      lugarId: lugar ? lugar.id : null,
      saldo: ultimo ? ultimo.saldo : null,
      fecha: ultimo ? ultimo.fecha : null,
      cambio: ultimo && anterior ? r2(ultimo.saldo - anterior.saldo) : null,
      historia: historia.slice(-60),
      // De la más nueva a la más vieja (una corregida vuelve a su fecha).
      anotaciones: entradas
        .filter((e) => e.cuenta === n)
        .sort((a, b) => `${b.fecha} ${b.hora}`.localeCompare(`${a.fecha} ${a.hora}`) || b.index - a.index),
    };
  });
  const total = r2(cuentas.filter((c) => c.tipo === "dinero" && c.saldo !== null).reduce((s, c) => s + c.saldo, 0));
  const ultimoC = vivos[vivos.length - 1] || null;
  return {
    cuentas,
    total,
    deQuien: deQuien(total),
    ultimo: ultimoC,
    esperadoAhora: r2(cashbox.getToday().esperado || 0),
    // Los deshechos también, para poder rehacerlos o borrarlos.
    conteos: datos()
      .conteos.slice()
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 60),
    recordatorio: { ...datos().recordatorio },
    opciones: {
      cuentasMovil: (cuentasMovil.estado().cuentas || []).filter((c) => !c.recompensasDe).map((c) => ({ id: c.id, nombre: c.nombre, tipo: c.tipo })),
      lugares: lugaresDinero.getAll().filter((l) => !l.esEfectivo).map((l) => ({ id: l.id, nombre: l.label })),
    },
    sueltas: entradas.filter((e) => !nombres.includes(e.cuenta)).reverse(),
  };
}

module.exports = {
  leerMensaje,
  aplicar,
  deshacer,
  corregir,
  borrar,
  crearDesdePanel,
  rehacer,
  restaurarRegistro,
  deshacerCorreccion,
  restaurarBorrado,
  respuesta,
  plantilla,
  recordatorioPorMandar,
  recordatorioMandado,
  estado,
  setConfig,
  setRecordatorio,
  getConteo,
  etiqueta,
};
