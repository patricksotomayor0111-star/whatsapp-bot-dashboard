const fs = require("fs");
const path = require("path");
const { dataPath } = require("./dataDir");

// "Mi asistente": el bot aprende de cómo trabaja Patrick, pero SOLO cuando
// él prende "Aprender de mí" en el panel. Apagado no anota nada. Por ahora
// solo aprende y muestra lo que aprendió: no prende ni apaga nada solo.
//
// Qué anota (con "Aprender de mí" prendido):
//   - cuándo prende y apaga el bot (y si lo apagó él o se apagó solo tras
//     marcar un pedido);
//   - cada pedido que marcó: de qué grupo y sector;
//   - cada pedido que vio en los grupos, marcado o no (para saber dónde y a
//     qué hora hay más pedidos).
//
// La ubicación del celular (app de voz, botón "Compartir mi ubicación") se
// guarda aparte, un archivo por día, y se borra sola a los 30 días. Con
// eso aprende dónde queda cada local, cuánto tarda en llegar y dónde suele
// esperar pedidos.

const DATA_PATH = dataPath("asistente-data.json");
const CARPETA_UBICACIONES = dataPath("ubicaciones");
const DIAS_UBICACION = 30;
const DIAS_EVENTOS = 60;
const MAX_EVENTOS = 30000;
const DIAS_PARA_CONCLUIR = 28;

function cargar() {
  try {
    const d = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));
    return {
      aprender: Boolean(d.aprender),
      desdeMs: Number(d.desdeMs) || null,
      eventos: Array.isArray(d.eventos) ? d.eventos : [],
      revisadas: d.revisadas && typeof d.revisadas === "object" ? d.revisadas : {},
    };
  } catch {
    return { aprender: false, desdeMs: null, eventos: [], revisadas: {} };
  }
}

const data = cargar();

let guardarPendiente = null;
function guardar() {
  // Varios eventos seguidos se guardan juntos.
  if (guardarPendiente) return;
  guardarPendiente = setTimeout(() => {
    guardarPendiente = null;
    try {
      fs.writeFileSync(DATA_PATH, JSON.stringify(data));
    } catch (err) {
      console.error("No se pudo guardar asistente-data.json:", err.message);
    }
  }, 500);
  guardarPendiente.unref?.();
}

// ---------- Hora de Perú ----------
const PERU_MS = 5 * 3600 * 1000;
function fechaPeru(ms = Date.now()) {
  return new Date(ms - PERU_MS).toISOString().slice(0, 10);
}
function minutosDelDia(ms) {
  const d = new Date(ms - PERU_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}
function diaSemana(ms) {
  return new Date(ms - PERU_MS).getUTCDay(); // 0 domingo
}
function textoHora(min) {
  const m = Math.round(min) % (24 * 60);
  let h = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, "0");
  const ampm = h < 12 ? "am" : "pm";
  h = h % 12 || 12;
  return `${h}:${mm} ${ampm}`;
}
const DIAS = ["domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"];

function mediana(lista) {
  const v = lista.slice().sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// ---------- Interruptor ----------
function estado() {
  return { aprender: data.aprender, desdeMs: data.desdeMs, anotados: data.eventos.length };
}

function setAprender(activo) {
  const nuevo = Boolean(activo);
  if (nuevo && !data.aprender) data.desdeMs = data.desdeMs || Date.now();
  data.aprender = nuevo;
  guardar();
  return estado();
}

// ---------- Anotar ----------
// t: "prendido" | "apagado" | "marcado" | "pedido"
// origen (prendido/apagado): "manual" | "pedido" (se apagó solo tras marcar)
function anotar(t, { grupoId, grupo, sector, origen, prendido } = {}) {
  if (!data.aprender) return;
  const e = { t, ms: Date.now() };
  if (grupoId) e.g = grupoId;
  if (grupo) e.n = String(grupo).trim();
  if (sector) e.s = sector;
  if (origen) e.o = origen;
  if (prendido !== undefined) e.p = prendido ? 1 : 0;
  data.eventos.push(e);
  const limite = Date.now() - DIAS_EVENTOS * 86400000;
  while (data.eventos.length && (data.eventos.length > MAX_EVENTOS || data.eventos[0].ms < limite)) data.eventos.shift();
  guardar();
}

// ---------- Ubicación ----------
function archivoDelDia(fecha) {
  return path.join(CARPETA_UBICACIONES, `${fecha}.jsonl`);
}

function guardarUbicaciones(puntos) {
  const validos = (Array.isArray(puntos) ? puntos : [])
    .map((p) => ({
      ms: Number(p.ms) || Date.now(),
      lat: Number(p.lat),
      lng: Number(p.lng),
      acc: Math.round(Number(p.acc) || 0),
      vel: Math.round((Number(p.vel) || 0) * 10) / 10,
    }))
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180)
    .filter((p) => p.ms > Date.now() - 2 * 86400000 && p.ms < Date.now() + 600000)
    // Lecturas muy imprecisas (más de 150 m) no sirven para saber dónde está.
    .filter((p) => !p.acc || p.acc <= 150)
    .slice(0, 500);
  if (!validos.length) return 0;
  fs.mkdirSync(CARPETA_UBICACIONES, { recursive: true });
  const porDia = new Map();
  for (const p of validos) {
    const f = fechaPeru(p.ms);
    if (!porDia.has(f)) porDia.set(f, []);
    porDia.get(f).push(JSON.stringify(p));
  }
  for (const [f, lineas] of porDia) fs.appendFileSync(archivoDelDia(f), lineas.join("\n") + "\n");
  limpiarUbicacionesViejas();
  cache = null;
  return validos.length;
}

