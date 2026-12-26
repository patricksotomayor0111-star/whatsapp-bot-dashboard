const bitacora = require("./bitacora");
const contexto = require("./contexto");
const almacenes = require("./almacenPorUsuario");

// Cómo se llama cada lista de ajustes, para el historial.
const NOMBRES_LISTA = {
  "reminders-data.json": "Pendientes",
  "tasks-data.json": "Tareas",
  "locales-data.json": "Locales",
  "budget-categories-data.json": "Categorías del presupuesto",
  "scheduled-expenses-data.json": "Gastos programados",
  "finance-goals-data.json": "Metas y ahorro",
  "production-goals-data.json": "Metas de producción",
  "product-prices-data.json": "Precios",
  "fuentes-ingreso-data.json": "De dónde vienen tus ganancias",
  "query-intents-data.json": "Consultas",
  "dias-libres-data.json": "Días libres",
  "combustible-data.json": "Gasolina",
  "lugares-dinero-data.json": "Dónde está tu plata (los lugares)",
  "reference-accounts-data.json": "Las cuentas de Anotaciones",
  "conteos-data.json": "Los ajustes del conteo",
};
const TOPE_FOTO = 400 * 1024; // una lista más grande no se guarda entera
const FOTOS_GUARDADAS = 60; // las más viejas dejan de poder deshacerse

// Deshacer desde el Historial de cambios (y desde el "Guardado · Deshacer"
// del panel).
//
// Cada línea del historial dice qué se tocó (que + accion + ref). Acá está,
// para cada tipo, cómo volver atrás. Lo que se hizo de una vez (un pedido
// del panel, un mensaje de WhatsApp) forma un grupo y se deshace junto:
// un faltante y el gasto que dejó en la caja, por ejemplo.
//
// Se cargan al usarse para no armar un círculo de require (la caja y los
// demás módulos usan la bitácora).
const m = {
  get caja() {
    return require("./cashbox");
  },
  get faltantes() {
    return require("./shortfalls");
  },
  get custodias() {
    return require("./custodias");
  },
  get deudas() {
    return require("./debts");
  },
  get prestamos() {
    return require("./prestamos");
  },
  get conteos() {
    return require("./conteos");
  },
  get cuentas() {
    return require("./cuentasMovil");
  },
};

// "Ya estaba así": no es un error, el cambio ya no está (se borró a mano,
// o se deshizo junto con otro del mismo grupo).
class YaEstaba extends Error {}

