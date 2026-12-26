const express = require("express");
const path = require("path");
const fsSync = require("fs");
const { userDataPath } = require("./dataDir");
const { startBot, startBotsGuardados, estadoDe, logoutBot, getSock, avisarAlGrupo, mandarRespaldoAlGrupo, chatsDisponibles } = require("./bot");
const cashbox = require("./cashbox");
const pushSubscriptions = require("./pushSubscriptions");
const budgetCategories = require("./budgetCategories");
const queryIntents = require("./queryIntents");
const productPrices = require("./productPrices");
const documento = require("./documento");
const termica = require("./termica");
const impresoras = require("./impresoras");
const productos = require("./productos");
const foto = require("./foto");
const negocio = require("./negocio");
const logoNegocio = require("./logo");
const plantillas = require("./plantillas");
const reminders = require("./reminders");
const debts = require("./debts");
const shortfalls = require("./shortfalls");
const referenceAccounts = require("./referenceAccounts");
const financeGoals = require("./financeGoals");
const productionGoals = require("./productionGoals");
const scheduledExpenses = require("./scheduledExpenses");
const tasks = require("./tasks");
const locales = require("./locales");
const backup = require("./backup");
const auth = require("./auth");
const users = require("./users");
const cuentasMovil = require("./cuentasMovil");
const busquedaGeneral = require("./busquedaGeneral");
const conteos = require("./conteos");
const deshacerBitacora = require("./deshacerBitacora");
const gmailScript = require("./gmailScript");
const contexto = require("./contexto");
const chatConfig = require("./chatConfig");
const custodias = require("./custodias");
const bitacora = require("./bitacora");
const lugaresDinero = require("./lugaresDinero");
const gastosHormiga = require("./gastosHormiga");
const calendario = require("./calendario");
const prestamos = require("./prestamos");
const ahorrado = require("./ahorrado");
const diasLibres = require("./diasLibres");
const combustible = require("./combustible");
const fuentesIngreso = require("./fuentesIngreso");
const businessDay = require("./businessDay");
const marca = require("./marca");

// Crea la cuenta del dueño y le pasa los datos que hoy están sueltos en el
// volumen. Se hace al arrancar, antes de atender cualquier pedido.
users.asegurarDueno();

// El módulo de motorizados (GPS de cada delivery, mapa, avisos y cuentas de
// socios "solo motorizados") se quitó el 17/11/2026: ya no se usaba y
// consumía. Al arrancar se borran sus datos y las cuentas de socios; si ya
// no están, no hace nada.
{
  const { dataPath } = require("./dataDir");
  for (const archivo of ["motorizados-data.json", "motorizados-rutas.json"]) {
    try {
      fsSync.unlinkSync(dataPath(archivo));
      console.log(`Motorizados: borrado ${archivo}`);
    } catch {}
  }
  const borradas = users.quitarCuentasDeMotorizados();
  if (borradas.length) console.log(`Motorizados: cuentas de socios borradas: ${borradas.join(", ")}`);
}

require("./limpiarSemillas").limpiar();
const ExcelJS = require("exceljs");

const app = express();
// El límite por defecto de Express son 100kb, que no alcanza para restaurar
// un respaldo (lleva todo el historial de la caja chica).
app.use(express.json({ limit: "25mb" }));

// ---------- Acceso al panel ----------
// Todo lo de abajo pide sesión. Lo único abierto es la pantalla de entrada,
// el endpoint para entrar y los archivos que esa pantalla necesita para
// dibujarse (íconos y manifest): sin esto el panel quedaba público, con la
// información financiera y el QR de WhatsApp al alcance de cualquiera.
// "/api/gps*" quedan abiertas solo para contestarle al celular de algún
// motorizado que todavía tenga Traccar Client prendido (ver más abajo).
// "/movil/*": la app "MORA Avisos" del celular, que entra con su propia
// llave (ver cuentasMovil.js), no con la sesión del panel.
const RUTAS_PUBLICAS = new Set(["/login", "/api/login", "/manifest.json", "/icon-192.png", "/icon-512.png", "/sw.js", "/api/gps", "/api/gps-comando", "/api/gps-token", "/movil/avisos", "/movil/ping"]);

// La marca se puede LEER sin sesión (la pantalla de entrada la necesita
// para pintarse), pero escribirla no: eso pasa por el candado y queda
// solo para el dueño. Si se dejara la ruta entera abierta, el pedido no
// pasaría por el middleware y nadie quedaría identificado.
const GETS_PUBLICOS = new Set(["/api/marca"]);

// Nombre y logo de la app. Es lo único que NO es por cuenta: es la marca
// del producto, igual para todos. Se sirve sin sesión porque la pantalla
// de entrada también la necesita para pintarse.
app.get("/api/marca", (req, res) => {
  res.json(marca.getMarca());
});

app.post("/api/login", (req, res) => {
  if (!auth.estaConfigurado()) {
    return res.status(503).json({ error: "Falta configurar PANEL_PASSWORD en el servidor." });
  }

  // Sin usuario se asume el dueño, para que su acceso de siempre (solo la
  // contraseña) siga funcionando igual que antes de haber varias cuentas.
  const nombreUsuario = String(req.body?.usuario || "").trim() || users.DUENO_ID;
  const cuenta = users.getByUsuario(nombreUsuario) || users.getById(nombreUsuario);

  if (!cuenta || cuenta.activo === false || !users.passwordCorrecta(cuenta, req.body?.password)) {
    // Un solo mensaje para usuario inexistente y contraseña mala: así no
    // se puede averiguar qué cuentas existen probando nombres.
    return res.status(401).json({ error: "Usuario o contraseña incorrectos." });
  }

  res.setHeader("Set-Cookie", auth.cookieDeSesion(auth.crearToken(cuenta.id)));
  res.json({ ok: true });
});

app.post("/api/logout", (req, res) => {
  res.setHeader("Set-Cookie", auth.cookieVacia());
  res.json({ ok: true });
});

// Administrar cuentas es solo del dueño: una cuenta cliente no tiene por
// qué ver quién más usa el sistema, ni menos crear o borrar cuentas.
function soloDueno(req, res, next) {
  if (req.userId !== users.DUENO_ID) {
    return res.status(403).json({ error: "Solo el dueño puede administrar las cuentas." });
  }
  next();
}

app.get("/login", (req, res) => {
  res.sendFile(path.join(__dirname, "login.html"));
});

app.use((req, res, next) => {
  if (RUTAS_PUBLICAS.has(req.path)) return next();
  if (req.method === "GET" && GETS_PUBLICOS.has(req.path)) return next();

  if (!auth.estaConfigurado()) {
    // Se prefiere dejar el panel cerrado antes que abierto por descuido.
    const aviso = "Falta configurar la variable PANEL_PASSWORD en Railway para poder entrar.";
    return req.path.startsWith("/api/")
      ? res.status(503).json({ error: aviso })
      : res.status(503).send(`<h1>Panel bloqueado</h1><p>${aviso}</p>`);
  }

  const userId = auth.usuarioDeSesion(req);
  const cuenta = userId ? users.getById(userId) : null;

  if (!cuenta || cuenta.activo === false) {
    // A la API se le contesta 401 (para que el panel sepa que expiró la
    // sesión); a una pantalla se la manda a la de entrada.
    if (req.path.startsWith("/api/")) return res.status(401).json({ error: "Sesión expirada." });
    // Se recuerda a donde queria entrar (ej. /tracker desde el segundo
    // celular): sin esto, despues de la contrasena siempre caia en el panel
    // y habia que volver a escribir la direccion a mano.
    return res.redirect("/login?ir=" + encodeURIComponent(req.originalUrl));
  }

  // Desde acá y hasta terminar de responder, todo lo que toque datos lo
  // hace como esta cuenta. Es lo que impide que un pedido lea o escriba
  // en la información de otra.
  req.userId = cuenta.id;
  contexto.correrComo(cuenta.id, () => {
    // Para la bitacora: todo lo que cambie de aca en adelante salio del
    // panel, no de un mensaje de WhatsApp ni de algo automatico.
    contexto.marcarOrigen("panel");
    // Lo que este pedido anotó en el historial viaja en la respuesta: con
    // eso el panel ofrece "Guardado · Deshacer" en cualquier pantalla.
    const cambia = req.method !== "GET" && req.path.startsWith("/api/");
    if (cambia) contexto.activarFotos();
    const jsonOriginal = res.json.bind(res);
    res.json = (cuerpo) => {
      if (cambia && res.statusCode < 400) {
        try {
          deshacerBitacora.anotarAjustesDelPedido();
        } catch (err) {
          console.error("No se pudo anotar el ajuste en el historial:", err.message);
        }
      }
      const ids = contexto.cambiosDelPedido();
      if (ids.length && !res.headersSent) res.set("X-Bitacora", ids.join(","));
      return jsonOriginal(cuerpo);
    };
    next();
  });
});

// ---------- Mis cuentas (ver cuentasMovil.js) ----------
// La app del celular manda los avisos de Yape, bancos y la Billetera de
// Google. Entra con la llave de una cuenta: se busca de quién es.
function cuentaDeLlave(token) {
  if (!token) return null;
  for (const u of users.getAll()) {
    if (u.activo === false) continue;
    if (contexto.correrComo(u.id, () => cuentasMovil.tokenValido(token))) return u.id;
  }
  return null;
}

app.get("/movil/ping", (req, res) => {
  const userId = cuentaDeLlave(req.query.t);
  if (!userId) return res.status(401).json({ error: "Llave incorrecta. Vuelve a vincular la app desde MORA (Mis cuentas)." });
  const u = users.getById(userId);
  res.json({ ok: true, nombre: (u && (u.nombre || u.usuario)) || "" });
});

app.post("/movil/avisos", (req, res) => {
  const userId = cuentaDeLlave(req.query.t || req.get("X-Llave"));
  if (!userId) return res.status(401).json({ error: "Llave incorrecta. Vuelve a vincular la app desde MORA (Mis cuentas)." });
  const avisos = Array.isArray(req.body?.avisos) ? req.body.avisos.slice(0, 100) : [];
  const resultados = contexto.correrComo(userId, () => {
    contexto.marcarOrigen("avisos");
    return avisos.map((a) => {
      try {
        return cuentasMovil.procesarAviso(a).resultado;
      } catch (err) {
        console.error(`[${userId}] No se pudo procesar un aviso:`, err.message);
        return "error";
      }
    });
  });
  res.json({ ok: true, resultados });
});

// Quién soy: lo usa el panel para saludar y para mostrar la
// administración de cuentas solo cuando corresponde.
app.get("/api/sesion", (req, res) => {
  const cuenta = users.getById(req.userId);
  res.json({
    id: cuenta.id,
    usuario: cuenta.usuario,
    nombre: cuenta.nombre,
    esDueno: cuenta.id === users.DUENO_ID,
    rol: users.rolDe(cuenta.id),
    tutorialVisto: chatConfig.getConfig().tutorialVisto,
  });
});

// El tutorial de bienvenida se muestra una sola vez por cuenta.
app.post("/api/tutorial-visto", (req, res) => {
  chatConfig.marcarTutorialVisto();
  res.json({ ok: true });
});

