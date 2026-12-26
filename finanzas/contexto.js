const { AsyncLocalStorage } = require("async_hooks");

// De quién son los datos que se están tocando en este momento.
//
// Los módulos (caja, deudas, locales...) guardan su información en memoria
// y la escriben a disco. Cuando había un solo dueño eso era una variable
// global y alcanzaba. Con varias cuentas, cada pedido HTTP y cada mensaje
// de WhatsApp tiene que saber a qué cuenta pertenece, sin tener que pasar
// el usuario por parámetro a las cientos de funciones que ya existen.
//
// AsyncLocalStorage resuelve justo eso: se abre un "contexto" al empezar a
// atender algo, y cualquier código que corra adentro —por más anidado o
// asíncrono que sea— puede preguntar de quién es sin recibirlo explícito.
const almacen = new AsyncLocalStorage();

// Corre una función dentro del contexto de un usuario.
function correrComo(userId, fn) {
  if (!userId) throw new Error("correrComo necesita un userId.");
  return almacen.run({ userId }, fn);
}

// El usuario actual. Falla a propósito si no hay contexto: es preferible
// un error ruidoso a que una cuenta termine leyendo o pisando los datos de
// otra por accidente.
function usuarioActual() {
  const ctx = almacen.getStore();
  if (!ctx || !ctx.userId) {
    throw new Error("No hay usuario en contexto: se intentó tocar datos fuera de una sesión.");
  }
  return ctx.userId;
}

// De donde salio lo que se esta haciendo: del panel, de un mensaje de
// WhatsApp, o de algo que la app hace sola (cerrar el dia, por ejemplo).
// Lo usa la bitacora para poder decir despues "esto lo cambiaste vos
// desde el panel" o "esto entro por WhatsApp".
function marcarOrigen(origen) {
  const ctx = almacen.getStore();
  if (ctx) ctx.origen = origen;
}

function origenActual() {
  const ctx = almacen.getStore();
  return (ctx && ctx.origen) || "automatico";
}

// Lo que se anotó en la bitácora mientras se atendía este pedido: el panel
// lo recibe para ofrecer "Guardado · Deshacer" sin saber qué se tocó.
function anotarCambio(id) {
  const ctx = almacen.getStore();
  if (!ctx || !id) return;
  if (!ctx.cambios) ctx.cambios = [];
  ctx.cambios.push(id);
}

function cambiosDelPedido() {
  const ctx = almacen.getStore();
  return (ctx && ctx.cambios) || [];
}

// Lo que se hace de una vez (un pedido del panel, un mensaje de WhatsApp)
// queda en un mismo grupo: deshacerlo es deshacer todo el grupo junto.
function nuevoGrupo() {
  const ctx = almacen.getStore();
  if (!ctx) return;
  ctx.grupo = null;
  ctx.cambios = [];
}

function grupoActual(siNoHay) {
  const ctx = almacen.getStore();
  if (!ctx) return null;
  if (!ctx.grupo && siNoHay) ctx.grupo = siNoHay;
  return ctx.grupo || null;
}

// Mientras corre "fn", lo que se anote es parte de algo más grande (un
// conteo mueve la caja y Mis cuentas): queda en el historial, pero se
// deshace junto con lo grande, no por separado.
function comoParte(fn) {
  const ctx = almacen.getStore();
  if (!ctx) return fn();
  ctx.parte = (ctx.parte || 0) + 1;
  try {
    return fn();
  } finally {
    ctx.parte -= 1;
  }
}

// Fotos de las listas de ajustes (pendientes, categorías, precios...)
// antes de que un pedido del panel las cambie: al terminar, si cambiaron,
// queda una línea en el historial para poder deshacerlo.
function activarFotos() {
  const ctx = almacen.getStore();
  if (ctx && !ctx.fotos) ctx.fotos = {};
}

function tomarFoto(archivo, obtener) {
  const ctx = almacen.getStore();
  if (!ctx || !ctx.fotos || archivo in ctx.fotos) return;
  try {
    ctx.fotos[archivo] = JSON.stringify(obtener());
  } catch (err) {
    ctx.fotos[archivo] = null;
  }
}

// Las fotos del pedido; "soltar" marca una como ya anotada.
function fotosDelPedido() {
  const ctx = almacen.getStore();
  return (ctx && ctx.fotos) || {};
}

function soltarFoto(archivo) {
  const ctx = almacen.getStore();
  if (ctx && ctx.fotos) ctx.fotos[archivo] = null;
}

function esParte() {
  const ctx = almacen.getStore();
  return Boolean(ctx && ctx.parte > 0);
}

// Para los pocos casos donde solo se quiere saber si hay contexto.
function hayContexto() {
  const ctx = almacen.getStore();
  return Boolean(ctx && ctx.userId);
}

module.exports = { correrComo, usuarioActual, hayContexto, marcarOrigen, origenActual, anotarCambio, cambiosDelPedido, nuevoGrupo, grupoActual, comoParte, esParte, activarFotos, tomarFoto, fotosDelPedido, soltarFoto };
