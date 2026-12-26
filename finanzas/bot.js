// Bot de WhatsApp exclusivo para el grupo GANANCIAS: registro de caja
// chica, consultas financieras y los mensajes automáticos de 7am/3am. No
// tiene nada del bot de delivery (keywords, sectores, cotizaciones): ese
// vive en el proyecto separado, vinculado a otro número de WhatsApp.
const baileysLib = require("@whiskeysockets/baileys");
const baileysVersiones = require("@whiskeysockets/baileys");

// La versión de WhatsApp Web que se anuncia al conectar. Si es vieja,
// WhatsApp corta con 405 "Connection Failure" (1/12/2026: los tres bots).
// Primero se le pregunta a WhatsApp Web la versión actual; la lista de
// Baileys en GitHub queda de respaldo (y si falla, devuelve una vieja sin avisar).
async function versionWhatsApp(log) {
  try {
    const web = await baileysVersiones.fetchLatestWaWebVersion({});
    if (web && web.isLatest && Array.isArray(web.version)) {
      log("Versión de WhatsApp Web: " + web.version.join("."));
      return web.version;
    }
  } catch (_) {}
  const { version } = await baileysVersiones.fetchLatestBaileysVersion();
  log("Versión de WhatsApp Web (respaldo de Baileys): " + version.join("."));
  return version;
}
const makeWASocket = baileysLib.makeWASocket || baileysLib.default;
const { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = baileysLib;
const P = require("pino");
const qrcode = require("qrcode-terminal");
const fs = require("fs");
const path = require("path");
const cashbox = require("./cashbox");
const pushSubscriptions = require("./pushSubscriptions");
const reminders = require("./reminders");
const tasks = require("./tasks");
const businessDay = require("./businessDay");
const productionGoals = require("./productionGoals");
const scheduledExpenses = require("./scheduledExpenses");
const debts = require("./debts");
const shortfalls = require("./shortfalls");
const referenceAccounts = require("./referenceAccounts");
const metasAutomaticas = require("./metasAutomaticas");
const budgetCategories = require("./budgetCategories");
const queryIntents = require("./queryIntents");
const productPrices = require("./productPrices");
const { responderConsultaPrecio } = require("./priceQueries");
const { dataPath, userDataPath } = require("./dataDir");
const contexto = require("./contexto");
const users = require("./users");
const chatConfig = require("./chatConfig");
const custodias = require("./custodias");
const prestamos = require("./prestamos");
const diasLibres = require("./diasLibres");
const deshacerWhatsapp = require("./deshacerWhatsapp");
const cuentasMovil = require("./cuentasMovil");
const busquedaGeneral = require("./busquedaGeneral");
const conteos = require("./conteos");
const rutina = require("./rutina");

// Identificadores propios de la cuenta, para reconocer el chat de
// "mensajes contigo mismo".
//
// WhatsApp puede nombrar al MISMO número de dos formas: el número de
// siempre (@s.whatsapp.net) y el formato nuevo "lid" (@lid). El chat
// propio puede llegar con cualquiera de las dos, y encima Baileys agrega
// un sufijo de dispositivo (":12"). Por eso se comparan solo las partes
// identificadoras, y contra las dos formas: comparar contra una sola era
// lo que hacía que anotar en tus propios mensajes no registrara nada.
function identidadesPropias(bot) {
  const ids = new Set();
  const agregar = (jid) => {
    if (!jid) return;
    ids.add(String(jid).split(":")[0].split("@")[0]);
  };
  agregar(bot.sock?.user?.id);
  agregar(bot.sock?.user?.lid);
  return ids;
}

function esChatPropio(bot, chatId) {
  if (!chatId || chatId.endsWith("@g.us")) return false;
  const destino = String(chatId).split(":")[0].split("@")[0];
  return identidadesPropias(bot).has(destino);
}

// Para ENVIAR al chat propio hay que dar un jid completo; se conserva el
// dominio que reporte WhatsApp en vez de asumir uno.
function jidPropio(bot) {
  const id = bot.sock?.user?.id;
  if (!id) return null;
  const sinDispositivo = String(id).split(":")[0];
  return sinDispositivo.includes("@") ? sinDispositivo : sinDispositivo + "@s.whatsapp.net";
}

// ¿Este chat es el que la cuenta eligió para X uso? Si no eligió ninguno,
// se cae al grupo con el nombre de siempre, para no romperle nada a quien
// ya lo tenía configurado así.
function esChatElegido(bot, chatId, grupoActual, elegido, nombrePorDefecto) {
  if (elegido === chatConfig.YO_MISMO) return esChatPropio(bot, chatId);
  if (elegido) return chatId === elegido;
  return Boolean(grupoActual) && grupoActual.name.trim().toUpperCase() === nombrePorDefecto;
}

// El chat al que el bot le escribe a esta cuenta (avisos y resúmenes).
function chatDeCaja(bot) {
  const { chatCaja } = chatConfig.getConfig();
  if (chatCaja === chatConfig.YO_MISMO) return jidPropio(bot);
  if (chatCaja) return chatCaja;
  const grupo = bot.groups.find((g) => g.name.trim().toUpperCase() === CASHBOX_GROUP_NAME);
  return grupo ? grupo.id : null;
}

// Quita tildes/acentos ("móvil" -> "movil") para que dé igual si el
// mensaje o la frase configurada los llevan o no.
const COMBINING_MARKS = new RegExp("[̀-ͯ]", "g");
function normalizeText(str) {
  return str.normalize("NFD").replace(COMBINING_MARKS, "").toLowerCase();
}

// ¿Estas dos palabras están a UN error de distancia? Cuenta como un
// error: una letra de más, una de menos, una cambiada, o dos letras
// volteadas (que es el dedazo típico al escribir rápido).
function aUnErrorDe(palabra, objetivo) {
  const a = normalizeText(String(palabra || ""));
  const b = normalizeText(String(objetivo || ""));
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;

  // Dos letras volteadas: "menso" por "menos".
  if (a.length === b.length) {
    const distintas = [];
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) distintas.push(i);
      if (distintas.length > 2) return false;
    }
    if (distintas.length === 1) return true; // una letra cambiada
    if (distintas.length === 2) {
      const [i, j] = distintas;
      return j === i + 1 && a[i] === b[j] && a[j] === b[i];
    }
    return false;
  }

  // Una letra de más o de menos.
  const corta = a.length < b.length ? a : b;
  const larga = a.length < b.length ? b : a;
  let i = 0;
  let j = 0;
  let saltos = 0;
  while (i < corta.length && j < larga.length) {
    if (corta[i] === larga[j]) {
      i += 1;
      j += 1;
    } else {
      saltos += 1;
      if (saltos > 1) return false;
      j += 1;
    }
  }
  return true;
}

const CASHBOX_GROUP_NAME = "GANANCIAS";
// Grupo donde se anotan a mano los precios de productos y se consultan
// después ("six pack pilsen mas barato"). Igual que el de la caja chica,
// acá el bot SÍ lee los mensajes propios (fromMe): los precios los escribe
// el dueño desde su teléfono.
const PRICES_GROUP_NAME = "PRECIOS GENERAL DE PRODUCTOS";

