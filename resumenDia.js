const fs = require("fs");
const { dataPath } = require("./dataDir");

// Cuántos pedidos marcó el bot cada día, por grupo. El historial del panel
// es solo de los últimos 100 y se borra al reiniciar; esto se guarda en el
// volumen y queda un mes. El sector se calcula al mirar (si un grupo se
// mueve de sector, el resumen lo muestra en el sector de ahora).

const DATA_PATH = dataPath("resumen-pedidos.json");
const DIAS_GUARDADOS = 31;

function cargar() {
  try {
    const d = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
    if (d && typeof d.dias === "object" && d.dias) return { dias: d.dias };
  } catch {}
  return { dias: {} };
}

const data = cargar();

function guardar() {
  try {
    fs.writeFileSync(DATA_PATH, JSON.stringify(data));
  } catch (err) {
    console.error("No se pudo guardar resumen-pedidos.json:", err.message);
  }
}

// "2026-12-19" en hora de Perú.
function fechaPeru(ms = Date.now()) {
  return new Date(ms - 5 * 3600 * 1000).toISOString().slice(0, 10);
}

function registrar(groupId, nombre, ms = Date.now()) {
  if (!groupId) return;
  const fecha = fechaPeru(ms);
  const dia = (data.dias[fecha] = data.dias[fecha] || {});
  const g = (dia[groupId] = dia[groupId] || { nombre: String(nombre || groupId), n: 0 });
  g.n += 1;
  if (nombre) g.nombre = String(nombre);
  const fechas = Object.keys(data.dias).sort();
  while (fechas.length > DIAS_GUARDADOS) delete data.dias[fechas.shift()];
  guardar();
}

// sectorDe(groupId) -> id de sector; sectores: [{ id, label }]
function resumen(fecha, sectorDe, sectores) {
  const f = /^\d{4}-\d{2}-\d{2}$/.test(String(fecha || "")) ? fecha : fechaPeru();
  const dia = data.dias[f] || {};
  const porSector = new Map(sectores.map((s) => [s.id, { id: s.id, label: s.label, total: 0, grupos: [] }]));
  let total = 0;
  for (const [id, { nombre, n }] of Object.entries(dia)) {
    const sid = sectorDe(id);
    if (!porSector.has(sid)) porSector.set(sid, { id: sid, label: sid, total: 0, grupos: [] });
    const s = porSector.get(sid);
    s.total += n;
    s.grupos.push({ id, nombre, n });
    total += n;
  }
  const lista = [...porSector.values()].filter((s) => s.total > 0);
  lista.forEach((s) => s.grupos.sort((a, b) => b.n - a.n || a.nombre.localeCompare(b.nombre)));
  lista.sort((a, b) => b.total - a.total);
  const hoy = fechaPeru();
  const fechas = [...new Set([hoy, ...Object.keys(data.dias)])].sort().reverse();
  return { fecha: f, hoy, fechas, total, sectores: lista };
}

module.exports = { registrar, resumen, fechaPeru };
