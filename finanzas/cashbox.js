const { crearAlmacen } = require("./almacenPorUsuario");
const bitacora = require("./bitacora");
const businessDay = require("./businessDay");

const MAX_CIERRES = 90; // días de historial de cierres que se conservan
const MAX_MOVIMIENTOS = 20000; // tope de líneas de detalle (poda de las más viejas)


const almacen = crearAlmacen("cashbox-data.json", function (parsed) {
  try {
    return {
      todayGanancias: parsed.todayGanancias || 0,
      todayGastos: parsed.todayGastos || 0,
      cajaInicial: parsed.cajaInicial || 0,
      weekGanancias: parsed.weekGanancias || 0,
      weekGastos: parsed.weekGastos || 0,
      movimientos: parsed.movimientos || [],
      cierres: parsed.cierres || [],
      lastClosedDay: parsed.lastClosedDay || null,
      lastClosedWeek: parsed.lastClosedWeek || null,
      // A que dia laboral pertenece lo acumulado en todayGanancias/todayGastos.
      // Sin esto, si el cierre programado no llegaba a correr, lo del dia
      // siguiente se sumaba a los totales del anterior y el resumen de los
      // dos dias quedaba mal (paso el 20/08 y el 06/09).
      diaEnCurso: parsed.diaEnCurso || null,
      // Plata de Ana (aparte de la caja): saldos acumulados que NO se
      // reinician con el día ni la semana, y su propio detalle para el Excel.
      anaGuardado: parsed.anaGuardado || 0,
      anaGastado: parsed.anaGastado || 0,
      anaMovimientos: parsed.anaMovimientos || [],
    };
  } catch (err) {
    return {
      todayGanancias: 0,
      todayGastos: 0,
      cajaInicial: 0,
      weekGanancias: 0,
      weekGastos: 0,
      movimientos: [],
      cierres: [],
      lastClosedDay: null,
      lastClosedWeek: null,
      diaEnCurso: null,
      anaGuardado: 0,
      anaGastado: 0,
      anaMovimientos: [],
    };
  }
});
const datos = almacen.datos;
const save = almacen.guardar;


// Fecha y hora actuales en Perú (UTC-5, sin horario de verano), sin
// depender de la zona horaria del servidor.
const { peruAhora, horaLabel, businessDayLabel, addDays, diasEnMes: diasEnMesDe } = businessDay;

// Cada movimiento queda registrado con el DÍA LABORAL (7am-7am, no el
// calendario) y la hora real (Perú), para que un registro de la madrugada
// (antes de las 7am) siga agrupado con el día que todavía sigue abierto.
// Id propio de cada movimiento. Sirve para que otra cosa (hoy los
// faltantes) pueda apuntar a un movimiento concreto y seguirlo aunque la
// lista cambie de orden: el índice del arreglo se corre cuando se borra
// algo, el id no. Los movimientos viejos no tienen id y siguen
// funcionando igual, solo que sin ese enlace.
let contadorMovimientos = 0;
function nuevoMovimientoId() {
  contadorMovimientos += 1;
  return `mov_${Date.now()}_${contadorMovimientos}`;
}

// A que dia laboral se esta anotando. Si el dia laboral ya cambio y el
// cierre programado no llego a correr (bot caido, reinicio, o el minuto
// exacto de las 3am pasado de largo), se cierra ACA mismo. Es lo que
// evita que lo de hoy se le sume a los totales de ayer.
//
// No se inventan cierres vacios: si pasaron varios dias sin actividad, se
// cierra el que tiene los acumulados y el resto se saltea.
function asegurarDiaCorriente() {
  const hoy = businessDayLabel();
  if (!datos().diaEnCurso) {
    datos().diaEnCurso = hoy;
    save();
    return hoy;
  }
  if (hoy > datos().diaEnCurso) {
    closeDay(datos().diaEnCurso); // deja diaEnCurso en el dia siguiente
    if (hoy > datos().diaEnCurso) {
      datos().diaEnCurso = hoy;
      save();
    }
  }
  return datos().diaEnCurso;
}

function registrarMovimiento(tipo, monto, descripcion) {
  const ahora = peruAhora();
  const movimiento = {
    id: nuevoMovimientoId(),
    fecha: asegurarDiaCorriente(),
    hora: horaLabel(ahora),
    tipo,
    monto,
    descripcion: descripcion || "",
  };
  datos().movimientos.push(movimiento);
  if (datos().movimientos.length > MAX_MOVIMIENTOS) {
    datos().movimientos.splice(0, datos().movimientos.length - MAX_MOVIMIENTOS);
  }
  return movimiento;
}

