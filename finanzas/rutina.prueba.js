const path = require("path");
const fs = require("fs");
const os = require("os");

// La rutina diaria: que salga a su hora, la del día correcto y una sola vez.
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "rutina-"));
process.env.DATA_DIR = CARPETA;

const { correrComo } = require("./contexto");
const rutina = require("./rutina");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

// Diciembre 2026: el 22 es martes, el 23 miércoles (descanso), el 24 jueves.
const a = (dia, h, m) => new Date(2026, 11, dia, h, m);

correrComo("prueba", () => {
  ok(rutina.porMandar(a(24, 6, 29)) === null, "a las 6:29 todavía no");
  const jueves = rutina.porMandar(a(24, 6, 30));
  ok(jueves && jueves.texto.includes("RUTINA JUEVES"), "a las 6:30 del jueves sale la del jueves, no la de ayer");
  ok(jueves.fecha === "2026-12-24", "con la fecha del calendario");
  ok(rutina.porMandar(a(24, 7, 45)) !== null, "si estuvo caído, la manda al volver");
  ok(rutina.porMandar(a(24, 8, 1)) === null, "pero no después de 90 minutos");

  rutina.mandada("2026-12-24");
  ok(rutina.porMandar(a(24, 6, 31)) === null, "no la repite el mismo día");
  const guardado = JSON.parse(fs.readFileSync(path.join(CARPETA, "users", "prueba", "rutina-data.json"), "utf8"));
  ok(guardado.ultimoEnvio === "2026-12-24", "queda en disco, un reinicio no la repite");
  ok(rutina.porMandar(a(25, 6, 30))?.texto.includes("RUTINA VIERNES"), "al día siguiente sale la que toca");

  ok(rutina.porMandar(a(23, 6, 30)) === null, "el miércoles no sale a las 6:30");
  ok(rutina.porMandar(a(23, 9, 0))?.texto.includes("MIÉRCOLES (DESCANSO)"), "el miércoles sale a las 9:00");
  ok(rutina.textoDelDia(2).includes("mañana descansas"), "el martes avisa que mañana descansa");

  ok(rutina.destino("900000001") === "51900000001@s.whatsapp.net", "agrega el 51 al celular");
  ok(rutina.destino("+51 900 000 001") === "51900000001@s.whatsapp.net", "acepta el número con +51 y espacios");
  ok(rutina.destino("") === null && rutina.destino("12345") === null, "sin número válido no manda");
  for (let d = 0; d < 7; d++) ok(!rutina.textoDelDia(d).includes("undefined"), `el día ${d} está completo`);
});

fs.rmSync(CARPETA, { recursive: true, force: true });
console.log(fallos ? `\n${fallos} FALLAS` : "\nTodo bien");
process.exit(fallos ? 1 : 0);
