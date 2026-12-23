// En Baileys v7 makeWASocket puede venir como export con nombre o como
// default según el build (CJS/ESM), así que se toma el que exista.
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
const path = require("path");
const fs = require("fs");
const { positiveKeywords, excludedKeywords, defaultResponse } = require("./keywords");
const excludedNumbers = require("./excludedNumbers");
const dynamicKeywords = require("./dynamicKeywords");
const numberExceptions = require("./numberExceptions");
const soloAutorizados = require("./soloAutorizados");
const resumenDia = require("./resumenDia");
const asistente = require("./asistente");
const pendingQuotes = require("./pendingQuotes");
const quoteConfig = require("./quoteConfig");
const pushSubscriptions = require("./pushSubscriptions");
const mediaTriggers = require("./mediaTriggers");
const groupDelays = require("./groupDelays");
const groupTimeWindows = require("./groupTimeWindows");
const scheduledBroadcasts = require("./scheduledBroadcasts");
const pendingTimeMatches = require("./pendingTimeMatches");
const aiClassifier = require("./aiClassifier");
const aiEjemplos = require("./aiEjemplos");
const aiBlocked = require("./aiBlocked");
const datosReenviados = require("./datosReenviados");
const alertaPedidos = require("./alertaPedidos");
const vozPedidos = require("./vozPedidos");
const { dataPath } = require("./dataDir");
const { sectorSeedByName, specialSeedByName, numberExceptionSeed } = require("./groupSeed");
const {
  getGroupSector,
  isGroupActive,
  getFocusedGroups,
  getResponseDelay,
  hasGroupSector,
  setGroupSector,
  getTimeWindowMinutes,
  getEsperaAutomaticaActiva,
  getAntiguedadMaximaMin,
  isGroupSinRemarcarEfectivo,
  isGroupSectorActiveEfectivo,
  DEFAULT_SECTOR,
  migracionHecha,
  marcarMigracion,
} = require("./sectors");

const MAX_HISTORY = 100;

const SESSION_PATH = dataPath("session");

// Quita tildes/acentos ("móvil" -> "movil", "envía" -> "envia") para que dé
// igual si el mensaje o la palabra clave los llevan o no.
const COMBINING_MARKS = new RegExp("[̀-ͯ]", "g");
function normalizeText(str) {
  return str
    .normalize("NFD")
    .replace(COMBINING_MARKS, "")
    .toLowerCase();
}

// Convierte cada palabra clave en una expresión regular que solo coincide
// al INICIO de una palabra (no si está enterrada en medio de otra palabra).
// Así "ref" detecta "referencia" pero no "prefiero".
const WORD_CHARS = "a-z0-9";
function buildKeywordRegex(rawKeyword) {
  const keyword = normalizeText(rawKeyword.trim());
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const empiezaConLetraONumero = new RegExp(`^[${WORD_CHARS}]`, "i").test(keyword);
  const prefix = empiezaConLetraONumero ? `(?<![${WORD_CHARS}])` : "";
  return new RegExp(prefix + escaped, "i");
}

function buildMatchers(keywordList) {
  return keywordList.map((k) => ({ keyword: k, regex: buildKeywordRegex(k) }));
}

// Se reconstruyen en cada mensaje (no en el arranque) porque las keywords
// globales/excluidas/especiales se pueden agregar o quitar desde el panel
// en cualquier momento.
//
// Las keywords base (keywords.js) respetan las exclusiones como siempre.
// Las que se agregan desde el panel ("Keywords globales") NO se fijan en
// las exclusiones, igual que las especiales por grupo — pero sí siguen
// respetando que el sector/grupo estén activos.
function getBasePositiveMatchers() {
  return buildMatchers(positiveKeywords);
}

function getExtraPositiveMatchers() {
  return buildMatchers(dynamicKeywords.getExtraPositive());
}

// Las de fábrica que se apagaron desde el panel no cuentan.
function getExcludedMatchers() {
  const deFabrica = excludedKeywords.filter((k) => !dynamicKeywords.isBaseExcludedOff(k));
  return buildMatchers([...deFabrica, ...dynamicKeywords.getExtraExcluded()]);
}

// TODAS las palabras excluidas que aparecen en el texto, con dónde están,
// para "Probar una frase": saber qué palabra frena el pedido. Si una está
// dentro de otra más larga en el mismo lugar ("cuanto" en "cuanto sale"),
// queda la larga.
function palabrasExcluidasEn(text) {
  const panel = new Set(dynamicKeywords.getExtraExcluded());
  const encontradas = [];
  for (const { keyword, regex } of getExcludedMatchers()) {
    const r = regex.exec(text);
    if (r) encontradas.push({ keyword, index: r.index, length: r[0].length, origen: panel.has(keyword) ? "panel" : "fabrica" });
  }
  return encontradas.filter(
    (a) => !encontradas.some((b) => b !== a && b.index <= a.index && b.index + b.length >= a.index + a.length && b.length > a.length)
  );
}

// Palabras de relleno que se ignoran al buscar keywords especiales por grupo:
// "hola que hace una compra" se reduce a las palabras importantes ["hola","compra"].
const STOP_WORDS = new Set([
  "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "al", "a", "en", "y", "o", "u",
  "que", "hace", "hacer", "hizo", "es", "son", "era", "fue", "ser", "estar", "esta", "estan", "estas",
  "para", "por", "con", "sin", "se", "su", "sus", "mi", "mis", "tu", "tus", "le", "les", "lo", "me", "te", "nos",
  "ese", "esa", "esos", "esas", "este", "estos", "ya", "no", "si", "mas", "muy", "pero",
  "como", "cuando", "donde", "quien", "cual", "hay", "ha", "he", "has", "han", "va", "van", "voy", "vas",
  "yo", "el", "ella", "ellos", "ellas", "nosotros", "ustedes", "tambien", "solo", "sobre", "entre",
]);

// De una frase deja solo las palabras "importantes" (sin conectores ni palabras de 1 letra).
function getSignificantWords(phrase) {
  return normalizeText(phrase)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

// Búsqueda flexible por palabras: alcanza con que TODAS las palabras
// importantes de la frase aparezcan en el mensaje (en cualquier orden, con
// lo que sea en el medio). Así "hola que hace una compra" también detecta
// "hola quiero una compra en metro" (tiene "hola" y "compra").
function matchPorPalabras(text, frase) {
  const palabras = getSignificantWords(frase);
  if (palabras.length === 0) return null;
  const resultados = palabras.map((w) => buildKeywordRegex(w).exec(text));
  if (!resultados.every(Boolean)) return null;
  const primero = resultados[0];
  return { keyword: frase, index: primero.index, length: primero[0].length };
}

// Las keywords especiales de un grupo: frases propias de ESE grupo que se
// saltan las palabras excluidas, pero respetan los bloqueos de número y que
// el sector/grupo estén activos (eso se chequea más adelante en el flujo).
function buscarKeywordEspecial(text, chatId) {
  for (const frase of dynamicKeywords.getSpecialForGroup(chatId)) {
    const m = matchPorPalabras(text, frase);
    if (m) return m;
  }
  return null;
}

// En estos 3 grupos suelen escribir "venir" apurados y con errores de
// tipeo ("ve ir", "venie", "v3nir", "ven8r"...). En vez de ir agregando
// cada variante a mano, se compara cada palabra del mensaje (y cada par
// de palabras pegadas, por si separan "ve ir") contra "venir" con
// distancia de edición <= 1, así se reconocen también errores que
// todavía no vimos, sin arriesgar falsos positivos con otras palabras
// de 5 letras (que difieren en 2 o más letras de "venir").
const VENIR_FUZZY_GROUPS = new Set([
  "LA BUMANGUESA BOX DELIVERY",
  "AYABACA - BUMANGUESA II",
  "BOLETAS LOCALES",
]);
const PALABRA_VENIR = "venir";

function editDistanceAcotada(a, b, maxDist) {
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const d = [];
  for (let i = 0; i <= a.length; i++) d[i] = [i];
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const costo = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + costo);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + costo);
      }
    }
  }
  return d[a.length][b.length];
}

function buscarVenirTypo(text, grupoActual) {
  const nombre = (grupoActual?.name || "").trim().toUpperCase();
  if (!VENIR_FUZZY_GROUPS.has(nombre)) return null;

  // Se guarda dónde empieza cada palabra para poder marcar el trozo exacto,
  // incluso cuando el candidato sale de juntar dos palabras separadas.
  const tokens = [];
  const re = /[a-z0-9]+/g;
  let t;
  while ((t = re.exec(text)) !== null) tokens.push({ palabra: t[0], index: t.index });

  const candidatos = tokens.map((tk) => ({ ...tk, pegado: false }));
  for (let i = 0; i < tokens.length - 1; i++) {
    const a = tokens[i];
    const b = tokens[i + 1];
    candidatos.push({
      palabra: a.palabra + b.palabra,
      index: a.index,
      length: b.index + b.palabra.length - a.index,
      pegado: true,
    });
  }

  for (const c of candidatos) {
    // Una palabra suelta que ya es "venir" la agarra la keyword normal. Pero
    // si "venir" sale de PEGAR dos palabras ("ve nir"), la keyword normal NO
    // la ve — y ese es justo el caso que hay que cazar acá. Saltarse los dos
    // por igual dejaba pasar "ve nir" sin que nadie respondiera.
    if (!c.pegado && c.palabra === PALABRA_VENIR) continue;
    if (c.palabra.length < 3 || c.palabra.length > 7) continue;
    if (editDistanceAcotada(c.palabra, PALABRA_VENIR, 1) <= 1) {
      return {
        keyword: `venir (typo: "${c.palabra}")`,
        index: c.index,
        length: c.length || c.palabra.length,
      };
    }
  }
  return null;
}

// ---------- Comparación tolerante a letras comidas ----------
// En los grupos de "solo autorizados" el que manda los pedidos ya sabe que
// hay un bot y a veces recorta letras a propósito para que no lo detecte
// ("recojo de client" sin la e, "pendient"). Acá se compara palabra por
// palabra aceptando esos recortes.
//
// Se puede ser generoso SIN riesgo porque en esos grupos el bot ignora a
// todos menos al número autorizado (ver esGrupoSoloAutorizados): un falso
// positivo solo podría venir de esa misma persona.
function palabraSeParece(palabraMensaje, palabraFrase) {
  if (palabraMensaje === palabraFrase) return true;

  // Recortes por el final: "clie" por "cliente", "pendient" por
  // "pendiente". Se exige un mínimo de letras para no confundir palabras
  // cortas entre sí ("de" no debe valer por "delivery").
  const minPrefijo = Math.min(4, palabraFrase.length);
  if (palabraMensaje.length >= minPrefijo && palabraFrase.startsWith(palabraMensaje)) return true;
  if (palabraFrase.length >= minPrefijo && palabraMensaje.startsWith(palabraFrase)) return true;

  // Letras cambiadas o faltantes en el medio: "cliemte", "clinte".
  const tolerancia = palabraFrase.length >= 7 ? 2 : 1;
  return editDistanceAcotada(palabraMensaje, palabraFrase, tolerancia) <= tolerancia;
}

// ---------- Comparación sin espacios ----------
// El de arriba compara palabra por palabra, así que se le escapaba el truco
// de jugar con los espacios: "comprde" (pegar "compra de" comiéndose letras),
// "pendientecompradecliente" (todo junto) o "P E N D I E N T E" (separado).
// Cambiar letras sueltas ya lo aguantaba; los espacios no.
//
// Acá se pega TODO (mensaje y frase) en una sola tira de letras y se busca
// la frase adentro del mensaje aceptando unas pocas letras de diferencia.
// Así caen los cuatro trucos de una, y también los que no se inventaron
// todavía.
//
// Solo corre en los grupos de "solo autorizados", donde el bot ignora a todos
// menos al número autorizado: un falso positivo solo puede venir de esa misma
// persona, que es justo la que está jugando a esconder el pedido.
function soloLetras(s) {
  return normalizeText(String(s || "")).replace(/[^a-z0-9]/g, "");
}

// Distancia de la frase contra el pedazo que más se le parezca del mensaje:
// empezar y terminar en cualquier lado del mensaje sale gratis. Además dice
// dónde está ese pedazo (desde/hasta), para poder ver qué palabras toca.
function distanciaComoSubcadena(texto, frase) {
  const n = texto.length;
  const m = frase.length;
  if (m === 0) return { distancia: 0, desde: 0, hasta: 0 };
  let fila = new Array(m + 1);
  let inicio = new Array(m + 1).fill(0); // dónde arrancó cada camino
  for (let j = 0; j <= m; j++) fila[j] = j;
  let mejor = { distancia: fila[m], desde: 0, hasta: 0 };
  for (let i = 1; i <= n; i++) {
    const nueva = new Array(m + 1);
    const nuevoInicio = new Array(m + 1);
    nueva[0] = 0; // arrancar en cualquier punto del mensaje no cuesta
    nuevoInicio[0] = i;
    for (let j = 1; j <= m; j++) {
      const costo = texto[i - 1] === frase[j - 1] ? 0 : 1;
      let d = fila[j - 1] + costo;
      let desde = inicio[j - 1];
      if (fila[j] + 1 < d) {
        d = fila[j] + 1;
        desde = inicio[j];
      }
      if (nueva[j - 1] + 1 < d) {
        d = nueva[j - 1] + 1;
        desde = nuevoInicio[j - 1];
      }
      nueva[j] = d;
      nuevoInicio[j] = desde;
    }
    if (nueva[m] < mejor.distancia) mejor = { distancia: nueva[m], desde: nuevoInicio[m], hasta: i };
    if (mejor.distancia === 0) return mejor;
    fila = nueva;
    inicio = nuevoInicio;
  }
  return mejor;
}

// Frases muy cortas no entran acá: con 4 o 5 letras, "unas pocas de
// diferencia" es cualquier cosa.
const MIN_LETRAS_FRASE_PEGADA = 8;
const MAX_LETRAS_MENSAJE = 600; // tope de trabajo; nadie esconde un pedido en una parrafada

function pareceLaFrasePegada(text, frase) {
  const frasePegada = soloLetras(frase);
  if (frasePegada.length < MIN_LETRAS_FRASE_PEGADA) return false;

  // Se pega el mensaje recordando de qué palabra salió cada letra.
  const palabrasMensaje = normalizeText(String(text || "")).split(/[^a-z0-9]+/).filter(Boolean);
  let textoPegado = "";
  const deQuePalabra = [];
  palabrasMensaje.forEach((p, k) => {
    textoPegado += p;
    for (let c = 0; c < p.length; c++) deQuePalabra.push(k);
  });
  textoPegado = textoPegado.slice(0, MAX_LETRAS_MENSAJE);
  if (!textoPegado) return false;

  const { distancia, desde, hasta } = distanciaComoSubcadena(textoPegado, frasePegada);

  // Hasta un 15% de letras de diferencia, y nunca más de 4... pero solo si de
  // verdad movieron los espacios. Si el pedazo que se parece tiene las mismas
  // palabras que la frase, los espacios están donde van: lo distinto es una
  // palabra CAMBIADA, no pegada. Ahí se perdona una sola letra.
  //
  // Sin esto, con los espacios bien puestos pasaban frases que no son el
  // pedido: "Pendiente / Cobro de cliente", "Recibo de cliente", "Reclamo de
  // cliente" (todas a 2 o 3 letras de las de verdad).
  const palabrasDelPedazo = new Set(deQuePalabra.slice(desde, hasta)).size;
  const palabrasDeLaFrase = normalizeText(frase).split(/[^a-z0-9]+/).filter(Boolean).length;
  const espaciosEnSuLugar = palabrasDelPedazo === palabrasDeLaFrase;
  const tope = espaciosEnSuLugar ? 1 : Math.min(4, Math.max(1, Math.floor(frasePegada.length * 0.15)));
  return distancia <= tope;
}