function addGanancia(monto, descripcion) {
  asegurarDiaCorriente();
  datos().todayGanancias += monto;
  const movimiento = registrarMovimiento("ganancia", monto, descripcion);
  save();
  bitacora.registrar({
    que: "movimiento",
    accion: "creo",
    ref: movimiento.id,
    resumen: "Ganancia de S/ " + monto + (descripcion ? " · " + descripcion : ""),
    despues: movimiento,
  });
  // Devuelve el id igual que addGasto: hace falta para colgarle la foto de
  // la boleta al movimiento que se acaba de crear.
  return movimiento.id;
}

// Marca que ese movimiento tiene una foto guardada. La imagen vive en el
// disco (recibos/<id>.jpg); aca solo queda la senal para que el panel sepa
// que hay algo que mostrar sin tener que revisar el disco por cada fila.
function marcarRecibo(id) {
  const m = datos().movimientos.find((x) => x.id === id);
  if (!m) return false;
  m.recibo = true;
  save();
  return true;
}

// Devuelve el id del movimiento creado, para poder enlazarlo después
// (ej. el gasto que genera un faltante).
function addGasto(monto, descripcion) {
  asegurarDiaCorriente();
  datos().todayGastos += monto;
  const movimiento = registrarMovimiento("gasto", monto, descripcion);
  save();
  bitacora.registrar({
    que: "movimiento",
    accion: "creo",
    ref: movimiento.id,
    resumen: "Gasto de S/ " + monto + (descripcion ? " · " + descripcion : ""),
    despues: movimiento,
  });
  return movimiento.id;
}

// Un conteo de caja ("1050 caja chica") es borrón y cuenta nueva: la plata
// contada ya absorbe lo ganado/gastado hasta ese momento, así que eso pasa
// al acumulado semanal (para no perderlo del resumen del domingo) y el día
// arranca de nuevo desde este conteo.
// Un conteo dice "esto es lo que de verdad tengo".
//
// Antes ponia en cero las ganancias y gastos del dia, asi que el resumen de
// ese dia perdia todo lo generado antes del conteo y los graficos quedaban
// mal. Ahora se mueve la CAJA INICIAL en vez de los totales del dia: el
// esperado queda en lo contado y las cifras del dia se conservan intactas.
// Tampoco se inventa una ganancia por la diferencia (contar 1000 en una caja
// vacia no es haber ganado 1000); la diferencia queda anotada en el texto
// del movimiento de conteo, que no suma ni resta.
function setCaja(montoContado, origen = "conteo de caja") {
  asegurarDiaCorriente();
  const esperadoAntes = datos().cajaInicial + datos().todayGanancias - datos().todayGastos;
  const diferencia = Math.round((montoContado - esperadoAntes) * 100) / 100;
  const cajaInicialAntes = datos().cajaInicial;

  datos().cajaInicial = montoContado - datos().todayGanancias + datos().todayGastos;

  const nota =
    diferencia === 0
      ? origen
      : origen + " (" + (diferencia > 0 ? "sobraban +" : "faltaban ") + diferencia + ")";
  const movimiento = registrarMovimiento("caja", montoContado, nota);
  save();
  bitacora.registrar({
    que: "caja",
    accion: "conto",
    ref: movimiento.id,
    deshacer: { movId: movimiento.id, cajaInicialAntes, dia: movimiento.fecha },
    resumen: "Contaste S/ " + montoContado + ". Esperado S/ " + esperadoAntes +
      (diferencia === 0 ? " (cuadró)" : diferencia > 0 ? " (sobraban " + diferencia + ")" : " (faltaban " + Math.abs(diferencia) + ")"),
  });
  return { contado: montoContado, esperadoAntes, diferencia, movId: movimiento.id, cajaInicialAntes, dia: movimiento.fecha };
}

// Deshace un conteo de caja (setCaja): vuelve la caja a como estaba y saca
// el registro del conteo. Solo el mismo día: después ya se cerró.
function deshacerConteoCaja({ movId, cajaInicialAntes, dia }) {
  if (asegurarDiaCorriente() !== dia) throw new Error("ese día ya se cerró; corrígelo con un conteo nuevo");
  datos().cajaInicial = cajaInicialAntes;
  const i = datos().movimientos.findIndex((m) => m.id === movId);
  if (i !== -1) datos().movimientos.splice(i, 1);
  save();
  bitacora.registrar({ que: "caja", accion: "deshizo", ref: movId, resumen: "Deshiciste un conteo de caja" });
  return true;
}

