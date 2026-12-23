// El buscador de MORA (Registros, Mis cuentas, Buscar en todo, WhatsApp).
// Se corre con: node buscador.prueba.js
const B = require("./buscador");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

const HOY = "2026-12-23"; // miércoles
const regs = [
  { id: 1, fecha: "2026-12-20", hora: "10:00", tipo: "gasto", monto: 50, descripcion: "Gasolina moto" },
  { id: 2, fecha: "2026-12-21", hora: "11:00", tipo: "gasto", monto: 50.1, descripcion: "Almuerzo" },
  { id: 3, fecha: "2026-12-22", hora: "12:00", tipo: "ganancia", monto: 49.9, descripcion: "Bumanguesa delivery" },
  { id: 4, fecha: "2026-12-22", hora: "13:00", tipo: "gasto", monto: 55, descripcion: "IZI Peque Mundo" },
  { id: 5, fecha: "2026-12-23", hora: "09:00", tipo: "gasto", monto: 150, descripcion: "Pago Ana" },
  { id: 6, fecha: "2026-12-15", hora: "09:00", tipo: "gasto", monto: 10, descripcion: "Cambio de billete de 50" },
  { id: 7, fecha: "2026-11-30", hora: "09:00", tipo: "gasto", monto: 70, descripcion: "Jogger Ana" },
  { id: 8, fecha: "2026-12-23", hora: "10:00", tipo: "gasto", monto: 0.5, descripcion: "Bolsa" },
];
const leer = (r) => ({ texto: r.descripcion, monto: r.monto, fecha: r.fecha, hora: r.hora, tipo: r.tipo });
const ids = (lista) => lista.map((x) => x.item.id);
const buscar = (q) => B.buscar(regs, q, { leer, hoy: HOY });

let r = buscar("50");
ok(JSON.stringify(ids(r.cercanos).slice(0, 4)) === "[1,3,2,4]" || JSON.stringify(ids(r.cercanos).slice(0, 4)) === "[1,2,3,4]", "50: primero el exacto y luego los más parecidos (50.10, 49.90, 55)");
ok(r.cercanos[0].exacto && B.textoDiferencia(r.cercanos[1].dif).includes("0.10"), "muestra la diferencia");
ok(ids(r.cercanos).includes(6), "también el que dice 50 en la descripción");
ok(!ids(r.cercanos).includes(5) && ids(r.lejanos).includes(5), "150 y 0.50 quedan en más lejanos, no arriba");
ok(ids(r.lejanos)[0] === 7, "los lejanos también van del más parecido (70) al menos");

r = buscar("ana 50");
ok(ids(r.cercanos).length === 0 && ids(r.lejanos).join() === "7,5", "ana 50: de Ana, por cercanía al 50");
r = buscar("gasolna");
ok(ids(r.cercanos).join() === "1", "con error de dedo: gasolna → Gasolina");
r = buscar("bumangesa");
ok(ids(r.cercanos).join() === "3", "bumangesa → Bumanguesa");
r = buscar("40-60");
ok(ids(r.cercanos).sort().join() === "1,2,3,4", "rango 40-60");
r = buscar("más de 100");
ok(ids(r.cercanos).join() === "5", "más de 100");
r = buscar("menos de 20");
ok(ids(r.cercanos).sort().join() === "6,8", "menos de 20");
r = buscar("ayer");
ok(ids(r.cercanos).sort().join() === "3,4", "ayer");
r = buscar("hoy");
ok(ids(r.cercanos).sort().join() === "5,8", "hoy");
r = buscar("lunes");
ok(ids(r.cercanos).join() === "2", "lunes (el último lunes)");
r = buscar("15/12");
ok(ids(r.cercanos).join() === "6", "15/12");
r = buscar("noviembre");
ok(ids(r.cercanos).join() === "7", "noviembre");
r = buscar("ana noviembre");
ok(ids(r.cercanos).join() === "7", "palabra + mes");
r = buscar("S/ 55");
ok(ids(r.cercanos)[0] === 4, "con S/ adelante");
r = buscar("50,1");
ok(ids(r.cercanos)[0] === 2, "con coma decimal");
r = buscar("");
ok(ids(r.cercanos)[0] === 8 && r.cercanos.length === regs.length, "vacío: todo, lo más nuevo primero");
const t = B.totales(buscar("40-60").cercanos, leer);
ok(t.cantidad === 4 && t.gastos === 155.1 && t.ganancias === 49.9, "totales por tipo");

console.log(fallos ? `\n${fallos} prueba(s) fallaron` : "\nTODO OK");
process.exit(fallos ? 1 : 0);