// ---------- Una palabra mal tecleada ----------
// Lo que todavía se escapaba: "Pendiente / Conrpw de cliente". En "Conrpw" hay
// tres cambios en una palabra de seis letras (n por m, la r y la p al revés,
// w por a): demasiados para las reglas de arriba. Pero no son cambios
// cualquiera, son los que salen escribiendo apurado en el celular: una tecla
// VECINA en vez de la correcta, o dos letras al revés.
//
// Así que acá se acepta UNA palabra con hasta la mitad de sus letras
// cambiadas, siempre que cada cambio sea de esos (o un número que imita una
// letra: 0 por o, 3 por e). Una tecla lejana no vale: por eso "recibo" no
// pasa por "recojo" (la b y la j están lejos) ni "cambio" por "compra".
//
// Y solo para la palabra del MEDIO de una frase de tres palabras o más, con
// las de las puntas bien escritas: en REPORTES, "pendiente" y "cliente"
// tienen que estar. La central también escribe "Pendiente / Cantones",
// "Pendiente / Borgo"... y esos no traen "cliente", así que no responden.
const FILAS_TECLADO = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
const PARECIDOS_NUMERO = ["0o", "1i", "1l", "3e", "4a", "5s", "7t"];

const TECLAS_VECINAS = (() => {
  const vecinas = {};
  const unir = (a, b) => {
    if (!a || !b) return;
    (vecinas[a] = vecinas[a] || new Set()).add(b);
    (vecinas[b] = vecinas[b] || new Set()).add(a);
  };
  FILAS_TECLADO.forEach((fila, f) => {
    const abajo = FILAS_TECLADO[f + 1];
    for (let i = 0; i < fila.length; i++) {
      unir(fila[i], fila[i + 1]);
      // La fila de abajo está corrida media tecla: la "a" toca a la "q" y a la
      // "w"; la "n", a la "h" y a la "j".
      if (abajo) {
        unir(fila[i], abajo[i - 1]);
        unir(fila[i], abajo[i]);
      }
    }
  });
  PARECIDOS_NUMERO.forEach(([a, b]) => unir(a, b));
  return vecinas;
})();

// Cuántos "errores de dedo" separan dos palabras del mismo largo (tecla
// vecina o dos letras al revés). Infinity si hay un cambio que no es de esos.
function erroresDeDedo(a, b) {
  if (a.length !== b.length) return Infinity;
  const d = new Array(a.length + 1).fill(Infinity);
  d[0] = 0;
  for (let i = 1; i <= a.length; i++) {
    const x = a[i - 1];
    const y = b[i - 1];
    const costo = x === y ? 0 : TECLAS_VECINAS[x]?.has(y) ? 1 : Infinity;
    d[i] = d[i - 1] + costo;
    if (i > 1 && x === b[i - 2] && a[i - 2] === y) d[i] = Math.min(d[i], d[i - 2] + 1);
  }
  return d[a.length];
}

function esPalabraMalTecleada(palabraMensaje, palabraFrase) {
  if (palabraFrase.length < 5) return false; // en palabras cortas, la mitad es nada
  return erroresDeDedo(palabraMensaje, palabraFrase) <= Math.floor(palabraFrase.length / 2);
}

function soloFaltaLaDelMedio(palabrasFrase, palabrasMensaje) {
  if (palabrasFrase.length < 3) return false;
  const faltan = [];
  palabrasFrase.forEach((pf, i) => {
    if (!palabrasMensaje.some((pm) => palabraSeParece(pm, pf))) faltan.push(i);
  });
  if (faltan.length !== 1) return false;
  const i = faltan[0];
  if (i === 0 || i === palabrasFrase.length - 1) return false;
  const falta = palabrasFrase[i];
  return palabrasMensaje.some(
    (pm) =>
      esPalabraMalTecleada(pm, falta) &&
      // Que no sea una de las palabras que ya cuentan por otra.
      !palabrasFrase.some((otra, k) => k !== i && palabraSeParece(pm, otra))
  );
}

function matchPorPalabrasFlexible(text, frase) {
  const palabrasFrase = getSignificantWords(frase);
  if (palabrasFrase.length === 0) return null;
  const palabrasMensaje = text.split(/[^a-z0-9]+/).filter(Boolean);
  if (palabrasMensaje.length === 0) return null;

  const estanTodas = palabrasFrase.every((pf) => palabrasMensaje.some((pm) => palabraSeParece(pm, pf)));
  if (estanTodas) return { keyword: frase, index: 0, length: 0 };

  // Todas menos la del medio, y esa con errores de dedo: "Conrpw" por "Compra".
  if (soloFaltaLaDelMedio(palabrasFrase, palabrasMensaje)) return { keyword: frase, index: 0, length: 0 };

  // No estaban todas las palabras: puede ser que hayan movido los espacios.
  if (pareceLaFrasePegada(text, frase)) return { keyword: frase, index: 0, length: 0 };
  return null;
}

// ---------- Detección: qué activa al bot, y por qué ----------
// Revisa en orden todas las formas en que un mensaje puede activar al bot,
// y va anotando qué se probó con qué resultado.
//
// Devuelve las dos cosas a la vez a propósito:
//   - match : lo que usa el bot para decidir si responde.
//   - pasos : lo que usa el panel ("Probar frase") para explicar por qué NO
//             respondió.
// Así la explicación no puede mentir: sale del mismo código que decide.
// Si se agrega una forma nueva de detectar, va acá y queda explicada sola.
//
// Se usa exec() (no find()) para saber en qué posición del texto aparece la
// palabra clave y poder resaltarla en el historial.
function buscarEnMatchers(text, matchers) {
  for (const m of matchers) {
    const result = m.regex.exec(text);
    if (result) return { keyword: m.keyword, index: result.index, length: result[0].length };
  }
  return null;
}

function analizarDeteccion(text, chatId, senderNumber, grupoActual, opciones = {}) {
  const { bloqueadoGlobal, esImagenTrigger, esContactoTrigger, esAudioTrigger } = opciones;
  const pasos = [];
  const anotar = (nombre, detalle) => pasos.push({ nombre, detalle });
  let match = null;

  if (bloqueadoGlobal) {
    // Número bloqueado globalmente (o grupo de solo autorizados): ya ni las
    // keywords especiales lo saltan. Solo puede responder si hay una
    // excepción activa para este número+grupo+frase.
    const motivo = esGrupoSoloAutorizados(grupoActual?.name)
      ? "Este grupo solo responde a números autorizados"
      : "Este número está en la lista de ignorados";
    match = buscarExcepcionNumero(text, chatId, senderNumber, grupoActual?.name);
    anotar("Frases autorizadas para este número", match ? `coincide "${match.keyword}"` : "ninguna coincide");
    // Esto no lo adivinó nadie: Patrick escribió esa frase, para ESE número y
    // ESE grupo. Es la configuración más explícita que existe en el bot, así
    // que manda sobre el filtro de IA — igual que una corrección a mano.
    return { match, pasos, contexto: motivo, configuradoAMano: Boolean(match) };
  }

  match = buscarKeywordEspecial(text, chatId);
  anotar("Frases especiales de este grupo", match ? `coincide "${match.keyword}"` : "ninguna coincide");
  // Igual que las frases autorizadas por número: esto lo escribió Patrick
  // para ESTE grupo, sabiendo lo que significa ahí. Manda sobre la IA.
  //
  // El caso que lo destapó: agregó "envía" como frase especial de CRIOLLO,
  // porque después de cotizar el local escribe "Me envía" y eso ES el
  // pedido. La IA, que solo ve dos palabras sueltas, había aprendido que no
  // era pedido y se lo estaba tumbando.
  //
  // Estas frases ya se saltan las palabras excluidas a propósito; que
  // además se salten la IA es el mismo criterio.
  if (match) return { match, pasos, contexto: null, configuradoAMano: true };

  if (!match && esImagenTrigger) match = { keyword: "(foto)", index: 0, length: 0 };
  if (!match && esContactoTrigger) match = { keyword: "(contacto)", index: 0, length: 0 };
  if (!match && esAudioTrigger) match = { keyword: "(nota de voz)", index: 0, length: 0 };

  if (!match) {
    // Las keywords globales agregadas desde el panel no se fijan en las
    // palabras excluidas (pero sí las que ya venían en keywords.js).
    match = buscarEnMatchers(text, getExtraPositiveMatchers());
    anotar("Keywords globales del panel", match ? `coincide "${match.keyword}"` : "ninguna coincide");

    if (!match) {
      const exclusion = getExcludedMatchers().find(({ regex }) => regex.test(text));
      if (exclusion) {
        const todas = palabrasExcluidasEn(text).map((p) => `"${p.keyword}"`);
        anotar(
          "Palabras excluidas",
          todas.length > 1
            ? `encontré ${todas.join(", ")}, que bloquean las keywords base`
            : `encontré ${todas[0] || `"${exclusion.keyword}"`}, que bloquea las keywords base`
        );
      } else {
        anotar("Palabras excluidas", "ninguna");
        match = buscarEnMatchers(text, getBasePositiveMatchers());
        anotar("Keywords base", match ? `coincide "${match.keyword}"` : "ninguna coincide");

        if (!match) {
          match = buscarVenirTypo(text, grupoActual);
          const aplica = VENIR_FUZZY_GROUPS.has((grupoActual?.name || "").trim().toUpperCase());
          anotar(
            '"venir" mal escrito',
            !aplica ? "no aplica en este grupo" : match ? `coincide "${match.keyword}"` : "no se parece"
          );
          // Esto solo corre en los 3 grupos donde Patrick lo pidió, y es
          // justo para gente que escribe mal a propósito. Si la IA opinara,
          // vería "v3nir" o "ve nir" como texto raro y podría frenarlo — que
          // es exactamente lo que este código existe para evitar.
          if (match) return { match, pasos, contexto: null, configuradoAMano: true };
        }
      }
    }
  }

  return { match, pasos, contexto: null };
}

// Un número que está en la lista global de excluidos puede tener frases de
// excepción para UN grupo puntual: si las escribe ahí, sí responde (pero
// sigue bloqueado en cualquier otro grupo). A diferencia de las especiales,
// esto SÍ respeta que el sector/grupo estén activos.
//
// En los grupos de solo autorizados se usa la comparación tolerante; en el
// resto se mantiene la exacta de siempre, para no aflojar el filtro en
// grupos donde escribe cualquiera.
function buscarExcepcionNumero(text, chatId, senderNumber, nombreGrupo) {
  const excepciones = numberExceptions.getExceptions(chatId, senderNumber).filter((e) => e.active);
  const flexible = esGrupoSoloAutorizados(nombreGrupo);
  for (const { phrase } of excepciones) {
    const m = flexible ? matchPorPalabrasFlexible(text, phrase) : matchPorPalabras(text, phrase);
    if (m) return m;
  }
  return null;
}

// ---------- Filtro de tiempo (0 a N minutos, configurable desde el panel) ----------
// Si el mensaje menciona una cantidad de minutos ("en 20 minutos") o una
// hora de reloj ("11:15 am"), el bot solo responde si eso cae entre 0 y N
// minutos desde ahora (hora de Perú, N configurable en Opciones). Si no
// menciona nada de tiempo, esta regla no aplica y no afecta la detección normal.

// "en 20 minutos", "en 20 min", "en 20min", "en 20 m", "en 20",
// "20 minutos", "20 min", "20min" (sin "en" pero con unidad explícita)
// Cantidades escritas con letras ("media hora", "dos horas"), que en los
// pedidos aparecen tanto como los números.
const CANTIDADES_ESCRITAS = {
  media: 0.5,
  un: 1,
  una: 1,
  uno: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
};

function extractRelativeMinutes(text) {
  // Las HORAS se revisan primero a propósito: si no, "en 2 horas" caía en
  // el patrón de minutos de abajo (que acepta el número suelto) y se leía
  // como 2 MINUTOS, así que el bot marcaba al toque un pedido que era para
  // dentro de 2 horas — justo al revés de lo que se quiere.
  const horas = text.match(
    /\b(?:en\s+)?(\d{1,2}|media|una?|uno|dos|tres|cuatro|cinco|seis)\s*h(?:ora)?s?\b/i
  );
  if (horas) {
    const escrito = horas[1].toLowerCase();
    const valor = CANTIDADES_ESCRITAS[escrito] ?? parseInt(escrito, 10);
    if (Number.isFinite(valor)) {
      // "una hora y media", "2 horas y media"
      const yMedia = /\by\s+media\b/i.test(text);
      return Math.round(valor * 60) + (yMedia ? 30 : 0);
    }
  }

  let m = text.match(/\ben\s*(\d{1,3})\s*(?:min(?:uto)?s?\.?|m)?\b/i);
  if (m) return parseInt(m[1], 10);
  m = text.match(/\b(\d{1,3})\s*min(?:uto)?s?\.?\b/i);
  if (m) return parseInt(m[1], 10);
  return null;
}