function getToday() {
  const total = datos().todayGanancias - datos().todayGastos;
  return {
    ganancias: datos().todayGanancias,
    gastos: datos().todayGastos,
    total,
    caja: datos().cajaInicial,
    esperado: datos().cajaInicial + total,
  };
}

// Plata de Ana: totalmente aparte de la caja. "Ana guardó" es lo que ella me
// deja para custodiar; "Ana gastó" es lo que le devuelvo. Son acumulados que
// no se reinician (es un saldo que le sigo debiendo hasta devolverlo).
function registrarAna(tipo, monto, descripcion) {
  const ahora = peruAhora();
  datos().anaMovimientos.push({
    fecha: businessDayLabel(),
    hora: horaLabel(ahora),
    tipo,
    monto,
    descripcion: descripcion || "",
  });
  if (datos().anaMovimientos.length > MAX_MOVIMIENTOS) {
    datos().anaMovimientos.splice(0, datos().anaMovimientos.length - MAX_MOVIMIENTOS);
  }
}

function addAnaGuardo(monto, descripcion) {
  datos().anaGuardado += monto;
  registrarAna("guardo", monto, descripcion);
  save();
}

function addAnaGasto(monto, descripcion) {
  datos().anaGastado += monto;
  registrarAna("gasto", monto, descripcion);
  save();
}

function getAna() {
  return {
    guardado: datos().anaGuardado,
    gastado: datos().anaGastado,
    saldo: datos().anaGuardado - datos().anaGastado,
  };
}

function getAnaMovimientos() {
  return datos().anaMovimientos;
}

function efectoAna(tipo, monto, signo) {
  // "guardo" sube lo guardado, "gasto" sube lo gastado/retirado.
  return tipo === "guardo" ? { g: signo * monto, gs: 0 } : { g: 0, gs: signo * monto };
}

// Edita un movimiento puntual de Ana (por índice): revierte su efecto
// viejo sobre guardado/gastado y aplica el nuevo.
function editAnaMovimiento(indice, cambios) {
  const mov = datos().anaMovimientos[indice];
  if (!mov) return null;

  const viejo = efectoAna(mov.tipo, mov.monto, -1);
  datos().anaGuardado += viejo.g;
  datos().anaGastado += viejo.gs;

  if (cambios.tipo !== undefined) mov.tipo = cambios.tipo;
  if (cambios.monto !== undefined) mov.monto = Number(cambios.monto) || 0;
  if (cambios.descripcion !== undefined) mov.descripcion = cambios.descripcion;
  if (cambios.fecha !== undefined) mov.fecha = cambios.fecha;
  if (cambios.hora !== undefined) mov.hora = cambios.hora;

  const nuevo = efectoAna(mov.tipo, mov.monto, 1);
  datos().anaGuardado += nuevo.g;
  datos().anaGastado += nuevo.gs;

  save();
  return mov;
}

// Elimina un movimiento puntual de Ana y revierte su efecto.
function removeAnaMovimiento(indice) {
  const mov = datos().anaMovimientos[indice];
  if (!mov) return false;
  const efecto = efectoAna(mov.tipo, mov.monto, -1);
  datos().anaGuardado += efecto.g;
  datos().anaGastado += efecto.gs;
  datos().anaMovimientos.splice(indice, 1);
  save();
  return true;
}

