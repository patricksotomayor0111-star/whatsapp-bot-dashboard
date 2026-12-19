const fs = require("fs");
const { dataPath } = require("./dataDir");

// Grupos donde el bot SOLO le responde a los números autorizados (cada uno
// con sus frases, en "Frases por sector"). A todos los demás los ignora.
// Antes era una lista fija en el código (solo REPORTES BOX DELIVERY); ahora
// se elige desde el panel. Se guarda por NOMBRE del grupo, como antes: así
// sobrevive a que el bot se vuelva a vincular (los IDs no cambian, pero el
// nombre es lo que se conocía desde el principio).

const DATA_PATH = dataPath("solo-autorizados.json");
const POR_DEFECTO = ["REPORTES BOX DELIVERY"];

function clave(nombre) {
  return String(nombre || "").trim().toUpperCase();
}

function cargar() {
  try {
    const guardado = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
    if (Array.isArray(guardado?.nombres)) return [...new Set(guardado.nombres.map(clave).filter(Boolean))];
  } catch {}
  return POR_DEFECTO.slice();
}

let nombres = cargar();

function guardar() {
  try {
    fs.writeFileSync(DATA_PATH, JSON.stringify({ nombres }, null, 2));
  } catch (err) {
    console.error("No se pudo guardar solo-autorizados.json:", err.message);
  }
}

function es(nombreGrupo) {
  const c = clave(nombreGrupo);
  return Boolean(c) && nombres.includes(c);
}

function lista() {
  return nombres.slice();
}

function cambiar(nombreGrupo, activo) {
  const c = clave(nombreGrupo);
  if (!c) throw new Error("Falta el grupo.");
  if (activo && !nombres.includes(c)) nombres.push(c);
  if (!activo) nombres = nombres.filter((n) => n !== c);
  guardar();
  return lista();
}

module.exports = { es, lista, cambiar, clave };
