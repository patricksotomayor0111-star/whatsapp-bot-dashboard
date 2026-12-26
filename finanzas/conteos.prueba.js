const path = require("path");
const fs = require("fs");
const os = require("os");

// El conteo del dueño, tal cual lo escribe en el grupo:
//   480 efectivo / 352.13 - 1 yape / 4 - 1 plin / 0.67 - 29 sip /
//   251 - 50 sip crédito / total 836.8
// Pone todo en su lugar (anotaciones, Mis cuentas, dónde está tu plata, la
// caja) y se puede deshacer. Se corre con: node conteos.prueba.js
const CARPETA = fs.mkdtempSync(path.join(os.tmpdir(), "conteos-"));
process.env.DATA_DIR = CARPETA;
fs.mkdirSync(path.join(CARPETA, "users", "prueba"), { recursive: true });

const { correrComo } = require("./contexto");
const cashbox = require("./cashbox");
const cuentasMovil = require("./cuentasMovil");
const lugaresDinero = require("./lugaresDinero");
const custodias = require("./custodias");
const referenceAccounts = require("./referenceAccounts");
const conteos = require("./conteos");

let fallos = 0;
function ok(cond, nombre) {
  console.log((cond ? "  ok  " : "  FALLA  ") + nombre);
  if (!cond) fallos++;
}

