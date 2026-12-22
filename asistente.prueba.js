const path = require("path");
const fs = require("fs");
const os = require("os");

// "Mi asistente": solo aprende con el interruptor prendido, y de lo que
// anota saca conclusiones (horario, vuelta por local, dónde hay pedidos,
// dónde queda cada local y dónde espera). Se corre con: node asistente.prueba.js
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "asistente-"));
const a = require("./asistente");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

const realNow = Date.now;
let ahora = realNow();
Date.now = () => ahora;

a.anotar("prendido", { origen: "manual" });
ok(a.estado().anotados === 0, "apagado no anota nada");
a.setAprender(true);
ok(a.estado().aprender && a.estado().desdeMs, "se prende Aprender de mí");

// Tres lunes seguidos: prende 11:40 am, pedido de BRUCES, vuelve a prender a los 25 min, termina 10:50 pm.
const PERU = 5 * 3600000;
const lunes = (semanasAtras) => {
  const d = new Date(realNow() - PERU);
  d.setUTCHours(0, 0, 0, 0);
  const off = (d.getUTCDay() + 6) % 7; // días desde el lunes
  return d.getTime() + PERU - (off + 7 * semanasAtras) * 86400000;
};
const BASE = { lat: -14.0678, lng: -75.7286 }; // donde espera
const LOCAL = { lat: -14.0650, lng: -75.7330 }; // Bruces (~550 m)
for (let s = 1; s <= 3; s++) {
  const dia = lunes(s);
  const en = (h, m) => dia + (h * 60 + m) * 60000;
  ahora = en(11, 40); a.anotar("prendido", { origen: "manual" });
  // espera quieto 40 min en BASE con el bot prendido
  const pts = [];
  for (let k = 0; k <= 40; k += 1) pts.push({ ms: en(11, 40 + k), ...BASE, acc: 10 });
  ahora = en(12, 20); a.anotar("pedido", { grupoId: "g1", grupo: "BRUCES", sector: "ptb", prendido: true });
  a.anotar("marcado", { grupoId: "g1", grupo: "BRUCES", sector: "ptb" });
  a.anotar("apagado", { origen: "pedido" });
  // va al local (llega a los 8 min) y se queda 3 min
  for (let k = 1; k <= 7; k++) pts.push({ ms: en(12, 20 + k), lat: BASE.lat + ((LOCAL.lat - BASE.lat) * k) / 8, lng: BASE.lng + ((LOCAL.lng - BASE.lng) * k) / 8, acc: 10 });
  for (let k = 8; k <= 11; k++) pts.push({ ms: en(12, 20 + k), ...LOCAL, acc: 10 });
  ahora = en(12, 45); a.anotar("prendido", { origen: "manual" });
  ahora = en(22, 50); a.anotar("apagado", { origen: "manual" });
  ok(a.guardarUbicaciones(pts) === pts.length, `semana ${s}: se guardan sus ubicaciones`);
  ahora = realNow();
}
// pedidos de la noche: casi todos de Moderna
ahora = lunes(1) + 20 * 3600000;
for (let i = 0; i < 12; i++) a.anotar("pedido", { grupoId: "g" + i, grupo: "X", sector: i < 9 ? "moderna" : "ptb", prendido: false });
ahora = realNow();

const lista = a.conclusiones({ moderna: "Sector Moderna", ptb: "Sector PTB" });
const de = (tipo) => lista.filter((c) => c.tipo === tipo);
console.log(lista.map((c) => `     ${c.icono} ${c.texto}`).join("\n"));
ok(de("horario").some((c) => /lunes/.test(c.texto) && /11:40 am/.test(c.texto) && /10:50 pm/.test(c.texto)), "aprende el horario de los lunes");
ok(de("vuelta").some((c) => /BRUCES/.test(c.texto) && /25 minutos/.test(c.texto)), "aprende que tras BRUCES vuelve a los 25 min");
ok(de("demanda").some((c) => /noches/.test(c.texto) && /Moderna/.test(c.texto)), "aprende que en las noches los pedidos son de Moderna");
const local = de("local")[0];
ok(local && Math.abs(local.lugar.lat - LOCAL.lat) < 0.001 && /(7|8) minutos/.test(local.texto), "aprende dónde queda BRUCES y que llega en unos 8 min");
ok(de("espera").length === 1, "aprende dónde espera pedidos");

a.revisar(local.id, "no");
ok(!a.conclusiones().some((c) => c.id === local.id), "✗ No es así: deja de mostrarla");
a.revisar(de("horario")[0].id, "ok");
ok(a.conclusiones().find((c) => c.tipo === "horario").estado === "ok", "✓ Correcto: queda marcada");

const r = a.recorrido(new Date(lunes(1) - PERU).toISOString().slice(0, 10));
ok(r.puntos.length > 2 && r.puntos.length < 60, "recorrido del día aligerado");
ok(a.ultimaUbicacion(), "sabe la última ubicación");

a.setAprender(false);
const antes = a.estado().anotados;
a.anotar("prendido", { origen: "manual" });
ok(a.estado().anotados === antes, "al apagar Aprender de mí deja de anotar");
a.borrarAprendido();
ok(a.estado().anotados === 0 && a.conclusiones().length === 0, "borrar todo lo aprendido");

Date.now = realNow;
console.log(fallos ? `\n${fallos} prueba(s) fallaron` : "\nTODO OK");
process.exit(fallos ? 1 : 0);