// Cierra el día: guarda el resumen en el historial de cierres (para el
// Excel), suma lo del día a la semana, y deja el día en cero. La caja NO se
// resetea a 0: es un saldo corrido, así que mañana arranca con el efectivo
// esperado de hoy (el conteo manual "N caja" sigue sirviendo para corregirla
// contra la plata física real cuando el usuario quiera).
function closeDay(dayLabel) {
  const resumen = getToday();
  // Si ya habia un cierre de ese dia se reemplaza, para no terminar con dos
  // filas del mismo dia sumando doble en los graficos.
  const yaEstaba = datos().cierres.findIndex((c) => c.fecha === dayLabel);
  if (yaEstaba === -1) datos().cierres.push({ fecha: dayLabel, ...resumen });
  else datos().cierres[yaEstaba] = { fecha: dayLabel, ...resumen };
  if (datos().cierres.length > MAX_CIERRES) {
    datos().cierres.splice(0, datos().cierres.length - MAX_CIERRES);
  }
  datos().weekGanancias += datos().todayGanancias;
  datos().weekGastos += datos().todayGastos;
  datos().todayGanancias = 0;
  datos().todayGastos = 0;
  datos().cajaInicial = resumen.esperado;
  datos().lastClosedDay = dayLabel;
  // Lo que se anote de ahora en adelante pertenece al dia siguiente.
  datos().diaEnCurso = addDays(dayLabel, 1);
  save();
  bitacora.registrar({
    que: "dia",
    accion: yaEstaba === -1 ? "cerro" : "recerro",
    ref: dayLabel,
    resumen: "Cerró el " + dayLabel + ": ganaste S/ " + resumen.ganancias +
      ", gastaste S/ " + resumen.gastos + ", quedaron S/ " + resumen.esperado +
      (yaEstaba === -1 ? "" : " (ese día ya se había cerrado antes)"),
  });
  return resumen;
}

// Cierra la semana: devuelve el resumen semanal y la deja en cero.
function closeWeek(weekLabel) {
  const resumen = { ganancias: datos().weekGanancias, gastos: datos().weekGastos };
  datos().weekGanancias = 0;
  datos().weekGastos = 0;
  datos().lastClosedWeek = weekLabel;
  save();
  return resumen;
}

// Reconstruye por completo un día (para corregir el Excel a mano): borra los
// movimientos que había de esa fecha y los reemplaza por la lista dada,
// fija la caja inicial, y si es hoy actualiza los totales del día en curso
// (si ya estaba cerrado, corrige su cierre). Opcionalmente reinicia Ana.
function rebuildDay(fecha, caja, movs, resetAna) {
  datos().movimientos = datos().movimientos.filter((m) => m.fecha !== fecha);
  let g = 0;
  let gs = 0;
  (movs || []).forEach((m) => {
    const monto = Number(m.monto) || 0;
    datos().movimientos.push({
      fecha,
      hora: m.hora || "",
      tipo: m.tipo,
      monto,
      descripcion: m.descripcion || "",
    });
    if (m.tipo === "ganancia") g += monto;
    else if (m.tipo === "gasto") gs += monto;
  });
  const cajaNum = Number(caja) || 0;
  // Contra el dia de los acumuladores, no businessDayLabel(): entre el
  // cierre (3am) y el cambio de dia laboral (7am) no coinciden.
  const esHoy = fecha === (datos().diaEnCurso || businessDayLabel());
  if (esHoy) {
    datos().todayGanancias = g;
    datos().todayGastos = gs;
    datos().cajaInicial = cajaNum;
  } else {
    const cierre = datos().cierres.find((c) => c.fecha === fecha);
    if (cierre) {
      cierre.ganancias = g;
      cierre.gastos = gs;
      cierre.total = g - gs;
      cierre.caja = cajaNum;
      cierre.esperado = cajaNum + (g - gs);
    }
  }
  if (resetAna) {
    datos().anaGuardado = 0;
    datos().anaGastado = 0;
    datos().anaMovimientos = (datos().anaMovimientos || []).filter((m) => m.fecha !== fecha);
  }
  save();
  return { fecha, caja: cajaNum, ganancias: g, gastos: gs, total: g - gs, esperado: cajaNum + (g - gs) };
}

function getMovimientos() {
  return datos().movimientos;
}

// El primer conteo de caja ("1050 caja") que viene DESPUÉS de un momento:
// más tarde ese mismo día, o cualquier día siguiente. null si no hay.
function conteoDespuesDe(fecha, hora) {
  const h = hora || "";
  let primero = null;
  for (const m of datos().movimientos) {
    if (m.tipo !== "caja") continue;
    const mh = m.hora || "";
    if (!(m.fecha > fecha || (m.fecha === fecha && mh > h))) continue;
    if (!primero || m.fecha < primero.fecha || (m.fecha === primero.fecha && mh < (primero.hora || ""))) primero = m;
  }
  return primero;
}