correrComo("prueba", () => {
  // Como tiene armado MORA el dueño.
  cuentasMovil.setAjustes({ reglaAnotar: false, alertas: false });
  const bcp = cuentasMovil.addCuenta({ nombre: "BCP / YAPE", tipo: "debito", palabras: "yape,bcp", saldoInicial: 300 });
  const ibk = cuentasMovil.addCuenta({ nombre: "Interbank", tipo: "debito", palabras: "plin,interbank", saldoInicial: 10 });
  const sipD = cuentasMovil.addCuenta({ nombre: "SIP DEBITO", tipo: "debito", palabras: "sip", saldoInicial: 5 });
  const sipC = cuentasMovil.addCuenta({ nombre: "SIP CREDITO", tipo: "credito", palabras: "sip", saldoInicial: 200 });
  cuentasMovil.addMovimientoManual({ cuentaId: bcp.id, tipo: "salida", monto: 1, descripcion: "yape a Juan" });
  cuentasMovil.addMovimientoManual({ cuentaId: ibk.id, tipo: "salida", monto: 15, descripcion: "plin" });
  lugaresDinero.addLugar({ label: "SIP CREDITO", keywords: ["sip credito"] });
  cashbox.addMovimientoManual("ganancia", 1000, "delivery");
  custodias.addPersona("Ana");
  custodias.registrar(custodias.getPersonas()[0].clave, "guardo", 100, "le guardo");

  const msg = "480 efectivo\n352.13 - 1 yape\n4 - 1 plin\n0.67 - 29 sip\n251 - 50 sip crédito\ntotal 836.8";
  const lectura = conteos.leerMensaje(msg);
  ok(lectura && lectura.lineas.length === 5 && lectura.totalEscrito === 836.8, "lee las 5 cuentas y el total");
  const yape = lectura.lineas.find((l) => l.cuenta === "yape");
  ok(yape.saldo === 352.13 && yape.ultimo === 1, "352.13 - 1 yape: saldo 352.13, último movimiento 1 (el guion solo separa)");
  ok(lectura.lineas.find((l) => l.cuenta === "sip credito").saldo === 251, "sip crédito es la tarjeta de crédito");
  ok(lectura.lineas.find((l) => l.cuenta === "sip").saldo === 0.67, "sip solo es el débito");
  ok(conteos.leerMensaje("menos 20 yape almuerzo") === null, "un gasto con yape no es un conteo");
  ok(conteos.leerMensaje("8 crazy\n20 yape") === null, "un mensaje con una ganancia no es un conteo");

  const esperadoAntes = cashbox.getToday().esperado;
  const c = conteos.aplicar(lectura, { mensajeId: "M1" });
  ok(c.suma === 836.8 && c.completo, "suma 836.80 y está completo");
  ok(cashbox.getToday().esperado === 836.8, "la caja pasa a ser el total (836.80)");
  ok(c.caja.antes === esperadoAntes && c.caja.diferencia === Math.round((836.8 - esperadoAntes) * 100) / 100, "guarda cuánto faltaba o sobraba");
  const saldo = (id) => cuentasMovil.estado().cuentas.find((x) => x.id === id).saldo;
  ok(saldo(bcp.id) === 352.13 && saldo(ibk.id) === 4 && saldo(sipD.id) === 0.67, "Mis cuentas: BCP/YAPE, Interbank y SIP DÉBITO con sus saldos");
  ok(saldo(sipC.id) === 251, "Mis cuentas: SIP CRÉDITO debe 251");
  ok(c.cuentas.find((x) => x.cuenta === "yape").coincide === true, "yape: el último movimiento (1) coincide");
  ok(c.cuentas.find((x) => x.cuenta === "plin").coincide === false, "plin: anotó 1 pero MORA tiene 15 → avisa");
  const lug = lugaresDinero.getSaldos(cashbox.getMovimientos()).detalle;
  ok(lug.find((l) => l.id === "yape").saldo === 356.13, "Dónde está tu plata: Yape = yape + plin (356.13)");
  ok(lug.find((l) => l.id === "sip_credito").saldo === -251, "Dónde está tu plata: SIP crédito −251");
  ok(c.deQuien.personas[0].nombre === "Ana" && c.deQuien.personas[0].monto === 100 && c.deQuien.tuyo === 736.8, "de quién: tuyo 736.80, de Ana 100");
  const r = conteos.respuesta(c);
  console.log(r.split("\n").map((l) => "     " + l).join("\n"));
  ok(/cuadra con tu total/.test(r) && /Ajusté tu caja/.test(r) && /Puede que se haya perdido un aviso/.test(r), "la respuesta dice todo eso");
  ok(referenceAccounts.getEntradas().filter((e) => e.conteoId === c.id).length === 5, "cada línea queda en su cuenta de Anotaciones");

  const est = conteos.estado();
  const ey = est.cuentas.find((x) => x.nombre === "yape");
  ok(est.total === 836.8 && ey.saldo === 352.13 && ey.cuentaMovilNombre === "BCP / YAPE", "panel: total y Yape vinculado a BCP / YAPE");
  ok(ey.anotaciones.length === 1, "panel: Yape muestra solo sus anotaciones");

  // Un total mal sumado: avisa.
  const mal = conteos.aplicar(conteos.leerMensaje("480 efectivo\n352.13 yape\ntotal 900"));
  ok(/Escribiste total S\/ 900/.test(conteos.respuesta(mal)), "si el total no cuadra, avisa");
  ok(mal.cambios.length === 0, "sin cambios desde el anterior (mismos saldos)");
  conteos.deshacer(mal.id);

  // Corregir desde el panel.
  const corregido = conteos.corregir(c.id, { lineas: [...c.lineas.map((l) => (l.cuenta === "efectivo" ? { ...l, saldo: 500 } : l))], totalEscrito: 856.8 });
  ok(cashbox.getToday().esperado === 856.8 && corregido.suma === 856.8, "corregir el efectivo a 500 → la caja queda en 856.80");
  ok(!conteos.getConteo(c.id), "el corregido reemplaza al original");

  // Deshacer: todo vuelve.
  conteos.deshacer(corregido.id);
  ok(cashbox.getToday().esperado === esperadoAntes, "deshacer: la caja vuelve a como estaba");
  ok(saldo(bcp.id) === 299 && saldo(sipC.id) === 200, "deshacer: Mis cuentas vuelve");
  ok(lugaresDinero.getSaldos(cashbox.getMovimientos()).detalle.find((l) => l.id === "yape").saldo === 0, "deshacer: dónde está tu plata vuelve");
  ok(referenceAccounts.getEntradas().filter((e) => e.conteoId).length === 0, "deshacer: las anotaciones del conteo se van");

  // Una sola cuenta: actualiza Mis cuentas pero no toca la caja.
  const solo = conteos.aplicar(conteos.leerMensaje("100 yape"));
  ok(!solo.completo && !solo.caja && saldo(bcp.id) === 100 && cashbox.getToday().esperado === esperadoAntes, "\"100 yape\" solo: Mis cuentas sí, la caja no");

  ok(/352.13|100/.test(conteos.plantilla()) && /total/.test(conteos.plantilla()), "plantilla con lo último");

  // Con el total pero sin una cuenta: entra con su último saldo.
  const base = conteos.aplicar(conteos.leerMensaje("480 efectivo\n352.13 yape\n4 plin\n0.67 sip"));
  const falta = conteos.aplicar(conteos.leerMensaje("500 efectivo\ntotal 856.8"));
  ok(falta.suma === 856.8 && cashbox.getToday().esperado === 856.8, "sin yape/plin/sip pero con total: usa sus últimos saldos (856.80)");
  ok(/No pusiste Yape \/ BCP: usé tu último saldo/.test(conteos.respuesta(falta)), "y lo dice");
  conteos.deshacer(falta.id);
  conteos.deshacer(base.id);

  // Corregir uno que ya tiene otro después: solo el registro.
  const despues = conteos.aplicar(conteos.leerMensaje("120 yape"));
  const cajaAntes = cashbox.getToday().esperado;
  const bcpAntes = saldo(bcp.id);
  const viejo = conteos.corregir(solo.id, { lineas: [{ cuenta: "yape", saldo: 90, ultimo: null }] });
  ok(viejo.soloRegistro && viejo.suma === 90 && conteos.getConteo(solo.id), "corregir uno viejo: se corrige el registro");
  ok(cashbox.getToday().esperado === cajaAntes && saldo(bcp.id) === bcpAntes, "corregir uno viejo: no mueve la caja ni Mis cuentas");
  ok(referenceAccounts.getEntradas().filter((e) => e.conteoId === solo.id).map((e) => e.monto).join() === "90", "corregir uno viejo: su anotación queda en 90");
  ok(/no moví tu caja/.test(conteos.respuesta(viejo)), "corregir uno viejo: lo dice");
  conteos.deshacer(despues.id);

  // Rehacer uno deshecho: vuelve a aplicarse.
  const re = conteos.rehacer(corregido.id);
  ok(re.suma === 856.8 && cashbox.getToday().esperado === 856.8 && !conteos.getConteo(corregido.id), "rehacer: el conteo vuelve a ajustar la caja");
  ok(conteos.estado().conteos.some((x) => x.deshecho), "el panel también ve los deshechos");
  conteos.deshacer(re.id);
});

console.log(fallos ? `\n${fallos} prueba(s) fallaron` : "\nTODO OK");
process.exit(fallos ? 1 : 0);
