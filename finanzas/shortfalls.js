const { crearAlmacen } = require("./almacenPorUsuario");
const bitacora = require("./bitacora");



const almacen = crearAlmacen("shortfalls-data.json", function (parsed) {
  try {
    return { total: parsed.total || 0, movimientos: parsed.movimientos || [] };
  } catch (err) {
    return { total: 0, movimientos: [] };
  }
});
const datos = almacen.datos;
const save = almacen.guardar;


function peruAhora() {
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utcMs - 5 * 3600000);
}

// Identificador propio de cada faltante, para editarlo por identidad y no
// por su posicion en la lista. "movimientoId" es otra cosa: es el gasto
// que este faltante dejo en la caja.
let contadorFaltante = 0;
function nuevoIdFaltante() {
  contadorFaltante += 1;
  return "fal_" + Date.now() + "_" + contadorFaltante;
}

// A los faltantes viejos se les pone id la primera vez que se los lee.
function asegurarIds() {
  let cambio = false;
  (datos().movimientos || []).forEach((m) => {
    if (!m.id) {
      m.id = nuevoIdFaltante();
      cambio = true;
    }
  });
  return cambio;
}

function fechaLabel(d) {
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const dia = String(d.getDate()).padStart(2, "0");
  return `${y}-${mo}-${dia}`;
}

function horaLabel(d) {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// "Menos X falto": ya se resta de la caja como un gasto normal (eso lo hace
// quien llama a esto, vía cashbox.addGasto); acá solo se lleva la cuenta
// aparte de cuánto se ha perdido en total.
//
// "movimientoId" es el gasto que quedó en la caja por este faltante, para
// poder corregirlo o borrarlo junto con él. Los faltantes viejos no lo
// tienen: en esos, cada lado se sigue corrigiendo por separado.
function addFaltante(monto, descripcion, movimientoId) {
  const ahora = peruAhora();
  datos().total += monto;
  const mov = {
    id: nuevoIdFaltante(),
    fecha: fechaLabel(ahora),
    hora: horaLabel(ahora),
    monto,
    descripcion: descripcion || "",
    movimientoId: movimientoId || null,
  };
  datos().movimientos.push(mov);
  save();
  bitacora.registrar({
    que: "faltante",
    accion: "creo",
    ref: mov.id,
    refs: movimientoId ? [movimientoId] : [],
    deshacer: { id: mov.id, movimientoId: movimientoId || null },
    resumen: "Te faltaron S/ " + monto + (descripcion ? " · " + descripcion : "") +
      ". En total llevas S/ " + datos().total,
  });
}

function getTotal() {
  return datos().total;
}

function getMovimientos() {
  if (asegurarIds()) save();
  return datos().movimientos;
}

// Por identidad, no por posicion.
function indicePorId(id) {
  asegurarIds();
  return (datos().movimientos || []).findIndex((m) => m.id === id);
}

function editMovimientoPorId(id, cambios) {
  const i = indicePorId(id);
  return i === -1 ? null : editMovimiento(i, cambios);
}

function removeMovimientoPorId(id) {
  const i = indicePorId(id);
  return i === -1 ? null : removeMovimiento(i);
}

// Corrige el total de faltantes. Devuelve el movimiento (con su
// "movimientoId") para que quien llama arregle también el gasto que quedó
// en la caja, y los dos lados no se desincronicen.
function editMovimiento(indice, cambios) {
  const mov = datos().movimientos[indice];
  if (!mov) return null;
  const copiaAntes = { ...mov };
  datos().total -= mov.monto;
  if (cambios.monto !== undefined) mov.monto = Number(cambios.monto) || 0;
  if (cambios.descripcion !== undefined) mov.descripcion = cambios.descripcion;
  if (cambios.fecha !== undefined) mov.fecha = cambios.fecha;
  if (cambios.hora !== undefined) mov.hora = cambios.hora;
  datos().total += mov.monto;
  save();
  bitacora.registrar({
    que: "faltante",
    accion: "edito",
    ref: mov.id,
    resumen: "Corregiste un faltante. En total llevas S/ " + datos().total,
    antes: copiaAntes,
    despues: mov,
    refs: mov.movimientoId ? [mov.movimientoId] : [],
    deshacer: { antes: copiaAntes },
  });
  return mov;
}

// Devuelve el faltante que se borró (o null), por el mismo motivo.
function removeMovimiento(indice) {
  const mov = datos().movimientos[indice];
  if (!mov) return null;
  datos().total -= mov.monto;
  datos().movimientos.splice(indice, 1);
  save();
  bitacora.registrar({
    que: "faltante",
    accion: "borro",
    ref: mov.id,
    resumen: "Borraste un faltante de S/ " + mov.monto + ". En total llevas S/ " + datos().total,
    antes: mov,
    refs: mov.movimientoId ? [mov.movimientoId] : [],
    deshacer: { mov },
  });
  return mov;
}

// El deshacer de un borrado: vuelve tal cual, sumando al total.
function restaurarMovimiento(mov) {
  if (!mov || !mov.id) throw new Error("no sé qué faltante devolver");
  if (datos().movimientos.some((m) => m.id === mov.id)) throw new Error("ese faltante ya está");
  const copia = JSON.parse(JSON.stringify(mov));
  copia.monto = Number(copia.monto) || 0;
  datos().movimientos.push(copia);
  datos().total += copia.monto;
  save();
  bitacora.registrar({
    que: "faltante",
    accion: "creo",
    ref: copia.id,
    refs: copia.movimientoId ? [copia.movimientoId] : [],
    resumen: "Volvió un faltante de S/ " + copia.monto + ". En total llevas S/ " + datos().total,
    deshacer: { id: copia.id, movimientoId: copia.movimientoId || null },
  });
  return copia;
}

// El camino inverso: borrar el gasto desde Movimientos también tiene que
// descontar ese faltante del total acumulado.
function removePorMovimiento(movimientoId) {
  if (!movimientoId) return null;
  const indice = datos().movimientos.findIndex((m) => m.movimientoId === movimientoId);
  return indice === -1 ? null : removeMovimiento(indice);
}

// Y editar el monto del gasto tiene que corregir el faltante.
function editPorMovimiento(movimientoId, cambios) {
  if (!movimientoId) return null;
  const indice = datos().movimientos.findIndex((m) => m.movimientoId === movimientoId);
  return indice === -1 ? null : editMovimiento(indice, cambios);
}

module.exports = {
  addFaltante,
  getTotal,
  getMovimientos,
  editMovimiento,
  removeMovimiento,
  editMovimientoPorId,
  removeMovimientoPorId,
  removePorMovimiento,
  editPorMovimiento,
  restaurarMovimiento,
};