// Lleva una diferencia de efectivo desde el día siguiente a "desde" hasta
// hoy: la caja inicial de cada día cerrado (y la de hoy) sube o baja lo
// mismo. Se detiene en el día del conteo "hasta" (si hay): ese conteo ya
// dice cuánto había de verdad, así que de ahí en adelante no cambia nada.
function arrastrarHastaHoy(desde, delta, hasta) {
  if (!delta) return;
  const hoy = datos().diaEnCurso || businessDayLabel();
  for (const c of datos().cierres) {
    if (c.fecha <= desde || c.fecha >= hoy) continue;
    if (hasta && c.fecha >= hasta) continue;
    c.caja += delta;
    c.esperado = c.caja + c.total;
  }
  if (desde < hoy && !(hasta && hasta <= hoy)) datos().cajaInicial += delta;
}

// Lo que pasó con el efectivo de hoy en la última corrección: si un conteo
// de caja la frenó, la fecha de ese conteo. Lo lee el panel para avisar.
let conteoQueFreno = null;

// Suma (o resta) el efecto de un movimiento de ganancia/gasto sobre los
// totales de su fecha: si es hoy, ajusta el día en curso; si ya cerró,
// corrige su cierre guardado. Usado por editMovimiento/removeMovimiento/
// addMovimientoManual para que el panel pueda corregir cualquier
// movimiento sin romper el efectivo esperado.
//
// Y la diferencia llega hasta hoy. Antes se corregía solo ese día: borrar
// una ganancia de S/ 100 de hace una semana dejaba el efectivo de hoy con
// S/ 100 de más, porque cada noche la caja del día siguiente ya se había
// copiado. Salvo que DESPUÉS del movimiento haya un conteo de caja: lo
// contado es lo que de verdad había, así que la corrección queda en las
// cifras del día (ganado/gastado) pero no mueve el efectivo de ahí en
// adelante (la caja inicial de ese día compensa).
function ajustarTotalesPorFecha(fecha, deltaGanancia, deltaGasto, hora) {
  // Contra el dia de los acumuladores, no businessDayLabel(): entre el
  // cierre (3am) y el cambio de dia laboral (7am) no coinciden.
  const hoy = datos().diaEnCurso || businessDayLabel();
  const delta = deltaGanancia - deltaGasto;
  const conteo = delta ? conteoDespuesDe(fecha, hora) : null;
  const conteoEseDia = Boolean(conteo && conteo.fecha === fecha);
  if (conteo && fecha <= hoy) conteoQueFreno = conteo.fecha;

  if (fecha === hoy) {
    datos().todayGanancias += deltaGanancia;
    datos().todayGastos += deltaGasto;
    if (conteoEseDia) datos().cajaInicial -= delta;
    return;
  }

  const cierre = datos().cierres.find((c) => c.fecha === fecha);
  if (cierre) {
    cierre.ganancias += deltaGanancia;
    cierre.gastos += deltaGasto;
    cierre.total = cierre.ganancias - cierre.gastos;
    if (conteoEseDia) cierre.caja -= delta;
    cierre.esperado = cierre.caja + cierre.total;
  }
  if (!conteoEseDia) arrastrarHastaHoy(fecha, delta, conteo ? conteo.fecha : null);
}

// Hace "hacer" y devuelve, junto con su resultado, cómo quedó el efectivo
// de hoy: antes, después y si un conteo de caja frenó la corrección.
function conEfectoEnHoy(hacer) {
  const antes = getToday().esperado;
  conteoQueFreno = null;
  const resultado = hacer();
  const despues = getToday().esperado;
  return {
    resultado,
    efectivoHoy: {
      antes: Math.round(antes * 100) / 100,
      despues: Math.round(despues * 100) / 100,
      conteo: conteoQueFreno,
    },
  };
}

function efectoDelta(tipo, monto, signo) {
  if (tipo === "ganancia") return { g: signo * monto, gs: 0 };
  if (tipo === "gasto") return { g: 0, gs: signo * monto };
  return { g: 0, gs: 0 }; // "caja" (conteo) no participa de este ajuste
}

