const path = require("path");
const fs = require("fs");
const os = require("os");
const { execFileSync } = require("child_process");

// El bot recuerda si estaba prendido cuando se reinicia (antes arrancaba
// siempre apagado y dejaba de marcar sin avisar). Se corre con:
// node estadoBot.prueba.js
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "estado-bot-"));
let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}
// Cada "arranque" es un proceso nuevo con la misma carpeta de datos.
const arrancar = (codigo) =>
  execFileSync(process.execPath, ["-e", `const b=require("./bot");${codigo};console.log("ACTIVO="+b.botState.active);process.exit(0)`], {
    cwd: __dirname,
    env: { ...process.env, DATA_DIR: CARPETA, ANTHROPIC_API_KEY: "" },
    encoding: "utf8",
  }).match(/ACTIVO=(true|false)/)[1] === "true";

ok(arrancar("") === false, "la primera vez arranca apagado");
ok(arrancar("b.setBotActivo(true)") === true, "se prende desde el panel");
ok(arrancar("") === true, "al reiniciarse sigue prendido");
ok(arrancar("b.setBotActivo(false, 'pedido')") === false, "se apaga solo tras marcar un pedido");
ok(arrancar("") === false, "al reiniciarse sigue apagado");

console.log(fallos ? `\n${fallos} prueba(s) fallaron` : "\nTODO OK");
process.exit(fallos ? 1 : 0);