// "11:15 am", "11:15am", "11:15 a.m.", "11.15", "11.15 am", "a las 11:15",
// "11h15", "11 y 15", "11:15 pm"
function extractClockTime(text) {
  // "de la tarde/noche/mañana" también dice si es am o pm, y es como se
  // habla de verdad. Sin esto, una hora sin am/pm se resolvía adivinando
  // "la próxima que venga": a las 5am, "a las 6 de la tarde" daba las 6am
  // y el pedido se marcaba casi 12 horas antes.
  // (El texto llega sin tildes, así que "mañana" viene como "manana".)
  const porPalabras = /\bde\s+la\s+ma[nñ]ana\b/i.test(text)
    ? "am"
    : /\bde\s+la\s+(tarde|noche)\b/i.test(text)
    ? "pm"
    : null;

  const m = text.match(/\b(\d{1,2})(?:\s*:\s*|\s*\.\s*|\s*h\s*|\s+y\s+)(\d{2})(?:\s*(a\.?\s*m\.?|p\.?\s*m\.?))?\b/i);
  if (m) {
    const hour = parseInt(m[1], 10);
    const minute = parseInt(m[2], 10);
    if (hour > 23 || minute > 59) return null;
    const meridiem = m[3] ? m[3].toLowerCase().replace(/[.\s]/g, "") : porPalabras; // "am", "pm" o null
    return { hour, minute, meridiem };
  }

  // Hora en punto con am/pm y SIN minutos: "6pm", "6 pm", "6 p.m.".
  // Antes esto no se detectaba, así que un pedido para las 6pm se marcaba
  // al toque en vez de esperar.
  const conMeridiem = text.match(/\b(\d{1,2})\s*(a\.?\s*m\.?|p\.?\s*m\.?)\b/i);
  if (conMeridiem) {
    const hour = parseInt(conMeridiem[1], 10);
    if (hour >= 1 && hour <= 12) {
      return { hour, minute: 0, meridiem: conMeridiem[2].toLowerCase().replace(/[.\s]/g, "") };
    }
  }

  // "a las 6", "para las 6", "pa las 6", "a la 1" (sin minutos ni am/pm).
  // Se exige el "las"/"la" para no confundir cualquier número suelto del
  // mensaje con una hora.
  //
  // OJO: antes esto solo aceptaba "a las", con el "a" suelto. En "para
  // las 6" ese "a" va pegado dentro de "para", así que no coincidía: el
  // bot no veía ninguna hora y marcaba al toque un pedido que era para
  // horas después. Es la forma en que más se escribe.
  const aLas = text.match(/\b(?:a|pa|para|hasta)\s+las?\s+(\d{1,2})\b/i);
  if (aLas) {
    const hour = parseInt(aLas[1], 10);
    if (hour <= 23) return { hour, minute: 0, meridiem: porPalabras };
  }

  return null;
}

// Hora actual en Perú (UTC-5, sin horario de verano), sin importar en qué
// zona horaria esté corriendo el servidor.
function getPeruNow() {
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utcMs - 5 * 3600000);
}

// A qué hora exacta (timestamp) se refiere el mensaje, sin mirar ninguna
// ventana todavía. Tres resultados posibles:
//   - null                  -> no menciona ningún tiempo (la regla no aplica)
//   - { targetMs: null }    -> menciona una hora, pero ya pasó (sin
//                              candidato futuro válido hoy)
//   - { targetMs: <ms> }    -> el momento futuro exacto al que se refiere
// `horaIA` es lo que entendió el filtro inteligente, y solo se usa cuando las
// reglas de siempre no encontraron nada. El orden importa: las reglas son
// gratis, instantáneas y están probadas — la IA solo llena el hueco de las
// formas raras de escribir la hora ("apenas termine de freír, 20 minutitos").
function calcularObjetivoTiempo(text, now, horaIA) {
  const minutosRelativos = extractRelativeMinutes(text);
  if (minutosRelativos !== null) {
    return { targetMs: now.getTime() + minutosRelativos * 60000 };
  }
  const horaMencionada = extractClockTime(text);
  if (horaMencionada) {
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const candidatosHora = [];
    if (horaMencionada.meridiem === "am") {
      candidatosHora.push(horaMencionada.hour % 12);
    } else if (horaMencionada.meridiem === "pm") {
      candidatosHora.push((horaMencionada.hour % 12) + 12);
    } else {
      candidatosHora.push(horaMencionada.hour % 24);
      if (horaMencionada.hour <= 11) candidatosHora.push(horaMencionada.hour + 12);
    }
    // Si no dice am/pm, hay dos candidatos posibles: se usa el que esté
    // más cerca en el futuro (el que tiene el diff positivo más chico).
    let mejorDiff = null;
    candidatosHora.forEach((h) => {
      const diff = h * 60 + horaMencionada.minute - nowMinutes;
      if (diff >= 0 && (mejorDiff === null || diff < mejorDiff)) mejorDiff = diff;
    });
    if (mejorDiff === null) return { targetMs: null };
    return { targetMs: now.getTime() + mejorDiff * 60000 };
  }

  // Las reglas no entendieron nada. Si la IA sí entendió una hora, se usa
  // esa; si tampoco, el pedido es para ahora, igual que siempre.
  if (horaIA) {
    if (typeof horaIA.minutos === "number") {
      return { targetMs: now.getTime() + horaIA.minutos * 60000, fuente: "ia" };
    }
    if (typeof horaIA.hour === "number") {
      const diff = horaIA.hour * 60 + horaIA.minute - (now.getHours() * 60 + now.getMinutes());
      // Una hora que ya pasó no se reprograma para mañana: mismo criterio
      // que las reglas, no responde y no queda en espera.
      if (diff < 0) return { targetMs: null, fuente: "ia" };
      return { targetMs: now.getTime() + diff * 60000, fuente: "ia" };
    }
  }
  return null;
}

// Punto de entrada del filtro de tiempo, ahora con ventana POR SECTOR y
// espera automática. Devuelve:
//   { enVentana: true,  esperaMs: null }  -> responde ya (sin mención de
//                                            tiempo, o ya cae en la ventana)
//   { enVentana: false, esperaMs: null }  -> no responde nunca (mención de
//                                            tiempo ya pasada, sin futuro)
//   { enVentana: false, esperaMs: N }     -> fuera de la ventana por ahora;
//                                            si la espera automática está
//                                            activa, se puede reintentar en
//                                            N ms (cuando entre a la ventana)
// Minutos de ventana que le tocan a un grupo: si tiene una propia
// configurada, esa gana; si no, la de su sector. Hay locales donde "salen
// en 50 min" es lo normal y marcar a esa hora es válido, aunque el resto
// del sector trabaje con 15.
function ventanaMinutosDe(sectorId, nombreGrupo) {
  const propia = groupTimeWindows.getWindow(nombreGrupo);
  return propia !== null ? propia : getTimeWindowMinutes(sectorId);
}

function evaluarVentanaTiempo(text, sectorId, now = getPeruNow(), nombreGrupo, horaIA) {
  const objetivo = calcularObjetivoTiempo(text, now, horaIA);
  if (objetivo === null) return { enVentana: true, esperaMs: null, minutos: null, fuente: null };
  const minutos = ventanaMinutosDe(sectorId, nombreGrupo);
  const fuente = objetivo.fuente || "reglas";
  if (objetivo.targetMs === null) return { enVentana: false, esperaMs: null, minutos, fuente };
  const esperaMs = objetivo.targetMs - minutos * 60000 - now.getTime();
  // targetMs se devuelve para poder mostrar A QUÉ HORA es el pedido (no
  // solo cuándo lo va a marcar el bot) en la lista de pedidos en espera.
  if (esperaMs <= 0) return { enVentana: true, esperaMs: null, minutos, targetMs: objetivo.targetMs, fuente };
  return { enVentana: false, esperaMs, minutos, targetMs: objetivo.targetMs, fuente };
}

// Versión mínima de un mensaje, suficiente para que Baileys pueda citarlo
// ({ quoted: ... }) sin depender del objeto original de WhatsApp — se usa
// para los pedidos que quedan en espera (pendingTimeMatches.js), porque ese
// objeto original puede dejar de existir (reconexión, reinicio) antes de
// que llegue el momento de marcar.
function construirQuotedStub(msg, chatId, senderJid, rawText) {
  return {
    key: {
      remoteJid: chatId,
      id: msg.key.id,
      fromMe: false,
      participant: msg.key.participant || senderJid,
    },
    message: { conversation: rawText || "" },
  };
}

// ---------- Grupos que este bot ignora por completo ----------
// GANANCIAS ahora lo maneja un proyecto aparte (finanzas/), vinculado a
// otro número de WhatsApp: este bot no debe procesar nada de ese grupo
// (ni caja chica, ni keywords, ni nada), para que no se pisen los dos.
const IGNORED_GROUP_NAMES = new Set(["GANANCIAS"]);

// ---------- Grupos donde SOLO responden los números autorizados ----------
// En el resto de grupos el bot le responde a cualquiera (menos a los
// números ignorados). En estos, al revés: ignora a TODOS por defecto y solo
// responde a quien tenga una "frase por sector" activa para ese grupo
// (panel → Palabras clave → FRASES POR SECTOR).
//
// Es lo que corresponde en un grupo de reportes con muchos repartidores:
// antes, cualquiera que escribiera "moto" activaba el bot, y había que ir
// agregando cada número a la lista de ignorados uno por uno, después de que
// ya había activado el bot al menos una vez.
//
// Cuáles son estos grupos se elige en el panel (Grupos y sectores → Grupos
// solo autorizados); por defecto, REPORTES BOX DELIVERY. Ver soloAutorizados.js.

// Un mensaje que es SOLO la palabra clave más relleno ("box", "moto porfa",
// "hola chicos moto") es un llamado y se marca sin consultarle a la IA: se
// perdió un pedido por un "box" suelto que la IA frenó, y además los pedidos
// más comunes son justo estos, así que salen medio segundo más rápido.
//
// Ojo con la tentación de simplificarlo a "mensajes de hasta N palabras": con
// esa regla "gracias moto" (2 palabras) se marcaba solo, y "gracias" NO está
// en las palabras excluidas. La única forma segura es mirar qué queda después
// de sacar la palabra clave: si sobra algo que no sea relleno, se consulta.
const PALABRAS_DE_RELLENO = new Set([
  "hola", "holi", "buenas", "buenos", "dia", "dias", "tarde", "tardes", "noche", "noches",
  "chicos", "chicas", "amigo", "amigos", "amiga", "causa", "bro", "pe", "ya", "porfa",
  "porfas", "porfis", "porfia", "porfi", "porfavor", "favor", "por", "plis", "pliss",
  "please", "un", "una", "uno", "el", "la", "los", "las", "de", "del", "y", "ahi", "aca",
  "aqui", "alguien", "alguno", "algun",
  // "otra moto", "otro movil": están pidiendo un segundo motorizado, es un
  // llamado igual que el primero.
  "otra", "otro", "otras", "otros",
]);

// Un número CHICO es relleno: "1 móvil", "2 motos", "3 motos" — es cuántos
// piden. Uno grande no: "moto 30" o "movil 20" muy probablemente signifiquen
// 30 minutos, y marcar al toque un pedido que sale en media hora es peor que
// perder medio segundo preguntando. Del 10 para arriba se consulta.
const MAX_NUMERO_DE_CANTIDAD = 9;

function esRelleno(palabra) {
  if (PALABRAS_DE_RELLENO.has(palabra)) return true;
  return /^\d+$/.test(palabra) && Number(palabra) <= MAX_NUMERO_DE_CANTIDAD;
}

// Tope de seguridad: por más que todo sea relleno, un mensaje largo se
// consulta igual. Nadie llama con una parrafada.
const MAX_RELLENO = 4;

// Una palabra clave de 3 o más palabras no es una palabra: es una frase de
// intención. "alguien puede acercarse" o "ya esta listo el pedido" solo se
// escriben para llamar a un motorizado. Cuando una de esas coincide, se marca
// SIN consultarle a la IA — Patrick lo confirmó mirando sus propios grupos:
// "estos sí son pedidos, no necesita preguntar".
//
// Se comprobó contra los mensajes reales que NO son pedido ("gracias moto",
// "ya se fue la moto", "cuanto cobran...", "gracias por acercarse"): ninguna
// frase larga coincide ahí. Si alguna vez se agrega una frase larga ambigua,
// esta regla la dará por buena sin preguntar — ojo con eso.
const MIN_PALABRAS_FRASE_CLARA = 3;

function cuentaPalabras(keyword) {
  return normalizeText(String(keyword || "")).trim().split(/\s+/).filter(Boolean).length;
}

function esFraseInequivoca(text, match) {
  if (match && cuentaPalabras(match.keyword) >= MIN_PALABRAS_FRASE_CLARA) return true;
  // La keyword que reportó el match puede ser la corta ("acercarse") aunque
  // en el mensaje haya también una larga ("alguien puede acercarse"), porque
  // gana la que aparece antes en la lista. Por eso se buscan aparte.
  return [...getBasePositiveMatchers(), ...getExtraPositiveMatchers()].some(
    ({ keyword, regex }) => cuentaPalabras(keyword) >= MIN_PALABRAS_FRASE_CLARA && regex.test(text)
  );
}

// ¿El mensaje es solo la palabra clave y relleno? Se le saca la keyword
// exactamente donde coincidió y se mira lo que sobra.
function esSoloLaClave(text, match) {
  if (!match || typeof match.index !== "number" || !match.length) return false;
  // La palabra clave puede ser el COMIENZO de una palabra más larga: "box"
  // dentro de "boxito", "moto" dentro de "motorizado", "movil" dentro de
  // "moviles". Se saca la palabra entera, si no quedaría suelto un "ito" o
  // un "rizado" que no es relleno y mandaría a consultar sin necesidad.
  let fin = match.index + match.length;
  while (fin < text.length && /[a-z0-9]/i.test(text[fin])) fin++;
  const restante = `${text.slice(0, match.index)} ${text.slice(fin)}`;
  const sobra = restante
    .split(/\s+/)
    .map((p) => p.replace(/[^a-z0-9]/gi, ""))
    .filter(Boolean);
  if (sobra.length > MAX_RELLENO) return false;
  return sobra.every(esRelleno);
}

function esGrupoSoloAutorizados(nombreGrupo) {
  return soloAutorizados.es(nombreGrupo);
}

// ---------- Cotización de delivery ----------
// La web de Punto Caliente (antes La Bumanguesa) pide acá una cotización
// cuando el cliente cae fuera de las zonas ya mapeadas: manda el link de
// ubicación citando el mensaje, y solo cuenta como precio válido una
// respuesta que CITE ese mensaje.
//
// A qué grupos se manda, quién puede responder la tarifa y el texto del
// mensaje se configuran desde el panel (ver quoteConfig.js), no acá.

// ---------- Pedidos que no llegan como texto (foto / contacto / audio) ----------
// En algunos grupos el pedido viene como una foto (nota escrita a mano,
// boleta), como una tarjeta de contacto, o como una nota de voz. El bot
// responde igual, siempre que se cumplan las demás reglas (número no
// bloqueado, sector/grupo activos, etc.) — no las salta.
//
// Qué grupos y el tope de segundos del audio se configuran desde el panel
// (ver mediaTriggers.js), ya no acá.

// True si el mensaje trae una imagen (foto), sin importar si viene
// envuelta en un mensaje efímero o "ver una vez", igual que extractText().
function tieneImagen(msg) {
  const m =
    msg.message.ephemeralMessage?.message ||
    msg.message.viewOnceMessage?.message ||
    msg.message.viewOnceMessageV2?.message ||
    msg.message;
  return Boolean(m.imageMessage);
}

// True si el mensaje trae una tarjeta de contacto compartida (una o varias),
// igual de flexible ante mensajes efímeros / "ver una vez" que tieneImagen().
// Se usa para los grupos configurados en mediaTriggers.js (editables desde
// el panel), donde el restaurante a veces manda el contacto del cliente en
// vez de escribir el pedido con palabra clave.
function tieneContacto(msg) {
  const m =
    msg.message.ephemeralMessage?.message ||
    msg.message.viewOnceMessage?.message ||
    msg.message.viewOnceMessageV2?.message ||
    msg.message;
  return Boolean(m.contactMessage || m.contactsArrayMessage);
}