function elegir(obj, campos) {
  const out = {};
  for (const k of campos) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

// Lo de antes de una edición: el objeto entero si se guardó, o lo que dice
// la línea del historial (los campos que cambiaron).
function antesDeEdicion(e) {
  if (e.deshacer && e.deshacer.antes) return e.deshacer.antes;
  const out = {};
  for (const c of e.cambios || []) out[c.campo] = c.antes === null ? null : c.antes;
  return out;
}

function buscarClaveCustodia(movId) {
  for (const p of m.custodias.getPersonas()) {
    if ((m.custodias.getMovimientos(p.clave) || []).some((x) => x.id === movId)) return p.clave;
  }
  return null;
}

function buscarClaveDeuda(movId) {
  for (const p of m.deudas.getDeudas()) {
    const k = p.key || p.persona || p.clave;
    if (k && (m.deudas.getMovimientos(k) || []).some((x) => x.id === movId)) return k;
  }
  return null;
}

const NO_SE_PUEDE = {
  "dia:cerro": "Cerrar el día no se deshace. Si algo quedó mal, corrige el movimiento.",
  "dia:recerro": "Cerrar el día no se deshace. Si algo quedó mal, corrige el movimiento.",
  "caja:deshizo": "Esto ya era un deshacer de la caja. Si hace falta, cuenta la caja de nuevo.",
};

const ACCIONES = {
  // ---------- Listas de ajustes (vuelven enteras) ----------
  "ajuste:edito": (e) => {
    const d = e.deshacer;
    if (!d || !d.archivo || typeof d.antes !== "string") throw new Error("esto ya es muy viejo para deshacerse");
    const actual = almacenes.contenidoActual(d.archivo);
    almacenes.restaurarArchivo(d.archivo, d.antes);
    contexto.soltarFoto(d.archivo);
    bitacora.registrar({
      que: "ajuste",
      accion: "edito",
      ref: d.archivo,
      resumen: `${NOMBRES_LISTA[d.archivo] || "Ajustes"}: volvió a como estaba`,
      deshacer: { archivo: d.archivo, antes: actual },
    });
    recortarFotos();
  },
  // ---------- Movimientos de la caja ----------
  "movimiento:creo": (e) => {
    if (!m.caja.removeMovimientoPorId(e.ref)) throw new YaEstaba("ese movimiento ya no estaba");
    m.faltantes.removePorMovimiento(e.ref);
  },
  "movimiento:edito": (e) => {
    const antes = antesDeEdicion(e);
    const cambios = elegir(antes, ["tipo", "monto", "descripcion", "fecha", "hora"]);
    // Las clasificaciones: si antes no tenía, se le quitan.
    for (const k of ["categoriaId", "fuenteId", "localId", "lugarId"]) {
      const cambio = (e.cambios || []).some((c) => c.campo === k);
      if (cambio || (e.deshacer && e.deshacer.antes)) cambios[k] = antes[k] || null;
    }
    const mov = m.caja.editMovimientoPorId(e.ref, cambios);
    if (!mov) throw new Error("ese movimiento ya no está");
    m.faltantes.editPorMovimiento(e.ref, elegir(cambios, ["monto", "descripcion", "fecha", "hora"]));
  },
  "movimiento:borro": (e) => {
    const mov = (e.deshacer && e.deshacer.mov) || (e.antes ? { ...e.antes, id: e.ref } : null);
    if (!mov) throw new Error("no quedó guardado cómo era");
    try {
      m.caja.restaurarMovimiento(mov);
    } catch (err) {
      if (/ya está/.test(err.message)) throw new YaEstaba(err.message);
      throw err;
    }
  },
  "caja:conto": (e) => {
    const d = e.deshacer;
    if (!d) throw new Error("este conteo de caja es de antes de poder deshacerse");
    const conteo = (m.conteos.estado().conteos || []).find((c) => !c.deshecho && c.caja && c.caja.movId === d.movId);
    if (conteo) return m.conteos.deshacer(conteo.id);
    m.caja.deshacerConteoCaja(d);
  },

  // ---------- Conteos ----------
  "conteo:creo": (e) => {
    const c = m.conteos.getConteo(e.ref);
    if (!c || c.deshecho) throw new YaEstaba("ese conteo ya estaba deshecho");
    m.conteos.deshacer(e.ref);
  },
  "conteo:deshizo": (e) => {
    const c = m.conteos.getConteo(e.ref);
    if (!c) throw new Error("ese conteo ya no está");
    if (!c.deshecho) throw new YaEstaba("ese conteo ya estaba aplicado");
    m.conteos.rehacer(e.ref);
  },
  "conteo:edito": (e) => {
    const d = e.deshacer;
    if (!d) throw new Error("esta corrección es de antes de poder deshacerse");
    if (d.tipo === "corregir") return m.conteos.deshacerCorreccion(d);
    m.conteos.restaurarRegistro(d.antes);
  },
  "conteo:borro": (e) => {
    const d = e.deshacer;
    if (!d || !d.conteo) throw new Error("no quedó guardado cómo era");
    try {
      m.conteos.restaurarBorrado(d.conteo);
    } catch (err) {
      if (/ya está/.test(err.message)) throw new YaEstaba(err.message);
      throw err;
    }
  },

  // ---------- Custodia ----------
  "custodia:creo": (e) => {
    const d = e.deshacer;
    if (!d) throw new Error("esto es de antes de poder deshacerse: bórralo en Custodia");
    if (!m.custodias.removeMovimientoPorId(d.clave, d.movId)) throw new YaEstaba("ese movimiento ya no estaba");
  },
  "custodia:movio": (e) => {
    const d = e.deshacer;
    if (!d) throw new Error("esto es de antes de poder deshacerse: muévelo en Custodia");
    if (!m.custodias.moverMovimiento(d.a, d.movId, d.de)) throw new Error("ese movimiento ya no está donde lo pusiste");
  },
  "custodia:edito": (e) => {
    const clave = (e.deshacer && e.deshacer.clave) || buscarClaveCustodia(e.ref);
    if (!clave) throw new Error("ese movimiento ya no está");
    const r = m.custodias.editMovimientoPorId(clave, e.ref, elegir(antesDeEdicion(e), ["tipo", "monto", "descripcion", "fecha", "hora"]));
    if (!r) throw new Error("ese movimiento ya no está");
  },
  "custodia:borro": (e) => {
    const d = e.deshacer;
    if (!d || !d.mov) throw new Error("no quedó guardado de quién era: anótalo de nuevo en Custodia");
    try {
      m.custodias.restaurarMovimiento(d.clave, d.mov, d.label);
    } catch (err) {
      if (/ya está/.test(err.message)) throw new YaEstaba(err.message);
      throw err;
    }
  },

  // ---------- Me deben ----------
  "deuda:creo": (e) => {
    const d = e.deshacer;
    if (!d) throw new Error("esto es de antes de poder deshacerse: bórralo en Me deben");
    if (!m.deudas.removeMovimientoPorId(d.k, d.movId)) throw new YaEstaba("ese movimiento ya no estaba");
  },
  "deuda:pago": (e) => ACCIONES["deuda:creo"](e),
  "deuda:edito": (e) => {
    const k = (e.deshacer && e.deshacer.k) || buscarClaveDeuda(e.ref);
    if (!k) throw new Error("ese movimiento ya no está");
    const r = m.deudas.editMovimientoPorId(k, e.ref, elegir(antesDeEdicion(e), ["tipo", "monto", "descripcion", "fecha", "hora"]));
    if (!r) throw new Error("ese movimiento ya no está");
  },
  "deuda:borro": (e) => {
    const d = e.deshacer;
    if (!d || !d.mov) throw new Error("no quedó guardado de quién era: anótalo de nuevo en Me deben");
    try {
      m.deudas.restaurarMovimiento(d.k, d.mov, d.label);
    } catch (err) {
      if (/ya está/.test(err.message)) throw new YaEstaba(err.message);
      throw err;
    }
  },

  // ---------- Faltantes ----------
  "faltante:creo": (e) => {
    const id = (e.deshacer && e.deshacer.id) || e.ref;
    if (!id) throw new Error("esto es de antes de poder deshacerse: bórralo en Faltantes");
    const mov = m.faltantes.removeMovimientoPorId(id);
    if (!mov) throw new YaEstaba("ese faltante ya no estaba");
    if (mov.movimientoId) m.caja.removeMovimientoPorId(mov.movimientoId);
  },
  "faltante:edito": (e) => {
    const cambios = elegir(antesDeEdicion(e), ["monto", "descripcion", "fecha", "hora"]);
    const mov = m.faltantes.editMovimientoPorId(e.ref, cambios);
    if (!mov) throw new Error("ese faltante ya no está");
    if (mov.movimientoId) m.caja.editMovimientoPorId(mov.movimientoId, cambios);
  },
  "faltante:borro": (e) => {
    const mov = (e.deshacer && e.deshacer.mov) || (e.antes ? { ...e.antes, id: e.ref } : null);
    if (!mov) throw new Error("no quedó guardado cómo era");
    try {
      m.faltantes.restaurarMovimiento(mov);
    } catch (err) {
      if (/ya está/.test(err.message)) throw new YaEstaba(err.message);
      throw err;
    }
  },

  // ---------- Lo que debo ----------
  "prestamo:creo": (e) => {
    const d = e.deshacer;
    if (!d) throw new Error("esto es de antes de poder deshacerse: bórralo en Lo que debo");
    const p = m.prestamos.getAll().find((x) => x.id === d.id);
    if (!p) throw new YaEstaba("ese préstamo ya no estaba");
    if (d.suma) {
      m.prestamos.editPrestamo(d.id, { recibido: p.recibido - d.suma, aDevolver: p.aDevolver - d.suma });
    } else {
      m.prestamos.removePrestamo(d.id);
    }
  },
  "prestamo:edito": (e) => {
    const d = e.deshacer;
    if (!d || !d.antes) throw new Error("esta corrección es de antes de poder deshacerse");
    const r = m.prestamos.editPrestamo(
      d.antes.id || e.ref,
      elegir(d.antes, ["label", "recibido", "aDevolver", "fecha", "nota", "activo", "recordatorioId", "cuota", "diaDelMes"])
    );
    if (!r) throw new Error("ese préstamo ya no está");
  },
  "prestamo:borro": (e) => {
    const d = e.deshacer;
    if (!d) throw new Error("esto es de antes de poder deshacerse");
    try {
      if (d.prestamo) m.prestamos.restaurarPrestamo(d.prestamo);
      else if (d.pago) m.prestamos.restaurarPago(d.id, d.pago);
      else throw new Error("no quedó guardado cómo era");
    } catch (err) {
      if (/ya está/.test(err.message)) throw new YaEstaba(err.message);
      throw err;
    }
  },
  "prestamo:pago": (e) => {
    const d = e.deshacer;
    if (!d) throw new Error("esto es de antes de poder deshacerse: borra el pago en Lo que debo");
    if (!m.prestamos.quitarPago(d.id, d.pagoId)) throw new YaEstaba("ese pago ya no estaba");
  },

  // ---------- Mis cuentas ----------
  "cuenta:creo": (e) => {
    const d = e.deshacer || {};
    if (d.cuentaNueva) {
      if (!m.cuentas.getCuenta(d.cuentaNueva)) throw new YaEstaba("esa cuenta ya no estaba");
      return m.cuentas.removeCuenta(d.cuentaNueva);
    }
    if (!m.cuentas.removeMovimiento(d.movId || e.ref)) throw new YaEstaba("ese movimiento ya no estaba");
  },
  "cuenta:edito": (e) => {
    const d = e.deshacer;
    if (!d) throw new Error("esto es de antes de poder deshacerse");
    if (d.cuenta) return m.cuentas.restaurarCuenta(d.cuenta);
    m.cuentas.editMovimiento(e.ref, elegir(d.antes, ["monto", "descripcion", "tipo", "fecha", "cuentaId"]));
  },
  "cuenta:borro": (e) => {
    const d = e.deshacer;
    if (!d) throw new Error("no quedó guardado cómo era");
    try {
      if (d.cuenta) m.cuentas.restaurarCuenta(d.cuenta, d.movimientos || []);
      else m.cuentas.restaurarMovimiento(d.mov);
    } catch (err) {
      if (/ya está/.test(err.message)) throw new YaEstaba(err.message);
      throw err;
    }
  },
};

function clave(e) {
  return `${e.que}:${e.accion}`;
}

// ¿Se puede deshacer? Para mostrar (o no) el botón.
function puedeDeshacer(e) {
  if (!e) return { si: false, porque: "no está" };
  if (e.deshecha) return { si: false, porque: "ya se deshizo" };
  if (NO_SE_PUEDE[clave(e)]) return { si: false, porque: NO_SE_PUEDE[clave(e)] };
  if (!ACCIONES[clave(e)]) return { si: false, porque: "esto no se puede deshacer desde acá" };
  return { si: true };
}

// Si después hubo otro cambio en lo mismo, primero va ese: deshacer una
// corrección vieja pisaría la nueva.
function cambioPosterior(e, ignorar) {
  if (!/edito/.test(e.accion)) return null;
  const refs = [e.ref, ...(e.refs || [])].filter(Boolean);
  return (
    bitacora.despuesDe(e.id).find(
      (x) =>
        !x.deshecha &&
        !x.interna &&
        !ignorar.has(x.id) &&
        (refs.includes(x.ref) || (x.refs || []).some((r) => refs.includes(r)))
    ) || null
  );
}

// Deshace estas líneas (de la más nueva a la más vieja). Devuelve cuántas
// se deshicieron y lo que no se pudo.
function deshacerEntradas(ids) {
  const entradas = ids
    .map((id) => bitacora.getEntrada(id))
    .filter(Boolean)
    .sort((a, b) => bitacora.posicion(b.id) - bitacora.posicion(a.id));
  if (!entradas.length) throw new Error("ese cambio ya no está en el historial");
  const enEste = new Set(entradas.map((e) => e.id));
  let hechos = 0;
  const avisos = [];
  const nuevos = [];
  for (const e of entradas) {
    const p = puedeDeshacer(e);
    if (!p.si) {
      if (entradas.length === 1) throw new Error(p.porque);
      continue;
    }
    const posterior = cambioPosterior(e, enEste);
    if (posterior) {
      const msg = `después hubo otro cambio en esto (${posterior.resumen || posterior.que}): deshaz primero ese`;
      if (entradas.length === 1) throw new Error(msg);
      avisos.push(msg);
      continue;
    }
    const antes = contexto.cambiosDelPedido().length;
    try {
      ACCIONES[clave(e)](e);
      hechos += 1;
    } catch (err) {
      if (!(err instanceof YaEstaba)) {
        if (entradas.length === 1) throw err;
        avisos.push(`${e.resumen || e.que}: ${err.message}`);
        continue;
      }
    }
    const por = contexto.cambiosDelPedido().slice(antes);
    nuevos.push(...por);
    bitacora.marcarDeshecha(e.id, por);
    // Si esto era el deshacer de otra cosa, esa otra vuelve a estar viva.
    for (const x of bitacora.getEntradas()) {
      if (x.deshecha && (x.deshecha.por || []).includes(e.id)) bitacora.quitarMarcaDeshecha(x.id);
    }
  }
  if (!hechos && !nuevos.length && avisos.length) throw new Error(avisos[0]);
  return { hechos, avisos, nuevos };
}

// Desde el Historial: la línea y todo lo que se hizo junto con ella.
function grupoDe(e) {
  const delGrupo = e.grupo ? bitacora.delGrupo(e.grupo) : [e];
  return delGrupo.filter((x) => !x.interna && !x.deshecha);
}

function deshacerGrupo(id) {
  const e = bitacora.getEntrada(id);
  if (!e) throw new Error("ese cambio ya no está en el historial");
  if (e.deshecha) throw new Error("eso ya se deshizo");
  const grupo = grupoDe(e);
  if (!grupo.length) throw new Error("eso ya se deshizo");
  return deshacerEntradas(grupo.map((x) => x.id));
}

// Para pintar el historial: si tiene botón y cuántas cosas van juntas.
function conEstado(e) {
  const objetivo = e.interna && e.grupo ? grupoDe(e)[0] || e : e;
  const p = puedeDeshacer(objetivo);
  const grupo = !e.deshecha && p.si ? grupoDe(e) : [];
  return {
    ...e,
    deshacer: undefined,
    puedeDeshacer: Boolean(p.si && grupo.length),
    porqueNo: p.si ? null : p.porque,
    juntos: grupo.length,
  };
}

// Al terminar un pedido del panel: las listas de ajustes que cambió
// quedan anotadas, con su foto de antes para poder deshacerlas.
function anotarAjustesDelPedido() {
  const fotos = contexto.fotosDelPedido();
  let alguna = false;
  for (const [archivo, antes] of Object.entries(fotos)) {
    if (typeof antes !== "string") continue;
    contexto.soltarFoto(archivo);
    const actual = almacenes.contenidoActual(archivo);
    if (actual === null || actual === antes) continue;
    bitacora.registrar({
      que: "ajuste",
      accion: "edito",
      ref: archivo,
      resumen: `Cambiaste ${NOMBRES_LISTA[archivo] || "tus ajustes"}`,
      deshacer: antes.length <= TOPE_FOTO ? { archivo, antes } : undefined,
    });
    alguna = true;
  }
  if (alguna) recortarFotos();
}

// Las fotos pesan: solo las últimas se guardan.
function recortarFotos() {
  const conFoto = bitacora.getEntradas({ que: "ajuste" }).filter((e) => e.deshacer && e.deshacer.antes);
  for (const e of conFoto.slice(FOTOS_GUARDADAS)) bitacora.quitarDeshacer(e.id);
}

module.exports = { puedeDeshacer, deshacerEntradas, deshacerGrupo, conEstado, anotarAjustesDelPedido, YaEstaba, NOMBRES_LISTA };
