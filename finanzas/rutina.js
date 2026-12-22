const { crearAlmacen } = require("./almacenPorUsuario");
const businessDay = require("./businessDay");

// La rutina del día del dueño, que el bot le manda a su número personal de
// WhatsApp a la hora de levantarse. Para cambiar algo de la rutina solo hay
// que tocar las tablas de abajo: el texto se arma solo.
//
// El número NO va en el código: sale de la variable RUTINA_NUMERO de
// Railway. Sin esa variable no se manda nada.

const HORA_TRABAJO = "06:30";
const HORA_DESCANSO = "09:00";
const DIA_DESCANSO = 3; // 0 = domingo ... 3 = miércoles ... 6 = sábado

// Si a esa hora el bot estaba desconectado o reiniciando, la manda igual
// apenas vuelva, pero solo dentro de este rato: la rutina de la mañana no
// sirve de nada a media tarde.
const VENTANA_MIN = 90;

const NOMBRES = ["DOMINGO", "LUNES", "MARTES", "MIÉRCOLES", "JUEVES", "VIERNES", "SÁBADO"];

const CAFE = "1 café con leche (1 cucharita de café, 1 de azúcar, ¼ taza de agua, ¾ de leche)";
const QUESO = "2 panes con 1 tajada de queso cada uno";
const JAMONADA = "2 panes con 1 tajada de jamonada cada uno";
const MERMELADA = "2 panes con 1 cucharita de mantequilla y 1 de mermelada cada uno";

// Lo único que cambia de un día a otro.
const COMIDAS = {
  0: { panes: QUESO, tarde: "2 mandarinas", noche: "1 manzana" },
  1: { panes: QUESO, tarde: "1 plátano palillo", noche: "2 mandarinas" },
  2: { panes: JAMONADA, tarde: "1 manzana", noche: "1 taza de uvas" },
  3: { panes: QUESO, tarde: "1 fruta" },
  4: { panes: QUESO, tarde: "1 plátano palillo", noche: "1 manzana" },
  5: { panes: JAMONADA, tarde: "1 manzana", noche: "2 mandarinas" },
  6: { panes: MERMELADA, tarde: "1 plátano palillo", noche: "1 taza de uvas" },
};

function pasosDeTrabajo(dia) {
  const c = COMIDAS[dia];
  const mananaDescansa = (dia + 1) % 7 === DIA_DESCANSO;
  return [
    ["6:30 am", "Despertar, 1 vaso de agua, tender la cama"],
    ["6:40", "Ducha (10 min)"],
    ["6:50", "Cambiarte"],
    ["7:00", "Preparar desayuno (10 min)"],
    ["7:10", `Desayuno: ${c.panes}, 1 plátano de seda, ${CAFE}`],
    ["7:30", "Lavarte los dientes"],
    ["7:35", "Alistar celular, sencillo y casco. Revisar llantas, frenos, luces y gasolina"],
    ["8:00", "Mensaje a clientes y a trabajar"],
    ["10:30", "1 vaso de agua"],
    ["1:00 pm", "Almuerzo y 1 vaso de agua"],
    ["1:30", "Lavarte los dientes y a trabajar"],
    ["3:00", "Siesta (1 hora)"],
    ["4:00", "Lavarte la cara, 1 vaso de agua, a trabajar"],
    ["5:00", `Mensaje a clientes, ${c.tarde}, último café con leche`],
    ["7:00", "1 vaso de agua"],
    ["9:00", `${c.noche} y 1 vaso de agua`],
    ["1:30 am", "Cerrar y cuadrar pedidos"],
    ["1:45", "Lavarte cara, manos y dientes"],
    ["1:55", "Celular lejos de la cama"],
    ["2:00", mananaDescansa ? "Dormir, mañana descansas" : "Dormir"],
  ];
}

function pasosDeDescanso(dia) {
  const c = COMIDAS[dia];
  return [
    ["9:00 am", "Despertar, 1 vaso de agua, tender la cama"],
    ["9:10", "Ducha (15 min)"],
    ["9:30", `Desayuno: ${c.panes}, 1 plátano de seda, ${CAFE}`],
    ["9:50", "Lavarte los dientes"],
    ["10:00", "Libre"],
    ["1:00 pm", "Almuerzo y 1 vaso de agua"],
    ["1:30", "Lavarte los dientes"],
    ["4:00", `${c.tarde} y 1 vaso de agua`],
    ["7:00", "1 vaso de agua"],
    ["10:15", "1 manzanilla sin azúcar"],
    ["10:40", "Lavarte cara y dientes"],
    ["10:50", "Celular lejos de la cama"],
    ["11:00", "Dormir"],
  ];
}

function textoDelDia(dia) {
  const descansa = dia === DIA_DESCANSO;
  const pasos = descansa ? pasosDeDescanso(dia) : pasosDeTrabajo(dia);
  const titulo = `📋 *RUTINA ${NOMBRES[dia]}${descansa ? " (DESCANSO)" : ""}*`;
  return titulo + "\n\n" + pasos.map(([hora, que]) => `*${hora}* ${que}`).join("\n");
}

function horaDeEnvio(dia) {
  return dia === DIA_DESCANSO ? HORA_DESCANSO : HORA_TRABAJO;
}

function aMinutos(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

// Se guarda en disco para que un reinicio de Railway justo después de
// mandarla no la mande dos veces.
const almacen = crearAlmacen("rutina-data.json", (parsed) => ({
  ultimoEnvio: (parsed && parsed.ultimoEnvio) || null,
}));

// La rutina que toca mandar ahora, o null. Usa el día del CALENDARIO y no
// el día laboral: a las 6:30 el laboral todavía es el de ayer (corta a las
// 7am) y saldría la rutina del día equivocado.
function porMandar(ahora = businessDay.peruAhora()) {
  const fecha = businessDay.fechaLabel(ahora);
  if (almacen.datos().ultimoEnvio === fecha) return null;
  const dia = ahora.getDay();
  const atraso = ahora.getHours() * 60 + ahora.getMinutes() - aMinutos(horaDeEnvio(dia));
  if (atraso < 0 || atraso > VENTANA_MIN) return null;
  return { fecha, texto: textoDelDia(dia) };
}

// El chat de destino, o null si falta la variable o el número no es válido.
// Acepta el celular solo (9 dígitos) o con el 51 adelante, con o sin espacios.
function destino(valor = process.env.RUTINA_NUMERO) {
  const n = String(valor || "").replace(/\D/g, "");
  if (/^9\d{8}$/.test(n)) return `51${n}@s.whatsapp.net`;
  if (/^519\d{8}$/.test(n)) return `${n}@s.whatsapp.net`;
  return null;
}

function mandada(fecha) {
  almacen.datos().ultimoEnvio = fecha;
  almacen.guardar();
}

module.exports = { porMandar, mandada, destino, textoDelDia, horaDeEnvio };