// True si el mensaje es una ubicación (fija o en tiempo real), reenviada o
// no. Es una de las señales del modo alerta (ver alertaPedidos.js).
function tieneUbicacion(msg) {
  const m =
    msg.message.ephemeralMessage?.message ||
    msg.message.viewOnceMessage?.message ||
    msg.message.viewOnceMessageV2?.message ||
    msg.message;
  return Boolean(m.locationMessage || m.liveLocationMessage);
}

// True si el mensaje es una NOTA DE VOZ (la del micrófono) lo bastante
// corta como para ser un pedido. A propósito se exige ptt (push to talk):
// un audio reenviado o una canción no son un pedido y no deben activar
// nada. Como el bot no puede escuchar el audio, la duración es el único
// filtro posible: un "mándame un motorizado" dura 2-5 segundos.
//
// Si WhatsApp no mandara la duración (no debería pasar), se toma como 0 y
// se responde igual: en un grupo configurado para esto, una nota de voz
// es casi siempre un pedido.
function esNotaDeVozCorta(msg, maxSegundos) {
  const m =
    msg.message.ephemeralMessage?.message ||
    msg.message.viewOnceMessage?.message ||
    msg.message.viewOnceMessageV2?.message ||
    msg.message;
  const audio = m.audioMessage;
  if (!audio || !audio.ptt) return false;
  const segundos = Number(audio.seconds) || 0;
  return segundos <= maxSegundos;
}

// Qué es el mensaje, para decirlo en voz alta (ver vozPedidos.js): "ARTIA
// mandó una ubicación". Lo que no está acá (stickers, reacciones, encuestas,
// mensajes borrados) es "otro" y no se lee.
function tipoParaVoz(msg) {
  const m =
    msg.message.ephemeralMessage?.message ||
    msg.message.viewOnceMessage?.message ||
    msg.message.viewOnceMessageV2?.message ||
    msg.message;
  if (m.locationMessage || m.liveLocationMessage) return "ubicacion";
  if (m.contactMessage || m.contactsArrayMessage) return "contacto";
  if (m.audioMessage) return "audio";
  if (m.imageMessage) return "foto";
  if (m.videoMessage) return "video";
  if (m.documentMessage || m.documentWithCaptionMessage) return "archivo";
  if (m.conversation || m.extendedTextMessage) return "texto";
  return "otro";
}

// True si el mensaje viene marcado como "reenviado" (la flechita de
// WhatsApp). Un pedido reenviado suele ser una dirección o un pedido
// copiado de otro chat, no un pedido directo — el bot no los responde.
function esMensajeReenviado(msg) {
  const m =
    msg.message.ephemeralMessage?.message ||
    msg.message.viewOnceMessage?.message ||
    msg.message.viewOnceMessageV2?.message ||
    msg.message;
  const inner = m.extendedTextMessage || m.imageMessage || m.videoMessage || m.documentMessage || {};
  const ctx = inner.contextInfo || {};
  return Boolean(ctx.isForwarded) || (ctx.forwardingScore || 0) > 0;
}

// Id del mensaje citado/remarcado por este mensaje (si responde a otro
// citándolo), o null si no cita nada. Se usa para validar cotizaciones de
// delivery: solo vale si cita justo el mensaje que mandó el bot.
function extractQuotedStanzaId(msg) {
  const m =
    msg.message.ephemeralMessage?.message ||
    msg.message.viewOnceMessage?.message ||
    msg.message.viewOnceMessageV2?.message ||
    msg.message;
  const inner = m.extendedTextMessage || m.imageMessage || m.videoMessage || m.documentMessage || {};
  return inner.contextInfo?.stanzaId || null;
}

// Saca el primer número (con decimales opcionales) de un texto, para leer
// el precio que responde el equipo de delivery (ej. "8", "8 soles", "S/8.50").
function parsePrecioCotizacion(text) {
  const m = String(text || "").match(/\d+(?:[.,]\d+)?/);
  if (!m) return null;
  const precio = parseFloat(m[0].replace(",", "."));
  return Number.isFinite(precio) && precio > 0 ? precio : null;
}

// Le avisa a bumanguesa-web el precio cotizado para que el cliente lo vea.
async function reportarCotizacionDelivery(codigo, precio) {
  const url = process.env.BUMANGUESA_URL;
  const secret = process.env.INTEGRATION_SECRET;
  if (!url || !secret) {
    throw new Error("Falta configurar BUMANGUESA_URL o INTEGRATION_SECRET");
  }
  const res = await fetch(`${url.replace(/\/$/, "")}/api/cotizaciones/${codigo}/precio`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Integration-Secret": secret },
    body: JSON.stringify({ precio }),
  });
  if (!res.ok) throw new Error(`bumanguesa-web respondió ${res.status}`);
}

// Deja solo los dígitos y se queda con los últimos 9 (número peruano sin
// el "51" ni "+"), así "+51 934 343 343", "51934343343" y "934343343"
// se comparan como el mismo número.
function canonicalNumber(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length > 9 ? digits.slice(-9) : digits;
}

// WhatsApp a veces identifica al remitente con un ID interno "@lid" (para
// privacidad en grupos grandes) en vez de su número real "@s.whatsapp.net".
// Baileys v7 manda el JID alternativo en msg.key.participantAlt: si uno de
// los dos es "@lid" y el otro no, nos quedamos con el que SÍ es un número real.
const esJidLid = (jid) => typeof jid === "string" && jid.endsWith("@lid");

function elegirJidReal(principal, alterno) {
  if (principal && !esJidLid(principal)) return principal;
  if (alterno && !esJidLid(alterno)) return alterno;
  return principal || alterno || "";
}

// Mapa persistente LID -> número real, que se aprende solo: cada vez que un
// mensaje trae los dos datos juntos (el LID y el número), se guarda la
// equivalencia. Así, si más adelante llega un mensaje SOLO con el LID, se
// puede resolver igual el número real y aplicar los bloqueos como
// corresponde (esto era lo que dejaba pasar a números excluidos).
const LID_MAP_PATH = dataPath("lid-map.json");
let lidMap = {};
try {
  lidMap = JSON.parse(fs.readFileSync(LID_MAP_PATH, "utf8"));
} catch (err) {
  lidMap = {};
}

// Guardar el mapa entero en disco es CARO, y antes se hacía una vez por
// cada equivalencia nueva. Con ~7.000 participantes repartidos en ~360
// grupos, refreshGroups() aprende miles de golpe: eso eran miles de
// escrituras sincrónicas seguidas, cada una del archivo COMPLETO (y cada
// vez más grande). Como writeFileSync bloquea el proceso entero, durante
// todo ese rato el bot no procesaba ningún mensaje ni respondía el panel
// — era la causa de que "se lageara" o pareciera colgado al conectar.
//
// Ahora solo se marca que hay cambios pendientes y se escribe UNA sola
// vez, poco después de la última equivalencia nueva.
let lidMapPendiente = false;
let lidMapTimer = null;

function guardarLidMap() {
  lidMapTimer = null;
  if (!lidMapPendiente) return;
  lidMapPendiente = false;
  try {
    // Sin indentación: este archivo solo lo lee el bot, y así ocupa ~3
    // veces menos (menos bytes que escribir y que leer al arrancar).
    fs.writeFileSync(LID_MAP_PATH, JSON.stringify(lidMap));
  } catch (err) {
    console.error("No se pudo guardar lid-map.json:", err.message);
  }
}

// ---------- La última lista de grupos, guardada ----------
// Al reconectarse el bot le pide a WhatsApp la lista de grupos. Si WhatsApp
// no responde (lo frena un rato cuando el bot se reconectó varias veces
// seguidas), antes el panel quedaba en "Grupos (0)" y todo lo que reconoce
// a un grupo por su NOMBRE dejaba de andar: los grupos ignorados, el de
// cotización, los de "solo autorizados", las imágenes/contactos/audios.
// Los grupos casi nunca cambian, así que se guarda la última lista buena y
// se usa mientras WhatsApp no conteste.
const GRUPOS_GUARDADOS_PATH = dataPath("grupos-guardados.json");

function leerGruposGuardados() {
  try {
    const datos = JSON.parse(fs.readFileSync(GRUPOS_GUARDADOS_PATH, "utf8"));
    return Array.isArray(datos.grupos) ? datos : null;
  } catch (err) {
    return null;
  }
}

function guardarGrupos() {
  try {
    fs.writeFileSync(
      GRUPOS_GUARDADOS_PATH,
      JSON.stringify({ guardadoEn: botState.gruposActualizados || Date.now(), grupos: botState.groups })
    );
  } catch (err) {
    console.error("No se pudo guardar la lista de grupos:", err.message);
  }
}

// Si no hay lista, usa la guardada. No pisa una lista que ya se tiene.
function usarGruposGuardados() {
  if (botState.groups.length) return;
  const guardados = leerGruposGuardados();
  if (!guardados || !guardados.grupos.length) return;
  botState.groups = guardados.grupos;
  botState.gruposOrigen = "guardada";
  botState.gruposActualizados = guardados.guardadoEn || null;
  applyGroupSeed();
}

function recordLidMapping(lidJid, pnJid) {
  const lid = String(lidJid || "").replace(/@.*/, "");
  const pn = canonicalNumber(String(pnJid || "").replace(/@.*/, ""));
  if (!lid || !pn || lidMap[lid] === pn) return;
  lidMap[lid] = pn;
  lidMapPendiente = true;
  if (!lidMapTimer) lidMapTimer = setTimeout(guardarLidMap, 2000);
}

// Resuelve el número real del remitente. Prioridad: JID con número real
// (directo o por participantAlt) > mapa aprendido > mapa interno de Baileys
// v7 > últimos dígitos del LID (último recurso, como antes).
async function resolverSenderNumber(sock, msgKey) {
  const participante = msgKey.participant || "";
  const alterno = msgKey.participantAlt || "";
  if (esJidLid(participante) && alterno && !esJidLid(alterno)) {
    recordLidMapping(participante, alterno);
  }

  const senderJid = elegirJidReal(participante, alterno) || msgKey.remoteJid || "";
  if (!esJidLid(senderJid)) {
    return { senderJid, senderNumber: canonicalNumber(senderJid.replace(/@.*/, "")) };
  }

  const lidDigits = senderJid.replace(/@.*/, "");
  let numeroReal = lidMap[lidDigits] || null;

  if (!numeroReal) {
    // Baileys v7 mantiene su propio mapa LID->número; se consulta de forma
    // defensiva por si el método cambia de nombre entre versiones.
    try {
      const pn = await sock.signalRepository?.lidMapping?.getPNForLID?.(senderJid);
      if (pn) {
        numeroReal = canonicalNumber(String(pn).replace(/@.*/, ""));
        recordLidMapping(senderJid, pn);
      }
    } catch (err) {
      // sin mapeo disponible: se sigue con los dígitos del LID
    }
  }

  return { senderJid, senderNumber: numeroReal || canonicalNumber(lidDigits) };
}

// Estado compartido con el dashboard (server.js lo lee)
const botState = {
  connected: false,
  qr: null,
  lastActivity: null,
  history: [],
  groups: [],
  // De dónde salió la lista de grupos: "whatsapp" (recién pedida), "guardada"
  // (WhatsApp no respondió y se usa la última que se guardó) o null (no hay
  // ninguna todavía). Y cuándo se trajo de WhatsApp por última vez.
  gruposOrigen: null,
  gruposActualizados: null,
  active: false, // arranca inactivo: hay que activarlo manualmente desde el panel tras vincular
  recentSenders: [], // diagnóstico temporal: últimos remitentes vistos por grupo
};

function logSender(chatId, groupName, senderJid, senderNumber, blocked, text) {
  botState.recentSenders.unshift({
    chatId,
    groupName,
    senderJid,
    senderNumber,
    blocked,
    text: String(text || "").slice(0, 120),
    time: new Date().toISOString(),
  });
  if (botState.recentSenders.length > 50) botState.recentSenders.length = 50;
}

let currentSock = null;

// Evita procesar el mismo mensaje dos veces (ej. si Baileys lo reentrega
// al reconectar). Se guarda un set acotado de los últimos IDs vistos;
// sobrevive a reconexiones porque es una variable del módulo, no del socket.
const mensajesProcesados = new Set();
const MAX_MENSAJES_PROCESADOS = 500;
function yaFueProcesado(id) {
  if (!id) return false;
  if (mensajesProcesados.has(id)) return true;
  mensajesProcesados.add(id);
  if (mensajesProcesados.size > MAX_MENSAJES_PROCESADOS) {
    mensajesProcesados.delete(mensajesProcesados.values().next().value);
  }
  return false;
}

// Descarta mensajes viejos que Baileys reentrega al reconectar (historial),
// sin depender del "type" del evento: los mensajes que escribe el propio
// dueño desde su teléfono NO siempre llegan como "notify", así que
// filtrar por type dejaba fuera justo los de la caja chica.
// messageTimestamp puede venir como número o como Long ({low, high}).
// Devuelve los milisegundos en que se escribió el mensaje, o null si no
// se pudo saber.
function fechaDelMensajeMs(msg) {
  const raw = msg?.messageTimestamp;
  if (raw === undefined || raw === null) return null;
  const segundos =
    typeof raw === "number" ? raw : typeof raw.toNumber === "function" ? raw.toNumber() : Number(raw.low ?? raw);
  if (!Number.isFinite(segundos) || segundos <= 0) return null;
  return segundos * 1000;
}

function esMensajeViejo(msg) {
  const escritoMs = fechaDelMensajeMs(msg);
  if (escritoMs === null) return false; // sin fecha: se procesa igual
  return Date.now() - escritoMs > getAntiguedadMaximaMin() * 60000;
}

// ---------- Corte por momento de activación ----------
// Momento en que se prendió el bot por última vez. Si el bot estaba
// apagado es porque ese pedido ya lo estaba atendiendo alguien; al
// reactivarlo se quiere ganar lo que el restaurante mande DE AHÍ EN
// ADELANTE, no lo que quedó escrito antes.
//
// Hace falta además de esMensajeViejo() porque WhatsApp a veces retiene
// mensajes y los entrega juntos al reconectar: un mensaje escrito con el
// bot apagado podía llegar segundos después de activarlo y marcarse.
let activadoEnMs = 0;

// Prendido/apagado se guarda en disco. Antes vivía solo en memoria: cada
// reinicio (cada cambio que se sube, o si Railway lo reinicia) lo dejaba
// APAGADO sin avisar, y el bot dejaba de marcar aunque Patrick lo había
// prendido (pasó el 22/12 a las 6:29 pm). Al volver, sigue como estaba; los
// mensajes escritos mientras estaba caído no se marcan (ver
// esAnteriorALaActivacion), igual que al prenderlo a mano.
const ESTADO_BOT_PATH = dataPath("bot-activo.json");
function guardarEstadoBot() {
  try {
    fs.writeFileSync(ESTADO_BOT_PATH, JSON.stringify({ active: botState.active, ms: Date.now() }));
  } catch (err) {
    console.error("No se pudo guardar si el bot está prendido:", err.message);
  }
}
try {
  const guardado = JSON.parse(fs.readFileSync(ESTADO_BOT_PATH, "utf8"));
  if (guardado?.active === true) {
    botState.active = true;
    activadoEnMs = Date.now();
    console.log("El bot estaba prendido antes de reiniciarse: sigue prendido.");
  }
} catch {}