// Agrega un movimiento manual desde el panel (fecha/hora editable, por si
// se quiere registrar algo de un día pasado).
function addMovimientoManual(tipo, monto, descripcion, fecha, hora) {
  const ahora = peruAhora();
  // Sin fecha explícita va el DÍA LABORAL, igual que los movimientos que
  // entran por WhatsApp. Antes usaba la fecha del calendario: de madrugada
  // (entre las 12 y las 7am, que todavía es el día laboral anterior) las
  // dos no coincidían y el movimiento quedaba en la lista sin descontarse
  // nunca de la caja.
  const f = fecha || businessDayLabel();
  const h = hora || horaLabel(ahora);
  const movimiento = { id: nuevoMovimientoId(), fecha: f, hora: h, tipo, monto, descripcion: descripcion || "" };
  datos().movimientos.push(movimiento);
  const efecto = efectoDelta(tipo, monto, 1);
  ajustarTotalesPorFecha(f, efecto.g, efecto.gs, h);
  save();
  bitacora.registrar({
    que: "movimiento",
    accion: "creo",
    ref: movimiento.id,
    resumen: (tipo === "ganancia" ? "Ganancia" : "Gasto") + " de S/ " + monto +
      (descripcion ? " · " + descripcion : ""),
    despues: movimiento,
  });
  return movimiento.id;
}

// Edita un movimiento existente (por índice en el arreglo que devuelve
// getMovimientos): revierte su efecto viejo sobre los totales, aplica los
// cambios, y vuelve a sumar el efecto nuevo (incluso si cambió de fecha).
function editMovimiento(indice, cambios) {
  const mov = datos().movimientos[indice];
  if (!mov) return null;
  // Copia de como estaba, para poder anotar despues que cambio.
  const copiaAntes = { ...mov };

  const viejo = efectoDelta(mov.tipo, mov.monto, -1);
  ajustarTotalesPorFecha(mov.fecha, viejo.g, viejo.gs, mov.hora);

  // Dar vuelta un movimiento (una ganancia que en realidad era gasto)
  // solo entre esos dos: un "caja" es un conteo y no se convierte.
  if (cambios.tipo !== undefined && ["ganancia", "gasto"].includes(cambios.tipo) && mov.tipo !== "caja") {
    if (mov.tipo !== cambios.tipo) {
      // La clasificacion del tipo viejo deja de tener sentido.
      delete mov.categoriaId;
      delete mov.fuenteId;
    }
    mov.tipo = cambios.tipo;
  }
  if (cambios.monto !== undefined) mov.monto = Number(cambios.monto) || 0;
  if (cambios.descripcion !== undefined) mov.descripcion = cambios.descripcion;
  if (cambios.fecha !== undefined) mov.fecha = cambios.fecha;
  if (cambios.hora !== undefined) mov.hora = cambios.hora;
  // Categoría asignada a mano desde el panel: pisa la clasificación
  // automática por palabras clave. Mandar vacío/null la borra (vuelve a
  // clasificarse solo según su descripción).
  if (cambios.categoriaId !== undefined) {
    if (cambios.categoriaId) mov.categoriaId = cambios.categoriaId;
    else delete mov.categoriaId;
  }
  // Lo mismo para las ganancias: de donde vino esa plata (delivery, otro
  // trabajo). Es independiente del local que dio el pedido.
  if (cambios.fuenteId !== undefined) {
    if (cambios.fuenteId) mov.fuenteId = cambios.fuenteId;
    else delete mov.fuenteId;
  }
  // Y de que local vino ese reparto, cuando la descripcion no alcanza.
  if (cambios.localId !== undefined) {
    if (cambios.localId) mov.localId = cambios.localId;
    else delete mov.localId;
  }
  // Donde esta esa plata: en el bolsillo, en Yape, en el banco.
  if (cambios.lugarId !== undefined) {
    if (cambios.lugarId) mov.lugarId = cambios.lugarId;
    else delete mov.lugarId;
  }

  const nuevo = efectoDelta(mov.tipo, mov.monto, 1);
  ajustarTotalesPorFecha(mov.fecha, nuevo.g, nuevo.gs, mov.hora);

  save();
  bitacora.registrar({
    que: "movimiento",
    accion: "edito",
    ref: mov.id,
    resumen: "Corregiste: " + (mov.descripcion || "un movimiento") + " · S/ " + mov.monto,
    antes: copiaAntes,
    despues: mov,
    deshacer: { antes: copiaAntes },
  });
  return mov;
}

// Las dos de abajo son las mismas de arriba pero buscando por id en vez de
// por índice, para lo que necesita seguir un movimiento concreto aunque la
// lista se haya movido (ej. el gasto enlazado a un faltante).
function editMovimientoPorId(id, cambios) {
  const indice = datos().movimientos.findIndex((m) => m.id === id);
  return indice === -1 ? null : editMovimiento(indice, cambios);
}