app.post("/api/marca", soloDueno, (req, res) => {
  try {
    res.json({ ok: true, marca: marca.setMarca(req.body || {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/marca/icono", soloDueno, (req, res) => {
  try {
    res.json({ ok: true, marca: marca.setIcono(req.body?.icono) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/marca/icono", soloDueno, (req, res) => {
  res.json({ ok: true, marca: marca.quitarIcono() });
});

app.get("/api/usuarios", soloDueno, (req, res) => {
  res.json({ usuarios: users.getAll() });
});

app.post("/api/usuarios", soloDueno, (req, res) => {
  try {
    res.json({ ok: true, usuario: users.addUsuario(req.body || {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/usuarios/:id/password", soloDueno, (req, res) => {
  try {
    if (!users.cambiarPassword(req.params.id, req.body?.password)) {
      return res.status(404).json({ error: "Cuenta no encontrada." });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/usuarios/:id/activo", soloDueno, (req, res) => {
  try {
    if (!users.setActivo(req.params.id, req.body?.activo)) {
      return res.status(404).json({ error: "Cuenta no encontrada." });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/usuarios/:id", soloDueno, (req, res) => {
  try {
    users.removeUsuario(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Solo se exponen estos archivos del panel (no todo el proyecto, para no
// dejar accesible el código del bot ni la sesión de WhatsApp).
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});
app.get("/styles.css", (req, res) => {
  res.sendFile(path.join(__dirname, "styles.css"));
});
app.get("/script.js", (req, res) => {
  res.sendFile(path.join(__dirname, "script.js"));
});
// El buscador (el mismo que usa el bot para "buscar" por WhatsApp).
app.get("/buscador.js", (req, res) => {
  res.sendFile(path.join(__dirname, "buscador.js"));
});
app.get("/manifest.json", (req, res) => {
  // Se arma al vuelo para que refleje el nombre y el logo configurados.
  const { nombre, descripcion } = marca.getMarca();
  res.json({
    name: nombre,
    short_name: nombre,
    description: descripcion,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#F8FAFC",
    theme_color: "#22C55E",
    orientation: "portrait",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
    ],
  });
});
app.get("/sw.js", (req, res) => {
  res.sendFile(path.join(__dirname, "sw.js"));
});

// Rastreador de Clash Royale por voz (pagina suelta, no tiene nada que ver
// con las finanzas: vive aca porque esta es la app que Railway tiene
// desplegada). Va detras de la sesion como todo lo demas, y se sirve desde
// el servidor porque el navegador solo entrega el microfono a paginas con
// HTTPS: abriendo el archivo suelto en el celular no siempre funciona.
app.get(["/tracker", "/tracker.html"], (req, res) => {
  res.sendFile(path.join(__dirname, "tracker.html"));
});
function servirIcono(nombreArchivo) {
  return (req, res) => {
    const propio = marca.getIconoPath();
    res.sendFile(propio || path.join(__dirname, nombreArchivo));
  };
}
app.get("/icon-192.png", servirIcono("icon-192.png"));
app.get("/icon-512.png", servirIcono("icon-512.png"));

// ---------- Motorizados (quitado) ----------
// El módulo se quitó, pero algún celular puede seguir con Traccar Client
// prendido y mandando su GPS cada minuto hasta que lo desinstalen. Se le
// contesta OK al toque, sin leer ni guardar nada: con un error, Traccar
// guardaría el punto y lo reintentaría para siempre.
app.all(["/api/gps", "/api/gps-comando", "/api/gps-token"], (req, res) => res.status(200).end());

app.get("/api/ping", (req, res) => {
  res.json({ t: Date.now() });
});

// El panel consulta esto para saber si el bot está conectado y, si no lo
// está, obtener el QR para vincular.
app.get("/api/status", (req, res) => {
  // Cada cuenta ve el estado de SU propio bot: su conexión y su QR. El
  // bot se crea al pedirlo por primera vez, que es cuando esa cuenta
  // entra al panel a vincular su WhatsApp.
  res.json(estadoDe(req.userId));
});

// Dónde escucha el bot de esta cuenta. La lista de chats solo tiene
// contenido después de vincular WhatsApp: antes el servidor no sabe qué
// grupos tiene esa persona.
app.get("/api/bot/chats", (req, res) => {
  res.json({ chats: chatsDisponibles(req.userId), ...chatConfig.getConfig() });
});

// Panel de "Mis cuentas".
app.get("/api/cuentas", (req, res) => {
  const estado = cuentasMovil.estado();
  // La categoría de cada consumo vive en su gasto de la caja.
  const categoriaDe = new Map(cashbox.getMovimientos().map((m) => [m.id, m.categoriaId || ""]));
  estado.movimientos = estado.movimientos.map((m) => (m.gastoId ? { ...m, categoriaId: categoriaDe.get(m.gastoId) || "" } : m));
  res.json({
    ...estado,
    tipos: cuentasMovil.TIPOS,
    token: cuentasMovil.getToken(),
    categorias: budgetCategories.getAllCategorias().map((c) => ({ id: c.id, label: c.label })),
  });
});

const responderCuentas = (fn) => (req, res) => {
  try {
    const resultado = fn(req);
    res.json({ ok: true, ...(resultado && typeof resultado === "object" ? { resultado } : {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

app.post("/api/cuentas", responderCuentas((req) => cuentasMovil.addCuenta(req.body || {})));
app.post("/api/cuentas/nombre", responderCuentas((req) => ({ nombre: cuentasMovil.setNombrePropio(req.body?.nombre) })));
app.post("/api/cuentas/llave-nueva", responderCuentas(() => ({ token: cuentasMovil.cambiarToken() })));
app.post("/api/cuentas/movimientos/:id/cliente", responderCuentas((req) => cuentasMovil.marcarParaCliente(req.params.id, { siempre: Boolean(req.body?.siempre) })));
app.post("/api/cuentas/movimientos/:id/gasto", responderCuentas((req) => cuentasMovil.marcarGastoPropio(req.params.id)));
app.post("/api/cuentas/locales", responderCuentas((req) => ({ locales: cuentasMovil.setLocalesCliente(req.body?.lista) })));
app.post("/api/cuentas/ajustes", responderCuentas((req) => cuentasMovil.setAjustes(req.body || {})));
app.post("/api/cuentas/cuadre-ahora", responderCuentas(() => {
  cuentasMovil.pedirCuadre();
  return { pedido: true };
}));
// Respaldo de Mis cuentas en Excel: descargarlo, o que llegue por WhatsApp.
app.get("/api/cuentas/respaldo.xlsx", async (req, res) => {
  try {
    const archivo = await cuentasMovil.armarExcel();
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="MORA-cuentas-${new Date().toLocaleDateString("en-CA", { timeZone: "America/Lima" })}.xlsx"`);
    res.send(archivo);
  } catch (err) {
    res.status(500).send("No se pudo armar el Excel.");
  }
});
app.post("/api/cuentas/respaldo-whatsapp", async (req, res) => {
  try {
    await mandarRespaldoAlGrupo(req.userId);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/cuentas/remitentes", responderCuentas((req) => ({ extra: cuentasMovil.setRemitentesExtra(req.body?.extra) })));
// El código para pegar en Google Apps Script (paso 2: correos de los bancos),
// con la dirección de MORA (la que ve el panel) y la llave de esta cuenta.
app.get("/api/cuentas/gmail-script", (req, res) => {
  try {
    res.type("text/plain; charset=utf-8").send(gmailScript.armar(req.query.u, cuentasMovil.getToken()));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/cuentas/movimientos", responderCuentas((req) => cuentasMovil.addMovimientoManual(req.body || {})));
app.put("/api/cuentas/movimientos/:id", responderCuentas((req) => cuentasMovil.editMovimiento(req.params.id, req.body || {})));
app.delete("/api/cuentas/movimientos/:id", responderCuentas((req) => ({ borrado: cuentasMovil.removeMovimiento(req.params.id) })));
app.post("/api/cuentas/revisar/:id", responderCuentas((req) => ({ hecho: cuentasMovil.resolverPorRevisar(req.params.id, req.body || {}) })));
app.put("/api/cuentas/:id", responderCuentas((req) => cuentasMovil.editCuenta(req.params.id, req.body || {})));
app.delete("/api/cuentas/:id", responderCuentas((req) => ({ borrada: cuentasMovil.removeCuenta(req.params.id) })));
app.post("/api/cuentas/:id/ajustar", responderCuentas((req) => ({ saldo: cuentasMovil.ajustarSaldo(req.params.id, req.body?.saldo) })));

// El instalador de la app "MORA Avisos" (con la sesión del panel).
const MORA_AVISOS_APK = path.join(__dirname, "mora-avisos-app", "dist", "mora-avisos.apk");
app.get("/movil/app.apk", (req, res) => {
  if (!fsSync.existsSync(MORA_AVISOS_APK)) return res.status(404).send("Todavía no está la app.");
  res.setHeader("Content-Type", "application/vnd.android.package-archive");
  res.download(MORA_AVISOS_APK, "mora-avisos.apk");
});

app.post("/api/bot/chats", (req, res) => {
  if (req.body?.chatCaja !== undefined) chatConfig.setChatCaja(req.body.chatCaja);
  if (req.body?.chatPrecios !== undefined) chatConfig.setChatPrecios(req.body.chatPrecios);
  if (req.body?.avisoSinGanancias !== undefined) chatConfig.setAvisoSinGanancias(req.body.avisoSinGanancias);
  res.json({ ok: true, ...chatConfig.getConfig() });
});

// Arranca (o revive) el bot de esta cuenta para que genere su QR.
app.post("/api/bot/vincular", (req, res) => {
  startBot(req.userId).catch((err) => console.error("No se pudo iniciar el bot:", err.message));
  res.json({ ok: true });
});

// Cierra la sesión de WhatsApp vinculada, para volver a mostrar un QR nuevo.
app.post("/api/bot/logout", async (req, res) => {
  await logoutBot(req.userId);
  res.json({ ok: true });
});

// ---------- Migración desde el proyecto de delivery (temporal) ----------
// Recibe lo que devuelve GET /api/admin/export-finance-data del proyecto
// viejo y lo escribe tal cual en este DATA_DIR. Los módulos ya cargaron su
// "semilla" en memoria al arrancar, así que hace falta reiniciar este
// servicio (redeploy o restart en Railway) para que tome los datos
// importados.
const FINANCE_DATA_FILES = [
  "cashbox-data.json",
  "reminders-data.json",
  "debts-data.json",
  "shortfalls-data.json",
  "reference-accounts-data.json",
  "finance-goals-data.json",
  "budget-categories-data.json",
  "production-goals-data.json",
  "scheduled-expenses-data.json",
  "query-intents-data.json",
];

function checkMigrationSecret(req, res) {
  const expected = process.env.MIGRATION_SECRET;
  if (!expected || req.headers["x-migration-secret"] !== expected) {
    res.status(401).json({ error: "No autorizado" });
    return false;
  }
  return true;
}

app.post("/api/admin/import-finance-data", (req, res) => {
  if (!checkMigrationSecret(req, res)) return;
  const fs = require("fs");
  const { dataPath } = require("./dataDir");
  const archivos = req.body?.archivos || {};
  const escritos = [];
  FINANCE_DATA_FILES.forEach((nombre) => {
    if (archivos[nombre] === undefined || archivos[nombre] === null) return;
    fs.writeFileSync(dataPath(nombre), JSON.stringify(archivos[nombre], null, 2));
    escritos.push(nombre);
  });
  res.json({ ok: true, escritos, aviso: "Reinicia este servicio para que tome los datos importados." });
});

// ---------- Respaldo de los datos ----------
// Es el respaldo más importante de los dos: acá vive el historial de plata,
// que no se puede rehacer de memoria. NO incluye la sesión de WhatsApp
// (ver backup.js: son credenciales, el QR se vuelve a escanear).
app.get("/api/backup", (req, res) => {
  const datos = backup.crear();
  const fecha = new Date().toISOString().slice(0, 10);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="respaldo-finanzas-${fecha}.json"`);
  res.send(JSON.stringify(datos, null, 2));
});

app.post("/api/backup/preview", (req, res) => {
  try {
    const datos = req.body?.backup;
    if (!datos || datos.marca !== backup.MARCA) {
      return res.status(400).json({ error: "Ese archivo no es un respaldo de este bot." });
    }
    if (datos.app !== backup.APP) {
      return res.status(400).json({ error: `Ese respaldo es de "${datos.app}", no de finanzas.` });
    }
    res.json({ ok: true, resumen: backup.resumir(datos) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/backup/restore", (req, res) => {
  try {
    const resultado = backup.restaurar(req.body?.backup);
    // Los módulos leen su archivo una sola vez al arrancar, así que lo
    // recién escrito en disco no se aplica hasta reiniciar el servicio.
    res.json({
      ok: true,
      ...resultado,
      aviso: "Reinicia el servicio en Railway para que tome los datos restaurados.",
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Precios de productos anotados en el grupo "Precios general de productos".
// El bot los va guardando solo; estas rutas son para verlos, borrar alguno
// mal cargado, y pegar de una el historial viejo que WhatsApp nunca le
// entregó al bot.
app.get("/api/prices", (req, res) => {
  const q = String(req.query.q || "").trim();
  res.json({ precios: q ? productPrices.buscar(q) : productPrices.getAll() });
});

app.post("/api/prices/import", (req, res) => {
  const resultado = productPrices.addBulk(req.body?.texto);
  res.json({ ok: true, ...resultado, precios: productPrices.getAll() });
});

app.post("/api/prices/:id/remove", (req, res) => {
  const ok = productPrices.remove(req.params.id);
  if (!ok) return res.status(404).json({ error: "Ese precio ya no existe." });
  res.json({ ok: true, precios: productPrices.getAll() });
});

// ---------- Lo que NO gastaste de lo planeado ----------
// Los dias que no sales, el almuerzo y la gasolina de ese dia no ocurren.
// Esa plata no es una ganancia ni es un gasto, asi que no aparecia en
// ningun lado: simplemente no se gasto y no se veia.
app.get("/api/finance/ahorrado", (req, res) => {
  const mes = /^[0-9]{4}-[0-9]{2}$/.test(req.query.mes || "")
    ? req.query.mes
    : cashbox.getHoyLabel().slice(0, 7);
  res.json(ahorrado.delMes(mes, scheduledExpenses.getAll(), cashbox.getMovimientos()));
});

// El acumulado de un tramo cualquiera, para "desde que empece hasta hoy".
app.get("/api/finance/ahorrado-rango", (req, res) => {
  const movimientos = cashbox.getMovimientos();
  const primera = movimientos.reduce((a, m) => (!a || m.fecha < a ? m.fecha : a), "");
  res.json(
    ahorrado.calcular({
      desde: req.query.desde || primera || cashbox.getHoyLabel(),
      hasta: req.query.hasta || cashbox.getHoyLabel(),
      gastos: scheduledExpenses.getAll(),
      movimientos,
    })
  );
});

// ---------- El mes visto como mes ----------
// Cada dia con lo que ganaste y gastaste; los que vienen, con lo que te
// toca pagar.
app.get("/api/finance/calendario", (req, res) => {
  const mes = /^[0-9]{4}-[0-9]{2}$/.test(req.query.mes || "")
    ? req.query.mes
    : cashbox.getHoyLabel().slice(0, 7);
  const movimientos = cashbox.getMovimientos();
  res.json(
    calendario.armar({
      mes,
      movimientos,
      recordatorios: reminders.getAll(),
      proyeccionDia: (fecha) => scheduledExpenses.getProyeccion(fecha, fecha, movimientos),
      cuotasDia: (fecha) => prestamos.cuotasDelDia(fecha),
    })
  );
});

// ---------- Lo que TÚ debes (préstamos) ----------
// Es lo contrario de /debts, que es lo que te deben a ti. Un crédito entra
// a la caja como cualquier ganancia (la plata la tienes) pero hay que
// devolverlo, y eso antes no vivía en ningún lado.
app.get("/api/finance/prestamos", (req, res) => {
  const hoy = cashbox.getHoyLabel();
  const mes = hoy.slice(0, 7);
  const desdeMes = mes + "-01";

  // Cuánto de lo que entró este mes fue prestado. Si es una parte grande,
  // el mes no se sostuvo con el trabajo sino con el crédito.
  const prestadoEsteMes = prestamos.loPrestadoEn(desdeMes, hoy);
  const entradoEsteMes = cashbox
    .getMovimientos()
    .filter((m) => m.tipo === "ganancia" && m.fecha >= desdeMes && m.fecha <= hoy)
    .reduce((sum, m) => sum + (m.monto || 0), 0);

  res.json({
    prestamos: prestamos.getAll(),
    totales: prestamos.getTotales(),
    palabras: prestamos.getPalabras(),
    // Para poder atarlos a un pendiente desde el panel.
    recordatorios: reminders.getAll().map((r) => ({ id: r.id, label: r.label, monto: r.monto })),
    esteMes: {
      prestado: prestadoEsteMes,
      entrado: Math.round(entradoEsteMes * 100) / 100,
      porcentaje: entradoEsteMes > 0 ? Math.round((prestadoEsteMes / entradoEsteMes) * 100) : 0,
    },
    interesesDelAnio: prestamos.interesesDesde(hoy.slice(0, 4) + "-01-01"),
  });
});

app.post("/api/finance/prestamos", (req, res) => {
  try {
    res.json({ ok: true, prestamo: prestamos.addPrestamo(req.body || {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put("/api/finance/prestamos/:id", (req, res) => {
  const p = prestamos.editPrestamo(req.params.id, req.body || {});
  if (!p) return res.status(404).json({ error: "Préstamo no encontrado." });
  res.json({ ok: true, prestamo: p });
});

app.delete("/api/finance/prestamos/:id", (req, res) => {
  if (!prestamos.removePrestamo(req.params.id)) {
    return res.status(404).json({ error: "Préstamo no encontrado." });
  }
  res.json({ ok: true });
});

// Un pago a mano. El que entra solo al marcar "Ya pagué" en un pendiente
// no pasa por acá: lo hace reminders directamente.
app.post("/api/finance/prestamos/:id/pagos", (req, res) => {
  try {
    const p = prestamos.registrarPago(req.params.id, req.body || {});
    if (!p) return res.status(404).json({ error: "Préstamo no encontrado." });
    res.json({ ok: true, prestamo: p });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/finance/prestamos/:id/pagos/:pagoId", (req, res) => {
  const p = prestamos.quitarPago(req.params.id, req.params.pagoId);
  if (!p) return res.status(404).json({ error: "Pago no encontrado." });
  res.json({ ok: true, prestamo: p });
});

// Las palabras que hacen que una ganancia se anote además como préstamo.
app.put("/api/finance/prestamos-palabras", (req, res) => {
  res.json({ ok: true, palabras: prestamos.setPalabras(req.body?.palabras) });
});

// "¿Si saco S/400 a 4 meses, me alcanza igual?" — antes de pedirlo, no
// después.
app.get("/api/finance/prestamos-simular", (req, res) => {
  const sim = prestamos.simular({
    monto: req.query.monto,
    meses: req.query.meses,
    interesPorciento: req.query.interes,
  });
  const metas = financeGoals.getGoals(req.query.hasta || "").automaticas;
  // Lo que entra ahora te deja mejor; la cuota que cae dentro del periodo
  // te deja peor. Lo honesto es mostrar las dos cosas juntas.
  const hoy = cashbox.getHoyLabel();
  const cuotasEnPeriodo = prestamos.ocurrenciasDelDiaEnRango(hoy, metas.hasta, Number(hoy.slice(8, 10)));
  const devolverEnPeriodo = Math.min(sim.cuota * Math.max(cuotasEnPeriodo, 0), sim.aDevolver);
  const sobraAhora = metas.tengo + (metas.ritmo?.proyectado || 0) - metas.necesito;
  const sobraConCredito = sobraAhora + sim.recibes - devolverEnPeriodo;

  res.json({
    ...sim,
    hasta: metas.hasta,
    devolverEnPeriodo: Math.round(devolverEnPeriodo * 100) / 100,
    sobraAhora: Math.round(sobraAhora * 100) / 100,
    sobraConCredito: Math.round(sobraConCredito * 100) / 100,
  });
});

// ---------- Gastos hormiga ----------
// Lo chiquito que se repite y no aparece en ningun lado porque cada uno
// se ve suelto.
app.get("/api/finance/hormiga", (req, res) => {
  res.json(
    gastosHormiga.analizar(cashbox.getMovimientos(), {
      desde: req.query.desde || "",
      hasta: req.query.hasta || "",
      tope: req.query.tope,
      minimoVeces: req.query.veces,
    })
  );
});

// ---------- Donde esta la plata ----------
// El total sigue sumando igual (esa plata es suya y sirve para pagar),
// pero ahora se puede ver cuanto hay en cada lado.
app.get("/api/finance/lugares", (req, res) => {
  res.json({
    lugares: lugaresDinero.getAll(),
    ...lugaresDinero.getSaldos(cashbox.getMovimientos()),
  });
});

app.post("/api/finance/lugares", (req, res) => {
  try {
    res.json({ ok: true, lugar: lugaresDinero.addLugar(req.body || {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put("/api/finance/lugares/:id", (req, res) => {
  const l = lugaresDinero.editLugar(req.params.id, req.body || {});
  if (!l) return res.status(404).json({ error: "Lugar no encontrado." });
  res.json({ ok: true, lugar: l });
});

app.delete("/api/finance/lugares/:id", (req, res) => {
  try {
    if (!lugaresDinero.removeLugar(req.params.id)) {
      return res.status(404).json({ error: "Lugar no encontrado." });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// De lo que tienes en la mano, cuánto es tuyo de verdad: sin la plata
// que le guardas a otros y sin lo que debes.
function plataDeVerdad(esperado) {
  // Solo es "de otros" lo que te dejaron y todavía no se gastó. Si alguien
  // gastó MÁS de lo que te dejó, su saldo queda negativo: esa diferencia la
  // pusiste tú y te la deben, pero no está en tu mano. Antes se sumaba (restar
  // un negativo) y "tuyo de verdad" salía más alto que lo que tienes:
  // S/ 754.86 en la mano y S/ 1,429.86 "tuyos".
  const personas = custodias.getPersonas();
  const custodia = personas.reduce((s, p) => s + Math.max(p.saldo || 0, 0), 0);
  const tePusiste = personas.reduce((s, p) => s + Math.max(-(p.saldo || 0), 0), 0);
  const debes = prestamos.getTotales().debes;
  const r2 = (n) => Math.round(n * 100) / 100;
  return {
    esperado: r2(esperado),
    deOtros: r2(custodia),
    prestado: debes,
    // Lo que pusiste de tu plata por otras personas: te lo deben, no suma.
    tePusiste: r2(tePusiste),
    tuyo: r2(esperado - custodia - debes),
  };
}

app.get("/api/cashbox/today", (req, res) => {
  // "custodia" es el total de plata de OTRAS personas que estás guardando,
  // sumando a todas: antes era solo de Ana, que estaba fija en el código.
  const personas = custodias.getPersonas();
  const custodia = personas.reduce(
    (acc, p) => ({ guardado: acc.guardado + p.guardado, gastado: acc.gastado + p.gastado, saldo: acc.saldo + p.saldo }),
    { guardado: 0, gastado: 0, saldo: 0 }
  );
  const hoy = cashbox.getToday();
  res.json({
    ...hoy,
    custodia,
    personasCustodia: personas.length,
    // Cuanto de lo que tienes en la mano es tuyo de verdad.
    deVerdad: plataDeVerdad(hoy.esperado || 0),
  });
});

// Contar la caja desde el panel: lo mismo que "1050 caja chica" por
// WhatsApp. La diferencia queda anotada y se puede deshacer.
app.post("/api/cashbox/contar", (req, res) => {
  const monto = Number(req.body?.monto);
  if (!Number.isFinite(monto) || monto < 0) return res.status(400).json({ error: "¿Cuánto contaste?" });
  const r = cashbox.setCaja(Math.round(monto * 100) / 100, "conteo de caja (panel)");
  res.json({ ok: true, ...r, hoy: cashbox.getToday() });
});

// Corregir/reconstruir un día completo a mano (para que el Excel cuadre):
// reemplaza los movimientos de esa fecha por la lista enviada y fija la caja.
app.post("/api/cashbox/rebuild-day", (req, res) => {
  try {
    const { fecha, caja, movimientos, resetAna } = req.body || {};
    if (!fecha || !Array.isArray(movimientos)) {
      return res.status(400).json({ error: "Se requieren 'fecha' y 'movimientos' (array)." });
    }
    const resumen = cashbox.rebuildDay(fecha, caja, movimientos, resetAna);
    res.json({ ok: true, resumen });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- Asistente financiero: movimientos, deudas, faltantes, cuentas ----------
// Todo lo que ya se registra solo (por WhatsApp, en el grupo GANANCIAS)
// también se puede agregar, editar o eliminar a mano desde el panel.

// "Buscar en todo": un número o palabra en todas las secciones (ver busquedaGeneral.js).
app.get("/api/finance/buscar", (req, res) => {
  try {
    res.json(busquedaGeneral.buscarEnTodo(String(req.query.q || "").slice(0, 200), { porSeccion: 8 }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get("/api/finance/movements", (req, res) => {
  const movimientos = cashbox.getMovimientos().map((m, index) => ({
    ...m,
    index,
    // Categoría resuelta (manual si se asignó, si no por palabras clave),
    // para que el panel pueda mostrar/editar la categoría de cada gasto
    // sin tener que reimplementar la clasificación del lado del cliente.
    categoriaEfectiva: m.tipo === "gasto" ? budgetCategories.resolveCategoriaId(m) : undefined,
    // Lo mismo del lado de las ganancias: de donde vino esa plata.
    fuenteEfectiva: m.tipo === "ganancia" ? fuentesIngreso.resolveFuenteId(m) : undefined,
    // Y de que local vino, para poder cambiarlo desde el panel.
    localEfectivo: m.tipo === "ganancia" ? (locales.resolveLocal(m) || {}).id : undefined,
    // Donde esta esa plata: bolsillo, Yape, banco.
    lugarEfectivo: m.tipo === "caja" ? undefined : lugaresDinero.resolveLugarId(m),
  }));
  res.json({ movimientos });
});

function crearMovimiento(entrada) {
  const { tipo, monto, descripcion, fecha, hora, categoriaId, fuenteId, localId } = entrada || {};
  const montoNum = Number(monto);
  if (!["ganancia", "gasto"].includes(tipo) || !Number.isFinite(montoNum) || montoNum <= 0) return null;
  const id = cashbox.addMovimientoManual(tipo, montoNum, descripcion, fecha, hora);
  // La clasificación puesta a mano viaja con el movimiento: sin esto,
  // deshacer un borrado lo devolvía clasificado por palabras clave.
  if (categoriaId || fuenteId || localId) {
    cashbox.editMovimientoPorId(id, { categoriaId, fuenteId, localId });
  }
  return id;
}

// Cada corrección devuelve "efectivoHoy" ({ antes, despues, conteo }): una
// corrección de un día pasado ahora llega hasta el efectivo de hoy, y el
// panel avisa cuánto cambió (o que un conteo de caja la frenó).
app.post("/api/finance/movements", (req, res) => {
  try {
    const { resultado: id, efectivoHoy } = cashbox.conEfectoEnHoy(() => crearMovimiento(req.body));
    if (!id) {
      return res.status(400).json({ error: "Se requiere 'tipo' (ganancia/gasto) y 'monto' válido." });
    }
    res.json({ ok: true, id, efectivoHoy });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// El panel manda la IDENTIDAD del movimiento (mov_...), no su posición en
// la lista. Por posición se podía tocar el que no era: basta con que la
// lista haya cambiado entre que se cargó y que se tocó el botón, y eso
// pasa si tiene el panel abierto en el celular y en la computadora a la
// vez. Se acepta igual un número por si quedó una pestaña vieja abierta.
function movimientoPorRef(ref) {
  const texto = String(ref || "");
  if (texto.startsWith("mov_")) return cashbox.getMovimientos().find((m) => m.id === texto) || null;
  return cashbox.getMovimientos()[Number(texto)] || null;
}

// Lo mismo para custodias, deudas y faltantes: el panel manda el id y las
// pestanas viejas todavia mandan el numero de fila.
function refEsPosicion(ref) {
  return /^[0-9]+$/.test(String(ref || ""));
}

app.put("/api/finance/movements/:ref", (req, res) => {
  const objetivo = movimientoPorRef(req.params.ref);
  if (!objetivo) return res.status(404).json({ error: "Movimiento no encontrado." });
  const { resultado: mov, efectivoHoy } = cashbox.conEfectoEnHoy(() =>
    cashbox.editMovimientoPorId(objetivo.id, req.body || {})
  );
  if (!mov) return res.status(404).json({ error: "Movimiento no encontrado." });
  // Si este gasto salió de un faltante, el total de faltantes tiene que
  // seguir el mismo cambio (si no, quedaría contando el monto viejo).
  if (mov.id) shortfalls.editPorMovimiento(mov.id, req.body || {});
  res.json({ ok: true, movimiento: mov, efectivoHoy });
});

app.delete("/api/finance/movements/:ref", (req, res) => {
  const objetivo = movimientoPorRef(req.params.ref);
  if (!objetivo) return res.status(404).json({ error: "Movimiento no encontrado." });
  const movimientoId = objetivo.id;
  const { resultado: borrado, efectivoHoy } = cashbox.conEfectoEnHoy(() => cashbox.removeMovimientoPorId(movimientoId));
  if (!borrado) {
    return res.status(404).json({ error: "Movimiento no encontrado." });
  }
  // El faltante que lo haya generado se descuenta junto con él.
  if (movimientoId) shortfalls.removePorMovimiento(movimientoId);
  res.json({ ok: true, efectivoHoy });
});

// ---------- Varios movimientos de una sola vez ----------
// Corregir 20 gastos mal clasificados era abrir 20 veces la misma
// pantalla. Acá se marcan varios y se los mueve de categoría, se les
// cambia la fuente o se los borra en un solo pedido.
const TOPE_LOTE = 500;

app.post("/api/finance/movements/lote", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const accion = req.body?.accion;

  // Restaurar no manda ids: manda los movimientos enteros que se
  // borraron, para poder deshacer un borrado en lote.
  if (accion === "restaurar") {
    const movimientos = Array.isArray(req.body?.movimientos) ? req.body.movimientos : [];
    if (movimientos.length === 0 || movimientos.length > TOPE_LOTE) {
      return res.status(400).json({ error: "Nada que devolver." });
    }
    let devueltos = 0;
    const { efectivoHoy } = cashbox.conEfectoEnHoy(() =>
      movimientos.forEach((m) => {
        if (crearMovimiento(m)) devueltos += 1;
      })
    );
    return res.json({ ok: true, tocados: devueltos, efectivoHoy });
  }

  if (ids.length === 0) return res.status(400).json({ error: "No marcaste ningún movimiento." });
  if (ids.length > TOPE_LOTE) return res.status(400).json({ error: "Son demasiados de una sola vez." });

  if (accion === "borrar") {
    // Se devuelve una copia de lo borrado para poder deshacerlo.
    const borrados = [];
    const { efectivoHoy } = cashbox.conEfectoEnHoy(() =>
      ids.forEach((ref) => {
        const objetivo = movimientoPorRef(ref);
        if (!objetivo) return;
        const copia = { ...objetivo };
        if (!cashbox.removeMovimientoPorId(objetivo.id)) return;
        shortfalls.removePorMovimiento(objetivo.id);
        borrados.push(copia);
      })
    );
    return res.json({ ok: true, tocados: borrados.length, borrados, efectivoHoy });
  }

  if (accion === "editar") {
    const cambios = req.body?.cambios || {};
    let tocados = 0;
    const { efectivoHoy } = cashbox.conEfectoEnHoy(() =>
      ids.forEach((ref) => {
        const objetivo = movimientoPorRef(ref);
        if (!objetivo) return;
        if (!cashbox.editMovimientoPorId(objetivo.id, cambios)) return;
        shortfalls.editPorMovimiento(objetivo.id, cambios);
        tocados += 1;
      })
    );
    return res.json({ ok: true, tocados, efectivoHoy });
  }

  res.status(400).json({ error: "Acción desconocida." });
});

// Plata de otras personas en custodia (aparte de la caja). Cada cuenta
// arma su propia lista: antes era una sola persona fija ("Ana") escrita
// en el código, que todos los clientes veían.
app.get("/api/finance/custodias", (req, res) => {
  // Lo que ya estaba guardado como "Ana" pasa a la lista la primera vez.
  // Solo el historial: el saldo lo calcula custodias sumandolo.
  const ana = cashbox.getAna();
  custodias.migrarDesdeAna({
    guardado: ana.guardado || 0,
    gastado: ana.gastado || 0,
    movimientos: cashbox.getAnaMovimientos(),
  });
  res.json({ personas: custodias.getPersonas() });
});

app.post("/api/finance/custodias", (req, res) => {
  try {
    res.json({ ok: true, persona: custodias.addPersona(req.body?.nombre) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put("/api/finance/custodias/:clave", (req, res) => {
  if (!custodias.editPersona(req.params.clave, req.body?.nombre)) {
    return res.status(404).json({ error: "Persona no encontrada." });
  }
  res.json({ ok: true });
});

app.delete("/api/finance/custodias/:clave", (req, res) => {
  custodias.removePersona(req.params.clave);
  res.json({ ok: true });
});

app.get("/api/finance/custodias/:clave/movements", (req, res) => {
  res.json({ movimientos: custodias.getMovimientos(req.params.clave).map((m, index) => ({ ...m, index })) });
});

app.post("/api/finance/custodias/:clave/movements", (req, res) => {
  const monto = Number(req.body?.monto);
  if (!Number.isFinite(monto) || monto <= 0) return res.status(400).json({ error: "Monto inválido." });
  const tipo = req.body?.tipo === "gasto" ? "gasto" : "guardo";
  if (!custodias.registrar(req.params.clave, tipo, monto, req.body?.descripcion)) {
    return res.status(404).json({ error: "Persona no encontrada." });
  }
  res.json({ ok: true });
});

app.put("/api/finance/custodias/:clave/movements/:ref", (req, res) => {
  const ref = req.params.ref;
  const mov = refEsPosicion(ref)
    ? custodias.editMovimiento(req.params.clave, Number(ref), req.body || {})
    : custodias.editMovimientoPorId(req.params.clave, ref, req.body || {});
  if (!mov) return res.status(404).json({ error: "Movimiento no encontrado." });
  res.json({ ok: true, movimiento: mov });
});

app.delete("/api/finance/custodias/:clave/movements/:ref", (req, res) => {
  const ref = req.params.ref;
  const ok = refEsPosicion(ref)
    ? custodias.removeMovimiento(req.params.clave, Number(ref))
    : custodias.removeMovimientoPorId(req.params.clave, ref);
  if (!ok) return res.status(404).json({ error: "Movimiento no encontrado." });
  res.json({ ok: true });
});

// Pasar un movimiento de custodia a otra persona, sin borrarlo y volver a
// anotarlo.
app.post("/api/finance/custodias/:clave/movements/:ref/mover", (req, res) => {
  const destino = String(req.body?.destino || "");
  if (!destino) return res.status(400).json({ error: "Falta a quién se lo pasas." });
  if (destino === req.params.clave) {
    return res.status(400).json({ error: "Ya está en esa persona." });
  }
  const r = custodias.moverMovimiento(req.params.clave, req.params.ref, destino);
  if (!r) return res.status(404).json({ error: "No se pudo mover ese movimiento." });
  res.json({ ok: true, ...r });
});

// Consultas por WhatsApp del grupo GANANCIAS: frases que disparan cada
// respuesta y el texto de la respuesta misma, ambos editables.
app.get("/api/finance/query-intents", (req, res) => {
  res.json({ intents: queryIntents.getIntents() });
});

app.post("/api/finance/query-intents/:id/phrases", (req, res) => {
  try {
    const intent = queryIntents.addFrase(req.params.id, req.body?.frase);
    res.json({ ok: true, intent });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/finance/query-intents/:id/phrases", (req, res) => {
  const intent = queryIntents.removeFrase(req.params.id, req.body?.frase);
  if (!intent) return res.status(404).json({ error: "Consulta no encontrada." });
  res.json({ ok: true, intent });
});

app.put("/api/finance/query-intents/:id/response", (req, res) => {
  try {
    const intent = queryIntents.setRespuesta(req.params.id, req.body?.campo, req.body?.texto);
    res.json({ ok: true, intent });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Meta de producción diaria (por mes): mínimo diario base + días de
// producción aproximados, con redistribución automática del faltante o
// excedente entre los días que quedan.
app.get("/api/finance/production-goals", (req, res) => {
  res.json({ metas: productionGoals.getAllMetas(), hoy: productionGoals.getProgresoHoy() });
});

app.get("/api/finance/production-goals/:mes", (req, res) => {
  const progreso = productionGoals.getProgresoMes(req.params.mes);
  if (!progreso) return res.status(404).json({ error: "No hay meta configurada para ese mes." });
  res.json({ progreso });
});

app.put("/api/finance/production-goals/:mes", (req, res) => {
  try {
    const meta = productionGoals.setMeta(req.params.mes, req.body?.metaDiariaBase, req.body?.diasProduccion);
    res.json({ ok: true, meta });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/finance/production-goals/:mes", (req, res) => {
  const ok = productionGoals.removeMeta(req.params.mes);
  if (!ok) return res.status(404).json({ error: "No hay meta configurada para ese mes." });
  res.json({ ok: true });
});

// Gastos programados (almuerzos, gasolina, salida familiar, etc.): solo
// planificación/proyección, no tocan la caja real. "proyeccion" acepta
// ?desde=YYYY-MM-DD&hasta=YYYY-MM-DD; sin parámetros, devuelve lo que
// falta del mes en curso.
app.get("/api/finance/scheduled-expenses", (req, res) => {
  res.json({ gastos: scheduledExpenses.getAll() });
});

app.get("/api/finance/scheduled-expenses/proyeccion", (req, res) => {
  const { desde, hasta } = req.query;
  // Con los movimientos, la proyeccion descuenta lo ya gastado en cada
  // concepto en vez de pedir el planeado entero.
  const movimientos = cashbox.getMovimientos();
  if (desde && hasta) return res.json(scheduledExpenses.getProyeccion(desde, hasta, movimientos));
  res.json(scheduledExpenses.getProyeccionRestoDeMes(movimientos));
});

app.post("/api/finance/scheduled-expenses", (req, res) => {
  try {
    const gasto = scheduledExpenses.addGasto(req.body || {});
    res.json({ ok: true, gasto });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put("/api/finance/scheduled-expenses/:id", (req, res) => {
  try {
    const gasto = scheduledExpenses.editGasto(req.params.id, req.body || {});
    if (!gasto) return res.status(404).json({ error: "Gasto programado no encontrado." });
    res.json({ ok: true, gasto });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/finance/scheduled-expenses/:id/activo", (req, res) => {
  try {
    scheduledExpenses.setActivo(req.params.id, req.body?.activo);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/finance/scheduled-expenses/:id", (req, res) => {
  const ok = scheduledExpenses.removeGasto(req.params.id);
  if (!ok) return res.status(404).json({ error: "Gasto programado no encontrado." });
  res.json({ ok: true });
});

// Deudas por persona
app.get("/api/finance/debts", (req, res) => {
  res.json({ deudas: debts.getDeudas() });
});

app.post("/api/finance/debts", (req, res) => {
  const { persona, monto, descripcion } = req.body || {};
  const montoNum = Number(monto);
  if (!persona || !Number.isFinite(montoNum) || montoNum <= 0) {
    return res.status(400).json({ error: "Se requiere 'persona' y 'monto' válido." });
  }
  const resultado = debts.addDebt(persona, montoNum, descripcion);
  res.json({ ok: true, deuda: resultado });
});

app.post("/api/finance/debts/pay", (req, res) => {
  const { persona, monto, descripcion } = req.body || {};
  const montoNum = Number(monto);
  if (!persona || !Number.isFinite(montoNum) || montoNum <= 0) {
    return res.status(400).json({ error: "Se requiere 'persona' y 'monto' válido." });
  }
  const resultado = debts.payDebt(persona, montoNum, descripcion);
  res.json({ ok: true, deuda: resultado });
});

app.post("/api/finance/debts/:persona/clear", (req, res) => {
  debts.clearDebt(req.params.persona);
  res.json({ ok: true });
});

app.delete("/api/finance/debts/:persona", (req, res) => {
  debts.removePersona(req.params.persona);
  res.json({ ok: true });
});

app.get("/api/finance/debts/:persona/movements", (req, res) => {
  const movimientos = debts.getMovimientos(req.params.persona).map((m, index) => ({ ...m, index }));
  res.json({ movimientos });
});

app.put("/api/finance/debts/:persona/movements/:ref", (req, res) => {
  const ref = req.params.ref;
  const resultado = refEsPosicion(ref)
    ? debts.editMovimiento(req.params.persona, Number(ref), req.body || {})
    : debts.editMovimientoPorId(req.params.persona, ref, req.body || {});
  if (!resultado) return res.status(404).json({ error: "Movimiento no encontrado." });
  res.json({ ok: true, ...resultado });
});

app.delete("/api/finance/debts/:persona/movements/:ref", (req, res) => {
  const ref = req.params.ref;
  const ok = refEsPosicion(ref)
    ? debts.removeMovimiento(req.params.persona, Number(ref))
    : debts.removeMovimientoPorId(req.params.persona, ref);
  if (!ok) return res.status(404).json({ error: "Movimiento no encontrado." });
  res.json({ ok: true });
});

// Faltantes de caja
app.get("/api/finance/shortfalls", (req, res) => {
  res.json({ total: shortfalls.getTotal(), movimientos: shortfalls.getMovimientos().map((m, index) => ({ ...m, index })) });
});

app.post("/api/finance/shortfalls", (req, res) => {
  const montoNum = Number(req.body?.monto);
  if (!Number.isFinite(montoNum) || montoNum <= 0) {
    return res.status(400).json({ error: "Se requiere 'monto' válido." });
  }
  // Igual que "menos X falto" por WhatsApp: resta de la caja como un gasto
  // normal, además de quedar en el total de faltantes aparte. Los dos
  // quedan enlazados por el id del gasto, para poder corregirlos juntos.
  const movimientoId = cashbox.addGasto(montoNum, req.body?.descripcion);
  shortfalls.addFaltante(montoNum, req.body?.descripcion, movimientoId);
  res.json({ ok: true });
});

app.put("/api/finance/shortfalls/:ref", (req, res) => {
  const ref = req.params.ref;
  const mov = refEsPosicion(ref)
    ? shortfalls.editMovimiento(Number(ref), req.body || {})
    : shortfalls.editMovimientoPorId(ref, req.body || {});
  if (!mov) return res.status(404).json({ error: "Movimiento no encontrado." });
  // El gasto que este faltante dejó en la caja tiene que quedar igual, si no
  // el efectivo esperado seguiría calculado con el monto viejo.
  if (mov.movimientoId) cashbox.editMovimientoPorId(mov.movimientoId, req.body || {});
  res.json({ ok: true, movimiento: mov });
});

app.delete("/api/finance/shortfalls/:ref", (req, res) => {
  const ref = req.params.ref;
  const mov = refEsPosicion(ref)
    ? shortfalls.removeMovimiento(Number(ref))
    : shortfalls.removeMovimientoPorId(ref);
  if (!mov) return res.status(404).json({ error: "Movimiento no encontrado." });
  if (mov.movimientoId) cashbox.removeMovimientoPorId(mov.movimientoId);
  res.json({ ok: true, enlazado: !!mov.movimientoId });
});

// ---------- Locales que dan pedidos (ranking de repartos) ----------
// Cada ganancia es un reparto hecho para un local; acá se agrupan por
// local para ver cuál da más volumen, cuál paga mejor por reparto y cuál
// dejó de dar trabajo. ?mes=YYYY-MM acota el ranking (vacío = todo).
app.get("/api/finance/locales", (req, res) => {
  const mes = req.query.mes || "";
  const movimientos = cashbox.getMovimientos();
  // El costo de un reparto sale de los gastos marcados como del negocio,
  // repartidos entre todos los repartos del mismo período.
  const rentabilidad = budgetCategories.getRentabilidad(movimientos, mes);
  res.json({
    ranking: locales.getRanking(movimientos, mes, cashbox.getHoyLabel(), rentabilidad.costoPorReparto),
    costoPorReparto: rentabilidad.costoPorReparto,
    sinAsignar: locales.getSinAsignar(movimientos, mes),
    meses: Array.from(new Set(movimientos.map((m) => m.fecha.slice(0, 7)))).sort().reverse(),
  });
});

// Mapa de cuándo entran los repartos: por día de la semana y por hora.
// Sirve para decidir a qué hora y qué días conviene salir a trabajar.
app.get("/api/finance/actividad", (req, res) => {
  const mes = req.query.mes || "";
  const repartos = cashbox
    .getMovimientos()
    .filter((m) => m.tipo === "ganancia" && (!mes || m.fecha.slice(0, 7) === mes));

  // celdas[diaSemana][hora] = { total, pedidos }
  const celdas = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ total: 0, pedidos: 0 })));
  const diasDistintos = Array.from({ length: 7 }, () => new Set());

  repartos.forEach((m) => {
    const [y, mo, d] = m.fecha.split("-").map(Number);
    const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
    const hora = parseInt(String(m.hora).split(":")[0], 10);
    if (!Number.isFinite(hora)) return;
    celdas[dow][hora].total += m.monto;
    celdas[dow][hora].pedidos += 1;
    diasDistintos[dow].add(m.fecha);
  });

  // Promedio por día trabajado, para comparar días con distinta cantidad
  // de fechas registradas sin que el que más veces cayó gane siempre.
  const porDia = celdas.map((horas, dow) => {
    const total = horas.reduce((s, c) => s + c.total, 0);
    const pedidos = horas.reduce((s, c) => s + c.pedidos, 0);
    const veces = diasDistintos[dow].size;
    return { dow, total: +total.toFixed(2), pedidos, veces, promedio: veces ? +(total / veces).toFixed(2) : 0 };
  });

  const porHora = Array.from({ length: 24 }, (_, h) => {
    const total = celdas.reduce((s, dia) => s + dia[h].total, 0);
    const pedidos = celdas.reduce((s, dia) => s + dia[h].pedidos, 0);
    return { hora: h, total: +total.toFixed(2), pedidos };
  });

  res.json({ celdas, porDia, porHora, meses: Array.from(new Set(cashbox.getMovimientos().map((m) => m.fecha.slice(0, 7)))).sort().reverse() });
});

app.post("/api/finance/locales", (req, res) => {
  try {
    const local = locales.addLocal(req.body || {});
    res.json({ ok: true, local });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put("/api/finance/locales/:id", (req, res) => {
  const local = locales.editLocal(req.params.id, req.body || {});
  if (!local) return res.status(404).json({ error: "Local no encontrado." });
  res.json({ ok: true, local });
});

app.delete("/api/finance/locales/:id", (req, res) => {
  locales.removeLocal(req.params.id);
  res.json({ ok: true });
});

// Cuentas de referencia (Yape/Plin/Sip/Efectivo, editable)
// ---------- El conteo (ver conteos.js) ----------
app.get("/api/finance/conteos", (req, res) => {
  res.json(conteos.estado());
});
app.post("/api/finance/conteos", (req, res) => {
  try {
    const c = conteos.crearDesdePanel(req.body || {});
    res.json({ ok: true, conteo: c, texto: conteos.respuesta(c) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.put("/api/finance/conteos/:id", (req, res) => {
  try {
    const c = conteos.corregir(req.params.id, req.body || {});
    res.json({ ok: true, conteo: c, texto: conteos.respuesta(c) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/finance/conteos/:id/deshacer", (req, res) => {
  try {
    const r = conteos.deshacer(req.params.id);
    res.json({ ok: true, avisos: r.avisos });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/finance/conteos/:id/rehacer", (req, res) => {
  try {
    const c = conteos.rehacer(req.params.id);
    res.json({ ok: true, conteo: c, texto: conteos.respuesta(c) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.delete("/api/finance/conteos/:id", (req, res) => {
  try {
    res.json({ ok: conteos.borrar(req.params.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/finance/conteos/cuentas/:nombre", (req, res) => {
  try {
    res.json({ ok: true, config: conteos.setConfig(req.params.nombre, req.body || {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});
app.post("/api/finance/conteos/recordatorio", (req, res) => {
  res.json({ ok: true, recordatorio: conteos.setRecordatorio(req.body || {}) });
});

app.get("/api/finance/accounts", (req, res) => {
  res.json({ nombres: referenceAccounts.getNombres() });
});

app.post("/api/finance/accounts", (req, res) => {
  referenceAccounts.addNombre(req.body?.nombre);
  res.json({ ok: true, nombres: referenceAccounts.getNombres() });
});

app.delete("/api/finance/accounts/:nombre", (req, res) => {
  referenceAccounts.removeNombre(req.params.nombre);
  res.json({ ok: true, nombres: referenceAccounts.getNombres() });
});

app.get("/api/finance/accounts/entries", (req, res) => {
  const entradas = referenceAccounts.getEntradas().map((e, index) => ({ ...e, index }));
  res.json({ entradas });
});

app.post("/api/finance/accounts/entries", (req, res) => {
  const { cuenta, monto, descripcion, ultimo, fecha, hora } = req.body || {};
  const montoNum = Number(monto);
  if (!cuenta || !Number.isFinite(montoNum) || montoNum < 0) {
    return res.status(400).json({ error: "Se requiere 'cuenta' y 'monto' válido." });
  }
  // fecha y hora llegan al deshacer un borrado: vuelve con las suyas.
  const extra = {};
  if (ultimo !== undefined && ultimo !== null && Number.isFinite(Number(ultimo))) extra.ultimo = Number(ultimo);
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ""))) extra.fecha = String(fecha);
  if (/^\d{2}:\d{2}$/.test(String(hora || ""))) extra.hora = String(hora);
  referenceAccounts.addEntrada(String(cuenta), montoNum, descripcion, extra);
  res.json({ ok: true });
});

app.put("/api/finance/accounts/entries/:index", (req, res) => {
  const entrada = referenceAccounts.editEntrada(Number(req.params.index), req.body || {});
  if (!entrada) return res.status(404).json({ error: "Entrada no encontrada." });
  res.json({ ok: true, entrada });
});

app.delete("/api/finance/accounts/entries/:index", (req, res) => {
  referenceAccounts.removeEntrada(Number(req.params.index));
  res.json({ ok: true });
});

// Historial de cierres diarios (ganancias/gastos/efectivo esperado por
// día) más el día en curso, para los gráficos y la lista diaria de
// Finanzas.
// ---------- Historial de cambios ----------
// Quien toco que y cuando. Las lineas no se editan ni se borran: si se
// pudiera, dejaria de servir para lo unico que sirve, que es averiguar por
// que algo no cuadra. Lo que si se puede es DESHACER un cambio: eso hace el
// cambio contrario y queda anotado como una linea mas.
app.get("/api/finance/bitacora", (req, res) => {
  const limite = Math.min(Number(req.query.limite) || 200, 1000);
  res.json({
    entradas: bitacora
      .getEntradas({
        desde: req.query.desde || "",
        hasta: req.query.hasta || "",
        que: req.query.que || "",
        limite,
      })
      .map(deshacerBitacora.conEstado),
    total: bitacora.contar(),
  });
});

// Deshacer una linea (y lo que se hizo junto con ella).
app.post("/api/finance/bitacora/:id/deshacer", (req, res) => {
  try {
    const r = deshacerBitacora.deshacerGrupo(req.params.id);
    res.json({ ok: true, hechos: r.hechos, avisos: r.avisos });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// El "Deshacer el último cambio" de un registro (un movimiento, una deuda...).
app.post("/api/finance/bitacora/deshacer-ref", (req, res) => {
  const ref = String(req.body?.ref || "");
  if (!ref) return res.status(400).json({ error: "¿De qué?" });
  const ultima = bitacora.porRef(ref).find((e) => !e.deshecha && !e.interna && deshacerBitacora.puedeDeshacer(e).si);
  if (!ultima) return res.status(404).json({ error: "No hay cambios para deshacer en esto." });
  try {
    const r = deshacerBitacora.deshacerGrupo(ultima.id);
    res.json({ ok: true, hechos: r.hechos, avisos: r.avisos, resumen: ultima.resumen });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// El "Deshacer" del aviso "Guardado": las lineas que dejo ese pedido.
app.post("/api/finance/bitacora/deshacer", (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).slice(0, 600) : [];
  if (!ids.length) return res.status(400).json({ error: "Nada que deshacer." });
  try {
    const r = deshacerBitacora.deshacerEntradas(ids);
    res.json({ ok: true, hechos: r.hechos, avisos: r.avisos });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get("/api/finance/history", (req, res) => {
  // "meses" sale de TODOS los movimientos (no solo los cierres) para que un
  // gasto cargado a mano con fecha pasada también aparezca como mes
  // disponible en el selector de "Gasto por categoría", aunque ese día
  // nunca haya llegado a cerrar.
  const meses = Array.from(new Set(cashbox.getMovimientos().map((m) => m.fecha.slice(0, 7))))
    .sort()
    .reverse();
  res.json({ cierres: cashbox.getCierres(), hoy: { fecha: cashbox.getHoyLabel(), ...cashbox.getToday() }, meses });
});

// Corrige un día ya cerrado (ganancias/gastos/caja inicial); recalcula su
// total/esperado y lleva la diferencia hasta hoy (salvo un conteo de caja).
app.put("/api/finance/cierres/:fecha", (req, res) => {
  const { resultado: cierre, efectivoHoy } = cashbox.conEfectoEnHoy(() =>
    cashbox.editCierre(req.params.fecha, req.body || {})
  );
  if (!cierre) return res.status(404).json({ error: "Día no encontrado." });
  res.json({ ok: true, cierre, efectivoHoy });
});

// Metas de ganancia (diaria/semanal/mensual) y plan de ahorro.
app.get("/api/finance/goals", (req, res) => {
  res.json({ goals: financeGoals.getGoals() });
});

// De donde viene cada ganancia (delivery, otro trabajo, una venta). Es
// distinto del local: el local dice que restaurante dio el pedido.
app.get("/api/finance/fuentes", (req, res) => {
  const movimientos = cashbox.getMovimientos();
  const hoy = businessDay.businessDayLabel();
  const mes = hoy.slice(0, 7);
  res.json({
    fuentes: fuentesIngreso.getAll(),
    mes: fuentesIngreso.getResumen(movimientos, mes + "-01", hoy),
    historico: fuentesIngreso.getResumen(movimientos),
  });
});

app.post("/api/finance/fuentes", (req, res) => {
  try {
    res.json({ ok: true, fuente: fuentesIngreso.addFuente(req.body || {}) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put("/api/finance/fuentes/:id", (req, res) => {
  const f = fuentesIngreso.editFuente(req.params.id, req.body || {});
  if (!f) return res.status(404).json({ error: "No existe esa fuente." });
  res.json({ ok: true, fuente: f });
});

app.delete("/api/finance/fuentes/:id", (req, res) => {
  try {
    if (!fuentesIngreso.removeFuente(req.params.id)) {
      return res.status(404).json({ error: "No existe esa fuente." });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// La foto de la boleta que se mando junto con el gasto. Se sirve desde el
// disco del usuario en sesion: nunca se arma la ruta con algo que venga
// del pedido sin filtrar, para que nadie pueda pedir un archivo de afuera
// de su carpeta.
app.get("/api/recibos/:id", (req, res) => {
  const id = String(req.params.id || "");
  if (!/^mov_[0-9]+_[0-9]+$/.test(id)) return res.status(400).json({ error: "Id inválido." });
  const ruta = path.join(userDataPath(contexto.usuarioActual(), "recibos"), id + ".jpg");
  if (!fsSync.existsSync(ruta)) return res.status(404).json({ error: "No hay foto para ese movimiento." });
  res.sendFile(ruta);
});

// Cuanto genera por cada sol de gasolina: esta semana, este mes y el mes
// pasado, para que se note si el rendimiento bajo.
app.get("/api/finance/combustible", (req, res) => {
  const movimientos = cashbox.getMovimientos();
  const hoy = businessDay.businessDayLabel();

  // Semana de lunes a domingo.
  const dow = businessDay.ymdToUtc(hoy).getUTCDay();
  const lunes = businessDay.addDays(hoy, -(dow === 0 ? 6 : dow - 1));

  const [y, mo] = hoy.split("-").map(Number);
  const anteriorAnio = mo === 1 ? y - 1 : y;
  const anteriorMes = mo === 1 ? 12 : mo - 1;
  const mesAnt = anteriorAnio + "-" + String(anteriorMes).padStart(2, "0");
  const finMesAnt = mesAnt + "-" + String(businessDay.diasEnMes(anteriorAnio, anteriorMes)).padStart(2, "0");

  res.json({
    palabras: combustible.getPalabras(),
    semana: combustible.getRendimiento(movimientos, lunes, hoy),
    mes: combustible.getRendimiento(movimientos, hoy.slice(0, 7) + "-01", hoy),
    mesAnterior: combustible.getRendimiento(movimientos, mesAnt + "-01", finMesAnt),
  });
});

app.post("/api/finance/combustible/palabras", (req, res) => {
  try {
    res.json({ palabras: combustible.addPalabra(req.body && req.body.palabra) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/finance/combustible/palabras/:palabra", (req, res) => {
  res.json({ palabras: combustible.removePalabra(req.params.palabra) });
});

// Dias que NO trabaja. La meta diaria se reparte solo entre los que si.
app.get("/api/finance/dias-libres", (req, res) => {
  res.json(diasLibres.getConfig());
});

app.post("/api/finance/dias-libres/semanales", (req, res) => {
  res.json(diasLibres.setSemanales(req.body && req.body.dias));
});

app.post("/api/finance/dias-libres/fechas", (req, res) => {
  try {
    res.json(diasLibres.addFecha(req.body && req.body.fecha));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/finance/dias-libres/fechas/:fecha", (req, res) => {
  res.json(diasLibres.removeFecha(req.params.fecha));
});

// El plan de ahorro: cuanto y hasta cuando. Lo unico que se escribe a
// mano; el resto de las metas sale de aca calculado.
// Tu mínimo por día (ej. S/ 100): con él se calcula cómo cerrarías el mes
// haciendo al menos eso cada día. Un solo número para todos los meses.
app.post("/api/finance/minimo", (req, res) => {
  try {
    const minimo = financeGoals.setMinimoDiario(req.body?.monto);
    res.json({ ok: true, minimo, goals: financeGoals.getGoals() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/finance/ahorro", (req, res) => {
  try {
    const plan = financeGoals.setAhorro(req.body || {});
    res.json({ ok: true, plan, goals: financeGoals.getGoals() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Progreso de cada meta contra lo ya ganado, cuánto falta, cuánto ahorrar
// por día para llegar a la meta de ahorro, proyección de cierre de mes y
// comparación contra el mes anterior.
app.get("/api/finance/goals/progress", (req, res) => {
  // ?hasta=YYYY-MM-DD opcional: para preguntar "cuanto necesito por dia
  // si quiero llegar hasta la quincena" o hasta un dia del mes que viene.
  const goals = financeGoals.getGoals(req.query.hasta);
  const hoy = cashbox.getToday();
  const semana = cashbox.getWeekSoFar();
  const mes = cashbox.getMonthSoFar();
  const mesAnterior = cashbox.getPreviousMonthTotals();
  const { diaActual, diasEnMes } = cashbox.getDiasDelMes();

  // El progreso del plan de ahorro ya viene resuelto en goals.ahorro.
  // Esto es el neto del mes, que se usa solo para la proyeccion.
  const ahorroActual = mes.ganancias - mes.gastos;
  const promedioDiario = diaActual > 0 ? ahorroActual / diaActual : 0;
  const proyeccionFinDeMes = ahorroActual + promedioDiario * (diasEnMes - diaActual);

  // Las metas ya vienen calculadas dentro de getGoals(). Se reenvia el
  // desglose completo para que el panel muestre de donde sale el numero,
  // y para que panel y bot no puedan decir cifras distintas.
  const metas = goals.automaticas;

  res.json({
    goals,
    automaticas: metas,
    diaria: { meta: goals.diaria, actual: hoy.ganancias, falta: Math.max(goals.diaria - hoy.ganancias, 0) },
    semanal: { meta: goals.semanal, actual: semana.ganancias, falta: Math.max(goals.semanal - semana.ganancias, 0) },
    mensual: { meta: goals.mensual, actual: mes.ganancias, falta: Math.max(goals.mensual - mes.ganancias, 0) },
    ahorro: goals.ahorro,
    proyeccion: { finDeMes: proyeccionFinDeMes },
    mesAnterior,
    // Lo atrasado va primero: es lo que ya se tendría que haber pagado.
    compromisos: {
      total: Math.round((metas.detalle.pendientes.total + metas.detalle.atrasados.total) * 100) / 100,
      detalle: [
        ...metas.detalle.atrasados.items.map((p) => ({ ...p, subtotal: p.monto, atrasado: true })),
        ...metas.detalle.pendientes.items.map((p) => ({ ...p, subtotal: p.monto })),
      ],
      necesidadTotal: metas.necesito,
      necesidadFaltante: metas.falta,
      metaDiariaReal: metas.diaria,
    },
  });
});

// Cuanto ahorro entre dos fechas cualesquiera ("del 1 al 15, cuanto
// junte"). Ahorro = lo neto: ganancias menos gastos de esos dias.
function esFechaLabel(v) {
  if (typeof v !== "string" || v.length !== 10) return false;
  const p = v.split("-");
  if (p.length !== 3 || p[0].length !== 4 || p[1].length !== 2 || p[2].length !== 2) return false;
  return p.every((x) => x !== "" && Number.isFinite(Number(x)));
}

app.get("/api/finance/ahorro-rango", (req, res) => {
  let desde = req.query.desde;
  let hasta = req.query.hasta;
  if (!esFechaLabel(desde) || !esFechaLabel(hasta)) {
    return res.status(400).json({ error: "Manda desde y hasta con formato AAAA-MM-DD." });
  }
  // Si las pone al reves, se acomodan solas en vez de devolver cero.
  if (desde > hasta) {
    const t = desde;
    desde = hasta;
    hasta = t;
  }
  res.json(cashbox.getRangoTotals(desde, hasta));
});

// Presupuesto: límites mensuales por categoría y metas de deudas (Junta,
// Caja Cuzco, Universidad), calculados a partir del registro de gastos.
app.get("/api/budget/categories", (req, res) => {
  // ?mes=YYYY-MM opcional: para ver el gasto por categoría de un mes
  // anterior en los gráficos, en vez de siempre el mes en curso.
  const mes = req.query.mes || cashbox.getMesActualLabel();
  const movimientos = cashbox.getMovimientos();
  res.json({
    categorias: budgetCategories.getResumen(movimientos, mes),
    rentabilidad: budgetCategories.getRentabilidad(movimientos, mes),
  });
});

// Lista los gastos de una categoría (incluye "otros"), para poder verlos
// y reasignarlos a otra categoría desde el panel.
app.get("/api/budget/categories/:id/movements", (req, res) => {
  const mesActual = cashbox.getMesActualLabel();
  const movimientos = budgetCategories.getMovimientosCategoria(cashbox.getMovimientos(), req.params.id, mesActual);
  res.json({ movimientos });
});

app.post("/api/budget/categories/:id/limit", (req, res) => {
  try {
    budgetCategories.setLimit(req.params.id, req.body.limite);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/budget/categories/:id/meta", (req, res) => {
  try {
    budgetCategories.setMeta(req.params.id, req.body.meta, req.body.saldoInicial);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Agregar, editar (nombre/palabras clave) o eliminar una categoría entera.
app.post("/api/budget/categories", (req, res) => {
  try {
    const categoria = budgetCategories.addCategoria(req.body || {});
    res.json({ ok: true, categoria });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put("/api/budget/categories/:id", (req, res) => {
  const categoria = budgetCategories.editCategoria(req.params.id, req.body || {});
  if (!categoria) return res.status(404).json({ error: "Categoría no encontrada." });
  res.json({ ok: true, categoria });
});

app.delete("/api/budget/categories/:id", (req, res) => {
  const ok = budgetCategories.removeCategoria(req.params.id);
  if (!ok) return res.status(404).json({ error: "Categoría no encontrada o no se puede eliminar." });
  res.json({ ok: true });
});

// Recordatorios de pagos (Junta, ARCE, Movistar, Cuzco, Luz, Terreno,
// Universidad y los que agregue el usuario). "pendientes" es lo que va con
// globo rojo en el menú; "all" es la lista completa editable.
app.get("/api/reminders", (req, res) => {
  res.json({ reminders: reminders.getAll(), pendientes: reminders.getPendientes() });
});

app.post("/api/reminders", (req, res) => {
  try {
    const id = reminders.addReminder(req.body || {});
    res.json({ ok: true, id });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put("/api/reminders/:id", (req, res) => {
  try {
    const r = reminders.editReminder(req.params.id, req.body || {});
    if (!r) return res.status(404).json({ error: "Recordatorio no encontrado." });
    res.json({ ok: true, reminder: r });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

function formatSoles(n) {
  return "S/ " + Number(n).toLocaleString("es-PE", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

// ¿Este pago ya está anotado en la caja? Antes el servidor lo decidía solo y
// se equivocaba con nombres parecidos (tomó "banco mibanco Patrick" como el
// pago de MI BANCO). Ahora, si encuentra gastos que podrían ser, no hace
// nada y devuelve { preguntar, candidatos } para que el panel le pregunte
// al dueño. La respuesta vuelve como decision:
//   "ya_estaba" + movimientoId: es ese gasto, no se registra otro;
//   "registrar": ninguno es, se registra aparte.
// Devuelve { gastoExistente } (null = hay que registrarlo) o { respuesta }
// para mandar tal cual.
function decidirGastoDelPago(req, montoPagado) {
  const decision = req.body?.decision;
  if (decision === "ya_estaba") {
    const elegido = cashbox
      .getMovimientos()
      .find((m) => m.tipo === "gasto" && String(m.id) === String(req.body?.movimientoId));
    if (!elegido) {
      return { respuesta: { status: 400, body: { error: 'Ese gasto ya no está en tu caja. Vuelve a tocar "Ya pagué".' } } };
    }
    return { gastoExistente: elegido };
  }
  if (decision === "registrar") return { gastoExistente: null };

  const candidatos = reminders.buscarGastosDelPago(req.params.id, cashbox.getMovimientos(), montoPagado);
  if (!candidatos.length) return { gastoExistente: null };
  return {
    respuesta: {
      status: 200,
      body: {
        ok: false,
        preguntar: true,
        candidatos: candidatos.slice(0, 3).map((m) => ({
          id: m.id,
          descripcion: m.descripcion || "",
          monto: m.monto,
          fecha: m.fecha,
          hora: m.hora || null,
        })),
      },
    },
  };
}

// "banco mibanco Patrick", S/ 574 del 27/10
function describirGasto(m) {
  const f = String(m.fecha || "");
  return `${m.descripcion ? `"${m.descripcion}", ` : ""}${formatSoles(m.monto)}${f ? ` del ${f.slice(8, 10)}/${f.slice(5, 7)}` : ""}`;
}

// Marcar un pago como pagado desde el panel. Antes esto solo apagaba el
// aviso y el gasto había que escribirlo aparte en el grupo GANANCIAS, así
// que era fácil marcarlo y olvidarse de registrarlo (la caja quedaba sin
// ese gasto). Ahora se revisa si ya está registrado en el ciclo: si falta,
// se registra solo; si puede que ya esté, se pregunta. En ambos casos se
// avisa al grupo para que quede a la vista y no se escriba dos veces.
app.post("/api/reminders/:id/pagado", (req, res) => {
  try {
    const recordatorio = reminders.getById(req.params.id);
    if (!recordatorio) return res.status(404).json({ error: "Recordatorio inexistente." });

    const montoNum = Number(req.body?.monto);
    const monto = Number.isFinite(montoNum) && montoNum > 0 ? montoNum : reminders.deudaDe(recordatorio);
    // "abono": pagó una parte, la cuota sigue pendiente por lo que falta.
    // "terminar": con este pago terminó de pagarlo (ya no avisa).
    const abono = req.body?.abono === true;
    const terminar = req.body?.terminar === true;

    const { gastoExistente, respuesta } = decidirGastoDelPago(req, monto);
    if (respuesta) return res.status(respuesta.status).json(respuesta.body);
    const registrado = !gastoExistente;
    const gastoId = registrado ? cashbox.addGasto(monto, recordatorio.label) : gastoExistente.id;

    const info = {
      monto,
      registrado,
      gastoExistente: gastoExistente ? gastoExistente.descripcion || "" : null,
      gastoId,
      origen: "panel",
    };
    let detalle = "";
    let hecho;
    if (abono) {
      hecho = reminders.registrarAbono(req.params.id, monto, info);
      detalle = hecho.completo
        ? `Con este abono completaste la cuota del ${listaFechas([hecho.vence])}.`
        : `Fue un abono: falta ${formatSoles(hecho.falta)} para completar la cuota del ${listaFechas([hecho.vence])}.`;
    } else {
      hecho = reminders.marcarPagado(req.params.id, info);
    }
    let terminado = Boolean(hecho.prestamoSaldado);
    if (terminar && !terminado) {
      reminders.terminarPendiente(req.params.id);
      terminado = true;
    }
    if (terminado) detalle += (detalle ? "\n" : "") + `🎉 Terminaste de pagar "${recordatorio.label}": ya no te aviso ni cuenta en tu meta.`;

    const que = abono ? `un abono a "${recordatorio.label}"` : `"${recordatorio.label}" como pagado`;
    const aviso =
      (registrado
        ? `✅ Marcaste ${que} desde el panel.\n📉 Registré el gasto por ${formatSoles(monto)}.\nNo hace falta que lo escribas acá.`
        : `✅ Marcaste ${que} desde el panel.\nMe confirmaste que ya estaba anotado (${describirGasto(gastoExistente)}), así que no registré nada para no duplicarlo.`) +
      (detalle ? "\n" + detalle : "");
    avisarAlGrupo(req.userId, aviso).catch((err) => console.error("No se pudo avisar al grupo:", err.message));

    res.json({ ok: true, registrado, gastoExistente, abono: abono ? { falta: hecho.falta, completo: hecho.completo } : null, terminado });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Pagar por adelantado una o varias cuotas (la Junta de los próximos 3
// martes, o un pago único antes de su fecha). Igual que "Ya pagué": registra
// el gasto UNA vez por el total, salvo que ya esté escrito en la caja.
function listaFechas(fechas) {
  const f = fechas.map((x) => x.slice(8, 10) + "/" + x.slice(5, 7));
  return f.length > 1 ? f.slice(0, -1).join(", ") + " y " + f[f.length - 1] : f[0] || "";
}

app.post("/api/reminders/:id/adelantar", (req, res) => {
  try {
    const recordatorio = reminders.getById(req.params.id);
    if (!recordatorio) return res.status(404).json({ error: "Recordatorio inexistente." });

    const cuotas = Math.max(1, Math.min(Math.floor(Number(req.body?.cuotas) || 1), reminders.MAX_CUOTAS_ADELANTO));
    const ciclos = reminders.ciclosPorPagar(recordatorio, cashbox.getHoyLabel(), cuotas);
    if (!ciclos.length) return res.status(400).json({ error: "Este pago no tiene cuotas por pagar." });

    const montoNum = Number(req.body?.monto);
    const monto = Number.isFinite(montoNum) && montoNum > 0 ? montoNum : recordatorio.monto * ciclos.length;

    const { gastoExistente, respuesta } = decidirGastoDelPago(req, monto);
    if (respuesta) return res.status(respuesta.status).json(respuesta.body);
    const registrado = !gastoExistente;
    const gastoId = registrado
      ? cashbox.addGasto(monto, recordatorio.label + (ciclos.length > 1 ? ` (${ciclos.length} cuotas)` : ""))
      : gastoExistente.id;

    const r = reminders.adelantarPagos(req.params.id, ciclos.length, {
      monto,
      registrado,
      gastoExistente: gastoExistente ? gastoExistente.descripcion || "" : null,
      gastoId,
      origen: "panel",
    });

    const cuantas = r.ciclos.length === 1 ? `la cuota del ${listaFechas(r.ciclos)}` : `${r.ciclos.length} cuotas (${listaFechas(r.ciclos)})`;
    const aviso =
      `✅ Pagaste por adelantado ${cuantas} de "${recordatorio.label}".\n` +
      (registrado
        ? `📉 Registré el gasto por ${formatSoles(monto)}. No hace falta que lo escribas acá.`
        : `Me confirmaste que ya estaba anotado (${describirGasto(gastoExistente)}), así que no registré nada para no duplicarlo.`) +
      (r.siguiente ? `\nNo te vuelvo a avisar hasta el ${listaFechas([r.siguiente])}.` : "");
    avisarAlGrupo(req.userId, aviso).catch((err) => console.error("No se pudo avisar al grupo:", err.message));

    res.json({ ok: true, registrado, gastoExistente, ciclos: r.ciclos, total: r.total, siguiente: r.siguiente });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Historial de pagos marcados, con si su gasto se registró en la caja o ya
// estaba escrito. Con ?id=xxx devuelve solo el de ese pago.
app.get("/api/reminders/historial", (req, res) => {
  res.json({ historial: reminders.getHistorialPagos(req.query.id) });
});

// Deshace el último "Ya pagué" (con todas sus cuotas, si fue adelantado). Solo
// reabre el aviso; el gasto que haya quedado en la caja se corrige aparte
// desde Movimientos.
// Deshacer CUALQUIER pago de "Pagos que marcaste" (ver reminders.deshacerPago):
// primero se pide qué pasaría, para preguntar; después se deshace. Si el
// gasto lo había anotado MORA ("Ya pagué") y se pide, también se borra de
// la caja; lo que escribiste tú (en el grupo, o que ya estaba) no se toca.
app.get("/api/reminders/pagos/:lote", (req, res) => {
  const previa = reminders.previaDeshacer(req.params.lote);
  if (!previa) return res.status(404).json({ error: "Ese pago ya no está en el historial." });
  res.json(previa);
});

app.post("/api/reminders/pagos/:lote/deshacer", (req, res) => {
  try {
    const hecho = reminders.deshacerPago(req.params.lote);
    const gastosBorrados = [];
    const gastosNoEncontrados = [];
    if (req.body?.borrarGasto) {
      const vistos = new Set();
      for (const d of hecho.deshechos) {
        if (!d.gastoDeMora || vistos.has(d.gastoId)) continue;
        vistos.add(d.gastoId);
        if (cashbox.removeMovimientoPorId(d.gastoId)) gastosBorrados.push(d.monto);
        else gastosNoEncontrados.push(d.monto);
      }
    }
    res.json({ ok: true, ...hecho, gastosBorrados, gastosNoEncontrados });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/reminders/:id/desmarcar", (req, res) => {
  try {
    reminders.desmarcarPagado(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/reminders/:id/activo", (req, res) => {
  try {
    reminders.setActivo(req.params.id, req.body.activo);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/reminders/:id", (req, res) => {
  reminders.removeReminder(req.params.id);
  res.json({ ok: true });
});

// Tareas sueltas sin monto (distintas de los pagos de arriba): avisan cada
// 30 minutos mientras no se marquen como hechas.
app.get("/api/tasks", (req, res) => {
  res.json({ tasks: tasks.getAll() });
});

app.post("/api/tasks", (req, res) => {
  try {
    const task = tasks.addTask(req.body?.texto);
    res.json({ ok: true, task });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put("/api/tasks/:id", (req, res) => {
  const task = tasks.editTask(req.params.id, req.body?.texto);
  if (!task) return res.status(404).json({ error: "Tarea no encontrada." });
  res.json({ ok: true, task });
});

app.post("/api/tasks/:id/confirmar", (req, res) => {
  const task = tasks.setConfirmado(req.params.id, true);
  if (!task) return res.status(404).json({ error: "Tarea no encontrada." });
  res.json({ ok: true });
});

app.post("/api/tasks/:id/reabrir", (req, res) => {
  const task = tasks.setConfirmado(req.params.id, false);
  if (!task) return res.status(404).json({ error: "Tarea no encontrada." });
  res.json({ ok: true });
});

app.delete("/api/tasks/:id", (req, res) => {
  tasks.removeTask(req.params.id);
  res.json({ ok: true });
});

app.get("/api/cashbox/export", async (req, res) => {
  try {
    const wb = new ExcelJS.Workbook();
    const FORMATO_SOLES = '"S/ "#,##0.00';
    const tipoLabel = { ganancia: "Ganancia", gasto: "Gasto", caja: "Conteo de caja" };

    const pintarEncabezado = (ws) => {
      const fila = ws.getRow(1);
      fila.font = { bold: true, color: { argb: "FFFFFFFF" } };
      fila.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF22C55E" } };
    };

    const ws = wb.addWorksheet("Movimientos");
    ws.columns = [
      { header: "Fecha", key: "fecha", width: 12 },
      { header: "Hora", key: "hora", width: 8 },
      { header: "Tipo", key: "tipo", width: 16 },
      { header: "Monto", key: "monto", width: 13, style: { numFmt: FORMATO_SOLES } },
      { header: "Descripción", key: "descripcion", width: 34 },
    ];
    cashbox.getMovimientos().forEach((m) => {
      const fila = ws.addRow({
        fecha: m.fecha,
        hora: m.hora,
        tipo: tipoLabel[m.tipo] || m.tipo,
        monto: Number(m.monto || 0),
        descripcion: m.descripcion || "",
      });
      if (m.tipo === "gasto") fila.getCell("monto").font = { color: { argb: "FFDC2626" } };
      if (m.tipo === "ganancia") fila.getCell("monto").font = { color: { argb: "FF16A34A" } };
    });
    pintarEncabezado(ws);

    const ws2 = wb.addWorksheet("Resumen por día");
    ws2.columns = [
      { header: "Fecha", key: "fecha", width: 15 },
      { header: "Ganancias", key: "ganancias", width: 13, style: { numFmt: FORMATO_SOLES } },
      { header: "Gastos", key: "gastos", width: 13, style: { numFmt: FORMATO_SOLES } },
      { header: "Líquido", key: "total", width: 13, style: { numFmt: FORMATO_SOLES } },
      { header: "Caja", key: "caja", width: 13, style: { numFmt: FORMATO_SOLES } },
      { header: "Efectivo esperado", key: "esperado", width: 18, style: { numFmt: FORMATO_SOLES } },
    ];
    cashbox.getCierres().forEach((c) => {
      ws2.addRow({
        fecha: c.fecha,
        ganancias: Number(c.ganancias || 0),
        gastos: Number(c.gastos || 0),
        total: Number(c.total || 0),
        caja: Number(c.caja || 0),
        esperado: Number(c.esperado || 0),
      });
    });
    const hoy = cashbox.getToday();
    const filaHoy = ws2.addRow({
      fecha: "HOY (en curso)",
      ganancias: hoy.ganancias,
      gastos: hoy.gastos,
      total: hoy.total,
      caja: hoy.caja,
      esperado: hoy.esperado,
    });
    filaHoy.font = { bold: true };
    pintarEncabezado(ws2);

    // Colorea según % usado/completado: verde tranquilo, ámbar cuidado,
    // rojo si ya se pasó o está por pasarse del límite/meta.
    const colorPorcentaje = (p) => {
      if (p === null || p === undefined) return "FF64748B";
      if (p >= 0.9) return "FFDC2626";
      if (p >= 0.6) return "FFD97706";
      return "FF16A34A";
    };

    const mesActual = cashbox.getMesActualLabel();
    const resumenCategorias = budgetCategories.getResumen(cashbox.getMovimientos(), mesActual);

    const ws3 = wb.addWorksheet("Gastos por categoría");
    ws3.columns = [
      { header: "Categoría", key: "categoria", width: 24 },
      { header: "Gastado este mes", key: "gastado", width: 18, style: { numFmt: FORMATO_SOLES } },
      { header: "Límite", key: "limite", width: 13, style: { numFmt: FORMATO_SOLES } },
      { header: "Disponible", key: "disponible", width: 14, style: { numFmt: FORMATO_SOLES } },
      { header: "% usado", key: "porcentaje", width: 11, style: { numFmt: "0%" } },
    ];
    resumenCategorias
      .filter((c) => c.tipo === "limite")
      .forEach((c) => {
        const fila = ws3.addRow({
          categoria: c.label,
          gastado: c.gastado,
          limite: c.limite === null ? "Sin límite" : c.limite,
          disponible: c.disponible === null ? "—" : c.disponible,
          porcentaje: c.porcentaje === null ? null : c.porcentaje,
        });
        fila.getCell("porcentaje").font = { bold: true, color: { argb: colorPorcentaje(c.porcentaje) } };
      });
    pintarEncabezado(ws3);

    const ws4 = wb.addWorksheet("Deudas y Metas");
    ws4.columns = [
      { header: "Categoría", key: "categoria", width: 20 },
      { header: "Meta total", key: "meta", width: 14, style: { numFmt: FORMATO_SOLES } },
      { header: "Ya pagado", key: "pagado", width: 14, style: { numFmt: FORMATO_SOLES } },
      { header: "Restante", key: "restante", width: 14, style: { numFmt: FORMATO_SOLES } },
      { header: "% completado", key: "porcentaje", width: 14, style: { numFmt: "0%" } },
    ];
    resumenCategorias
      .filter((c) => c.tipo === "meta")
      .forEach((c) => {
        const fila = ws4.addRow({
          categoria: c.label,
          meta: c.meta,
          pagado: c.pagado,
          restante: c.restante,
          porcentaje: c.porcentaje,
        });
        // Para deudas, más completado = mejor, así que el verde es al revés.
        const colorMeta = c.porcentaje >= 0.9 ? "FF16A34A" : c.porcentaje >= 0.5 ? "FFD97706" : "FFDC2626";
        fila.getCell("porcentaje").font = { bold: true, color: { argb: colorMeta } };
      });
    pintarEncabezado(ws4);

    // Pagos programados: la lista de recordatorios con su próxima fecha y si
    // está pendiente ahora mismo.
    const cuandoLabel = {
      semanal: (r) => "Cada " + ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"][r.dia],
      mensual_dia: (r) => "Día " + r.dia + " de cada mes",
      mensual_finmes: () => "Fin de cada mes",
      unica: (r) => "Una vez (" + (r.fecha || "") + ")",
    };
    const ws5 = wb.addWorksheet("Pagos programados");
    ws5.columns = [
      { header: "Pago", key: "pago", width: 22 },
      { header: "Monto", key: "monto", width: 13, style: { numFmt: FORMATO_SOLES } },
      { header: "Cuándo", key: "cuando", width: 24 },
      { header: "Próxima fecha", key: "proxima", width: 15 },
      { header: "Estado", key: "estado", width: 14 },
    ];
    reminders.getAll().forEach((r) => {
      const fila = ws5.addRow({
        pago: r.label,
        monto: Number(r.monto || 0),
        cuando: (cuandoLabel[r.tipo] || (() => r.tipo))(r),
        proxima: r.proxima || "",
        estado: !r.activo ? "Desactivado" : r.pendiente ? "PENDIENTE" : "Al día",
      });
      if (r.activo && r.pendiente) fila.getCell("estado").font = { bold: true, color: { argb: "FFDC2626" } };
      else if (!r.activo) fila.getCell("estado").font = { color: { argb: "FF94A3B8" } };
      else fila.getCell("estado").font = { color: { argb: "FF16A34A" } };
    });
    pintarEncabezado(ws5);

    // Ahorros de Ana: aparte de la caja. Sus totales y el detalle de cada
    // movimiento (lo que dejó para guardar vs lo que se le devolvió).
    const ana = cashbox.getAna();
    const ws6 = wb.addWorksheet("Ana - Ahorros");
    ws6.columns = [
      { header: "Fecha", key: "fecha", width: 12 },
      { header: "Hora", key: "hora", width: 8 },
      { header: "Tipo", key: "tipo", width: 16 },
      { header: "Monto", key: "monto", width: 13, style: { numFmt: FORMATO_SOLES } },
      { header: "Detalle", key: "descripcion", width: 34 },
    ];
    const anaTipoLabel = { guardo: "Ana guardó", gasto: "Ana gastó / le di" };
    cashbox.getAnaMovimientos().forEach((m) => {
      const fila = ws6.addRow({
        fecha: m.fecha,
        hora: m.hora,
        tipo: anaTipoLabel[m.tipo] || m.tipo,
        monto: Number(m.monto || 0),
        descripcion: m.descripcion || "",
      });
      fila.getCell("monto").font = { color: { argb: m.tipo === "gasto" ? "FFDC2626" : "FF16A34A" } };
    });
    ws6.addRow({});
    const filaGuardado = ws6.addRow({ tipo: "TOTAL guardado", monto: ana.guardado });
    const filaGastado = ws6.addRow({ tipo: "TOTAL devuelto/gastado", monto: ana.gastado });
    const filaSaldo = ws6.addRow({ tipo: "SALDO en mi poder", monto: ana.saldo });
    [filaGuardado, filaGastado, filaSaldo].forEach((f) => (f.font = { bold: true }));
    pintarEncabezado(ws6);

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="caja-chica.xlsx"');
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error("No se pudo generar el Excel de caja chica:", err.message);
    res.status(500).json({ error: "No se pudo generar el Excel" });
  }
});

// Notificaciones push: el celular pide la clave pública para suscribirse,
// y manda la suscripción para que el servidor le pueda avisar cuando el
// bot responda un mensaje (ver bot.js).
app.get("/api/push/vapid-public-key", (req, res) => {
  res.json({ publicKey: pushSubscriptions.getPublicKey() });
});

app.post("/api/push/subscribe", (req, res) => {
  pushSubscriptions.addSubscription(req.body.subscription);
  res.json({ ok: true });
});

app.post("/api/push/unsubscribe", (req, res) => {
  pushSubscriptions.removeSubscription(req.body.endpoint);
  res.json({ ok: true });
});


// ---------- Documentos para imprimir ----------
// La pantalla donde se toma la foto, se revisa lo detectado y se arma el
// documento. Va detrás de la sesión como todo lo demás.
// Los módulos que el navegador necesita para armar la impresión por su
// cuenta. Son los MISMOS archivos que usa el servidor: una sola copia del
// cálculo del dinero y del render, imposible que se desincronicen.
["documento.js", "termica.js", "impresoras.js", "bluetooth.js"].forEach((archivo) => {
  app.get("/documentos/" + archivo, (req, res) => {
    res.type("application/javascript").sendFile(path.join(__dirname, archivo));
  });
});

app.get(["/documentos", "/documentos.html"], (req, res) => {
  res.sendFile(path.join(__dirname, "boletas.html"));
});

// Leer una foto. Los dos modos son cosas distintas: "pedido" saca los
// productos de lo que te pidieron para armar TU documento; "gasto" lee el
// comprobante que te dieron al comprar, y eso queda como registro.
app.post("/api/documentos/leer", async (req, res) => {
  if (!foto.disponible()) {
    return res.status(503).json({
      error: "Falta la llave ANTHROPIC_API_KEY. Por ahora se carga a mano.",
    });
  }
  try {
    const { modo, base64, mediaType } = req.body || {};
    const leer = modo === "gasto" ? foto.leerGasto : foto.leerPedido;
    res.json(await leer(base64, mediaType));
  } catch (err) {
    res.status(400).json({ error: foto.mensajeDeError(err) });
  }
});

// Autocompletado del catálogo.
app.get("/api/documentos/productos", (req, res) => {
  const encontrados = productos.sugerir(req.query.q || "", 8);
  res.json(encontrados.map((p) => ({
    id: p.id,
    nombre: p.nombre,
    precioTexto: documento.aTexto(p.precio),
  })));
});

// Los datos del negocio que emite. Se escriben una vez y salen en todos
// los documentos: no se leen de ninguna foto, porque son siempre los
// mismos y un RUC borroso leído mal se imprime y se reparte.
app.get("/api/documentos/negocio", (req, res) => {
  res.json({ ...negocio.get(), proximoNumero: negocio.proximoNumero(), avisos: negocio.revisar() });
});

app.post("/api/documentos/negocio", (req, res) => {
  const guardado = negocio.set(req.body || {});
  res.json({ ...guardado, proximoNumero: negocio.proximoNumero(), avisos: negocio.revisar() });
});

// Plantillas: el orden y el estilo de los bloques.
app.get("/api/documentos/plantillas", (req, res) => {
  res.json({
    lista: plantillas.todas().map((p) => ({ id: p.id, nombre: p.nombre, deFabrica: Boolean(p.deFabrica) })),
    activa: plantillas.activa(),
    tipos: plantillas.TIPOS,
    campos: plantillas.CAMPOS,
  });
});

app.post("/api/documentos/plantillas", (req, res) => {
  try {
    res.json(plantillas.guardar(req.body?.nombre, req.body?.bloques, req.body?.id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/documentos/plantillas/usar", (req, res) => {
  try {
    res.json(plantillas.usar(req.body?.id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/documentos/plantillas/:id", (req, res) => {
  res.json({ ok: plantillas.eliminar(req.params.id), activa: plantillas.activa() });
});

// Gastar un correlativo. Lo llama el navegador DESPUÉS de imprimir, porque
// ahora los bytes los arma él: el servidor ya no ve pasar el documento.
app.post("/api/documentos/numero", (req, res) => {
  const usado = negocio.consumirNumero();
  res.json({ usado, proximoNumero: negocio.proximoNumero() });
});

// El logo, ya tramado a 1 bit por el navegador.
app.get("/api/documentos/logo", (req, res) => {
  res.json(logoNegocio.get() || {});
});

app.post("/api/documentos/logo", (req, res) => {
  try {
    res.json(logoNegocio.set(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/documentos/logo", (req, res) => {
  res.json({ ok: logoNegocio.quitar() });
});

// El catálogo: verlo y cargarlo pegando una lista.
//
// Sin esto el autocompletado no sugiere nada y parece roto, cuando en
// realidad lo que pasa es que todavía no hay productos cargados.
app.get("/api/documentos/catalogo", (req, res) => {
  res.json(productos.listar().map((p) => ({
    id: p.id, nombre: p.nombre, precioTexto: documento.aTexto(p.precio), usos: p.usos || 0,
  })));
});

app.post("/api/documentos/catalogo", (req, res) => {
  try {
    const r = productos.importarTexto(req.body?.texto || "");
    res.json({ ...r, total: productos.listar().length });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete("/api/documentos/catalogo/:id", (req, res) => {
  res.json({ ok: productos.eliminar(req.params.id), total: productos.listar().length });
});

// Totales y vista previa.
//
// Los importes y el total los calcula el SERVIDOR, con la misma aritmética
// en centavos que genera los bytes de la impresora. Si el navegador hiciera
// su propia cuenta con decimales, la pantalla podría mostrar un total y el
// papel salir con otro — y el que vale es el del papel.
// El navegador manda solo los ítems; los datos del negocio y el número los
// pone el servidor. Así el emisor no viaja de ida y vuelta en cada tecla, y
// no hay forma de que una pantalla mande un emisor que no sea el tuyo.
function armarDocumento(entrada = {}) {
  const perfilNegocio = negocio.get();
  return documento.normalizar({
    ...entrada,
    emisor: negocio.comoEmisor(),
    logo: logoNegocio.paraImprimir(),
    pie: entrada.pie === undefined ? perfilNegocio.pie : entrada.pie,
    numero: entrada.numero || negocio.proximoNumero(),
  });
}

app.post("/api/documentos/previa", (req, res) => {
  try {
    const perfil = impresoras.perfilDe(req.body?.perfil || negocio.get().impresora);
    const doc = armarDocumento(req.body?.documento || {});
    res.json({
      previa: termica.previa(doc, {
        perfil,
        plantilla: req.body?.plantilla || plantillas.activa().bloques,
      }),
      numero: doc.numero,
      tieneLogo: Boolean(doc.logo),
      impresora: perfil.nombre,
      columnas: perfil.columnas,
      importes: doc.items.map((it) => documento.aTexto(documento.importeDe(it))),
      subtotal: documento.aTexto(doc.totales.subtotal),
      igv: documento.aTexto(doc.totales.igv),
      total: documento.aTexto(doc.totales.total),
      avisos: documento.revisar(doc).concat(negocio.revisar()),
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Los bytes listos para la impresora. Todavía no hay quien los reciba —eso
// es el Bluetooth— pero el endpoint ya es el mismo que va a usar.
//
// ACÁ se gasta el correlativo, no en la previa: emitir es lo que consume un
// número del talonario. Si avanzara al previsualizar, abrir la pantalla y
// cerrarla dejaría huecos en la numeración que después hay que explicar.
app.post("/api/documentos/escpos", (req, res) => {
  try {
    const numero = negocio.consumirNumero();
    const doc = armarDocumento({ ...(req.body?.documento || {}), numero });
    const bytes = termica.aEscPos(doc, {
      perfil: req.body?.perfil || negocio.get().impresora,
      copias: req.body?.copias,
    });
    res.set("X-Documento-Numero", numero);
    // aEscPos ahora devuelve Uint8Array (para que sirva igual en el
    // navegador); Express necesita un Buffer para mandarlo por HTTP.
    res.type("application/octet-stream").send(Buffer.from(bytes));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Finanzas disponible en el puerto ${PORT}`);
});

// Levanta los bots de todas las cuentas que ya vincularon su WhatsApp.
startBotsGuardados();