// origen: "manual" (desde el panel) o "pedido" (se apaga solo tras marcar).
// Lo usa "Mi asistente" para aprender cuándo trabaja (si está aprendiendo).
function setBotActivo(valor, origen = "manual") {
  const nuevo = Boolean(valor);
  if (nuevo !== botState.active) asistente.anotar(nuevo ? "prendido" : "apagado", { origen });
  if (nuevo && !botState.active) activadoEnMs = Date.now();
  const cambio = nuevo !== botState.active;
  botState.active = nuevo;
  if (cambio) guardarEstadoBot();
  return botState.active;
}

function esAnteriorALaActivacion(msg) {
  if (!activadoEnMs) return false;
  const escritoMs = fechaDelMensajeMs(msg);
  if (escritoMs === null) return false; // sin fecha: no se puede descartar
  // El timestamp viene truncado a segundos, así que se compara contra el
  // segundo en que se activó (si no, un mensaje escrito en el mismo
  // segundo que el clic quedaría afuera por milisegundos).
  return escritoMs < Math.floor(activadoEnMs / 1000) * 1000;
}

// Manda un mensaje y deja anotado su ID como "ya procesado", para que
// cuando WhatsApp lo devuelva por messages.upsert el bot no lo lea como
// si fuera un mensaje entrante (defensa extra además del filtro por
// "fromMe" de más abajo).
async function enviarMensaje(sock, chatId, contenido, opciones) {
  const enviado = await sock.sendMessage(chatId, contenido, opciones);
  const idEnviado = enviado?.key?.id;
  if (idEnviado) yaFueProcesado(idEnviado);
  return enviado;
}

// Igual que enviarMensaje, pero con foto (usada por los mensajes
// programados). "caption" es opcional: una foto sola sin texto es válida.
async function enviarImagen(sock, chatId, buffer, caption) {
  const contenido = { image: buffer };
  if (caption) contenido.caption = caption;
  const enviado = await sock.sendMessage(chatId, contenido);
  const idEnviado = enviado?.key?.id;
  if (idEnviado) yaFueProcesado(idEnviado);
  return enviado;
}

// Espera creciente para reintentar si falla la carga de grupos (ej. un
// "rate-overlimit" temporal de WhatsApp por reconectar varias veces
// seguidas): 30s, 1min, 2min. Si para entonces sigue fallando, se deja
// así hasta que se cumpla el "enfriamiento" de abajo.
const REINTENTO_GRUPOS_MS = [30000, 60000, 120000];

// refreshGroups() no se llama solo al conectar: WhatsApp también dispara
// "groups.upsert"/"groups.update" mientras la conexión está inestable, y
// cada uno arrancaba SU PROPIA cascada de reintentos sin esperar a que
// terminara la anterior — varias cascadas solapadas terminaban insistiendo
// mucho más de lo previsto contra un límite de WhatsApp que ya estaba
// activo, probablemente empeorándolo. Estas dos variables evitan eso: no
// se arranca una cascada nueva si ya hay una en curso, ni tampoco recién
// fracasó una (se espera el enfriamiento antes de volver a intentar).
let refreshEnCurso = false;
let ultimoFalloTs = 0;
const ENFRIAMIENTO_TRAS_FALLO_MS = 5 * 60 * 1000; // 5 minutos