function removeMovimientoPorId(id) {
  const indice = datos().movimientos.findIndex((m) => m.id === id);
  return indice === -1 ? false : removeMovimiento(indice);
}

// Elimina un movimiento (por índice) y revierte su efecto de los totales.
function removeMovimiento(indice) {
  const mov = datos().movimientos[indice];
  if (!mov) return false;
  const efecto = efectoDelta(mov.tipo, mov.monto, -1);
  ajustarTotalesPorFecha(mov.fecha, efecto.g, efecto.gs, mov.hora);
  datos().movimientos.splice(indice, 1);
  save();
  bitacora.registrar({
    que: "movimiento",
    accion: "borro",
    ref: mov.id,
    resumen: "Borraste: " + (mov.descripcion || "un movimiento") + " · S/ " + mov.monto,
    antes: mov,
    deshacer: { mov },
  });
  return true;
}

// Devuelve un movimiento borrado tal cual estaba (mismo id, misma fecha),
// con su efecto en los totales. Es el "deshacer" de un borrado.
function restaurarMovimiento(mov) {
  if (!mov || !mov.id || !mov.tipo) throw new Error("no sé qué movimiento devolver");
  if (datos().movimientos.some((m) => m.id === mov.id)) throw new Error("ese movimiento ya está");
  const copia = JSON.parse(JSON.stringify(mov));
  copia.monto = Number(copia.monto) || 0;
  datos().movimientos.push(copia);
  const efecto = efectoDelta(copia.tipo, copia.monto, 1);
  ajustarTotalesPorFecha(copia.fecha, efecto.g, efecto.gs, copia.hora);
  save();
  bitacora.registrar({
    que: "movimiento",
    accion: "creo",
    ref: copia.id,
    resumen: "Volvió: " + (copia.descripcion || "un movimiento") + " · S/ " + copia.monto,
    despues: copia,
  });
  return copia;
}

function getCierres() {
  return datos().cierres;
}

// Edita un día ya cerrado (ganancias/gastos/caja inicial) y recalcula su
// total y efectivo esperado. La diferencia sigue hasta hoy, igual que al
// corregir un movimiento (antes pasaba solo al día siguiente), salvo que en
// un día posterior se haya contado la caja.
function editCierre(fecha, cambios) {
  const cierre = datos().cierres.find((c) => c.fecha === fecha);
  if (!cierre) return null;
  const esperadoAntes = cierre.esperado;

  if (cambios.ganancias !== undefined) cierre.ganancias = Number(cambios.ganancias) || 0;
  if (cambios.gastos !== undefined) cierre.gastos = Number(cambios.gastos) || 0;
  if (cambios.caja !== undefined) cierre.caja = Number(cambios.caja) || 0;
  cierre.total = cierre.ganancias - cierre.gastos;
  cierre.esperado = cierre.caja + cierre.total;

  const delta = cierre.esperado - esperadoAntes;
  const conteo = delta ? conteoDespuesDe(fecha, "99:99") : null;
  if (conteo) conteoQueFreno = conteo.fecha;
  arrastrarHastaHoy(fecha, delta, conteo ? conteo.fecha : null);

  save();
  return cierre;
}

function getLastClosedDay() {
  return datos().lastClosedDay;
}

function getLastClosedWeek() {
  return datos().lastClosedWeek;
}

// "YYYY-MM" del mes actual (hora Perú), para agrupar gastos por mes en
// el resumen de categorías con límite mensual.
function getMesActualLabel() {
  return businessDayLabel().slice(0, 7);
}

// "YYYY-MM-DD" de hoy (hora Perú), para que los gráficos puedan ubicar el
// día en curso junto al historial de días ya cerrados.
function getHoyLabel() {
  return businessDayLabel();
}

// Lo acumulado de la semana (weekGanancias/weekGastos, que solo se suman
// recién al cerrar el día) más lo que va del día de hoy, para poder medir
// el progreso de la meta semanal sin esperar al cierre.
function getWeekSoFar() {
  return {
    ganancias: datos().weekGanancias + datos().todayGanancias,
    gastos: datos().weekGastos + datos().todayGastos,
  };
}