let ultimaLimpieza = 0;
function limpiarUbicacionesViejas() {
  if (Date.now() - ultimaLimpieza < 3600000) return;
  ultimaLimpieza = Date.now();
  const tope = fechaPeru(Date.now() - DIAS_UBICACION * 86400000);
  try {
    for (const nombre of fs.readdirSync(CARPETA_UBICACIONES)) {
      if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(nombre) && nombre.slice(0, 10) < tope) {
        fs.rmSync(path.join(CARPETA_UBICACIONES, nombre), { force: true });
      }
    }
  } catch {}
}

function puntosDelDia(fecha) {
  try {
    return fs
      .readFileSync(archivoDelDia(fecha), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => a.ms - b.ms);
  } catch {
    return [];
  }
}

function fechasConUbicacion() {
  try {
    return fs
      .readdirSync(CARPETA_UBICACIONES)
      .filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n))
      .map((n) => n.slice(0, 10))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

function ultimaUbicacion() {
  for (const f of fechasConUbicacion().slice(0, 2)) {
    const pts = puntosDelDia(f);
    if (pts.length) return pts[pts.length - 1];
  }
  return null;
}

// El recorrido de un día, aligerado: un punto cada ~30 m como mucho.
function recorrido(fecha) {
  const f = /^\d{4}-\d{2}-\d{2}$/.test(String(fecha || "")) ? fecha : fechaPeru();
  const pts = puntosDelDia(f);
  const salida = [];
  for (const p of pts) {
    const prev = salida[salida.length - 1];
    if (!prev || distancia(prev, p) >= 30) salida.push({ ms: p.ms, lat: p.lat, lng: p.lng });
  }
  const hoy = fechaPeru();
  return { fecha: f, hoy, fechas: [...new Set([hoy, ...fechasConUbicacion()])], puntos: salida };
}

// Metros entre dos puntos.
function distancia(a, b) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

function centro(puntos) {
  return {
    lat: puntos.reduce((s, p) => s + p.lat, 0) / puntos.length,
    lng: puntos.reduce((s, p) => s + p.lng, 0) / puntos.length,
  };
}

// La primera parada (quieto ~90 s en un radio de 80 m) después de moverse
// lejos del punto de partida: es el local donde fue a recoger.
function primeraParada(puntos, desdeMs, hastaMs) {
  const tramo = puntos.filter((p) => p.ms >= desdeMs && p.ms <= hastaMs);
  if (tramo.length < 3) return null;
  const inicio = tramo[0];
  let seMovio = false;
  for (let i = 0; i < tramo.length; i++) {
    if (!seMovio) {
      if (distancia(inicio, tramo[i]) > 150) seMovio = true;
      continue;
    }
    const grupo = [tramo[i]];
    for (let j = i + 1; j < tramo.length && distancia(tramo[i], tramo[j]) <= 80; j++) grupo.push(tramo[j]);
    if (grupo.length >= 2 && grupo[grupo.length - 1].ms - grupo[0].ms >= 90000) {
      return { ...centro(grupo), llegadaMs: grupo[0].ms };
    }
  }
  return null;
}

// ---------- Lo que aprendió ----------
let cache = null;

