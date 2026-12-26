const { crearAlmacen } = require("./almacenPorUsuario");
const businessDay = require("./businessDay");
const bitacora = require("./bitacora");

// Plata de OTRA persona que uno guarda: cuánto dejó, cuánto gastó de eso
// y cuánto queda en tu poder. No es tuya, así que no entra a la caja.
//
// Antes esto existía para una sola persona ("Ana") escrita a mano en el
// código, así que cualquier cliente de la app veía una pestaña con el
// nombre de una desconocida. Ahora cada cuenta arma su propia lista.
//
// El bot solo reconoce a las personas dadas de alta acá: si aceptara
// cualquier palabra antes de "guardo", una línea como "50 plata guardo"
// crearía una persona llamada "plata".
const almacen = crearAlmacen("custodias-data.json", function (parsed) {
  try {
    return { personas: parsed.personas && typeof parsed.personas === "object" ? parsed.personas : {} };
  } catch (err) {
    return { personas: {} };
  }
});
const datos = almacen.datos;
const save = almacen.guardar;

const COMBINING_MARKS = new RegExp("[̀-ͯ]", "g");
function normalizar(texto) {
  return String(texto || "")
    .normalize("NFD")
    .replace(COMBINING_MARKS, "")
    .toLowerCase()
    .trim();
}

// Cada movimiento lleva su propio identificador. Antes se editaban por
// posicion en la lista, y si la lista cambiaba entre que la abrias y que
// tocabas guardar (otra pestana, el bot anotando algo) terminabas
// corrigiendo el movimiento equivocado.
let contadorMovCustodia = 0;
function nuevoIdMov() {
  contadorMovCustodia += 1;
  return "cus_" + Date.now() + "_" + contadorMovCustodia;
}

// A los movimientos viejos se les pone id la primera vez que se los lee.
function asegurarIds(p) {
  let cambio = false;
  (p.movimientos || []).forEach((m) => {
    if (!m.id) {
      m.id = nuevoIdMov();
      cambio = true;
    }
  });
  return cambio;
}