// La lista que dio WhatsApp pasa a ser la del bot, y se guarda.
function aplicarListaDeGrupos(groupsMap) {
  botState.groups = Object.values(groupsMap)
    .map((g) => ({
      id: g.id,
      name: g.subject || "(sin nombre)",
      participants: g.participants?.length || 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  botState.gruposOrigen = "whatsapp";
  botState.gruposActualizados = Date.now();
  guardarGrupos();

  // Si Baileys v7 trae el número real junto al LID de cada participante,
  // se aprenden todas las equivalencias de una vez (sin esperar a que
  // cada persona escriba un mensaje).
  Object.values(groupsMap).forEach((g) => {
    (g.participants || []).forEach((p) => {
      const id = p.id || "";
      const alterno = p.phoneNumber || p.jid || "";
      if (esJidLid(id) && alterno && !esJidLid(alterno)) recordLidMapping(id, alterno);
      if (!esJidLid(id) && p.lid) recordLidMapping(p.lid, id);
    });
  });

  applyGroupSeed();
}

async function refreshGroups(sock, intento = 0) {
  if (intento === 0) {
    if (refreshEnCurso) return;
    if (Date.now() - ultimoFalloTs < ENFRIAMIENTO_TRAS_FALLO_MS) return;
    refreshEnCurso = true;
  }

  try {
    aplicarListaDeGrupos(await sock.groupFetchAllParticipating());
    refreshEnCurso = false;
  } catch (err) {
    console.error("No se pudo obtener la lista de grupos:", err.message);
    if (intento < REINTENTO_GRUPOS_MS.length) {
      const esperaMs = REINTENTO_GRUPOS_MS[intento];
      setTimeout(() => {
        // Si mientras tanto hubo una reconexión real, ese "sock" ya quedó
        // viejo: el reintento de la reconexión nueva se encarga solo.
        if (sock === currentSock) refreshGroups(sock, intento + 1);
      }, esperaMs);
    } else {
      refreshEnCurso = false;
      ultimoFalloTs = Date.now();
      usarGruposGuardados();
      // Antes se rendía acá hasta la próxima reconexión. Ahora sigue
      // probando cada 10 minutos mientras siga conectado.
      setTimeout(() => {
        if (sock === currentSock && botState.connected) refreshGroups(sock);
      }, REINTENTO_LARGO_GRUPOS_MS);
    }
  }
}

const REINTENTO_LARGO_GRUPOS_MS = 10 * 60 * 1000;

// "Reintentar" del panel: pide la lista ya, sin esperar los reintentos
// automáticos (que siguen igual por su lado). Devuelve si WhatsApp la dio.
async function reintentarGrupos() {
  if (!currentSock || !botState.connected) return false;
  try {
    aplicarListaDeGrupos(await currentSock.groupFetchAllParticipating());
    return true;
  } catch (err) {
    console.error("Reintentar: WhatsApp tampoco dio la lista de grupos:", err.message);
    return false;
  }
}

// Llega un mensaje de un grupo que no está en la lista (WhatsApp no la dio,
// o el bot recién entró): se le pregunta a WhatsApp solo por ese grupo, para
// saber su nombre antes de decidir qué hacer con el mensaje. Si no contesta
// en 5 segundos se sigue sin él, como antes, y no se vuelve a preguntar por
// ese grupo durante 10 minutos.
const GRUPO_SUELTO_ESPERA_MS = 5000;
const GRUPO_SUELTO_ENFRIAMIENTO_MS = 10 * 60 * 1000;
const grupoSueltoFallo = new Map(); // id del grupo -> cuándo falló

async function buscarGrupoSuelto(sock, chatId) {
  if (!chatId || !chatId.endsWith("@g.us")) return null;
  if (Date.now() - (grupoSueltoFallo.get(chatId) || 0) < GRUPO_SUELTO_ENFRIAMIENTO_MS) return null;
  try {
    const meta = await Promise.race([
      sock.groupMetadata(chatId),
      new Promise((_, rechazar) => setTimeout(() => rechazar(new Error("no contestó a tiempo")), GRUPO_SUELTO_ESPERA_MS)),
    ]);
    const grupo = { id: chatId, name: meta?.subject || "(sin nombre)", participants: meta?.participants?.length || 0 };
    if (!botState.groups.some((g) => g.id === chatId)) {
      botState.groups = [...botState.groups, grupo].sort((a, b) => a.name.localeCompare(b.name));
      guardarGrupos();
      applyGroupSeed();
    }
    return grupo;
  } catch (err) {
    grupoSueltoFallo.set(chatId, Date.now());
    console.error(`No se pudo saber qué grupo es ${chatId}:`, err.message);
    return null;
  }
}

// La primera vez que aparece un grupo con un nombre conocido de groupSeed.js,
// le aplica su sector y sus keywords especiales automáticamente. Si ya se
// configuró antes (a mano o por un seed anterior), no lo vuelve a tocar.
function applyGroupSeed() {
  // "Hola" es solo de prueba: sale de Sector Base y queda en "Otros" (ahí
  // está apagado salvo que se prenda). Una sola vez: si después se mueve a
  // mano, se respeta.
  if (!migracionHecha("holaAOtros")) {
    const hola = botState.groups.find((g) => g.name.trim().toUpperCase() === "HOLA");
    if (hola) {
      if (getGroupSector(hola.id) === "base") setGroupSector(hola.id, DEFAULT_SECTOR);
      marcarMigracion("holaAOtros");
    }
  }

  botState.groups.forEach((g) => {
    const sectorId = sectorSeedByName[g.name];
    if (sectorId && !hasGroupSector(g.id)) {
      setGroupSector(g.id, sectorId);
    }

    const frases = specialSeedByName[g.name];
    if (frases && !dynamicKeywords.hasSpecialForGroup(g.id)) {
      frases.forEach((frase) => dynamicKeywords.addSpecialForGroup(g.id, frase));
    }

    const excepcionesPorNumero = numberExceptionSeed[g.name];
    if (excepcionesPorNumero) {
      Object.entries(excepcionesPorNumero).forEach(([numero, frasesExcepcion]) => {
        if (!numberExceptions.hasExceptions(g.id, numero)) {
          // Cada frase puede venir como texto simple (arranca activa) o
          // como { phrase, active } si debe arrancar apagada.
          frasesExcepcion.forEach((item) => {
            const frase = typeof item === "string" ? item : item.phrase;
            const activa = typeof item === "string" ? true : item.active !== false;
            numberExceptions.addException(g.id, numero, frase);
            if (!activa) numberExceptions.setExceptionActive(g.id, numero, frase, false);
          });
        }
      });
    }
  });
}

// Cierra sesión de WhatsApp y borra las credenciales guardadas,
// para que el bot vuelva a mostrar un QR nuevo listo para vincular.
async function logoutBot() {
  if (!currentSock) return;
  try {
    await currentSock.logout();
  } catch (err) {
    console.error("Error al cerrar sesión:", err.message);
  }
}

// Antes se reconectaba AL INSTANTE y sin límite. Cuando WhatsApp está
// rechazando la conexión (rate limit tras varios intentos seguidos), eso
// se volvía un bucle: cerrar → reconectar → cerrar → reconectar... Cada
// intento empeoraba el bloqueo y lo alargaba, por eso se veían decenas de
// "Conexión cerrada. Reconectando..." seguidas y a veces tardaba horas en
// volver. Ahora cada reintento seguido espera más, y el contador se
// reinicia apenas la conexión vuelve a abrir.
const ESPERA_RECONEXION_MS = [1000, 2000, 5000, 15000, 30000, 60000];
let intentosReconexion = 0;
let reconexionProgramada = false;

function programarReconexion(motivo) {
  if (reconexionProgramada) return; // ya hay una en camino: no encimar otra
  reconexionProgramada = true;
  const espera = ESPERA_RECONEXION_MS[Math.min(intentosReconexion, ESPERA_RECONEXION_MS.length - 1)];
  intentosReconexion++;
  console.log(`${motivo} Reintentando en ${Math.round(espera / 1000)}s...`);
  setTimeout(() => {
    reconexionProgramada = false;
    startBot().catch((err) => console.error("Error al reconectar:", err.message));
  }, espera);
}

// ---------- Lo pendiente que WhatsApp entrega al conectar ----------
// Al conectar, WhatsApp manda lo pendiente en tandas de 100 y no manda NADA
// más (ni los mensajes nuevos) hasta que cada cosa de la tanda esté
// confirmada. Desde fines de noviembre de 2026 los estados (historias)
// llegan como <status>, que esta versión de Baileys no conoce y nunca
// confirma: la fila quedaba trabada, cada ~50 min WhatsApp cortaba la
// conexión y el bot no veía los mensajes de los grupos. Acá se confirman
// esos estados y, si la fila se queda quieta sin terminar, se pide la
// tanda siguiente. (Lo mismo que en MORA.)
const PAUSA_TANDA_MS = 4000;
// Lo que esta versión de Baileys sabe procesar de lo pendiente (y confirma).
const TIPOS_DE_BAILEYS = new Set(["message", "receipt", "notification", "call"]);
// Lo que llega en vivo y Baileys ya maneja (o que no lleva confirmación).
const TIPOS_CONOCIDOS = new Set([
  "message", "receipt", "notification", "call", "status", "iq", "ib", "ack", "presence",
  "chatstate", "success", "failure", "stream:error", "xmlstreamend", "notice",
]);
function atenderPendientesDeWhatsApp(sock) {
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
      console.log(`WhatsApp mandó algo que no conozco ("${node.tag}"): lo confirmé para que no se trabe la fila.`);
    }
  });

  ws.on("CB:ib,,offline", () => {
    if (terminado) return;
    terminado = true;
    console.log(`WhatsApp terminó de entregar lo pendiente (${recibidos} cosas, ${tandasPedidas} tandas extra).`);
  });

  const reloj = setInterval(() => {
    if (terminado || !(!currentSock || sock === currentSock)) return clearInterval(reloj);
    if (!ultimo || Date.now() - ultimo < PAUSA_TANDA_MS) return;
    ultimo = 0; // se vuelve a pedir solo cuando llegue algo de la tanda nueva
    tandasPedidas += 1;
    if (tandasPedidas === 1 || tandasPedidas % 10 === 0) {
      console.log(`Pidiendo a WhatsApp más pendientes (tanda ${tandasPedidas + 1}, van ${recibidos}).`);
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
    if (terminado || !(!currentSock || sock === currentSock) || !recibidos) return;
    console.log(`⚠️ WhatsApp no termina de entregar lo pendiente (van ${recibidos}: ${JSON.stringify(porTipo)}). Puede haber algo nuevo que no se confirma.`);
  }, 3 * 60 * 1000);
  vigia.unref?.();
}

async function startBot() {
  // Mientras conecta, el panel ya muestra la última lista de grupos.
  usarGruposGuardados();
  const { state, saveCreds } = await useMultiFileAuthState(SESSION_PATH);
  const version = await versionWhatsApp((m) => console.log(m));

  const sock = makeWASocket({
    version,
    auth: state,
    logger: P({ level: "silent" }),
  });

  currentSock = sock;
  atenderPendientesDeWhatsApp(sock);

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", (update) => {
    // Un socket viejo sigue emitiendo eventos un rato después de que ya se
    // creó el nuevo. Si no se ignoran, el "close" del viejo dispara OTRA
    // reconexión en paralelo: terminan dos sockets vivos peleándose la
    // misma sesión, y WhatsApp corta los dos.
    if (sock !== currentSock) return;

    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      botState.qr = qr;
      console.log("\nEscanea este código QR con WhatsApp (Dispositivos vinculados):\n");
      qrcode.generate(qr, { small: true });
    }

    if (connection === "close") {
      botState.connected = false;
      // No se vacía: se queda con la última lista buena (guardada en disco),
      // para que el panel no muestre "Grupos (0)" mientras reconecta.
      if (botState.gruposOrigen === "whatsapp") botState.gruposOrigen = "guardada";
      usarGruposGuardados();
      const shouldReconnect =
        lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;

      if (shouldReconnect) {
        // El código y el motivo: "Stream Errored (ack)" cada ~50 min es la
        // señal de que la fila de pendientes se trabó (ver atenderPendientesDeWhatsApp).
        const codigo = lastDisconnect?.error?.output?.statusCode;
        const detalle = String(lastDisconnect?.error?.message || "").slice(0, 100);
        programarReconexion(`Conexión cerrada (${codigo || "sin código"}${detalle ? `: ${detalle}` : ""}).`);
      } else {
        console.log("Sesión cerrada. Generando un nuevo QR para vincular...");
        fs.rmSync(SESSION_PATH, { recursive: true, force: true });
        intentosReconexion = 0; // el usuario está esperando el QR: sin castigo de espera
        programarReconexion("Sesión cerrada.");
      }
    } else if (connection === "open") {
      botState.connected = true;
      botState.qr = null;
      intentosReconexion = 0; // conectó bien: la próxima caída vuelve a empezar desde 1s
      console.log("Bot conectado a WhatsApp correctamente.");
      refreshGroups(sock);
    }
  });

  // Mantiene la lista de grupos al día si se crean, editan o el bot se une/sale de uno
  sock.ev.on("groups.upsert", () => refreshGroups(sock));
  sock.ev.on("groups.update", () => refreshGroups(sock));

  // Detección de palabra clave y respuesta citando el mensaje original.
  // WhatsApp a veces entrega varios mensajes juntos en un mismo evento
  // (por ejemplo si se mandan seguidos), así que hay que revisarlos todos,
  // no solo el primero.
  sock.ev.on("messages.upsert", async ({ messages }) => {
    for (const msg of messages) {
      if (!msg?.message) continue;
      // Dos protecciones contra responder dos veces lo mismo tras una
      // reconexión: no procesar un ID ya visto, y descartar lo que sea
      // historial viejo. NO se filtra por "type" porque los mensajes que
      // escribe el propio dueño (los de la caja chica) no siempre llegan
      // como "notify".
      if (yaFueProcesado(msg.key.id)) continue;
      if (esMensajeViejo(msg)) continue;

      const chatId = msg.key.remoteJid;
      const grupoActual = botState.groups.find((g) => g.id === chatId) || (await buscarGrupoSuelto(sock, chatId));
      const rawText = extractText(msg).trim();

      // Grupos que este bot no debe tocar en absoluto (ver
      // IGNORED_GROUP_NAMES): ni caja chica, ni keywords, ni nada.
      if (grupoActual && IGNORED_GROUP_NAMES.has(grupoActual.name.trim().toUpperCase())) continue;

      // Cotización de delivery: corre igual antes del "fromMe continue" de
      // más abajo, porque uno de los dos números autorizados (en "CARTAS
      // RESTAURANTES") es justo el que tiene vinculado el bot (los mensajes
      // que él manda llegan como fromMe). Si no cita un mensaje de
      // cotización pendiente, no hace nada acá y el mensaje sigue su camino
      // normal (pedidos del grupo).
      if (grupoActual && quoteConfig.isQuoteGroup(grupoActual.name)) {
        const stanzaId = extractQuotedStanzaId(msg);
        const pendiente = stanzaId ? pendingQuotes.get(stanzaId) : null;
        if (pendiente) {
          const autorizado = msg.key.fromMe
            ? true
            : quoteConfig.canQuote((await resolverSenderNumber(sock, msg.key)).senderNumber);
          if (autorizado) {
            const precio = parsePrecioCotizacion(rawText);
            if (precio != null) {
              pendingQuotes.remove(stanzaId);
              reportarCotizacionDelivery(pendiente.codigo, precio)
                .then(() =>
                  sock
                    .sendMessage(chatId, { text: `✅ Cotización registrada: S/ ${precio}` }, { quoted: msg })
                    .catch(() => {})
                )
                .catch((err) => console.error("Error al reportar cotización de delivery:", err.message));
              continue;
            }
          }
        }
      }

      // Fuera de la caja chica, los mensajes propios se ignoran como
      // siempre: el bot jamás debe responderse a sí mismo.
      if (msg.key.fromMe) continue;

      // El registro de remitentes corre SIEMPRE (aunque el bot esté
      // inactivo), para poder observar desde el panel quién escribe y si
      // quedó bloqueado — sin que el bot responda. Solo se registran
      // mensajes de grupos (no estados ni chats privados).
      const { senderJid, senderNumber } = await resolverSenderNumber(sock, msg.key);
      // En un grupo de "solo autorizados" se trata a todos como bloqueados:
      // así solo pasan los que tengan una frase por sector activa, que es
      // exactamente el mismo permiso que ya usaban los números ignorados.
      const bloqueadoGlobal =
        excludedNumbers.isExcluded(senderNumber) || esGrupoSoloAutorizados(grupoActual?.name);
      if (chatId.endsWith("@g.us")) {
        logSender(chatId, grupoActual?.name || chatId, senderJid, senderNumber, bloqueadoGlobal, extractText(msg));

        // Leer en voz alta en el celular (ver vozPedidos.js). Corre con el
        // bot prendido o apagado: se prende y se apaga en la app. El
        // restaurante es todo número que no está en la lista de ignorados
        // (o, en los grupos de "solo autorizados", el que tiene sus frases).
        vozPedidos.revisarMensaje({
          grupoNombre: grupoActual?.name || "",
          esOtros: getGroupSector(chatId) === DEFAULT_SECTOR,
          esDelRestaurante: !bloqueadoGlobal || numberExceptions.hasExceptions(chatId, senderNumber),
          rawText,
          nombre: msg.pushName || "",
          tipo: tipoParaVoz(msg),
        });
      }

      // OJO: acá NO se corta por botState.active. Un pedido para más tarde
      // ("moto para las 6") tiene que guardarse en la lista aunque el bot
      // esté apagado — si no, se pierde en silencio y ni te enteras, que
      // es justo lo que pasaba. El corte por bot apagado está más abajo,
      // pegado al momento de MARCAR, que es lo que sí necesita el bot
      // prendido.
      //
      // Escrito antes de que prendieras el bot: no se marca (ver
      // esAnteriorALaActivacion).
      if (esAnteriorALaActivacion(msg)) continue;

      // Modo alerta (ver alertaPedidos.js): una ubicación, el contacto o el
      // número del cliente, o datos reenviados avisan que viene un pedido.
      // El grupo queda unos minutos con la espera corta, para ganar cuando
      // escriban "pedido listo". No responde nada todavía. Va antes de los
      // cortes de abajo porque una ubicación no tiene texto y lo reenviado
      // no cuenta para las palabras clave.
      if (chatId.endsWith("@g.us") && !excludedNumbers.isExcluded(senderNumber)) {
        const senal = alertaPedidos.detectarSenal({
          esUbicacion: tieneUbicacion(msg),
          esContacto: tieneContacto(msg),
          esReenviado: esMensajeReenviado(msg),
          rawText,
        });
        if (senal) {
          const nueva = !alertaPedidos.enAlerta(chatId);
          if (alertaPedidos.activar(chatId, senal, grupoActual?.name) && nueva) {
            console.log(`⚡ Alerta en ${grupoActual?.name || chatId}: ${senal}`);
          }
        }
      }

      const text = normalizeText(rawText);
      const esImagenTrigger = mediaTriggers.isEnabled("imagen", grupoActual?.name) && tieneImagen(msg);
      const esContactoTrigger = mediaTriggers.isEnabled("contacto", grupoActual?.name) && tieneContacto(msg);
      const esAudioTrigger =
        mediaTriggers.isEnabled("audio", grupoActual?.name) &&
        esNotaDeVozCorta(msg, mediaTriggers.getAudioMaxSegundos());
      if (!text && !esImagenTrigger && !esContactoTrigger && !esAudioTrigger) continue;

      // Datos del cliente reenviados + número (ver datosReenviados.js). En
      // los grupos prendidos en el panel, un local a veces no manda palabra
      // clave: reenvía la dirección y después manda el número del cliente.
      // El número confirma el pedido y el "Voy" cita la dirección.
      //
      // Va ANTES del corte de reenviados: justo esos son los que hay que
      // guardar. Y no le abre la puerta a nada más — un reenviado sigue sin
      // contar para las palabras clave.
      const escritoMs = fechaDelMensajeMs(msg) ?? Date.now();
      const datosClienteActivo = !bloqueadoGlobal && mediaTriggers.isEnabled("datosCliente", grupoActual?.name);
      if (datosClienteActivo) {
        if (datosReenviados.esNumeroDeCliente(rawText)) {
          const datos = datosReenviados.tomarDatos(chatId, senderNumber, escritoMs);
          if (datos) {
            const marcado = await despacharDatosCliente(sock, { chatId, grupoActual, senderNumber, datos });
            if (marcado) break;
            continue;
          }
        } else if (esMensajeReenviado(msg) && rawText) {
          datosReenviados.guardarDatos(chatId, senderNumber, {
            ms: escritoMs,
            rawText,
            quotedStub: construirQuotedStub(msg, chatId, senderJid, rawText),
          });
        }
      }

      // Los mensajes reenviados no cuentan nunca (ni para keywords, ni
      // especiales, ni excepciones): suelen ser direcciones o pedidos
      // copiados de otro chat, no un pedido directo.
      if (esMensajeReenviado(msg)) continue;

      const { match, configuradoAMano } = analizarDeteccion(text, chatId, senderNumber, grupoActual, {
        bloqueadoGlobal,
        esImagenTrigger,
        esContactoTrigger,
        esAudioTrigger,
      });

      if (!match) continue;

      // Se anota la palabra clave para la regla de datos reenviados: si en
      // este mismo minuto llegan datos + número, ese pedido ya se marcó con
      // esta palabra y no hay que responder de nuevo. Una foto, un contacto
      // o una nota de voz no son "palabra clave".
      if (datosClienteActivo && !MATCHES_DE_ARCHIVO.has(match.keyword)) {
        datosReenviados.registrarClave(chatId, senderNumber, escritoMs);
      }

      // Si el mensaje menciona una hora o una cantidad de minutos fuera de
      // la ventana del sector, no responde todavía. Si la espera automática
      // está activa (panel principal), el pedido queda guardado para
      // marcarse solo cuando el tiempo restante entre en la ventana — sin
      // que el local tenga que volver a escribir.
      const sectorId = getGroupSector(chatId);
      const focusedGroups = getFocusedGroups();
      const enModoEnfoque = focusedGroups.length > 0;

      // Estos filtros se revisan ANTES de guardar en la lista de espera.
      // Si el grupo o su sector están apagados, el pedido no se va a
      // marcar nunca; guardarlo solo llenaría la lista de cosas muertas.
      //
      // El modo enfoque es un filtro ADICIONAL, no un reemplazo: si el
      // grupo no está enfocado, no responde. Pero igual necesita cumplir
      // lo de siempre (sector activo, grupo activo) tanto con enfoque como
      // sin él. Cada sector tiene DOS interruptores independientes: uno
      // para sus grupos que remarcan normal y otro para los que están sin
      // remarcar — acá se usa el que corresponda.
      if (enModoEnfoque && !focusedGroups.includes(chatId)) continue;
      if (!isGroupSectorActiveEfectivo(chatId, sectorId)) continue;
      if (!isGroupActive(chatId)) continue;

      // Segunda opinión: la palabra clave dijo que sí, pero ¿de verdad
      // están pidiendo un motorizado? Frena los casos donde la lista de
      // palabras excluidas no alcanza (ver aiClassifier.js).
      //
      // Va DESPUÉS de los filtros de grupo/sector/enfoque: si el bot no le
      // iba a responder a ese grupo, no tiene sentido pagar una consulta
      // para averiguar algo que no se va a usar.
      //
      // Y va ANTES de la ventana de tiempo: si no es un pedido, tampoco
      // hay que guardarlo en la lista de espera.
      //
      // Si no hay llave configurada, o la IA falla o tarda más de 1 seg,
      // devuelve true y todo sigue igual que antes. Nunca puede hacer que
      // se pierda un pedido.
      //
      // No aplica a fotos, contactos ni notas de voz: ahí el pedido es el
      // archivo, no el texto. Una foto con el pie "gracias" es igual un
      // pedido, y la IA leyendo solo ese "gracias" diría que no.
      //
      // Tampoco aplica al sector "Otros", que es el cajón de los grupos
      // olvidados (todo grupo sin sector asignado cae ahí). No vale la
      // pena pagar por revisar locales que hoy no le importan a nadie. El
      // día que uno vuelve a pedir y se le asigna un sector de verdad, la
      // IA empieza a revisarlo sola, sin configurar nada.
      // Una sola consulta responde las dos cosas: si es pedido de verdad y
      // para cuándo es. La hora solo se usa si las reglas de siempre no
      // entendieron nada (ver calcularObjetivoTiempo).
      //
      // Tampoco opina cuando la frase la autorizaste tú a mano para ese
      // número y ese grupo (el caso de REPORTES): ahí ya dijiste que eso es
      // un pedido, y no tiene por qué venir la IA a contradecirte.
      const esTriggerDeArchivo = esImagenTrigger || esContactoTrigger || esAudioTrigger;
      const esSectorOlvidado = sectorId === DEFAULT_SECTOR;
      //
      // Y tampoco opina cuando el mensaje es SOLO la palabra clave más
      // relleno: "box", "moto porfa", "hola chicos moto". Eso es un llamado
      // y punto (ver PALABRAS_DE_RELLENO). Los falsos positivos que molestan
      // siempre traen algo más — "gracias", "cuanto", "ya no" — y esos sí se
      // consultan.
      //
      // Esto no es solo puntería: es velocidad. Los pedidos más comunes son
      // justo estos, y ahora se marcan sin esperar medio segundo. Acá se
      // compite contra otros delivery que responden en 1 o 2 segundos.
      //
      // Lo mismo con las frases largas ("alguien puede acercarse"): son
      // inequívocas, no hay nada que preguntar.
      const esLlamadoCorto = esSoloLaClave(text, match) || esFraseInequivoca(text, match);

      // Las frases que le enseñaste al filtro valen SIEMPRE que llegue esa
      // frase exacta, aunque sea un llamado corto o un grupo de "Otros": no
      // cuestan nada (no se le pregunta a nadie) y es lo que decidiste tú.
      // Solo no se meten con fotos/contactos/notas de voz ni con lo que
      // autorizaste a mano para ese número o grupo, que es más específico.
      const ensenada = esTriggerDeArchivo || configuradoAMano ? null : aiEjemplos.buscarExacto(rawText, chatId);
      if (ensenada && !ensenada.esPedido) continue;

      let horaIA = null;
      // En alerta (ver alertaPedidos.js) no se espera a la IA: las señales
      // ya dijeron que viene un pedido, y esperarla es justo lo que hace
      // perder la carrera. Lo que ya decidió antes para esta frase (sale de
      // memoria, al instante) se respeta; si es nueva, se le pregunta igual
      // pero sin esperarla, para que la próxima vez ya la sepa.
      const alerta = alertaPedidos.enAlerta(chatId);
      if (alerta && !ensenada && !esTriggerDeArchivo && !esSectorOlvidado && !configuradoAMano && !esLlamadoCorto) {
        const conocida = aiClassifier.getDecision(rawText, chatId);
        if (conocida && !conocida.esPedido) continue;
        if (conocida) horaIA = conocida.hora || null;
        else aiClassifier.analizar(rawText, match.keyword, chatId).catch(() => {});
      } else if (!ensenada && !esTriggerDeArchivo && !esSectorOlvidado && !configuradoAMano && !esLlamadoCorto) {
        const veredicto = await aiClassifier.analizar(rawText, match.keyword, chatId);
        if (!veredicto.esPedido) {
          // Un bot callado se ve igual que un bot que no vio nada, así que un
          // error del filtro se descubre perdiendo un pedido. Por eso se avisa
          // la PRIMERA vez que frena una frase — nunca en las repeticiones,
          // que ya salen de memoria y no volverían a sorprender.
          if (veredicto.consultada) {
            avisarFrenadoPorIA({
              chatId,
              groupName: grupoActual?.name || chatId,
              senderNumber,
              rawText,
              keyword: match.keyword,
              matchIndex: match.index,
              matchLength: match.length,
              quotedStub: construirQuotedStub(msg, chatId, senderJid, rawText),
            });
          }
          continue;
        }
        horaIA = veredicto.hora;
      }

      const marcado = await despacharPedido(sock, {
        chatId,
        grupoNombre: grupoActual?.name,
        sectorId,
        senderNumber,
        rawText,
        text,
        keyword: match.keyword,
        matchIndex: match.index,
        matchLength: match.length,
        horaIA,
        quotedMsg: msg,
        quotedStub: construirQuotedStub(msg, chatId, senderJid, rawText),
      });
      if (marcado) break;
    }
  });

  return sock;
}

