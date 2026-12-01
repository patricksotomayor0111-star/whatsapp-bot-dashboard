const { crearAlmacen } = require("./almacenPorUsuario");

// Deshacer desde WhatsApp, citando un mensaje.
//
// Se recuerda qué hizo cada mensaje, por su id:
//   - un aviso del bot ("✅ También marqué Junta como pagado") -> el pago
//     (lote) que marcó; "no" citándolo lo deshace y la plata queda en la caja.
//     O el pendiente que se terminó ("ya no te aviso"): "no" lo reabre.
//   - un mensaje tuyo ("menos 50 junta") -> los movimientos de caja que
//     creó y los pagos que marcó; "borra" citándolo borra todo eso.
//
// Se guarda en el volumen (por cuenta), así sirve aunque el bot se haya
// reiniciado en el medio.
const MAX_MENSAJES = 500;
const VIGENCIA_MS = 45 * 24 * 60 * 60 * 1000;

const almacen = crearAlmacen("deshacer-whatsapp.json", function (parsed) {
  const porMensaje = parsed && parsed.porMensaje && typeof parsed.porMensaje === "object" ? parsed.porMensaje : {};
  return { porMensaje };
});
const datos = almacen.datos;
const save = almacen.guardar;

function limpiar() {
  const ahora = Date.now();
  const porMensaje = datos().porMensaje;
  const ids = Object.keys(porMensaje);
  for (const id of ids) {
    if (!(ahora - (porMensaje[id].cuando || 0) < VIGENCIA_MS)) delete porMensaje[id];
  }
  const vivos = Object.keys(porMensaje).sort((a, b) => porMensaje[a].cuando - porMensaje[b].cuando);
  while (vivos.length > MAX_MENSAJES) delete porMensaje[vivos.shift()];
}

/** accion: { tipo: "lote", lote } | { tipo: "termino", reminderId, fechaFinAntes } */
function guardar(id, accion) {
  if (!id || !accion) return;
  datos().porMensaje[id] = { ...accion, cuando: Date.now() };
  limpiar();
  save();
}

/** Lo que creó un mensaje tuyo: movimientos de caja y pagos marcados. */
function sumarAMensaje(id, movimientos = [], lotes = []) {
  if (!id || (!movimientos.length && !lotes.length)) return;
  const previo = datos().porMensaje[id];
  const e = previo && previo.tipo === "mensaje" ? previo : { tipo: "mensaje", movimientos: [], lotes: [] };
  e.movimientos = [...new Set([...e.movimientos, ...movimientos])];
  e.lotes = [...new Set([...e.lotes, ...lotes])];
  e.cuando = Date.now();
  datos().porMensaje[id] = e;
  limpiar();
  save();
}

function obtener(id) {
  return (id && datos().porMensaje[id]) || null;
}

function quitar(id) {
  if (!id || !datos().porMensaje[id]) return;
  delete datos().porMensaje[id];
  save();
}

module.exports = { guardar, sumarAMensaje, obtener, quitar };
