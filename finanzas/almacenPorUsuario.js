const fs = require("fs");
const { userDataPath } = require("./dataDir");
const contexto = require("./contexto");
const { usuarioActual } = contexto;

// Las listas de ajustes que se pueden deshacer enteras (ver
// deshacerBitacora.js): las chicas, y que no tienen su propio historial.
// La caja, las deudas, la custodia, los faltantes, los préstamos, Mis
// cuentas y los conteos no van: cada cambio de esos ya queda anotado con
// lo necesario para deshacerlo, y volverlas enteras pisaría lo demás.
// null = la lista entera; si no, solo esas partes (las de ajustes de un
// archivo que también guarda plata: los lugares sí, sus saldos no).
const CON_FOTO = new Map([
  ["reminders-data.json", null],
  ["tasks-data.json", null],
  ["locales-data.json", null],
  ["budget-categories-data.json", null],
  ["scheduled-expenses-data.json", null],
  ["finance-goals-data.json", null],
  ["production-goals-data.json", null],
  ["product-prices-data.json", null],
  ["fuentes-ingreso-data.json", null],
  ["query-intents-data.json", null],
  ["dias-libres-data.json", null],
  ["combustible-data.json", null],
  ["lugares-dinero-data.json", ["lugares"]],
  ["reference-accounts-data.json", ["nombres"]],
  ["conteos-data.json", ["cuentas", "recordatorio"]],
]);

function parteDe(archivo, obj) {
  const partes = CON_FOTO.get(archivo);
  if (!partes) return obj;
  const out = {};
  for (const k of partes) out[k] = obj[k];
  return out;
}

// Para volver una lista a como estaba.
const registro = new Map();

// Guarda un archivo JSON por cuenta, con su copia en memoria.
//
// Antes cada módulo hacía "const data = loadData()" una sola vez al
// arrancar: una única copia en memoria para todo el servidor, que era
// justo lo que impedía tener más de un usuario. Acá se mantiene una copia
// por cuenta, que se carga la primera vez que esa cuenta la necesita.
//
// "parsear" recibe lo que había en el archivo (o null si no existe o está
// corrupto) y devuelve la forma con la que trabaja el módulo, con sus
// valores por defecto. Es el mismo loadData() de siempre, pero recibiendo
// el contenido en vez de leerlo.
function crearAlmacen(archivo, parsear) {
  const enMemoria = new Map();

  function datos() {
    const id = usuarioActual();
    if (!enMemoria.has(id)) {
      let contenido;
      try {
        contenido = parsear(JSON.parse(fs.readFileSync(userDataPath(id, archivo), "utf8")));
      } catch (err) {
        contenido = parsear(null);
      }
      enMemoria.set(id, contenido);
    }
    if (CON_FOTO.has(archivo)) contexto.tomarFoto(archivo, () => parteDe(archivo, enMemoria.get(id)));
    return enMemoria.get(id);
  }

  function guardar() {
    const id = usuarioActual();
    try {
      fs.writeFileSync(userDataPath(id, archivo), JSON.stringify(datos(), null, 2));
    } catch (err) {
      console.error(`No se pudo guardar ${archivo}:`, err.message);
    }
  }

  // Para soltar de memoria la copia de una cuenta (ej. al eliminarla), y
  // que la próxima lectura vuelva a ir al disco.
  function olvidar(id) {
    enMemoria.delete(id);
  }

  const almacen = { datos, guardar, olvidar };
  registro.set(archivo, almacen);
  return almacen;
}

function fotografiable(archivo) {
  return CON_FOTO.has(archivo);
}

function contenidoActual(archivo) {
  const a = registro.get(archivo);
  return a ? JSON.stringify(parteDe(archivo, a.datos())) : null;
}

// Vuelve la lista a lo que dice "texto" (la foto de antes), sin cambiar el
// objeto que ya tienen los módulos en la mano.
function restaurarArchivo(archivo, texto) {
  const a = registro.get(archivo);
  if (!a || !CON_FOTO.has(archivo)) throw new Error("esa lista no se puede volver atrás");
  const obj = a.datos();
  const antes = JSON.parse(texto);
  const partes = CON_FOTO.get(archivo);
  if (partes) {
    for (const k of partes) obj[k] = antes[k];
  } else {
    Object.keys(obj).forEach((k) => delete obj[k]);
    Object.assign(obj, antes);
  }
  a.guardar();
}

module.exports = { crearAlmacen, fotografiable, contenidoActual, restaurarArchivo };