// Lo que "match" devuelve para los pedidos que no son texto.
const MATCHES_DE_ARCHIVO = new Set(["(foto)", "(contacto)", "(nota de voz)"]);

// La última parte del camino de un pedido ya decidido: la ventana de tiempo
// (y la lista de espera), el corte por bot apagado y el "Voy". La usan el
// flujo de palabras clave y el de datos reenviados — está en un solo lugar
// para que los dos no se separen con el tiempo. Devuelve true si se marcó.
async function despacharPedido(
  sock,
  { chatId, grupoNombre, sectorId, senderNumber, rawText, text, keyword, matchIndex, matchLength, horaIA, quotedMsg, quotedStub }
) {
  const groupName = grupoNombre || chatId;

  const ventana = evaluarVentanaTiempo(text, sectorId, getPeruNow(), grupoNombre, horaIA);
  if (!ventana.enVentana) {
    // El pedido se guarda SIEMPRE, aunque la espera automática esté
    // apagada. Antes solo se guardaba con el interruptor prendido, así
    // que apagado el pedido se perdía sin dejar rastro. Ahora el
    // interruptor decide solo si el bot lo marca solo o si queda en la
    // lista esperando que se decida a mano (el local puede cancelar).
    if (ventana.esperaMs !== null) {
      pendingTimeMatches.add({
        chatId,
        groupName,
        senderNumber,
        rawText,
        keyword,
        matchIndex,
        matchLength,
        quotedStub,
        targetFireMs: Date.now() + ventana.esperaMs,
        // A qué hora es el pedido en sí. Se guarda aparte de
        // targetFireMs (que es cuándo lo marca el bot) para poder
        // mostrar las dos cosas: "sale 18:00 · marco 17:45".
        horaPedidoMs: ventana.targetMs || null,
      });
      // Se reprograma al toque: si este pedido es el más cercano, hay
      // que apuntarle a él y no esperar al próximo barrido.
      programarProximoPendiente();
    }
    return false;
  }

  // "Mi asistente": dónde y a qué hora hay pedidos (marcados o no).
  asistente.anotar("pedido", { grupoId: chatId, grupo: groupName, sector: sectorId, prendido: botState.active });

  // Recién acá se corta por bot apagado: MARCAR sí necesita el bot
  // prendido. Lo de arriba (guardar un pedido para más tarde) no, y
  // por eso el corte bajó hasta este punto.
  if (!botState.active) return false;

  const sinRemarcar = isGroupSinRemarcarEfectivo(chatId, sectorId);

  return marcarPedido(sock, {
    chatId,
    groupName,
    senderNumber,
    rawText,
    keyword,
    matchIndex,
    matchLength,
    sinRemarcar,
    quotedMsg,
  });
}

// Datos del cliente reenviados + número (ver datosReenviados.js): el número
// ya confirmó el pedido. Pasa por los mismos filtros de grupo que un pedido
// con palabra clave, pero NO por la IA: es una regla que Patrick prendió para
// ese grupo, igual que la foto o la nota de voz. El "Voy" cita la dirección
// reenviada, no el número.
async function despacharDatosCliente(sock, { chatId, grupoActual, senderNumber, datos }) {
  const sectorId = getGroupSector(chatId);
  const focusedGroups = getFocusedGroups();
  if (focusedGroups.length > 0 && !focusedGroups.includes(chatId)) return false;
  if (!isGroupSectorActiveEfectivo(chatId, sectorId)) return false;
  if (!isGroupActive(chatId)) return false;

  return despacharPedido(sock, {
    chatId,
    grupoNombre: grupoActual?.name,
    sectorId,
    senderNumber,
    rawText: datos.rawText,
    text: normalizeText(datos.rawText),
    keyword: "datos del cliente",
    matchIndex: 0,
    matchLength: 0,
    horaIA: null,
    quotedMsg: datos.quotedStub,
    quotedStub: datos.quotedStub,
  });
}

// Manda el "Voy" (citando el mensaje original salvo que el grupo sea "sin
// remarcar"), lo registra en el historial, avisa por notificación push, y
// apaga el bot — el mismo flujo sin importar si el pedido se marcó al
// toque o quedó en espera y se está marcando ahora. Devuelve true si se
// mandó con éxito.
async function marcarPedido(
  sock,
  { chatId, groupName, senderNumber, rawText, keyword, matchIndex, matchLength, sinRemarcar, quotedMsg }
) {
  const entry = {
    chatId,
    groupName,
    senderNumber,
    text: rawText || "📷 (foto sin texto)",
    matchIndex,
    matchLength,
    keyword,
    response: defaultResponse,
    time: new Date().toISOString(),
    sent: false,
  };
  botState.lastActivity = entry;

  // Pequeña espera antes de responder, para que se sienta más natural.
  // Si el grupo tiene un delay personalizado (panel > Delays por grupo),
  // ese gana; si no, se usa el global de siempre. Si el grupo está en
  // alerta (ver alertaPedidos.js), la espera corta de la alerta.
  const delayNormal = groupDelays.getDelay(groupName) ?? getResponseDelay();
  const alerta = alertaPedidos.enAlerta(chatId);
  const delayMs = alertaPedidos.esperaPara(chatId, delayNormal);
  entry.delayMs = delayMs;
  if (alerta) {
    entry.alerta = alerta.senal;
    console.log(`⚡ Voy en alerta en ${groupName}: ${delayMs} ms (normal ${delayNormal} ms), por ${alerta.senal}`);
  }
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  // Ya se marcó (o se intentó): el grupo vuelve a su espera de siempre.
  alertaPedidos.terminar(chatId);

  try {
    await enviarMensaje(
      sock,
      chatId,
      { text: defaultResponse },
      sinRemarcar || !quotedMsg ? {} : { quoted: quotedMsg }
    );
    entry.sent = true;
    botState.history.unshift(entry);
    resumenDia.registrar(chatId, groupName);
    asistente.anotar("marcado", { grupoId: chatId, grupo: groupName, sector: getGroupSector(chatId) });
    if (botState.history.length > MAX_HISTORY) botState.history.length = MAX_HISTORY;

    // Avisa por notificación push (si hay algún dispositivo suscrito)
    // que el bot acaba de responder, sin bloquear el resto del flujo.
    pushSubscriptions
      .notifyAll({
        title: "🤖 El bot respondió",
        body: `${entry.groupName}: "${keyword}"`,
      })
      .catch((err) => console.error("Error al mandar notificación push:", err.message));

    // El bot se apaga solo después de responder: hay que reactivarlo a mano.
    setBotActivo(false, "pedido");
    return true;
  } catch (err) {
    console.error("Error al enviar la respuesta:", err.message);
    entry.error = err.message;
    return false;
  }
}

// Revisa cada 30s los pedidos que quedaron en espera por la ventana de
// tiempo (ver evaluarVentanaTiempo) y marca los que ya llegaron a su hora.
// Respeta el botón general: si el bot está en pausa, no marca nada — igual
// que un pedido normal, que tampoco se marcaría con el bot apagado.
// Evita que dos revisiones corran a la vez. Ahora que además del barrido
// hay un temporizador exacto, los dos podrían dispararse casi juntos: sin
// esta guarda, ambos verían el mismo pedido antes de que ninguno lo saque
// de la cola y se marcaría dos veces.
let revisandoPendientes = false;

async function checkPendingTimeMatches() {
  if (!currentSock || !botState.connected) return;
  if (revisandoPendientes) return;
  revisandoPendientes = true;
  try {
    await revisarPendientes();
  } finally {
    revisandoPendientes = false;
    programarProximoPendiente();
  }
}

async function revisarPendientes() {
  const due = pendingTimeMatches.getDue(Date.now());
  if (due.length === 0) return;

  // El bot marca solo cuando la espera automática está prendida Y el bot
  // está activo. Si no, el pedido NO se pierde: se avisa una sola vez al
  // celular y queda en la lista para marcarlo (o descartarlo) a mano.
  // Esto es lo que permite dejar la espera apagada y aun así ver lo que
  // viene, que es justo cuando el local todavía puede cancelar.
  if (!getEsperaAutomaticaActiva() || !botState.active) {
    for (const p of due) {
      if (p.avisado) continue;
      pendingTimeMatches.marcarAvisado(p.id);
      pushSubscriptions
        .notifyAll({
          title: "⏳ Pedido listo para marcar",
          body: `${p.groupName}: "${String(p.rawText || "").slice(0, 80)}"`,
          // Con el id, la notificación puede traer el botón para marcarlo
          // sin abrir el panel (ver sw.js). El nombre del grupo va aparte
          // para poder decir en la confirmación de QUÉ pedido fue.
          pendienteId: p.id,
          groupName: p.groupName,
        })
        .catch((err) => console.error("Error al avisar de un pedido en espera:", err.message));
    }
    return;
  }

  for (const p of due) {
    // marcarPedido APAGA el bot al responder — es a propósito: se toma un
    // pedido y se pausa. Si dos pedidos en espera llegan a su hora en la
    // misma revisión, sin esta guarda se marcaban los dos seguidos, con el
    // bot ya apagado desde el primero.
    //
    // Los que quedan NO se pierden: siguen en la cola y se avisan al celular
    // en la próxima revisión (que ya entra por la rama de "bot apagado").
    if (!botState.active) break;

    // Se saca de la cola ANTES de marcar (igual que los mensajes
    // programados): si falla el envío, no se reintenta solo para no
    // duplicar si el problema era transitorio.
    pendingTimeMatches.remove(p.id);

    const sectorId = getGroupSector(p.chatId);
    const focusedGroups = getFocusedGroups();
    const enModoEnfoque = focusedGroups.length > 0;
    // Se revisan de nuevo las condiciones operativas (pudieron cambiar en
    // los minutos de espera): grupo/sector activos, modo enfoque. El
    // número bloqueado y la palabra clave NO se vuelven a revisar, porque
    // ya se decidieron con el mensaje original.
    if (enModoEnfoque && !focusedGroups.includes(p.chatId)) continue;
    if (!isGroupSectorActiveEfectivo(p.chatId, sectorId)) continue;
    if (!isGroupActive(p.chatId)) continue;

    const sinRemarcar = isGroupSinRemarcarEfectivo(p.chatId, sectorId);
    const marcado = await marcarPedido(currentSock, {
      chatId: p.chatId,
      groupName: p.groupName,
      senderNumber: p.senderNumber,
      rawText: p.rawText,
      keyword: p.keyword,
      matchIndex: p.matchIndex,
      matchLength: p.matchLength,
      sinRemarcar,
      quotedMsg: p.quotedStub,
    });
    // Igual que el flujo normal: un pedido marcado apaga el bot, así que
    // el resto de la cola espera al próximo tick (si se reactiva antes).
    if (marcado) break;
  }
}

// Además del barrido de abajo, se programa un temporizador EXACTO para el
// próximo pedido que toca. Con solo el barrido cada 30s, un pedido que
// entraba en ventana a las 17:45:00 se marcaba recién en el siguiente
// tick: hasta 30-40 segundos tarde. Con esto se marca al segundo.
//
// El barrido se mantiene como red de seguridad: cubre los reinicios (los
// temporizadores viven en memoria y se pierden) y los pedidos que caen
// más lejos de lo que conviene dejar programado.
let timerProximoPendiente = null;
const MAX_ADELANTO_TIMER_MS = 5 * 60000;

function programarProximoPendiente() {
  if (timerProximoPendiente) {
    clearTimeout(timerProximoPendiente);
    timerProximoPendiente = null;
  }
  const pendientes = pendingTimeMatches.getAll();
  if (pendientes.length === 0) return;

  // getAll() viene ordenado por targetFireMs, así que el primero es el que toca.
  const espera = pendientes[0].targetFireMs - Date.now();
  // Los que faltan mucho no se programan todavía: ya los agarrará el
  // barrido cuando se acerquen, y así el temporizador siempre apunta a
  // algo cercano (un setTimeout de horas es frágil y no aporta).
  if (espera > MAX_ADELANTO_TIMER_MS) return;

  timerProximoPendiente = setTimeout(() => {
    timerProximoPendiente = null;
    checkPendingTimeMatches().catch((err) => console.error("Error en checkPendingTimeMatches:", err.message));
  }, Math.max(0, espera));
}

setInterval(() => {
  checkPendingTimeMatches().catch((err) => console.error("Error en checkPendingTimeMatches:", err.message));
}, 30000);

// Marca a mano un pedido de la lista de espera, desde el panel. Sirve para
// cuando la espera automática está apagada: se ve lo que viene y se decide
// uno por uno, en vez de que el bot marque solo algo que el local quizá ya
// canceló. No mira la hora: si se pide marcar, se marca.
// Avisa que el filtro frenó un mensaje. Se guarda lo necesario para poder
// mandar el "Voy" desde la notificación, citando el mensaje original.
function avisarFrenadoPorIA(datos) {
  const registro = aiBlocked.add(datos);
  pushSubscriptions
    .notifyAll({
      title: "🤔 El filtro frenó un mensaje",
      body: `${registro.groupName}: "${String(registro.rawText || "").slice(0, 80)}"`,
      frenadoId: registro.id,
      groupName: registro.groupName,
    })
    .catch((err) => console.error("Error al avisar de un mensaje frenado:", err.message));
}