// ---------- Registro de caja chica ----------
function parseCashboxLine(rawLine) {
  const text = rawLine.trim();
  if (!text) return null;
  const norm = normalizeText(text);

  // EL ORDEN IMPORTA. Primero las sintaxis propias del bot (custodia,
  // deudas, pagos, conteo de caja) y solo después las cuentas de
  // referencia. Al revés, tener configurada una palabra como "debe" o
  // "total" rompía el registro de deudas: "menos 100 Juan debe" se
  // guardaba como anotación en vez de como deuda.

  // Plata de otra persona en custodia (aparte de la caja): solo si el
  // mensaje dice "guardo" además del nombre de alguien de la lista (para
  // no chocar con "Ana debe" / "Ana pago", que son deudas, no custodia).
  // "5 Ana guardo"       -> Ana me deja plata para guardar.
  // "menos 5 Ana guardo" -> le devuelvo / gasta de lo suyo.
  if (/\bguardo\b/.test(norm)) {
    const persona = custodias.personaEnTexto(text);
    const num = text.match(/(\d+(?:\.\d+)?)\s*(mil)?/i);
    if (persona && num) {
      const monto = parseFloat(num[1]) * (num[2] ? 1000 : 1);
      const tipo = /\bmenos\b/.test(norm) ? "custodia_gasto" : "custodia_guardo";
      return { type: tipo, monto, persona, descripcion: text };
    }
  }

  // Antes esto exigía "menos" exacto. Un dedazo —"Menso 48 pizza cena"—
  // se ignoraba EN SILENCIO: el gasto no quedaba en ningún lado y no
  // había forma de enterarse hasta que la caja no cuadraba. Ahora se
  // acepta si está a un error, y se avisa que se corrigió.
  const mPrimeraPalabra = text.match(/^(\S+)\s+(\d+(?:\.\d+)?)\s*(mil)?\s*(.*)$/i);
  let mMenos = null;
  let correccion = null;
  if (mPrimeraPalabra) {
    const escrita = mPrimeraPalabra[1];
    if (normalizeText(escrita) === "menos") {
      mMenos = [null, mPrimeraPalabra[2], mPrimeraPalabra[3], mPrimeraPalabra[4]];
    } else if (aUnErrorDe(escrita, "menos")) {
      mMenos = [null, mPrimeraPalabra[2], mPrimeraPalabra[3], mPrimeraPalabra[4]];
      correccion = { escribiste: escrita, quisiste: "menos" };
    }
  }
  const mMas = mMenos ? null : text.match(/^(\d+(?:\.\d+)?)\s*(mil)?\s*(.*)$/i);
  const montoDe = (m) => parseFloat(m[1]) * (m[2] ? 1000 : 1);

  if (mMenos) {
    const monto = montoDe(mMenos);
    const resto = mMenos[3].trim();
    const restoNorm = normalizeText(resto);

    // "Menos X Nombre debe": Nombre te debe X (no resta de la caja).
    if (/\bdebe\b/.test(restoNorm)) {
      const persona = resto.replace(/\bdebe\b/i, "").trim();
      if (persona) return { type: "deuda_debe", monto, persona, descripcion: resto, correccion };
    }

    // "Menos X falto": diferencia de caja que no cuadró. Sí resta de la
    // caja (como un gasto normal) y además queda en un total aparte.
    if (/\bfalto\b/.test(restoNorm)) {
      return { type: "faltante", monto, descripcion: resto, correccion };
    }
  }

  if (mMas) {
    const monto = montoDe(mMas);
    const descripcion = mMas[3].trim();
    const descNorm = normalizeText(descripcion);

    // "X Nombre pago": salda la deuda de Nombre (no suma a la caja).
    if (/\bpago\b/.test(descNorm)) {
      const persona = descripcion.replace(/\bpago\b/i, "").trim();
      if (persona) return { type: "deuda_pago", monto, persona, descripcion };
    }

    // "1050 caja" o "1050 caja chica" no es una ganancia: es el conteo
    // físico de la caja (ver cashbox.setCaja).
    if (descNorm === "caja" || descNorm === "caja chica") {
      return { type: "caja", monto, descripcion: descNorm };
    }
  }

  // Cuentas de referencia (Yape/Plin/Sip/Efectivo y las que agregue desde
  // el panel). Si la frase nombra una, es una anotación suya: no suma ni
  // resta ni sale en Movimientos. Se guarda con el primer número que
  // traiga, o sin monto si no trae ninguno.
  const cuentaRef = referenceAccounts.matchNombre(norm);
  // "Menos 2842.75 caja cuzco Patrick deuda total": empieza con "menos",
  // así que parece un gasto, pero nombra la anotación "total". Antes se
  // guardaba como anotación en silencio (no restaba de la caja) y el pago
  // de la deuda no aparecía en Gastos. Ahora se pregunta.
  if (cuentaRef && mMenos) {
    return { type: "dudosa_ref", monto: montoDe(mMenos), cuenta: cuentaRef, descripcion: mMenos[3].trim() || text, original: text, correccion };
  }
  if (cuentaRef) {
    const numRef = text.match(/(\d+(?:\.\d+)?)/);
    return { type: "referencia", monto: numRef ? parseFloat(numRef[1]) : 0, cuenta: cuentaRef, descripcion: text };
  }

  // Una cuenta pegada al monto ("9 - 225 Interbank", "20x3 almuerzo"): no
  // se sabe si es una ganancia, un gasto o el saldo de una cuenta. Antes
  // "9 - 225 Interbank" se anotaba como ganancia de S/ 9 sin avisar (pasó
  // el 03/11, con Interbank, que no estaba entre las cuentas). Ahora no se
  // anota y el bot pregunta qué es.
  const generico = mMenos || mMas;
  if (generico && /^[-+x×*/]\s*\d/i.test(generico[3].trim())) {
    const palabras = generico[3]
      .replace(/[-+x×*/]?\s*\d+(?:[.,]\d+)?/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    return {
      type: "dudosa",
      monto: montoDe(generico),
      descripcion: text,
      palabras,
    };
  }

  // Y al final lo genérico.
  if (mMenos) return { type: "gasto", monto: montoDe(mMenos), descripcion: mMenos[3].trim(), correccion };
  if (mMas) return { type: "ganancia", monto: montoDe(mMas), descripcion: mMas[3].trim() };

  return null;
}

// ---------- Las preguntas del bot ----------
// Cada pregunta queda esperando la respuesta (un número) citando el mensaje
// del bot. En memoria: si el bot se reinicia, se avisa que hay que escribirla
// de nuevo. Todas empiezan con 🤔. Tipos:
//   "dudosa"  una línea que no se entendió (1 ganancia, 2 gasto, 3 saldo, 4 nada)
//   "ref"     "menos ..." que nombra una anotación (1 gasto, 2 anotación, 3 nada)
//   "cual"    el gasto se parece a varios pendientes (1..n, o ninguno)
//   "abono"   pagó bastante menos que la cuota (1 abono, 2 completo, 3 no es)
//   "termino" ¿con esto terminó de pagarlo? (1 sí, 2 no)
const PREGUNTA_TTL_MS = 24 * 60 * 60 * 1000;
// Un "2" suelto, sin citar, solo se toma como respuesta si hay una sola
// pregunta abierta y es reciente.
const RESPUESTA_SUELTA_MS = 30 * 60 * 1000;
const INICIO_PREGUNTA = "🤔";
const PIE_PREGUNTA = "Responde este mensaje con el número.";

function fechaCorta(label) {
  return label ? label.slice(8, 10) + "/" + label.slice(5, 7) : "";
}

function textoPregunta(dudosa, anotoLoDemas) {
  const monto = formatSoles(dudosa.monto);
  const lineas = [`${INICIO_PREGUNTA} No anoté «${dudosa.descripcion}»: no sé qué es.`];
  if (anotoLoDemas) lineas.push("Lo demás del mensaje sí lo anoté.");
  lineas.push(`1 = ganancia de ${monto}`, `2 = gasto de ${monto}`);
  if (dudosa.palabras) {
    lineas.push(`3 = saldo de la cuenta «${dudosa.palabras}» (no suma ni resta; la próxima vez lo anoto solo)`);
  }
  lineas.push("4 = nada, ignóralo", PIE_PREGUNTA);
  return lineas.join("\n");
}

function textoPreguntaRef(e, anotoLoDemas) {
  const lineas = [`${INICIO_PREGUNTA} «${e.original}»: ¿es un gasto o una anotación?`];
  if (anotoLoDemas) lineas.push("Lo demás del mensaje sí lo anoté.");
  lineas.push(
    `1 = gasto de ${formatSoles(e.monto)} (resta de la caja)`,
    `2 = anotación en «${e.cuenta}» (no suma ni resta)`,
    "3 = nada, ignóralo",
    PIE_PREGUNTA
  );
  return lineas.join("\n");
}

function textoPreguntaCual(d) {
  const lineas = [`${INICIO_PREGUNTA} «${d.descripcion}» (${formatSoles(d.monto)}): ¿de cuál pendiente es?`];
  d.opciones.forEach((o, i) => lineas.push(`${i + 1} = ${o.label} (${formatSoles(o.monto)})`));
  lineas.push(`${d.opciones.length + 1} = de ninguno, solo el gasto`, "El gasto ya quedó anotado en la caja.", PIE_PREGUNTA);
  return lineas.join("\n");
}

function textoPreguntaAbono(d) {
  return [
    `${INICIO_PREGUNTA} Pagaste ${formatSoles(d.monto)} y lo que toca de «${d.label}» es ${formatSoles(d.debe)}.`,
    `1 = fue un abono: falta ${formatSoles(Math.max(Math.round((d.debe - d.monto) * 100) / 100, 0))}`,
    "2 = pagué completo (vino menos)",
    `3 = no es de «${d.label}», solo el gasto`,
    PIE_PREGUNTA,
  ].join("\n");
}

function textoPreguntaTermino(d) {
  return [
    `${INICIO_PREGUNTA} Pagaste ${formatSoles(d.monto)} a «${d.label}» (la cuota es ${formatSoles(d.cuota)}). ¿Terminaste de pagarlo?`,
    "1 = sí, ya terminé: no me avises más",
    d.conMarca ? "2 = no, fue solo una cuota" : "2 = no, sigue igual",
    PIE_PREGUNTA,
  ].join("\n");
}

function textoDePregunta(p) {
  if (p.tipo === "ref") return textoPreguntaRef(p.datos.entrada, p.datos.anotoLoDemas);
  if (p.tipo === "cual") return textoPreguntaCual(p.datos);
  if (p.tipo === "abono") return textoPreguntaAbono(p.datos);
  if (p.tipo === "termino") return textoPreguntaTermino(p.datos);
  return textoPregunta(p.datos.dudosa, p.datos.anotoLoDemas);
}

// Manda la pregunta citando el mensaje que la originó y la deja esperando.
// "origenId" es el mensaje tuyo: lo que se anote al responder se suma a él,
// así "borra" citándolo borra todo junto.
async function hacerPregunta(bot, chatId, citado, pregunta, origenId) {
  const ahora = Date.now();
  for (const [id, p] of bot.preguntas) if (ahora - p.cuando > PREGUNTA_TTL_MS) bot.preguntas.delete(id);
  const enviado = await enviarMensaje(bot, chatId, { text: textoDePregunta(pregunta) }, citado ? { quoted: citado } : undefined);
  const id = enviado?.key?.id;
  if (id) bot.preguntas.set(id, { chatId, tipo: pregunta.tipo, datos: pregunta.datos, cuando: ahora, origenId: origenId || null });
}

async function preguntarDudosa(bot, chatId, msg, dudosa, anotoLoDemas) {
  const pregunta =
    dudosa.type === "dudosa_ref"
      ? { tipo: "ref", datos: { entrada: dudosa, anotoLoDemas } }
      : { tipo: "dudosa", datos: { dudosa, anotoLoDemas } };
  await hacerPregunta(bot, chatId, msg, pregunta, msg.key?.id);
}

function contextoCitado(msg) {
  const m =
    msg.message?.ephemeralMessage?.message ||
    msg.message?.viewOnceMessage?.message ||
    msg.message?.viewOnceMessageV2?.message ||
    msg.message ||
    {};
  return m.extendedTextMessage?.contextInfo || null;
}

// Cuántas opciones tiene cada pregunta (para avisar si responden otro número).
function opcionesDe(p) {
  if (p.tipo === "dudosa") return p.datos.dudosa.palabras ? 4 : 4;
  if (p.tipo === "ref" || p.tipo === "abono") return 3;
  if (p.tipo === "cual") return p.datos.opciones.length + 1;
  if (p.tipo === "termino") return 2;
  return 4;
}

// Resuelve la respuesta. Devuelve false si ese número no vale para esa
// pregunta; lo que hay que avisar va a res.avisos.
function resolverPregunta(p, n, res) {
  const avisar = (texto, deshacer) => res.avisos.push({ texto, deshacer: deshacer || null });
  const d = p.datos;

  if (p.tipo === "dudosa") {
    const dudosa = d.dudosa;
    const descripcion = dudosa.palabras || dudosa.descripcion;
    if (n === 1) {
      avisar(`✅ Anoté ${formatSoles(dudosa.monto)} de ganancia (${descripcion}).`);
      handleCashboxEntries([{ type: "ganancia", monto: dudosa.monto, descripcion }], null, res);
    } else if (n === 2) {
      avisar(`✅ Anoté ${formatSoles(dudosa.monto)} de gasto (${descripcion}).`);
      handleCashboxEntries([{ type: "gasto", monto: dudosa.monto, descripcion }], null, res);
    } else if (n === 3 && dudosa.palabras) {
      referenceAccounts.addNombre(dudosa.palabras);
      const cuenta = referenceAccounts.matchNombre(normalizeText(dudosa.palabras)) || dudosa.palabras.toLowerCase();
      avisar(`✅ Anoté «${dudosa.descripcion}» en la cuenta ${dudosa.palabras}: no suma ni resta. Desde ahora reconozco esa cuenta sola.`);
      handleCashboxEntries([{ type: "referencia", monto: dudosa.monto, cuenta, descripcion: dudosa.descripcion }], null, res);
    } else if (n === 4) {
      avisar("👍 Listo, no lo anoté.");
    } else {
      return false;
    }
    return true;
  }

  if (p.tipo === "ref") {
    const e = d.entrada;
    if (n === 1) {
      avisar(`✅ Anoté ${formatSoles(e.monto)} de gasto (${e.descripcion}).`);
      handleCashboxEntries([{ type: "gasto", monto: e.monto, descripcion: e.descripcion }], null, res);
    } else if (n === 2) {
      avisar(`📝 Lo anoté en «${e.cuenta}»: no suma ni resta.`);
      handleCashboxEntries([{ type: "referencia", monto: e.monto, cuenta: e.cuenta, descripcion: e.original }], null, res);
    } else if (n === 3) {
      avisar("👍 Listo, no lo anoté.");
    } else {
      return false;
    }
    return true;
  }

  if (p.tipo === "cual") {
    if (n === d.opciones.length + 1) {
      avisar("👍 Listo: quedó solo el gasto, no marqué ningún pendiente.");
      return true;
    }
    const o = d.opciones[n - 1];
    if (!o) return false;
    const a = reminders.analizarPara(o.id, d.descripcion, d.monto);
    if (!a) {
      avisar(`Ese pendiente ya no está. Quedó solo el gasto.`);
      return true;
    }
    aplicarAnalisis(a, { monto: d.monto, gastoId: d.gastoId, descripcion: d.descripcion }, res);
    if (a.tipo === "nada") {
      const r = reminders.getAll().find((x) => x.id === o.id);
      avisar(`«${o.label}» ya está pagado${r && r.pagadoHasta ? " hasta el " + fechaCorta(r.pagadoHasta) : ""}: no marqué nada, quedó solo el gasto.`);
    }
    return true;
  }

  if (p.tipo === "abono") {
    const info = { monto: d.monto, registrado: false, gastoId: d.gastoId, origen: "grupo", vence: d.vence };
    if (n === 1) {
      const h = reminders.registrarAbono(d.reminderId, d.monto, info);
      res.lotes.push(h.lote);
      avisar(
        h.completo
          ? `✅ Con este abono completaste «${d.label}» (cuota del ${fechaCorta(h.vence)}).`
          : `✅ Anoté el abono de ${formatSoles(d.monto)} a «${d.label}». Falta ${formatSoles(h.falta)} para completar la cuota del ${fechaCorta(h.vence)}.`,
        { tipo: "lote", lote: h.lote }
      );
      if (h.prestamoSaldado) avisar(textoPrestamoSaldado(h.prestamoSaldado, d.label), { tipo: "lote", lote: h.lote });
    } else if (n === 2) {
      marcarDesdeGrupo(reminders.getById(d.reminderId), d.vence, 1, info, res, false);
    } else if (n === 3) {
      avisar("👍 Listo: quedó solo el gasto, no marqué ningún pendiente.");
    } else {
      return false;
    }
    return true;
  }

  if (p.tipo === "termino") {
    if (n === 1) {
      const t = reminders.terminarPendiente(d.reminderId);
      avisar(`✅ Listo: «${t.label}» terminado. Ya no te aviso ni cuenta en tu meta.`, {
        tipo: "termino",
        reminderId: d.reminderId,
        fechaFinAntes: t.fechaFinAntes,
      });
    } else if (n === 2) {
      avisar(d.conMarca ? `👍 Listo: fue solo una cuota de «${d.label}», te sigo avisando.` : "👍 Listo, sigue igual.");
    } else {
      return false;
    }
    return true;
  }
  return false;
}

// Devuelve true si el mensaje era la respuesta a una pregunta del bot (y ya
// se resolvió); false si es un mensaje normal.
async function responderPregunta(bot, chatId, msg, rawText) {
  const opcion = String(rawText || "").trim().match(/^([1-9])$/);
  if (!opcion) return false;

  const citado = contextoCitado(msg);
  let id = citado?.stanzaId || null;
  let pendiente = id ? bot.preguntas.get(id) : null;
  if (!id) {
    const abiertas = [...bot.preguntas.entries()].filter(
      ([, p]) => p.chatId === chatId && Date.now() - p.cuando < RESPUESTA_SUELTA_MS
    );
    if (abiertas.length === 1) [id, pendiente] = abiertas[0];
  }

  if (!pendiente) {
    const textoCitado = citado?.quotedMessage?.conversation || citado?.quotedMessage?.extendedTextMessage?.text || "";
    if (!textoCitado.startsWith(INICIO_PREGUNTA)) return false;
    await enviarMensaje(
      bot,
      chatId,
      { text: "Ya no tengo esa pregunta (me reinicié). Escribe de nuevo esa línea como quieras anotarla." },
      { quoted: msg }
    );
    return true;
  }

  const res = nuevoResultado();
  let valida;
  try {
    valida = resolverPregunta(pendiente, Number(opcion[1]), res);
  } catch (err) {
    console.error("No se pudo resolver la respuesta:", err.message);
    await enviarMensaje(bot, chatId, { text: "No pude hacerlo: " + err.message }, { quoted: msg });
    return true;
  }
  if (!valida) {
    await enviarMensaje(bot, chatId, { text: `Responde con un número de la lista (1 a ${opcionesDe(pendiente)}).` }, { quoted: msg });
    return true;
  }

  bot.preguntas.delete(id);
  try {
    await bot.sock.sendMessage(chatId, { react: { text: "✅", key: msg.key } });
  } catch (err) {
    console.error("No se pudo reaccionar a la respuesta:", err.message);
  }
  await enviarResultado(bot, chatId, msg, res, pendiente.origenId);
  return true;
}

// ---------- Deshacer desde WhatsApp (ver deshacerWhatsapp.js) ----------
// "no" citando el aviso "✅ También marqué Junta como pagado" deshace esa
// marca (lo anotado en la caja se queda). "borra" citando tu mensaje borra
// lo que anotó en la caja y desmarca lo que haya marcado.
const PALABRAS_DESHACER = /^(no|borra|borrar|borralo|deshacer|deshaz|deshazlo|anula|anular|anulalo|elimina|eliminar|eliminalo)$/;

function deshacerDesdeWhatsapp(accion) {
  if (accion.tipo === "conteo") {
    const { avisos } = conteos.deshacer(accion.conteoId);
    return "↩️ Listo: deshice el conteo (anotaciones, Mis cuentas, dónde está tu plata y la caja vuelven a como estaban)." + (avisos.length ? ` Ojo: ${avisos.join("; ")}.` : "");
  }
  if (accion.tipo === "lote") {
    let h;
    try {
      h = reminders.deshacerPago(accion.lote);
    } catch (err) {
      return "Ese pago ya estaba deshecho.";
    }
    const cuota = h.deshechos[0]?.vences?.[0];
    return h.deshechos.length > 1
      ? `↩️ Listo: deshice ${h.deshechos.length} pagos de «${h.label}» (también los que vinieron después). Vuelve a estar pendiente. Lo anotado en la caja se queda.`
      : `↩️ Listo: «${h.label}» vuelve a estar pendiente${cuota ? ` (cuota del ${fechaCorta(cuota)})` : ""}. Lo anotado en la caja se queda.`;
  }
  if (accion.tipo === "termino") {
    const r = reminders.reabrirPendiente(accion.reminderId, accion.fechaFinAntes);
    return r ? `↩️ Listo: «${r.label}» sigue activo, te sigo avisando.` : "Ese pendiente ya no está.";
  }
  if (accion.tipo === "mensaje") {
    const desmarcados = [];
    for (const lote of [...(accion.lotes || [])].reverse()) {
      try {
        desmarcados.push(reminders.deshacerPago(lote).label);
      } catch (err) {
        // ya se había deshecho
      }
    }
    const borrados = [];
    for (const id of accion.movimientos || []) {
      const m = cashbox.getMovimientos().find((x) => x.id === id);
      if (m && cashbox.removeMovimientoPorId(id)) borrados.push(`${formatSoles(m.monto)} «${m.descripcion}»`);
    }
    if (!borrados.length && !desmarcados.length) return "No quedaba nada de ese mensaje para borrar.";
    let texto = "↩️ Listo:";
    if (borrados.length) texto += ` borré de la caja ${borrados.join(", ")}.`;
    if (desmarcados.length) texto += ` ${[...new Set(desmarcados)].map((l) => `«${l}»`).join(", ")} vuelve a estar pendiente.`;
    return texto;
  }
  return null;
}

async function responderDeshacer(bot, chatId, msg, rawText) {
  const palabra = normalizeText(String(rawText || "")).replace(/[^a-z ]/g, "").trim();
  if (!PALABRAS_DESHACER.test(palabra)) return false;
  const id = contextoCitado(msg)?.stanzaId;
  const accion = id ? deshacerWhatsapp.obtener(id) : null;
  if (!accion) return false;
  let texto;
  try {
    texto = deshacerDesdeWhatsapp(accion);
  } catch (err) {
    texto = "No pude deshacerlo: " + err.message;
  }
  deshacerWhatsapp.quitar(id);
  if (texto) {
    try {
      await enviarMensaje(bot, chatId, { text: texto }, { quoted: msg });
    } catch (err) {
      console.error("No se pudo confirmar el deshacer:", err.message);
    }
  }
  return true;
}

// Un mensaje puede traer varios movimientos juntos, uno por línea (ej: "menos
// 5 gasolina" y "10 mister" en líneas separadas del mismo mensaje). Cada
// línea se interpreta por separado; las que no matchean se ignoran.
function parseCashboxMessage(rawText) {
  return rawText
    .split("\n")
    .map((linea) => parseCashboxLine(linea))
    .filter(Boolean);
}

function formatSoles(n) {
  return "S/ " + n.toLocaleString("es-PE", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function capitalizar(str) {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

// ---------- Consultas por WhatsApp ----------
// Si el mensaje es una pregunta en lenguaje natural (no un movimiento a
// registrar), el bot responde con datos reales en vez de tratarlo como
// ganancia/gasto. Devuelve null si el texto no matchea ninguna consulta
// conocida (y entonces sigue el camino normal de parseCashboxMessage).
// Tanto las frases que disparan cada consulta como el texto de la
// respuesta son editables desde el panel (ver queryIntents.js).
function aplicarPlantilla(texto, vars) {
  return String(texto || "").replace(/\{(\w+)\}/g, (match, key) => (key in vars ? vars[key] : match));
}

// Para consultas "prefijo" (ej. "cuanto debe {persona}"): el mensaje debe
// EMPEZAR con la frase configurada, y lo que sigue es la variable.
function extraerTrasPrefijo(textoLimpio, frase) {
  if (!textoLimpio.startsWith(frase)) return null;
  const resto = textoLimpio.slice(frase.length).trim().replace(/\?+$/, "").trim();
  return resto || null;
}

// Formatea una lista de pagos pendientes (de reminders.getPagos*) para
// mandarla por WhatsApp: un renglón por pago, con su fecha.
function formatearListaPagos(lista) {
  return lista.map((p) => `${p.label} (${p.fecha}): ${formatSoles(p.monto)}`).join("\n");
}

// "¿Voy bien?": lo que ya se tiene más lo que haría a su ritmo de aquí a
// fin de mes, contra TODO lo que le toca cubrir hasta entonces. Es la misma
// cuenta que la tarjeta "A tu ritmo" del panel (metasAutomaticas).
//
// Antes era otra cuenta aparte: solo restaba lo que vencía hoy o mañana (no
// todo el mes) y le daba por gastable la plata que todavía no había ganado.
// Así el mensaje de las 7am decía "puedes gastar hoy hasta S/ 697" en el
// mismo texto que pedía S/ 110 por día.
function calcularMargen() {
  const metas = metasAutomaticas.calcular();
  const ahorro = metas.detalle.ahorro.total || 0;
  const margen = metas.escenarios.ritmo ? metas.escenarios.ritmo.sobra : metas.tengo - metas.necesito;
  return { metas, ahorro, compromisos: Math.max(metas.necesito - ahorro, 0), margen };
}

function diaDelMes(label) {
  return Number(String(label || "").slice(8, 10)) || label;
}

const NOMBRE_MES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre"];

function ddmm(label) {
  return label ? label.slice(8, 10) + "/" + label.slice(5, 7) : "";
}

// "Para cerrar el mes tranquilo", en texto de WhatsApp. Sale de la misma
// cuenta que la tarjeta de Inicio, así el mensaje y el panel dicen lo mismo.
function textoCierreMes(metas) {
  const e = metas.escenarios;
  const alDia = diaDelMes(metas.hasta);
  const mes = NOMBRE_MES[Number(metas.hasta.slice(5, 7)) - 1] || "el mes";
  const dias = metas.diasHabiles + (metas.diasHabiles === 1 ? " día" : " días") + " de trabajo";
  const sobra = (n) => (n >= 0 ? `te sobran ${formatSoles(n)}` : `te faltan ${formatSoles(Math.abs(n))}`);

  let t =
    `📅 Para cerrar ${mes} tranquilo (${dias})\n` +
    `💵 Tienes: ${formatSoles(metas.tengo)}\n` +
    `🧾 Te toca cubrir: ${formatSoles(metas.necesito)}\n` +
    (metas.cubierto ? `✅ Ya tienes todo cubierto hasta el ${alDia}.\n` : `➖ Te falta juntar: ${formatSoles(metas.falta)}\n`);

  t += "\n";
  if (metas.hoy.esLibre) t += `😴 Hoy descansas: no hay meta de hoy.\n`;
  if (!metas.cubierto) t += `🎯 Lo justo: ${formatSoles(e.justo.porDia)} por día → llegas al ${alDia} sin sobrar nada\n`;
  if (e.minimo) {
    t += `💪 Tu mínimo (${formatSoles(e.minimo.porDia)} por día) → ${sobra(e.minimo.sobra)} al ${alDia}`;
    t += e.minimo.alcanza ? "\n" : `: necesitas al menos ${formatSoles(e.justo.porDia)}\n`;
  }
  if (e.ritmo) t += `📈 A tu ritmo (${formatSoles(e.ritmo.porDia)} por día) → ${sobra(e.ritmo.sobra)} al ${alDia}\n`;

  const atrasados = metas.detalle.atrasados.items || [];
  const hoyVence = (metas.detalle.vencenHoy && metas.detalle.vencenHoy.items) || [];
  if (atrasados.length || hoyVence.length) {
    t += "\n";
    // Uno por línea si son pocos; si son muchos, en una sola para que el
    // mensaje no se vuelva una lista interminable.
    if (atrasados.length <= 3) {
      atrasados.forEach((p) => {
        t += `⚠️ Atrasado: ${p.label} ${formatSoles(p.monto)}${p.fecha ? ` (venció ${ddmm(p.fecha)})` : ""}\n`;
      });
    } else {
      const nombres = atrasados.slice(0, 3).map((p) => p.label).join(", ");
      t += `⚠️ ${atrasados.length} pagos atrasados por ${formatSoles(metas.detalle.atrasados.total)}: ${nombres} y ${atrasados.length - 3} más\n`;
    }
    hoyVence.forEach((p) => {
      t += `📌 Hoy vence: ${p.label} ${formatSoles(p.monto)}\n`;
    });
  }

  if (e.minimo) {
    t +=
      "\n" +
      (metas.gustosPorDia > 0
        ? `💸 Si haces tu mínimo, puedes darte gustos de hasta ${formatSoles(metas.gustosPorDia)} por día sin afectar nada.`
        : `💸 Por ahora no hay margen para gustos: lo que hagas va a lo que tienes que pagar.`);
  }
  return t.trim();
}

function calcularRespuestaConsulta(intent, variable) {
  const campo = (nombre, fallback) => (intent[nombre] ? intent[nombre] : fallback);

  if (intent.id === "deudaPersona") {
    const deuda = debts.getDeuda(variable);
    if (!deuda || deuda.saldo === 0) {
      return aplicarPlantilla(campo("respuestaVacia", "{persona} no te debe nada. ✅"), { persona: capitalizar(variable) });
    }
    return aplicarPlantilla(intent.respuesta, { persona: deuda.label, monto: formatSoles(deuda.saldo) });
  }

  if (intent.id === "quienDebe") {
    const deudas = debts.getDeudas().filter((d) => d.saldo > 0);
    if (deudas.length === 0) return aplicarPlantilla(campo("respuestaVacia", "Nadie te debe nada ahora mismo. ✅"), {});
    const lista = deudas.map((d) => `${d.label}: ${formatSoles(d.saldo)}`).join("\n");
    return aplicarPlantilla(intent.respuesta, { lista });
  }

  if (intent.id === "gastarCategoria") {
    const cat = budgetCategories
      .getAllCategorias()
      .find((c) => c.tipo === "limite" && (normalizeText(c.label).includes(variable) || c.keywords.some((k) => variable.includes(k))));
    if (!cat) return aplicarPlantilla(campo("respuestaSinCategoria", 'No tengo una categoría configurada como "{categoria}".'), { categoria: variable });
    const resumen = budgetCategories.getResumen(cashbox.getMovimientos(), cashbox.getMesActualLabel());
    const info = resumen.find((r) => r.id === cat.id);
    if (info.limite === null) return aplicarPlantilla(campo("respuestaSinLimite", "{categoria} no tiene límite mensual configurado."), { categoria: cat.label });
    return aplicarPlantilla(intent.respuesta, {
      categoria: cat.label,
      gastado: formatSoles(info.gastado),
      limite: formatSoles(info.limite),
      disponible: formatSoles(info.disponible),
    });
  }

  if (intent.id === "gastarHoy") {
    const { metas, ahorro, compromisos, margen } = calcularMargen();
    const lineaAhorro = ahorro > 0 ? ` y tu meta de ahorro (${formatSoles(ahorro)})` : "";

    const vars = {
      caja: formatSoles(metas.tengo),
      pendientes: formatSoles(compromisos),
      lineaAhorro,
      margen: formatSoles(Math.abs(margen)),
    };
    let respuesta =
      margen >= 0 ? aplicarPlantilla(intent.respuesta, vars) : aplicarPlantilla(campo("respuestaFaltante", intent.respuesta), vars);
    // Lo que de verdad contesta "cuánto puedo gastar hoy": lo que sobraría
    // haciendo su mínimo, repartido por día (igual que en Inicio).
    if (metas.escenarios.minimo) {
      respuesta +=
        metas.gustosPorDia > 0
          ? `\n💸 Si haces tu mínimo (${formatSoles(metas.minimoDiario)} por día), puedes gastar en gustos hasta ${formatSoles(metas.gustosPorDia)} por día.`
          : `\n💸 Con tu mínimo (${formatSoles(metas.minimoDiario)} por día) no queda margen para gustos.`;
    }
    return respuesta;
  }

  if (intent.id === "vendiHoy") {
    return aplicarPlantilla(intent.respuesta, { ganancias: formatSoles(cashbox.getToday().ganancias) });
  }

  if (intent.id === "gasteHoy") {
    return aplicarPlantilla(intent.respuesta, { gastos: formatSoles(cashbox.getToday().gastos) });
  }

  if (intent.id === "caja") {
    return aplicarPlantilla(intent.respuesta, { esperado: formatSoles(cashbox.getToday().esperado) });
  }

  if (intent.id === "metaHoy") {
    // La misma meta de hoy que muestra Inicio: lo que ganas hoy es avance,
    // no achica la meta (antes se contaba dos veces).
    const metas = metasAutomaticas.calcular();
    const h = metas.hoy;
    if (h.esLibre) return "😴 Hoy es tu día de descanso: no hay meta de hoy.";
    if (metas.cubierto && h.meta <= 0) return "✅ Ya tienes cubierto todo lo que tienes que pagar hasta fin de mes.";
    if (h.meta <= 0) return aplicarPlantilla(campo("respuestaSinMeta", "No tienes una meta diaria configurada."), {});
    if (h.falta <= 0) {
      return aplicarPlantilla(campo("respuestaCumplida", "¡Ya cumpliste tu meta de hoy! Llevas {ganancias} de {meta}. 🎉"), {
        ganancias: formatSoles(h.ganado),
        meta: formatSoles(h.meta),
      });
    }
    return aplicarPlantilla(intent.respuesta, {
      meta: formatSoles(h.meta),
      ganancias: formatSoles(h.ganado),
      falta: formatSoles(h.falta),
    });
  }

  if (intent.id === "resumenDia") {
    const hoy = cashbox.getToday();
    return aplicarPlantilla(intent.respuesta, {
      ganancias: formatSoles(hoy.ganancias),
      gastos: formatSoles(hoy.gastos),
      total: formatSoles(hoy.total),
      esperado: formatSoles(hoy.esperado),
    });
  }

  if (intent.id === "resumenMes") {
    const mes = cashbox.getMonthSoFar();
    const metas = metasAutomaticas.calcular();
    let respuesta = aplicarPlantilla(intent.respuesta, {
      ganancias: formatSoles(mes.ganancias),
      gastos: formatSoles(mes.gastos),
      neto: formatSoles(mes.ganancias - mes.gastos),
    });
    // "mensual" ya ES lo que falta juntar: antes se le restaba otra vez lo
    // ganado en el mes y el "te faltan" salía más bajo que el real.
    respuesta += metas.cubierto
      ? `\n✅ Ya tienes cubierto todo lo que tienes que pagar hasta fin de mes.`
      : `\n🎯 Para cubrir todo hasta fin de mes te falta juntar ${formatSoles(metas.falta)} (${formatSoles(metas.diaria)} por día).`;
    return respuesta;
  }

  if (intent.id === "faltante") {
    return aplicarPlantilla(intent.respuesta, { total: formatSoles(shortfalls.getTotal()) });
  }

  if (intent.id === "pagosSemana" || intent.id === "pagosQuincena" || intent.id === "pagosMes") {
    const lista =
      intent.id === "pagosSemana"
        ? reminders.getPagosSemana()
        : intent.id === "pagosQuincena"
          ? reminders.getPagosQuincena()
          : reminders.getPagosMesRestante();
    if (lista.length === 0) return aplicarPlantilla(campo("respuestaVacia", "No tienes pagos pendientes. ✅"), {});
    const total = lista.reduce((sum, p) => sum + p.monto, 0);
    return aplicarPlantilla(intent.respuesta, { lista: formatearListaPagos(lista), total: formatSoles(total) });
  }

  if (intent.id === "metaProduccionHoy") {
    const progreso = productionGoals.getProgresoHoy();
    if (!progreso) return aplicarPlantilla(campo("respuestaSinMeta", "No tienes una meta de producción configurada para este mes."), {});
    if (progreso.cumplido) {
      return aplicarPlantilla(campo("respuestaCumplida", intent.respuesta), {
        generadoHoy: formatSoles(progreso.generadoHoy),
        metaHoy: formatSoles(progreso.metaHoy),
        excedenteHoy: formatSoles(progreso.excedenteHoy),
      });
    }
    return aplicarPlantilla(intent.respuesta, {
      metaHoy: formatSoles(progreso.metaHoy),
      generadoHoy: formatSoles(progreso.generadoHoy),
      faltaHoy: formatSoles(progreso.faltaHoy),
    });
  }

  if (intent.id === "faltaSemanaProduccion" || intent.id === "faltaQuincenaProduccion") {
    const config = productionGoals.getMeta(cashbox.getMesActualLabel());
    if (!config) return aplicarPlantilla(campo("respuestaSinMeta", "No tienes una meta de producción configurada para este mes."), {});
    const esQuincena = intent.id === "faltaQuincenaProduccion";
    const meta = config.metaDiariaBase * (esQuincena ? 15 : 7);
    const generado = esQuincena ? cashbox.getQuincenaSoFar().ganancias : cashbox.getWeekSoFar().ganancias;
    const falta = Math.max(meta - generado, 0);
    if (falta === 0) {
      return aplicarPlantilla(campo("respuestaCumplida", "¡Ya cumpliste tu meta! Llevas {generado} de {meta}. 🎉"), {
        generado: formatSoles(generado),
        meta: formatSoles(meta),
      });
    }
    return aplicarPlantilla(intent.respuesta, { generado: formatSoles(generado), meta: formatSoles(meta), falta: formatSoles(falta) });
  }

  if (intent.id === "faltaMesProduccion") {
    const progreso = productionGoals.getProgresoHoy();
    if (!progreso) return aplicarPlantilla(campo("respuestaSinMeta", "No tienes una meta de producción configurada para este mes."), {});
    const generado = progreso.generadoAcumulado + progreso.generadoHoy;
    const falta = Math.max(progreso.metaMensualReferencia - generado, 0);
    if (falta === 0) {
      return aplicarPlantilla(campo("respuestaCumplida", "¡Ya cumpliste tu meta de producción del mes! Llevas {generado} de {meta}. 🎉"), {
        generado: formatSoles(generado),
        meta: formatSoles(progreso.metaMensualReferencia),
      });
    }
    return aplicarPlantilla(intent.respuesta, {
      generado: formatSoles(generado),
      meta: formatSoles(progreso.metaMensualReferencia),
      falta: formatSoles(falta),
    });
  }

  if (intent.id === "ahorradoMes") {
    const mes = cashbox.getMonthSoFar();
    return aplicarPlantilla(intent.respuesta, { ahorrado: formatSoles(mes.ganancias - mes.gastos) });
  }

  if (intent.id === "faltaMeta") {
    const cat = budgetCategories
      .getAllCategorias()
      .find((c) => c.tipo === "meta" && (normalizeText(c.label).includes(variable) || c.keywords.some((k) => variable.includes(k))));
    if (cat) {
      const resumen = budgetCategories.getResumen(cashbox.getMovimientos(), cashbox.getMesActualLabel());
      const info = resumen.find((r) => r.id === cat.id);
      return aplicarPlantilla(intent.respuesta, {
        categoria: cat.label,
        pagado: formatSoles(info.pagado),
        meta: formatSoles(info.meta),
        restante: formatSoles(info.restante),
        porcentaje: Math.round(info.porcentaje * 100),
      });
    }
    const rec = reminders.getAll().find((r) => {
      const label = normalizeText(r.label);
      return label.includes(variable) || variable.includes(label);
    });
    if (rec) {
      return aplicarPlantilla(campo("respuestaRecordatorio", "{label}: {monto}, próximo vencimiento {proxima}."), {
        label: rec.label,
        monto: formatSoles(rec.monto),
        proxima: rec.proxima,
      });
    }
    return aplicarPlantilla(campo("respuestaSinCategoria", 'No encontré ninguna meta ni pago configurado como "{categoria}".'), { categoria: variable });
  }

  if (intent.id === "pagosManana") {
    const lista = reminders.getPagosManana();
    if (lista.length === 0) return aplicarPlantilla(campo("respuestaVacia", "No tienes pagos para mañana. ✅"), {});
    const total = lista.reduce((sum, p) => sum + p.monto, 0);
    return aplicarPlantilla(intent.respuesta, { lista: formatearListaPagos(lista), total: formatSoles(total) });
  }

  if (intent.id === "proyeccionMes") {
    const progreso = productionGoals.getProgresoHoy();
    const mes = cashbox.getMonthSoFar();
    const compromisos = reminders.getComprisosDelMes();
    const gastosProgramados = scheduledExpenses.getProyeccionRestoDeMes(cashbox.getMovimientos());
    let respuesta = aplicarPlantilla(intent.respuesta, {
      ganancias: formatSoles(mes.ganancias),
      gastos: formatSoles(mes.gastos),
      compromisos: formatSoles(compromisos.total),
      gastosProgramados: formatSoles(gastosProgramados.total),
    });
    if (progreso) {
      respuesta += `\n🎯 Meta de producción del mes: ${formatSoles(progreso.metaMensualReferencia)} (llevas ${formatSoles(progreso.generadoAcumulado + progreso.generadoHoy)})`;
    }
    return respuesta;
  }

  if (intent.id === "cumplireMetas") {
    const { margen } = calcularMargen();
    if (margen >= 0) return aplicarPlantilla(intent.respuesta, { margen: formatSoles(margen) });
    return aplicarPlantilla(campo("respuestaFaltante", intent.respuesta), { margen: formatSoles(Math.abs(margen)) });
  }

  if (intent.id === "promedioDiario") {
    const mes = cashbox.getMonthSoFar();
    const { diaActual } = cashbox.getDiasDelMes();
    const promedio = diaActual > 0 ? (mes.ganancias - mes.gastos) / diaActual : 0;
    return aplicarPlantilla(intent.respuesta, { promedio: formatSoles(promedio) });
  }

  if (intent.id === "metaDiariaTodasMetas") {
    const metas = metasAutomaticas.calcular();
    return aplicarPlantilla(intent.respuesta, {
      metaDiariaReal: formatSoles(metas.diaria),
      necesidadFaltante: formatSoles(metas.falta),
    });
  }

  if (intent.id === "gastoMasFuerte") {
    const resumen = budgetCategories.getResumen(cashbox.getMovimientos(), cashbox.getMesActualLabel());
    const conGasto = resumen.filter((r) => r.tipo === "limite" && r.gastado > 0);
    if (conGasto.length === 0) return aplicarPlantilla(campo("respuestaVacia", "Todavía no registraste gastos categorizados este mes."), {});
    const mayor = conGasto.reduce((a, b) => (b.gastado > a.gastado ? b : a));
    return aplicarPlantilla(intent.respuesta, { categoria: mayor.label, monto: formatSoles(mayor.gastado) });
  }

  return null;
}

function responderConsultaFinanciera(rawText) {
  const text = rawText.trim();
  if (!text) return null;
  const norm = normalizeText(text);
  if (!/[a-z]/.test(norm)) return null; // sin letras no puede ser una pregunta
  const textoLimpio = norm.replace(/^¿+/, "").trim();

  for (const intent of queryIntents.getIntents()) {
    if (intent.tipo === "prefijo") {
      for (const frase of intent.frases) {
        const variable = extraerTrasPrefijo(textoLimpio, frase);
        if (variable) return calcularRespuestaConsulta(intent, variable);
      }
    } else if (intent.frases.some((frase) => textoLimpio.includes(frase))) {
      return calcularRespuestaConsulta(intent, null);
    }
  }

  return null;
}

// Registra los movimientos EN SILENCIO (sin responder en el grupo): los
// totales se ven en vivo en el panel. Los únicos mensajes que la caja
// chica manda al grupo son el cierre diario de las 3am, el "buenos días"
// de las 7am y el resumen semanal del domingo.
// Devuelve los avisos que hay que mandar al grupo (hoy solo los de pagos
// pendientes que se marcaron solos); el que llama se encarga de enviarlos.
// idsCreados (opcional): se le empujan los ids de los movimientos de caja
// que se van creando, para poder colgarles la foto de la boleta despues.
// "res" (opcional, ver nuevoResultado): además de los avisos, junta las
// preguntas que hay que hacer y qué se creó/marcó, para poder deshacerlo
// desde WhatsApp. Sin "res" devuelve los avisos como siempre.
function handleCashboxEntries(entradas, idsCreados, res = nuevoResultado()) {
  const anotarId = (id) => {
    if (!id) return;
    if (Array.isArray(idsCreados)) idsCreados.push(id);
    res.movimientos.push(id);
  };
  const avisar = (texto, deshacer) => res.avisos.push({ texto, deshacer: deshacer || null });
  entradas.forEach((entrada) => {
    // Si hubo que corregir un dedazo, se dice. Lo que el bot adivina
    // nunca puede quedar callado: si adivinó mal, tienes que poder verlo.
    if (entrada.correccion) {
      avisar(
        "✏️ Escribiste \"" + entrada.correccion.escribiste + "\" y lo tomé como \"" +
          entrada.correccion.quisiste + "\".\nSi no era eso, responde \"borra\" citando tu mensaje."
      );
    }
    if (entrada.type === "gasto") {
      const gastoId = cashbox.addGasto(entrada.monto, entrada.descripcion);
      anotarId(gastoId);
      // Si ese consumo ya había llegado solo (aviso del banco, ver
      // cuentasMovil.js), se queda este y se borra el automático: no se
      // cuenta dos veces.
      try {
        cuentasMovil.unirGastoEscrito(gastoId, entrada.monto);
      } catch (err) {
        console.error("No se pudo unir el gasto con el aviso del banco:", err.message);
      }
      // Si ese gasto corresponde a un pago pendiente, se marca solo: así da
      // igual anotarlo acá o tocar "Ya pagué" en el panel, los dos lados
      // quedan sincronizados. Si hay dudas (dos parecidos, o pagó menos que
      // la cuota), se pregunta.
      const analisis = reminders.analizarGasto(entrada.descripcion, entrada.monto);
      if (analisis) aplicarAnalisis(analisis, { monto: entrada.monto, gastoId, descripcion: entrada.descripcion }, res);
    } else if (entrada.type === "caja") {
      cashbox.setCaja(entrada.monto);
    } else if (entrada.type === "custodia_guardo") {
      custodias.registrar(entrada.persona, "guardo", entrada.monto, entrada.descripcion);
    } else if (entrada.type === "custodia_gasto") {
      custodias.registrar(entrada.persona, "gasto", entrada.monto, entrada.descripcion);
    } else if (entrada.type === "deuda_debe") {
      debts.addDebt(entrada.persona, entrada.monto, entrada.descripcion);
    } else if (entrada.type === "deuda_pago") {
      debts.payDebt(entrada.persona, entrada.monto, entrada.descripcion);
    } else if (entrada.type === "faltante") {
      // Los dos quedan enlazados por el id del gasto, para poder
      // corregirlos juntos después desde el panel.
      const movimientoId = cashbox.addGasto(entrada.monto, entrada.descripcion);
      anotarId(movimientoId);
      shortfalls.addFaltante(entrada.monto, entrada.descripcion, movimientoId);
    } else if (entrada.type === "referencia") {
      referenceAccounts.addEntrada(entrada.cuenta, entrada.monto, entrada.descripcion);
    } else if (entrada.type === "dudosa" || entrada.type === "dudosa_ref") {
      // No se anota: el bot pregunta qué es (ver responderPregunta).
    } else {
      const movimientoId = cashbox.addGanancia(entrada.monto, entrada.descripcion);
      anotarId(movimientoId);
      // "400 yape credito": la plata entro de verdad y suma en la caja,
      // pero no la generaste trabajando y hay que devolverla. Sin esto la
      // app leia un prestamo como si te hubiera ido bien ese dia.
      if (prestamos.esPrestamo(entrada.descripcion)) {
        const label = prestamos.nombreDesdeDescripcion(entrada.descripcion, prestamos.getPalabras());
        const p = prestamos.abrirOSumar({ label, recibido: entrada.monto, movimientoId });
        avisar(
          "🏦 Anoté que le debes S/ " + p.saldo + " a " + p.label + ".\n" +
            "Si te cobran interés, corrige el total a devolver en el panel (Registros → Lo que debo)."
        );
      }
    }
  });
  return res.avisos.map((a) => a.texto);
}

// Lo que hizo un mensaje (o una respuesta): avisos para el grupo (con lo que
// se puede deshacer citándolos), preguntas pendientes, y los movimientos y
// pagos que creó (para "borra" citando el mensaje).
function nuevoResultado() {
  return { avisos: [], preguntas: [], movimientos: [], lotes: [] };
}

function textoPrestamoSaldado(prestamo, label) {
  return `🎉 ¡Terminaste de pagar ${prestamo}! Ya no te aviso de «${label}» ni cuenta en tu meta.\nSi no era así, responde "no" citando este mensaje.`;
}

// Marca el pendiente con lo que se escribió en el grupo (una o varias
// cuotas) y avisa. Si con ese pago el préstamo quedó en cero, el pendiente
// se terminó solo; si no, y pagó mucho o dijo "total", pregunta si terminó.
function marcarDesdeGrupo(r, vence, cuotas, info, res, preguntarTermino) {
  if (!r) return;
  const avisar = (texto, deshacer) => res.avisos.push({ texto, deshacer: deshacer || null });
  const base = { monto: info.monto, registrado: false, gastoId: info.gastoId, origen: "grupo" };
  let hecho;
  if (cuotas > 1) {
    hecho = reminders.adelantarPagos(r.id, cuotas, base);
    const fechas = hecho.ciclos.map(fechaCorta);
    avisar(
      `✅ También marqué ${hecho.ciclos.length} cuotas de "${r.label}" como pagadas ` +
        `(${fechas.slice(0, -1).join(", ")} y ${fechas[fechas.length - 1]}).` +
        (hecho.siguiente ? `\nNo te vuelvo a avisar hasta el ${fechaCorta(hecho.siguiente)}.` : "") +
        `\nSi no era de "${r.label}", responde "no" citando este mensaje.`,
      { tipo: "lote", lote: hecho.lote }
    );
  } else {
    hecho = reminders.marcarPagado(r.id, { ...base, vence });
    avisar(
      `✅ También marqué "${r.label}" como pagado.\nNo te vuelvo a avisar hasta el próximo vencimiento.` +
        `\nSi no era de "${r.label}", responde "no" citando este mensaje.`,
      { tipo: "lote", lote: hecho.lote }
    );
  }
  if (hecho.lote) res.lotes.push(hecho.lote);
  if (hecho.prestamoSaldado) {
    avisar(textoPrestamoSaldado(hecho.prestamoSaldado, r.label), { tipo: "lote", lote: hecho.lote });
  } else if (preguntarTermino) {
    res.preguntas.push({
      tipo: "termino",
      datos: { reminderId: r.id, label: r.label, monto: info.monto, cuota: r.monto, conMarca: true },
    });
  }
}

// Lo que dijo reminders.analizarGasto/analizarPara: marcar, o preguntar.
function aplicarAnalisis(a, info, res) {
  if (a.tipo === "marcar") {
    marcarDesdeGrupo(a.reminder, a.vence, a.cuotas, info, res, a.preguntarTermino);
  } else if (a.tipo === "cual") {
    res.preguntas.push({
      tipo: "cual",
      datos: {
        descripcion: info.descripcion,
        monto: info.monto,
        gastoId: info.gastoId,
        opciones: a.candidatos.map((c) => ({ id: c.reminder.id, label: c.reminder.label, monto: reminders.deudaDe(c.reminder) })),
      },
    });
  } else if (a.tipo === "abono") {
    res.preguntas.push({
      tipo: "abono",
      datos: { reminderId: a.reminder.id, label: a.reminder.label, monto: info.monto, debe: a.debe, vence: a.vence, gastoId: info.gastoId },
    });
  } else if (a.tipo === "termino") {
    res.preguntas.push({
      tipo: "termino",
      datos: { reminderId: a.reminder.id, label: a.reminder.label, monto: info.monto, cuota: a.reminder.monto, conMarca: false },
    });
  }
}

// Manda los avisos (recordando cuáles se pueden deshacer citándolos), hace
// las preguntas, y anota qué creó el mensaje "origenId" para "borra".
async function enviarResultado(bot, chatId, citado, res, origenId) {
  for (const a of res.avisos) {
    try {
      const enviado = await enviarMensaje(bot, chatId, { text: a.texto });
      if (a.deshacer && enviado?.key?.id) deshacerWhatsapp.guardar(enviado.key.id, a.deshacer);
    } catch (err) {
      console.error("Error al mandar un aviso:", err.message);
    }
  }
  for (const p of res.preguntas) {
    try {
      await hacerPregunta(bot, chatId, citado, p, origenId);
    } catch (err) {
      console.error("No se pudo hacer una pregunta:", err.message);
    }
  }
  if (origenId) deshacerWhatsapp.sumarAMensaje(origenId, res.movimientos, res.lotes);
}

// ---------- Estado y conexión ----------
// ---------- Un bot por cuenta ----------
// Antes había UNA conexión de WhatsApp para todo el servidor. Ahora cada
// cuenta vincula su propio número, así que todo lo que era una variable
// global (el socket, si está conectado, su QR, sus grupos, los mensajes ya
// procesados) pasa a vivir dentro del bot de esa cuenta.
const bots = new Map();

function botDe(userId) {
  if (!bots.has(userId)) {
    bots.set(userId, {
      userId,
      sock: null,
      connected: false,
      qr: null,
      groups: [],
      // Evita responder dos veces el mismo mensaje tras una reconexión.
      // Es por bot: dos cuentas distintas pueden recibir mensajes con el
      // mismo id sin que uno tape al otro.
      mensajesProcesados: new Set(),
      // Hasta que momento ya leyo mensajes (epoch en ms). Se guarda en
      // disco: sin esto, cada reinicio olvidaba todo y la unica defensa
      // contra duplicados era tirar lo que tuviera mas de 5 minutos, que
      // tambien se comia los mensajes reales llegados mientras estuvo caido.
      ultimoVisto: 0,
      vistosSucios: false,
      // Segunda barrera contra que el bot se lea a sí mismo.
      textosEnviados: new Set(),
      // Control de los reintentos al cargar la lista de grupos.
      refreshEnCurso: false,
      ultimoFalloTs: 0,
      // De dónde salió la lista: "whatsapp" (recién pedida), "guardada"
      // (WhatsApp no la dio y se usa la última buena) o null.
      gruposOrigen: null,
      gruposActualizados: null,
      // Grupos por los que se preguntó suelto y WhatsApp no contestó.
      grupoSueltoFallo: new Map(),
      // Líneas que no se entendieron, esperando que se diga qué son:
      // id del mensaje de la pregunta -> { chatId, dudosa, cuando }.
      preguntas: new Map(),
      // Para no repetir el mensaje de las 7am dentro del mismo día.
      lastMorningMessageLabel: null,
    });
    cargarMensajesVistos(bots.get(userId));
  }
  return bots.get(userId);
}

// ---------- Memoria de lo ya leido (sobrevive a los reinicios) ----------
// Antes vivia solo en RAM. Al reiniciar el servicio se perdia, asi que la
// unica proteccion contra reprocesar historia era descartar todo lo de mas
// de 5 minutos. Eso hacia que si el bot estaba caido mas de ese rato, los
// mensajes de la caja chica de ese lapso se perdieran para siempre y en
// silencio. Guardandolo en disco, el dedup por id ya alcanza y se puede
// aceptar lo que llegue atrasado.
const ARCHIVO_VISTOS = "mensajes-vistos.json";

function cargarMensajesVistos(bot) {
  try {
    const raw = JSON.parse(fs.readFileSync(userDataPath(bot.userId, ARCHIVO_VISTOS), "utf8"));
    bot.mensajesProcesados = new Set(Array.isArray(raw.ids) ? raw.ids : []);
    bot.ultimoVisto = Number(raw.ultimoVisto) || 0;
  } catch (err) {
    bot.mensajesProcesados = new Set();
    bot.ultimoVisto = 0;
  }
}

// Una sola escritura chica y solo si hubo cambios. NUNCA dentro del bucle
// de mensajes: eso fue lo que en su momento colgo el bot por 12 segundos.
function guardarMensajesVistos(bot) {
  if (!bot.vistosSucios) return;
  try {
    fs.writeFileSync(
      userDataPath(bot.userId, ARCHIVO_VISTOS),
      JSON.stringify({ ultimoVisto: bot.ultimoVisto, ids: [...bot.mensajesProcesados] })
    );
    bot.vistosSucios = false;
  } catch (err) {
    console.error(`[${bot.userId}] No se pudo guardar la memoria de mensajes:`, err.message);
  }
}

setInterval(() => {
  for (const bot of bots.values()) guardarMensajesVistos(bot);
}, 20 * 1000);

// Las cuentas que tienen bot levantado en este momento.
function botsActivos() {
  return Array.from(bots.values());
}

// Cada cuenta guarda su sesión de WhatsApp en su propia carpeta: son las
// credenciales de SU número y no pueden compartirse.
// ---------- Foto de la boleta ----------
// Si manda una foto CON texto que se entiende como movimiento, la imagen
// se guarda y queda colgada de ese movimiento. Sirve para cuadrar cuando
// algo no coincide: se ve la boleta sin salir del panel.
const MAX_RECIBO_BYTES = 8 * 1024 * 1024;

function recibosDir(userId) {
  const dir = userDataPath(userId, "recibos");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function imagenDelMensaje(msg) {
  const m =
    msg.message.ephemeralMessage?.message ||
    msg.message.viewOnceMessage?.message ||
    msg.message.viewOnceMessageV2?.message ||
    msg.message;
  return m.imageMessage || null;
}

async function guardarRecibo(bot, msg, movimientoIds) {
  if (!movimientoIds.length) return;
  const imagen = imagenDelMensaje(msg);
  if (!imagen) return;
  if (imagen.fileLength && Number(imagen.fileLength) > MAX_RECIBO_BYTES) {
    console.log(`[${bot.userId}] Foto de boleta demasiado grande, no se guarda.`);
    return;
  }
  try {
    const buffer = await baileysLib.downloadMediaMessage(
      msg,
      "buffer",
      {},
      { reuploadRequest: bot.sock.updateMediaMessage }
    );
    if (!buffer || !buffer.length) return;
    const dir = recibosDir(bot.userId);
    // Si el mensaje traia varios movimientos, la misma foto queda colgada
    // de todos: no hay forma de saber a cual de las lineas corresponde.
    for (const id of movimientoIds) {
      fs.writeFileSync(path.join(dir, id + ".jpg"), buffer);
      cashbox.marcarRecibo(id);
    }
    console.log(`[${bot.userId}] Boleta guardada para ${movimientoIds.length} movimiento(s).`);
  } catch (err) {
    // Que falle la descarga no puede tumbar el registro del gasto, que ya
    // quedo hecho arriba.
    console.error(`[${bot.userId}] No se pudo guardar la foto de la boleta:`, err.message);
  }
}

function sessionPathDe(userId) {
  return userDataPath(userId, "session");
}

// Dedup por ID de mensaje (sobrevive a reconexiones porque está fuera de
// startBot) + descarte de mensajes viejos que Baileys reentrega al
// reconectar. NO se filtra por "type": los mensajes que escribe el propio
// dueño desde su teléfono no siempre llegan como "notify".
const MAX_MENSAJES_PROCESADOS = 500;
// Cada cuanto, como mucho, se dibuja el QR en los logs del servidor.
const INTERVALO_LOG_QR_MS = 15 * 60 * 1000; // 15 minutos
function yaFueProcesado(bot, id) {
  if (!id) return false;
  if (bot.mensajesProcesados.has(id)) return true;
  bot.mensajesProcesados.add(id);
  bot.vistosSucios = true;
  if (bot.mensajesProcesados.size > MAX_MENSAJES_PROCESADOS) {
    bot.mensajesProcesados.delete(bot.mensajesProcesados.values().next().value);
  }
  return false;
}

const ANTIGUEDAD_MAXIMA_MS = 5 * 60 * 1000; // 5 minutos
// Tope duro: por mas marcas que haya, nunca revivir historia antiquisima.
const TOPE_HISTORIA_MS = 7 * 24 * 60 * 60 * 1000; // 7 días
// Se relee un poco antes de la ultima marca por si algo llego desordenado;
// repetirlo no hace dano porque el dedup por id lo atrapa.
const MARGEN_RELECTURA_MS = 10 * 60 * 1000; // 10 minutos

function timestampDeMensaje(msg) {
  const raw = msg?.messageTimestamp;
  if (raw === undefined || raw === null) return 0;
  // messageTimestamp puede venir como número o como Long ({low, high}).
  const segundos = typeof raw === "number" ? raw : typeof raw.toNumber === "function" ? raw.toNumber() : Number(raw.low ?? raw);
  if (!Number.isFinite(segundos) || segundos <= 0) return 0;
  return segundos * 1000;
}

function esMensajeViejo(bot, msg) {
  const ms = timestampDeMensaje(msg);
  if (!ms) return false; // sin fecha: se procesa igual
  if (Date.now() - ms > TOPE_HISTORIA_MS) return true;

  // Ya leyo mensajes antes: se acepta todo lo posterior a esa marca. Lo
  // que llego mientras estuvo caido entra igual, que es justo lo que
  // antes se perdia. El dedup por id (ahora guardado en disco) es el que
  // evita registrar dos veces lo mismo.
  if (bot.ultimoVisto > 0) return ms < bot.ultimoVisto - MARGEN_RELECTURA_MS;

  // Sin marca previa (recien vinculado): ventana corta, para no registrar
  // de golpe toda la historia que WhatsApp entrega al escanear el QR.
  return Date.now() - ms > ANTIGUEDAD_MAXIMA_MS;
}

// Manda un mensaje y deja anotado su ID como "ya procesado", para que
// cuando WhatsApp lo devuelva por messages.upsert el bot no lo lea como
// si fuera un mensaje entrante. CRÍTICO acá: el bot escucha también los
// mensajes propios (fromMe) porque el dueño registra la caja desde su
// teléfono con la misma cuenta — sin esta marca, una respuesta que
// contenga una frase de consulta se dispara a sí misma sin parar.
async function enviarMensaje(bot, chatId, contenido, opciones) {
  if (contenido?.text) recordarTextoEnviado(bot, contenido.text);
  const enviado = await bot.sock.sendMessage(chatId, contenido, opciones);
  const idEnviado = enviado?.key?.id;
  if (idEnviado) yaFueProcesado(bot, idEnviado);
  return enviado;
}

// Segunda barrera contra el bucle, por si algún envío no devolviera su ID.
const MAX_TEXTOS_ENVIADOS = 50;
function recordarTextoEnviado(bot, texto) {
  const clave = normalizeText(String(texto || "")).trim();
  if (!clave) return;
  bot.textosEnviados.add(clave);
  if (bot.textosEnviados.size > MAX_TEXTOS_ENVIADOS) {
    bot.textosEnviados.delete(bot.textosEnviados.values().next().value);
  }
}
function esEcoDelBot(bot, texto) {
  const clave = normalizeText(String(texto || "")).trim();
  return Boolean(clave) && bot.textosEnviados.has(clave);
}

// Espera creciente para reintentar si falla la carga de grupos (ej. un
// "rate-overlimit" temporal de WhatsApp por reconectar varias veces
// seguidas): 30s, 1min, 2min. Si para entonces sigue fallando, se deja así
// hasta que se cumpla el "enfriamiento" de abajo. groups.upsert/update
// también disparan esto, así que hace falta el guard: no arrancar una
// cascada nueva si ya hay una en curso, ni tampoco recién fracasó una.
const REINTENTO_GRUPOS_MS = [30000, 60000, 120000];
let refreshEnCurso = false;
let ultimoFalloTs = 0;
const ENFRIAMIENTO_TRAS_FALLO_MS = 5 * 60 * 1000; // 5 minutos

// ---------- La última lista de grupos, guardada ----------
// Si WhatsApp no da la lista de grupos (lo frena un rato tras varias
// reconexiones seguidas), el bot no sabía cuál era GANANCIAS y dejaba pasar
// los mensajes de la caja chica sin decir nada, aunque el panel dijera
// "Conectado". Los grupos casi nunca cambian: se guarda la última lista
// buena de cada cuenta y se usa mientras WhatsApp no conteste.
const ARCHIVO_GRUPOS = "grupos-guardados.json";
const REINTENTO_LARGO_GRUPOS_MS = 10 * 60 * 1000;

function guardarGrupos(bot) {
  try {
    fs.writeFileSync(
      userDataPath(bot.userId, ARCHIVO_GRUPOS),
      JSON.stringify({ guardadoEn: bot.gruposActualizados || Date.now(), grupos: bot.groups })
    );
  } catch (err) {
    console.error(`[${bot.userId}] No se pudo guardar la lista de grupos:`, err.message);
  }
}

// Si no hay lista, usa la guardada. No pisa una lista que ya se tiene.
function usarGruposGuardados(bot) {
  if (bot.groups.length) return;
  try {
    const datos = JSON.parse(fs.readFileSync(userDataPath(bot.userId, ARCHIVO_GRUPOS), "utf8"));
    if (!Array.isArray(datos.grupos) || !datos.grupos.length) return;
    bot.groups = datos.grupos;
    bot.gruposOrigen = "guardada";
    bot.gruposActualizados = datos.guardadoEn || null;
  } catch (err) {
    // Todavía no hay lista guardada: se sigue sin ella.
  }
}

function aplicarListaDeGrupos(bot, groupsMap) {
  bot.groups = Object.values(groupsMap).map((g) => ({ id: g.id, name: g.subject || "(sin nombre)" }));
  bot.gruposOrigen = "whatsapp";
  bot.gruposActualizados = Date.now();
  guardarGrupos(bot);
}

// Llega un mensaje de un grupo que no está en la lista: se le pregunta a
// WhatsApp solo por ese grupo, para saber si es GANANCIAS. Hasta 5 segundos;
// si no contesta, no se vuelve a preguntar por ese grupo durante 10 minutos.
const GRUPO_SUELTO_ESPERA_MS = 5000;
const GRUPO_SUELTO_ENFRIAMIENTO_MS = 10 * 60 * 1000;

async function buscarGrupoSuelto(bot, sock, chatId) {
  if (!chatId || !chatId.endsWith("@g.us")) return null;
  if (Date.now() - (bot.grupoSueltoFallo.get(chatId) || 0) < GRUPO_SUELTO_ENFRIAMIENTO_MS) return null;
  try {
    const meta = await Promise.race([
      sock.groupMetadata(chatId),
      new Promise((_, rechazar) => setTimeout(() => rechazar(new Error("no contestó a tiempo")), GRUPO_SUELTO_ESPERA_MS)),
    ]);
    const grupo = { id: chatId, name: meta?.subject || "(sin nombre)" };
    if (!bot.groups.some((g) => g.id === chatId)) {
      bot.groups = [...bot.groups, grupo];
      guardarGrupos(bot);
    }
    return grupo;
  } catch (err) {
    bot.grupoSueltoFallo.set(chatId, Date.now());
    console.error(`[${bot.userId}] No se pudo saber qué grupo es ${chatId}:`, err.message);
    return null;
  }
}

async function refreshGroups(bot, sock, intento = 0) {
  if (intento === 0) {
    if (bot.refreshEnCurso) return;
    if (Date.now() - bot.ultimoFalloTs < ENFRIAMIENTO_TRAS_FALLO_MS) return;
    bot.refreshEnCurso = true;
  }

  try {
    aplicarListaDeGrupos(bot, await sock.groupFetchAllParticipating());
    bot.refreshEnCurso = false;
  } catch (err) {
    console.error("[" + bot.userId + "] No se pudo obtener la lista de grupos:", err.message);
    if (intento < REINTENTO_GRUPOS_MS.length) {
      const esperaMs = REINTENTO_GRUPOS_MS[intento];
      setTimeout(() => {
        // Solo reintenta si ese socket sigue siendo el vigente de la
        // cuenta: si ya reconectó, el viejo no sirve.
        if (sock === bot.sock) refreshGroups(bot, sock, intento + 1);
      }, esperaMs);
    } else {
      bot.refreshEnCurso = false;
      bot.ultimoFalloTs = Date.now();
      usarGruposGuardados(bot);
      // Antes se rendía acá hasta la próxima reconexión. Ahora sigue
      // probando cada 10 minutos mientras siga conectado.
      setTimeout(() => {
        if (sock === bot.sock && bot.connected) refreshGroups(bot, sock);
      }, REINTENTO_LARGO_GRUPOS_MS);
    }
  }
}

// Revisa cada cierto tiempo si ya son las 3:00am hora Perú (fin del día
// laboral, que va de 7am a 7am) para cerrar el día (y, si el día laboral
// que cierra fue domingo, también la semana). Guarda qué día ya cerró para
// no mandar el mensaje dos veces si esta función corre más de una vez
// dentro del mismo minuto.
async function checkCashboxSchedule(bot) {
  if (!bot.sock || !bot.connected) return;

  const now = businessDay.peruAhora();
  if (now.getHours() !== 3 || now.getMinutes() !== 0) return;

  // A las 3am, businessDayLabel() ya resuelve al día laboral que se está
  // cerrando (el que empezó ayer a las 7am), no al calendario de hoy.
  const hoyLabel = businessDay.businessDayLabel();
  if (cashbox.getLastClosedDay() === hoyLabel) return;

  // La meta de producción que estuvo vigente el día que se está cerrando
  // se calcula ANTES de cerrar (closeDay agrega el cierre de hoy, lo que
  // recalcularía la meta para el día siguiente en vez de la de hoy).
  const mesQueCierra = hoyLabel.slice(0, 7);
  const progresoAntes = productionGoals.getProgresoMes(mesQueCierra);
  // Igual con la meta para cubrir los pagos: la del día que se cierra, con lo
  // que se ganó ese día. Después de cerrar ya sería la de mañana.
  const metaDelDia = metasAutomaticas.calcular().hoy;

  // Se cierra SIEMPRE. El aviso es un extra: si no hay chat configurado o
  // la conexion se cayo, los numeros ya quedaron bien de todas formas.
  const resumenDia = cashbox.closeDay(hoyLabel);
  const chatId = chatDeCaja(bot);
  if (!chatId) return;

  // La meta del día siguiente ya sale recalculada con el cierre de hoy
  // incluido; puede caer en otro mes (ej. cerrar el 31 y empezar el 1).
  const mesSiguiente = businessDay.addDays(hoyLabel, 1).slice(0, 7);
  const progresoSiguiente = productionGoals.getProgresoMes(mesSiguiente);

  let textoDia =
    `📦 Caja chica del día\n\n` +
    `✅ Ganancias: ${formatSoles(resumenDia.ganancias)}\n` +
    `📉 Gastos: ${formatSoles(resumenDia.gastos)}\n` +
    `💰 Total líquido: ${formatSoles(resumenDia.total)}\n` +
    `🧮 Caja inicial: ${formatSoles(resumenDia.caja)}\n` +
    `💵 Efectivo esperado: ${formatSoles(resumenDia.esperado)}`;

  const eraDiaLibre = diasLibres.esLibre(hoyLabel);

  if (progresoAntes && eraDiaLibre) {
    // Lo que haya entrado en su día libre es de más, no una meta cumplida
    // a medias. Retarlo por descansar el día que decidió descansar es la
    // forma más rápida de que deje de mirar la app.
    textoDia +=
      `\n\n😴 Hoy era tu día de descanso, así que no había meta.` +
      (resumenDia.ganancias > 0 ? ` Los ${formatSoles(resumenDia.ganancias)} que hiciste son extra.` : "") +
      `\n📈 Vas en ${formatSoles(progresoAntes.generadoAcumulado + resumenDia.ganancias)} de ${formatSoles(progresoAntes.metaMensualReferencia)} este mes.`;
  } else if (progresoAntes) {
    const cumplioMeta = resumenDia.ganancias >= progresoAntes.metaHoy;
    textoDia +=
      `\n\n🎯 Meta de producción de hoy: ${formatSoles(progresoAntes.metaHoy)} — ${cumplioMeta ? "cumplida ✅" : "no cumplida ⚠️"}\n` +
      `📈 Vas en ${formatSoles(progresoAntes.generadoAcumulado + resumenDia.ganancias)} de ${formatSoles(progresoAntes.metaMensualReferencia)} este mes.`;
  }
  if (!eraDiaLibre && metaDelDia.meta > 0) {
    textoDia +=
      `\n\n🧾 Meta para cubrir tus pagos: ${formatSoles(metaDelDia.meta)} — ` +
      (metaDelDia.falta <= 0 ? "cumplida ✅" : `te faltaron ${formatSoles(metaDelDia.falta)} ⚠️`);
  }
  // Los saldos de sus cuentas (Yape, bancos, tarjetas), si las lleva.
  try {
    textoDia += cuentasMovil.textoSaldos();
  } catch (err) {
    console.error("No se pudieron armar los saldos de las cuentas:", err.message);
  }
  if (diasLibres.esLibre(businessDay.addDays(hoyLabel, 1))) {
    textoDia += `\n🌅 Mañana descansas.`;
  } else if (progresoSiguiente) {
    textoDia += `\n🌅 Meta de mañana: ${formatSoles(progresoSiguiente.metaHoy)}`;
  }

  try {
    await enviarMensaje(bot, chatId, { text: textoDia });
  } catch (err) {
    console.error("Error al mandar el cierre diario de caja chica:", err.message);
  }

  // Si había meta y no se cumplió, avisa por notificación push (aparte del
  // mensaje de WhatsApp de arriba). Con la meta de ESE día: antes se
  // calculaba después de cerrar, o sea la de mañana.
  if (!eraDiaLibre && metaDelDia.meta > 0 && metaDelDia.falta > 0) {
    pushSubscriptions
      .notifyAll({
        title: "📉 No llegaste a la meta de hoy",
        body: `Ganaste ${formatSoles(metaDelDia.ganado)} de tu meta de ${formatSoles(metaDelDia.meta)}.`,
      })
      .catch((err) => console.error("Error al notificar meta diaria no cumplida:", err.message));
  }

  // Domingo = 0. Se revisa el día de la semana del día laboral que se
  // está cerrando (hoyLabel), no el del momento actual (3am ya es lunes).
  // Además del cierre diario, manda el resumen semanal.
  if (businessDay.ymdToUtc(hoyLabel).getUTCDay() === 0 && cashbox.getLastClosedWeek() !== hoyLabel) {
    const resumenSemana = cashbox.closeWeek(hoyLabel);
    const textoSemana =
      `🗓️ Resumen semanal\n\n` +
      `✅ Total ganancias de la semana: ${formatSoles(resumenSemana.ganancias)}\n` +
      `📉 Total gastos de la semana: ${formatSoles(resumenSemana.gastos)}`;
    try {
      await enviarMensaje(bot, chatId, { text: textoSemana });
    } catch (err) {
      console.error("Error al mandar el resumen semanal de caja chica:", err.message);
    }
  }
}

// Revisa cada cierto tiempo si ya son las 7:00am hora Perú (inicio del día
// laboral) para mandar el mensaje de "buenos días": la meta de producción
// de hoy, cuánto falta para completar el mes, cuánto conviene ahorrar hoy
// y cuánto se puede gastar sin afectar los objetivos.
async function checkMorningSchedule(bot) {
  if (!bot.sock || !bot.connected) return;

  const now = businessDay.peruAhora();
  if (now.getHours() !== 7 || now.getMinutes() !== 0) return;

  const hoyLabel = businessDay.businessDayLabel();
  if (bot.lastMorningMessageLabel === hoyLabel) return;

  const chatId = chatDeCaja(bot);
  if (!chatId) return;

  bot.lastMorningMessageLabel = hoyLabel;

  const progreso = productionGoals.getProgresoMes(cashbox.getMesActualLabel());

  // Para cerrar el mes tranquilo: misma cuenta que la tarjeta de Inicio,
  // para que el mensaje y el panel digan siempre lo mismo. Es distinto de
  // la meta de produccion: esa se configura a mano y no sabe nada de lo
  // que se debe.
  const metas = metasAutomaticas.calcular();

  // El saludo usa el nombre de la cuenta: estaba fijo como "Patrick", asi
  // que todos los clientes recibian el saludo del duenno.
  const cuenta = users.getById(bot.userId);
  const saludo = cuenta && cuenta.nombre ? ", " + cuenta.nombre : "";

  let texto = `☀️ Buenos días${saludo}.\n\n` + textoCierreMes(metas) + textoPagosDelDia();

  // La meta de producción solo si la configuró: si no, era una línea que
  // solo decía que no había nada.
  if (progreso) {
    const faltaMes = Math.max(progreso.metaMensualReferencia - progreso.generadoAcumulado, 0);
    texto +=
      `\n\n🏁 Meta de producción de hoy: ${formatSoles(progreso.metaHoy)}` +
      ` (te faltan ${formatSoles(faltaMes)} para la del mes)`;
  }

  try {
    await enviarMensaje(bot, chatId, { text: texto });
  } catch (err) {
    console.error("Error al mandar el mensaje de buenos días:", err.message);
  }
}

setInterval(() => {
  // El cierre del dia NO depende de WhatsApp. Antes solo corria a las 3am
  // en punto y con el bot conectado: si en ese minuto estaba reiniciando,
  // ese dia no cerraba nunca y sus ganancias se le sumaban al dia
  // siguiente. Ahora cualquier cambio de dia laboral lo cierra solo.
  for (const bot of bots.values()) {
    contexto.correrComo(bot.userId, () => {
      try {
        cashbox.asegurarDiaCorriente();
      } catch (err) {
        console.error(`[${bot.userId}] No se pudo cerrar el dia:`, err.message);
      }
    });
  }

  // Los avisos si necesitan conexion.
  botsActivos().forEach((bot) => {
    contexto.correrComo(bot.userId, () => {
      checkCashboxSchedule(bot).catch((err) => console.error(`[${bot.userId}] checkCashboxSchedule:`, err.message));
      checkMorningSchedule(bot).catch((err) => console.error(`[${bot.userId}] checkMorningSchedule:`, err.message));
      checkNightSchedule(bot).catch((err) => console.error(`[${bot.userId}] checkNightSchedule:`, err.message));
      checkCuentasMovil(bot).catch((err) => console.error(`[${bot.userId}] checkCuentasMovil:`, err.message));
      checkRutina(bot).catch((err) => console.error(`[${bot.userId}] checkRutina:`, err.message));
    });
  });
}, 30000);

// ---------- Mis cuentas: alertas, cuadre y respaldo (ver cuentasMovil.js) ----------
const MIME_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function checkCuentasMovil(bot) {
  if (!bot.sock || !bot.connected || bot.revisandoCuentas) return;
  const chatId = chatDeCaja(bot);
  if (!chatId) return;
  bot.revisandoCuentas = true;
  try {
    cuentasMovil.releerPorRevisar();
    cuentasMovil.revisarSalud();
    // Si a su hora no mandó el conteo del día, se le recuerda una vez.
    const recordatorioConteo = conteos.recordatorioPorMandar();
    if (recordatorioConteo) {
      await enviarMensaje(bot, chatId, { text: recordatorioConteo.texto });
      conteos.recordatorioMandado(recordatorioConteo.fecha);
    }
    for (const alerta of cuentasMovil.alertasPorMandar()) {
      const enviado = await enviarMensaje(bot, chatId, { text: alerta.texto });
      cuentasMovil.alertaMandada(alerta.id, enviado?.key?.id);
    }
    const resumen = cuentasMovil.resumenPorMandar();
    if (resumen) {
      const enviado = await enviarMensaje(bot, chatId, { text: resumen.texto });
      cuentasMovil.resumenMandado(enviado?.key?.id, resumen);
    }
    const cuadre = cuentasMovil.cuadrePorMandar();
    if (cuadre) {
      const enviado = await enviarMensaje(bot, chatId, { text: cuadre.texto });
      cuentasMovil.cuadreMandado(enviado?.key?.id, cuadre.saldos);
    }
    const respaldo = cuentasMovil.respaldoPorMandar();
    if (respaldo) {
      const archivo = await cuentasMovil.armarExcel();
      await enviarMensaje(bot, chatId, {
        document: archivo,
        mimetype: MIME_XLSX,
        fileName: `MORA-cuentas-${respaldo.archivo}.xlsx`,
        caption: "📎 Respaldo mensual de Mis cuentas: todos tus movimientos, saldos y cuadres. Guárdalo.",
      });
      cuentasMovil.respaldoMandado(respaldo.clave);
    }
  } finally {
    bot.revisandoCuentas = false;
  }
}

// El respaldo en Excel cuando lo pide desde el panel.
async function mandarRespaldoAlGrupo(userId) {
  const bot = botDe(userId);
  if (!bot.sock || !bot.connected) throw new Error("WhatsApp no está conectado ahora.");
  const chatId = chatDeCaja(bot);
  if (!chatId) throw new Error("No sé a qué chat mandarlo: elige el chat en Ajustes.");
  const archivo = await contexto.correrComo(userId, () => cuentasMovil.armarExcel());
  const hoy = businessDay.businessDayLabel();
  await enviarMensaje(bot, chatId, { document: archivo, mimetype: MIME_XLSX, fileName: `MORA-cuentas-${hoy}.xlsx`, caption: "📎 Respaldo de Mis cuentas." });
}

// ---------- Los pagos del día en el "buenos días" ----------
// Lo atrasado, lo que vence hoy y lo de mañana, para verlo en WhatsApp sin
// abrir la app. "" si no hay nada. Con abonos, lo que falta.
function textoPagosDelDia() {
  const hoy = businessDay.businessDayLabel();
  const manana = businessDay.addDays(hoy, 1);
  const lista = reminders.getPagosEnRango(1);
  const linea = (items) => items.map((p) => `${p.label} ${formatSoles(p.monto)}`).join(" · ");
  const atrasados = lista.filter((p) => p.fecha < hoy);
  const deHoy = lista.filter((p) => p.fecha === hoy);
  const deManana = lista.filter((p) => p.fecha === manana);
  if (!atrasados.length && !deHoy.length && !deManana.length) return "";
  let texto = "\n\n📌 Pagos";
  if (atrasados.length) texto += `\n⚠️ Atrasado: ${linea(atrasados)}`;
  if (deHoy.length) texto += `\n🔴 Hoy vence: ${linea(deHoy)}`;
  if (deManana.length) texto += `\n🟡 Mañana: ${linea(deManana)}`;
  return texto;
}

// ---------- Aviso de las 10 pm si no anotó ganancias ----------
// Un día de trabajo (no libre) sin ninguna ganancia anotada a las 10 pm:
// casi siempre es que se olvidó. Una vez por día, y se apaga en Ajustes.
const HORA_AVISO_NOCHE = 22;
const TEXTO_AVISO_NOCHE = "🌙 Hoy no anotaste ganancias. Si trabajaste, escríbelas antes del cierre de las 3 am.";

function hayQueAvisarSinGanancias(hoyLabel) {
  if (!chatConfig.getConfig().avisoSinGanancias) return false;
  if (diasLibres.esLibre(hoyLabel)) return false;
  return !cashbox.getMovimientos().some((m) => m.fecha === hoyLabel && m.tipo === "ganancia");
}

async function checkNightSchedule(bot) {
  if (!bot.sock || !bot.connected) return;
  const now = businessDay.peruAhora();
  if (now.getHours() !== HORA_AVISO_NOCHE || now.getMinutes() > 5) return;
  const hoyLabel = businessDay.businessDayLabel();
  if (bot.lastNightMessageLabel === hoyLabel) return;
  bot.lastNightMessageLabel = hoyLabel;
  if (!hayQueAvisarSinGanancias(hoyLabel)) return;
  const chatId = chatDeCaja(bot);
  if (!chatId) return;
  try {
    await enviarMensaje(bot, chatId, { text: TEXTO_AVISO_NOCHE });
  } catch (err) {
    console.error("Error al mandar el aviso de las 10 pm:", err.message);
  }
}

// ---------- La rutina del día, a su número personal (ver rutina.js) ----------
// Solo para el dueño: es SU rutina, las otras cuentas no la tienen que
// recibir. Se marca como mandada ANTES de mandar, igual que los mensajes
// programados: mejor perder una que repetirla cada 30 segundos.
async function checkRutina(bot) {
  if (bot.userId !== users.DUENO_ID) return;
  if (!bot.sock || !bot.connected) return;
  const chatId = rutina.destino();
  if (!chatId) return;
  const pendiente = rutina.porMandar();
  if (!pendiente) return;
  rutina.mandada(pendiente.fecha);
  await enviarMensaje(bot, chatId, { text: pendiente.texto });
  pushSubscriptions
    .notifyAll({ title: "📋 Tu rutina de hoy", body: "Ya está en tu WhatsApp." })
    .catch((err) => console.error("Error al notificar la rutina:", err.message));
}

// ---------- Recordatorios de pagos: notificación diaria de las 8am ----------
// Independiente de WhatsApp: cada tanto revisa si hay pagos pendientes y, una
// sola vez por día (a partir de las 8am Perú), manda una notificación push.
// Si el usuario no marca "Ya pagué", al día siguiente a las 8am vuelve a avisar.
function describirDias(dias) {
  if (dias > 1) return `en ${dias} días`;
  if (dias === 1) return "mañana";
  if (dias === 0) return "hoy";
  return "vencido";
}

function chequearRecordatorios() {
  const pendientes = reminders.necesitaNotificar();
  if (!pendientes) return;
  const detalle = pendientes.map((p) => `${p.label} S/ ${p.monto} (${describirDias(p.dias)})`).join(", ");
  pushSubscriptions
    .notifyAll({
      title: "💸 Tenés pagos pendientes",
      body: detalle,
    })
    .then(() => reminders.registrarNotificacion())
    .catch((err) => console.error("Error al notificar recordatorios:", err.message));
}

// Se revisa cada 5 minutos; la lógica interna se asegura de mandar una sola
// notificación por día.
setInterval(() => {
  botsActivos().forEach((bot) => contexto.correrComo(bot.userId, chequearRecordatorios));
}, 5 * 60 * 1000);

// ---------- Tareas sueltas: notificación cada 30 minutos ----------
// A diferencia de los pagos de arriba (una vez al día), una tarea sin
// confirmar sigue avisando cada 30 minutos. Se revisa cada 5 minutos; la
// lógica de tasks.necesitanAviso() filtra cuáles ya llevan 30+ min sin avisar.
function chequearTareas() {
  const pendientes = tasks.necesitanAviso();
  if (pendientes.length === 0) return;
  const detalle = pendientes.map((t) => t.texto).join(", ");
  pushSubscriptions
    .notifyAll({
      title: "🗒️ Tienes tareas pendientes",
      body: detalle,
    })
    .then(() => tasks.registrarAviso(pendientes.map((t) => t.id)))
    .catch((err) => console.error("Error al notificar tareas:", err.message));
}

setInterval(() => {
  botsActivos().forEach((bot) => contexto.correrComo(bot.userId, chequearTareas));
}, 5 * 60 * 1000);

function extractText(msg) {
  // Si el chat tiene mensajes que desaparecen (o es "ver una vez"), el texto
  // real viene envuelto adentro y no directo en msg.message.
  const m =
    msg.message.ephemeralMessage?.message ||
    msg.message.viewOnceMessage?.message ||
    msg.message.viewOnceMessageV2?.message ||
    msg.message;

  return m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || "";
}

async function logoutBot(userId) {
  const bot = botDe(userId);
  if (!bot.sock) return;
  try {
    await bot.sock.logout();
  } catch (err) {
    console.error("Error al cerrar sesión:", err.message);
  }
}

// Antes se reconectaba AL INSTANTE y sin límite. Cuando WhatsApp está
// rechazando la conexión (rate limit tras varios intentos seguidos), eso
// se volvía un bucle: cerrar → reconectar → cerrar → reconectar... Cada
// intento empeoraba el bloqueo y lo alargaba. Ahora cada reintento
// seguido espera más, y el contador se reinicia al volver a conectar.
// Si WhatsApp sigue rechazando (405 "Connection Failure": bloqueo temporal
// del servidor), insistir cada minuto lo alarga: se espera hasta 5 minutos.
const ESPERA_RECONEXION_MS = [1000, 2000, 5000, 15000, 30000, 60000, 120000, 300000];

function programarReconexion(bot, motivo) {
  if (bot.reconexionProgramada) return; // ya hay una en camino: no encimar otra
  bot.reconexionProgramada = true;
  const intentos = bot.intentosReconexion || 0;
  const espera = ESPERA_RECONEXION_MS[Math.min(intentos, ESPERA_RECONEXION_MS.length - 1)];
  bot.intentosReconexion = intentos + 1;
  console.log(`[${bot.userId}] ${motivo} Reintentando en ${Math.round(espera / 1000)}s...`);
  setTimeout(() => {
    bot.reconexionProgramada = false;
    startBot(bot.userId).catch((err) => console.error(`[${bot.userId}] Error al reconectar:`, err.message));
  }, espera);
}

// ---------- Lo pendiente que WhatsApp entrega al conectar ----------
// Al conectar, WhatsApp manda lo que quedó pendiente en tandas de 100 y no
// manda NADA más (ni los mensajes nuevos) hasta que cada cosa de la tanda
// esté confirmada. Desde fines de noviembre de 2026 los estados (historias)
// llegan como <status>, que esta versión de Baileys no conoce y nunca
// confirma: la fila quedaba trabada para siempre, cada ~50 min WhatsApp
// cortaba con "Stream Errored (ack)", y los mensajes del grupo de la caja
// no llegaban. Acá se confirman esos estados (no se usan para nada) y, si la
// fila se queda quieta sin haber terminado, se pide la tanda siguiente.
const PAUSA_TANDA_MS = 4000;
// Lo que esta versión de Baileys sabe procesar de lo pendiente (y confirma).
const TIPOS_DE_BAILEYS = new Set(["message", "receipt", "notification", "call"]);
// Lo que llega en vivo y Baileys ya maneja (o que no lleva confirmación).
const TIPOS_CONOCIDOS = new Set([
  "message", "receipt", "notification", "call", "status", "iq", "ib", "ack", "presence",
  "chatstate", "success", "failure", "stream:error", "xmlstreamend", "notice",
]);
function atenderPendientesDeWhatsApp(bot, sock) {
  const ws = sock.ws;
  if (!ws?.on || typeof sock.sendNode !== "function") return;
  let terminado = false;
  let ultimo = 0;
  let recibidos = 0;
  let tandasPedidas = 0;
  const porTipo = {};
  const avisados = new Set();

  const confirmar = (node) => {
    const a = node.attrs || {};
    const attrs = { id: a.id, to: a.from, class: node.tag };
    if (a.participant) attrs.participant = a.participant;
    if (a.type) attrs.type = a.type;
    sock.sendNode({ tag: "ack", attrs }).catch(() => {});
  };

  // Todo lo que llega pasa por acá (antes de que Baileys lo reparta).
  ws.on("frame", (node) => {
    if (!node || node instanceof Uint8Array || !node.tag) return;
    const a = node.attrs || {};
    const pendiente = a.offline !== undefined;
    if (pendiente) {
      ultimo = Date.now();
      recibidos += 1;
      porTipo[node.tag] = (porTipo[node.tag] || 0) + 1;
    }
    if (!a.id || !a.from) return;
    // Los estados: esta versión de Baileys no los conoce.
    // Y cualquier cosa NUEVA que WhatsApp empiece a mandar mañana: si no se
    // confirma, la fila se traba igual que con los estados. Se confirma y
    // queda anotado en el registro, una vez por tipo.
    const nuevo = pendiente ? !TIPOS_DE_BAILEYS.has(node.tag) : !TIPOS_CONOCIDOS.has(node.tag);
    if (node.tag !== "status" && !nuevo) return;
    confirmar(node);
    if (node.tag !== "status" && !avisados.has(node.tag)) {
      avisados.add(node.tag);
      console.log(`[${bot.userId}] WhatsApp mandó algo que no conozco ("${node.tag}"): lo confirmé para que no se trabe la fila.`);
    }
  });

  ws.on("CB:ib,,offline", () => {
    if (terminado) return;
    terminado = true;
    console.log(`[${bot.userId}] WhatsApp terminó de entregar lo pendiente (${recibidos} cosas, ${tandasPedidas} tandas extra).`);
  });

  const reloj = setInterval(() => {
    if (terminado || !(sock === bot.sock)) return clearInterval(reloj);
    if (!ultimo || Date.now() - ultimo < PAUSA_TANDA_MS) return;
    ultimo = 0; // se vuelve a pedir solo cuando llegue algo de la tanda nueva
    tandasPedidas += 1;
    if (tandasPedidas === 1 || tandasPedidas % 10 === 0) {
      console.log(`[${bot.userId}] Pidiendo a WhatsApp más pendientes (tanda ${tandasPedidas + 1}, van ${recibidos}).`);
    }
    sock
      .sendNode({ tag: "ib", attrs: {}, content: [{ tag: "offline_batch", attrs: { count: "100" } }] })
      .catch(() => {});
  }, 1000);
  reloj.unref?.();

  // Si a los 3 minutos de conectar WhatsApp no terminó de entregar lo
  // pendiente, algo nuevo lo está trabando: queda escrito en el registro con
  // qué llegó, para encontrarlo al toque.
  const vigia = setTimeout(() => {
    if (terminado || !(sock === bot.sock) || !recibidos) return;
    console.log(`[${bot.userId}] ⚠️ WhatsApp no termina de entregar lo pendiente (van ${recibidos}: ${JSON.stringify(porTipo)}). Puede haber algo nuevo que no se confirma.`);
  }, 3 * 60 * 1000);
  vigia.unref?.();
}

async function startBot(userId) {
  const bot = botDe(userId);
  usarGruposGuardados(bot); // mientras conecta, ya reconoce sus grupos
  const sessionPath = sessionPathDe(userId);
  const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
  const version = await versionWhatsApp((m) => console.log(`[${userId}] ${m}`));

  const sock = makeWASocket({
    version,
    auth: state,
    // Diagnóstico (2/12): los avisos y errores internos de WhatsApp van al
    // registro. Con "silent" no se veía por qué dejaron de llegar mensajes.
    logger: P({ level: process.env.MORA_LOG_WHATSAPP || "warn" }),
  });

  bot.sock = sock;
  atenderPendientesDeWhatsApp(bot, sock);

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", (update) => {
    // Un socket viejo sigue emitiendo eventos un rato después de que ya se
    // creó el nuevo. Si no se ignoran, el "close" del viejo dispara OTRA
    // reconexión en paralelo: terminan dos sockets vivos peleándose la
    // misma sesión, y WhatsApp corta los dos.
    if (sock !== bot.sock) return;

    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      // El QR siempre queda disponible para el panel, que es donde de
      // verdad se escanea. Al log solo se manda cada tanto: una cuenta que
      // nunca vincula lo regenera sin parar y tapaba por completo los
      // mensajes utiles, que es lo que impidio ver este problema antes.
      bot.qr = qr;
      const ahoraQr = Date.now();
      if (ahoraQr - (bot.ultimoQrLog || 0) > INTERVALO_LOG_QR_MS) {
        bot.ultimoQrLog = ahoraQr;
        console.log(`\n[${userId}] Escanea este código QR con WhatsApp (Dispositivos vinculados):\n`);
        qrcode.generate(qr, { small: true });
      }
    }

    if (connection === "close") {
      bot.connected = false;
      // No se vacía: se queda con la última lista buena (guardada en disco).
      if (bot.gruposOrigen === "whatsapp") bot.gruposOrigen = "guardada";
      usarGruposGuardados(bot);
      const codigo = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = codigo !== DisconnectReason.loggedOut;
      // El código y el motivo de WhatsApp: sin esto, "Conexión cerrada" no
      // dice si fue la red, una sesión vieja, otro dispositivo o un bloqueo.
      const detalle = String(lastDisconnect?.error?.message || "").slice(0, 100);

      if (shouldReconnect) {
        programarReconexion(bot, `Conexión cerrada (${codigo || "sin código"}${detalle ? `: ${detalle}` : ""}).`);
      } else {
        console.log(`[${userId}] Sesión cerrada. Generando un nuevo QR para vincular...`);
        fs.rmSync(sessionPath, { recursive: true, force: true });
        bot.intentosReconexion = 0; // está esperando el QR: sin castigo de espera
        programarReconexion(bot, "Sesión cerrada.");
      }
    } else if (connection === "open") {
      bot.connected = true;
      bot.qr = null;
      bot.intentosReconexion = 0; // conectó bien: la próxima caída empieza de nuevo en 1s
      console.log(`[${userId}] Bot de FINANZAS conectado a WhatsApp correctamente.`);
      refreshGroups(bot, sock);
    }
  });

  // Mantiene la lista de grupos al día si se crean, editan o el bot se une/sale de uno.
  sock.ev.on("groups.upsert", () => refreshGroups(bot, sock));
  sock.ev.on("groups.update", () => refreshGroups(bot, sock));

  // Solo escucha el grupo GANANCIAS: registro de caja chica y consultas
  // financieras. Todo lo demás (otros grupos, cotizaciones, keywords) no
  // existe en este bot — vive en el proyecto de delivery, aparte.
  sock.ev.on("messages.upsert", ({ messages, type }) =>
    contexto.correrComo(userId, () => {
      // Diagnóstico (1/12): qué entrega WhatsApp, hasta 40 por arranque.
      bot.logEntrada = (bot.logEntrada || 0) + 1;
      if (bot.logEntrada <= 40) {
        const m0 = messages[0] || {};
        console.log(
          `[${userId}] Entrada de WhatsApp: ${messages.length} (${type}) chat ${m0.key?.remoteJid} propio=${Boolean(m0.key?.fromMe)} contenido=${Boolean(m0.message)} "${m0.message ? extractText(m0).slice(0, 25) : ""}"`
        );
      }
      // Para la bitacora: esto entro por un mensaje de WhatsApp.
      contexto.marcarOrigen("whatsapp");
      return procesarMensajes(bot, messages);
    })
  );

  return sock;
}

async function procesarMensajes(bot, messages) {
  {
    for (const msg of messages) {
      // Cada mensaje es un cambio aparte en el historial (para deshacerlo solo).
      contexto.nuevoGrupo();
      if (!msg?.message) {
        // Un mensaje que WhatsApp entregó sin poder leerse (cifrado: pasa
        // al vincular de nuevo, hasta que el celular comparte las llaves).
        // Antes se saltaba en silencio: ahora queda constancia.
        if (msg?.key?.remoteJid?.endsWith("@g.us") || msg?.key?.fromMe) {
          console.log(
            `[${bot.userId}] Llegó un mensaje que no se pudo leer (chat ${msg?.key?.remoteJid}, tipo ${msg?.messageStubType ?? "?"} ${(msg?.messageStubParameters || []).join(" ").slice(0, 60)}).`
          );
        }
        continue;
      }
      // Dos protecciones contra responder dos veces lo mismo tras una
      // reconexión: no procesar un ID ya visto, y descartar lo que sea
      // historial viejo. NO se filtra por "type" porque los mensajes que
      // escribe el propio dueño (los de la caja chica) no siempre llegan
      // como "notify".
      if (yaFueProcesado(bot, msg.key.id)) continue;
      if (esMensajeViejo(bot, msg)) {
        // Se deja constancia: si algo se descarta, que no sea en silencio.
        console.log(`[${bot.userId}] Descarté un mensaje por viejo: "${extractText(msg).trim().slice(0, 40)}"`);
        continue;
      }

      // Marca hasta donde se leyo. Es lo que permite que, tras un reinicio,
      // se acepte lo que haya llegado mientras el bot estuvo caido.
      const tsMensaje = timestampDeMensaje(msg);
      if (tsMensaje > bot.ultimoVisto) {
        bot.ultimoVisto = tsMensaje;
        bot.vistosSucios = true;
      }

      const chatId = msg.key.remoteJid;
      // Ya no se exige que sea un grupo: una cuenta puede elegir anotar en
      // sus propios mensajes, que es lo más cómodo si trabaja sola.
      const grupoActual = bot.groups.find((g) => g.id === chatId) || (await buscarGrupoSuelto(bot, bot.sock, chatId));
      const { chatCaja, chatPrecios } = chatConfig.getConfig();
      const esCajaChica = esChatElegido(bot, chatId, grupoActual, chatCaja, CASHBOX_GROUP_NAME);
      const esPrecios = esChatElegido(bot, chatId, grupoActual, chatPrecios, PRICES_GROUP_NAME);

      // Diagnóstico acotado: si la cuenta eligió anotar en sus propios
      // mensajes y llega uno suyo en un chat que NO es grupo pero tampoco
      // reconocimos como propio, se deja constancia de con qué
      // identificador vino. Es la única forma de ver qué formato usa
      // WhatsApp en ese teléfono sin poder reproducirlo acá.
      if (!esCajaChica && chatCaja === chatConfig.YO_MISMO && msg.key.fromMe && !chatId.endsWith("@g.us")) {
        console.log(
          `[${bot.userId}] Mensaje propio no reconocido. Llegó de "${chatId}"; esperaba alguno de: ${[...identidadesPropias(bot)].join(", ") || "(ninguno)"}`
        );
      }

      if (!esCajaChica && !esPrecios) {
        // Diagnóstico: un mensaje suyo en un grupo que no es el de la caja.
        if (msg.key.fromMe && chatId.endsWith("@g.us") && /^\s*(menos|mas|más|\d)/i.test(extractText(msg))) {
          console.log(`[${bot.userId}] Mensaje en un grupo que no es el de la caja (${chatId}, "${grupoActual?.name || "?"}"): no se anota.`);
        }
        continue;
      }

      const rawText = extractText(msg).trim();
      if (esEcoDelBot(bot, rawText)) continue; // es una respuesta que mandó el propio bot

      // ---------- Grupo de precios de productos ----------
      // Dos usos en el mismo grupo, sin ambigüedad: si arranca con un
      // número es un precio para guardar; si no, puede ser una consulta.
      if (esPrecios) {
        const precio = productPrices.parsePriceLine(rawText);
        if (precio) {
          productPrices.add(precio.precio, precio.descripcion);
          try {
            // Confirma con una reacción en vez de un mensaje, para no
            // llenar el grupo de respuestas del bot.
            await bot.sock.sendMessage(chatId, { react: { text: "✅", key: msg.key } });
          } catch (err) {
            console.error("No se pudo reaccionar al precio guardado:", err.message);
          }
          continue;
        }

        const respuestaPrecio = responderConsultaPrecio(rawText);
        if (respuestaPrecio) {
          try {
            await enviarMensaje(bot, chatId, { text: respuestaPrecio });
          } catch (err) {
            console.error("Error al responder consulta de precios:", err.message);
          }
        }
        continue;
      }

      // "buscar 50", "buscar ana", "buscar gasolina ayer": lo más parecido
      // en Registros y en las demás secciones (ver busquedaGeneral.js).
      const pideBuscar = rawText.match(/^\s*(?:buscar|busca|busco)\s+(.+)$/is);
      if (pideBuscar) {
        try {
          await enviarMensaje(bot, chatId, { text: busquedaGeneral.respuestaWhatsApp(pideBuscar[1]) }, { quoted: msg });
        } catch (err) {
          console.error("No se pudo responder la búsqueda:", err.message);
        }
        continue;
      }

      // Respuesta al cuadre de cuentas: "ok" o "interbank 150" citándolo.
      let respuestaCuadre = null;
      try {
        respuestaCuadre = cuentasMovil.responderCuadre(rawText, contextoCitado(msg)?.stanzaId);
      } catch (err) {
        respuestaCuadre = { texto: "No pude ajustar: " + err.message };
      }
      // Respuesta al resumen de consumos no anotados ("2", "1 3") o a
      // "¿Es gasto tuyo?" de un consumo (1 / 2 / 3).
      if (!respuestaCuadre) {
        const otraPreguntaAbierta = [...bot.preguntas.values()].some((p) => p.chatId === chatId && Date.now() - p.cuando < RESPUESTA_SUELTA_MS);
        const citadoId = contextoCitado(msg)?.stanzaId;
        try {
          respuestaCuadre =
            cuentasMovil.responderResumen(rawText, citadoId, { permitirSuelto: !otraPreguntaAbierta }) ||
            cuentasMovil.responderConsumo(rawText, citadoId, { permitirSuelto: !otraPreguntaAbierta });
        } catch (err) {
          respuestaCuadre = { texto: "No pude cambiarlo: " + err.message };
        }
      }
      if (respuestaCuadre) {
        try {
          await enviarMensaje(bot, chatId, { text: respuestaCuadre.texto }, { quoted: msg });
        } catch (err) {
          console.error("No se pudo responder el cuadre:", err.message);
        }
        continue;
      }

      const respuestaConsulta = responderConsultaFinanciera(rawText);
      if (respuestaConsulta) {
        try {
          await enviarMensaje(bot, chatId, { text: respuestaConsulta });
        } catch (err) {
          console.error("Error al responder consulta financiera:", err.message);
        }
        continue;
      }

      if (await responderPregunta(bot, chatId, msg, rawText)) continue;
      if (await responderDeshacer(bot, chatId, msg, rawText)) continue;

      // "conteo": la plantilla con sus cuentas, lista para llenar.
      if (/^\s*conteo\s*$/i.test(rawText)) {
        try {
          await enviarMensaje(bot, chatId, { text: conteos.plantilla() }, { quoted: msg });
        } catch (err) {
          console.error("No se pudo mandar la plantilla del conteo:", err.message);
        }
        continue;
      }

      // El conteo: "480 efectivo / 352.13 - 1 yape / … / total 836.8" (ver
      // conteos.js). Pone los saldos en Anotaciones, Mis cuentas, Dónde está
      // tu plata y la caja, y responde con el resumen.
      const lecturaConteo = conteos.leerMensaje(rawText);
      if (lecturaConteo) {
        let conteo = null;
        try {
          conteo = conteos.aplicar(lecturaConteo, { origen: "whatsapp", mensajeId: msg.key?.id });
        } catch (err) {
          console.error("No se pudo anotar el conteo:", err.message);
        }
        if (conteo) {
          try {
            await bot.sock.sendMessage(chatId, { react: { text: "\uD83D\uDCDD", key: msg.key } });
          } catch (err) {
            console.error("No se pudo reaccionar al conteo:", err.message);
          }
          try {
            const enviado = await enviarMensaje(bot, chatId, { text: conteos.respuesta(conteo) }, { quoted: msg });
            const accion = { tipo: "conteo", conteoId: conteo.id };
            deshacerWhatsapp.guardar(msg.key?.id, accion);
            if (enviado?.key?.id) deshacerWhatsapp.guardar(enviado.key.id, accion);
          } catch (err) {
            console.error("No se pudo responder el conteo:", err.message);
          }
        }
        continue;
      }

      const entradas = parseCashboxMessage(rawText);
      if (entradas.length > 0) {
        const dudosas = entradas.filter((e) => e.type === "dudosa" || e.type === "dudosa_ref");
        const normales = entradas.filter((e) => e.type !== "dudosa" && e.type !== "dudosa_ref");
        const idsCreados = [];
        const res = nuevoResultado();
        if (normales.length) handleCashboxEntries(normales, idsCreados, res);
        if (normales.length) await guardarRecibo(bot, msg, idsCreados);
        // Un visto bueno en el mensaje, como en el grupo de precios: sin
        // llenar el chat de respuestas, pero dejando claro qué entró. Si
        // una línea no tiene palomita, no se anotó. Con una línea que no
        // se entendió (o algo que preguntar) va 🤔, y abajo la pregunta. Si
        // todo fue a Anotaciones (no suma ni resta) va 📝: antes también
        // era ✅ y parecía que había entrado a la caja.
        const soloAnotaciones = normales.length > 0 && normales.every((e) => e.type === "referencia");
        const reaccion = dudosas.length || res.preguntas.length ? "\uD83E\uDD14" : soloAnotaciones ? "\uD83D\uDCDD" : "\u2705";
        try {
          await bot.sock.sendMessage(chatId, { react: { text: reaccion, key: msg.key } });
        } catch (err) {
          console.error("No se pudo reaccionar al movimiento anotado:", err.message);
        }
        for (const dudosa of dudosas) {
          try {
            await preguntarDudosa(bot, chatId, msg, dudosa, normales.length > 0);
          } catch (err) {
            console.error("No se pudo preguntar por una línea:", err.message);
          }
        }
        await enviarResultado(bot, chatId, msg, res, msg.key?.id);
      }
    }
  }
}

// El servidor (server.js) necesita mandar mensajes desde afuera del
// listener (ej. desde una ruta de administración), así que se expone una
// función que siempre devuelve el socket actual (no un valor fijo, porque
// currentSock cambia cuando el bot reconecta).
function getSock(userId) {
  return botDe(userId).sock;
}

// Manda un aviso al grupo GANANCIAS desde afuera del listener (lo usa el
// panel al marcar un pago como pagado). Va por enviarMensaje() a propósito:
// así el propio bot no lee su aviso como si fuera una entrada de caja.
// Devuelve false si no hay conexión o el grupo todavía no está cargado.
async function avisarAlGrupo(userId, texto) {
  const bot = botDe(userId);
  if (!bot.sock || !bot.connected) return false;
  const chatId = chatDeCaja(bot);
  if (!chatId) return false;
  await enviarMensaje(bot, chatId, { text: texto });
  return true;
}

// Estado del bot de una cuenta, para que el panel muestre su QR y si está
// conectado. Cada cuenta ve el suyo y nada del de las demás.
function estadoDe(userId) {
  const bot = botDe(userId);
  return {
    connected: bot.connected,
    qr: bot.qr,
    groupsCount: bot.groups.length,
    gruposOrigen: bot.gruposOrigen,
    // ¿Sabe dónde anotar? false = conectado pero sin ver el chat de la caja
    // chica: los mensajes que lleguen ahí no se anotarían.
    veoCaja: bot.connected ? Boolean(chatDeCaja(bot)) : null,
  };
}

// Levanta el bot de cada cuenta que ya tenga su WhatsApp vinculado. Las
// que nunca vincularon no se arrancan solas: su bot se crea recién cuando
// piden el QR desde el panel, para no gastar conexiones al pedo.
function startBotsGuardados() {
  users.getAll().forEach((u) => {
    if (u.activo === false) return;
    if (!fs.existsSync(sessionPathDe(u.id))) return;
    startBot(u.id).catch((err) => console.error(`[${u.id}] No se pudo arrancar el bot:`, err.message));
  });
}

// Chats entre los que la cuenta puede elegir: sus propios mensajes y sus
// grupos. Solo hay lista después de vincular WhatsApp.
function chatsDisponibles(userId) {
  const bot = botDe(userId);
  const propio = jidPropio(bot);
  const lista = propio ? [{ id: chatConfig.YO_MISMO, nombre: "📝 Mis propios mensajes", esYo: true }] : [];
  bot.groups.forEach((g) => lista.push({ id: g.id, nombre: g.name, esYo: false }));
  return lista;
}

module.exports = {
  startBot,
  startBotsGuardados,
  estadoDe,
  logoutBot,
  getSock,
  avisarAlGrupo,
  mandarRespaldoAlGrupo,
  chatsDisponibles,
  // Se exponen para poder probarlos sin levantar WhatsApp.
  parseCashboxLine,
  parseCashboxMessage,
  textoPregunta,
  aUnErrorDe,
  textoCierreMes,
  responderConsultaFinanciera,
  handleCashboxEntries,
  textoPagosDelDia,
  hayQueAvisarSinGanancias,
  atenderPendientesDeWhatsApp,
};
