const path = require("path");
const fs = require("fs");
const os = require("os");
const { EventEmitter } = require("events");

// WhatsApp entrega lo pendiente en tandas y no manda nada nuevo hasta que
// todo lo de la tanda esté confirmado. Los estados llegan como <status>,
// que Baileys no confirma; y mañana puede inventar otra cosa. Esto comprueba
// que el bot Voy confirma los estados y cualquier cosa nueva, que no confirma dos
// veces lo que Baileys ya maneja, y que pide la tanda siguiente cuando la
// fila se queda quieta.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pendientes-"));
const botVoy = require("./bot");
const { atenderPendientesDeWhatsApp } = botVoy;

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

(async () => {
  const ws = new EventEmitter();
  const enviados = [];
  const sock = { ws, sendNode: async (n) => enviados.push(n) };
  const bot = { userId: "prueba", sock };
  const logOriginal = console.log;
  const registro = [];
  console.log = (m) => registro.push(String(m));
  atenderPendientesDeWhatsApp(sock);
  const llega = (tag, attrs) => ws.emit("frame", { tag, attrs });
  const acks = (id) => enviados.filter((n) => n.tag === "ack" && n.attrs.id === id);

  llega("status", { from: "status@broadcast", id: "E1", participant: "1@lid", type: "media", offline: "3" });
  llega("message", { id: "M1", from: "x@g.us", offline: "2" });
  llega("historia_nueva", { id: "N1", from: "y@lid", offline: "1" });
  llega("iq", { id: "Q1", from: "@s.whatsapp.net", type: "get" });
  llega("cosa_en_vivo", { id: "V1", from: "z@lid" });
  await new Promise((r) => setTimeout(r, 10));
  const ack = acks("E1")[0];
  ok(ack && ack.attrs.class === "status" && ack.attrs.to === "status@broadcast", "confirma el estado");
  ok(ack && ack.attrs.participant === "1@lid" && ack.attrs.type === "media", "con quién lo mandó y el tipo");
  ok(acks("M1").length === 0, "no confirma lo que Baileys ya maneja (mensajes)");
  ok(acks("N1").length === 1 && acks("N1")[0].attrs.class === "historia_nueva", "confirma algo nuevo que no conoce");
  ok(registro.some((m) => /historia_nueva/.test(m)), "y lo deja anotado en el registro");
  ok(acks("Q1").length === 0, "no confirma consultas del servidor (iq)");
  ok(acks("V1").length === 1, "confirma también algo nuevo que llega en vivo");

  await new Promise((r) => setTimeout(r, 5500));
  const pedidos = enviados.filter((n) => n.tag === "ib" && n.content?.[0]?.tag === "offline_batch");
  ok(pedidos.length === 1, "pide la tanda siguiente cuando la fila se queda quieta");

  await new Promise((r) => setTimeout(r, 2000));
  ok(enviados.filter((n) => n.tag === "ib").length === 1, "no vuelve a pedir si no llegó nada nuevo");

  llega("message", { id: "M2", from: "x@g.us", offline: "1" });
  ws.emit("CB:ib,,offline", { tag: "ib", attrs: {} });
  await new Promise((r) => setTimeout(r, 5500));
  ok(enviados.filter((n) => n.tag === "ib").length === 1, "deja de pedir cuando WhatsApp avisa que terminó");
  ok(registro.some((m) => /terminó de entregar lo pendiente \(6 cosas/.test(m) || /terminó de entregar/.test(m)), "anota que terminó");

  console.log = logOriginal;
  console.log(fallos ? `\n${fallos} prueba(s) fallaron` : "\nTodo bien");
  process.exit(fallos ? 1 : 0);
})();