function conclusiones(etiquetas = {}) {
  if (cache && Date.now() - cache.ms < 60000) return cache.lista;
  const desde = Date.now() - DIAS_PARA_CONCLUIR * 86400000;
  const ev = data.eventos.filter((e) => e.ms >= desde);
  const lista = [];

  // 1. Horario: a qué hora empieza y termina cada día de la semana.
  const porFecha = new Map();
  for (const e of ev) {
    if (!["prendido", "apagado", "marcado"].includes(e.t)) continue;
    const f = fechaPeru(e.ms);
    if (!porFecha.has(f)) porFecha.set(f, []);
    porFecha.get(f).push(e);
  }
  const porDia = new Map(); // día -> { inicios, fines, fechas }
  for (const [f, lista2] of porFecha) {
    const primero = lista2.find((e) => e.t === "prendido" && e.o !== "pedido");
    if (!primero) continue;
    const ultimo = lista2[lista2.length - 1];
    const d = diaSemana(primero.ms);
    if (!porDia.has(d)) porDia.set(d, { inicios: [], fines: [], fechas: 0 });
    const x = porDia.get(d);
    x.inicios.push(minutosDelDia(primero.ms));
    x.fines.push(minutosDelDia(ultimo.ms));
    x.fechas += 1;
  }
  // Días de la semana con horario parecido (±30 min) se juntan en una línea.
  const dias = [...porDia.entries()]
    .filter(([, x]) => x.fechas >= 2)
    .map(([d, x]) => ({ d, ini: mediana(x.inicios), fin: mediana(x.fines), veces: x.fechas }))
    .sort((a, b) => ((a.d + 6) % 7) - ((b.d + 6) % 7)); // de lunes a domingo
  const juntos = [];
  for (const dia of dias) {
    const g = juntos.find((j) => Math.abs(j.ini - dia.ini) <= 30 && Math.abs(j.fin - dia.fin) <= 30);
    if (g) {
      g.dias.push(dia.d);
      g.veces += dia.veces;
    } else juntos.push({ dias: [dia.d], ini: dia.ini, fin: dia.fin, veces: dia.veces });
  }
  for (const j of juntos) {
    const nombres = j.dias.map((d) => DIAS[d]);
    const cuales = nombres.length === 1 ? `Los ${nombres[0]}` : `Los ${nombres.slice(0, -1).join(", ")} y ${nombres[nombres.length - 1]}`;
    lista.push({
      id: `horario:${j.dias.join("")}`,
      tipo: "horario",
      icono: "🕐",
      texto: `${cuales} empiezas a eso de las ${textoHora(j.ini)} y terminas a las ${textoHora(j.fin)}.`,
      veces: j.veces,
    });
  }

  // 2. Cuánto tarda en volver a prender el bot después de un pedido de cada local.
  const vueltas = new Map(); // grupoId -> { nombre, minutos[] }
  for (let i = 0; i < ev.length; i++) {
    const m = ev[i];
    if (m.t !== "marcado" || !m.g) continue;
    const siguiente = ev.slice(i + 1).find((e) => e.t === "prendido" || e.t === "marcado");
    if (!siguiente || siguiente.t !== "prendido") continue;
    const min = (siguiente.ms - m.ms) / 60000;
    if (min < 2 || min > 180) continue;
    if (!vueltas.has(m.g)) vueltas.set(m.g, { nombre: m.n || m.g, minutos: [] });
    vueltas.get(m.g).minutos.push(min);
  }
  for (const [g, { nombre, minutos }] of vueltas) {
    if (minutos.length < 2) continue;
    lista.push({
      id: `vuelta:${g}`,
      tipo: "vuelta",
      icono: "⏱️",
      texto: `Después de un pedido de ${nombre}, vuelves a prender el bot a los ${Math.round(mediana(minutos))} minutos.`,
      veces: minutos.length,
    });
  }

  // 3. Dónde hay más pedidos según la hora.
  const franjas = [
    { id: "manana", nombre: "En las mañanas", desde: 360, hasta: 720 },
    { id: "tarde", nombre: "En las tardes", desde: 720, hasta: 1080 },
    { id: "noche", nombre: "En las noches", desde: 1080, hasta: 1440 },
    { id: "madrugada", nombre: "De madrugada", desde: 0, hasta: 360 },
  ];
  for (const fr of franjas) {
    const pedidos = ev.filter((e) => e.t === "pedido" && e.s && minutosDelDia(e.ms) >= fr.desde && minutosDelDia(e.ms) < fr.hasta);
    if (pedidos.length < 10) continue;
    const cuenta = new Map();
    pedidos.forEach((e) => cuenta.set(e.s, (cuenta.get(e.s) || 0) + 1));
    const [sector, n] = [...cuenta.entries()].sort((a, b) => b[1] - a[1])[0];
    const pct = Math.round((n / pedidos.length) * 100);
    if (pct < 35) continue;
    lista.push({
      id: `demanda:${fr.id}`,
      tipo: "demanda",
      icono: "📈",
      sector,
      texto: `${fr.nombre}, el ${pct}% de los pedidos son de ${etiquetas[sector] || sector}.`,
      veces: pedidos.length,
    });
  }

  // 4 y 5. Con la ubicación: dónde queda cada local, cuánto tarda en llegar,
  // y dónde suele esperar pedidos.
  const fechas = new Set(ev.map((e) => fechaPeru(e.ms)));
  const puntosPorFecha = new Map([...fechas].map((f) => [f, puntosDelDia(f)]));
  const paradas = new Map(); // grupoId -> { nombre, lugares[] }
  for (const m of ev) {
    if (m.t !== "marcado" || !m.g) continue;
    const pts = puntosPorFecha.get(fechaPeru(m.ms)) || [];
    const parada = primeraParada(pts, m.ms, m.ms + 40 * 60000);
    if (!parada) continue;
    if (!paradas.has(m.g)) paradas.set(m.g, { nombre: m.n || m.g, lugares: [] });
    paradas.get(m.g).lugares.push({ ...parada, minutos: (parada.llegadaMs - m.ms) / 60000 });
  }
  for (const [g, { nombre, lugares }] of paradas) {
    if (lugares.length < 2) continue;
    const c = centro(lugares);
    const cerca = lugares.filter((l) => distancia(c, l) <= 200);
    if (cerca.length < 2) continue;
    const lugar = centro(cerca);
    lista.push({
      id: `local:${g}`,
      tipo: "local",
      icono: "📍",
      lugar,
      nombre,
      texto: `${nombre} queda aquí, y llegas en unos ${Math.max(1, Math.round(mediana(cerca.map((l) => l.minutos))))} minutos desde que el bot marca.`,
      veces: cerca.length,
    });
  }

  // Esperando: bot prendido y él quieto. Se cuenta por cuadras (~150 m).
  const tramosPrendido = [];
  let abierto = null;
  for (const e of ev) {
    if (e.t === "prendido") abierto = abierto || e.ms;
    else if ((e.t === "apagado" || e.t === "marcado") && abierto) {
      tramosPrendido.push([abierto, e.ms]);
      abierto = null;
    }
  }
  const celdas = new Map(); // clave -> { puntos[], dias:Set, minutos }
  for (const [ini, fin] of tramosPrendido) {
    const pts = (puntosPorFecha.get(fechaPeru(ini)) || []).filter((p) => p.ms >= ini && p.ms <= fin);
    for (let i = 1; i < pts.length; i++) {
      const dt = (pts[i].ms - pts[i - 1].ms) / 60000;
      if (dt > 10 || distancia(pts[i], pts[i - 1]) > 60) continue; // se estaba moviendo
      const clave = `${Math.round(pts[i].lat / 0.0015)}:${Math.round(pts[i].lng / 0.0015)}`;
      if (!celdas.has(clave)) celdas.set(clave, { puntos: [], dias: new Set(), minutos: 0 });
      const cel = celdas.get(clave);
      cel.puntos.push(pts[i]);
      cel.dias.add(fechaPeru(pts[i].ms));
      cel.minutos += dt;
    }
  }
  [...celdas.entries()]
    .filter(([, c]) => c.minutos >= 30 && c.dias.size >= 2)
    .sort((a, b) => b[1].minutos - a[1].minutos)
    .slice(0, 3)
    .forEach(([clave, c]) => {
      lista.push({
        id: `espera:${clave}`,
        tipo: "espera",
        icono: "🛵",
        lugar: centro(c.puntos),
        texto: `Sueles esperar pedidos aquí (${Math.round(c.minutos / 60) >= 1 ? `${Math.round(c.minutos / 60)} h` : `${Math.round(c.minutos)} min`} en ${c.dias.size} días).`,
        veces: c.dias.size,
      });
    });

  const conEstado = lista
    .map((c) => ({ ...c, estado: data.revisadas[c.id] || null }))
    .filter((c) => c.estado !== "no");
  cache = { ms: Date.now(), lista: conEstado };
  return conEstado;
}

function revisar(id, estadoNuevo) {
  if (!id) throw new Error("Falta cuál.");
  if (estadoNuevo === "ok" || estadoNuevo === "no") data.revisadas[id] = estadoNuevo;
  else delete data.revisadas[id];
  cache = null;
  guardar();
}

function borrarAprendido() {
  data.eventos = [];
  data.revisadas = {};
  data.desdeMs = data.aprender ? Date.now() : null;
  cache = null;
  guardar();
}

function borrarUbicaciones() {
  try {
    fs.rmSync(CARPETA_UBICACIONES, { recursive: true, force: true });
  } catch {}
  cache = null;
}

module.exports = {
  estado,
  setAprender,
  anotar,
  guardarUbicaciones,
  ultimaUbicacion,
  recorrido,
  conclusiones,
  revisar,
  borrarAprendido,
  borrarUbicaciones,
  // para las pruebas
  _primeraParada: primeraParada,
  _data: data,
};