// Lo acumulado del mes en curso (sumando los cierres diarios de este mes)
// más lo que va del día de hoy, para medir el progreso de la meta mensual.
function getMonthSoFar() {
  const mesActual = getMesActualLabel();
  let ganancias = datos().todayGanancias;
  let gastos = datos().todayGastos;
  datos().cierres.forEach((c) => {
    if (c.fecha.slice(0, 7) === mesActual) {
      ganancias += c.ganancias;
      gastos += c.gastos;
    }
  });
  return { ganancias, gastos };
}

// Totales del mes anterior (a partir de los cierres guardados), para
// comparar el mes en curso contra el que ya pasó.
function getPreviousMonthTotals() {
  const ahora = peruAhora();
  const mesAnteriorDate = new Date(ahora.getFullYear(), ahora.getMonth() - 1, 1);
  const mesAnteriorLabel = `${mesAnteriorDate.getFullYear()}-${String(mesAnteriorDate.getMonth() + 1).padStart(2, "0")}`;
  let ganancias = 0;
  let gastos = 0;
  datos().cierres.forEach((c) => {
    if (c.fecha.slice(0, 7) === mesAnteriorLabel) {
      ganancias += c.ganancias;
      gastos += c.gastos;
    }
  });
  return { ganancias, gastos };
}

// Día del mes en curso, cuántos días tiene el mes, y cuántos quedan
// (incluyendo hoy), para calcular cuánto ahorrar por día y proyectar el
// cierre de mes. Usa el día LABORAL (no el calendario): antes de las 7am
// todavía cuenta como el día de ayer, igual que en el resto del sistema.
function getDiasDelMes() {
  const hoy = businessDayLabel();
  const [y, mo, d] = hoy.split("-").map(Number);
  const totalDiasMes = diasEnMesDe(y, mo);
  return { diaActual: d, diasEnMes: totalDiasMes, diasRestantes: totalDiasMes - d + 1 };
}

// Lo acumulado de la quincena en curso (días 1-15, o 16 hasta fin de mes)
// más lo que va del día de hoy, para medir progreso a mitad de mes.
// Cuanto se gano, gasto y ahorro entre dos fechas cualesquiera. Los dias
// ya cerrados salen de los cierres; el dia en curso todavia no tiene
// cierre, asi que se suma aparte cuando cae dentro del rango.
function getRangoTotals(desde, hasta) {
  const hoy = businessDayLabel();
  let ganancias = 0;
  let gastos = 0;
  datos().cierres.forEach((c) => {
    if (c.fecha >= desde && c.fecha <= hasta) {
      ganancias += c.ganancias;
      gastos += c.gastos;
    }
  });
  if (hoy >= desde && hoy <= hasta) {
    ganancias += datos().todayGanancias;
    gastos += datos().todayGastos;
  }
  return { desde, hasta, ganancias, gastos, ahorro: ganancias - gastos };
}

function getQuincenaSoFar() {
  const hoy = businessDayLabel();
  const [, , d] = hoy.split("-").map(Number);
  const inicioDia = d <= 15 ? 1 : 16;
  const inicioLabel = `${hoy.slice(0, 7)}-${String(inicioDia).padStart(2, "0")}`;
  let ganancias = datos().todayGanancias;
  let gastos = datos().todayGastos;
  datos().cierres.forEach((c) => {
    if (c.fecha >= inicioLabel && c.fecha.slice(0, 7) === hoy.slice(0, 7)) {
      ganancias += c.ganancias;
      gastos += c.gastos;
    }
  });
  return { ganancias, gastos, diaInicioQuincena: inicioDia, diasTranscurridos: d - inicioDia + 1 };
}

module.exports = {
  addGanancia,
  addGasto,
  marcarRecibo,
  setCaja,
  deshacerConteoCaja,
  getToday,
  closeDay,
  closeWeek,
  getMovimientos,
  getCierres,
  editCierre,
  conEfectoEnHoy,
  getLastClosedDay,
  getLastClosedWeek,
  getMesActualLabel,
  getHoyLabel,
  getWeekSoFar,
  getMonthSoFar,
  getPreviousMonthTotals,
  getDiasDelMes,
  getRangoTotals,
  asegurarDiaCorriente,
  getQuincenaSoFar,
  addAnaGuardo,
  addAnaGasto,
  getAna,
  getAnaMovimientos,
  editAnaMovimiento,
  removeAnaMovimiento,
  rebuildDay,
  addMovimientoManual,
  editMovimiento,
  removeMovimiento,
  editMovimientoPorId,
  removeMovimientoPorId,
  restaurarMovimiento,
};
