const path = require("path");
const fs = require("fs");
const os = require("os");
const { EventEmitter } = require("events");

// WhatsApp entrega lo pendiente en tandas y no manda nada nuevo hasta que
// todo lo de la tanda esté confirmado. Los estados llegan como <status>,
// que Baileys no confirma: esto comprueba que MORA los confirma y que pide
// la tanda siguiente cuando la fila se queda quieta.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pendientes-"));
const { atenderPendientesDeWhatsApp } = require("./bot");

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
  console.log = () => {};
  atenderPendientesDeWhatsApp(bot, sock);

  const estado = { tag: "status", attrs: { from: "status@broadcast", id: "E1", participant: "1@lid", type: "media", offline: "3" } };
  ws.emit("CB:status", estado);
  ws.emit("CB:message", { tag: "message", attrs: { id: "M1", from: "x@g.us", offline: "2" } });
  await new Promise((r) => setTimeout(r, 10));
  const ack = enviados.find((n) => n.tag === "ack");
  ok(ack && ack.attrs.id === "E1" && ack.attrs.class === "status" && ack.attrs.to === "status@broadcast", "confirma el estado");
  ok(ack && ack.attrs.participant === "1@lid" && ack.attrs.type === "media", "con quién lo mandó y el tipo");

  await new Promise((r) => setTimeout(r, 5500));
  const pedidos = enviados.filter((n) => n.tag === "ib" && n.content?.[0]?.tag === "offline_batch");
  ok(pedidos.length === 1, "pide la tanda siguiente cuando la fila se queda quieta");

  await new Promise((r) => setTimeout(r, 2000));
  ok(enviados.filter((n) => n.tag === "ib").length === 1, "no vuelve a pedir si no llegó nada nuevo");

  ws.emit("CB:message", { tag: "message", attrs: { id: "M2", from: "x@g.us", offline: "1" } });
  ws.emit("CB:ib,,offline", { tag: "ib", attrs: {} });
  await new Promise((r) => setTimeout(r, 5500));
  ok(enviados.filter((n) => n.tag === "ib").length === 1, "deja de pedir cuando WhatsApp avisa que terminó");

  ws.emit("CB:status", { tag: "status", attrs: { from: "status@broadcast", id: "E2" } });
  await new Promise((r) => setTimeout(r, 10));
  ok(enviados.some((n) => n.tag === "ack" && n.attrs.id === "E2"), "también confirma los estados en vivo");

  console.log = logOriginal;
  console.log(fallos ? `\n${fallos} prueba(s) fallaron` : "\nTodo bien");
  process.exit(fallos ? 1 : 0);
})();