// "Sí era pedido": corrige la memoria PARA SIEMPRE y, si todavía está a
// tiempo, manda el "Voy". La corrección va primero a propósito — es lo que
// evita que el error se repita, y no depende de que WhatsApp responda.
async function marcarFrenadoAhora(id) {
  const f = aiBlocked.getById(id);
  if (!f) throw new Error("Ese aviso ya no está.");

  aiClassifier.guardarDecision(f.rawText, true, true);
  const aTiempo = aiBlocked.sePuedeMarcar(f);
  aiBlocked.remove(f.id);

  if (!aTiempo) return { groupName: f.groupName, marcado: false, motivo: "Pasó más de media hora." };
  if (!currentSock || !botState.connected) {
    return { groupName: f.groupName, marcado: false, motivo: "El bot no está conectado a WhatsApp." };
  }

  const sectorId = getGroupSector(f.chatId);
  const marcado = await marcarPedido(currentSock, {
    chatId: f.chatId,
    groupName: f.groupName,
    senderNumber: f.senderNumber,
    rawText: f.rawText,
    keyword: f.keyword,
    matchIndex: f.matchIndex,
    matchLength: f.matchLength,
    sinRemarcar: isGroupSinRemarcarEfectivo(f.chatId, sectorId),
    quotedMsg: f.quotedStub,
  });
  if (!marcado) return { groupName: f.groupName, marcado: false, motivo: "No se pudo mandar el mensaje." };
  return { groupName: f.groupName, marcado: true };
}

async function marcarPendienteAhora(id) {
  const p = pendingTimeMatches.getById(id);
  if (!p) throw new Error("Ese pedido ya no está en la lista.");
  if (!currentSock || !botState.connected) throw new Error("El bot no está conectado a WhatsApp.");

  // Se saca de la cola ANTES de mandar, igual que el camino automático:
  // si el envío falla, no queda para reintentarse solo y duplicar.
  pendingTimeMatches.remove(p.id);

  const sectorId = getGroupSector(p.chatId);
  const sinRemarcar = isGroupSinRemarcarEfectivo(p.chatId, sectorId);
  const marcado = await marcarPedido(currentSock, {
    chatId: p.chatId,
    groupName: p.groupName,
    senderNumber: p.senderNumber,
    rawText: p.rawText,
    keyword: p.keyword,
    matchIndex: p.matchIndex,
    matchLength: p.matchLength,
    sinRemarcar,
    quotedMsg: p.quotedStub,
  });
  if (!marcado) throw new Error("No se pudo mandar el mensaje a WhatsApp.");
  return { groupName: p.groupName };
}

function extractText(msg) {
  // Si el chat tiene mensajes que desaparecen (o es "ver una vez"), el texto
  // real viene envuelto adentro y no directo en msg.message.
  const m =
    msg.message.ephemeralMessage?.message ||
    msg.message.viewOnceMessage?.message ||
    msg.message.viewOnceMessageV2?.message ||
    msg.message;

  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    ""
  );
}

// El servidor (server.js) necesita mandar mensajes desde afuera del
// listener (ej. para pedir una cotización de delivery), así que se expone
// una función que siempre devuelve el socket actual (no un valor fijo,
// porque currentSock cambia cuando el bot reconecta).
function getSock() {
  return currentSock;
}

// ---------- Mensajes programados (texto + foto opcional, a horas fijas) ----------
// Revisa cada 30s si la hora Perú actual (HH:MM) coincide con algún
// horario configurado en un mensaje activo, y si ese horario ya se mandó
// hoy. Igual que checkCashboxSchedule en finanzas/bot.js, pero para varios
// horarios por mensaje en vez de uno solo fijo.
// Cuánto tiempo después de su hora se puede "recuperar" un mensaje que no
// llegó a salir (corte de internet, bot reconectando, Railway
// redesplegando). Pasado ese rato se deja pasar hasta el día siguiente.
const VENTANA_RECUPERACION_MIN = 120;

async function checkScheduledBroadcasts() {
  // OJO: a propósito acá NO se mira botState.active. Ese botón controla
  // las respuestas por palabra clave y se apaga solo después de cada
  // respuesta, así que atarle los mensajes programados hacía que casi
  // nunca salieran. Cada mensaje ya tiene su propio interruptor
  // (b.activo) en el panel, que es el que manda.
  if (!currentSock || !botState.connected) return;

  const now = getPeruNow();
  const horarioActual = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const hoyLabel = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

  const pendientes = scheduledBroadcasts.getPendientes(horarioActual, hoyLabel, VENTANA_RECUPERACION_MIN);
  for (const { broadcast: b, horario } of pendientes) {
    // Se marca como enviado ANTES de mandar (no después): si un solo grupo
    // falla, no queremos reintentar el resto en el próximo tick y duplicar
    // en los grupos que sí llegaron.
    scheduledBroadcasts.registrarEnvio(b.id, horario, hoyLabel);

    const imagenPath = scheduledBroadcasts.getImagenPath(b.id);
    const buffer = imagenPath && fs.existsSync(imagenPath) ? fs.readFileSync(imagenPath) : null;

    for (const groupId of b.groupIds) {
      try {
        if (buffer) {
          await enviarImagen(currentSock, groupId, buffer, b.texto);
        } else if (b.texto) {
          await enviarMensaje(currentSock, groupId, { text: b.texto });
        }
      } catch (err) {
        console.error(`Error al mandar el mensaje programado "${b.nombre}" al grupo ${groupId}:`, err.message);
      }
    }
  }
}

setInterval(() => {
  checkScheduledBroadcasts().catch((err) => console.error("Error en checkScheduledBroadcasts:", err.message));
}, 30000);

// ---------- "Probar frase" del panel ----------
// Simula qué haría el bot con una frase escrita a mano en un grupo, para
// poder ver POR QUÉ no respondió y decidir si hace falta agregarle una
// frase especial a ese restaurante.
//
// A propósito separa dos cosas:
//   - detecta      : si la frase activa al bot (lo que se está probando).
//   - advertencias : si además hay algo apagado (sector, grupo, el bot).
// Si se mezclaran, como el bot se apaga solo tras cada respuesta, toda
// prueba diría "el bot está apagado" y nunca se llegaría a lo de la frase.
function probarFrase(textoCrudo, chatId, numeroCrudo) {
  const grupoActual = botState.groups.find((g) => g.id === chatId);
  if (!grupoActual) throw new Error("No encuentro ese grupo. ¿El bot sigue adentro?");

  const rawText = String(textoCrudo || "").trim();
  if (!rawText) throw new Error("Escribe la frase que quieres probar.");
  const text = normalizeText(rawText);

  const nombreGrupo = grupoActual.name;
  const ignorado = IGNORED_GROUP_NAMES.has(nombreGrupo.trim().toUpperCase());

  // El número es opcional: sin él se prueba como si escribiera cualquier
  // restaurante. Pero en un grupo de SOLO AUTORIZADOS hace falta, porque
  // ahí lo primero que mira el bot es qué frases tiene autorizadas ESE
  // número. Sin número esa búsqueda no encuentra nada y la prueba diría
  // siempre "ninguna coincide", sin importar la frase — que es justo el
  // error que tenía esta herramienta.
  const numero = numberExceptions.canonicalNumber(numeroCrudo || "");
  const soloAutorizados = esGrupoSoloAutorizados(nombreGrupo);
  if (soloAutorizados && !numero && !ignorado) {
    throw new Error(
      "Este grupo solo responde a números autorizados: escribe el número que mandó el mensaje para poder probarlo."
    );
  }

  const bloqueadoGlobal = soloAutorizados || excludedNumbers.isExcluded(numero);

  const { match, pasos, contexto, configuradoAMano } = ignorado
    ? { match: null, pasos: [], contexto: "El bot ignora este grupo por completo" }
    : analizarDeteccion(text, chatId, numero, grupoActual, { bloqueadoGlobal });

  const sectorId = getGroupSector(chatId);
  const sinRemarcar = isGroupSinRemarcarEfectivo(chatId, sectorId);
  const focusedGroups = getFocusedGroups();

  const advertencias = [];
  if (!botState.active) advertencias.push("El bot está apagado ahora mismo (se prende desde la tarjeta principal).");
  if (focusedGroups.length > 0 && !focusedGroups.includes(chatId)) {
    advertencias.push("El modo enfoque está activo y este grupo no está enfocado.");
  }
  if (!isGroupSectorActiveEfectivo(chatId, sectorId)) advertencias.push("El sector de este grupo está apagado.");
  if (!isGroupActive(chatId)) advertencias.push("Este grupo está marcado como inactivo.");

  // Lo que el filtro inteligente ya aprendió de esta frase. Se LEE nomás, no
  // se le pregunta de nuevo: probar una frase no debe gastar ni cambiar nada.
  // (Para preguntarle de verdad está "Preguntar al filtro", aparte.)
  //
  // Las mismas reglas que en el flujo de verdad: cuándo opina la IA y cuándo
  // decide una frase enseñada.
  const esLlamadoCorto = Boolean(match) && (esSoloLaClave(text, match) || esFraseInequivoca(text, match));
  const ensenada = match && !configuradoAMano ? aiEjemplos.buscarExacto(rawText, chatId) : null;
  let filtroNoOpina = null; // por qué la IA no revisaría esta frase (null = sí la revisa)
  if (!match) filtroNoOpina = "el bot no detecta esta frase, así que el filtro ni la ve";
  else if (configuradoAMano) filtroNoOpina = "esta frase la autorizaste tú para este número o este grupo";
  else if (ensenada) filtroNoOpina = "decide la frase que le enseñaste";
  else if (sectorId === DEFAULT_SECTOR) filtroNoOpina = "el grupo está en el sector Otros";
  else if (esLlamadoCorto) filtroNoOpina = "es un llamado corto (la palabra clave y poco más), se responde al toque";

  const recordadaIA = aiClassifier.getDecision(rawText, chatId);
  // Por qué NO respondería, en una línea y con la palabra culpable marcada
  // (lo que se ve arriba en "Probar una frase"). null = sí respondería.
  let motivo = null;
  if (ignorado) {
    motivo = { tipo: "grupo_ignorado", texto: "El bot ignora este grupo por completo." };
  } else if (!match && bloqueadoGlobal) {
    motivo = {
      tipo: soloAutorizados ? "solo_autorizados" : "numero_ignorado",
      texto: soloAutorizados
        ? "Este grupo solo responde a números autorizados, y esta frase no está entre las de ese número."
        : "Ese número está en la lista de ignorados, y esta frase no está entre sus frases autorizadas en este grupo.",
    };
  } else if (!match) {
    const palabras = palabrasExcluidasEn(text);
    const clave = buscarEnMatchers(text, getBasePositiveMatchers());
    if (palabras.length && clave) {
      const lista = palabras.map((p) => `"${p.keyword}"`).join(", ");
      motivo = {
        tipo: "excluida",
        texto:
          (palabras.length === 1 ? `La palabra ${lista} está` : `Las palabras ${lista} están`) +
          ` en Palabras excluidas, y eso frena "${clave.keyword}".`,
        palabras,
        clave,
      };
    } else {
      motivo = { tipo: "sin_clave", texto: "Ninguna palabra de la frase es palabra clave.", palabras };
    }
  }

  if (configuradoAMano) {
    pasos.push({
      nombre: "Filtro inteligente",
      detalle: "no opina: esta frase la autorizaste tú para este número y este grupo",
    });
  } else if (ensenada) {
    pasos.push({
      nombre: "Frase enseñada",
      detalle:
        `le enseñaste que ${ensenada.esPedido ? "SÍ" : "NO"} es pedido` +
        (ensenada.groupId ? " (solo en este local)" : " (en todos los locales)"),
    });
    if (!ensenada.esPedido) {
      motivo = {
        tipo: "ensenada",
        texto: "Le enseñaste al filtro que esta frase no es un pedido. Se cambia en Frases enseñadas.",
        clave: match,
      };
    }
  } else if (match && filtroNoOpina) {
    pasos.push({ nombre: "Filtro inteligente", detalle: `no opina: ${filtroNoOpina}` });
  } else if (!filtroNoOpina && recordadaIA && !recordadaIA.esPedido) {
    const razon = aiClassifier.motivoDe(recordadaIA.caso);
    motivo = {
      tipo: "filtro",
      texto: recordadaIA.manual
        ? "Tú marcaste esta frase como que no es un pedido. Se cambia en Filtro inteligente."
        : `El filtro inteligente decidió que no es un pedido${razon ? `: ${razon}` : ""}. Se corrige en Filtro inteligente.`,
      clave: match,
    };
  }

  // La ventana de tiempo solo cuenta si la frase menciona una hora.
  const horaRecordada = !filtroNoOpina ? recordadaIA?.hora || null : null;
  const ventana = evaluarVentanaTiempo(text, sectorId, getPeruNow(), nombreGrupo, horaRecordada);
  if (ventana.fuente) {
    pasos.push({
      nombre: "Hora del pedido",
      detalle:
        ventana.fuente === "ia"
          ? "la entendió el filtro inteligente (las reglas de siempre no la vieron)"
          : "la leyeron las reglas de siempre",
    });
  }
  if (match && !ventana.enVentana) {
    if (ventana.esperaMs === null) {
      advertencias.push("La hora que menciona ya pasó, así que no se marcaría.");
    } else {
      const min = Math.round(ventana.esperaMs / 60000);
      advertencias.push(
        `La hora que menciona está fuera de la ventana del sector: quedaría en espera ${min} min` +
          (getEsperaAutomaticaActiva() ? "." : ", pero la espera automática está apagada, así que no se marcaría.")
      );
    }
  }

  return {
    grupo: nombreGrupo,
    detecta: Boolean(match),
    responde: !motivo,
    motivo,
    texto: rawText,
    keyword: match?.keyword || null,
    pasos,
    contexto,
    advertencias,
    sinRemarcar,
    respuesta: defaultResponse,
    filtroNoOpina,
  };
}

// evaluarVentanaTiempo y analizarDeteccion se exportan para poder probarlas
// sin levantar el bot (probarFrase no sirve para eso: necesita la lista de
// grupos en vivo). Son las dos que deciden si un mensaje se marca y cuándo.
module.exports = {
  startBot,
  botState,
  reintentarGrupos,
  logoutBot,
  getSock,
  setBotActivo,
  probarFrase,
  marcarPendienteAhora,
  marcarFrenadoAhora,
  evaluarVentanaTiempo,
  esSoloLaClave,
  esFraseInequivoca,
  pareceLaFrasePegada,
  despacharPedido,
  despacharDatosCliente,
  analizarDeteccion,
  atenderPendientesDeWhatsApp,
};