function claveDe(nombre) {
  return normalizar(nombre).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

// Los totales se calculan sumando el historial; no se guardan aparte.
// Antes habia un contador propio y termino desincronizado: un conteo de
// caja lo ponia en cero pero del historial solo borraba los movimientos
// de ESE dia, y los de los otros dias quedaban sumando. Resultado: el
// saldo de arriba no cuadraba con la lista de abajo y no habia forma de
// reconciliarlos. Sumando siempre el historial, el numero que se muestra
// es exactamente lo que da sumar lo que se ve.
function getPersonas() {
  return Object.entries(datos().personas).map(([clave, p]) => {
    const guardado = sumarPor(p.movimientos, "guardo");
    const gastado = sumarPor(p.movimientos, "gasto");
    return {
      clave,
      label: p.label,
      guardado: +guardado.toFixed(2),
      gastado: +gastado.toFixed(2),
      saldo: +(guardado - gastado).toFixed(2),
      movimientos: (p.movimientos || []).length,
    };
  });
}

function addPersona(nombre) {
  const label = String(nombre || "").trim();
  if (!label) throw new Error("Ponle un nombre a la persona.");
  const clave = claveDe(label);
  if (!clave) throw new Error("Ese nombre no sirve como identificador.");
  if (datos().personas[clave]) throw new Error("Ya tienes a alguien con ese nombre.");
  datos().personas[clave] = { label, movimientos: [] };
  save();
  return { clave, label };
}

function editPersona(clave, nombre) {
  const p = datos().personas[clave];
  if (!p) return null;
  const label = String(nombre || "").trim();
  if (label) p.label = label;
  save();
  return p;
}

// Se borra a la persona con todo su historial: es su plata, no queda nada
// que reconciliar del lado de la caja.
function removePersona(clave) {
  delete datos().personas[clave];
  save();
}

// A qué persona se refiere un texto ("30 mama guardo" -> mama). Devuelve
// la clave o null. Se busca por palabra completa para que un nombre corto
// no matchee por casualidad dentro de otra palabra.
function personaEnTexto(texto) {
  const palabras = normalizar(texto).split(/[^a-z0-9]+/).filter(Boolean);
  for (const [clave, p] of Object.entries(datos().personas)) {
    const partes = normalizar(p.label).split(/[^a-z0-9]+/).filter(Boolean);
    if (partes.length && partes.every((parte) => palabras.includes(parte))) return clave;
  }
  return null;
}

function registrar(clave, tipo, monto, descripcion) {
  const p = datos().personas[clave];
  if (!p) return null;
  const ahora = businessDay.peruAhora();
  const mov = {
    id: nuevoIdMov(),
    fecha: businessDay.businessDayLabel(),
    hora: businessDay.horaLabel(ahora),
    tipo,
    monto,
    descripcion: descripcion || "",
  };
  p.movimientos.push(mov);
  save();
  bitacora.registrar({
    que: "custodia",
    accion: "creo",
    ref: clave,
    refs: [mov.id],
    deshacer: { clave, movId: mov.id },
    resumen: tipo === "guardo"
      ? p.label + " te dejó S/ " + monto + (descripcion ? " · " + descripcion : "")
      : "Gastaste S/ " + monto + " de la plata de " + p.label + (descripcion ? " · " + descripcion : ""),
  });
  return p;
}

function getMovimientos(clave) {
  const p = datos().personas[clave];
  if (!p) return [];
  if (asegurarIds(p)) save();
  return p.movimientos;
}

// Por identidad, no por posicion.
function indicePorId(p, id) {
  asegurarIds(p);
  return (p.movimientos || []).findIndex((m) => m.id === id);
}

function editMovimientoPorId(clave, id, cambios) {
  const p = datos().personas[clave];
  if (!p) return null;
  const i = indicePorId(p, id);
  return i === -1 ? null : editMovimiento(clave, i, cambios);
}

function removeMovimientoPorId(clave, id) {
  const p = datos().personas[clave];
  if (!p) return false;
  const i = indicePorId(p, id);
  return i === -1 ? false : removeMovimiento(clave, i);
}

// Pasar un movimiento de una persona a otra: si anotaste que guardabas
// plata de alguien y era de otro, no hay que borrar y volver a anotar.
function moverMovimiento(claveOrigen, id, claveDestino) {
  const origen = datos().personas[claveOrigen];
  const destino = datos().personas[claveDestino];
  if (!origen || !destino) return null;
  if (claveOrigen === claveDestino) return null;
  const i = indicePorId(origen, id);
  if (i === -1) return null;
  const mov = origen.movimientos[i];
  origen.movimientos.splice(i, 1);
  destino.movimientos.push(mov);
  save();
  bitacora.registrar({
    que: "custodia",
    accion: "movio",
    ref: mov.id,
    deshacer: { de: claveOrigen, a: claveDestino, movId: mov.id },
    resumen: "Pasaste S/ " + mov.monto + " de " + origen.label + " a " + destino.label,
  });
  return { movimiento: mov, de: origen.label, a: destino.label };
}

function editMovimiento(clave, indice, cambios) {
  const p = datos().personas[clave];
  if (!p || !p.movimientos[indice]) return null;
  const mov = p.movimientos[indice];
  const copiaAntes = { ...mov };

  if (cambios.tipo !== undefined) mov.tipo = cambios.tipo === "guardo" ? "guardo" : "gasto";
  if (cambios.monto !== undefined) mov.monto = Number(cambios.monto) || 0;
  if (cambios.descripcion !== undefined) mov.descripcion = cambios.descripcion;
  if (cambios.fecha !== undefined) mov.fecha = cambios.fecha;
  if (cambios.hora !== undefined) mov.hora = cambios.hora;

  save();
  bitacora.registrar({
    que: "custodia",
    accion: "edito",
    ref: mov.id,
    resumen: "Corregiste un movimiento de la plata de " + p.label,
    antes: copiaAntes,
    despues: mov,
    deshacer: { clave, antes: copiaAntes },
  });
  return mov;
}

function removeMovimiento(clave, indice) {
  const p = datos().personas[clave];
  if (!p || !p.movimientos[indice]) return false;
  const mov = p.movimientos[indice];
  p.movimientos.splice(indice, 1);
  save();
  bitacora.registrar({
    que: "custodia",
    accion: "borro",
    ref: mov.id,
    resumen: "Borraste un movimiento de la plata de " + p.label + " · S/ " + mov.monto,
    antes: mov,
    deshacer: { clave, mov, label: p.label },
  });
  return true;
}

// El deshacer de un borrado: vuelve tal cual (mismo id). Si la persona
// ya no está, se vuelve a crear con su nombre.
function restaurarMovimiento(clave, mov, label) {
  if (!mov || !mov.id) throw new Error("no sé qué movimiento devolver");
  if (!datos().personas[clave]) {
    if (!label) throw new Error("esa persona ya no está en Custodia");
    datos().personas[clave] = { label, movimientos: [] };
  }
  const p = datos().personas[clave];
  if ((p.movimientos || []).some((m) => m.id === mov.id)) throw new Error("ese movimiento ya está");
  p.movimientos.push(JSON.parse(JSON.stringify(mov)));
  save();
  bitacora.registrar({
    que: "custodia",
    accion: "creo",
    ref: clave,
    refs: [mov.id],
    resumen: "Volvió un movimiento de la plata de " + p.label + " · S/ " + mov.monto,
    deshacer: { clave, movId: mov.id },
  });
  return mov;
}

// Trae lo que estaba guardado como "Ana" en la caja (cuando esto era de
// una sola persona fija) a la lista nueva, para no perder ese historial.
// Solo corre si esa cuenta tiene algo de Ana y todavía no tiene personas.
function sumarPor(movimientos, tipo) {
  return (movimientos || []).filter((m) => m.tipo === tipo).reduce((s, m) => s + (m.monto || 0), 0);
}

function migrarDesdeAna({ guardado, gastado, movimientos }) {
  if (Object.keys(datos().personas).length > 0) return false;
  if (!guardado && !gastado && (!movimientos || movimientos.length === 0)) return false;
  const movs = (movimientos || []).map((m) => ({
    fecha: m.fecha,
    hora: m.hora,
    tipo: m.tipo === "ana_guardo" || m.tipo === "guardo" ? "guardo" : "gasto",
    monto: m.monto,
    descripcion: m.descripcion || "",
  }));

  // Solo se copia el historial. Los totales viejos de la caja NO se traen:
  // venian desincronizados del historial por el reset del conteo de caja,
  // y ahora el saldo sale de sumar los movimientos.
  datos().personas.ana = { label: "Ana", movimientos: movs };
  save();
  return true;
}

module.exports = {
  restaurarMovimiento,
  getPersonas,
  addPersona,
  editPersona,
  removePersona,
  personaEnTexto,
  registrar,
  getMovimientos,
  editMovimiento,
  removeMovimiento,
  editMovimientoPorId,
  removeMovimientoPorId,
  moverMovimiento,
  migrarDesdeAna,
};
