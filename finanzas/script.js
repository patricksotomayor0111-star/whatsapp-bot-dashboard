/* =========================================
   Finanzas — Panel independiente (WhatsApp secundario)
   ========================================= */

// Cuando la sesión vence, el servidor responde 401 a todo. Sin esto el
// panel se quedaría mostrando datos viejos y fallando en silencio, así que
// se vuelve a la pantalla de entrada apenas pasa.
const fetchOriginal = window.fetch.bind(window);
window.fetch = async (...args) => {
  const respuesta = await fetchOriginal(...args);
  if (respuesta.status === 401) window.location.href = "/login";
  return respuesta;
};

// ---------- Referencias del DOM ----------
const qrCard = document.getElementById("qrCard");
const qrCanvas = document.getElementById("qrCanvas");
const qrHint = document.getElementById("qrHint");

const statGanancias = document.getElementById("statGanancias");
const statGastos = document.getElementById("statGastos");
const statTotal = document.getElementById("statTotal");
const statCaja = document.getElementById("statCaja");
const statEsperado = document.getElementById("statEsperado");
const statAnaGuardado = document.getElementById("statAnaGuardado");
const statAnaGastado = document.getElementById("statAnaGastado");
const statAnaSaldo = document.getElementById("statAnaSaldo");

const botStatusText = document.getElementById("botStatusText");
const logoutBtn = document.getElementById("logoutBtn");
const openReminders = document.getElementById("openReminders");

const togglePushBtn = document.getElementById("togglePushBtn");
const pushStatus = document.getElementById("pushStatus");

let isConnected = false;
let lastRenderedQr = null;
// Para no pedir arrancar el bot en cada vuelta del polling.
let vinculacionPedida = false;
let qrInstance = null;

// ---------- Caja chica (Ganancias/Gastos del grupo "GANANCIAS") ----------
function formatSoles(n) {
  return "S/ " + Number(n || 0).toLocaleString("es-PE", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

let esperadoActual = 0;

// ---------- "Guardado · Deshacer" en todo el panel ----------
// Cada cambio que hace el servidor queda en el Historial de cambios, y la
// respuesta trae cuáles líneas dejó (cabecera X-Bitacora). Con eso, después
// de guardar, borrar o corregir CUALQUIER cosa aparece el aviso con su
// Deshacer, y lo que se ve se vuelve a pedir solo.
let deshacerPendiente = null; // { ids, hasta, etiqueta }
let proximoEsRehacer = false; // el próximo deshacer es en realidad un "rehacer"
let refrescoTimer = null;
const fetchDelNavegador = window.fetch.bind(window);
window.fetch = async function (url, opciones) {
  const res = await fetchDelNavegador(url, opciones);
  try {
    const metodo = String((opciones && opciones.method) || "GET").toUpperCase();
    const ruta = typeof url === "string" ? url : (url && url.url) || "";
    if (metodo !== "GET" && res.ok && ruta.startsWith("/api/") && !ruta.startsWith("/api/auth")) {
      const cabecera = res.headers.get("X-Bitacora");
      if (cabecera) {
        const esDeshacer = ruta.startsWith("/api/finance/bitacora/");
        const rehecho = esDeshacer && proximoEsRehacer;
        proximoEsRehacer = false;
        deshacerPendiente = {
          ids: cabecera.split(",").filter(Boolean),
          hasta: Date.now() + 3000,
          etiqueta: esDeshacer && !rehecho ? "Rehacer" : "Deshacer",
        };
        mostrarAviso(rehecho ? "Rehecho." : esDeshacer ? "Deshecho." : "Guardado.");
      }
      programarRefresco();
    }
  } catch (err) {
    console.error("No se pudo preparar el deshacer:", err);
  }
  return res;
};

async function deshacerDelAviso(ids, etiqueta) {
  proximoEsRehacer = /rehacer/i.test(etiqueta || "");
  try {
    const res = await fetch("/api/finance/bitacora/deshacer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      mostrarAviso("No se pudo deshacer: " + (data.error || "intenta desde el Historial de cambios."));
      return;
    }
    if (data.avisos && data.avisos.length) mostrarAviso("Deshecho, pero: " + data.avisos[0]);
  } catch (err) {
    mostrarAviso("No se pudo deshacer.");
  }
}

// Después de un cambio se vuelve a pedir lo que está a la vista (una sola
// vez aunque el cambio haya sido de varios pedidos seguidos).
function programarRefresco() {
  clearTimeout(refrescoTimer);
  refrescoTimer = setTimeout(refrescarTodo, 450);
}

function refrescarTodo() {
  try {
    fetchCashboxToday();
    const activa = Array.from(document.querySelectorAll(".finance-tab-panel")).find((p) => !p.classList.contains("hidden"));
    if (activa) showFinanceTab(activa.id, { refresco: true });
  } catch (err) {
    console.error("No se pudo refrescar:", err);
  }
}

// Lo que se anota por WhatsApp entra sin tocar el panel: la caja se pide
// cada 15 segundos, y si cambió algo se recalculan también las metas y el
// cierre del mes. Antes la caja cambiaba pero la meta de hoy no, hasta que
// tocabas algo en el panel.
let ultimaCajaVista = null;
let ultimaCajaDatos = null;

async function fetchCashboxToday() {
  try {
    const res = await fetch("/api/cashbox/today");
    const data = await res.json();
    const firma = [data.esperado, data.ganancias, data.gastos, data.caja].join("|");
    if (ultimaCajaVista !== null && firma !== ultimaCajaVista && typeof fetchGoalsAndProgress === "function") {
      fetchGoalsAndProgress();
      // Entró algo (por WhatsApp o desde otro celular): la pestaña abierta
      // también se pone al día, no solo los números de arriba.
      const activa = Array.from(document.querySelectorAll(".finance-tab-panel")).find((p) => !p.classList.contains("hidden"));
      if (activa && activa.id !== "financeTabResumen" && !hojaAbiertaAhora()) showFinanceTab(activa.id, { refresco: true });
    }
    ultimaCajaVista = firma;
    ultimaCajaDatos = data;
    esperadoActual = data.esperado || 0;
    statGanancias.textContent = formatSoles(data.ganancias);
    statGastos.textContent = "-" + formatSoles(data.gastos);
    statTotal.textContent = formatSoles(data.total);
    statCaja.textContent = formatSoles(data.caja);
    statEsperado.textContent = formatSoles(data.esperado);
    if (data.custodia) {
      statAnaGuardado.textContent = formatSoles(data.custodia.guardado);
      statAnaGastado.textContent = "-" + formatSoles(data.custodia.gastado);
      statAnaSaldo.textContent = formatSoles(data.custodia.saldo);
    }
    // Las dos tarjetas de abajo reparten ESTE numero.
    pintarPlataDeVerdad(data.deVerdad);
    if (ultimosLugares) pintarLugares(ultimosLugares);
  } catch (err) {
    console.error("No se pudo obtener la caja chica del día:", err);
  }
}


// ---------- Estado real del bot ----------
// Conectado no alcanza: si el bot no sabe cuál es el chat de la caja chica
// (WhatsApp no le dio la lista de grupos), lo que escribas ahí no se anota.
// Antes decía "Conectado" igual, y no había cómo darse cuenta.
let botVeoCaja = null;

function updateBotUI() {
  if (!isConnected) {
    botStatusText.textContent = "Bot ⛔ Desconectado";
    qrCard.classList.remove("hidden");
  } else if (botVeoCaja === false) {
    botStatusText.textContent = "Bot ⚠️ Conectado, pero no veo tu grupo GANANCIAS";
    qrCard.classList.add("hidden");
  } else {
    botStatusText.textContent = "Bot ✅ Conectado";
    qrCard.classList.add("hidden");
  }
}

// Desvincula WhatsApp por completo (hay que volver a escanear el QR)
logoutBtn.addEventListener("click", async () => {
  const confirmado = confirm("¿Desvincular WhatsApp? Tendrás que escanear el QR de nuevo.");
  if (!confirmado) return;
  try {
    await fetch("/api/bot/logout", { method: "POST" });
  } catch (err) {
    console.error("No se pudo desvincular:", err);
  }
});

// ---------- Polling de estado (conexión + QR) ----------
async function pollStatus() {
  try {
    const res = await fetch("/api/status");
    const data = await res.json();
    isConnected = Boolean(data.connected);
    botVeoCaja = data.veoCaja ?? null;

    if (isConnected) {
      qrHint.textContent = "";
      lastRenderedQr = null;
      if (vinculacionPedida) fetchChatConfig(); // acaba de conectar: ya hay grupos
      vinculacionPedida = false;
    } else if (data.qr && data.qr !== lastRenderedQr) {
      lastRenderedQr = data.qr;
      qrHint.textContent = "Escanea antes de que expire (se renueva solo).";
      try {
        if (!qrInstance) {
          qrCanvas.innerHTML = "";
          qrInstance = new QRCode(qrCanvas, {
            text: data.qr,
            width: 220,
            height: 220,
            correctLevel: QRCode.CorrectLevel.M,
          });
        } else {
          qrInstance.makeCode(data.qr);
        }
      } catch (err) {
        console.error("No se pudo generar el QR (¿falló el CDN?):", err);
      }
    } else if (!data.qr) {
      // Una cuenta que todavía no vinculó su WhatsApp no tiene bot
      // levantado, así que nunca llegaría un QR sola. Se pide arrancarlo
      // una vez y a partir de ahí el QR aparece por el polling normal.
      if (!vinculacionPedida) {
        vinculacionPedida = true;
        fetch("/api/bot/vincular", { method: "POST" }).catch(() => {});
      }
      qrHint.textContent = "Esperando código QR del servidor…";
    }

    updateBotUI();
  } catch (err) {
    console.error("No se pudo consultar el estado del bot:", err);
  }
}

// ---------- Notificaciones push ----------
// Convierte la clave pública VAPID (base64 url-safe) al formato que
// necesita pushManager.subscribe().
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

async function updatePushStatus() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    pushStatus.textContent = "Tu navegador no soporta notificaciones push.";
    togglePushBtn.disabled = true;
    return;
  }
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && Notification.permission === "granted") {
      togglePushBtn.textContent = "🔕 Desactivar notificaciones";
      pushStatus.textContent = "Notificaciones activadas en este dispositivo.";
    } else {
      togglePushBtn.textContent = "🔔 Activar notificaciones";
      pushStatus.textContent = "Notificaciones desactivadas en este dispositivo.";
    }
  } catch (err) {
    console.error("No se pudo consultar el estado de las notificaciones:", err);
  }
}

togglePushBtn.addEventListener("click", async () => {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
  const reg = await navigator.serviceWorker.ready;
  const existingSub = await reg.pushManager.getSubscription();

  if (existingSub) {
    try {
      await fetch("/api/push/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: existingSub.endpoint }),
      });
      await existingSub.unsubscribe();
    } catch (err) {
      console.error("No se pudo desactivar las notificaciones:", err);
    }
    await updatePushStatus();
    return;
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    pushStatus.textContent = "No diste permiso de notificaciones en el navegador.";
    return;
  }

  try {
    const keyRes = await fetch("/api/push/vapid-public-key");
    const { publicKey } = await keyRes.json();
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
    await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: sub }),
    });
    await updatePushStatus();
  } catch (err) {
    console.error("No se pudo activar las notificaciones:", err);
    pushStatus.textContent = "No se pudo activar. Probá de nuevo.";
  }
});

// ---------- Tutorial de bienvenida ----------
// Sin esto, alguien que abre la app por primera vez ve pantallas vacías y
// no tiene forma de adivinar que todo se registra escribiendo por
// WhatsApp. Los pasos 2 y 3 muestran el estado real (si ya vinculó, si ya
// eligió su chat), así sirve también de lista de pendientes.
const tutorialOverlay = document.getElementById("tutorialOverlay");
const tutorialIcono = document.getElementById("tutorialIcono");
const tutorialTitulo = document.getElementById("tutorialTitulo");
const tutorialCuerpo = document.getElementById("tutorialCuerpo");
const tutorialPuntos = document.getElementById("tutorialPuntos");
const tutorialAtras = document.getElementById("tutorialAtras");
const tutorialSiguiente = document.getElementById("tutorialSiguiente");
const tutorialSaltar = document.getElementById("tutorialSaltar");

let pasoTutorial = 0;

const PASOS_TUTORIAL = [
  {
    icono: "👋",
    titulo: "Anota tu plata escribiendo",
    cuerpo: () => [
      "No tienes que llenar formularios. Escribes en WhatsApp como siempre y acá se registra solo.",
      "Después ves cuánto ganaste, cuánto gastaste y cuánto te queda limpio.",
    ],
  },
  {
    icono: "🔗",
    titulo: "Vincula tu WhatsApp",
    cuerpo: () =>
      isConnected
        ? ["✅ Ya está vinculado. Puedes seguir."]
        : [
            "Arriba de esta pantalla te aparece un código QR.",
            "Ábrelo desde tu WhatsApp: Ajustes → Dispositivos vinculados → Vincular un dispositivo.",
            "Si todavía no aparece, espera unos segundos.",
          ],
  },
  {
    icono: "💬",
    titulo: "Elige dónde vas a anotar",
    cuerpo: () => [
      "En la tarjeta «Dónde anotas tus repartos» eliges el chat donde vas a escribir.",
      "Si trabajas solo, lo más cómodo es usar tus propios mensajes de WhatsApp: no tienes que crear ningún grupo.",
      "El bot solo lee ese chat, nada más.",
    ],
  },
  {
    icono: "✍️",
    titulo: "Cómo se anota",
    cuerpo: () => [
      "<b>Un ingreso:</b> escribe el monto y de dónde vino.<br><span class='text-slate-800 font-mono text-xs'>7 bumanguesa</span>",
      "<b>Un gasto:</b> igual, pero empezando con «menos».<br><span class='text-slate-800 font-mono text-xs'>menos 20 gasolina</span>",
      "Puedes poner varios en un mismo mensaje, uno por línea.",
    ],
  },
  {
    icono: "🎯",
    titulo: "Dos cosas para después",
    cuerpo: () => [
      "En <b>Presupuesto</b>, marca cada gasto como 🛵 negocio o 🏠 personal. Recién ahí sabrás tu ganancia real.",
      "En <b>Locales</b>, arma la lista de quiénes te dan trabajo para ver cuál te conviene más.",
      "Listo, ya puedes empezar.",
    ],
  },
];

function pintarTutorial() {
  const paso = PASOS_TUTORIAL[pasoTutorial];
  tutorialIcono.textContent = paso.icono;
  tutorialTitulo.textContent = paso.titulo;
  tutorialCuerpo.innerHTML = paso.cuerpo().map((p) => `<p>${p}</p>`).join("");

  tutorialPuntos.innerHTML = "";
  PASOS_TUTORIAL.forEach((_, i) => {
    const punto = document.createElement("span");
    punto.className = "w-1.5 h-1.5 rounded-full " + (i === pasoTutorial ? "bg-brand-green" : "bg-slate-200");
    tutorialPuntos.appendChild(punto);
  });

  tutorialAtras.classList.toggle("hidden", pasoTutorial === 0);
  tutorialSiguiente.textContent = pasoTutorial === PASOS_TUTORIAL.length - 1 ? "Empezar" : "Siguiente";
}

async function cerrarTutorial() {
  tutorialOverlay.classList.add("hidden");
  tutorialOverlay.classList.remove("flex");
  try {
    await fetch("/api/tutorial-visto", { method: "POST" });
  } catch (err) {
    // si falla, en la próxima entrada se vuelve a mostrar: no es grave
  }
}

function abrirTutorial() {
  pasoTutorial = 0;
  pintarTutorial();
  tutorialOverlay.classList.remove("hidden");
  tutorialOverlay.classList.add("flex");
}

tutorialSiguiente.addEventListener("click", () => {
  if (pasoTutorial === PASOS_TUTORIAL.length - 1) return cerrarTutorial();
  pasoTutorial++;
  pintarTutorial();
});
tutorialAtras.addEventListener("click", () => {
  if (pasoTutorial > 0) pasoTutorial--;
  pintarTutorial();
});
tutorialSaltar.addEventListener("click", cerrarTutorial);

// ---------- Dónde escucha el bot de esta cuenta ----------
const chatConfigCard = document.getElementById("chatConfigCard");
const chatCajaSelect = document.getElementById("chatCajaSelect");
const chatConfigHint = document.getElementById("chatConfigHint");

const avisoSinGananciasCheck = document.getElementById("avisoSinGananciasCheck");

async function fetchChatConfig() {
  let data;
  try {
    data = await (await fetch("/api/bot/chats")).json();
  } catch (err) {
    return;
  }
  if (avisoSinGananciasCheck) avisoSinGananciasCheck.checked = data.avisoSinGanancias !== false;

  const chats = data.chats || [];
  // Sin WhatsApp vinculado todavía no hay chats que ofrecer: no tiene
  // sentido mostrar un desplegable vacío.
  chatConfigCard.classList.toggle("hidden", chats.length === 0);
  if (chats.length === 0) return;

  chatCajaSelect.innerHTML = "";
  const sinElegir = document.createElement("option");
  sinElegir.value = "";
  sinElegir.textContent = "— Grupo llamado GANANCIAS (por defecto) —";
  chatCajaSelect.appendChild(sinElegir);

  chats.forEach((c) => {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = c.nombre;
    chatCajaSelect.appendChild(opt);
  });
  chatCajaSelect.value = data.chatCaja || "";

  const elegido = chats.find((c) => c.id === data.chatCaja);
  chatConfigHint.textContent = elegido
    ? `Escribe en "${elegido.nombre}" y se registra solo.`
    : "Ahora mismo el bot busca un grupo llamado GANANCIAS. Puedes elegir otro chat acá.";
}

if (avisoSinGananciasCheck) {
  avisoSinGananciasCheck.addEventListener("change", async () => {
    await fetch("/api/bot/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ avisoSinGanancias: avisoSinGananciasCheck.checked }),
    });
  });
}

chatCajaSelect.addEventListener("change", async () => {
  await fetch("/api/bot/chats", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chatCaja: chatCajaSelect.value || null }),
  });
  fetchChatConfig();
});

// ---------- Marca de la app (nombre y logo, iguales para todos) ----------
const marcaIconoPreview = document.getElementById("marcaIconoPreview");
const marcaIconoInput = document.getElementById("marcaIconoInput");
const quitarMarcaIconoBtn = document.getElementById("quitarMarcaIconoBtn");
const marcaNombre = document.getElementById("marcaNombre");
const marcaDescripcion = document.getElementById("marcaDescripcion");
const guardarMarcaBtn = document.getElementById("guardarMarcaBtn");

function aplicarMarca(m) {
  // El nombre se pinta en la cabecera y en la pestaña del navegador, para
  // que el cambio se vea sin tener que reinstalar nada.
  const titulo = document.querySelector("header h1");
  if (titulo) titulo.textContent = m.nombre;
  document.title = m.nombre;
  marcaNombre.value = m.nombre;
  marcaDescripcion.value = m.descripcion;
  quitarMarcaIconoBtn.classList.toggle("hidden", !m.tieneIcono);
  // El "?t" obliga al navegador a volver a pedir el logo en vez de usar
  // el que tenía guardado.
  marcaIconoPreview.src = `/icon-192.png?t=${Date.now()}`;
}

async function fetchMarca() {
  try {
    aplicarMarca(await (await fetch("/api/marca")).json());
  } catch (err) {
    console.error("No se pudo obtener la marca:", err);
  }
}

guardarMarcaBtn.addEventListener("click", async () => {
  const res = await fetch("/api/marca", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nombre: marcaNombre.value, descripcion: marcaDescripcion.value }),
  });
  const data = await res.json();
  if (!data.ok) {
    alert(data.error || "No se pudo guardar.");
    return;
  }
  aplicarMarca(data.marca);
  alert("Marca actualizada.");
});

marcaIconoInput.addEventListener("change", async () => {
  const archivo = marcaIconoInput.files[0];
  if (!archivo) return;
  const lector = new FileReader();
  lector.onload = async () => {
    const res = await fetch("/api/marca/icono", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ icono: lector.result }),
    });
    const data = await res.json();
    if (!data.ok) {
      alert(data.error || "No se pudo subir el logo.");
      return;
    }
    marcaIconoInput.value = "";
    aplicarMarca(data.marca);
  };
  lector.readAsDataURL(archivo);
});

quitarMarcaIconoBtn.addEventListener("click", async () => {
  const data = await (await fetch("/api/marca/icono", { method: "DELETE" })).json();
  aplicarMarca(data.marca);
});

// ---------- Cuentas de usuario (solo el dueño) ----------
const openCuentas = document.getElementById("openCuentas");
const cuentasOverlay = document.getElementById("cuentasOverlay");
const closeCuentas = document.getElementById("closeCuentas");
const cuentasList = document.getElementById("cuentasList");
const cuentaNuevoNombre = document.getElementById("cuentaNuevoNombre");
const cuentaNuevoUsuario = document.getElementById("cuentaNuevoUsuario");
const cuentaNuevoPassword = document.getElementById("cuentaNuevoPassword");
const addCuentaBtn = document.getElementById("addCuentaBtn");
const sesionActual = document.getElementById("sesionActual");
const salirPanelBtn = document.getElementById("salirPanelBtn");

let sesion = null;

async function fetchSesion() {
  try {
    sesion = await (await fetch("/api/sesion")).json();
    // El botón de cuentas solo existe para el dueño: un cliente no tiene
    // por qué ver ni administrar las demás cuentas.
    document.getElementById("seccionDueno").classList.toggle("hidden", !sesion.esDueno);
    if (!sesion.tutorialVisto) abrirTutorial();
    sesionActual.textContent = `Estás dentro como ${sesion.nombre} (${sesion.usuario}).`;
  } catch (err) {
    console.error("No se pudo obtener la sesión:", err);
  }
}

async function renderCuentas() {
  let lista;
  try {
    lista = (await (await fetch("/api/usuarios")).json()).usuarios || [];
  } catch (err) {
    cuentasList.innerHTML = '<p class="text-sm text-slate-400">No se pudo cargar.</p>';
    return;
  }

  cuentasList.innerHTML = "";
  lista.forEach((u) => {
    const card = document.createElement("div");
    card.className = "rounded-xl border p-3 " + (u.activo ? "bg-white border-slate-200" : "bg-slate-50 border-slate-200 opacity-70");

    const top = document.createElement("div");
    top.className = "flex items-start justify-between gap-2";
    const info = document.createElement("div");
    info.className = "min-w-0";
    const nombre = document.createElement("p");
    nombre.className = "text-sm font-semibold text-slate-800 break-words";
    nombre.textContent = u.nombre + (u.esDueno ? " 👑" : "");
    const detalle = document.createElement("p");
    detalle.className = "text-xs text-slate-400 mt-0.5";
    detalle.textContent = `entra como "${u.usuario}"${u.activo ? "" : " · desactivada"}`;
    info.appendChild(nombre);
    info.appendChild(detalle);
    top.appendChild(info);

    const acciones = document.createElement("div");
    acciones.className = "flex items-center gap-1 shrink-0";

    const btnClave = document.createElement("button");
    btnClave.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 active:scale-90 transition-all";
    btnClave.title = "Cambiar contraseña";
    btnClave.innerHTML = '<i class="fa-solid fa-key"></i>';
    btnClave.addEventListener("click", async () => {
      const nueva = prompt(`Nueva contraseña para ${u.nombre} (mínimo 6 caracteres):`);
      if (nueva === null) return;
      const res = await fetch(`/api/usuarios/${encodeURIComponent(u.id)}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: nueva }),
      });
      const data = await res.json();
      alert(data.ok ? "Contraseña cambiada." : data.error || "No se pudo cambiar.");
      // Al dueño le cambia SU propia clave de entrada: conviene avisarlo.
      if (data.ok && u.esDueno) alert("Ojo: esa es tu propia contraseña. Úsala la próxima vez que entres.");
    });
    acciones.appendChild(btnClave);

    if (!u.esDueno) {
      const btnActivo = document.createElement("button");
      btnActivo.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 active:scale-90 transition-all";
      btnActivo.title = u.activo ? "Desactivar" : "Activar";
      btnActivo.innerHTML = u.activo ? '<i class="fa-solid fa-toggle-on text-brand-green"></i>' : '<i class="fa-solid fa-toggle-off"></i>';
      btnActivo.addEventListener("click", async () => {
        await fetch(`/api/usuarios/${encodeURIComponent(u.id)}/activo`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ activo: !u.activo }),
        });
        renderCuentas();
      });
      acciones.appendChild(btnActivo);

      const btnDel = document.createElement("button");
      btnDel.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-red-50 hover:text-brand-red active:scale-90 transition-all";
      btnDel.title = "Eliminar";
      btnDel.innerHTML = '<i class="fa-solid fa-trash"></i>';
      btnDel.addEventListener("click", async () => {
        if (!confirm(`¿Eliminar la cuenta de ${u.nombre}?\n\nSus datos NO se borran: quedan guardados por si la quieres recuperar.`)) return;
        await fetch(`/api/usuarios/${encodeURIComponent(u.id)}`, { method: "DELETE" });
        renderCuentas();
      });
      acciones.appendChild(btnDel);
    }

    top.appendChild(acciones);
    card.appendChild(top);
    cuentasList.appendChild(card);
  });
}

addCuentaBtn.addEventListener("click", async () => {
  const nombre = cuentaNuevoNombre.value.trim();
  const usuario = cuentaNuevoUsuario.value.trim();
  const password = cuentaNuevoPassword.value;
  if (!usuario || !password) {
    alert("Completa el usuario y la contraseña.");
    return;
  }
  const res = await fetch("/api/usuarios", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nombre, usuario, password }),
  });
  const data = await res.json();
  if (!data.ok) {
    alert(data.error || "No se pudo crear la cuenta.");
    return;
  }
  alert(`Cuenta creada. ${nombre || usuario} entra con el usuario "${data.usuario.usuario}" y la contraseña que pusiste.`);
  cuentaNuevoNombre.value = "";
  cuentaNuevoUsuario.value = "";
  cuentaNuevoPassword.value = "";
  renderCuentas();
});

document.getElementById("verTutorialBtn").addEventListener("click", () => {
  cuentasOverlay.classList.add("hidden");
  cuentasOverlay.classList.remove("flex");
  abrirTutorial();
});

salirPanelBtn.addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" });
  window.location.href = "/login";
});

openCuentas.addEventListener("click", () => {
  cuentasOverlay.classList.remove("hidden");
  cuentasOverlay.classList.add("flex");
  if (sesion && sesion.esDueno) renderCuentas();
});

closeCuentas.addEventListener("click", () => {
  cuentasOverlay.classList.add("hidden");
  cuentasOverlay.classList.remove("flex");
});

// ---------- Pendientes (recordatorios de pago) ----------
const remindersOverlay = document.getElementById("remindersOverlay");
const closeReminders = document.getElementById("closeReminders");
const remindersList = document.getElementById("remindersList");
const reminderBadge = document.getElementById("reminderBadge");
const newReminderLabel = document.getElementById("newReminderLabel");
const newReminderMonto = document.getElementById("newReminderMonto");
const newReminderTipo = document.getElementById("newReminderTipo");
const newReminderWeekday = document.getElementById("newReminderWeekday");
const newReminderDay = document.getElementById("newReminderDay");
const newReminderDate = document.getElementById("newReminderDate");
const newReminderHasta = document.getElementById("newReminderHasta");
const addReminderBtn = document.getElementById("addReminderBtn");

const DIAS_SEMANA = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

function fmtFecha(label) {
  if (!label) return "";
  const [y, mo, d] = label.split("-");
  return `${d}/${mo}`;
}

function textoCuando(r) {
  if (r.tipo === "semanal") return "Cada " + (DIAS_SEMANA[r.dia] || "?");
  if (r.tipo === "mensual_dia") return "Día " + r.dia + " de cada mes";
  if (r.tipo === "mensual_finmes") return "Fin de cada mes";
  if (r.tipo === "unica") return "Una vez: " + fmtFecha(r.fecha);
  return "";
}

function actualizarBadges(cantidad) {
  if (!reminderBadge) return;
  if (cantidad > 0) {
    reminderBadge.textContent = cantidad;
    reminderBadge.classList.remove("hidden");
  } else {
    reminderBadge.classList.add("hidden");
  }
}

async function fetchReminderBadge() {
  try {
    const res = await fetch("/api/reminders");
    const data = await res.json();
    const antes = pendientesPorPagar;
    pendientesPorPagar = (data.pendientes || []).length;
    // Un pago marcado desde WhatsApp cambia la meta aunque la caja no se mueva.
    if (antes !== null && antes !== undefined && antes !== pendientesPorPagar && typeof fetchGoalsAndProgress === "function") {
      fetchGoalsAndProgress();
    }
    actualizarBadges(pendientesPorPagar);
    if (typeof pintarBottomNav === "function") pintarBottomNav();
  } catch (err) {
    // silencioso: si falla, simplemente no toca el badge
  }
}

async function renderReminders() {
  let data;
  try {
    const res = await fetch("/api/reminders");
    data = await res.json();
  } catch (err) {
    remindersList.innerHTML = '<p class="text-sm text-slate-400">No se pudo cargar.</p>';
    return;
  }
  const lista = data.reminders || [];
  actualizarBadges((data.pendientes || []).length);
  remindersList.innerHTML = "";

  lista.forEach((r) => {
    const card = document.createElement("div");
    const pendiente = r.activo && r.pendiente;
    card.className =
      "rounded-xl border p-3 " +
      (!r.activo
        ? "bg-slate-50 border-slate-200 opacity-70"
        : pendiente
        ? "bg-red-50 border-red-200"
        : "bg-white border-slate-200");

    let estado;
    const unicaPagada = r.tipo === "unica" && !r.activo && r.ultimoPago;
    if (unicaPagada) estado = `✅ Pagado el ${fmtFecha(r.ultimoPago.fecha)}`;
    else if (!r.activo) estado = "Desactivado";
    else if (pendiente) estado = `⚠️ Pendiente · vence ${fmtFecha(r.vence)}`;
    else if (r.termino) estado = `Terminado el ${fmtFecha(r.fechaFin)}`;
    else if (r.pagadoHasta)
      estado = `✅ Pagado hasta ${fmtFecha(r.pagadoHasta)}` + (r.proxima ? ` · próximo ${fmtFecha(r.proxima)}` : " · hasta el final");
    else estado = `Al día · próximo ${fmtFecha(r.proxima)}`;
    // Si tiene final, se dice: es la diferencia entre "esto sigue" y
    // "esto ya se acabó".
    if (r.fechaFin && !r.termino) estado += ` · hasta ${fmtFecha(r.fechaFin)}`;
    // Pago a medias: lo abonado y lo que falta de esa cuota.
    if (r.abono && !r.termino) estado += ` · abonaste ${formatSoles(r.abono.pagado)}, falta ${formatSoles(r.abono.falta)}`;

    const top = document.createElement("div");
    top.className = "flex items-start justify-between gap-2";
    top.innerHTML = `
      <div class="min-w-0">
        <p class="text-sm font-semibold text-slate-800 break-words">${r.label} <span class="text-slate-500 font-normal">S/ ${r.monto}</span></p>
        <p class="text-xs ${pendiente ? "text-brand-red font-medium" : "text-slate-400"} mt-0.5">${textoCuando(r)} · ${estado}</p>
      </div>`;

    const acciones = document.createElement("div");
    acciones.className = "flex items-center gap-1 shrink-0";

    if (pendiente) {
      const btnPay = document.createElement("button");
      btnPay.className = "rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-brand-green text-white active:scale-95 transition-all whitespace-nowrap";
      btnPay.textContent = "✓ Ya pagué";
      btnPay.addEventListener("click", async () => {
        // Se pregunta el monto real porque algunos pagos varían mes a mes
        // (luz, agua): el configurado va como valor por defecto.
        // Si ya abonó parte, se propone lo que falta.
        const debe = r.abono ? r.abono.falta : r.monto;
        const montoStr = prompt(`¿Cuánto pagaste de ${r.label}?`, debe);
        if (montoStr === null) return;
        const monto = parseFloat(montoStr);
        if (!Number.isFinite(monto) || monto <= 0) return;
        // Pagó bastante menos: ¿fue un abono? Pagó mucho más que la cuota:
        // ¿terminó de pagarlo? (ver reminders.registrarAbono / terminarPendiente)
        const pagoExtra = {};
        const cuotasJustas = r.monto > 0 && Math.abs(monto / r.monto - Math.round(monto / r.monto)) * r.monto <= 1;
        if (debe > 0 && monto < debe * 0.85) {
          const falta = Math.round((debe - monto) * 100) / 100;
          pagoExtra.abono = confirm(
            `Pagaste ${formatSoles(monto)} y lo que toca es ${formatSoles(debe)}.\n\n¿Fue un abono? (falta ${formatSoles(falta)})\n\n` +
              "Aceptar: sí, fue un abono (sigue pendiente por lo que falta).\nCancelar: pagué completo (vino menos)."
          );
        } else if (r.tipo !== "unica" && r.monto > 0 && monto >= r.monto * 1.5 && !cuotasJustas) {
          pagoExtra.terminar = confirm(
            `Pagaste ${formatSoles(monto)} y la cuota es ${formatSoles(r.monto)}.\n\n¿Con esto terminaste de pagar "${r.label}"?\n\n` +
              "Aceptar: sí, ya no me avises.\nCancelar: no, fue solo una cuota."
          );
        }
        btnPay.disabled = true;
        const enviar = async (extra) => {
          const res = await fetch(`/api/reminders/${encodeURIComponent(r.id)}/pagado`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ monto, ...pagoExtra, ...extra }),
          });
          const d = await res.json();
          if (!res.ok) throw new Error(d.error || "No se pudo guardar.");
          return d;
        };
        let data;
        try {
          data = await enviar({});
          if (data.preguntar) {
            const eleccion = await preguntarGastoExistente(preguntaContainer, data.candidatos, r.label);
            if (!eleccion) {
              btnPay.disabled = false;
              return;
            }
            data = await enviar(eleccion);
          }
        } catch (err) {
          alert(err.message);
          btnPay.disabled = false;
          return;
        }
        let extraTexto = "";
        if (data.abono && !data.abono.completo) extraTexto += `\nFue un abono: falta ${formatSoles(data.abono.falta)}.`;
        if (data.terminado) extraTexto += `\n🎉 Terminaste de pagar "${r.label}": ya no te aviso.`;
        if (data.registrado) {
          alert(`Registré el gasto de ${r.label} por S/ ${monto} en la caja.${extraTexto}`);
        } else if (data.gastoExistente) {
          alert(`Listo: quedó como pagado con el gasto que ya estaba ("${data.gastoExistente.descripcion || "sin descripción"}"), no lo dupliqué.${extraTexto}`);
        }
        renderReminders();
        renderHistorialPagos();
        fetchCashboxToday();
      });
      acciones.appendChild(btnPay);
    }

    // Si en la caja hay un gasto que podría ser este pago, se pregunta acá.
    const preguntaContainer = document.createElement("div");
    preguntaContainer.className = "hidden mt-3 pt-3 border-t border-slate-100";

    // Pagar por adelantado: una o varias cuotas de una vez.
    const adelantoContainer = document.createElement("div");
    adelantoContainer.className = "hidden mt-3 pt-3 border-t border-slate-100";
    if (r.activo && !r.termino && (r.siguientes || []).length) {
      const btnAdelantar = document.createElement("button");
      btnAdelantar.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 active:scale-90 transition-all";
      btnAdelantar.title = r.tipo === "unica" ? "Pagar por adelantado" : "Adelantar cuotas";
      btnAdelantar.innerHTML = '<i class="fa-solid fa-forward"></i>';
      btnAdelantar.addEventListener("click", () => {
        const abrir = adelantoContainer.classList.contains("hidden");
        adelantoContainer.classList.toggle("hidden", !abrir);
        if (abrir && !adelantoContainer.childElementCount) armarAdelanto(adelantoContainer, r);
      });
      acciones.appendChild(btnAdelantar);
    }

    const btnEditar = document.createElement("button");
    btnEditar.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 active:scale-90 transition-all";
    btnEditar.title = "Editar";
    btnEditar.innerHTML = '<i class="fa-solid fa-pen"></i>';
    btnEditar.addEventListener("click", () => abrirEditarPendiente(r));
    acciones.appendChild(btnEditar);

    const btnToggle = document.createElement("button");
    btnToggle.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 active:scale-90 transition-all";
    btnToggle.title = r.activo ? "Desactivar" : "Activar";
    btnToggle.innerHTML = r.activo ? '<i class="fa-solid fa-bell-slash"></i>' : '<i class="fa-solid fa-bell"></i>';
    btnToggle.addEventListener("click", async () => {
      await fetch(`/api/reminders/${encodeURIComponent(r.id)}/activo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activo: !r.activo }),
      });
      renderReminders();
    });
    acciones.appendChild(btnToggle);

    // Deshacer el último pago (con todas sus cuotas si fue adelantado), por
    // si se marcó por error o el bot lo marcó solo y no correspondía.
    if ((r.activo && !pendiente) || unicaPagada) {
      const btnUndo = document.createElement("button");
      btnUndo.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 active:scale-90 transition-all";
      btnUndo.title = "Deshacer el último pago";
      btnUndo.innerHTML = '<i class="fa-solid fa-rotate-left"></i>';
      btnUndo.addEventListener("click", async () => {
        const u = r.ultimoPago;
        const que = u
          ? u.cuotas > 1
            ? `las ${u.cuotas} cuotas que pagaste el ${fmtFecha(u.fecha)} (${formatSoles(u.monto)})`
            : `el pago del ${fmtFecha(u.fecha)} (${formatSoles(u.monto)})`
          : "el último pago";
        if (!confirm(`¿Deshacer ${que} de "${r.label}"?\n\nEl gasto que haya quedado en la caja no se borra: eso se corrige desde Movimientos.`)) return;
        await fetch(`/api/reminders/${encodeURIComponent(r.id)}/desmarcar`, { method: "POST" });
        renderReminders();
        renderHistorialPagos();
        if (typeof fetchGoalsAndProgress === "function") fetchGoalsAndProgress();
      });
      acciones.appendChild(btnUndo);
    }

    const historialContainer = document.createElement("div");
    historialContainer.className = "hidden space-y-1.5 mt-3 pt-3 border-t border-slate-100";

    const btnHistorial = document.createElement("button");
    btnHistorial.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 active:scale-90 transition-all";
    btnHistorial.title = "Ver historial de pagos";
    btnHistorial.innerHTML = '<i class="fa-solid fa-clock-rotate-left"></i>';
    let historialCargado = false;
    btnHistorial.addEventListener("click", async () => {
      const estabaOculto = historialContainer.classList.contains("hidden");
      if (estabaOculto) {
        historialContainer.classList.remove("hidden");
        if (!historialCargado) {
          await renderHistorialDePago(historialContainer, r.id);
          historialCargado = true;
        }
      } else {
        historialContainer.classList.add("hidden");
      }
    });
    acciones.appendChild(btnHistorial);

    const btnDel = document.createElement("button");
    btnDel.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-red-50 hover:text-brand-red active:scale-90 transition-all";
    btnDel.title = "Eliminar";
    btnDel.innerHTML = '<i class="fa-solid fa-trash"></i>';
    btnDel.addEventListener("click", async () => {
      if (!confirm(`¿Eliminar "${r.label}" de la lista?`)) return;
      await fetch(`/api/reminders/${encodeURIComponent(r.id)}`, { method: "DELETE" });
      renderReminders();
    });
    acciones.appendChild(btnDel);

    card.appendChild(top);
    top.appendChild(acciones);
    card.appendChild(preguntaContainer);
    card.appendChild(adelantoContainer);
    card.appendChild(historialContainer);
    remindersList.appendChild(card);
  });

  if (lista.length === 0) {
    remindersList.innerHTML = '<p class="text-sm text-slate-400">No hay pagos cargados.</p>';
  }
}

// ---------- ¿Este pago ya estaba anotado? ----------
// El servidor encontró en la caja gastos que podrían ser este mismo pago.
// Antes decidía solo y se equivocaba con nombres parecidos (tomó "banco
// mibanco Patrick" como el pago de MI BANCO); ahora se le muestra cada uno
// con su monto y su fecha para que diga cuál es, o que ninguno.
// Devuelve { decision: "ya_estaba", movimientoId } | { decision: "registrar" }
// | null si cancela.
function preguntarGastoExistente(cont, candidatos, label) {
  return new Promise((resolve) => {
    const terminar = (valor) => {
      cont.innerHTML = "";
      cont.classList.add("hidden");
      resolve(valor);
    };
    cont.innerHTML = "";
    cont.classList.remove("hidden");

    const titulo = document.createElement("p");
    titulo.className = "text-xs font-semibold text-slate-700";
    titulo.textContent =
      candidatos.length > 1
        ? `¿Ya anotaste este pago? Encontré estos gastos parecidos a "${label}":`
        : `¿Ya anotaste este pago? Encontré este gasto parecido a "${label}":`;
    cont.appendChild(titulo);

    candidatos.forEach((c) => {
      const fila = document.createElement("div");
      fila.className = "flex items-center justify-between gap-2 mt-2 rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-2";
      const texto = document.createElement("p");
      texto.className = "text-xs text-slate-700 min-w-0 break-words";
      texto.textContent = `"${c.descripcion || "sin descripción"}" · ${formatSoles(c.monto)} · ${fmtFecha(c.fecha)}${c.hora ? " " + c.hora : ""}`;
      const si = document.createElement("button");
      si.type = "button";
      si.className = "shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-brand-green text-white active:scale-95 transition-all";
      si.textContent = "Sí, es este";
      si.addEventListener("click", () => terminar({ decision: "ya_estaba", movimientoId: c.id }));
      fila.appendChild(texto);
      fila.appendChild(si);
      cont.appendChild(fila);
    });

    const botones = document.createElement("div");
    botones.className = "flex flex-wrap gap-2 mt-2";
    const no = document.createElement("button");
    no.type = "button";
    no.className = "rounded-lg px-2.5 py-1.5 text-xs font-semibold bg-white text-slate-700 border border-slate-300 active:scale-95 transition-all";
    no.textContent = candidatos.length > 1 ? "No es ninguno: regístralo aparte" : "No es ese: regístralo aparte";
    no.addEventListener("click", () => terminar({ decision: "registrar" }));
    const cancelar = document.createElement("button");
    cancelar.type = "button";
    cancelar.className = "rounded-lg px-2.5 py-1.5 text-xs text-slate-500 active:scale-95 transition-all";
    cancelar.textContent = "Cancelar";
    cancelar.addEventListener("click", () => terminar(null));
    botones.appendChild(no);
    botones.appendChild(cancelar);
    cont.appendChild(botones);
    cont.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
}

// ---------- Elegir el día del mes tocándolo ----------
// Para un pago que se repite todos los meses no hay una fecha sola, así
// que no puede salir el calendario del navegador. Pero escribir "28" en
// una cajita tampoco dice nada: no ves en qué día cae ni qué pasa en los
// meses cortos. Esta cuadrícula resuelve las dos cosas.
const newReminderDayGrid = document.getElementById("newReminderDayGrid");
const newReminderHastaCaja = document.getElementById("newReminderHastaCaja");
const newReminderDayBotones = document.getElementById("newReminderDayBotones");
const newReminderDayHint = document.getElementById("newReminderDayHint");

const DIAS_ES = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

function diasDelMes(y, mo) {
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

// En qué fecha cae la próxima vez que toca ese día del mes. Si ya pasó
// este mes, es el que viene.
function proximaVezDelDia(dia) {
  const hoy = new Date();
  let y = hoy.getFullYear();
  let mo = hoy.getMonth() + 1;
  const d = Math.min(dia, diasDelMes(y, mo));
  if (hoy.getDate() > d) {
    mo += 1;
    if (mo > 12) { mo = 1; y += 1; }
  }
  const real = Math.min(dia, diasDelMes(y, mo));
  return new Date(Date.UTC(y, mo - 1, real));
}

function pintarDiasDelMes() {
  if (!newReminderDayBotones) return;
  const elegido = Number(newReminderDay.value) || 0;
  newReminderDayBotones.innerHTML = "";

  for (let d = 1; d <= 31; d++) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = d;
    b.className =
      "rounded-lg py-1.5 text-xs font-semibold border active:scale-90 transition-all " +
      (d === elegido
        ? "bg-brand-green text-white border-brand-green"
        : "bg-white text-slate-600 border-slate-200");
    b.addEventListener("click", () => {
      newReminderDay.value = d;
      pintarDiasDelMes();
    });
    newReminderDayBotones.appendChild(b);
  }

  if (!elegido) {
    newReminderDayHint.textContent = "Toca el día en que pagas cada mes.";
    return;
  }

  const proxima = proximaVezDelDia(elegido);
  const cae = proxima.getUTCDate();
  const falta = Math.round((proxima - new Date(new Date().toDateString())) / 86400000);
  let texto =
    "El próximo cae el " + DIAS_ES[proxima.getUTCDay()] + " " +
    String(cae).padStart(2, "0") + "/" + String(proxima.getUTCMonth() + 1).padStart(2, "0") +
    (falta <= 0 ? " (hoy)" : falta === 1 ? " (mañana)" : " (en " + falta + " días)");
  // Febrero no tiene 30 ni 31: la app lo corre al último día, pero eso no
  // se decía en ningún lado.
  if (elegido > 28) {
    texto += ". En los meses cortos se paga el último día.";
  }
  newReminderDayHint.textContent = texto;
}

const DIAS_SEMANA_OPC = [
  { valor: "1", label: "Lunes" },
  { valor: "2", label: "Martes" },
  { valor: "3", label: "Miércoles" },
  { valor: "4", label: "Jueves" },
  { valor: "5", label: "Viernes" },
  { valor: "6", label: "Sábado" },
  { valor: "0", label: "Domingo" },
];

const TIPOS_PENDIENTE = [
  { valor: "semanal", label: "Cada semana" },
  { valor: "mensual_dia", label: "Cada mes, día fijo" },
  { valor: "mensual_finmes", label: "Fin de cada mes" },
  { valor: "unica", label: "Una sola vez" },
];

function abrirEditarPendiente(r) {
  const campos = [
    { id: "label", etiqueta: "Nombre", tipo: "texto", valor: r.label },
    { id: "monto", etiqueta: "Monto", tipo: "numero", valor: r.monto },
    { id: "tipo", etiqueta: "Cada cuánto", tipo: "opciones", valor: r.tipo, opciones: TIPOS_PENDIENTE },
  ];

  if (r.tipo === "semanal") {
    campos.push({ id: "dia", etiqueta: "Qué día", tipo: "opciones", valor: String(r.dia), opciones: DIAS_SEMANA_OPC });
  } else if (r.tipo === "mensual_dia") {
    campos.push({ id: "dia", etiqueta: "Qué día del mes (1 a 31)", tipo: "numero", valor: r.dia });
  } else if (r.tipo === "unica") {
    campos.push({ id: "fecha", etiqueta: "Qué día", tipo: "fecha", valor: r.fecha || "" });
  }

  // Hasta cuándo se paga: una cuota se termina, y antes había que
  // acordarse de apagarla a mano o te seguía avisando para siempre.
  if (r.tipo !== "unica") {
    campos.push({ id: "fechaFin", etiqueta: "Hasta cuándo (vacío = para siempre)", tipo: "fecha", valor: r.fechaFin || "" });
  }

  abrirHojaSimple({
    titulo: "Editar " + r.label,
    campos,
    alGuardar: async (v) => {
      if (!String(v.label || "").trim()) {
        mostrarAviso("Ponle un nombre.");
        return false;
      }
      // Cambiar de tipo deja el día o la fecha del tipo viejo sin
      // sentido: se manda lo que corresponde y el servidor limpia el resto.
      const cuerpo = { label: v.label, monto: v.monto, tipo: v.tipo, fechaFin: v.fechaFin || "" };
      if (v.tipo === "semanal" || v.tipo === "mensual_dia") {
        const dia = Number(v.dia);
        if (!dia && dia !== 0) {
          mostrarAviso("Falta el día. Si cambiaste de cada-semana a cada-mes, elige el día nuevo.");
          return false;
        }
        cuerpo.dia = dia;
      }
      if (v.tipo === "unica") {
        if (!v.fecha) {
          mostrarAviso("Falta la fecha del pago.");
          return false;
        }
        cuerpo.fecha = v.fecha;
      }

      const res = await fetch("/api/reminders/" + encodeURIComponent(r.id), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
      });
      const data = await res.json();
      if (data.error) {
        mostrarAviso(data.error);
        return false;
      }
      renderReminders();
      fetchGoalsAndProgress();
      mostrarAviso("Guardado.");
    },
    alEliminar: async () => {
      if (!confirm('¿Borrar "' + r.label + '"? Se pierde su historial de pagos.')) return;
      await fetch("/api/reminders/" + encodeURIComponent(r.id), { method: "DELETE" });
      renderReminders();
      mostrarAviso("Borrado.");
    },
  });
}

function updateNewReminderFields() {
  const tipo = newReminderTipo.value;
  newReminderWeekday.classList.toggle("hidden", tipo !== "semanal");
  newReminderDate.classList.toggle("hidden", tipo !== "unica");
  // "Hasta cuándo" solo tiene sentido en los que se repiten.
  if (newReminderHastaCaja) newReminderHastaCaja.classList.toggle("hidden", tipo === "unica");
  if (newReminderDayGrid) {
    newReminderDayGrid.classList.toggle("hidden", tipo !== "mensual_dia");
    if (tipo === "mensual_dia") pintarDiasDelMes();
  }
}

newReminderTipo.addEventListener("change", updateNewReminderFields);

addReminderBtn.addEventListener("click", async () => {
  const label = newReminderLabel.value.trim();
  const monto = newReminderMonto.value;
  const tipo = newReminderTipo.value;
  if (!label) {
    alert("Ponle un nombre al pago.");
    return;
  }
  const body = { label, monto, tipo };
  if (tipo === "semanal") body.dia = Number(newReminderWeekday.value);
  if (tipo === "mensual_dia") {
    const d = Number(newReminderDay.value);
    if (!d || d < 1 || d > 31) {
      alert("Indica un día del mes válido (1 a 31).");
      return;
    }
    body.dia = d;
  }
  if (tipo === "unica") {
    if (!newReminderDate.value) {
      alert("Elige la fecha del pago.");
      return;
    }
    body.fecha = newReminderDate.value;
  }
  if (tipo !== "unica" && newReminderHasta.value) body.fechaFin = newReminderHasta.value;
  try {
    await fetch("/api/reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    newReminderLabel.value = "";
    newReminderMonto.value = "";
    newReminderDay.value = "";
    newReminderDate.value = "";
    newReminderHasta.value = "";
    pintarDiasDelMes();
    renderReminders();
  } catch (err) {
    console.error("No se pudo agregar el recordatorio:", err);
  }
});

// ---------- Historial de pagos marcados (¿quedaron registrados?) ----------
const historialPagosList = document.getElementById("historialPagosList");
const historialPagosEmpty = document.getElementById("historialPagosEmpty");

// Qué pasó con el gasto de ese pago, según por dónde se marcó.
function textoDetallePago(p) {
  let base;
  if (p.origen === "grupo") base = "lo escribiste en el grupo y marqué el pendiente solo";
  else if (p.registrado) base = "se registró en la caja";
  else base = `ya estaba registrado${p.gastoExistente ? ` como "${p.gastoExistente}"` : ""}`;
  const cuota = p.vence ? `cuota del ${fmtFecha(p.vence)}` : "";
  const extra = [];
  if (p.abono) extra.push("abono (pago a medias)");
  if (p.adelantado) extra.push("pagada por adelantado");
  if (p.cuotasLote > 1) extra.push(`parte de un pago de ${p.cuotasLote} cuotas por ${formatSoles(p.montoLote)}`);
  return [cuota, ...extra, base].filter(Boolean).join(" · ");
}

// El panel para adelantar: cuántas cuotas, qué fechas cubre y por cuánto.
function armarAdelanto(cont, r) {
  cont.innerHTML = "";
  const siguientes = r.siguientes || [];
  const unica = r.tipo === "unica";
  let elegidas = 1;

  const titulo = document.createElement("p");
  titulo.className = "text-xs font-semibold text-slate-700";
  titulo.textContent = unica ? "Pagar por adelantado" : "¿Cuántas cuotas adelantas?";
  cont.appendChild(titulo);

  const opciones = document.createElement("div");
  opciones.className = "flex flex-wrap gap-1.5 mt-2";
  const resumen = document.createElement("p");
  resumen.className = "text-xs text-slate-500 mt-2";
  const fila = document.createElement("div");
  fila.className = "flex gap-2 mt-2";
  const monto = document.createElement("input");
  monto.type = "number";
  monto.inputMode = "decimal";
  monto.min = "0";
  monto.step = "any";
  monto.className = "flex-1 min-w-0 bg-white rounded-xl px-3 py-2 text-sm border border-slate-200";
  const confirmar = document.createElement("button");
  confirmar.className = "shrink-0 rounded-xl px-4 py-2 text-sm font-semibold bg-brand-green text-white active:scale-95 transition-all";
  confirmar.textContent = "Confirmar";
  const msg = document.createElement("p");
  msg.className = "hidden text-xs mt-2";
  const pregunta = document.createElement("div");
  pregunta.className = "hidden mt-3";
  let montoTocado = false;
  monto.addEventListener("input", () => { montoTocado = true; });

  const fechasTexto = (lista) => {
    const f = lista.map(fmtFecha);
    return f.length > 1 ? f.slice(0, -1).join(", ") + " y " + f[f.length - 1] : f[0] || "";
  };

  function pintar() {
    opciones.innerHTML = "";
    if (!unica) {
      const valores = [1, 2, 3, 4].filter((n) => n <= siguientes.length);
      const conFinDeMes = r.hastaFinDeMes > 0 && !valores.includes(r.hastaFinDeMes);
      valores.forEach((n) => opciones.appendChild(chip(String(n), n)));
      if (conFinDeMes) opciones.appendChild(chip("Hasta fin de mes (" + r.hastaFinDeMes + ")", r.hastaFinDeMes));
    }
    const cubre = siguientes.slice(0, elegidas);
    const total = Math.round((Number(r.monto) || 0) * cubre.length * 100) / 100;
    resumen.textContent = unica
      ? "Vence el " + fmtFecha(cubre[0]) + " · " + formatSoles(total)
      : "Cubre: " + fechasTexto(cubre) + " · Total " + formatSoles(total);
    if (!montoTocado) monto.value = total;
  }

  function chip(texto, n) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = texto;
    b.className =
      "rounded-lg px-3 py-1.5 text-xs font-semibold border active:scale-95 transition-all " +
      (n === elegidas ? "bg-brand-green text-white border-brand-green" : "bg-white text-slate-600 border-slate-200");
    b.addEventListener("click", () => {
      elegidas = n;
      montoTocado = false;
      pintar();
    });
    return b;
  }

  confirmar.addEventListener("click", async () => {
    const m = parseFloat(monto.value);
    if (!Number.isFinite(m) || m <= 0) {
      msg.className = "text-xs mt-2 text-brand-red";
      msg.textContent = "Escribe cuánto pagaste.";
      return;
    }
    confirmar.disabled = true;
    try {
      const enviar = async (extra) => {
        const res = await fetch(`/api/reminders/${encodeURIComponent(r.id)}/adelantar`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cuotas: elegidas, monto: m, ...extra }),
        });
        const d = await res.json();
        if (!res.ok) throw new Error(d.error || "No se pudo guardar.");
        return d;
      };
      let d = await enviar({});
      if (d.preguntar) {
        const eleccion = await preguntarGastoExistente(pregunta, d.candidatos, r.label);
        if (!eleccion) {
          confirmar.disabled = false;
          return;
        }
        d = await enviar(eleccion);
      }
      const caja = d.registrado
        ? "Registré el gasto de " + formatSoles(m) + " en tu caja."
        : "Quedó con el gasto que ya estaba anotado, no lo dupliqué.";
      alert("Listo: pagaste " + (d.ciclos.length > 1 ? d.ciclos.length + " cuotas" : "la cuota") + " de " + r.label + ". " + caja);
      renderReminders();
      renderHistorialPagos();
      fetchCashboxToday();
      if (typeof fetchGoalsAndProgress === "function") fetchGoalsAndProgress();
    } catch (err) {
      msg.className = "text-xs mt-2 text-brand-red";
      msg.textContent = err.message;
      confirmar.disabled = false;
    }
  });

  cont.appendChild(opciones);
  cont.appendChild(resumen);
  const etiqueta = document.createElement("p");
  etiqueta.className = "text-[11px] text-slate-400 mt-2";
  etiqueta.textContent = "Lo que pagaste (S/):";
  cont.appendChild(etiqueta);
  fila.appendChild(monto);
  fila.appendChild(confirmar);
  cont.appendChild(fila);
  cont.appendChild(msg);
  cont.appendChild(pregunta);
  pintar();
}

// ---------- Deshacer cualquier pago de "Pagos que marcaste" ----------
// (el ↺ de cada pendiente solo deshace el último, y solo mientras no vence).
// Ver reminders.deshacerPago: si después hubo otros pagos del mismo
// pendiente, se deshacen también, porque MORA lleva los pagos en orden.
function describirLotePago(l) {
  const cuotas =
    l.cuotas > 1
      ? `${l.cuotas} cuotas (${l.vences.map(fmtFecha).join(", ")})`
      : l.vences[0]
      ? `cuota del ${fmtFecha(l.vences[0])}`
      : "el pago";
  return `• ${fmtFecha(l.fecha)}: ${cuotas} por ${formatSoles(l.monto)}`;
}

async function deshacerPagoDelHistorial(lote) {
  let previa;
  try {
    const res = await fetch(`/api/reminders/pagos/${encodeURIComponent(lote)}`);
    previa = await res.json();
    if (!res.ok) {
      alert(previa.error || "Ese pago ya no está en el historial.");
      renderHistorialPagos();
      return;
    }
  } catch (err) {
    alert("No se pudo cargar ese pago.");
    return;
  }

  const todos = [previa.este, ...previa.posteriores];
  let mensaje = `¿Deshacer este pago de "${previa.label}"?\n\n${describirLotePago(previa.este)}`;
  if (previa.posteriores.length) {
    mensaje +=
      `\n\nTambién se deshacen los que pagaste DESPUÉS de "${previa.label}" (MORA lleva los pagos en orden, no puede quedar uno salteado):\n` +
      previa.posteriores.map(describirLotePago).join("\n");
  }
  const totalCuotas = todos.reduce((s, l) => s + (l.cuotas || 1), 0);
  mensaje += previa.existe
    ? totalCuotas > 1
      ? "\n\nEsas cuotas vuelven a quedar pendientes."
      : "\n\nEsa cuota vuelve a quedar pendiente."
    : "\n\nEse pendiente ya no existe: solo se saca del historial.";
  if (todos.some((l) => !l.gastoDeMora)) {
    mensaje += "\nLo que escribiste en el grupo (o que ya estaba en la caja) se queda en tu caja.";
  }
  if (!confirm(mensaje)) return;

  const deMora = todos.filter((l) => l.gastoDeMora);
  let borrarGasto = false;
  if (deMora.length) {
    const total = deMora.reduce((s, l) => s + Number(l.monto || 0), 0);
    borrarGasto = confirm(
      `Ese pago lo anotó MORA en tu caja como gasto (${formatSoles(total)}), cuando tocaste "Ya pagué".\n\n` +
        "¿También lo borro de la caja?\n\nAceptar: sí, bórralo.\nCancelar: déjalo en la caja."
    );
  }

  let hecho;
  try {
    const res = await fetch(`/api/reminders/pagos/${encodeURIComponent(lote)}/deshacer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ borrarGasto }),
    });
    hecho = await res.json();
    if (!res.ok) throw new Error(hecho.error || "No se pudo deshacer.");
  } catch (err) {
    alert(err.message || "No se pudo deshacer.");
    return;
  }

  let resumen = hecho.deshechos.length > 1 ? `Listo: se deshicieron ${hecho.deshechos.length} pagos de "${hecho.label}".` : `Listo: se deshizo el pago de "${hecho.label}".`;
  if (hecho.gastosBorrados.length) resumen += `\nY se borró de la caja: ${hecho.gastosBorrados.map(formatSoles).join(", ")}.`;
  if (hecho.gastosNoEncontrados.length) {
    resumen += `\nNo encontré en la caja el gasto de ${hecho.gastosNoEncontrados.map(formatSoles).join(", ")}: si sigue ahí, bórralo desde Movimientos.`;
  }
  alert(resumen);
  renderReminders();
  renderHistorialPagos();
  if (hecho.gastosBorrados.length && typeof refrescarPorMovimiento === "function") refrescarPorMovimiento();
  else if (typeof fetchGoalsAndProgress === "function") fetchGoalsAndProgress();
}

function botonDeshacerPago(p) {
  if (!p.lote) return null; // pagos viejos, de antes de guardar cómo estaba todo: no se pueden
  const b = document.createElement("button");
  b.className =
    "shrink-0 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold bg-white border border-slate-200 text-slate-600 active:scale-95 transition-all";
  b.innerHTML = '<i class="fa-solid fa-rotate-left"></i> Deshacer';
  b.title = "Deshacer este pago";
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    deshacerPagoDelHistorial(p.lote);
  });
  return b;
}

async function renderHistorialPagos() {
  let data;
  try {
    const res = await fetch("/api/reminders/historial");
    data = await res.json();
  } catch (err) {
    historialPagosList.innerHTML = '<p class="text-sm text-slate-400">No se pudo cargar.</p>';
    return;
  }
  const lista = data.historial || [];
  historialPagosList.innerHTML = "";
  historialPagosEmpty.classList.toggle("hidden", lista.length > 0);

  lista.forEach((p) => {
    const card = document.createElement("div");
    card.className = "rounded-xl border p-3 " + (p.registrado ? "bg-emerald-50 border-emerald-200" : "bg-white border-slate-200");

    const titulo = document.createElement("p");
    titulo.className = "text-sm font-semibold text-slate-800 break-words";
    titulo.textContent = `${p.label} · ${formatSoles(p.monto)}`;

    const detalle = document.createElement("p");
    detalle.className = "text-xs mt-0.5 " + (p.registrado ? "text-emerald-700" : "text-slate-400");
    detalle.textContent = `${fmtFecha(p.fecha)} ${p.hora} · ${textoDetallePago(p)}`;

    const fila = document.createElement("div");
    fila.className = "flex items-start justify-between gap-2";
    const textos = document.createElement("div");
    textos.className = "min-w-0";
    textos.appendChild(titulo);
    textos.appendChild(detalle);
    fila.appendChild(textos);
    const deshacer = botonDeshacerPago(p);
    if (deshacer) fila.appendChild(deshacer);
    card.appendChild(fila);
    historialPagosList.appendChild(card);
  });
}

// Historial de UN pago (se despliega dentro de su propia tarjeta): cada vez
// que se pagó, con fecha, hora y monto.
async function renderHistorialDePago(container, id) {
  let lista;
  try {
    const res = await fetch(`/api/reminders/historial?id=${encodeURIComponent(id)}`);
    const data = await res.json();
    lista = data.historial || [];
  } catch (err) {
    container.innerHTML = '<p class="text-xs text-slate-400">No se pudo cargar el historial.</p>';
    return;
  }

  container.innerHTML = "";
  if (lista.length === 0) {
    const vacio = document.createElement("p");
    vacio.className = "text-xs text-slate-400 text-center py-2";
    vacio.textContent = "Todavía no hay pagos registrados de este pendiente.";
    container.appendChild(vacio);
    return;
  }

  lista.forEach((p) => {
    const row = document.createElement("div");
    row.className = "rounded-lg px-3 py-2 text-xs bg-slate-50 border border-slate-100";

    const linea1 = document.createElement("p");
    linea1.className = "font-semibold text-slate-800";
    linea1.textContent = `${formatSoles(p.monto)} · ${fmtFecha(p.fecha)} ${p.hora}`;

    const linea2 = document.createElement("p");
    linea2.className = "text-slate-400 break-words";
    linea2.textContent = textoDetallePago(p);

    const fila = document.createElement("div");
    fila.className = "flex items-start justify-between gap-2";
    const textos = document.createElement("div");
    textos.className = "min-w-0";
    textos.appendChild(linea1);
    textos.appendChild(linea2);
    fila.appendChild(textos);
    const deshacer = botonDeshacerPago(p);
    if (deshacer) fila.appendChild(deshacer);
    row.appendChild(fila);
    container.appendChild(row);
  });
}

// ---------- Tareas (pendientes sueltos sin monto, avisan cada 30 min) ----------
const tasksList = document.getElementById("tasksList");
const tasksEmpty = document.getElementById("tasksEmpty");
const newTaskTexto = document.getElementById("newTaskTexto");
const addTaskBtn = document.getElementById("addTaskBtn");

async function renderTasks() {
  let data;
  try {
    const res = await fetch("/api/tasks");
    data = await res.json();
  } catch (err) {
    tasksList.innerHTML = '<p class="text-sm text-slate-400">No se pudo cargar.</p>';
    return;
  }
  const lista = data.tasks || [];
  tasksList.innerHTML = "";
  tasksEmpty.classList.toggle("hidden", lista.length > 0);

  lista.forEach((t) => {
    const card = document.createElement("div");
    card.className = "rounded-xl border p-3 flex items-start justify-between gap-2 " + (t.confirmado ? "bg-slate-50 border-slate-200 opacity-70" : "bg-red-50 border-red-200");

    const info = document.createElement("div");
    info.className = "min-w-0";
    const texto = document.createElement("p");
    texto.className = "text-sm font-semibold text-slate-800 break-words" + (t.confirmado ? " line-through" : "");
    texto.textContent = t.texto;
    const meta = document.createElement("p");
    meta.className = "text-xs text-slate-400 mt-0.5";
    meta.textContent = t.confirmado ? "Hecha" : `Pendiente desde ${fmtFecha(t.creado)} · avisa cada 30 min`;
    info.appendChild(texto);
    info.appendChild(meta);

    const acciones = document.createElement("div");
    acciones.className = "flex items-center gap-1 shrink-0";

    const btnToggle = document.createElement("button");
    btnToggle.className = "rounded-lg px-2.5 py-1.5 text-xs font-semibold active:scale-95 transition-all whitespace-nowrap " + (t.confirmado ? "bg-slate-100 text-slate-500" : "bg-brand-green text-white");
    btnToggle.textContent = t.confirmado ? "↺ Reabrir" : "✓ Hecha";
    btnToggle.addEventListener("click", async () => {
      await fetch(`/api/tasks/${encodeURIComponent(t.id)}/${t.confirmado ? "reabrir" : "confirmar"}`, { method: "POST" });
      renderTasks();
    });
    acciones.appendChild(btnToggle);

    const btnEdit = document.createElement("button");
    btnEdit.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 active:scale-90 transition-all";
    btnEdit.title = "Editar";
    btnEdit.innerHTML = '<i class="fa-solid fa-pen"></i>';
    btnEdit.addEventListener("click", async () => {
      const nuevoTexto = prompt("Editar tarea:", t.texto);
      if (nuevoTexto === null || !nuevoTexto.trim()) return;
      await fetch(`/api/tasks/${encodeURIComponent(t.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texto: nuevoTexto }),
      });
      renderTasks();
    });
    acciones.appendChild(btnEdit);

    const btnDel = document.createElement("button");
    btnDel.className = "w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-red-50 hover:text-brand-red active:scale-90 transition-all";
    btnDel.title = "Eliminar";
    btnDel.innerHTML = '<i class="fa-solid fa-trash"></i>';
    btnDel.addEventListener("click", async () => {
      if (!confirm(`¿Eliminar "${t.texto}"?`)) return;
      await fetch(`/api/tasks/${encodeURIComponent(t.id)}`, { method: "DELETE" });
      renderTasks();
    });
    acciones.appendChild(btnDel);

    card.appendChild(info);
    card.appendChild(acciones);
    tasksList.appendChild(card);
  });
}

addTaskBtn.addEventListener("click", async () => {
  const texto = newTaskTexto.value.trim();
  if (!texto) return;
  try {
    await fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ texto }),
    });
    newTaskTexto.value = "";
    renderTasks();
  } catch (err) {
    console.error("No se pudo agregar la tarea:", err);
  }
});

const statDeudasTotal = document.getElementById("statDeudasTotal");
const statFaltanteTotal = document.getElementById("statFaltanteTotal");

const irAAjustesBtn = document.getElementById("irAAjustesBtn");
if (irAAjustesBtn) irAAjustesBtn.addEventListener("click", () => irAPanel("financeTabAjustes"));

const financeTabButtons = document.querySelectorAll(".finance-tab-btn");
const financeTabPanels = document.querySelectorAll(".finance-tab-panel");

function showFinanceTab(tabId, { refresco = false } = {}) {
  if (!refresco && typeof contarUsoSeccion === "function") contarUsoSeccion(tabId);
  financeTabButtons.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.financeTab === tabId);
  });
  financeTabPanels.forEach((panel) => {
    panel.classList.toggle("hidden", panel.id !== tabId);
  });
  if (tabId === "financeTabResumen") {
    fetchCashboxToday();
    fetchFinanceSummaryExtras();
    fetchGoalsAndProgress();
    fetchLugares();
  } else if (tabId === "financeTabMovimientos") {
    fetchDailyHistory();
    fetchMovimientos();
  } else if (tabId === "financeTabDeudas") {
    fetchDebts();
  } else if (tabId === "financeTabFaltantes") {
    fetchShortfalls();
  } else if (tabId === "financeTabLocales") {
    fetchLocales();
  } else if (tabId === "financeTabCuentas") {
    fetchAccountNames();
    fetchAccountEntries();
  } else if (tabId === "financeTabGraficos") {
    fetchGraficos();
  } else if (tabId === "financeTabMetas") {
    fetchGoalsAndProgress();
    fetchProductionGoals();
  } else if (tabId === "financeTabPresupuesto") {
    fetchBudgetCategories();
    fetchScheduledExpenses();
  } else if (tabId === "financeTabAna") {
    fetchCustodias();
  } else if (tabId === "financeTabConsultas") {
    fetchQueryIntents();
  } else if (tabId === "financeTabTodo") {
    renderTodo();
  } else if (tabId === "financeTabGuia") {
    renderGuia();
  } else if (tabId === "financeTabPrecios") {
    fetchPrices();
  } else if (tabId === "financeTabPrestamos") {
    fetchPrestamos();
  } else if (tabId === "financeTabCalendario") {
    fetchCalendario(calMes);
  } else if (tabId === "financeTabHormiga") {
    prepararHormiga();
  } else if (tabId === "financeTabAhorrado") {
    fetchAhorrado(ahorradoMes);
  } else if (tabId === "financeTabBitacora") {
    fetchBitacora();
  } else if (tabId === "financeTabAjustes") {
    fetchLugares();
  }
}

financeTabButtons.forEach((btn) => {
  btn.addEventListener("click", () => showFinanceTab(btn.dataset.financeTab));
});

async function fetchFinanceSummaryExtras() {
  try {
    const [debtsRes, shortfallsRes] = await Promise.all([
      fetch("/api/finance/debts"),
      fetch("/api/finance/shortfalls"),
    ]);
    const debtsData = await debtsRes.json();
    const shortfallsData = await shortfallsRes.json();
    const totalDeudas = (debtsData.deudas || []).reduce((sum, d) => sum + Math.max(d.saldo, 0), 0);
    statDeudasTotal.textContent = formatSoles(totalDeudas);
    statFaltanteTotal.textContent = formatSoles(shortfallsData.total || 0);
  } catch (err) {
    console.error("No se pudo obtener el resumen de deudas/faltantes:", err);
  }
}

// ---------- Finanzas: Historial diario (un resumen por día, editable) ----------
const dailyHistoryList = document.getElementById("dailyHistoryList");
const dailyHistoryMoreBtn = document.getElementById("dailyHistoryMoreBtn");
const DAILY_HISTORY_PAGE = 5;

let dailyHistoryDias = [];
let dailyHistoryMostrarTodos = false;

function buildDailyHistoryRow(d) {
  const row = document.createElement("div");
  row.className = "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs bg-white border border-slate-100";

  const info = document.createElement("div");
  info.className = "min-w-0";
  const linea1 = document.createElement("p");
  linea1.className = "font-semibold text-slate-800";
  linea1.textContent = d.cerrado ? d.fecha : `${d.fecha} (hoy, en curso)`;
  const linea2 = document.createElement("p");
  linea2.className = "text-slate-500";
  linea2.textContent = `✅ ${formatSoles(d.ganancias)}  📉 ${formatSoles(d.gastos)}  🧮 ${formatSoles(d.caja)}  💵 ${formatSoles(d.esperado)}`;
  info.appendChild(linea1);
  info.appendChild(linea2);
  row.appendChild(info);

  if (d.cerrado) {
    const editBtn = document.createElement("button");
    editBtn.innerHTML = '<i class="fa-solid fa-pen text-slate-400"></i>';
    editBtn.className = "w-7 h-7 shrink-0 flex items-center justify-center";
    editBtn.addEventListener("click", async () => {
      const nuevaGananciaStr = prompt(`Ganancias del ${d.fecha}:`, d.ganancias);
      if (nuevaGananciaStr === null) return;
      const nuevoGastoStr = prompt(`Gastos del ${d.fecha}:`, d.gastos);
      if (nuevoGastoStr === null) return;
      const nuevaCajaStr = prompt(`Caja inicial del ${d.fecha}:`, d.caja);
      if (nuevaCajaStr === null) return;
      const resCierre = await fetch(`/api/finance/cierres/${d.fecha}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ganancias: parseFloat(nuevaGananciaStr) || 0,
          gastos: parseFloat(nuevoGastoStr) || 0,
          caja: parseFloat(nuevaCajaStr) || 0,
        }),
      });
      const corregido = await resCierre.json().catch(() => ({}));
      await fetchDailyHistory();
      fetchCashboxToday();
      const efecto = textoEfectoHoy(corregido.efectivoHoy);
      if (efecto) mostrarAviso("Día corregido." + efecto);
    });
    row.appendChild(editBtn);
  }

  return row;
}

function renderDiasList() {
  dailyHistoryList.innerHTML = "";
  const visibles = dailyHistoryMostrarTodos ? dailyHistoryDias : dailyHistoryDias.slice(0, DAILY_HISTORY_PAGE);
  visibles.forEach((d) => dailyHistoryList.appendChild(buildDailyHistoryRow(d)));

  const hayMas = dailyHistoryDias.length > DAILY_HISTORY_PAGE;
  dailyHistoryMoreBtn.classList.toggle("hidden", !hayMas || dailyHistoryMostrarTodos);
}

dailyHistoryMoreBtn.addEventListener("click", () => {
  dailyHistoryMostrarTodos = true;
  renderDiasList();
});

async function fetchDailyHistory() {
  try {
    const res = await fetch("/api/finance/history");
    const data = await res.json();
    const dias = (data.cierres || []).slice().reverse().map((c) => ({ ...c, cerrado: true }));
    if (data.hoy && data.hoy.fecha) dias.unshift({ ...data.hoy, cerrado: false });
    dailyHistoryDias = dias;
    dailyHistoryMostrarTodos = false;
    renderDiasList();
  } catch (err) {
    console.error("No se pudo obtener el historial diario:", err);
  }
}

// ---------- Finanzas: Movimientos (editar/eliminar/agregar, con filtros) ----------
const movFiltroDesde = document.getElementById("movFiltroDesde");
const movFiltroHasta = document.getElementById("movFiltroHasta");
const movFiltroTipo = document.getElementById("movFiltroTipo");
const movFiltroTexto = document.getElementById("movFiltroTexto");
const movimientosList = document.getElementById("movimientosList");
const movimientosEmpty = document.getElementById("movimientosEmpty");
const movNuevoTipo = document.getElementById("movNuevoTipo");
const movNuevoMonto = document.getElementById("movNuevoMonto");
const movNuevoDescripcion = document.getElementById("movNuevoDescripcion");
const movNuevoFecha = document.getElementById("movNuevoFecha");
const addMovimientoBtn = document.getElementById("addMovimientoBtn");

let movimientosData = [];
let categoriasParaSelector = [];

// Crea un <select> para asignar/mover la categoría de un gasto puntual.
// Se usa tanto en Movimientos como en Presupuesto > Ver gastos.
function crearSelectorCategoria(categoriaActualId, movId, categorias, onCambiado) {
  const select = document.createElement("select");
  select.className = "w-full bg-white rounded-lg px-2 py-1.5 text-xs border border-slate-200";
  categorias.forEach((c) => {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = c.label;
    if (c.id === categoriaActualId) opt.selected = true;
    select.appendChild(opt);
  });
  const optNueva = document.createElement("option");
  optNueva.value = "__nueva__";
  optNueva.textContent = "+ Categoría nueva...";
  select.appendChild(optNueva);

  select.addEventListener("change", async () => {
    let destino = select.value;
    if (destino === "__nueva__") {
      const nombre = prompt("Nombre de la categoría nueva:");
      if (!nombre || !nombre.trim()) {
        select.value = categoriaActualId;
        return;
      }
      const creada = await fetch("/api/budget/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: nombre.trim(), keywords: [], tipo: "limite" }),
      }).then((r) => r.json());
      if (!creada.categoria) {
        select.value = categoriaActualId;
        return;
      }
      destino = creada.categoria.id;
    }
    await fetch(`/api/finance/movements/${movId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categoriaId: destino }),
    });
    if (onCambiado) await onCambiado();
  });

  return select;
}

// Igual que el selector de categorias pero del lado de las ganancias:
// de donde vino esa plata. Se mantiene aparte del local, que dice que
// restaurante dio el pedido.
let fuentesCache = [];

function crearSelectorFuente(fuenteActualId, movId, fuentes, onCambiado) {
  const select = document.createElement("select");
  select.className = "w-full bg-white rounded-lg px-2 py-1.5 text-xs border border-slate-200";
  fuentes.forEach((f) => {
    const opt = document.createElement("option");
    opt.value = f.id;
    opt.textContent = f.label;
    if (f.id === fuenteActualId) opt.selected = true;
    select.appendChild(opt);
  });
  const optNueva = document.createElement("option");
  optNueva.value = "__nueva__";
  optNueva.textContent = "+ Fuente nueva...";
  select.appendChild(optNueva);

  select.addEventListener("change", async () => {
    let destino = select.value;
    if (destino === "__nueva__") {
      const nombre = prompt("¿De dónde viene esta ganancia? (ej: Otro trabajo)");
      if (!nombre || !nombre.trim()) {
        select.value = fuenteActualId;
        return;
      }
      const creada = await fetch("/api/finance/fuentes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: nombre.trim(), keywords: [] }),
      }).then((r) => r.json());
      if (!creada.fuente) {
        select.value = fuenteActualId;
        return;
      }
      destino = creada.fuente.id;
      await cargarFuentes();
    }
    await fetch(`/api/finance/movements/${movId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fuenteId: destino }),
    });
    if (onCambiado) await onCambiado();
  });

  return select;
}

function tipoLabel(tipo) {
  if (tipo === "ganancia") return "Ganancia";
  if (tipo === "gasto") return "Gasto";
  if (tipo === "caja") return "Conteo de caja";
  return tipo;
}

// ---------- Deslizar una fila ----------
// En el celular, tocar un lapicito de 7 milimetros con el dedo es
// dificil. Deslizando la fila a la izquierda se borra y a la derecha se
// abre para editar; los botones siguen ahi para quien prefiera tocarlos.
//
// Solo se toma el gesto cuando es mas horizontal que vertical, si no
// secuestraria el scroll de la pagina.
const DESLIZ_MINIMO = 70;

function habilitarDeslizar(fila, { alBorrar, alEditar }) {
  let x0 = 0;
  let y0 = 0;
  let horizontal = null;

  fila.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      x0 = e.touches[0].clientX;
      y0 = e.touches[0].clientY;
      horizontal = null;
      fila.style.transition = "";
    },
    { passive: true }
  );

  fila.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - x0;
      const dy = e.touches[0].clientY - y0;
      if (horizontal === null) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        horizontal = Math.abs(dx) > Math.abs(dy);
      }
      if (!horizontal) return;
      fila.style.transform = "translateX(" + dx + "px)";
      fila.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / 260));
    },
    { passive: true }
  );

  fila.addEventListener("touchend", (e) => {
    const suelto = (e.changedTouches && e.changedTouches[0]) || null;
    const dx = suelto ? suelto.clientX - x0 : 0;
    fila.style.transition = "transform .18s ease, opacity .18s ease";
    fila.style.transform = "";
    fila.style.opacity = "";
    if (!horizontal) return;
    if (dx <= -DESLIZ_MINIMO && typeof alBorrar === "function") alBorrar();
    else if (dx >= DESLIZ_MINIMO && typeof alEditar === "function") alEditar();
  });
}

async function refrescarPorMovimiento() {
  await fetchMovimientos();
  await fetchCashboxToday();
  await fetchDailyHistory();
  fetchGoalsAndProgress();
}

// ---------- Varios movimientos de una sola vez ----------
// Corregir 20 gastos mal clasificados era abrir 20 veces la misma
// pantalla. Con "Seleccionar" aparecen las casillas: se marcan los que
// haga falta y se los mueve de categoria/fuente o se los borra de una.
const movSeleccionBtn = document.getElementById("movSeleccionBtn");
const movSeleccionBarra = document.getElementById("movSeleccionBarra");
const movSeleccionCuenta = document.getElementById("movSeleccionCuenta");
const movSeleccionTodos = document.getElementById("movSeleccionTodos");
const movSeleccionMover = document.getElementById("movSeleccionMover");
const movSeleccionBorrar = document.getElementById("movSeleccionBorrar");

let modoSeleccion = false;
let seleccionados = new Set();
// Lo ultimo que se vio en pantalla, para "Todos" y para saber si lo
// marcado son gastos o ganancias.
let movimientosVisibles = [];

function pintarBarraSeleccion() {
  if (!movSeleccionBarra) return;
  movSeleccionBarra.classList.toggle("hidden", !modoSeleccion);
  movSeleccionBarra.classList.toggle("flex", modoSeleccion);
  movSeleccionBtn.innerHTML = modoSeleccion
    ? '<i class="fa-solid fa-xmark"></i> Listo'
    : '<i class="fa-solid fa-check-double"></i> Seleccionar';
  const n = seleccionados.size;
  movSeleccionCuenta.textContent = n === 1 ? "1 marcado" : n + " marcados";
  movSeleccionMover.disabled = n === 0;
  movSeleccionBorrar.disabled = n === 0;
  movSeleccionMover.style.opacity = n === 0 ? "0.4" : "";
  movSeleccionBorrar.style.opacity = n === 0 ? "0.4" : "";
  const todosMarcados = movimientosVisibles.length > 0 && n === movimientosVisibles.length;
  movSeleccionTodos.textContent = todosMarcados ? "Ninguno" : "Todos";
}

function salirDeSeleccion() {
  modoSeleccion = false;
  seleccionados.clear();
  renderMovimientos();
}

// A donde se mueve lo marcado depende de que se marco: los gastos van a
// una categoria y las ganancias a una fuente. Mezclar las dos cosas no
// tiene un destino unico, asi que se avisa.
async function moverSeleccionados() {
  const marcados = movimientosVisibles.filter((m) => seleccionados.has(m.id));
  if (marcados.length === 0) return;

  const tipos = new Set(marcados.map((m) => m.tipo));
  if (tipos.size > 1) {
    mostrarAviso("Marcaste gastos y ganancias juntos: muévelos por separado.");
    return;
  }
  const tipo = marcados[0].tipo;
  if (tipo === "caja") {
    mostrarAviso("Un conteo de caja no se mueve de categoría.");
    return;
  }

  if (tipo === "ganancia" && !fuentesCache.length) await cargarFuentes();
  const lista = tipo === "gasto" ? categoriasParaSelector : fuentesCache;
  if (!lista.length) {
    mostrarAviso("Todavía no tienes a dónde moverlos.");
    return;
  }

  abrirHojaSimple({
    titulo: "Mover " + marcados.length + (marcados.length === 1 ? " movimiento" : " movimientos"),
    campos: [
      {
        id: "destino",
        etiqueta: tipo === "gasto" ? "Categoría" : "De dónde vino",
        tipo: "opciones",
        valor: lista[0].id,
        opciones: lista.map((c) => ({ valor: c.id, label: c.label })),
      },
    ],
    alGuardar: async (v) => {
      const cambios = tipo === "gasto" ? { categoriaId: v.destino } : { fuenteId: v.destino };
      const res = await fetch("/api/finance/movements/lote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: marcados.map((m) => m.id), accion: "editar", cambios }),
      });
      const data = await res.json();
      seleccionados.clear();
      modoSeleccion = false;
      await refrescarPorMovimiento();
      mostrarAviso("Moví " + (data.tocados || 0) + ".");
    },
  });
}

// Borrar en lote, con vuelta atras: el servidor devuelve copia de lo que
// borro y el aviso ofrece devolverlo por unos segundos.
async function borrarSeleccionados() {
  const ids = movimientosVisibles.filter((m) => seleccionados.has(m.id)).map((m) => m.id);
  if (ids.length === 0) return;
  if (!confirm("¿Eliminar " + ids.length + (ids.length === 1 ? " movimiento?" : " movimientos?"))) return;

  const res = await fetch("/api/finance/movements/lote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, accion: "borrar" }),
  });
  const data = await res.json();
  const borrados = data.borrados || [];

  seleccionados.clear();
  modoSeleccion = false;
  await refrescarPorMovimiento();

  mostrarAviso("Eliminé " + borrados.length + "." + textoEfectoHoy(data.efectivoHoy), {
    label: "Deshacer",
    hacer: async () => {
      const resDevueltos = await fetch("/api/finance/movements/lote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion: "restaurar", movimientos: borrados }),
      });
      const devueltos = await resDevueltos.json().catch(() => ({}));
      await refrescarPorMovimiento();
      mostrarAviso("Los devolví." + textoEfectoHoy(devueltos.efectivoHoy));
    },
  });
}

if (movSeleccionBtn) {
  movSeleccionBtn.addEventListener("click", () => {
    modoSeleccion = !modoSeleccion;
    if (!modoSeleccion) seleccionados.clear();
    renderMovimientos();
  });
  movSeleccionTodos.addEventListener("click", () => {
    const todosMarcados = movimientosVisibles.length > 0 && seleccionados.size === movimientosVisibles.length;
    seleccionados = todosMarcados ? new Set() : new Set(movimientosVisibles.map((m) => m.id));
    renderMovimientos();
  });
  movSeleccionMover.addEventListener("click", moverSeleccionados);
  movSeleccionBorrar.addEventListener("click", borrarSeleccionados);
}

// Lo que el buscador lee de cada registro (ver buscador.js).
function leerRegistro(m) {
  return { texto: `${m.descripcion || ""} ${tipoLabel(m.tipo)}`, monto: m.monto, fecha: m.fecha, hora: m.hora, tipo: m.tipo };
}

// Cuánto suman los encontrados: "8 encontrados · gastos S/ 155.10 · ganancias S/ 49.90".
function textoTotales(t) {
  const partes = [`${t.cantidad} ${t.cantidad === 1 ? "encontrado" : "encontrados"}`];
  if (t.gastos) partes.push(`gastos ${formatSoles(t.gastos)}`);
  if (t.ganancias) partes.push(`ganancias ${formatSoles(t.ganancias)}`);
  if (t.otros) partes.push(`otros ${formatSoles(t.otros)}`);
  return partes.join(" · ");
}

// Cuántos "más lejanos" se ven (el botón suma de a 30). Vuelve a 0 al
// cambiar lo que se busca.
let movLejanosVisibles = 0;
const MOV_LEJANOS_DE_A = 30;
const movBusquedaInfo = document.getElementById("movBusquedaInfo");
const movVerLejanosBtn = document.getElementById("movVerLejanosBtn");

function renderMovimientos() {
  const desde = movFiltroDesde.value;
  const hasta = movFiltroHasta.value;
  const tipo = movFiltroTipo.value;
  const texto = movFiltroTexto.value.trim();

  const base = movimientosData.filter((m) => {
    if (desde && m.fecha < desde) return false;
    if (hasta && m.fecha > hasta) return false;
    if (tipo && m.tipo !== tipo) return false;
    return true;
  });

  // Con algo escrito, el buscador decide qué sale y en qué orden: un
  // número trae primero el monto exacto y después los más parecidos
  // (antes "50" traía 150, 250, 5000… por fecha). Sin nada, todo, lo más
  // nuevo primero.
  const diferencias = new Map();
  let filtrados;
  let lejanos = [];
  if (texto && window.Buscador) {
    const r = Buscador.buscar(base, texto, { leer: leerRegistro });
    // Si no hay ninguno parecido, se muestran directo los más cercanos.
    const cuantosLejanos = r.cercanos.length ? movLejanosVisibles : Math.max(movLejanosVisibles, MOV_LEJANOS_DE_A);
    const visibles = r.cercanos.concat(r.lejanos.slice(0, cuantosLejanos));
    if (r.porCercania) visibles.forEach((x) => diferencias.set(x.item, x));
    filtrados = visibles.map((x) => x.item);
    lejanos = r.lejanos.slice(cuantosLejanos);
    movBusquedaInfo.textContent =
      textoTotales(Buscador.totales(visibles, leerRegistro)) +
      (r.porCercania ? ` · del más parecido a S/ ${r.consulta.numero} al menos` : "");
    movBusquedaInfo.classList.remove("hidden");
  } else {
    filtrados = base.slice().reverse();
    movBusquedaInfo.classList.add("hidden");
  }
  movVerLejanosBtn.classList.toggle("hidden", lejanos.length === 0);
  movVerLejanosBtn.textContent = `Ver más lejanos (${lejanos.length})`;

  // Lo que quedo en pantalla es lo que "Todos" marca, y de ahi sale si
  // lo marcado son gastos o ganancias.
  movimientosVisibles = filtrados;
  // Si un movimiento dejo de verse (cambio el filtro, lo borro el bot),
  // no puede quedar marcado a escondidas.
  seleccionados.forEach((id) => {
    if (!filtrados.some((m) => m.id === id)) seleccionados.delete(id);
  });
  pintarBarraSeleccion();

  movimientosList.innerHTML = "";
  if (filtrados.length === 0) {
    movimientosEmpty.classList.remove("hidden");
    return;
  }
  movimientosEmpty.classList.add("hidden");

  filtrados
    .forEach((m) => {
      const row = document.createElement("div");
      row.className = "rounded-lg px-3 py-2 text-xs bg-white border border-slate-100";

      const top = document.createElement("div");
      top.className = "flex items-center justify-between gap-2";

      // En modo seleccion la fila entera es la casilla: tocar cualquier
      // parte marca y desmarca.
      if (modoSeleccion) {
        const casilla = document.createElement("input");
        casilla.type = "checkbox";
        casilla.className = "w-4 h-4 shrink-0 accent-emerald-500";
        casilla.checked = seleccionados.has(m.id);

        const pintarMarcado = (marcado) => {
          row.className =
            "rounded-lg px-3 py-2 text-xs border " +
            (marcado ? "bg-emerald-50 border-emerald-300" : "bg-white border-slate-100");
        };
        pintarMarcado(casilla.checked);

        const alternar = () => {
          if (casilla.checked) seleccionados.add(m.id);
          else seleccionados.delete(m.id);
          pintarMarcado(casilla.checked);
          pintarBarraSeleccion();
        };
        casilla.addEventListener("click", (e) => e.stopPropagation());
        casilla.addEventListener("change", alternar);
        top.appendChild(casilla);

        // Toda la fila marca y desmarca: apuntarle a la casilla con el
        // dedo es innecesariamente fino.
        row.addEventListener("click", () => {
          casilla.checked = !casilla.checked;
          alternar();
        });
      }

      const info = document.createElement("div");
      info.className = "min-w-0";
      const linea1 = document.createElement("p");
      linea1.className = "font-semibold text-slate-800 break-words";
      const signo = m.tipo === "gasto" ? "-" : m.tipo === "ganancia" ? "+" : "";
      linea1.textContent = `${signo}${formatSoles(m.monto)} · ${m.descripcion || tipoLabel(m.tipo)}`;
      const linea2 = document.createElement("p");
      linea2.className = "text-slate-400";
      linea2.textContent = `${m.fecha} ${m.hora} · ${tipoLabel(m.tipo)}`;
      info.appendChild(linea1);
      info.appendChild(linea2);
      // Buscando un número: qué tan lejos está del que buscó.
      const cerca = diferencias.get(m);
      if (cerca) {
        const dif = document.createElement("span");
        dif.className = `inline-block mt-0.5 px-1.5 rounded-full text-[10px] font-bold ${
          cerca.exacto ? "bg-emerald-100 text-emerald-700" : cerca.porTexto ? "bg-sky-100 text-sky-700" : "bg-slate-100 text-slate-500"
        }`;
        dif.textContent = cerca.exacto ? "exacto" : cerca.porTexto ? "en la descripción" : Buscador.textoDiferencia(cerca.dif);
        info.appendChild(dif);
      }

      // Si mando la foto de la boleta junto con el gasto, se puede ver acá
      // mismo sin salir del panel.
      if (m.recibo) {
        const verBoleta = document.createElement("button");
        verBoleta.className = "text-xs text-blue-600 font-semibold mt-1";
        verBoleta.innerHTML = '<i class="fa-solid fa-receipt"></i> Ver boleta';
        verBoleta.addEventListener("click", (e) => {
          e.stopPropagation();
          abrirRecibo(m.id);
        });
        info.appendChild(verBoleta);
      }

      const acciones = document.createElement("div");
      acciones.className = "flex items-center gap-1 shrink-0";

      const editarEste = async () => {
        await abrirHojaMovimiento(m, refrescarPorMovimiento);
      };

      const borrarEste = async () => {
        const copia = { ...m };
        const resBorrado = await fetch(`/api/finance/movements/${m.id}`, { method: "DELETE" });
        const borrado = await resBorrado.json().catch(() => ({}));
        await refrescarPorMovimiento();
        // Sin preguntar, pero con vuelta atras: mas rapido y mas seguro
        // que un "¿seguro?" que uno acepta sin leer.
        mostrarAviso("Movimiento eliminado." + textoEfectoHoy(borrado.efectivoHoy), {
          label: "Deshacer",
          hacer: async () => {
            const resDevuelto = await fetch("/api/finance/movements", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                tipo: copia.tipo,
                monto: copia.monto,
                descripcion: copia.descripcion,
                fecha: copia.fecha,
                hora: copia.hora,
                categoriaId: copia.categoriaId,
                fuenteId: copia.fuenteId,
                localId: copia.localId,
              }),
            });
            const devuelto = await resDevuelto.json().catch(() => ({}));
            await refrescarPorMovimiento();
            mostrarAviso("Lo devolví." + textoEfectoHoy(devuelto.efectivoHoy));
          },
        });
      };

      const editBtn = document.createElement("button");
      editBtn.innerHTML = '<i class="fa-solid fa-pen text-slate-400"></i>';
      editBtn.className = "w-7 h-7 flex items-center justify-center";
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        editarEste();
      });

      const delBtn = document.createElement("button");
      delBtn.innerHTML = '<i class="fa-solid fa-trash text-rose-400"></i>';
      delBtn.className = "w-7 h-7 flex items-center justify-center";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        borrarEste();
      });

      acciones.appendChild(editBtn);
      acciones.appendChild(delBtn);
      top.appendChild(info);
      top.appendChild(acciones);
      row.appendChild(top);

      // Deslizar: a la izquierda borra, a la derecha edita. En modo
      // seleccion no, que ahi el gesto es marcar.
      if (!modoSeleccion) {
        habilitarDeslizar(row, { alBorrar: borrarEste, alEditar: editarEste });
      }

      if (m.tipo === "ganancia" && fuentesCache.length && !modoSeleccion) {
        const selectFuente = crearSelectorFuente(
          m.fuenteEfectiva || fuentesCache[0].id,
          m.id,
          fuentesCache,
          fetchMovimientos
        );
        selectFuente.classList.add("mt-1.5");
        row.appendChild(selectFuente);
      }

      if (m.tipo === "gasto" && !modoSeleccion) {
        const selectCategoria = crearSelectorCategoria(
          m.categoriaEfectiva || "otros",
          m.id,
          categoriasParaSelector,
          fetchMovimientos
        );
        selectCategoria.classList.add("mt-1.5");
        row.appendChild(selectCategoria);
      }

      movimientosList.appendChild(row);
    });
}

async function fetchMovimientos() {
  try {
    const [movRes, catRes] = await Promise.all([fetch("/api/finance/movements"), fetch("/api/budget/categories")]);
    const data = await movRes.json();
    const catData = await catRes.json();
    movimientosData = data.movimientos || [];
    categoriasParaSelector = catData.categorias || [];
    renderMovimientos();
  } catch (err) {
    console.error("No se pudo obtener los movimientos:", err);
  }
}

[movFiltroDesde, movFiltroHasta, movFiltroTipo, movFiltroTexto].forEach((el) => {
  el.addEventListener("input", () => {
    movLejanosVisibles = 0;
    renderMovimientos();
  });
});
movVerLejanosBtn.addEventListener("click", () => {
  movLejanosVisibles += MOV_LEJANOS_DE_A;
  renderMovimientos();
});

addMovimientoBtn.addEventListener("click", async () => {
  const tipo = movNuevoTipo.value;
  const monto = parseFloat(movNuevoMonto.value);
  if (!Number.isFinite(monto) || monto <= 0) return;
  const descripcion = movNuevoDescripcion.value.trim();
  // Si estas sin senal no se pierde: queda esperando en el celular y sale
  // solo cuando vuelve.
  const r = await mandarOGuardar(
    "/api/finance/movements",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tipo,
        monto,
        descripcion,
        fecha: movNuevoFecha.value || undefined,
      }),
    },
    (tipo === "ganancia" ? "Ganancia" : "Gasto") + " de S/ " + monto + (descripcion ? " · " + descripcion : "")
  );
  movNuevoMonto.value = "";
  movNuevoDescripcion.value = "";
  movNuevoFecha.value = "";
  if (r.enCola) {
    mostrarAviso("Sin señal: lo guardé en el celular y lo mando apenas vuelva.");
    return;
  }
  const creado = r.res ? await r.res.json().catch(() => ({})) : {};
  const efecto = textoEfectoHoy(creado.efectivoHoy);
  if (efecto) mostrarAviso("Anotado." + efecto);
  await refrescarPorMovimiento();
});

// ---------- Finanzas: Deudas (por persona, no tocan caja) ----------
const debtsList = document.getElementById("debtsList");
const debtsEmpty = document.getElementById("debtsEmpty");
const debtNuevaPersona = document.getElementById("debtNuevaPersona");
const debtNuevoMonto = document.getElementById("debtNuevoMonto");
const debtNuevaDescripcion = document.getElementById("debtNuevaDescripcion");
const addDebtBtn = document.getElementById("addDebtBtn");

function debtTipoLabel(tipo) {
  return tipo === "debe" ? "Debe" : "Pago";
}

function renderDebtMovimientos(container, persona) {
  return async () => {
    let movimientos;
    try {
      const res = await fetch(`/api/finance/debts/${encodeURIComponent(persona)}/movements`);
      const data = await res.json();
      movimientos = data.movimientos || [];
    } catch (err) {
      console.error("No se pudo obtener el historial de la deuda:", err);
      return;
    }

    container.innerHTML = "";
    if (movimientos.length === 0) {
      const vacio = document.createElement("p");
      vacio.className = "text-xs text-slate-400 text-center py-2";
      vacio.textContent = "Sin movimientos todavía.";
      container.appendChild(vacio);
      return;
    }

    movimientos
      .slice()
      .reverse()
      .forEach((m) => {
        const row = document.createElement("div");
        row.className = "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs bg-slate-50 border border-slate-100";

        const info = document.createElement("div");
        info.className = "min-w-0";
        const linea1 = document.createElement("p");
        linea1.className = `font-semibold truncate ${m.tipo === "debe" ? "text-blue-700" : "text-emerald-700"}`;
        linea1.textContent = `${formatSoles(m.monto)} · ${debtTipoLabel(m.tipo)}${m.descripcion ? " · " + m.descripcion : ""}`;
        const linea2 = document.createElement("p");
        linea2.className = "text-slate-400";
        linea2.textContent = `${m.fecha} ${m.hora}`;
        info.appendChild(linea1);
        info.appendChild(linea2);

        const acciones = document.createElement("div");
        acciones.className = "flex items-center gap-1 shrink-0";

        const editBtn = document.createElement("button");
        editBtn.innerHTML = '<i class="fa-solid fa-pen text-slate-400"></i>';
        editBtn.className = "w-7 h-7 flex items-center justify-center";
        editBtn.addEventListener("click", () => {
          abrirHojaSimple({
            ref: m.id,
            titulo: "Editar movimiento de " + persona,
            campos: [
              {
                id: "tipo",
                etiqueta: "Qué es",
                tipo: "opciones",
                valor: m.tipo,
                opciones: [
                  { valor: "debe", label: "Te quedó debiendo" },
                  { valor: "pago", label: "Te pagó" },
                ],
              },
              { id: "monto", etiqueta: "Monto", tipo: "numero", valor: m.monto },
              { id: "descripcion", etiqueta: "Descripción", tipo: "texto", valor: m.descripcion || "" },
              { id: "fecha", etiqueta: "Fecha", tipo: "fecha", valor: m.fecha || "" },
              { id: "hora", etiqueta: "Hora", tipo: "hora", valor: (m.hora || "").slice(0, 5) },
            ],
            alGuardar: async (v) => {
              if (!Number.isFinite(v.monto) || v.monto <= 0) {
                mostrarAviso("El monto tiene que ser mayor que cero.");
                return false;
              }
              await fetch(`/api/finance/debts/${encodeURIComponent(persona)}/movements/${refDeMov(m)}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(v),
              });
              await renderDebtMovimientos(container, persona)();
              await fetchDebts();
              mostrarAviso("Guardado.");
            },
            alEliminar: async () => {
              await fetch(`/api/finance/debts/${encodeURIComponent(persona)}/movements/${refDeMov(m)}`, { method: "DELETE" });
              await renderDebtMovimientos(container, persona)();
              await fetchDebts();
              mostrarAviso("Movimiento eliminado.");
            },
          });
        });

        const delBtn = document.createElement("button");
        delBtn.innerHTML = '<i class="fa-solid fa-trash text-rose-400"></i>';
        delBtn.className = "w-7 h-7 flex items-center justify-center";
        delBtn.addEventListener("click", async () => {
          if (!confirm("¿Eliminar este movimiento?")) return;
          await fetch(`/api/finance/debts/${encodeURIComponent(persona)}/movements/${refDeMov(m)}`, { method: "DELETE" });
          await renderDebtMovimientos(container, persona)();
          await fetchDebts();
        });

        acciones.appendChild(editBtn);
        acciones.appendChild(delBtn);
        row.appendChild(info);
        row.appendChild(acciones);
        container.appendChild(row);
      });
  };
}

// Buscar personas (Me deben, Custodia) por nombre —con errores de dedo— o
// por saldo parecido. Devuelve la lista en el orden del buscador.
function filtrarPersonas(lista, q) {
  if (!q || !window.Buscador) return lista;
  const r = Buscador.buscar(lista, q, { leer: (p) => ({ texto: p.label, monto: Math.abs(Number(p.saldo) || 0) }) });
  return (r.cercanos.length ? r.cercanos : r.lejanos).map((x) => x.item);
}

const debtsBuscar = document.getElementById("debtsBuscar");
let deudasCache = [];
debtsBuscar.addEventListener("input", () => renderDebts(deudasCache));

function renderDebts(deudas) {
  deudasCache = deudas || [];
  debtsList.innerHTML = "";
  const todasConSaldo = deudas.filter((d) => d.saldo !== 0);
  debtsBuscar.classList.toggle("hidden", todasConSaldo.length < 2);
  const conSaldo = filtrarPersonas(todasConSaldo, debtsBuscar.value.trim());
  if (conSaldo.length === 0) {
    debtsEmpty.textContent = todasConSaldo.length ? "No encontré a nadie con eso." : "Nadie te debe nada por ahora.";
    debtsEmpty.classList.remove("hidden");
    return;
  }
  debtsEmpty.classList.add("hidden");

  conSaldo.forEach((d) => {
    const card = document.createElement("div");
    card.className = "card bg-white py-3";

    const header = document.createElement("div");
    header.className = "flex items-center justify-between gap-2";
    const nombre = document.createElement("span");
    nombre.className = "font-semibold text-slate-800 text-sm";
    nombre.textContent = d.label;
    const saldo = document.createElement("span");
    saldo.className = d.saldo > 0 ? "font-bold text-blue-700" : "font-bold text-emerald-700";
    saldo.textContent = formatSoles(d.saldo);
    header.appendChild(nombre);
    header.appendChild(saldo);

    const acciones = document.createElement("div");
    acciones.className = "flex items-center gap-2 mt-2 flex-wrap";

    const payBtn = document.createElement("button");
    payBtn.className = "btn-capsule bg-emerald-100 text-emerald-700 text-xs py-1.5 px-3";
    payBtn.textContent = "Registrar pago";
    payBtn.addEventListener("click", async () => {
      const montoStr = prompt(`¿Cuánto pagó ${d.label}?`, "");
      if (montoStr === null) return;
      const monto = parseFloat(montoStr);
      if (!Number.isFinite(monto) || monto <= 0) return;
      await fetch("/api/finance/debts/pay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ persona: d.label, monto }),
      });
      await fetchDebts();
      if (!historyContainer.classList.contains("hidden")) {
        await renderDebtMovimientos(historyContainer, d.label)();
      }
    });

    const historyContainer = document.createElement("div");
    historyContainer.className = "hidden space-y-1.5 mt-3 pt-3 border-t border-slate-100";

    const historyBtn = document.createElement("button");
    historyBtn.className = "btn-capsule bg-blue-50 text-blue-600 text-xs py-1.5 px-3";
    historyBtn.textContent = "Ver historial";
    let historyLoaded = false;
    historyBtn.addEventListener("click", async () => {
      const estabaOculto = historyContainer.classList.contains("hidden");
      if (estabaOculto) {
        historyContainer.classList.remove("hidden");
        historyBtn.textContent = "Ocultar historial";
        if (!historyLoaded) {
          await renderDebtMovimientos(historyContainer, d.label)();
          historyLoaded = true;
        }
      } else {
        historyContainer.classList.add("hidden");
        historyBtn.textContent = "Ver historial";
      }
    });

    const clearBtn = document.createElement("button");
    clearBtn.className = "btn-capsule bg-slate-100 text-slate-600 text-xs py-1.5 px-3";
    clearBtn.textContent = "Marcar saldada";
    clearBtn.addEventListener("click", async () => {
      if (!confirm(`¿Marcar como saldada la deuda de ${d.label}?`)) return;
      await fetch(`/api/finance/debts/${encodeURIComponent(d.label)}/clear`, { method: "POST" });
      await fetchDebts();
    });

    const delBtn = document.createElement("button");
    delBtn.className = "btn-capsule bg-rose-100 text-rose-700 text-xs py-1.5 px-3";
    delBtn.textContent = "Eliminar";
    delBtn.addEventListener("click", async () => {
      if (!confirm(`¿Eliminar por completo el registro de ${d.label}?`)) return;
      await fetch(`/api/finance/debts/${encodeURIComponent(d.label)}`, { method: "DELETE" });
      await fetchDebts();
    });

    acciones.appendChild(payBtn);
    acciones.appendChild(historyBtn);
    acciones.appendChild(clearBtn);
    acciones.appendChild(delBtn);

    card.appendChild(header);
    card.appendChild(acciones);
    card.appendChild(historyContainer);
    debtsList.appendChild(card);
  });
}

async function fetchDebts() {
  try {
    const res = await fetch("/api/finance/debts");
    const data = await res.json();
    renderDebts(data.deudas || []);
    // El total de arriba sale de la misma lista: si no se refresca, queda
    // mostrando el numero viejo despues de corregir un movimiento.
    await fetchFinanceSummaryExtras();
  } catch (err) {
    console.error("No se pudo obtener las deudas:", err);
  }
}

addDebtBtn.addEventListener("click", async () => {
  const persona = debtNuevaPersona.value.trim();
  const monto = parseFloat(debtNuevoMonto.value);
  if (!persona || !Number.isFinite(monto) || monto <= 0) return;
  await fetch("/api/finance/debts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ persona, monto, descripcion: debtNuevaDescripcion.value.trim() }),
  });
  debtNuevaPersona.value = "";
  debtNuevoMonto.value = "";
  debtNuevaDescripcion.value = "";
  await fetchDebts();
});

// ---------- Finanzas: Locales que dan pedidos (ranking de repartos) ----------
const localesMes = document.getElementById("localesMes");
const localesResumen = document.getElementById("localesResumen");
const localesList = document.getElementById("localesList");
const localesEmpty = document.getElementById("localesEmpty");
const localesSinAsignar = document.getElementById("localesSinAsignar");
const localesSinAsignarEmpty = document.getElementById("localesSinAsignarEmpty");
const localNuevoNombre = document.getElementById("localNuevoNombre");
const localNuevoAliases = document.getElementById("localNuevoAliases");
const addLocalBtn = document.getElementById("addLocalBtn");

let mesLocalesSeleccionado = null;
let costoPorRepartoActual = 0;
let netoPromedioActual = 0;

function tarjetaResumen(valor, etiqueta) {
  const card = document.createElement("div");
  card.className = "card bg-white py-2 text-center";
  const v = document.createElement("p");
  v.className = "text-sm font-bold text-slate-800";
  v.textContent = valor;
  const e = document.createElement("p");
  e.className = "text-[10px] text-slate-400 mt-0.5";
  e.textContent = etiqueta;
  card.appendChild(v);
  card.appendChild(e);
  return card;
}

function renderLocales(data) {
  const ranking = data.ranking || [];
  const conPedidos = ranking.filter((l) => l.pedidos > 0);
  costoPorRepartoActual = data.costoPorReparto || 0;

  // Resumen de arriba: lo que dejaron los repartos del mes elegido.
  const totalMes = conPedidos.reduce((s, l) => s + l.total, 0);
  const pedidosMes = conPedidos.reduce((s, l) => s + l.pedidos, 0);
  localesResumen.innerHTML = "";
  localesResumen.appendChild(tarjetaResumen(formatSoles(totalMes), "cobrado"));
  localesResumen.appendChild(tarjetaResumen(String(pedidosMes), "repartos"));
  localesResumen.appendChild(tarjetaResumen(pedidosMes ? formatSoles(totalMes / pedidosMes) : formatSoles(0), "por reparto"));
  netoPromedioActual = pedidosMes ? totalMes / pedidosMes - costoPorRepartoActual : 0;

  localesList.innerHTML = "";
  localesEmpty.classList.toggle("hidden", ranking.length > 0);

  ranking.forEach((l, i) => {
    const card = document.createElement("div");
    card.className = "card bg-white py-3";

    const top = document.createElement("div");
    top.className = "flex items-start justify-between gap-2";

    const info = document.createElement("div");
    info.className = "min-w-0";
    const nombre = document.createElement("p");
    nombre.className = "font-semibold text-slate-800 text-sm break-words";
    nombre.textContent = `${i + 1}. ${l.nombre}`;
    const detalle = document.createElement("p");
    detalle.className = "text-xs text-slate-500 mt-0.5";
    detalle.textContent = l.pedidos
      ? `${l.pedidos} reparto${l.pedidos === 1 ? "" : "s"} · ${formatSoles(l.promedio)} por reparto`
      : "sin repartos en este mes";
    info.appendChild(nombre);
    info.appendChild(detalle);

    const total = document.createElement("span");
    total.className = "font-bold text-brand-green shrink-0";
    total.textContent = formatSoles(l.total);

    top.appendChild(info);
    top.appendChild(total);
    card.appendChild(top);

    // Lo que queda después de descontar lo que cuesta hacer el reparto.
    // Solo tiene sentido mostrarlo si hay un costo calculado (es decir, si
    // hay gastos marcados como del negocio).
    if (l.pedidos > 0 && costoPorRepartoActual > 0) {
      const limpio = document.createElement("p");
      // Rojo si el reparto sale perdiendo, ámbar si deja menos que tu
      // promedio, verde si está por encima.
      const color =
        l.netoPorReparto <= 0 ? "text-rose-600" : l.netoPorReparto < netoPromedioActual ? "text-amber-600" : "text-emerald-700";
      limpio.className = "text-xs font-semibold mt-1 " + color;
      limpio.textContent =
        l.netoPorReparto <= 0
          ? `⚠️ Pierdes ${formatSoles(Math.abs(l.netoPorReparto))} en cada reparto de este local`
          : `Te deja ${formatSoles(l.netoPorReparto)} limpio por reparto (${formatSoles(l.netoTotal)} en total)`;
      card.appendChild(limpio);
    }

    // Aviso de local que dejó de dar trabajo (mira todo el historial, no
    // solo el mes elegido).
    if (l.diasSinPedir !== null && l.diasSinPedir >= 14) {
      const alerta = document.createElement("p");
      alerta.className = "text-xs text-rose-600 font-medium mt-1.5";
      alerta.textContent = `⚠️ Hace ${l.diasSinPedir} días que no te da un reparto (último: ${fmtFecha(l.ultimaFecha)})`;
      card.appendChild(alerta);
    }

    const aliases = document.createElement("p");
    aliases.className = "text-[10px] text-slate-400 mt-1.5";
    aliases.textContent = `se registra como: ${l.aliases.join(", ")}`;
    card.appendChild(aliases);

    const acciones = document.createElement("div");
    acciones.className = "flex items-center gap-2 mt-2";

    const editBtn = document.createElement("button");
    editBtn.className = "btn-capsule bg-slate-100 text-slate-600 text-xs py-1.5 px-3";
    editBtn.textContent = "Editar";
    editBtn.addEventListener("click", async () => {
      const nuevoNombre = prompt("Nombre del local:", l.nombre);
      if (nuevoNombre === null) return;
      const nuevasAbrev = prompt("Abreviaturas separadas por coma:", l.aliases.join(", "));
      if (nuevasAbrev === null) return;
      await fetch(`/api/finance/locales/${encodeURIComponent(l.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nombre: nuevoNombre,
          aliases: nuevasAbrev.split(",").map((a) => a.trim()).filter(Boolean),
        }),
      });
      await fetchLocales();
    });

    const delBtn = document.createElement("button");
    delBtn.className = "btn-capsule bg-rose-100 text-rose-700 text-xs py-1.5 px-3";
    delBtn.textContent = "Eliminar";
    delBtn.addEventListener("click", async () => {
      if (!confirm(`¿Eliminar el local "${l.nombre}"?\n\nLos repartos no se borran: solo dejan de estar agrupados bajo ese nombre.`)) return;
      await fetch(`/api/finance/locales/${encodeURIComponent(l.id)}`, { method: "DELETE" });
      await fetchLocales();
    });

    acciones.appendChild(editBtn);
    acciones.appendChild(delBtn);
    card.appendChild(acciones);
    localesList.appendChild(card);
  });

  // Nombres todavía sin local, con un atajo para darlos de alta.
  const sueltos = data.sinAsignar || [];
  localesSinAsignar.innerHTML = "";
  localesSinAsignarEmpty.classList.toggle("hidden", sueltos.length > 0);

  sueltos.forEach((s) => {
    const row = document.createElement("div");
    row.className = "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs bg-amber-50 border border-amber-100";

    const info = document.createElement("div");
    info.className = "min-w-0";
    const nombre = document.createElement("p");
    nombre.className = "font-semibold text-slate-800 break-words";
    nombre.textContent = s.nombre;
    const detalle = document.createElement("p");
    detalle.className = "text-slate-400";
    detalle.textContent = `${s.pedidos} reparto${s.pedidos === 1 ? "" : "s"} · ${formatSoles(s.total)}`;
    info.appendChild(nombre);
    info.appendChild(detalle);

    const crearBtn = document.createElement("button");
    crearBtn.className = "btn-capsule bg-brand-green text-white text-xs py-1.5 px-3 shrink-0";
    crearBtn.textContent = "+ Crear local";
    crearBtn.addEventListener("click", async () => {
      const nombreReal = prompt(`¿Cómo se llama el local que registras como "${s.nombre}"?`, s.nombre);
      if (nombreReal === null || !nombreReal.trim()) return;
      await fetch("/api/finance/locales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nombre: nombreReal.trim(), aliases: [s.nombre] }),
      });
      await fetchLocales();
    });

    row.appendChild(info);
    row.appendChild(crearBtn);
    localesSinAsignar.appendChild(row);
  });
}

function poblarSelectorMesLocales(meses) {
  const previo = mesLocalesSeleccionado && meses.includes(mesLocalesSeleccionado) ? mesLocalesSeleccionado : "";
  localesMes.innerHTML = "";
  const todos = document.createElement("option");
  todos.value = "";
  todos.textContent = "Todo el historial";
  localesMes.appendChild(todos);
  meses.forEach((m) => {
    const opt = document.createElement("option");
    opt.value = m;
    const [anio, mes] = m.split("-");
    opt.textContent = `${MESES_CORTO[Number(mes) - 1]} ${anio}`;
    localesMes.appendChild(opt);
  });
  localesMes.value = previo;
  mesLocalesSeleccionado = previo;
}

async function fetchLocales() {
  try {
    const res = await fetch(`/api/finance/locales?mes=${encodeURIComponent(mesLocalesSeleccionado || "")}`);
    const data = await res.json();
    poblarSelectorMesLocales(data.meses || []);
    renderLocales(data);
  } catch (err) {
    console.error("No se pudo obtener los locales:", err);
  }
}

localesMes.addEventListener("change", () => {
  mesLocalesSeleccionado = localesMes.value;
  fetchLocales();
});

addLocalBtn.addEventListener("click", async () => {
  const nombre = localNuevoNombre.value.trim();
  if (!nombre) return;
  const aliases = localNuevoAliases.value.split(",").map((a) => a.trim()).filter(Boolean);
  const res = await fetch("/api/finance/locales", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nombre, aliases }),
  });
  const data = await res.json();
  if (!data.ok) {
    alert(data.error || "No se pudo agregar el local.");
    return;
  }
  localNuevoNombre.value = "";
  localNuevoAliases.value = "";
  await fetchLocales();
});

// ---------- Finanzas: Faltantes (sí tocan caja, y llevan total aparte) ----------
const shortfallsTotal = document.getElementById("shortfallsTotal");
const shortfallsList = document.getElementById("shortfallsList");
const shortfallsEmpty = document.getElementById("shortfallsEmpty");
const shortfallNuevoMonto = document.getElementById("shortfallNuevoMonto");
const shortfallNuevaDescripcion = document.getElementById("shortfallNuevaDescripcion");
const addShortfallBtn = document.getElementById("addShortfallBtn");

function renderShortfalls(total, movimientos) {
  shortfallsTotal.textContent = formatSoles(total);
  shortfallsList.innerHTML = "";
  if (movimientos.length === 0) {
    shortfallsEmpty.classList.remove("hidden");
    return;
  }
  shortfallsEmpty.classList.add("hidden");

  movimientos
    .slice()
    .reverse()
    .forEach((m) => {
      const row = document.createElement("div");
      row.className = "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs bg-white border border-slate-100";

      const info = document.createElement("div");
      info.className = "min-w-0";
      const linea1 = document.createElement("p");
      linea1.className = "font-semibold text-slate-800 truncate";
      linea1.textContent = `${formatSoles(m.monto)} · ${m.descripcion || "falto"}`;
      const linea2 = document.createElement("p");
      linea2.className = "text-slate-400";
      linea2.textContent = `${m.fecha} ${m.hora}`;
      info.appendChild(linea1);
      info.appendChild(linea2);

      const acciones = document.createElement("div");
      acciones.className = "flex items-center gap-1 shrink-0";

      const editBtn = document.createElement("button");
      editBtn.innerHTML = '<i class="fa-solid fa-pen text-slate-400"></i>';
      editBtn.className = "w-7 h-7 flex items-center justify-center";
      editBtn.addEventListener("click", () => {
        abrirHojaSimple({
          ref: m.id,
          titulo: "Editar faltante",
          campos: [
            { id: "monto", etiqueta: "Monto", tipo: "numero", valor: m.monto },
            { id: "descripcion", etiqueta: "Descripción", tipo: "texto", valor: m.descripcion || "" },
            { id: "fecha", etiqueta: "Fecha", tipo: "fecha", valor: m.fecha || "" },
            { id: "hora", etiqueta: "Hora", tipo: "hora", valor: (m.hora || "").slice(0, 5) },
          ],
          alGuardar: async (v) => {
            if (!Number.isFinite(v.monto) || v.monto <= 0) {
              mostrarAviso("El monto tiene que ser mayor que cero.");
              return false;
            }
            await fetch(`/api/finance/shortfalls/${refDeMov(m)}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(v),
            });
            await fetchShortfalls();
            await fetchCashboxToday();
            await fetchFinanceSummaryExtras();
            mostrarAviso("Guardado.");
          },
          alEliminar: async () => {
            await fetch(`/api/finance/shortfalls/${refDeMov(m)}`, { method: "DELETE" });
            await fetchShortfalls();
            await fetchCashboxToday();
            await fetchFinanceSummaryExtras();
            mostrarAviso("Faltante eliminado.");
          },
        });
      });

      const delBtn = document.createElement("button");
      delBtn.innerHTML = '<i class="fa-solid fa-trash text-rose-400"></i>';
      delBtn.className = "w-7 h-7 flex items-center justify-center";
      delBtn.addEventListener("click", async () => {
        if (!confirm("¿Eliminar este faltante?")) return;
        await fetch(`/api/finance/shortfalls/${refDeMov(m)}`, { method: "DELETE" });
        await fetchShortfalls();
        await fetchCashboxToday();
        await fetchFinanceSummaryExtras();
      });

      acciones.appendChild(editBtn);
      acciones.appendChild(delBtn);
      row.appendChild(info);
      row.appendChild(acciones);
      shortfallsList.appendChild(row);
    });
}

async function fetchShortfalls() {
  try {
    const res = await fetch("/api/finance/shortfalls");
    const data = await res.json();
    renderShortfalls(data.total || 0, data.movimientos || []);
  } catch (err) {
    console.error("No se pudo obtener los faltantes:", err);
  }
}

addShortfallBtn.addEventListener("click", async () => {
  const monto = parseFloat(shortfallNuevoMonto.value);
  if (!Number.isFinite(monto) || monto <= 0) return;
  await fetch("/api/finance/shortfalls", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ monto, descripcion: shortfallNuevaDescripcion.value.trim() }),
  });
  shortfallNuevoMonto.value = "";
  shortfallNuevaDescripcion.value = "";
  await fetchShortfalls();
});

// ---------- Finanzas: Anotaciones (tus conteos) ----------
// Lo que mandas como "480 efectivo / 352.13 - 1 yape / ... / total 836.8":
// cada cuenta con su saldo del último conteo, el total y de quién es, y la
// lista de conteos para corregir, deshacer o borrar. La lógica está en
// conteos.js; acá solo se pinta.
const accountNamesList = document.getElementById("accountNamesList");
const accountNameInput = document.getElementById("accountNameInput");
const addAccountNameBtn = document.getElementById("addAccountNameBtn");
const accountEntriesList = document.getElementById("accountEntriesList");
const accountEntriesEmpty = document.getElementById("accountEntriesEmpty");
const conteoTotalCard = document.getElementById("conteoTotalCard");
const conteoCuentasGrid = document.getElementById("conteoCuentasGrid");
const conteoDetalle = document.getElementById("conteoDetalle");
const conteoHistorial = document.getElementById("conteoHistorial");
const conteoHistorialVacio = document.getElementById("conteoHistorialVacio");
const conteoNuevoBtn = document.getElementById("conteoNuevoBtn");
const conteoRecordatorioActivo = document.getElementById("conteoRecordatorioActivo");
const conteoRecordatorioHora = document.getElementById("conteoRecordatorioHora");
const conteoSueltasWrap = document.getElementById("conteoSueltasWrap");
const financeTabCuentasPanel = document.getElementById("financeTabCuentas");

const MESES_CONTEO = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

let conteoEstado = null;
let conteoFirma = "";
let conteoCuentaAbierta = null;
let chartConteoInstance = null;

function nodoConteo(tag, clase, texto) {
  const n = document.createElement(tag);
  if (clase) n.className = clase;
  if (texto !== undefined && texto !== null) n.textContent = texto;
  return n;
}

function fechaConteo(fecha, hora) {
  if (!fecha) return "";
  const [, m, d] = fecha.split("-");
  return `${Number(d)} ${MESES_CONTEO[Number(m) - 1] || ""}${hora ? " · " + hora : ""}`;
}

function etiquetaConteo(nombre) {
  const c = conteoEstado && conteoEstado.cuentas.find((x) => x.nombre === nombre);
  if (c) return c.etiqueta;
  const n = String(nombre || "");
  return n.charAt(0).toUpperCase() + n.slice(1);
}

function redondeo2(n) {
  return Math.round(Number(n) * 100) / 100;
}

// Después de tocar un conteo cambian la caja, Mis cuentas y dónde está tu
// plata: se refresca todo lo que se ve.
async function refrescarTrasConteo() {
  await fetchConteos({ forzar: true });
  fetchCashboxToday();
  fetchLugares();
  fetchAccountNames();
}

async function pedirConteo(url, opciones) {
  const res = await fetch(url, opciones);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "No se pudo.");
  return data;
}

function avisoDeConteo(c, prefijo) {
  if (!c) return prefijo;
  if (c.soloRegistro) return "Corregí solo el registro: no es el último de hoy, la caja no se movió.";
  if (c.caja && Math.abs(c.caja.diferencia) >= 0.01) {
    return `${prefijo} Caja: ${formatSoles(c.caja.antes)} → ${formatSoles(c.caja.despues)}.`;
  }
  if (c.caja) return `${prefijo} Tu caja cuadra.`;
  return `${prefijo} (sin total: la caja no se tocó)`;
}

async function deshacerConteoPanel(id, { preguntar = true } = {}) {
  if (preguntar && !confirm("¿Deshacer este conteo? La caja, Mis cuentas y dónde está tu plata vuelven a como estaban.")) return;
  try {
    const r = await pedirConteo(`/api/finance/conteos/${encodeURIComponent(id)}/deshacer`, { method: "POST" });
    await refrescarTrasConteo();
    mostrarAviso((r.avisos && r.avisos.length ? "Deshecho, pero " + r.avisos.join("; ") : "Conteo deshecho."), {
      label: "Rehacer",
      hacer: () => rehacerConteoPanel(id),
    });
  } catch (err) {
    mostrarAviso("No se pudo deshacer: " + err.message);
  }
}

async function rehacerConteoPanel(id) {
  try {
    const r = await pedirConteo(`/api/finance/conteos/${encodeURIComponent(id)}/rehacer`, { method: "POST" });
    await refrescarTrasConteo();
    mostrarAviso(avisoDeConteo(r.conteo, "Conteo aplicado otra vez."), {
      label: "Deshacer",
      hacer: () => deshacerConteoPanel(r.conteo.id, { preguntar: false }),
    });
  } catch (err) {
    mostrarAviso("No se pudo rehacer: " + err.message);
  }
}

async function borrarConteoPanel(c) {
  const texto = c.deshecho
    ? "¿Borrar este conteo de la lista? Ya estaba deshecho: no cambia nada más."
    : "¿Borrar este conteo? Primero se deshace (la caja y tus cuentas vuelven) y luego desaparece de la lista.";
  if (!confirm(texto)) return;
  try {
    await pedirConteo(`/api/finance/conteos/${encodeURIComponent(c.id)}`, { method: "DELETE" });
    await refrescarTrasConteo();
    mostrarAviso("Conteo borrado.");
  } catch (err) {
    mostrarAviso("No se pudo borrar: " + err.message);
  }
}

// La hoja para escribir (o corregir) un conteo: una fila por cuenta, con
// el saldo y el último movimiento, y la suma en vivo.
function abrirHojaConteo({ titulo, conteo, alGuardar }) {
  cerrarHojaSimple();
  const cuentas = (conteoEstado && conteoEstado.cuentas) || [];
  const previas = new Map(((conteo && conteo.lineas) || []).map((l) => [l.cuenta, l]));
  const nombres = cuentas.map((c) => c.nombre);
  for (const l of previas.keys()) if (!nombres.includes(l)) nombres.push(l);

  const cont = nodoConteo("div", "fixed inset-0 z-[60] flex items-end justify-center");
  const fondo = nodoConteo("div", "absolute inset-0 bg-slate-900/50");
  fondo.addEventListener("click", cerrarHojaSimple);
  const hoja = nodoConteo("div", "relative w-full max-w-[420px] bg-white rounded-t-3xl px-5 pt-3 pb-7 max-h-[88vh] overflow-y-auto");
  hoja.appendChild(nodoConteo("div", "w-10 h-1 rounded-full bg-slate-200 mx-auto mb-4"));
  hoja.appendChild(nodoConteo("p", "text-sm font-bold text-slate-800", titulo));
  hoja.appendChild(nodoConteo("p", "text-[11px] text-slate-400 mb-3", "Deja vacío lo que no contaste. \"Último\" es tu último pago o movimiento (opcional)."));

  const cabecera = nodoConteo("div", "grid grid-cols-[1fr_92px_76px] gap-2 text-[10px] font-semibold text-slate-400 px-1");
  cabecera.appendChild(nodoConteo("span", "", "CUENTA"));
  cabecera.appendChild(nodoConteo("span", "", "SALDO"));
  cabecera.appendChild(nodoConteo("span", "", "ÚLTIMO"));
  hoja.appendChild(cabecera);

  const claseInput = "w-full bg-white rounded-xl px-2 py-2 text-sm border border-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-green/40";
  const filas = [];
  nombres.forEach((nombre) => {
    const info = cuentas.find((c) => c.nombre === nombre);
    const deuda = info ? info.tipo === "deuda" : /credito|crédito|tarjeta/.test(nombre);
    const fila = nodoConteo("div", "grid grid-cols-[1fr_92px_76px] gap-2 items-center mt-1.5");
    const etiqueta = nodoConteo("span", "text-xs font-semibold text-slate-700 truncate", etiquetaConteo(nombre) + (deuda ? " (debes)" : ""));
    const saldo = nodoConteo("input", claseInput);
    saldo.type = "number";
    saldo.step = "0.01";
    saldo.inputMode = "decimal";
    saldo.setAttribute("data-cuenta", nombre);
    const ultimo = nodoConteo("input", claseInput);
    ultimo.type = "number";
    ultimo.step = "0.01";
    ultimo.inputMode = "decimal";
    const previa = previas.get(nombre);
    if (previa) {
      saldo.value = previa.saldo;
      if (previa.ultimo !== null && previa.ultimo !== undefined) ultimo.value = previa.ultimo;
    }
    if (nombre === "efectivo") {
      ultimo.disabled = true;
      ultimo.placeholder = "—";
      ultimo.classList.add("bg-slate-50");
    }
    fila.appendChild(etiqueta);
    fila.appendChild(saldo);
    fila.appendChild(ultimo);
    hoja.appendChild(fila);
    filas.push({ nombre, deuda, saldo, ultimo });
  });

  const totalLabel = nodoConteo("label", "block text-[11px] font-semibold text-slate-400 mt-3", "TOTAL QUE ESCRIBISTE (opcional)");
  const total = nodoConteo("input", claseInput + " mt-0.5");
  total.type = "number";
  total.step = "0.01";
  total.inputMode = "decimal";
  if (conteo && conteo.totalEscrito !== null && conteo.totalEscrito !== undefined) total.value = conteo.totalEscrito;
  totalLabel.appendChild(total);
  hoja.appendChild(totalLabel);

  const suma = nodoConteo("p", "text-xs text-slate-600 mt-2");
  function pintarSuma() {
    let s = redondeo2(filas.filter((f) => !f.deuda && f.saldo.value !== "").reduce((a, f) => a + (parseFloat(f.saldo.value) || 0), 0));
    // Con total, la cuenta que dejes vacía entra con su último saldo (igual que en el servidor).
    const conPrevio = total.value !== ""
      ? filas.filter((f) => !f.deuda && f.saldo.value === "").map((f) => cuentas.find((c) => c.nombre === f.nombre)).filter((c) => c && c.saldo)
      : [];
    s = redondeo2(s + conPrevio.reduce((a, c) => a + c.saldo, 0));
    let texto = `Suma de lo que tienes: ${formatSoles(s)}`;
    if (conPrevio.length) texto += ` (con el último saldo de ${conPrevio.map((c) => c.etiqueta).join(", ")})`;
    suma.className = "text-xs text-slate-600 mt-2";
    if (total.value !== "") {
      const t = parseFloat(total.value);
      if (Number.isFinite(t) && Math.abs(t - s) >= 0.01) {
        texto += ` · no cuadra con tu total (${formatSoles(t)}): se usa la suma`;
        suma.className = "text-xs text-amber-600 font-semibold mt-2";
      } else if (Number.isFinite(t)) {
        texto += " ✓";
      }
    }
    suma.textContent = texto;
  }
  filas.forEach((f) => f.saldo.addEventListener("input", pintarSuma));
  total.addEventListener("input", pintarSuma);
  pintarSuma();
  hoja.appendChild(suma);
  hoja.appendChild(
    nodoConteo("p", "text-[11px] text-slate-400 mt-1", "Con el total (o con todas tus cuentas) se ajusta la caja a esa suma. Si falta algo, solo se actualizan esas cuentas.")
  );

  const guardar = nodoConteo("button", "w-full mt-4 rounded-xl px-4 py-3 text-sm font-bold bg-brand-green text-white active:scale-95 transition-all", "Guardar conteo");
  guardar.addEventListener("click", async () => {
    const lineas = filas
      .filter((f) => f.saldo.value !== "" && Number.isFinite(parseFloat(f.saldo.value)))
      .map((f) => ({
        cuenta: f.nombre,
        saldo: parseFloat(f.saldo.value),
        ultimo: f.ultimo.value !== "" && Number.isFinite(parseFloat(f.ultimo.value)) ? parseFloat(f.ultimo.value) : null,
      }));
    if (!lineas.length) {
      mostrarAviso("Pon al menos un saldo.");
      return;
    }
    const t = total.value !== "" && Number.isFinite(parseFloat(total.value)) ? parseFloat(total.value) : null;
    guardar.disabled = true;
    try {
      await alGuardar({ lineas, totalEscrito: t });
      cerrarHojaSimple();
    } catch (err) {
      guardar.disabled = false;
      mostrarAviso("No se pudo guardar: " + err.message);
    }
  });
  hoja.appendChild(guardar);
  const cancelar = nodoConteo("button", "w-full mt-2 rounded-xl px-4 py-2.5 text-sm font-semibold bg-slate-100 text-slate-600 active:scale-95 transition-all", "Cancelar");
  cancelar.addEventListener("click", cerrarHojaSimple);
  hoja.appendChild(cancelar);

  cont.appendChild(fondo);
  cont.appendChild(hoja);
  document.body.appendChild(cont);
  hojaSimpleNodo = cont;
  const primero = filas.find((f) => f.saldo.value === "") || filas[0];
  if (primero && !conteo) setTimeout(() => primero.saldo.focus(), 50);
}

function nuevoConteoPanel() {
  abrirHojaConteo({
    titulo: "Nuevo conteo",
    conteo: null,
    alGuardar: async (cuerpo) => {
      const r = await pedirConteo("/api/finance/conteos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
      });
      await refrescarTrasConteo();
      mostrarAviso(avisoDeConteo(r.conteo, "Conteo guardado."), {
        label: "Deshacer",
        hacer: () => deshacerConteoPanel(r.conteo.id, { preguntar: false }),
      });
    },
  });
}

function editarConteoPanel(c) {
  abrirHojaConteo({
    titulo: `Corregir el conteo del ${fechaConteo(c.fecha, c.hora)}`,
    conteo: c,
    alGuardar: async (cuerpo) => {
      const r = await pedirConteo(`/api/finance/conteos/${encodeURIComponent(c.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
      });
      await refrescarTrasConteo();
      mostrarAviso(
        avisoDeConteo(r.conteo, "Conteo corregido."),
        r.conteo && !r.conteo.soloRegistro ? { label: "Deshacer", hacer: () => deshacerConteoPanel(r.conteo.id, { preguntar: false }) } : undefined
      );
    },
  });
}

conteoNuevoBtn.addEventListener("click", nuevoConteoPanel);

// ----- Lo que tienes en total y de quién es -----
function filaConteo(padre, etiqueta, valor, { clase = "text-slate-700", alTocar, nota } = {}) {
  const fila = nodoConteo(alTocar ? "button" : "div", "w-full flex items-center justify-between gap-2 py-1 text-left");
  const izq = nodoConteo("span", "text-xs text-slate-500 min-w-0");
  izq.textContent = etiqueta;
  if (nota) izq.appendChild(nodoConteo("span", "block text-[10px] text-slate-400", nota));
  const der = nodoConteo("span", `text-sm font-bold shrink-0 ${clase}`, valor);
  if (alTocar) {
    fila.addEventListener("click", alTocar);
    der.appendChild(nodoConteo("i", "fa-solid fa-chevron-right text-[9px] text-slate-300 ml-1.5"));
  }
  fila.appendChild(izq);
  fila.appendChild(der);
  padre.appendChild(fila);
  return fila;
}

function pintarConteoTotal(d) {
  conteoTotalCard.innerHTML = "";
  const titulo = nodoConteo("p", "eyebrow text-brand-green");
  titulo.innerHTML = '<i class="fa-solid fa-sack-dollar"></i> TOTAL QUE TIENES';
  conteoTotalCard.appendChild(titulo);
  conteoTotalCard.appendChild(nodoConteo("p", "text-3xl font-extrabold text-slate-800 mt-1", formatSoles(d.total)));
  const u = d.ultimo;
  conteoTotalCard.appendChild(
    nodoConteo(
      "p",
      "text-[11px] text-slate-400",
      u ? `Suma de tus cuentas, según tu último conteo (${fechaConteo(u.fecha, u.hora)}).` : "Todavía no mandaste un conteo. Toca \"Nuevo conteo\" o mándalo por WhatsApp."
    )
  );

  // De quién es: no cambia el total.
  const q = d.deQuien || { tuyo: d.total, personas: [], prestado: 0 };
  const bloque = nodoConteo("div", "mt-3 pt-2 border-t border-slate-100");
  bloque.appendChild(nodoConteo("p", "text-[11px] font-semibold text-slate-400 mb-0.5", "DE QUIÉN ES"));
  filaConteo(bloque, "Tuyo", formatSoles(q.tuyo), { clase: q.tuyo < 0 ? "text-rose-600" : "text-brand-green" });
  (q.personas || []).forEach((p) =>
    filaConteo(bloque, `De ${p.nombre}`, formatSoles(p.monto), { clase: "text-indigo-600", alTocar: () => irAPanel("financeTabAna"), nota: "lo que le guardas (Custodia)" })
  );
  if (q.prestado) {
    filaConteo(bloque, "Prestado del banco", formatSoles(q.prestado), {
      clase: "text-amber-600",
      alTocar: () => irAPanel("financeTabPrestamos"),
      nota: "lo que debes devolver (Lo que debo)",
    });
  }
  bloque.appendChild(nodoConteo("p", "text-[10px] text-slate-400 mt-0.5", "Solo te dice de quién es cada parte; el total no cambia."));
  conteoTotalCard.appendChild(bloque);

  // Comparación con lo que MORA espera.
  const cmp = nodoConteo("div", "mt-3 pt-2 border-t border-slate-100");
  cmp.appendChild(nodoConteo("p", "text-[11px] font-semibold text-slate-400 mb-0.5", "COMPARADO CON MORA"));
  filaConteo(cmp, "Lo que MORA espera ahora", formatSoles(d.esperadoAhora), {
    alTocar: () => mostrarAviso("Es tu caja de hoy: con lo que empezaste, más lo que ganaste, menos lo que gastaste."),
    nota: "tu caja de hoy",
  });
  const hoy = new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);
  if (u && u.completo && u.fecha === hoy) {
    const dif = redondeo2(d.esperadoAhora - u.suma);
    cmp.appendChild(
      nodoConteo(
        "p",
        "text-xs mt-1 " + (Math.abs(dif) < 0.01 ? "text-brand-green" : "text-slate-600"),
        Math.abs(dif) < 0.01
          ? "✓ Cuadra con tu último conteo."
          : `Desde tu conteo (${formatSoles(u.suma)}) anotaste ${dif > 0 ? "+" : "−"}${formatSoles(Math.abs(dif))} en movimientos.`
      )
    );
  } else {
    cmp.appendChild(nodoConteo("p", "text-xs mt-1 text-slate-500", "Manda tu conteo de hoy con el total para cuadrar la caja."));
  }
  if (u && u.caja && Math.abs(u.caja.diferencia) >= 0.01) {
    cmp.appendChild(
      nodoConteo(
        "p",
        "text-xs mt-1 text-slate-600",
        `En ese conteo tu caja pasó de ${formatSoles(u.caja.antes)} a ${formatSoles(u.caja.despues)} (${u.caja.diferencia > 0 ? "sobraban" : "faltaban"} ${formatSoles(Math.abs(u.caja.diferencia))}).`
      )
    );
  }
  conteoTotalCard.appendChild(cmp);
}

// ----- Una tarjeta por cuenta -----
function pintarConteoCuentas(d) {
  conteoCuentasGrid.innerHTML = "";
  if (!d.cuentas.length) {
    conteoCuentasGrid.appendChild(nodoConteo("p", "col-span-2 text-center text-xs text-slate-400 py-4", "No hay cuentas. Agrégalas abajo, en Cuentas."));
    return;
  }
  d.cuentas.forEach((c) => {
    const abierta = conteoCuentaAbierta === c.nombre;
    const deuda = c.tipo === "deuda";
    const b = nodoConteo(
      "button",
      `text-left rounded-2xl px-3 py-2.5 border active:scale-95 transition-all ${abierta ? "border-orange-400 bg-orange-50" : "border-slate-200 bg-white"}`
    );
    b.setAttribute("data-cuenta", c.nombre);
    b.appendChild(nodoConteo("p", "text-[11px] font-semibold text-slate-500 truncate", c.etiqueta));
    b.appendChild(
      nodoConteo("p", `text-base font-bold ${deuda ? "text-rose-600" : "text-slate-800"}`, c.saldo === null ? "—" : (deuda ? "debes " : "") + formatSoles(c.saldo))
    );
    if (c.cambio !== null && c.cambio !== 0) {
      const bueno = deuda ? c.cambio < 0 : c.cambio > 0;
      b.appendChild(
        nodoConteo("p", `text-[11px] font-semibold ${bueno ? "text-brand-green" : "text-rose-500"}`, `${c.cambio > 0 ? "▲ +" : "▼ −"}${formatSoles(Math.abs(c.cambio))} vs. anterior`)
      );
    }
    b.appendChild(nodoConteo("p", "text-[10px] text-slate-400 truncate", c.fecha ? fechaConteo(c.fecha) : "sin conteo"));
    if (c.cuentaMovilNombre) b.appendChild(nodoConteo("p", "text-[10px] text-slate-400 truncate", "→ " + c.cuentaMovilNombre));
    b.addEventListener("click", () => {
      conteoCuentaAbierta = abierta ? null : c.nombre;
      pintarConteoCuentas(conteoEstado);
      pintarConteoDetalle();
      if (conteoCuentaAbierta) conteoDetalle.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    conteoCuentasGrid.appendChild(b);
  });
}

function botonConteo(icono, texto, clase, alTocar) {
  const b = nodoConteo("button", `inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold active:scale-95 transition-all ${clase}`);
  b.innerHTML = `<i class="fa-solid ${icono}"></i>`;
  b.appendChild(document.createTextNode(texto));
  b.addEventListener("click", (ev) => {
    ev.stopPropagation();
    alTocar();
  });
  return b;
}

// ----- Lo de una sola cuenta -----
function pintarConteoDetalle() {
  const d = conteoEstado;
  const c = d && conteoCuentaAbierta ? d.cuentas.find((x) => x.nombre === conteoCuentaAbierta) : null;
  if (chartConteoInstance) {
    chartConteoInstance.destroy();
    chartConteoInstance = null;
  }
  conteoDetalle.innerHTML = "";
  if (!c) {
    conteoDetalle.classList.add("hidden");
    return;
  }
  conteoDetalle.classList.remove("hidden");
  const deuda = c.tipo === "deuda";

  const cab = nodoConteo("div", "flex items-center justify-between gap-2");
  cab.appendChild(nodoConteo("p", "text-sm font-bold text-slate-800", c.etiqueta));
  const cerrar = nodoConteo("button", "w-8 h-8 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center");
  cerrar.innerHTML = '<i class="fa-solid fa-xmark"></i>';
  cerrar.setAttribute("aria-label", "Cerrar");
  cerrar.addEventListener("click", () => {
    conteoCuentaAbierta = null;
    pintarConteoCuentas(conteoEstado);
    pintarConteoDetalle();
  });
  cab.appendChild(cerrar);
  conteoDetalle.appendChild(cab);
  conteoDetalle.appendChild(
    nodoConteo(
      "p",
      `text-2xl font-extrabold ${deuda ? "text-rose-600" : "text-slate-800"}`,
      c.saldo === null ? "Sin conteo todavía" : (deuda ? "Debes " : "") + formatSoles(c.saldo)
    )
  );

  // Cómo fue cambiando.
  if (c.historia.length >= 2 && typeof Chart !== "undefined") {
    const caja = nodoConteo("div", "mt-2");
    caja.style.height = "150px";
    const canvas = document.createElement("canvas");
    caja.appendChild(canvas);
    conteoDetalle.appendChild(caja);
    chartConteoInstance = new Chart(canvas, {
      type: "line",
      data: {
        labels: c.historia.map((h) => fechaConteo(h.fecha, h.hora)),
        datasets: [
          {
            label: c.etiqueta,
            data: c.historia.map((h) => h.saldo),
            borderColor: deuda ? "#E11D48" : "#F97316",
            backgroundColor: deuda ? "rgba(225, 29, 72, 0.12)" : "rgba(249, 115, 22, 0.12)",
            fill: true,
            tension: 0.3,
            pointRadius: 3,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { x: { ticks: { font: { size: 9 }, maxRotation: 0, autoSkip: true } }, y: { ticks: { font: { size: 9 } } } },
        plugins: { legend: { display: false } },
      },
    });
  } else {
    conteoDetalle.appendChild(nodoConteo("p", "text-[11px] text-slate-400 mt-1", "Con dos conteos o más verás aquí cómo va cambiando."));
  }

  // Dónde se actualiza sola.
  const donde = nodoConteo("div", "mt-3 pt-2 border-t border-slate-100");
  donde.appendChild(nodoConteo("p", "text-[11px] font-semibold text-slate-400 mb-0.5", "CON CADA CONTEO SE ACTUALIZA"));
  filaConteo(donde, "Mis cuentas", c.cuentaMovilNombre || "no", {
    alTocar: c.cuentaMovilNombre
      ? () => {
          const b = document.getElementById("openBancos");
          if (b) b.click();
        }
      : null,
  });
  filaConteo(donde, "Dónde está tu plata", c.lugarNombre || (c.nombre === "efectivo" ? "es lo que queda" : "no"), {
    alTocar: () => irAPanel("financeTabResumen"),
  });
  filaConteo(donde, "Total y caja", deuda ? "no suma (es deuda)" : "sí suma");
  conteoDetalle.appendChild(donde);

  // Sus anotaciones (solo las suyas).
  const lista = nodoConteo("div", "mt-3 pt-2 border-t border-slate-100 space-y-1.5");
  lista.appendChild(nodoConteo("p", "text-[11px] font-semibold text-slate-400", `ANOTACIONES DE ${c.etiqueta.toUpperCase()} (${c.anotaciones.length})`));
  if (!c.anotaciones.length) lista.appendChild(nodoConteo("p", "text-xs text-slate-400 py-2", "Sin anotaciones todavía."));
  c.anotaciones.slice(0, 80).forEach((e) => {
    const conteo = e.conteoId ? d.conteos.find((x) => x.id === e.conteoId) : null;
    const row = nodoConteo("div", "rounded-lg px-3 py-2 text-xs bg-slate-50 border border-slate-100");
    const arriba = nodoConteo("div", "flex items-center justify-between gap-2");
    const txt = nodoConteo("p", "font-semibold text-slate-800", (deuda ? "debes " : "") + formatSoles(e.monto));
    if (e.ultimo !== undefined && e.ultimo !== null) txt.appendChild(nodoConteo("span", "font-normal text-slate-500", ` · último ${formatSoles(e.ultimo)}`));
    arriba.appendChild(txt);
    arriba.appendChild(nodoConteo("span", "text-[10px] text-slate-400 shrink-0", fechaConteo(e.fecha, e.hora)));
    row.appendChild(arriba);
    if (!conteo && e.descripcion) row.appendChild(nodoConteo("p", "text-[11px] text-slate-500 truncate", e.descripcion));
    const acciones = nodoConteo("div", "flex flex-wrap gap-1 mt-1.5");
    if (conteo) {
      row.appendChild(nodoConteo("p", "text-[10px] text-slate-400", "De un conteo: se corrige el conteo entero."));
      acciones.appendChild(botonConteo("fa-pen", "Editar", "bg-white border border-slate-200 text-slate-600", () => editarConteoPanel(conteo)));
      acciones.appendChild(botonConteo("fa-rotate-left", "Deshacer", "bg-white border border-slate-200 text-slate-600", () => deshacerConteoPanel(conteo.id)));
    } else {
      acciones.appendChild(botonConteo("fa-pen", "Editar", "bg-white border border-slate-200 text-slate-600", () => editarAnotacionSuelta(e)));
      acciones.appendChild(botonConteo("fa-trash", "Borrar", "bg-white border border-rose-200 text-rose-600", () => borrarAnotacionSuelta(e)));
    }
    row.appendChild(acciones);
    lista.appendChild(row);
  });
  conteoDetalle.appendChild(lista);

  // Ajustes de esta cuenta.
  const aj = nodoConteo("details", "mt-3 pt-2 border-t border-slate-100");
  aj.appendChild(nodoConteo("summary", "text-xs font-semibold text-slate-500 cursor-pointer", "Ajustes de esta cuenta"));
  const claseSel = "w-full mt-0.5 bg-white rounded-xl px-3 py-2 text-xs border border-slate-200";
  function selector(etiqueta, campo, opciones, valor) {
    const label = nodoConteo("label", "block text-[11px] font-semibold text-slate-400 mt-2", etiqueta);
    const sel = nodoConteo("select", claseSel);
    opciones.forEach((o) => {
      const op = nodoConteo("option", "", o.label);
      op.value = o.valor;
      if (String(o.valor) === String(valor)) op.selected = true;
      sel.appendChild(op);
    });
    sel.addEventListener("change", async () => {
      try {
        await pedirConteo(`/api/finance/conteos/cuentas/${encodeURIComponent(c.nombre)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ [campo]: sel.value }),
        });
        await fetchConteos({ forzar: true });
        mostrarAviso("Guardado. Se usa desde tu próximo conteo.");
      } catch (err) {
        mostrarAviso("No se pudo guardar: " + err.message);
      }
    });
    label.appendChild(sel);
    aj.appendChild(label);
  }
  selector(
    "QUÉ ES",
    "tipo",
    [
      { valor: "dinero", label: "Plata que tienes (suma al total)" },
      { valor: "deuda", label: "Deuda, como una tarjeta de crédito (no suma)" },
    ],
    c.tipo
  );
  const opc = d.opciones || { cuentasMovil: [], lugares: [] };
  selector(
    "EN MIS CUENTAS ACTUALIZA",
    "cuentaMovil",
    [
      { valor: "auto", label: `Automático${c.cuentaMovil === "auto" ? ` (${c.cuentaMovilNombre || "ninguna"})` : ""}` },
      ...opc.cuentasMovil.map((x) => ({ valor: x.id, label: x.nombre })),
      { valor: "ninguna", label: "Ninguna" },
    ],
    c.cuentaMovil
  );
  selector(
    "EN DÓNDE ESTÁ TU PLATA ACTUALIZA",
    "lugar",
    [
      { valor: "auto", label: `Automático${c.lugar === "auto" ? ` (${c.lugarNombre || "ninguno"})` : ""}` },
      ...opc.lugares.map((x) => ({ valor: x.id, label: x.nombre })),
      { valor: "ninguno", label: "Ninguno" },
    ],
    c.lugar
  );
  const quitar = nodoConteo("button", "w-full mt-3 rounded-xl px-3 py-2 text-xs font-semibold bg-rose-50 text-rose-600 active:scale-95 transition-all", `Quitar la cuenta ${c.etiqueta}`);
  quitar.addEventListener("click", () => quitarCuentaConteo(c.nombre));
  aj.appendChild(quitar);
  conteoDetalle.appendChild(aj);
}

async function quitarCuentaConteo(nombre) {
  if (!confirm(`¿Quitar la cuenta "${etiquetaConteo(nombre)}"? Sus anotaciones no se borran: quedan en "Otras notas".`)) return;
  await fetch(`/api/finance/accounts/${encodeURIComponent(nombre)}`, { method: "DELETE" });
  if (conteoCuentaAbierta === nombre) conteoCuentaAbierta = null;
  await fetchAccountNames();
  await fetchConteos({ forzar: true });
  mostrarAviso("Cuenta quitada.", {
    label: "Deshacer",
    hacer: async () => {
      await fetch("/api/finance/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nombre }),
      });
      await fetchAccountNames();
      await fetchConteos({ forzar: true });
    },
  });
}

// ----- Los conteos que mandaste -----
function pintarConteoHistorial(d) {
  conteoHistorial.innerHTML = "";
  const lista = d.conteos || [];
  conteoHistorialVacio.classList.toggle("hidden", lista.length > 0);
  lista.forEach((c) => {
    const row = nodoConteo("div", `rounded-xl px-3 py-2 text-xs border ${c.deshecho ? "bg-slate-50 border-slate-100 opacity-70" : "bg-white border-slate-100"}`);
    row.setAttribute("data-conteo", c.id);
    const arriba = nodoConteo("div", "flex items-center justify-between gap-2");
    const izq = nodoConteo("p", "font-semibold text-slate-700", fechaConteo(c.fecha, c.hora));
    izq.appendChild(nodoConteo("span", "ml-1.5 rounded-full px-1.5 py-0.5 text-[9px] bg-slate-100 text-slate-500", c.origen === "panel" ? "panel" : "WhatsApp"));
    if (c.deshecho) izq.appendChild(nodoConteo("span", "ml-1 rounded-full px-1.5 py-0.5 text-[9px] bg-amber-100 text-amber-700", "deshecho"));
    if (c.soloRegistro) izq.appendChild(nodoConteo("span", "ml-1 rounded-full px-1.5 py-0.5 text-[9px] bg-sky-100 text-sky-700", "corregido"));
    arriba.appendChild(izq);
    arriba.appendChild(nodoConteo("span", `font-bold shrink-0 ${c.deshecho ? "text-slate-400 line-through" : "text-slate-800"}`, c.completo ? formatSoles(c.suma) : "parcial"));
    row.appendChild(arriba);
    row.appendChild(
      nodoConteo(
        "p",
        "text-[11px] text-slate-500 mt-0.5",
        c.lineas
          .map((l) => `${etiquetaConteo(l.cuenta)} ${l.tipo === "deuda" ? "debes " : ""}${formatSoles(l.saldo)}${l.ultimo !== null && l.ultimo !== undefined ? ` (últ. ${formatSoles(l.ultimo)})` : ""}`)
          .join(" · ")
      )
    );
    if (c.caja && !c.deshecho && Math.abs(c.caja.diferencia) >= 0.01) {
      row.appendChild(
        nodoConteo(
          "p",
          "text-[11px] text-slate-500",
          `Caja ${formatSoles(c.caja.antes)} → ${formatSoles(c.caja.despues)} (${c.caja.diferencia > 0 ? "sobraban" : "faltaban"} ${formatSoles(Math.abs(c.caja.diferencia))})`
        )
      );
    }
    if (c.totalEscrito !== null && c.totalEscrito !== undefined && Math.abs(c.totalEscrito - c.suma) >= 0.01) {
      row.appendChild(nodoConteo("p", "text-[11px] text-amber-600", `Escribiste total ${formatSoles(c.totalEscrito)}; la suma da ${formatSoles(c.suma)}.`));
    }
    const acciones = nodoConteo("div", "flex flex-wrap gap-1 mt-1.5");
    if (c.deshecho) {
      acciones.appendChild(botonConteo("fa-rotate-right", "Rehacer", "bg-white border border-slate-200 text-slate-600", () => rehacerConteoPanel(c.id)));
    } else {
      acciones.appendChild(botonConteo("fa-pen", "Editar", "bg-white border border-slate-200 text-slate-600", () => editarConteoPanel(c)));
      acciones.appendChild(botonConteo("fa-rotate-left", "Deshacer", "bg-white border border-slate-200 text-slate-600", () => deshacerConteoPanel(c.id)));
    }
    acciones.appendChild(botonConteo("fa-trash", "Borrar", "bg-white border border-rose-200 text-rose-600", () => borrarConteoPanel(c)));
    row.appendChild(acciones);
    conteoHistorial.appendChild(row);
  });
}

// ----- Recordatorio -----
function pintarRecordatorioConteo(d) {
  const r = d.recordatorio || { activo: true, hora: "23:00" };
  if (document.activeElement !== conteoRecordatorioActivo) conteoRecordatorioActivo.checked = Boolean(r.activo);
  if (document.activeElement !== conteoRecordatorioHora) conteoRecordatorioHora.value = r.hora || "23:00";
}

async function guardarRecordatorioConteo() {
  try {
    await pedirConteo("/api/finance/conteos/recordatorio", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activo: conteoRecordatorioActivo.checked, hora: conteoRecordatorioHora.value || "23:00" }),
    });
    mostrarAviso(conteoRecordatorioActivo.checked ? `Te aviso a las ${conteoRecordatorioHora.value || "23:00"} si no mandaste tu conteo.` : "Recordatorio apagado.");
  } catch (err) {
    mostrarAviso("No se pudo guardar: " + err.message);
  }
}
conteoRecordatorioActivo.addEventListener("change", guardarRecordatorioConteo);
conteoRecordatorioHora.addEventListener("change", guardarRecordatorioConteo);

// ----- Las cuentas (nombres) -----
function renderAccountNames(nombres) {
  accountNamesList.innerHTML = "";
  nombres.forEach((nombre) => {
    const chip = nodoConteo("div", "flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs bg-orange-50 text-orange-700");
    chip.appendChild(nodoConteo("span", "", etiquetaConteo(nombre)));
    const removeBtn = nodoConteo("button", "opacity-60 hover:opacity-100");
    removeBtn.innerHTML = '<i class="fa-solid fa-xmark text-[10px]"></i>';
    removeBtn.setAttribute("aria-label", "Quitar " + nombre);
    removeBtn.addEventListener("click", () => quitarCuentaConteo(nombre));
    chip.appendChild(removeBtn);
    accountNamesList.appendChild(chip);
  });
}

async function fetchAccountNames() {
  try {
    const res = await fetch("/api/finance/accounts");
    const data = await res.json();
    renderAccountNames(data.nombres || []);
  } catch (err) {
    console.error("No se pudo obtener las cuentas de referencia:", err);
  }
}

addAccountNameBtn.addEventListener("click", async () => {
  const nombre = accountNameInput.value.trim();
  if (!nombre) return;
  await fetch("/api/finance/accounts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nombre }),
  });
  accountNameInput.value = "";
  await fetchAccountNames();
  await fetchConteos({ forzar: true });
  mostrarAviso(`Cuenta "${nombre}" agregada.`);
});

// ----- Notas viejas sin cuenta -----
function editarAnotacionSuelta(e) {
  abrirHojaSimple({
    titulo: `Editar anotación (${etiquetaConteo(e.cuenta)})`,
    campos: [
      { id: "monto", etiqueta: "Monto", tipo: "numero", valor: e.monto },
      { id: "ultimo", etiqueta: "Último movimiento (opcional)", tipo: "numero", valor: e.ultimo },
    ],
    alGuardar: async (v) => {
      if (!Number.isFinite(v.monto) || v.monto < 0) {
        mostrarAviso("Pon un monto válido.");
        return false;
      }
      const cuerpo = { monto: v.monto };
      cuerpo.ultimo = Number.isFinite(v.ultimo) ? v.ultimo : null;
      const res = await fetch(`/api/finance/accounts/entries/${e.index}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
      });
      if (!res.ok) throw new Error("no se pudo");
      await fetchConteos({ forzar: true });
      mostrarAviso("Anotación guardada.", {
        label: "Deshacer",
        hacer: async () => {
          await fetch(`/api/finance/accounts/entries/${e.index}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ monto: e.monto, ultimo: e.ultimo === undefined ? null : e.ultimo }),
          });
          await fetchConteos({ forzar: true });
        },
      });
    },
    alEliminar: () => borrarAnotacionSuelta(e),
    textoEliminar: "Borrar",
  });
}

async function borrarAnotacionSuelta(e) {
  if (!confirm(`¿Borrar la anotación de ${formatSoles(e.monto)} (${etiquetaConteo(e.cuenta)})?`)) return;
  await fetch(`/api/finance/accounts/entries/${e.index}`, { method: "DELETE" });
  await fetchConteos({ forzar: true });
  mostrarAviso("Anotación borrada.", {
    label: "Deshacer",
    hacer: async () => {
      await fetch("/api/finance/accounts/entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cuenta: e.cuenta, monto: e.monto, descripcion: e.descripcion, ultimo: e.ultimo, fecha: e.fecha, hora: e.hora }),
      });
      await fetchConteos({ forzar: true });
    },
  });
}

function renderAccountEntries(entradas) {
  accountEntriesList.innerHTML = "";
  conteoSueltasWrap.classList.toggle("hidden", entradas.length === 0);
  accountEntriesEmpty.classList.toggle("hidden", entradas.length > 0);
  entradas.forEach((e) => {
    const row = nodoConteo("button", "w-full text-left flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs bg-white border border-slate-100");
    const info = nodoConteo("div", "min-w-0");
    info.appendChild(nodoConteo("p", "font-semibold text-slate-800 truncate", `${formatSoles(e.monto)} · ${e.cuenta}`));
    info.appendChild(nodoConteo("p", "text-slate-400", `${e.fecha} ${e.hora}${e.descripcion ? " · " + e.descripcion : ""}`));
    row.appendChild(info);
    row.appendChild(nodoConteo("i", "fa-solid fa-pen text-slate-300 shrink-0"));
    row.addEventListener("click", () => editarAnotacionSuelta(e));
    accountEntriesList.appendChild(row);
  });
}

// ----- Pedir y pintar todo -----
async function fetchConteos({ forzar = false } = {}) {
  try {
    const res = await fetch("/api/finance/conteos");
    if (!res.ok) return;
    const data = await res.json();
    const firma = JSON.stringify(data);
    if (!forzar && firma === conteoFirma) return;
    conteoFirma = firma;
    conteoEstado = data;
    if (conteoCuentaAbierta && !data.cuentas.some((c) => c.nombre === conteoCuentaAbierta)) conteoCuentaAbierta = null;
    pintarConteoTotal(data);
    pintarConteoCuentas(data);
    pintarConteoDetalle();
    pintarConteoHistorial(data);
    pintarRecordatorioConteo(data);
    renderAccountEntries(data.sueltas || []);
  } catch (err) {
    console.error("No se pudo obtener los conteos:", err);
  }
}

// Lo de siempre: la pestaña pedía las notas sueltas. Ahora pide todo.
async function fetchAccountEntries() {
  await fetchConteos({ forzar: true });
}

// Si mandas el conteo por WhatsApp con la pestaña abierta, aparece solo.
setInterval(() => {
  if (document.hidden || !financeTabCuentasPanel || financeTabCuentasPanel.classList.contains("hidden")) return;
  if (hojaSimpleNodo) return; // no se repinta mientras escribes
  fetchConteos();
}, 15000);

// ---------- Finanzas: Gráficos ----------
let chartCategoriasInstance = null;
let chartGananciasGastosInstance = null;
let chartMensualInstance = null;
let chartEfectivoInstance = null;
let chartProduccionInstance = null;

const CHART_PALETTE = ["#22C55E", "#3B82F6", "#F59E0B", "#EF4444", "#8B5CF6", "#14B8A6", "#EC4899", "#84CC16", "#6366F1", "#F97316"];

// Mes que se está mostrando en el gráfico de categorías (se conserva
// mientras el usuario siga en la pestaña, aunque se refresquen los datos).
let mesCategoriasSeleccionado = null;
const chartCategoriasMesSelect = document.getElementById("chartCategoriasMes");

async function fetchChartCategorias(mes) {
  mesCategoriasSeleccionado = mes;
  try {
    const res = await fetch(`/api/budget/categories?mes=${encodeURIComponent(mes)}`);
    const data = await res.json();
    renderChartCategorias(data.categorias || []);
  } catch (err) {
    console.error("No se pudo obtener las categorías del mes:", err);
  }
}

chartCategoriasMesSelect.addEventListener("change", () => {
  fetchChartCategorias(chartCategoriasMesSelect.value);
});

// Arma la lista de meses disponibles (los del historial de cierres + el
// actual) para que el usuario pueda elegir cuál ver en "Gasto por
// categoría", que si no queda fijo en el mes en curso.
function poblarSelectorMesCategorias(meses, mesActual) {
  const valorPrevio = mesCategoriasSeleccionado && meses.includes(mesCategoriasSeleccionado) ? mesCategoriasSeleccionado : mesActual;
  chartCategoriasMesSelect.innerHTML = "";
  meses.forEach((m) => {
    const opt = document.createElement("option");
    opt.value = m;
    const [anio, mes] = m.split("-");
    opt.textContent = `${MESES_CORTO[Number(mes) - 1]} ${anio}${m === mesActual ? " (actual)" : ""}`;
    if (m === valorPrevio) opt.selected = true;
    chartCategoriasMesSelect.appendChild(opt);
  });
  mesCategoriasSeleccionado = valorPrevio;
}

async function fetchGraficos() {
  try {
    const [historyRes, productionRes] = await Promise.all([
      fetch("/api/finance/history"),
      fetch("/api/finance/production-goals"),
    ]);
    const historyData = await historyRes.json();
    const productionData = await productionRes.json();

    const mesActual = historyData.hoy && historyData.hoy.fecha ? historyData.hoy.fecha.slice(0, 7) : new Date().toISOString().slice(0, 7);
    const mesesDisponibles = Array.from(new Set([...(historyData.meses || []), mesActual])).sort().reverse();
    poblarSelectorMesCategorias(mesesDisponibles, mesActual);
    await fetchChartCategorias(mesCategoriasSeleccionado);

    renderChartHistoria(historyData.cierres || [], historyData.hoy);
    renderChartMensual(historyData.cierres || [], historyData.hoy);
    renderChartProduccion(productionData.hoy);
    renderChartDiaSemana(historyData.cierres || [], historyData.hoy);
    fetchChartLocales(mesGraficoLocales);
    renderMapaActividad();
  } catch (err) {
    console.error("No se pudo obtener los datos para los gráficos:", err);
  }
}

function renderChartCategorias(categorias) {
  // Solo categorías de límite mensual (gasto real de este mes); las de
  // tipo "meta" (Junta, Cuzco, Universidad) son ahorro de largo plazo, no
  // gasto del mes, así que no van en este gráfico.
  const gastos = categorias
    .filter((c) => c.tipo === "limite" && c.gastado > 0)
    .sort((a, b) => b.gastado - a.gastado);

  const canvas = document.getElementById("chartCategorias");
  const empty = document.getElementById("chartCategoriasEmpty");

  if (gastos.length === 0) {
    canvas.classList.add("hidden");
    empty.classList.remove("hidden");
    return;
  }
  canvas.classList.remove("hidden");
  empty.classList.add("hidden");

  if (chartCategoriasInstance) chartCategoriasInstance.destroy();
  chartCategoriasInstance = new Chart(canvas, {
    type: "doughnut",
    data: {
      labels: gastos.map((c) => c.label),
      datasets: [
        {
          data: gastos.map((c) => c.gastado),
          backgroundColor: gastos.map((_, i) => CHART_PALETTE[i % CHART_PALETTE.length]),
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 10 } } } },
      // Ver un grafico y no poder entrar a lo que muestra deja la pregunta
      // a medias: tocar una porcion abre el detalle de esa categoria.
      onClick: (evt, elementos) => {
        if (!elementos.length) return;
        const cat = gastos[elementos[0].index];
        if (!cat) return;
        abrirDesglose({
          tipo: "gasto",
          titulo: cat.label,
          periodo: "mes",
          filtroExtra: (m) => (m.categoriaEfectiva || "otros") === cat.id,
        });
      },
    },
  });
}

function renderChartHistoria(cierres, hoy) {
  // Últimos 13 días ya cerrados + el día de hoy en curso, para que el
  // gráfico llegue hasta el momento actual.
  const dias = cierres.slice(-13).map((c) => ({
    fecha: c.fecha,
    ganancias: c.ganancias,
    gastos: c.gastos,
    esperado: c.esperado,
  }));
  if (hoy && hoy.fecha) {
    dias.push({ fecha: hoy.fecha, ganancias: hoy.ganancias, gastos: hoy.gastos, esperado: hoy.esperado });
  }

  const labels = dias.map((d) => d.fecha.slice(5)); // "MM-DD"

  const canvasBar = document.getElementById("chartGananciasGastos");
  if (chartGananciasGastosInstance) chartGananciasGastosInstance.destroy();
  chartGananciasGastosInstance = new Chart(canvasBar, {
    type: "bar",
    data: {
      labels,
      datasets: [
        { label: "Ganancias", data: dias.map((d) => d.ganancias), backgroundColor: "#22C55E" },
        { label: "Gastos", data: dias.map((d) => d.gastos), backgroundColor: "#EF4444" },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { x: { ticks: { font: { size: 9 } } }, y: { beginAtZero: true } },
      plugins: { legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 10 } } } },
    },
  });

  const canvasLine = document.getElementById("chartEfectivo");
  if (chartEfectivoInstance) chartEfectivoInstance.destroy();
  chartEfectivoInstance = new Chart(canvasLine, {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Efectivo esperado",
          data: dias.map((d) => d.esperado),
          borderColor: "#3B82F6",
          backgroundColor: "rgba(59, 130, 246, 0.15)",
          fill: true,
          tension: 0.3,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { x: { ticks: { font: { size: 9 } } } },
      plugins: { legend: { display: false } },
    },
  });
}

const MESES_CORTO = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const DIAS_CORTO = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];

// Mapa de calor de cuándo entran los repartos. Solo se dibujan las horas
// en las que realmente hubo actividad, para que en el celular no queden
// 24 columnas casi todas vacías.
async function renderMapaActividad() {
  const contenedor = document.getElementById("mapaActividad");
  const resumen = document.getElementById("mapaActividadResumen");
  let data;
  try {
    data = await (await fetch("/api/finance/actividad")).json();
  } catch (err) {
    console.error("No se pudo obtener la actividad:", err);
    return;
  }

  const horasConDatos = data.porHora.filter((h) => h.pedidos > 0).map((h) => h.hora);
  contenedor.innerHTML = "";
  resumen.innerHTML = "";
  if (horasConDatos.length === 0) {
    contenedor.innerHTML = '<p class="text-xs text-slate-400 text-center py-4">Todavía no hay repartos registrados.</p>';
    return;
  }

  const maximo = Math.max(...data.celdas.flat().map((c) => c.total));
  const tabla = document.createElement("table");
  tabla.className = "w-full text-[10px] border-separate";
  tabla.style.borderSpacing = "2px";

  const thead = document.createElement("thead");
  const filaCabecera = document.createElement("tr");
  filaCabecera.appendChild(document.createElement("th"));
  horasConDatos.forEach((h) => {
    const th = document.createElement("th");
    th.className = "text-slate-400 font-normal";
    th.textContent = String(h).padStart(2, "0");
    filaCabecera.appendChild(th);
  });
  thead.appendChild(filaCabecera);
  tabla.appendChild(thead);

  const tbody = document.createElement("tbody");
  // Lunes primero, domingo al final: es como se lee una semana.
  [1, 2, 3, 4, 5, 6, 0].forEach((dow) => {
    const fila = document.createElement("tr");
    const etiqueta = document.createElement("td");
    etiqueta.className = "text-slate-500 font-semibold pr-1 whitespace-nowrap";
    etiqueta.textContent = DIAS_CORTO[dow];
    fila.appendChild(etiqueta);

    horasConDatos.forEach((h) => {
      const celda = data.celdas[dow][h];
      const td = document.createElement("td");
      const intensidad = maximo > 0 ? celda.total / maximo : 0;
      td.className = "rounded text-center";
      td.style.height = "22px";
      td.style.backgroundColor = celda.total > 0 ? `rgba(34, 197, 94, ${0.15 + intensidad * 0.85})` : "#F1F5F9";
      td.style.color = intensidad > 0.5 ? "#fff" : "#475569";
      td.textContent = celda.pedidos > 0 ? celda.pedidos : "";
      td.title = `${DIAS_CORTO[dow]} ${String(h).padStart(2, "0")}:00 — ${celda.pedidos} repartos, ${formatSoles(celda.total)}`;
      fila.appendChild(td);
    });
    tbody.appendChild(fila);
  });
  tabla.appendChild(tbody);
  contenedor.appendChild(tabla);

  const pie = document.createElement("p");
  pie.className = "text-[10px] text-slate-400 mt-2 text-center";
  pie.textContent = "El número es la cantidad de repartos de esa hora.";
  contenedor.appendChild(pie);

  // Mejor y peor día, por promedio de lo cobrado en cada día trabajado.
  const conDatos = data.porDia.filter((d) => d.veces > 0).sort((a, b) => b.promedio - a.promedio);
  if (conDatos.length >= 2) {
    const mejor = conDatos[0];
    const peor = conDatos[conDatos.length - 1];
    resumen.appendChild(tarjetaResumen(`${DIAS_CORTO[mejor.dow]} · ${formatSoles(mejor.promedio)}`, "tu mejor día"));
    resumen.appendChild(tarjetaResumen(`${DIAS_CORTO[peor.dow]} · ${formatSoles(peor.promedio)}`, "tu día más flojo"));
  }
  const mejorHora = data.porHora.slice().sort((a, b) => b.total - a.total)[0];
  if (mejorHora && mejorHora.pedidos > 0) {
    resumen.appendChild(
      tarjetaResumen(`${String(mejorHora.hora).padStart(2, "0")}:00`, `tu hora pico · ${mejorHora.pedidos} repartos`)
    );
    const totalPedidos = data.porHora.reduce((s, h) => s + h.pedidos, 0);
    const nocturnos = data.porHora.filter((h) => h.hora >= 19 || h.hora <= 1).reduce((s, h) => s + h.pedidos, 0);
    resumen.appendChild(tarjetaResumen(`${Math.round((nocturnos / totalPedidos) * 100)}%`, "entra de 7pm a 1am"));
  }
}

// Agrupa los cierres diarios (hasta 90 días de historial) por mes, para ver
// cómo vino cada mes anterior en ganancias/gastos, no solo los últimos 14
// días. Incluye el mes en curso sumando lo que va del día de hoy.
function renderChartMensual(cierres, hoy) {
  const porMes = {};
  const sumarA = (mesLabel, ganancias, gastos) => {
    if (!porMes[mesLabel]) porMes[mesLabel] = { ganancias: 0, gastos: 0 };
    porMes[mesLabel].ganancias += ganancias;
    porMes[mesLabel].gastos += gastos;
  };
  cierres.forEach((c) => sumarA(c.fecha.slice(0, 7), c.ganancias, c.gastos));
  if (hoy && hoy.fecha) sumarA(hoy.fecha.slice(0, 7), hoy.ganancias, hoy.gastos);

  const meses = Object.keys(porMes).sort();

  const canvas = document.getElementById("chartMensual");
  const empty = document.getElementById("chartMensualEmpty");

  if (meses.length === 0) {
    canvas.classList.add("hidden");
    empty.classList.remove("hidden");
    return;
  }
  canvas.classList.remove("hidden");
  empty.classList.add("hidden");

  const labels = meses.map((m) => {
    const [anio, mes] = m.split("-");
    return `${MESES_CORTO[Number(mes) - 1]} ${anio.slice(2)}`;
  });

  if (chartMensualInstance) chartMensualInstance.destroy();
  chartMensualInstance = new Chart(canvas, {
    type: "bar",
    data: {
      labels,
      datasets: [
        { label: "Ganancias", data: meses.map((m) => porMes[m].ganancias), backgroundColor: "#22C55E" },
        { label: "Gastos", data: meses.map((m) => porMes[m].gastos), backgroundColor: "#EF4444" },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { y: { beginAtZero: true } },
      plugins: { legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 10 } } } },
    },
  });
}

// progreso viene de GET /api/finance/production-goals -> campo "hoy"
// (null si el mes en curso no tiene una meta de producción configurada).
function renderChartProduccion(progreso) {
  const canvas = document.getElementById("chartProduccion");
  const empty = document.getElementById("chartProduccionEmpty");

  if (!progreso) {
    canvas.classList.add("hidden");
    empty.classList.remove("hidden");
    return;
  }
  canvas.classList.remove("hidden");
  empty.classList.add("hidden");

  const generadoTotal = progreso.generadoAcumulado + progreso.generadoHoy;

  if (chartProduccionInstance) chartProduccionInstance.destroy();
  chartProduccionInstance = new Chart(canvas, {
    type: "bar",
    data: {
      labels: ["Meta del mes", "Generado hasta hoy"],
      datasets: [
        {
          data: [progreso.metaMensualReferencia, generadoTotal],
          backgroundColor: [
            "#FDE68A",
            generadoTotal >= progreso.metaMensualReferencia ? "#22C55E" : "#F59E0B",
          ],
        },
      ],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      scales: { x: { beginAtZero: true } },
      plugins: { legend: { display: false } },
    },
  });
}

// ---------- Finanzas: Metas ----------
const ahorroMontoInput = document.getElementById("ahorroMontoInput");
const ahorroPlanDesde = document.getElementById("ahorroPlanDesde");
const ahorroPlanHasta = document.getElementById("ahorroPlanHasta");
const ahorroGuardarBtn = document.getElementById("ahorroGuardarBtn");
const ahorroProgreso = document.getElementById("ahorroProgreso");
const ahorroPlanPeriodo = document.getElementById("ahorroPlanPeriodo");
const ahorroEstado = document.getElementById("ahorroEstado");
const diasLibresSemana = document.getElementById("diasLibresSemana");
const diasLibresConteo = document.getElementById("diasLibresConteo");
const diasLibresFechas = document.getElementById("diasLibresFechas");
const diaLibreFecha = document.getElementById("diaLibreFecha");
const diaLibreAddBtn = document.getElementById("diaLibreAddBtn");
const metaAutoDiaria = document.getElementById("metaAutoDiaria");
const metaAutoSemanal = document.getElementById("metaAutoSemanal");
const metaAutoMensual = document.getElementById("metaAutoMensual");
const metaAutoCubierto = document.getElementById("metaAutoCubierto");
const metaAutoNecesito = document.getElementById("metaAutoNecesito");
const metaAutoTengo = document.getElementById("metaAutoTengo");
const metaAutoFalta = document.getElementById("metaAutoFalta");
const metaAutoDias = document.getElementById("metaAutoDias");
const metaAutoDesglose = document.getElementById("metaAutoDesglose");
const metaAutoAtrasados = document.getElementById("metaAutoAtrasados");
const metaAutoAtrasadosTxt = document.getElementById("metaAutoAtrasadosTxt");
const metaAutoDetalle = document.getElementById("metaAutoDetalle");
const metaAutoToggle = document.getElementById("metaAutoToggle");
const metaAutoToggleTxt = document.getElementById("metaAutoToggleTxt");
const metaAutoFecha = document.getElementById("metaAutoFecha");
const metaAutoPeriodo = document.getElementById("metaAutoPeriodo");
const metaAutoMensualLabel = document.getElementById("metaAutoMensualLabel");
const metaAutoPorCobrar = document.getElementById("metaAutoPorCobrar");

// Hasta que fecha se calculan las metas. null = hasta fin de mes.
let metaHasta = null;
let metaRangoActivo = "mes";
let metaHoyLabel = null; // el hoy del servidor, para no depender del reloj del celular
const goalSavedMsg = document.getElementById("goalSavedMsg");
const goalProgressList = document.getElementById("goalProgressList");
const ahorroMetaTxt = document.getElementById("ahorroMetaTxt");
const ahorroActualTxt = document.getElementById("ahorroActualTxt");
const ahorroFaltaTxt = document.getElementById("ahorroFaltaTxt");
const ahorroRecomendadoTxt = document.getElementById("ahorroRecomendadoTxt");
const ahorroDesde = document.getElementById("ahorroDesde");
const ahorroHasta = document.getElementById("ahorroHasta");
const ahorroRangoTxt = document.getElementById("ahorroRangoTxt");
const proyeccionTxt = document.getElementById("proyeccionTxt");
const comparativaTxt = document.getElementById("comparativaTxt");
const compromisosList = document.getElementById("compromisosList");
const compromisosTotalTxt = document.getElementById("compromisosTotalTxt");

async function fetchGoalsAndProgress() {
  try {
    const [goalsRes, progressRes] = await Promise.all([
      fetch("/api/finance/goals"),
      fetch("/api/finance/goals/progress" + (metaHasta ? "?hasta=" + encodeURIComponent(metaHasta) : "")),
    ]);
    const goalsData = await goalsRes.json();
    const progressData = await progressRes.json();
    renderGoalInputs(goalsData.goals || {});
    renderGoalProgress(progressData);
  } catch (err) {
    console.error("No se pudo obtener las metas:", err);
    // Que no quede en "Calculando…" para siempre si el servidor no respondio.
    if (resumenMetaTexto) resumenMetaTexto.textContent = "No se pudo cargar. Baja para recargar.";
  }
}

// Solo se escribe el plan de ahorro; las metas las calcula la app sola.
// No se pisan las casillas mientras el usuario las esta editando: si ya
// escribio algo y todavia no guardo, se respeta lo suyo.
let ahorroEditando = false;
function renderGoalInputs(goals) {
  const plan = goals.ahorro || {};
  if (minimoDiarioInput && !minimoEditando && goals.automaticas) {
    minimoDiarioInput.value = goals.automaticas.minimoDiario > 0 ? goals.automaticas.minimoDiario : "";
  }
  if (ahorroEditando) return;
  ahorroMontoInput.value = plan.monto || "";
  ahorroPlanDesde.value = plan.desde || "";
  ahorroPlanHasta.value = plan.hasta || "";
}

[ahorroMontoInput, ahorroPlanDesde, ahorroPlanHasta].forEach((el) => {
  if (el) el.addEventListener("input", () => { ahorroEditando = true; });
});

// ---------- Tu mínimo por día ----------
const minimoDiarioInput = document.getElementById("minimoDiarioInput");
const minimoDiarioBtn = document.getElementById("minimoDiarioBtn");
const minimoDiarioMsg = document.getElementById("minimoDiarioMsg");
let minimoEditando = false;
if (minimoDiarioInput) minimoDiarioInput.addEventListener("input", () => { minimoEditando = true; });

if (minimoDiarioBtn) {
  minimoDiarioBtn.addEventListener("click", async () => {
    const valor = minimoDiarioInput.value.trim();
    const monto = valor === "" ? 0 : parseFloat(valor);
    minimoDiarioMsg.classList.remove("hidden");
    if (!Number.isFinite(monto) || monto < 0) {
      minimoDiarioMsg.className = "text-xs mt-2 text-brand-red";
      minimoDiarioMsg.textContent = "Escribe un monto (o 0 para no usar ninguno).";
      return;
    }
    minimoDiarioBtn.disabled = true;
    try {
      const res = await fetch("/api/finance/minimo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monto }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "No se pudo guardar.");
      minimoEditando = false;
      minimoDiarioMsg.className = "text-xs mt-2 text-emerald-700";
      minimoDiarioMsg.textContent =
        d.minimo > 0 ? "Guardado: tu mínimo es " + formatSoles(d.minimo) + " por día." : "Listo: ya no se usa ningún mínimo.";
      fetchGoalsAndProgress();
    } catch (err) {
      minimoDiarioMsg.className = "text-xs mt-2 text-brand-red";
      minimoDiarioMsg.textContent = err.message;
    }
    minimoDiarioBtn.disabled = false;
  });
}

// Las tres metas y el desglose de donde sale el numero. Todo viene ya
// calculado del servidor para que el panel y el bot digan lo mismo.
function renderMetasAutomaticas(m) {
  if (!m) return;
  metaAutoDiaria.textContent = formatSoles(m.diaria);
  metaAutoSemanal.textContent = formatSoles(m.semanal);
  metaAutoMensual.textContent = formatSoles(m.mensual);
  metaAutoCubierto.classList.toggle("hidden", !m.cubierto);

  metaAutoNecesito.textContent = formatSoles(m.necesito);
  metaAutoTengo.textContent = formatSoles(m.tengo);
  metaAutoFalta.textContent = formatSoles(m.falta);
  // Si descansa algun dia, se aclara: no es lo mismo "6 dias que quedan"
  // que "5 dias que vas a trabajar", y la meta se divide entre los de
  // trabajo.
  const habiles = m.diasHabiles || m.diasRestantes;
  metaAutoDias.textContent =
    habiles === m.diasRestantes ? m.diasRestantes : habiles + " que trabajas, de " + m.diasRestantes;
  // "Te falta" ya descuenta lo de hoy; la meta de HOY no, porque lo de hoy
  // es avance de esa meta. Se aclara para que los dos números no choquen.
  const metaAutoHoyNota = document.getElementById("metaAutoHoyNota");
  if (metaAutoHoyNota) {
    const h = m.hoy;
    const mostrar = h && !h.esLibre && h.ganado > 0;
    metaAutoHoyNota.classList.toggle("hidden", !mostrar);
    if (mostrar) {
      metaAutoHoyNota.textContent =
        "Ya descontado lo que hiciste hoy (" + formatSoles(h.ganado) + "), que cuenta como avance de tu meta de hoy de " +
        formatSoles(h.meta) + ".";
    }
  }

  // El hoy viene del servidor: el reloj del celular puede estar corrido.
  metaHoyLabel = m.desde;
  metaAutoPeriodo.textContent =
    "De hoy (" + ddmm(m.desde) + ") al " + ddmm(m.hasta) + " · " +
    m.diasRestantes + (m.diasRestantes === 1 ? " día" : " días");
  // El tercer recuadro no siempre es "el mes": depende de hasta cuando pidio.
  metaAutoMensualLabel.textContent = m.esFinDeMes ? "EL MES" : "HASTA " + ddmm(m.hasta);
  pintarRangoActivo();
  pintarConteoLibres(m);

  // Los vencidos sin marcar SÍ suman a la meta: si no los pagó, los sigue
  // debiendo. Se avisan igual, por si ya los pagó y le falta marcarlos.
  const atrasados = (m.detalle.atrasados && m.detalle.atrasados.items) || [];
  metaAutoAtrasados.classList.toggle("hidden", atrasados.length === 0);
  if (atrasados.length > 0) {
    const nombres = atrasados.map((p) => p.label).join(", ");
    const varios = atrasados.length > 1;
    metaAutoAtrasadosTxt.textContent =
      atrasados.length + " pago" + (varios ? "s" : "") + " con fecha ya vencida sin marcar como pagado (" + nombres + ", " +
      formatSoles(m.detalle.atrasados.total) + "). Ya " + (varios ? "están sumados" : "está sumado") +
      " en tu meta. Si ya " + (varios ? "los" : "lo") + " pagaste, toca \"Ya pagué\" en Pendientes y tu meta baja.";
  }

  // Lo que le deben no entra en la cuenta, pero se avisa: si lo cobra,
  // su meta baja de verdad.
  const porCobrar = (m.detalle.porCobrar && m.detalle.porCobrar.total) || 0;
  metaAutoPorCobrar.classList.toggle("hidden", porCobrar <= 0);
  if (porCobrar > 0) {
    metaAutoPorCobrar.textContent =
      "Además te deben " + formatSoles(porCobrar) + ". No se cuenta acá porque todavía no la tienes; si la cobras, tu meta baja.";
  }

  metaAutoDesglose.innerHTML = "";
  [
    ["Pagos atrasados", (m.detalle.atrasados && m.detalle.atrasados.total) || 0],
    ["Pendientes por pagar", m.detalle.pendientes.total],
    ["Gastos programados", m.detalle.programados.total],
    ["Préstamos por devolver", (m.detalle.prestamos && m.detalle.prestamos.total) || 0],
    ["Tu meta de ahorro", m.detalle.ahorro.total],
  ]
    .filter(([, monto]) => monto > 0)
    .forEach(([label, monto]) => {
      const row = document.createElement("div");
      row.className = "flex items-center justify-between gap-2";
      const nombre = document.createElement("span");
      nombre.className = "text-slate-500";
      nombre.textContent = label;
      const valor = document.createElement("span");
      valor.className = "font-semibold text-slate-600 shrink-0";
      valor.textContent = formatSoles(monto);
      row.appendChild(nombre);
      row.appendChild(valor);
      metaAutoDesglose.appendChild(row);
    });
}

if (metaAutoToggle) {
  metaAutoToggle.addEventListener("click", () => {
    const oculto = metaAutoDetalle.classList.toggle("hidden");
    metaAutoToggleTxt.textContent = oculto ? "Ver de dónde sale" : "Ocultar";
  });
}

function ddmm(label) {
  return label ? label.slice(8, 10) + "/" + label.slice(5, 7) : "";
}

// La proxima quincena: la de este mes si todavia no paso, si no la del
// mes que viene. Sirve para "cuanto tengo que hacer por dia hasta el 15".
function proximaQuincena(hoyLabel) {
  const y = Number(hoyLabel.slice(0, 4));
  const mo = Number(hoyLabel.slice(5, 7));
  const d = Number(hoyLabel.slice(8, 10));
  if (d < 15) return hoyLabel.slice(0, 8) + "15";
  const moSig = mo === 12 ? 1 : mo + 1;
  const ySig = mo === 12 ? y + 1 : y;
  return ySig + "-" + String(moSig).padStart(2, "0") + "-15";
}

function pintarRangoActivo() {
  document.querySelectorAll(".meta-rango-btn").forEach((b) => {
    const activo = b.dataset.metaRango === metaRangoActivo;
    b.className =
      "meta-rango-btn flex-1 text-xs rounded-lg px-2 py-2 border transition-all active:scale-95 " +
      (activo
        ? "bg-brand-green text-white border-brand-green font-semibold"
        : "bg-white text-slate-600 border-slate-200");
  });
}

document.querySelectorAll(".meta-rango-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const rango = btn.dataset.metaRango;
    metaRangoActivo = rango;
    if (rango === "mes") {
      metaHasta = null;
      metaAutoFecha.classList.add("hidden");
    } else if (rango === "quincena") {
      metaHasta = proximaQuincena(metaHoyLabel || new Date().toISOString().slice(0, 10));
      metaAutoFecha.classList.add("hidden");
    } else {
      metaAutoFecha.classList.remove("hidden");
      if (metaHoyLabel) metaAutoFecha.min = metaHoyLabel;
      if (!metaAutoFecha.value) {
        // Todavia no eligio dia: se espera al change para no recalcular.
        pintarRangoActivo();
        return;
      }
      metaHasta = metaAutoFecha.value;
    }
    pintarRangoActivo();
    fetchGoalsAndProgress();
  });
});

if (metaAutoFecha) {
  metaAutoFecha.addEventListener("change", () => {
    if (!metaAutoFecha.value) return;
    metaRangoActivo = "fecha";
    metaHasta = metaAutoFecha.value;
    pintarRangoActivo();
    fetchGoalsAndProgress();
  });
}

// Cuanto ahorro entre dos fechas que el elige. Ahorro = ganancias menos
// gastos de esos dias, o sea lo que de verdad le quedo.
async function cargarAhorroRango() {
  if (!ahorroDesde.value || !ahorroHasta.value) {
    ahorroRangoTxt.className = "text-xs text-slate-500 mt-2";
    ahorroRangoTxt.textContent = "Elige las dos fechas.";
    return;
  }
  ahorroRangoTxt.className = "text-xs text-slate-400 mt-2";
  ahorroRangoTxt.textContent = "Calculando...";
  try {
    const res = await fetch(
      "/api/finance/ahorro-rango?desde=" + encodeURIComponent(ahorroDesde.value) +
        "&hasta=" + encodeURIComponent(ahorroHasta.value)
    );
    const d = await res.json();
    if (!res.ok) throw new Error(d.error || "error");
    const guardo = d.ahorro >= 0;
    ahorroRangoTxt.className = "text-xs mt-2 " + (guardo ? "text-emerald-700" : "text-brand-red");
    ahorroRangoTxt.textContent =
      "Del " + ddmm(d.desde) + " al " + ddmm(d.hasta) + " " +
      (guardo ? "ahorraste " : "gastaste de más ") + formatSoles(Math.abs(d.ahorro)) + ". " +
      "Ganaste " + formatSoles(d.ganancias) + " y gastaste " + formatSoles(d.gastos) + ".";
  } catch (err) {
    ahorroRangoTxt.className = "text-xs text-slate-400 mt-2";
    ahorroRangoTxt.textContent = "No se pudo calcular.";
  }
}

if (ahorroDesde) ahorroDesde.addEventListener("change", cargarAhorroRango);
if (ahorroHasta) ahorroHasta.addEventListener("change", cargarAhorroRango);

function renderGoalProgress(data) {
  renderMetasAutomaticas(data.automaticas);
  pintarMetaEnResumen(data);
  pintarCierre(data);
  pintarRitmo(data);
  goalProgressList.innerHTML = "";
  // Una sola barra: cuanto de lo que necesita ya tiene cubierto.
  // Antes habia tres (diaria/semanal/mensual) y estaban mal por
  // construccion: comparaban lo ACUMULADO de la semana o del mes contra
  // una meta que mira de HOY en adelante, asi que siempre salian llenas.
  // La diaria ademas se perseguia la cola: ganar mas bajaba la meta.
  const m = data.automaticas;
  if (!m || m.necesito <= 0) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400 text-center py-4";
    p.textContent = "No tienes nada que pagar de aquí a fin de mes.";
    goalProgressList.appendChild(p);
  } else {
    const pct = Math.min(Math.max(m.tengo / m.necesito, 0), 1);

    const header = document.createElement("div");
    header.className = "flex items-center justify-between mb-1 text-xs";
    const nombre = document.createElement("span");
    nombre.className = "font-semibold text-slate-700";
    nombre.textContent = "Cubierto";
    const valores = document.createElement("span");
    valores.className = "text-slate-500";
    valores.textContent = formatSoles(m.tengo) + " / " + formatSoles(m.necesito);
    header.appendChild(nombre);
    header.appendChild(valores);

    const barBg = document.createElement("div");
    barBg.className = "w-full h-2 rounded-full bg-slate-100 overflow-hidden";
    const bar = document.createElement("div");
    bar.className = m.cubierto ? "h-full bg-emerald-500" : "h-full bg-brand-green";
    bar.style.width = Math.round(pct * 100) + "%";
    barBg.appendChild(bar);

    const pie = document.createElement("p");
    pie.className = m.cubierto ? "text-xs text-emerald-600 mt-1 font-semibold" : "text-xs text-slate-400 mt-1";
    pie.textContent = m.cubierto
      ? "Ya cubriste todo lo del mes."
      : "Te falta " + formatSoles(m.falta) + " para cubrir todo el mes.";

    const hoyTxt = document.createElement("p");
    hoyTxt.className = "text-xs text-slate-500 mt-2";
    hoyTxt.textContent = "Hoy llevas ganado " + formatSoles(data.diaria ? data.diaria.actual : 0) + ".";

    goalProgressList.appendChild(header);
    goalProgressList.appendChild(barBg);
    goalProgressList.appendChild(pie);
    goalProgressList.appendChild(hoyTxt);
  }

  // Progreso del plan de ahorro. Si no puso ninguno, no se muestra nada.
  const plan = data.ahorro;
  if (plan) {
    ahorroProgreso.classList.toggle("hidden", !plan.activo);
    if (plan.activo) {
      ahorroPlanPeriodo.textContent =
        "Del " + ddmm(plan.desde) + " al " + ddmm(plan.hasta) + " · quedan " +
        plan.diasRestantes + (plan.diasRestantes === 1 ? " día" : " días");
      ahorroMetaTxt.textContent = formatSoles(plan.monto);
      ahorroActualTxt.textContent = formatSoles(plan.logrado);
      ahorroFaltaTxt.textContent = formatSoles(plan.falta);
      ahorroRecomendadoTxt.textContent = formatSoles(plan.porDia) + " / día";

      const cumplido = plan.cumplido;
      const vencido = plan.vencido && !cumplido;
      ahorroEstado.classList.toggle("hidden", !cumplido && !vencido);
      if (cumplido) {
        ahorroEstado.className = "text-xs font-semibold text-emerald-700";
        ahorroEstado.textContent = "Ya cumpliste tu plan de ahorro.";
      } else if (vencido) {
        ahorroEstado.className = "text-xs font-semibold text-brand-red";
        ahorroEstado.textContent = "La fecha del plan ya pasó y te faltaron " + formatSoles(plan.falta) + ". Ponle una fecha nueva.";
      }
    }
  }

  if (data.proyeccion) {
    proyeccionTxt.textContent = formatSoles(data.proyeccion.finDeMes);
  }

  if (data.mesAnterior) {
    const actual = (data.mensual && data.mensual.actual) || 0;
    const anterior = data.mesAnterior.ganancias || 0;
    if (anterior > 0) {
      const diffPct = Math.round(((actual - anterior) / anterior) * 100);
      const signo = diffPct >= 0 ? "más" : "menos";
      comparativaTxt.textContent = `Este mes vas ${Math.abs(diffPct)}% ${signo} en ganancias que el mes pasado (${formatSoles(anterior)}).`;
    } else {
      comparativaTxt.textContent = "";
    }
  }

  if (data.compromisos) {
    const c = data.compromisos;
    compromisosList.innerHTML = "";
    if (c.detalle.length === 0) {
      const p = document.createElement("p");
      p.className = "text-xs text-slate-400";
      p.textContent = "No te falta pagar nada este mes.";
      compromisosList.appendChild(p);
    } else {
      c.detalle.forEach((d) => {
        const row = document.createElement("div");
        row.className = "flex items-center justify-between text-xs";
        const nombre = document.createElement("span");
        nombre.className = "text-slate-600";
        nombre.textContent = d.fecha ? `${d.label} · ${d.fecha.slice(8, 10)}/${d.fecha.slice(5, 7)}` : d.veces > 1 ? `${d.label} (x${d.veces})` : d.label;
        if (d.atrasado) {
          nombre.textContent += " · atrasado";
          nombre.className = "text-brand-red";
        }
        const monto = document.createElement("span");
        monto.className = "font-semibold text-slate-700";
        monto.textContent = formatSoles(d.subtotal);
        row.appendChild(nombre);
        row.appendChild(monto);
        compromisosList.appendChild(row);
      });
    }
    compromisosTotalTxt.textContent = formatSoles(c.total);
  }
}

if (ahorroGuardarBtn) {
  ahorroGuardarBtn.addEventListener("click", async () => {
    const cuerpo = {
      monto: parseFloat(ahorroMontoInput.value) || 0,
      desde: ahorroPlanDesde.value || null,
      hasta: ahorroPlanHasta.value || null,
    };
    await fetch("/api/finance/ahorro", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cuerpo),
    });
    goalSavedMsg.classList.remove("hidden");
    setTimeout(() => goalSavedMsg.classList.add("hidden"), 2000);
    // Ya guardo: a partir de aca el servidor manda otra vez, y todas las
    // metas se recalculan con el plan nuevo.
    ahorroEditando = false;
    await fetchGoalsAndProgress();
  });
}

// ---------- Finanzas: Meta de producción ----------
const productionGoalHoy = document.getElementById("productionGoalHoy");
const productionGoalBar = document.getElementById("productionGoalBar");
const productionGoalsList = document.getElementById("productionGoalsList");
const productionGoalMes = document.getElementById("productionGoalMes");
const productionGoalBase = document.getElementById("productionGoalBase");
const productionGoalDias = document.getElementById("productionGoalDias");
const saveProductionGoalBtn = document.getElementById("saveProductionGoalBtn");

async function fetchProductionGoals() {
  try {
    const res = await fetch("/api/finance/production-goals");
    const data = await res.json();
    renderProductionGoalHoy(data.hoy);
    renderProductionGoalsList(data.metas || []);
  } catch (err) {
    console.error("No se pudo obtener la meta de producción:", err);
  }
}

function renderProductionGoalHoy(progreso) {
  productionGoalHoy.innerHTML = "";
  if (!progreso) {
    const p = document.createElement("p");
    p.className = "text-slate-500";
    p.textContent = "No tienes una meta de producción configurada para este mes.";
    productionGoalHoy.appendChild(p);
    productionGoalBar.style.width = "0%";
    return;
  }

  const generadoTotal = progreso.generadoAcumulado + progreso.generadoHoy;
  const pct = progreso.metaMensualReferencia > 0 ? Math.min(generadoTotal / progreso.metaMensualReferencia, 1) : 0;
  productionGoalBar.style.width = `${Math.round(pct * 100)}%`;

  const filas = [
    ["Meta de hoy", formatSoles(progreso.metaHoy)],
    ["Llevas hoy", formatSoles(progreso.generadoHoy)],
    [progreso.cumplido ? "¡Meta de hoy cumplida! 🎉" : "Te falta hoy", progreso.cumplido ? "" : formatSoles(progreso.faltaHoy)],
    ["Generado este mes", `${formatSoles(generadoTotal)} de ${formatSoles(progreso.metaMensualReferencia)}`],
    ["Días de producción restantes", String(progreso.diasProduccionRestantes)],
  ];
  filas.forEach(([label, valor]) => {
    const p = document.createElement("p");
    p.innerHTML = `${label}${valor ? ": " : ""}<span class="font-semibold">${valor}</span>`;
    productionGoalHoy.appendChild(p);
  });
}

function renderProductionGoalsList(metas) {
  productionGoalsList.innerHTML = "";
  if (metas.length === 0) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = "Todavía no configuraste ninguna meta mensual.";
    productionGoalsList.appendChild(p);
    return;
  }
  metas.forEach((m) => {
    const row = document.createElement("div");
    row.className = "flex items-center justify-between text-xs bg-white rounded-xl px-3 py-2 border border-amber-100";

    const info = document.createElement("span");
    info.className = "text-slate-600";
    info.textContent = `${m.mes}: ${formatSoles(m.metaDiariaBase)}/día × ${m.diasProduccion} días`;

    const del = document.createElement("button");
    del.className = "btn-capsule bg-rose-100 text-rose-700 text-xs px-3 py-1.5";
    del.textContent = "Eliminar";
    del.addEventListener("click", async () => {
      if (!confirm(`¿Eliminar la meta de producción de ${m.mes}?`)) return;
      await fetch(`/api/finance/production-goals/${m.mes}`, { method: "DELETE" });
      await fetchProductionGoals();
    });

    row.appendChild(info);
    row.appendChild(del);
    productionGoalsList.appendChild(row);
  });
}

saveProductionGoalBtn.addEventListener("click", async () => {
  const mes = productionGoalMes.value;
  const metaDiariaBase = parseFloat(productionGoalBase.value) || 0;
  const diasProduccion = parseInt(productionGoalDias.value, 10) || 1;
  if (!mes) {
    alert("Elige el mes (arriba, formato mes/año).");
    return;
  }
  const res = await fetch(`/api/finance/production-goals/${mes}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ metaDiariaBase, diasProduccion }),
  });
  if (!res.ok) {
    const err = await res.json();
    alert(err.error || "No se pudo guardar la meta.");
    return;
  }
  productionGoalMes.value = "";
  productionGoalBase.value = "";
  productionGoalDias.value = "";
  await fetchProductionGoals();
});

// ---------- Finanzas: Presupuesto (categorías, límites y metas) ----------
const budgetList = document.getElementById("budgetList");
const budgetNuevoLabel = document.getElementById("budgetNuevoLabel");
const budgetNuevoKeywords = document.getElementById("budgetNuevoKeywords");
const budgetNuevoTipo = document.getElementById("budgetNuevoTipo");
const budgetNuevoLimite = document.getElementById("budgetNuevoLimite");
const budgetNuevoMeta = document.getElementById("budgetNuevoMeta");
const budgetNuevoSaldoInicial = document.getElementById("budgetNuevoSaldoInicial");
const addBudgetCategoryBtn = document.getElementById("addBudgetCategoryBtn");

function toggleBudgetNuevoFields() {
  const esMeta = budgetNuevoTipo.value === "meta";
  budgetNuevoLimite.classList.toggle("hidden", esMeta);
  budgetNuevoMeta.classList.toggle("hidden", !esMeta);
  budgetNuevoSaldoInicial.classList.toggle("hidden", !esMeta);
}
budgetNuevoTipo.addEventListener("change", toggleBudgetNuevoFields);
toggleBudgetNuevoFields();

// Trae y dibuja los gastos de una categoría, cada uno con un selector para
// moverlo a otra categoría (o crear una nueva) sin salir de la lista.
function renderCategoriaMovimientos(container, catId, todasCategorias) {
  return async () => {
    let movimientos;
    try {
      const res = await fetch(`/api/budget/categories/${encodeURIComponent(catId)}/movements`);
      const data = await res.json();
      movimientos = data.movimientos || [];
    } catch (err) {
      console.error("No se pudo obtener los gastos de la categoría:", err);
      return;
    }

    container.innerHTML = "";
    if (movimientos.length === 0) {
      const vacio = document.createElement("p");
      vacio.className = "text-xs text-slate-400 text-center py-2";
      vacio.textContent = "Sin gastos en esta categoría.";
      container.appendChild(vacio);
      return;
    }

    movimientos.forEach((m) => {
      const row = document.createElement("div");
      row.className = "flex flex-col gap-1.5 rounded-lg px-3 py-2 text-xs bg-slate-50 border border-slate-100";

      const linea1 = document.createElement("p");
      linea1.className = "font-semibold text-slate-800 break-words";
      linea1.textContent = `${formatSoles(m.monto)} · ${m.descripcion || "(sin descripción)"}`;
      const linea2 = document.createElement("p");
      linea2.className = "text-slate-400";
      linea2.textContent = `${m.fecha} ${m.hora}`;
      row.appendChild(linea1);
      row.appendChild(linea2);

      const select = crearSelectorCategoria(catId, m.id, todasCategorias, fetchBudgetCategories);
      row.appendChild(select);
      container.appendChild(row);
    });
  };
}

function renderBudgetCategories(categorias) {
  budgetList.innerHTML = "";
  categorias
    .forEach((cat) => {
      const card = document.createElement("div");
      card.className = "card bg-white py-3";

      const nombre = document.createElement("p");
      nombre.className = "font-semibold text-slate-800 text-sm";
      nombre.textContent = cat.label;
      card.appendChild(nombre);

      const info = document.createElement("p");
      info.className = "text-xs text-slate-500 mt-1";
      if (cat.tipo === "meta") {
        info.textContent = `${formatSoles(cat.pagado)} de ${formatSoles(cat.meta)} · falta ${formatSoles(cat.restante)}`;
      } else if (cat.limite === null) {
        info.textContent = `Gastado este mes: ${formatSoles(cat.gastado)} (sin límite)`;
      } else {
        info.textContent = `${formatSoles(cat.gastado)} de ${formatSoles(cat.limite)} · disponible ${formatSoles(cat.disponible)}`;
      }
      card.appendChild(info);

      if (cat.porcentaje !== null && cat.porcentaje !== undefined) {
        const barBg = document.createElement("div");
        barBg.className = "w-full h-1.5 rounded-full bg-slate-100 overflow-hidden mt-1.5";
        const bar = document.createElement("div");
        bar.className = `h-full ${cat.porcentaje >= 1 ? "bg-rose-500" : "bg-emerald-500"}`;
        bar.style.width = `${Math.round(Math.min(cat.porcentaje, 1) * 100)}%`;
        barBg.appendChild(bar);
        card.appendChild(barBg);
      }

      const acciones = document.createElement("div");
      acciones.className = "flex items-center gap-2 mt-2 flex-wrap";

      const movimientosContainer = document.createElement("div");
      movimientosContainer.className = "hidden space-y-1.5 mt-3 pt-3 border-t border-slate-100";

      const verBtn = document.createElement("button");
      verBtn.className = "btn-capsule bg-blue-50 text-blue-600 text-xs py-1.5 px-3";
      verBtn.textContent = "Ver gastos";
      let movimientosCargados = false;
      verBtn.addEventListener("click", async () => {
        const estabaOculto = movimientosContainer.classList.contains("hidden");
        if (estabaOculto) {
          movimientosContainer.classList.remove("hidden");
          verBtn.textContent = "Ocultar gastos";
          if (!movimientosCargados) {
            await renderCategoriaMovimientos(movimientosContainer, cat.id, categorias)();
            movimientosCargados = true;
          }
        } else {
          movimientosContainer.classList.add("hidden");
          verBtn.textContent = "Ver gastos";
        }
      });
      acciones.appendChild(verBtn);

      if (cat.id === "otros") {
        card.appendChild(acciones);
        card.appendChild(movimientosContainer);
        budgetList.appendChild(card);
        return;
      }

      // Palabras clave: se muestran como chips, cada una con su "x" para
      // borrarla, más un campo para agregar una nueva sola.
      async function guardarKeywords(nuevasKeywords) {
        await fetch(`/api/budget/categories/${encodeURIComponent(cat.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keywords: nuevasKeywords }),
        });
        await fetchBudgetCategories();
      }

      // Negocio o personal: define si este gasto cuenta como costo de
      // operar (y por lo tanto pesa en la rentabilidad) o no.
      const ambitoWrap = document.createElement("div");
      ambitoWrap.className = "flex items-center gap-1.5 mt-2";
      const esNegocio = cat.ambito === "negocio";

      const ambitoBtn = document.createElement("button");
      ambitoBtn.className =
        "btn-capsule text-xs py-1 px-2.5 " +
        (esNegocio ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500");
      ambitoBtn.textContent = esNegocio ? "🛵 Negocio" : "🏠 Personal";
      ambitoBtn.title = "Cambiar entre gasto del negocio y gasto personal";
      ambitoBtn.addEventListener("click", async () => {
        await fetch(`/api/budget/categories/${encodeURIComponent(cat.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ambito: esNegocio ? "personal" : "negocio" }),
        });
        await fetchBudgetCategories();
      });
      ambitoWrap.appendChild(ambitoBtn);
      card.appendChild(ambitoWrap);

      const keywordsWrap = document.createElement("div");
      keywordsWrap.className = "flex flex-wrap items-center gap-1.5 mt-2";
      (cat.keywords || []).forEach((kw) => {
        const chip = document.createElement("span");
        chip.className = "inline-flex items-center gap-1 bg-slate-100 text-slate-600 rounded-full pl-2.5 pr-1.5 py-1 text-xs";
        chip.textContent = kw;
        const chipDel = document.createElement("button");
        chipDel.className = "w-4 h-4 flex items-center justify-center text-slate-400 hover:text-rose-600";
        chipDel.innerHTML = '<i class="fa-solid fa-xmark"></i>';
        chipDel.addEventListener("click", () => {
          guardarKeywords((cat.keywords || []).filter((k) => k !== kw));
        });
        chip.appendChild(chipDel);
        keywordsWrap.appendChild(chip);
      });

      const addKeywordInput = document.createElement("input");
      addKeywordInput.type = "text";
      addKeywordInput.placeholder = "+ palabra clave";
      addKeywordInput.className = "bg-white rounded-full px-2.5 py-1 text-xs border border-slate-200 w-28";
      addKeywordInput.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        const nueva = addKeywordInput.value.trim().toLowerCase();
        if (!nueva || (cat.keywords || []).includes(nueva)) return;
        guardarKeywords([...(cat.keywords || []), nueva]);
      });
      keywordsWrap.appendChild(addKeywordInput);
      card.appendChild(keywordsWrap);

      const editBtn = document.createElement("button");
      editBtn.className = "btn-capsule bg-slate-100 text-slate-600 text-xs py-1.5 px-3";
      editBtn.textContent = "Editar";
      editBtn.addEventListener("click", async () => {
        const nuevoLabel = prompt("Nombre:", cat.label);
        if (nuevoLabel === null) return;
        await fetch(`/api/budget/categories/${encodeURIComponent(cat.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label: nuevoLabel }),
        });
        if (cat.tipo === "meta") {
          const nuevaMeta = prompt("Meta total (S/):", cat.meta);
          if (nuevaMeta === null) return fetchBudgetCategories();
          const nuevoSaldoInicial = prompt("Ya pagado antes de hoy (S/):", cat.saldoInicial);
          if (nuevoSaldoInicial === null) return fetchBudgetCategories();
          await fetch(`/api/budget/categories/${encodeURIComponent(cat.id)}/meta`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ meta: nuevaMeta, saldoInicial: nuevoSaldoInicial }),
          });
        } else {
          const nuevoLimite = prompt("Límite mensual (S/), vacío = sin límite:", cat.limite ?? "");
          if (nuevoLimite === null) return fetchBudgetCategories();
          await fetch(`/api/budget/categories/${encodeURIComponent(cat.id)}/limit`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ limite: nuevoLimite === "" ? null : nuevoLimite }),
          });
        }
        await fetchBudgetCategories();
      });

      const delBtn = document.createElement("button");
      delBtn.className = "btn-capsule bg-rose-100 text-rose-700 text-xs py-1.5 px-3";
      delBtn.textContent = "Eliminar";
      delBtn.addEventListener("click", async () => {
        if (!confirm(`¿Eliminar la categoría "${cat.label}"?`)) return;
        await fetch(`/api/budget/categories/${encodeURIComponent(cat.id)}`, { method: "DELETE" });
        await fetchBudgetCategories();
      });

      acciones.appendChild(editBtn);
      acciones.appendChild(delBtn);
      card.appendChild(acciones);
      card.appendChild(movimientosContainer);

      budgetList.appendChild(card);
    });
}

function filaRentabilidad(etiqueta, valor, clase) {
  const fila = document.createElement("div");
  fila.className = "flex items-center justify-between gap-2";
  const l = document.createElement("span");
  l.className = "text-slate-500 text-xs";
  l.textContent = etiqueta;
  const v = document.createElement("span");
  v.className = "font-semibold " + (clase || "text-slate-800");
  v.textContent = valor;
  fila.appendChild(l);
  fila.appendChild(v);
  return fila;
}

function renderRentabilidad(r) {
  const detalle = document.getElementById("rentabilidadDetalle");
  const porReparto = document.getElementById("rentabilidadPorReparto");
  detalle.innerHTML = "";
  porReparto.innerHTML = "";
  if (!r) return;

  detalle.appendChild(filaRentabilidad("Cobrado por repartos", formatSoles(r.ingresos), "text-emerald-700"));
  detalle.appendChild(filaRentabilidad("🛵 Gastos del negocio", "-" + formatSoles(r.gastoNegocio), "text-rose-600"));
  detalle.appendChild(
    filaRentabilidad(
      "Ganancia real del negocio",
      `${formatSoles(r.gananciaNeta)} (${r.margen}%)`,
      r.gananciaNeta >= 0 ? "text-emerald-700" : "text-rose-600"
    )
  );
  detalle.appendChild(filaRentabilidad("🏠 Gastos personales (aparte)", formatSoles(r.gastoPersonal), "text-slate-400"));

  porReparto.appendChild(tarjetaResumen(formatSoles(r.cobradoPorReparto), "cobras"));
  porReparto.appendChild(tarjetaResumen("-" + formatSoles(r.costoPorReparto), "te cuesta"));
  porReparto.appendChild(tarjetaResumen(formatSoles(r.netoPorReparto), "limpio"));

  const pie = document.createElement("p");
  pie.className = "text-[10px] text-slate-400 mt-2 text-center col-span-3";
  pie.textContent = `por cada uno de tus ${r.repartos} repartos del mes`;
  porReparto.appendChild(pie);
}

async function fetchBudgetCategories() {
  try {
    const res = await fetch("/api/budget/categories");
    const data = await res.json();
    renderBudgetCategories(data.categorias || []);
    renderRentabilidad(data.rentabilidad);
  } catch (err) {
    console.error("No se pudo obtener el presupuesto:", err);
  }
}

addBudgetCategoryBtn.addEventListener("click", async () => {
  const label = budgetNuevoLabel.value.trim();
  if (!label) return;
  const keywords = budgetNuevoKeywords.value.split(",").map((k) => k.trim()).filter(Boolean);
  const tipo = budgetNuevoTipo.value;
  const body = { label, keywords, tipo };
  if (tipo === "meta") {
    body.metaDefault = budgetNuevoMeta.value;
    body.saldoInicialDefault = budgetNuevoSaldoInicial.value;
  } else {
    body.limiteDefault = budgetNuevoLimite.value === "" ? null : budgetNuevoLimite.value;
  }
  await fetch("/api/budget/categories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  budgetNuevoLabel.value = "";
  budgetNuevoKeywords.value = "";
  budgetNuevoLimite.value = "";
  budgetNuevoMeta.value = "";
  budgetNuevoSaldoInicial.value = "";
  await fetchBudgetCategories();
});

// ---------- Finanzas: Gastos programados (solo planificación) ----------
const scheduledExpensesList = document.getElementById("scheduledExpensesList");
const schedExpLabel = document.getElementById("schedExpLabel");
const schedExpMonto = document.getElementById("schedExpMonto");
const schedExpTipo = document.getElementById("schedExpTipo");
const schedExpRangoFields = document.getElementById("schedExpRangoFields");
const schedExpSemanalFields = document.getElementById("schedExpSemanalFields");
const schedExpFechaInicio = document.getElementById("schedExpFechaInicio");
const schedExpFechaFin = document.getElementById("schedExpFechaFin");
const schedExpDia = document.getElementById("schedExpDia");
const schedExpFechaInicioSemanal = document.getElementById("schedExpFechaInicioSemanal");
const schedExpFechaFinSemanal = document.getElementById("schedExpFechaFinSemanal");
const addSchedExpBtn = document.getElementById("addSchedExpBtn");

const DIAS_SEMANA_LABEL = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

function toggleSchedExpFields() {
  const esSemanal = schedExpTipo.value === "semanal";
  schedExpRangoFields.classList.toggle("hidden", esSemanal);
  schedExpSemanalFields.classList.toggle("hidden", !esSemanal);
}
schedExpTipo.addEventListener("change", toggleSchedExpFields);
toggleSchedExpFields();

async function fetchScheduledExpenses() {
  try {
    const res = await fetch("/api/finance/scheduled-expenses");
    const data = await res.json();
    renderScheduledExpenses(data.gastos || []);
  } catch (err) {
    console.error("No se pudo obtener los gastos programados:", err);
  }
}

function renderScheduledExpenses(gastos) {
  scheduledExpensesList.innerHTML = "";
  if (gastos.length === 0) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = "No tienes gastos programados todavía.";
    scheduledExpensesList.appendChild(p);
    return;
  }
  gastos.forEach((g) => {
    const row = document.createElement("div");
    row.className = "card bg-white py-3";

    const nombre = document.createElement("p");
    nombre.className = "font-semibold text-slate-800 text-sm";
    nombre.textContent = `${g.label} — ${formatSoles(g.monto)}${g.activo === false ? " (inactivo)" : ""}`;

    const detalle = document.createElement("p");
    detalle.className = "text-xs text-slate-500 mt-1";
    detalle.textContent =
      g.tipo === "rango"
        ? (g.fechaFin ? `Todos los días, del ${g.fechaInicio} al ${g.fechaFin}` : `Todos los días desde ${g.fechaInicio} (sin fecha de fin)`)
        : `Cada ${DIAS_SEMANA_LABEL[g.dia]}${g.fechaFin ? ` (hasta ${g.fechaFin})` : " (indefinido)"}, desde ${g.fechaInicio}`;

    // Un gasto con fecha de fin pasada deja de proyectarse y nada lo
    // decia: sus almuerzos y su gasolina llevaban semanas sin contarse.
    const hoyLabel = new Date().toISOString().slice(0, 10);
    const vencido = g.activo !== false && g.fechaFin && g.fechaFin < hoyLabel;
    let avisoVencido = null;
    if (vencido) {
      avisoVencido = document.createElement("div");
      avisoVencido.className = "mt-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2";
      const txt = document.createElement("p");
      txt.className = "text-[11px] text-amber-800";
      txt.textContent = "Se venció el " + g.fechaFin + ": ya no se está contando en tus metas.";
      const btn = document.createElement("button");
      btn.className = "mt-1.5 w-full rounded-lg px-3 py-1.5 text-xs font-semibold bg-amber-500 text-white active:scale-95 transition-all";
      btn.textContent = "Quitarle la fecha de fin";
      btn.addEventListener("click", async () => {
        await fetch(`/api/finance/scheduled-expenses/${g.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fechaFin: null }),
        });
        await fetchScheduledExpenses();
        fetchGoalsAndProgress();
      });
      avisoVencido.appendChild(txt);
      avisoVencido.appendChild(btn);
    }

    const acciones = document.createElement("div");
    acciones.className = "flex items-center gap-2 mt-2";

    const toggleBtn = document.createElement("button");
    toggleBtn.className = "btn-capsule bg-slate-100 text-slate-600 text-xs px-3 py-1.5";
    toggleBtn.textContent = g.activo === false ? "Activar" : "Desactivar";
    toggleBtn.addEventListener("click", async () => {
      await fetch(`/api/finance/scheduled-expenses/${g.id}/activo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activo: g.activo === false }),
      });
      await fetchScheduledExpenses();
    });

    const editBtn = document.createElement("button");
    editBtn.className = "btn-capsule bg-slate-100 text-slate-600 text-xs px-3 py-1.5";
    editBtn.textContent = "Editar monto";
    editBtn.addEventListener("click", async () => {
      const nuevoMonto = prompt("Nuevo monto (S/):", g.monto);
      if (nuevoMonto === null) return;
      await fetch(`/api/finance/scheduled-expenses/${g.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monto: nuevoMonto }),
      });
      await fetchScheduledExpenses();
    });

    const delBtn = document.createElement("button");
    delBtn.className = "btn-capsule bg-rose-100 text-rose-700 text-xs px-3 py-1.5";
    delBtn.textContent = "Eliminar";
    delBtn.addEventListener("click", async () => {
      if (!confirm(`¿Eliminar "${g.label}"?`)) return;
      await fetch(`/api/finance/scheduled-expenses/${g.id}`, { method: "DELETE" });
      await fetchScheduledExpenses();
    });

    acciones.appendChild(toggleBtn);
    acciones.appendChild(editBtn);
    acciones.appendChild(delBtn);

    row.appendChild(nombre);
    row.appendChild(detalle);
    if (avisoVencido) row.appendChild(avisoVencido);
    row.appendChild(acciones);
    scheduledExpensesList.appendChild(row);
  });
}

addSchedExpBtn.addEventListener("click", async () => {
  const label = schedExpLabel.value.trim();
  const monto = parseFloat(schedExpMonto.value) || 0;
  const tipo = schedExpTipo.value;
  if (!label) return;

  const body = { label, monto, tipo };
  if (tipo === "rango") {
    // La fecha de fin es opcional: un almuerzo de todos los dias no tiene
    // por que morirse a fin de mes.
    if (!schedExpFechaInicio.value) {
      alert("Elige desde qué fecha empieza.");
      return;
    }
    body.fechaInicio = schedExpFechaInicio.value;
    body.fechaFin = schedExpFechaFin.value || null;
  } else {
    if (!schedExpFechaInicioSemanal.value) {
      alert("Elige desde qué fecha empieza a repetirse.");
      return;
    }
    body.dia = schedExpDia.value;
    body.fechaInicio = schedExpFechaInicioSemanal.value;
    body.fechaFin = schedExpFechaFinSemanal.value || null;
  }

  const res = await fetch("/api/finance/scheduled-expenses", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json();
    alert(err.error || "No se pudo agregar el gasto programado.");
    return;
  }

  schedExpLabel.value = "";
  schedExpMonto.value = "";
  schedExpFechaInicio.value = "";
  schedExpFechaFin.value = "";
  schedExpFechaInicioSemanal.value = "";
  schedExpFechaFinSemanal.value = "";
  await fetchScheduledExpenses();
});

// ---------- Finanzas: Custodia (plata de otras personas) ----------
// Antes esto era de una sola persona fija ("Ana") escrita en el código,
// así que cualquier cliente veía la pestaña con el nombre de una
// desconocida. Ahora cada cuenta arma su lista.
const custodiasList = document.getElementById("custodiasList");
const custodiasEmpty = document.getElementById("custodiasEmpty");
const custodiaNuevoNombre = document.getElementById("custodiaNuevoNombre");
const addCustodiaBtn = document.getElementById("addCustodiaBtn");

// Dibuja los movimientos de una persona, desplegables dentro de su tarjeta.
function renderMovimientosCustodia(container, clave) {
  return async () => {
    let movimientos;
    try {
      const res = await fetch(`/api/finance/custodias/${encodeURIComponent(clave)}/movements`);
      movimientos = (await res.json()).movimientos || [];
    } catch (err) {
      return;
    }

    container.innerHTML = "";
    if (movimientos.length === 0) {
      const vacio = document.createElement("p");
      vacio.className = "text-xs text-slate-400 text-center py-2";
      vacio.textContent = "Sin movimientos todavía.";
      container.appendChild(vacio);
      return;
    }

    movimientos
      .slice()
      .reverse()
      .forEach((m) => {
        const row = document.createElement("div");
        row.className = "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs bg-slate-50 border border-slate-100";

        const info = document.createElement("div");
        info.className = "min-w-0";
        const l1 = document.createElement("p");
        l1.className = `font-semibold break-words ${m.tipo === "guardo" ? "text-violet-700" : "text-amber-700"}`;
        l1.textContent = `${m.tipo === "guardo" ? "+" : "-"}${formatSoles(m.monto)} · ${m.tipo === "guardo" ? "te dejó" : "gastó"}`;
        const l2 = document.createElement("p");
        l2.className = "text-slate-400";
        l2.textContent = `${fmtFecha(m.fecha)} ${m.hora}${m.descripcion ? " · " + m.descripcion : ""}`;
        info.appendChild(l1);
        info.appendChild(l2);

        const acciones = document.createElement("div");
        acciones.className = "flex items-center gap-1 shrink-0";

        const editBtn = document.createElement("button");
        editBtn.innerHTML = '<i class="fa-solid fa-pen text-slate-400"></i>';
        editBtn.className = "w-7 h-7 flex items-center justify-center";
        editBtn.addEventListener("click", () => {
          const campos = [
            {
              id: "tipo",
              etiqueta: "Qué es",
              tipo: "opciones",
              valor: m.tipo,
              opciones: [
                { valor: "guardo", label: "Te dejó plata" },
                { valor: "gasto", label: "Gastaste de su plata" },
              ],
            },
            { id: "monto", etiqueta: "Monto", tipo: "numero", valor: m.monto },
            { id: "descripcion", etiqueta: "Descripción", tipo: "texto", valor: m.descripcion || "" },
            { id: "fecha", etiqueta: "Fecha", tipo: "fecha", valor: m.fecha || "" },
            { id: "hora", etiqueta: "Hora", tipo: "hora", valor: (m.hora || "").slice(0, 5) },
          ];
          // Si hay más de una persona, se puede pasar el movimiento a otra
          // sin borrarlo y volver a anotarlo.
          if (custodiasCache.length > 1) {
            campos.push({
              id: "destino",
              etiqueta: "De quién es",
              tipo: "opciones",
              valor: clave,
              opciones: custodiasCache.map((p) => ({ valor: p.clave, label: p.label })),
            });
          }

          abrirHojaSimple({
            ref: m.id,
            titulo: "Editar movimiento",
            campos,
            alGuardar: async (v) => {
              if (!Number.isFinite(v.monto) || v.monto <= 0) {
                mostrarAviso("El monto tiene que ser mayor que cero.");
                return false;
              }
              const destino = v.destino;
              delete v.destino;
              await fetch(`/api/finance/custodias/${encodeURIComponent(clave)}/movements/${refDeMov(m)}`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(v),
              });
              // El movimiento se mueve DESPUÉS de corregirlo, así los
              // cambios viajan con él a la otra persona.
              if (destino && destino !== clave) {
                await fetch(
                  `/api/finance/custodias/${encodeURIComponent(clave)}/movements/${refDeMov(m)}/mover`,
                  {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ destino }),
                  }
                );
              }
              await fetchCustodias();
              const nombreDestino = (custodiasCache.find((p) => p.clave === destino) || {}).label;
              mostrarAviso(destino && destino !== clave ? "Se lo pasé a " + nombreDestino + "." : "Guardado.");
            },
            alEliminar: async () => {
              await fetch(`/api/finance/custodias/${encodeURIComponent(clave)}/movements/${refDeMov(m)}`, {
                method: "DELETE",
              });
              await fetchCustodias();
              mostrarAviso("Movimiento eliminado.");
            },
          });
        });

        const delBtn = document.createElement("button");
        delBtn.innerHTML = '<i class="fa-solid fa-trash text-rose-400"></i>';
        delBtn.className = "w-7 h-7 flex items-center justify-center";
        delBtn.addEventListener("click", async () => {
          if (!confirm("¿Eliminar este movimiento?")) return;
          await fetch(`/api/finance/custodias/${encodeURIComponent(clave)}/movements/${refDeMov(m)}`, { method: "DELETE" });
          await fetchCustodias();
        });

        acciones.appendChild(editBtn);
        acciones.appendChild(delBtn);
        row.appendChild(info);
        row.appendChild(acciones);
        container.appendChild(row);
      });
  };
}

let custodiasCache = [];

function renderCustodias(personas) {
  custodiasCache = personas || [];
  custodiasList.innerHTML = "";
  const custodiasBuscar = document.getElementById("custodiasBuscar");
  custodiasBuscar.classList.toggle("hidden", custodiasCache.length < 2);
  if (!custodiasBuscar.dataset.listo) {
    custodiasBuscar.dataset.listo = "1";
    custodiasBuscar.addEventListener("input", () => renderCustodias(custodiasCache));
  }
  const q = custodiasBuscar.value.trim();
  const lista = filtrarPersonas(custodiasCache, q);
  custodiasEmpty.classList.toggle("hidden", lista.length > 0);
  custodiasEmpty.textContent = custodiasCache.length
    ? "No encontré a nadie con eso."
    : "Todavía no tienes a nadie. Agrega abajo a quien le guardes plata.";

  lista.forEach((p) => {
    const card = document.createElement("div");
    card.className = "card bg-white py-3";

    const top = document.createElement("div");
    top.className = "flex items-center justify-between gap-2";
    const nombre = document.createElement("span");
    nombre.className = "font-semibold text-slate-800 text-sm";
    nombre.textContent = p.label;
    const saldo = document.createElement("span");
    saldo.className = "font-bold text-violet-700";
    saldo.textContent = formatSoles(p.saldo);
    top.appendChild(nombre);
    top.appendChild(saldo);
    card.appendChild(top);

    const detalle = document.createElement("p");
    detalle.className = "text-xs text-slate-500 mt-0.5";
    detalle.textContent = `te dejó ${formatSoles(p.guardado)} · gastó ${formatSoles(p.gastado)} · en tu poder ahora`;
    card.appendChild(detalle);

    const historial = document.createElement("div");
    historial.className = "hidden space-y-1.5 mt-3 pt-3 border-t border-slate-100";

    const acciones = document.createElement("div");
    acciones.className = "flex items-center gap-2 mt-2 flex-wrap";

    const addMovBtn = document.createElement("button");
    addMovBtn.className = "btn-capsule bg-violet-100 text-violet-700 text-xs py-1.5 px-3";
    addMovBtn.textContent = "Anotar";
    addMovBtn.addEventListener("click", async () => {
      const montoStr = prompt(`¿Cuánto? (positivo = te deja plata, negativo = gastó)`, "");
      if (montoStr === null) return;
      const valor = parseFloat(montoStr);
      if (!Number.isFinite(valor) || valor === 0) return;
      await fetch(`/api/finance/custodias/${encodeURIComponent(p.clave)}/movements`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tipo: valor > 0 ? "guardo" : "gasto", monto: Math.abs(valor) }),
      });
      await fetchCustodias();
    });
    acciones.appendChild(addMovBtn);

    const verBtn = document.createElement("button");
    verBtn.className = "btn-capsule bg-blue-50 text-blue-600 text-xs py-1.5 px-3";
    verBtn.textContent = "Ver historial";
    let cargado = false;
    verBtn.addEventListener("click", async () => {
      const oculto = historial.classList.contains("hidden");
      if (oculto) {
        historial.classList.remove("hidden");
        verBtn.textContent = "Ocultar historial";
        if (!cargado) {
          await renderMovimientosCustodia(historial, p.clave)();
          cargado = true;
        }
      } else {
        historial.classList.add("hidden");
        verBtn.textContent = "Ver historial";
      }
    });
    acciones.appendChild(verBtn);

    const editBtn = document.createElement("button");
    editBtn.className = "btn-capsule bg-slate-100 text-slate-600 text-xs py-1.5 px-3";
    editBtn.textContent = "Renombrar";
    editBtn.addEventListener("click", async () => {
      const nuevo = prompt("Nombre de la persona:", p.label);
      if (nuevo === null || !nuevo.trim()) return;
      await fetch(`/api/finance/custodias/${encodeURIComponent(p.clave)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nombre: nuevo }),
      });
      await fetchCustodias();
    });
    acciones.appendChild(editBtn);

    const delBtn = document.createElement("button");
    delBtn.className = "btn-capsule bg-rose-100 text-rose-700 text-xs py-1.5 px-3";
    delBtn.textContent = "Eliminar";
    delBtn.addEventListener("click", async () => {
      if (!confirm(`¿Eliminar a ${p.label} y todo su historial?`)) return;
      await fetch(`/api/finance/custodias/${encodeURIComponent(p.clave)}`, { method: "DELETE" });
      await fetchCustodias();
    });
    acciones.appendChild(delBtn);

    card.appendChild(acciones);
    card.appendChild(historial);
    custodiasList.appendChild(card);
  });
}

async function fetchCustodias() {
  try {
    const data = await (await fetch("/api/finance/custodias")).json();
    renderCustodias(data.personas || []);
  } catch (err) {
    console.error("No se pudo obtener las custodias:", err);
  }
}

addCustodiaBtn.addEventListener("click", async () => {
  const nombre = custodiaNuevoNombre.value.trim();
  if (!nombre) return;
  const res = await fetch("/api/finance/custodias", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nombre }),
  });
  const data = await res.json();
  if (!data.ok) {
    alert(data.error || "No se pudo agregar.");
    return;
  }
  custodiaNuevoNombre.value = "";
  await fetchCustodias();
});


// ---------- Finanzas: Consultas (frases y respuestas editables) ----------
const queryIntentsList = document.getElementById("queryIntentsList");

const CAMPOS_RESPUESTA_LABELS = {
  respuesta: "Respuesta",
  respuestaVacia: "Respuesta cuando no hay nada que mostrar (ej. nadie debe)",
  respuestaCumplida: "Respuesta cuando ya se cumplió la meta",
  respuestaSinMeta: "Respuesta cuando no hay meta configurada",
  respuestaSinLimite: "Respuesta cuando la categoría no tiene límite",
  respuestaSinCategoria: "Respuesta cuando no existe esa categoría",
  respuestaFaltante: "Respuesta cuando todavía falta cubrir la necesidad",
};

function renderQueryIntents(intents) {
  queryIntentsList.innerHTML = "";
  intents.forEach((intent) => {
    const card = document.createElement("div");
    card.className = "card bg-white py-3";

    const titulo = document.createElement("p");
    titulo.className = "font-semibold text-slate-800 text-sm";
    titulo.textContent = intent.label;
    card.appendChild(titulo);

    const hint = document.createElement("p");
    hint.className = "text-[11px] text-slate-400 mt-0.5";
    hint.textContent =
      intent.tipo === "prefijo"
        ? "El mensaje debe EMPEZAR con una de estas frases"
        : "El mensaje puede contener cualquiera de estas frases";
    card.appendChild(hint);

    const frasesWrap = document.createElement("div");
    frasesWrap.className = "flex flex-wrap gap-1.5 mt-2";
    intent.frases.forEach((frase) => {
      const chip = document.createElement("div");
      chip.className = "flex items-center gap-1.5 rounded-full px-3 py-1 text-xs bg-teal-50 text-teal-700";
      const label = document.createElement("span");
      label.textContent = frase;
      const removeBtn = document.createElement("button");
      removeBtn.innerHTML = '<i class="fa-solid fa-xmark text-[10px]"></i>';
      removeBtn.className = "opacity-60 hover:opacity-100";
      removeBtn.addEventListener("click", async () => {
        await fetch(`/api/finance/query-intents/${intent.id}/phrases`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ frase }),
        });
        await fetchQueryIntents();
      });
      chip.appendChild(label);
      chip.appendChild(removeBtn);
      frasesWrap.appendChild(chip);
    });
    card.appendChild(frasesWrap);

    const addFraseWrap = document.createElement("div");
    addFraseWrap.className = "flex gap-2 mt-2";
    const fraseInput = document.createElement("input");
    fraseInput.type = "text";
    fraseInput.placeholder = "Nueva frase...";
    fraseInput.className = "flex-1 min-w-0 bg-white rounded-xl px-3 py-2 text-xs border border-slate-200";
    const addFraseBtn = document.createElement("button");
    addFraseBtn.className = "w-8 h-8 shrink-0 rounded-xl bg-teal-600 text-white flex items-center justify-center active:scale-90 transition-all";
    addFraseBtn.innerHTML = '<i class="fa-solid fa-plus text-xs"></i>';
    addFraseBtn.addEventListener("click", async () => {
      const frase = fraseInput.value.trim();
      if (!frase) return;
      await fetch(`/api/finance/query-intents/${intent.id}/phrases`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ frase }),
      });
      await fetchQueryIntents();
    });
    addFraseWrap.appendChild(fraseInput);
    addFraseWrap.appendChild(addFraseBtn);
    card.appendChild(addFraseWrap);

    Object.keys(CAMPOS_RESPUESTA_LABELS).forEach((campo) => {
      if (intent[campo] === undefined) return;
      const wrap = document.createElement("div");
      wrap.className = "mt-3";
      const label = document.createElement("p");
      label.className = "text-[11px] font-semibold text-slate-500 mb-1";
      label.textContent = CAMPOS_RESPUESTA_LABELS[campo];
      const textarea = document.createElement("textarea");
      textarea.rows = 2;
      textarea.value = intent[campo];
      textarea.className = "w-full bg-white rounded-xl px-3 py-2 text-xs border border-slate-200";
      const saveBtn = document.createElement("button");
      saveBtn.className = "mt-1 rounded-lg px-3 py-1.5 text-xs font-semibold bg-slate-100 text-slate-600 active:scale-95 transition-all";
      saveBtn.textContent = "Guardar";
      saveBtn.addEventListener("click", async () => {
        await fetch(`/api/finance/query-intents/${intent.id}/response`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ campo, texto: textarea.value }),
        });
        saveBtn.textContent = "Guardado ✓";
        setTimeout(() => (saveBtn.textContent = "Guardar"), 1500);
      });
      wrap.appendChild(label);
      wrap.appendChild(textarea);
      wrap.appendChild(saveBtn);
      card.appendChild(wrap);
    });

    queryIntentsList.appendChild(card);
  });
}

async function fetchQueryIntents() {
  try {
    const res = await fetch("/api/finance/query-intents");
    const data = await res.json();
    renderQueryIntents(data.intents || []);
  } catch (err) {
    console.error("No se pudo obtener las consultas:", err);
  }
}

openReminders.addEventListener("click", () => {
  remindersOverlay.classList.remove("hidden");
  remindersOverlay.classList.add("flex");
  updateNewReminderFields();
  renderReminders();
  renderHistorialPagos();
  renderTasks();
});

closeReminders.addEventListener("click", () => {
  remindersOverlay.classList.add("hidden");
  remindersOverlay.classList.remove("flex");
  fetchReminderBadge();
});

// ---------- Mis cuentas: saldos de Yape, bancos y tarjetas ----------
// Cada cuenta arranca con el saldo que pone el dueño y se mueve sola con los
// avisos del celular (app "MORA Avisos" -> /movil/avisos). Acá se ve el
// saldo, se corrige lo que salió mal (editar, mover de cuenta o de
// categoría, borrar, añadir) y se responde lo que quedó por revisar.
const openBancos = document.getElementById("openBancos");
const bancosOverlay = document.getElementById("bancosOverlay");
const bancosFiltro = document.getElementById("bancosFiltro");
let bancosDatos = null;
let bancosAbierto = null; // id del movimiento con el formulario abierto

const TIPO_CUENTA = {
  billetera: "Billetera (Yape, Plin)",
  debito: "Cuenta o tarjeta de débito",
  credito: "Tarjeta de crédito",
};
const CUENTAS_SUGERIDAS = [
  { nombre: "Yape", tipo: "billetera", palabras: "yape" },
  { nombre: "Interbank", tipo: "debito", palabras: "interbank, plin" },
  { nombre: "Sip", tipo: "debito", palabras: "sip" },
  { nombre: "Sip crédito", tipo: "credito", palabras: "sip" },
  { nombre: "BCP", tipo: "debito", palabras: "bcp" },
];

function elB(tag, clase, texto) {
  const e = document.createElement(tag);
  if (clase) e.className = clase;
  if (texto !== undefined && texto !== null) e.textContent = texto;
  return e;
}

function botonB(texto, clase, alTocar) {
  const b = elB("button", "rounded-lg px-3 py-1.5 text-xs font-semibold active:scale-95 transition-all " + clase, texto);
  b.type = "button";
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    alTocar(e);
  });
  return b;
}

function campoB(etiqueta, input) {
  const l = elB("label", "block");
  l.appendChild(elB("span", "block text-[11px] font-semibold text-slate-500 mb-0.5", etiqueta));
  input.classList.add("w-full", "bg-white", "rounded-lg", "px-2.5", "py-2", "text-sm", "border", "border-slate-200");
  l.appendChild(input);
  return l;
}

function inputB(tipo, valor, placeholder) {
  const i = document.createElement("input");
  i.type = tipo;
  if (tipo === "number") {
    i.step = "0.01";
    i.inputMode = "decimal";
  }
  if (valor !== undefined && valor !== null) i.value = valor;
  if (placeholder) i.placeholder = placeholder;
  return i;
}

function selectB(opciones, valor) {
  const s = document.createElement("select");
  opciones.forEach(([v, t]) => {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = t;
    s.appendChild(o);
  });
  if (valor !== undefined && valor !== null) s.value = valor;
  return s;
}

function hoyLima() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Lima" });
}

function ddmmB(fecha) {
  return fecha ? `${fecha.slice(8, 10)}/${fecha.slice(5, 7)}` : "";
}

async function pedirBancos(url, metodo = "GET", cuerpo) {
  const res = await fetch(url, {
    method: metodo,
    headers: cuerpo ? { "Content-Type": "application/json" } : {},
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
  });
  let data = {};
  try {
    data = await res.json();
  } catch (_) {}
  if (!res.ok) throw new Error(data.error || "No se pudo. Prueba otra vez.");
  return data;
}

// Hace la acción, avisa si falló y vuelve a pintar todo.
async function accionBancos(url, metodo, cuerpo) {
  try {
    const data = await pedirBancos(url, metodo, cuerpo);
    await renderBancos();
    return data;
  } catch (err) {
    alert(err.message);
    return null;
  }
}

function nombreCuentaB(id) {
  const c = bancosDatos && bancosDatos.cuentas.find((x) => x.id === id);
  return c ? c.nombre : "(cuenta borrada)";
}

async function renderBancos() {
  try {
    bancosDatos = await pedirBancos("/api/cuentas");
  } catch (err) {
    document.getElementById("bancosLista").textContent = "No se pudieron cargar tus cuentas.";
    return;
  }
  pintarTotalesBancos();
  pintarRevisarBancos();
  pintarListaBancos();
  pintarFiltroBancos();
  pintarMovsBancos();
  pintarAppBancos();
  pintarCorreoBancos();
  pintarSeguridadBancos();
}

function pintarTotalesBancos() {
  const cont = document.getElementById("bancosTotales");
  cont.innerHTML = "";
  const d = bancosDatos;
  const tarjeta = (valor, etiqueta, color) => {
    const t = elB("div", "card bg-white border border-slate-100 py-3");
    t.appendChild(elB("p", "text-[11px] text-slate-400", etiqueta));
    t.appendChild(elB("p", "text-xl font-bold " + color, formatSoles(valor)));
    return t;
  };
  if (!d.cuentas.length) {
    cont.classList.add("hidden");
    return;
  }
  cont.classList.remove("hidden");
  cont.appendChild(tarjeta(d.totalCuentas, "Tienes en tus cuentas", "text-brand-green"));
  if (d.cuentas.some((c) => c.tipo === "credito")) cont.appendChild(tarjeta(d.totalDeuda, "Debes en tarjetas", "text-brand-red"));
}

// ---------- Por revisar ----------
function pintarRevisarBancos() {
  const card = document.getElementById("bancosRevisarCard");
  const cont = document.getElementById("bancosRevisar");
  cont.innerHTML = "";
  const lista = bancosDatos.porRevisar;
  card.classList.toggle("hidden", !lista.length);
  const cuentas = bancosDatos.cuentas;
  lista.forEach((item) => {
    const fila = elB("div", "bg-amber-50 border border-amber-100 rounded-xl px-3 py-2.5 space-y-2");
    const arriba = elB("div", "flex items-start justify-between gap-2");
    const izq = elB("div", "min-w-0");
    const cuando = new Date(item.ms).toLocaleString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    izq.appendChild(elB("p", "text-xs font-semibold text-slate-700", `${item.app || "Aviso"} · ${cuando}`));
    izq.appendChild(elB("p", "text-xs text-slate-500 break-words", item.texto || item.descripcion || ""));
    arriba.appendChild(izq);
    const signo = item.tipo === "entrada" ? "+" : item.tipo === "salida" ? "−" : "";
    arriba.appendChild(elB("span", "shrink-0 text-sm font-bold text-slate-800", signo + formatSoles(item.monto)));
    fila.appendChild(arriba);

    if (item.motivo === "repetido") {
      const cuenta = bancosDatos.cuentas.find((c) => c.id === item.cuentaId);
      fila.appendChild(
        elB(
          "p",
          "text-xs font-semibold text-amber-700",
          `Llegó otra vez el mismo aviso de ${item.app}: ${formatSoles(item.monto)} en ${item.descripcion || "?"}${cuenta ? ` (${cuenta.nombre})` : ""}. ¿Fue otra compra igual, o es el mismo aviso repetido? Mira tu app del banco.`
        )
      );
      const botones = elB("div", "flex gap-2 flex-wrap");
      botones.appendChild(
        botonB("Fue otra compra", "bg-brand-green text-white", () => accionBancos(`/api/cuentas/revisar/${encodeURIComponent(item.id)}`, "POST", { accion: "otra" }))
      );
      botones.appendChild(
        botonB("Es el mismo (no contar)", "bg-white border border-slate-200 text-slate-600", () =>
          accionBancos(`/api/cuentas/revisar/${encodeURIComponent(item.id)}`, "POST", { accion: "ignorar" })
        )
      );
      fila.appendChild(botones);
    } else if (item.motivo === "transferencia") {
      const pregunta = item.tipo === "entrada" ? "Pasó entre tus cuentas: ¿de qué cuenta tuya salió?" : "Pasó entre tus cuentas: ¿a qué cuenta tuya fue?";
      fila.appendChild(elB("p", "text-xs font-semibold text-amber-700", pregunta));
      const otras = cuentas.filter((c) => !item.movimientoId || c.id !== (bancosDatos.movimientos.find((m) => m.id === item.movimientoId) || {}).cuentaId);
      const sel = selectB(otras.map((c) => [c.id, c.nombre]));
      sel.className = "w-full bg-white rounded-lg px-2.5 py-2 text-sm border border-slate-200";
      fila.appendChild(sel);
      const botones = elB("div", "flex gap-2 flex-wrap");
      botones.appendChild(
        botonB("Listo", "bg-brand-green text-white", () => {
          if (!sel.value) return alert("Primero agrega esa cuenta.");
          accionBancos(`/api/cuentas/revisar/${encodeURIComponent(item.id)}`, "POST", { accion: "transferencia", cuentaId: sel.value });
        })
      );
      botones.appendChild(
        botonB("No era entre mis cuentas", "bg-white border border-slate-200 text-slate-600", () =>
          accionBancos(`/api/cuentas/revisar/${encodeURIComponent(item.id)}`, "POST", { accion: "ignorar" })
        )
      );
      fila.appendChild(botones);
    } else {
      const deQuien = item.dominio ? `este correo de ${item.remitente || item.dominio}` : `este aviso de ${item.app || "esa app"}`;
      const explica = item.motivo === "sin_cuenta" ? `No sé de qué cuenta es ${deQuien}.` : "No sé si esta plata entró o salió.";
      fila.appendChild(elB("p", "text-xs font-semibold text-amber-700", explica));
      if (!cuentas.length) {
        fila.appendChild(elB("p", "text-xs text-slate-500", "Primero agrega tus cuentas (más abajo)."));
      } else {
        const sel = selectB(cuentas.map((c) => [c.id, c.nombre]));
        const tipo = selectB([["entrada", "Entró plata"], ["salida", "Salió plata"]], item.tipo || "entrada");
        const grid = elB("div", "grid grid-cols-2 gap-2");
        grid.appendChild(campoB("Cuenta", sel));
        grid.appendChild(campoB("¿Entró o salió?", tipo));
        fila.appendChild(grid);
        const gasto = elB("label", "flex items-center gap-2 text-xs text-slate-600");
        const chkGasto = inputB("checkbox");
        chkGasto.checked = !!item.esConsumo;
        gasto.appendChild(chkGasto);
        gasto.appendChild(elB("span", null, "Es un consumo con tarjeta (anotarlo también como gasto)"));
        fila.appendChild(gasto);
        const mostrarGasto = () => {
          const c = cuentas.find((x) => x.id === sel.value);
          gasto.classList.toggle("hidden", !(tipo.value === "salida" && c && c.tipo !== "billetera"));
        };
        sel.addEventListener("change", mostrarGasto);
        tipo.addEventListener("change", mostrarGasto);
        mostrarGasto();
        let chkRecordar = null;
        if (item.motivo === "sin_cuenta" && (item.app || item.dominio)) {
          const rec = elB("label", "flex items-center gap-2 text-xs text-slate-600");
          chkRecordar = inputB("checkbox");
          chkRecordar.checked = true;
          rec.appendChild(chkRecordar);
          rec.appendChild(
            elB("span", null, item.dominio ? `Los próximos correos de ${item.remitente || item.dominio} van solos a esta cuenta` : `Los próximos avisos de ${item.app} van solos a esta cuenta`)
          );
          fila.appendChild(rec);
        }
        const botones = elB("div", "flex gap-2 flex-wrap");
        botones.appendChild(
          botonB("Anotar", "bg-brand-green text-white", () =>
            accionBancos(`/api/cuentas/revisar/${encodeURIComponent(item.id)}`, "POST", {
              accion: "anotar",
              cuentaId: sel.value,
              tipo: tipo.value,
              esGasto: !gasto.classList.contains("hidden") && chkGasto.checked,
              recordar: !!(chkRecordar && chkRecordar.checked),
            })
          )
        );
        botones.appendChild(
          botonB("No es nada (ignorar)", "bg-white border border-slate-200 text-slate-600", () =>
            accionBancos(`/api/cuentas/revisar/${encodeURIComponent(item.id)}`, "POST", { accion: "ignorar" })
          )
        );
        fila.appendChild(botones);
      }
    }
    cont.appendChild(fila);
  });
}

// ---------- Tus cuentas ----------
function formCuentaB(cuenta, alGuardar, alCancelar) {
  const f = elB("div", "bg-slate-50 rounded-xl p-3 space-y-2 border border-slate-100");
  const nombre = inputB("text", cuenta ? cuenta.nombre : "", "Ej: Yape, Interbank, Sip crédito");
  const tipo = selectB(Object.entries(TIPO_CUENTA), cuenta ? cuenta.tipo : "billetera");
  const saldo = inputB("number", "", "0");
  const palabras = inputB("text", cuenta ? cuenta.palabras.join(", ") : "", "Ej: interbank, plin");
  const ultimos4 = inputB("text", cuenta ? cuenta.ultimos4.join(", ") : "", "Ej: 4321");
  ultimos4.inputMode = "numeric";
  f.appendChild(campoB("Nombre", nombre));
  f.appendChild(campoB("Qué es", tipo));
  let etiquetaSaldo = null;
  if (!cuenta) {
    const campo = campoB("", saldo);
    etiquetaSaldo = campo.firstChild;
    f.appendChild(campo);
  }
  const ponerEtiqueta = () => {
    if (etiquetaSaldo) etiquetaSaldo.textContent = tipo.value === "credito" ? "¿Cuánto debes hoy en la tarjeta?" : "¿Cuánto tienes hoy? (lo que dice la app del banco)";
  };
  tipo.addEventListener("change", ponerEtiqueta);
  ponerEtiqueta();
  f.appendChild(campoB("Palabras de sus avisos (nombre de la app o del banco)", palabras));
  f.appendChild(campoB("Últimos 4 de la tarjeta (si tiene)", ultimos4));
  f.appendChild(
    elB(
      "p",
      "text-[11px] text-slate-400",
      "Con eso sé de qué cuenta es cada aviso. Si dos cuentas tienen la misma palabra (Sip débito y Sip crédito), los últimos 4 o la palabra \"crédito\" del aviso las separan."
    )
  );
  if (cuenta) f.appendChild(elB("p", "text-[11px] text-slate-400", "Para cambiar el saldo usa \"Ajustar\"."));
  const botones = elB("div", "flex gap-2");
  botones.appendChild(
    botonB("Guardar", "bg-brand-green text-white", () =>
      alGuardar({
        nombre: nombre.value,
        tipo: tipo.value,
        ...(cuenta ? {} : { saldoInicial: saldo.value }),
        palabras: palabras.value.split(",").map((x) => x.trim()).filter(Boolean),
        ultimos4: ultimos4.value,
      })
    )
  );
  botones.appendChild(botonB("Cancelar", "bg-white border border-slate-200 text-slate-600", alCancelar));
  f.appendChild(botones);
  f.rellenar = (s) => {
    nombre.value = s.nombre;
    tipo.value = s.tipo;
    palabras.value = s.palabras;
    ponerEtiqueta();
    saldo.focus();
  };
  return f;
}

function pintarListaBancos() {
  const cont = document.getElementById("bancosLista");
  cont.innerHTML = "";
  const cuentas = bancosDatos.cuentas;
  if (!cuentas.length) {
    cont.appendChild(elB("p", "text-xs text-slate-400", "Todavía no tienes cuentas. Agrega Yape, tus bancos y tus tarjetas con el saldo que tienen hoy."));
  }
  cuentas.forEach((c) => {
    const card = elB("div", "card bg-white border border-slate-100 py-3");
    const arriba = elB("div", "flex items-start justify-between gap-2");
    const izq = elB("div", "min-w-0");
    izq.appendChild(elB("p", "font-semibold text-slate-800", c.nombre));
    const reconoce = [...c.palabras, ...c.ultimos4.map((u) => "****" + u)].join(" · ");
    izq.appendChild(elB("p", "text-[11px] text-slate-400", `${TIPO_CUENTA[c.tipo] || c.tipo}${reconoce ? " · reconoce: " + reconoce : ""}`));
    arriba.appendChild(izq);
    const der = elB("div", "text-right shrink-0");
    if (c.tipo === "credito") {
      der.appendChild(elB("p", "text-[11px] text-slate-400", "Debes"));
      der.appendChild(elB("p", "text-lg font-bold text-brand-red", formatSoles(c.saldo)));
    } else {
      der.appendChild(elB("p", "text-lg font-bold " + (c.saldo < 0 ? "text-brand-red" : "text-slate-900"), formatSoles(c.saldo)));
    }
    arriba.appendChild(der);
    card.appendChild(arriba);

    const botones = elB("div", "flex gap-1.5 flex-wrap mt-2");
    botones.appendChild(
      botonB("⚖️ Ajustar", "bg-slate-800 text-white", () => {
        const pregunta =
          c.tipo === "credito"
            ? `¿Cuánto debes HOY en ${c.nombre}? (lo que dice la app del banco)\n\nAhora dice: ${formatSoles(c.saldo)}`
            : `¿Cuánto tienes HOY en ${c.nombre}? (lo que dice la app)\n\nAhora dice: ${formatSoles(c.saldo)}`;
        const r = prompt(pregunta, String(c.saldo));
        if (r === null) return;
        const n = Number(String(r).replace(",", ".").replace(/[^\d.-]/g, ""));
        if (!Number.isFinite(n) || String(r).trim() === "") return alert("Pon solo el número, por ejemplo 125.50");
        accionBancos(`/api/cuentas/${encodeURIComponent(c.id)}/ajustar`, "POST", { saldo: n });
      })
    );
    botones.appendChild(
      botonB("📒 Movimientos", "bg-white border border-slate-200 text-slate-600", () => {
        bancosFiltro.value = c.id;
        pintarMovsBancos();
        bancosFiltro.scrollIntoView({ behavior: "smooth", block: "start" });
      })
    );
    botones.appendChild(
      botonB("✏️ Editar", "bg-white border border-slate-200 text-slate-600", () => {
        const f = formCuentaB(
          c,
          (cambios) => accionBancos(`/api/cuentas/${encodeURIComponent(c.id)}`, "PUT", cambios),
          () => {
            f.remove();
            botones.classList.remove("hidden");
          }
        );
        f.classList.add("mt-2");
        botones.classList.add("hidden");
        card.appendChild(f);
      })
    );
    botones.appendChild(
      botonB("🗑️", "bg-rose-50 text-brand-red", () => {
        if (!confirm(`¿Eliminar la cuenta ${c.nombre}?\n\nTambién se borran sus movimientos de aquí (lo que ya está en tu caja como gasto se queda).`)) return;
        accionBancos(`/api/cuentas/${encodeURIComponent(c.id)}`, "DELETE");
      })
    );
    card.appendChild(botones);
    cont.appendChild(card);
  });
}

document.getElementById("bancosNuevaBtn").addEventListener("click", () => {
  const boton = document.getElementById("bancosNuevaBtn");
  const cont = document.getElementById("bancosNuevaForm");
  cont.innerHTML = "";
  const cerrar = () => {
    cont.classList.add("hidden");
    cont.innerHTML = "";
    boton.classList.remove("hidden");
  };
  const f = formCuentaB(
    null,
    async (nueva) => {
      if (await accionBancos("/api/cuentas", "POST", nueva)) cerrar();
    },
    cerrar
  );
  const yaTiene = new Set((bancosDatos ? bancosDatos.cuentas : []).map((c) => c.nombre.toLowerCase()));
  const sugeridas = CUENTAS_SUGERIDAS.filter((s) => !yaTiene.has(s.nombre.toLowerCase()));
  if (sugeridas.length) {
    const chips = elB("div", "flex gap-1.5 flex-wrap mb-2");
    chips.appendChild(elB("span", "text-[11px] text-slate-400 w-full", "Toca una para llenarla rápido:"));
    sugeridas.forEach((s) => chips.appendChild(botonB(s.nombre, "bg-white border border-slate-200 text-slate-700", () => f.rellenar(s))));
    cont.appendChild(chips);
  }
  cont.appendChild(f);
  cont.classList.remove("hidden");
  boton.classList.add("hidden");
});

// ---------- Movimientos ----------
function pintarFiltroBancos() {
  const antes = bancosFiltro.value;
  bancosFiltro.innerHTML = "";
  [["", "Todas las cuentas"], ...bancosDatos.cuentas.map((c) => [c.id, c.nombre])].forEach(([v, t]) => {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = t;
    bancosFiltro.appendChild(o);
  });
  bancosFiltro.value = bancosDatos.cuentas.some((c) => c.id === antes) ? antes : "";
}

bancosFiltro.addEventListener("change", () => {
  bancosAbierto = null;
  pintarMovsBancos();
});

function etiquetaOrigenB(m) {
  if (m.tipo === "ajuste") return "⚖️ ajuste";
  if (m.transferencia) return m.transferencia === "pendiente" ? "↔️ entre mis cuentas (por revisar)" : "↔️ entre mis cuentas";
  const partes = [m.origen !== "aviso" ? "✍️ a mano" : m.app === "Correo" ? "📧 correo" : `📱 ${m.app || "aviso"}`];
  if (m.gastoId) partes.push("💳 gasto en caja");
  if (m.paraCliente) partes.push(m.porConfirmar ? "🍽️ no lo anotaste: pedido de cliente" : "🍽️ pedido de cliente");
  if (m.unidoConDiferencia) partes.push(`anotaste ${m.unidoConDiferencia > 0 ? "+" : "−"}${formatSoles(Math.abs(m.unidoConDiferencia))}`);
  return partes.join(" · ");
}

// Buscar en los movimientos de las cuentas: el mismo buscador de Registros
// ("55" encuentra el IZI S/ 55 aunque no recuerdes el nombre).
const bancosBuscar = document.getElementById("bancosBuscar");
const bancosBuscarInfo = document.getElementById("bancosBuscarInfo");
const bancosVerLejanosBtn = document.getElementById("bancosVerLejanosBtn");
let bancosLejanosVisibles = 0;
bancosBuscar.addEventListener("input", () => {
  bancosLejanosVisibles = 0;
  pintarMovsBancos();
});
bancosVerLejanosBtn.addEventListener("click", () => {
  bancosLejanosVisibles += 30;
  pintarMovsBancos();
});

function leerMovBanco(m) {
  const cuenta = bancosDatos.cuentas.find((c) => c.id === m.cuentaId);
  return {
    texto: `${m.descripcion || ""} ${cuenta ? cuenta.nombre : ""} ${m.app || ""} ${m.tipo === "entrada" ? "entrada entro" : m.tipo === "salida" ? "salida salio" : "ajuste"}`,
    monto: Math.abs(Number(m.monto) || 0),
    fecha: m.fecha,
    hora: m.hora,
    tipo: m.tipo,
  };
}

function pintarMovsBancos() {
  const cont = document.getElementById("bancosMovs");
  cont.innerHTML = "";
  const filtro = bancosFiltro.value;
  let movs = bancosDatos.movimientos.filter((m) => !filtro || m.cuentaId === filtro);
  const q = bancosBuscar.value.trim();
  const diferencias = new Map();
  let lejanos = [];
  if (q && window.Buscador && movs.length) {
    const r = Buscador.buscar(movs, q, { leer: leerMovBanco });
    const cuantos = r.cercanos.length ? bancosLejanosVisibles : Math.max(bancosLejanosVisibles, 30);
    const visibles = r.cercanos.concat(r.lejanos.slice(0, cuantos));
    if (r.porCercania) visibles.forEach((x) => diferencias.set(x.item, x));
    movs = visibles.map((x) => x.item);
    lejanos = r.lejanos.slice(cuantos);
    bancosBuscarInfo.textContent =
      textoTotales(Buscador.totales(visibles, leerMovBanco)).replace("gastos", "salidas").replace("ganancias", "entradas") +
      (r.porCercania ? ` · del más parecido a S/ ${r.consulta.numero} al menos` : "");
    bancosBuscarInfo.classList.remove("hidden");
  } else {
    bancosBuscarInfo.classList.add("hidden");
  }
  bancosVerLejanosBtn.classList.toggle("hidden", lejanos.length === 0);
  bancosVerLejanosBtn.textContent = `Ver más lejanos (${lejanos.length})`;
  if (!movs.length) {
    cont.appendChild(
      elB("p", "text-xs text-slate-400", q ? "No encontré nada con eso." : bancosDatos.cuentas.length ? "Todavía no hay movimientos." : "Primero agrega tus cuentas.")
    );
    return;
  }
  movs.forEach((m) => {
    const cuenta = bancosDatos.cuentas.find((c) => c.id === m.cuentaId);
    const fila = elB("div", "bg-white rounded-xl border border-slate-100");
    const linea = elB("button", "w-full flex items-center gap-2 px-3 py-2 text-left");
    linea.type = "button";
    const icono = m.tipo === "entrada" ? "↓" : m.tipo === "salida" ? "↑" : "⚖️";
    const colorIcono = m.tipo === "entrada" ? "bg-emerald-50 text-brand-green" : m.tipo === "salida" ? "bg-rose-50 text-brand-red" : "bg-slate-100 text-slate-500";
    linea.appendChild(elB("span", "shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-sm font-bold " + colorIcono, icono));
    const medio = elB("div", "min-w-0 flex-1");
    medio.appendChild(elB("p", "text-sm text-slate-800 truncate", m.descripcion || (m.tipo === "entrada" ? "Entrada" : m.tipo === "salida" ? "Salida" : "Ajuste")));
    medio.appendChild(elB("p", "text-[11px] text-slate-400 truncate", `${cuenta ? cuenta.nombre : "?"} · ${ddmmB(m.fecha)} ${m.hora || ""} · ${etiquetaOrigenB(m)}`));
    const cerca = diferencias.get(m);
    if (cerca) {
      medio.appendChild(
        elB(
          "span",
          `inline-block px-1.5 rounded-full text-[10px] font-bold ${cerca.exacto ? "bg-emerald-100 text-emerald-700" : cerca.porTexto ? "bg-sky-100 text-sky-700" : "bg-slate-100 text-slate-500"}`,
          cerca.exacto ? "exacto" : cerca.porTexto ? "en la descripción" : Buscador.textoDiferencia(cerca.dif)
        )
      );
    }
    if (m.antes) {
      fila.classList.add("opacity-60");
      medio.appendChild(elB("p", "text-[11px] text-amber-600", "No mueve el saldo: es de antes de tu saldo inicial (ya está contado ahí)."));
    }
    linea.appendChild(medio);
    let signo = m.tipo === "entrada" ? "+" : m.tipo === "salida" ? "−" : m.monto >= 0 ? "+" : "−";
    linea.appendChild(elB("span", "shrink-0 text-sm font-bold " + (signo === "+" ? "text-brand-green" : "text-slate-800"), signo + formatSoles(Math.abs(m.monto))));
    linea.addEventListener("click", () => {
      bancosAbierto = bancosAbierto === m.id ? null : m.id;
      pintarMovsBancos();
    });
    fila.appendChild(linea);
    if (bancosAbierto === m.id) fila.appendChild(formMovimientoB(m));
    cont.appendChild(fila);
  });
}

function formMovimientoB(m) {
  const f = elB("div", "border-t border-slate-100 px-3 py-3 space-y-2 bg-slate-50 rounded-b-xl");
  if (m.texto) f.appendChild(elB("p", "text-[11px] text-slate-400 break-words", `Aviso: ${m.texto}`));
  const monto = inputB("number", m.monto);
  const desc = inputB("text", m.descripcion);
  const fecha = inputB("date", m.fecha);
  const grid = elB("div", "grid grid-cols-2 gap-2");
  grid.appendChild(campoB("Monto", monto));
  grid.appendChild(campoB("Fecha", fecha));
  f.appendChild(grid);
  f.appendChild(campoB("Descripción", desc));
  let tipo = null;
  const grid2 = elB("div", "grid grid-cols-2 gap-2");
  if (m.tipo !== "ajuste") {
    tipo = selectB([["entrada", "Entró"], ["salida", "Salió"]], m.tipo);
    grid2.appendChild(campoB("¿Entró o salió?", tipo));
  }
  const cuenta = selectB(bancosDatos.cuentas.map((c) => [c.id, c.nombre]), m.cuentaId);
  grid2.appendChild(campoB("Cuenta (moverlo)", cuenta));
  f.appendChild(grid2);
  let categoria = null;
  if (m.gastoId) {
    categoria = selectB([["", "Sin categoría"], ...(bancosDatos.categorias || []).map((c) => [c.id, c.label])], m.categoriaId || "");
    f.appendChild(campoB("Categoría del gasto (moverlo)", categoria));
    f.appendChild(
      elB(
        "p",
        "text-[11px] text-slate-400",
        m.gastoAuto ? "Este consumo también está en tu caja como gasto: lo que cambies acá se cambia allá." : "Este consumo lo escribiste en el grupo: acá solo se cambia la cuenta y la categoría de ese gasto."
      )
    );
  }
  const botones = elB("div", "flex gap-2 flex-wrap");
  botones.appendChild(
    botonB("Guardar", "bg-brand-green text-white", async () => {
      const cambios = {};
      const n = Number(String(monto.value).replace(",", "."));
      if (String(monto.value).trim() !== "" && n !== m.monto) cambios.monto = n;
      if (desc.value.trim() !== (m.descripcion || "")) cambios.descripcion = desc.value.trim();
      if (fecha.value && fecha.value !== m.fecha) cambios.fecha = fecha.value;
      if (tipo && tipo.value !== m.tipo) cambios.tipo = tipo.value;
      if (cuenta.value !== m.cuentaId) cambios.cuentaId = cuenta.value;
      if (categoria && categoria.value !== (m.categoriaId || "")) cambios.categoriaId = categoria.value;
      if (!Object.keys(cambios).length) {
        bancosAbierto = null;
        return pintarMovsBancos();
      }
      if (await accionBancos(`/api/cuentas/movimientos/${encodeURIComponent(m.id)}`, "PUT", cambios)) {
        bancosAbierto = null;
        pintarMovsBancos();
        if (m.gastoId && typeof refrescarPorMovimiento === "function") refrescarPorMovimiento();
      }
    })
  );
  // Consumo con tarjeta: ¿gasto suyo o pedido de un cliente?
  const marcarMov = async (ruta, cuerpo) => {
    if (await accionBancos(`/api/cuentas/movimientos/${encodeURIComponent(m.id)}/${ruta}`, "POST", cuerpo || {})) {
      bancosAbierto = null;
      pintarMovsBancos();
      if (typeof refrescarPorMovimiento === "function") refrescarPorMovimiento();
    }
  };
  if (m.gastoId && m.gastoAuto) {
    botones.appendChild(
      botonB("🍽️ Era de cliente (no es gasto)", "bg-amber-50 text-amber-700", () => {
        const siempre = confirm(`Saco ${formatSoles(m.monto)} de tus gastos.\n\n¿${m.descripcion || "Ese local"} es un local donde siempre pagas pedidos de clientes?\n\nAceptar: sí, siempre (los próximos ahí no cuentan como gasto).\nCancelar: solo esta vez.`);
        marcarMov("cliente", { siempre });
      })
    );
  } else if (m.paraCliente) {
    botones.appendChild(botonB("💳 Sí era gasto mío", "bg-white border border-slate-200 text-slate-600", () => marcarMov("gasto")));
  }
  botones.appendChild(
    botonB("🗑️ Eliminar", "bg-rose-50 text-brand-red", async () => {
      let msg = `¿Eliminar este movimiento de ${formatSoles(Math.abs(m.monto))}?`;
      if (m.gastoId && m.gastoAuto) msg += "\n\nTambién se borra su gasto de tu caja.";
      else if (m.gastoId) msg += "\n\nEl gasto que escribiste en el grupo se queda en tu caja.";
      if (!confirm(msg)) return;
      if (await accionBancos(`/api/cuentas/movimientos/${encodeURIComponent(m.id)}`, "DELETE")) {
        bancosAbierto = null;
        pintarMovsBancos();
        if (m.gastoId && m.gastoAuto && typeof refrescarPorMovimiento === "function") refrescarPorMovimiento();
      }
    })
  );
  botones.appendChild(
    botonB("Cerrar", "bg-white border border-slate-200 text-slate-600", () => {
      bancosAbierto = null;
      pintarMovsBancos();
    })
  );
  f.appendChild(botones);
  return f;
}

document.getElementById("bancosAddMovBtn").addEventListener("click", () => {
  const cont = document.getElementById("bancosAddMovForm");
  if (!cont.classList.contains("hidden")) {
    cont.classList.add("hidden");
    cont.innerHTML = "";
    return;
  }
  if (!bancosDatos || !bancosDatos.cuentas.length) return alert("Primero agrega una cuenta.");
  cont.innerHTML = "";
  const f = elB("div", "bg-slate-50 rounded-xl p-3 space-y-2 border border-slate-100");
  const cuenta = selectB(bancosDatos.cuentas.map((c) => [c.id, c.nombre]), bancosFiltro.value || undefined);
  const tipo = selectB([["entrada", "Entró plata"], ["salida", "Salió plata"]], "salida");
  const monto = inputB("number", "", "0");
  const desc = inputB("text", "", "Ej: pasaje, me pagó Juan");
  const fecha = inputB("date", hoyLima());
  const g1 = elB("div", "grid grid-cols-2 gap-2");
  g1.appendChild(campoB("Cuenta", cuenta));
  g1.appendChild(campoB("¿Entró o salió?", tipo));
  f.appendChild(g1);
  const g2 = elB("div", "grid grid-cols-2 gap-2");
  g2.appendChild(campoB("Monto", monto));
  g2.appendChild(campoB("Fecha", fecha));
  f.appendChild(g2);
  f.appendChild(campoB("Descripción", desc));
  const compra = elB("label", "flex items-start gap-2 text-xs text-slate-600");
  const chkCompra = inputB("checkbox");
  chkCompra.checked = true;
  compra.appendChild(chkCompra);
  compra.appendChild(elB("span", null, "Es una compra con tarjeta (gasto mío si la anoto en el grupo; si no, pedido de cliente)"));
  f.appendChild(compra);
  const mostrarCompra = () => {
    const c = bancosDatos.cuentas.find((x) => x.id === cuenta.value);
    compra.classList.toggle("hidden", !(tipo.value === "salida" && c && c.tipo !== "billetera"));
  };
  cuenta.addEventListener("change", mostrarCompra);
  tipo.addEventListener("change", mostrarCompra);
  mostrarCompra();
  f.appendChild(elB("p", "text-[11px] text-slate-400", "Úsalo para lo que no avisó el celular ni el correo. Si no es una compra, solo mueve el saldo (no es ganancia ni gasto)."));
  const botones = elB("div", "flex gap-2");
  const cerrar = () => {
    cont.classList.add("hidden");
    cont.innerHTML = "";
  };
  botones.appendChild(
    botonB("Añadir", "bg-brand-green text-white", async () => {
      const ok = await accionBancos("/api/cuentas/movimientos", "POST", {
        cuentaId: cuenta.value,
        tipo: tipo.value,
        monto: Number(String(monto.value).replace(",", ".")),
        descripcion: desc.value,
        fecha: fecha.value || undefined,
        esConsumo: !compra.classList.contains("hidden") && chkCompra.checked,
      });
      if (ok) cerrar();
    })
  );
  botones.appendChild(botonB("Cancelar", "bg-white border border-slate-200 text-slate-600", cerrar));
  f.appendChild(botones);
  cont.appendChild(f);
  cont.classList.remove("hidden");
  monto.focus();
});

// ---------- La app del celular ----------
function pintarAppBancos() {
  const d = bancosDatos;
  const estado = document.getElementById("bancosApp");
  if (d.ultimoAviso && d.ultimoAviso.ms) {
    const min = Math.round((Date.now() - d.ultimoAviso.ms) / 60000);
    const hace = min < 1 ? "recién" : min < 60 ? `hace ${min} min` : min < 1440 ? `hace ${Math.round(min / 60)} h` : `hace ${Math.round(min / 1440)} días`;
    estado.textContent = `✅ Conectada. Último aviso recibido: ${d.ultimoAviso.app || "?"}, ${hace}.`;
  } else {
    estado.textContent = "Todavía no llegó ningún aviso del celular. Descarga la app, vincúlala y dale permiso para leer las notificaciones.";
  }
  const origen = location.origin;
  document.getElementById("bancosVincularBtn").href = `moraavisos://vincular?u=${encodeURIComponent(origen)}&t=${encodeURIComponent(d.token)}`;
  document.getElementById("bancosUrl").value = origen;
  document.getElementById("bancosLlave").value = d.token;
  const nombre = document.getElementById("bancosNombrePropio");
  if (document.activeElement !== nombre) nombre.value = d.nombrePropio || "";
}

["bancosUrl", "bancosLlave"].forEach((id) => {
  const input = document.getElementById(id);
  input.addEventListener("click", async () => {
    input.select();
    try {
      await navigator.clipboard.writeText(input.value);
      const antes = input.value;
      input.value = "¡Copiado!";
      setTimeout(() => (input.value = antes), 900);
    } catch (_) {}
  });
});

document.getElementById("bancosNombreBtn").addEventListener("click", async () => {
  const nombre = document.getElementById("bancosNombrePropio").value;
  if (await accionBancos("/api/cuentas/nombre", "POST", { nombre })) alert(nombre.trim() ? "Listo: los avisos con tu nombre se toman como plata entre tus cuentas." : "Listo: quitaste tu nombre.");
});

document.getElementById("bancosLlaveNueva").addEventListener("click", async () => {
  if (!confirm("¿Cambiar la llave?\n\nLa app del celular deja de mandar avisos hasta que la vuelvas a vincular (botón 2).")) return;
  await accionBancos("/api/cuentas/llave-nueva", "POST");
});

// ---------- Alertas, cuadre y respaldo ----------
// Mientras cambia algo y no guarda, la pantalla (que se refresca cada 5 s)
// no le pisa lo que marcó.
const IDS_AJUSTES_BANCOS = ["bancosAlertas", "bancosAlertaCredito", "bancosAlertaMonto", "bancosAlertaDoble", "bancosAlertaMadrugada", "bancosReglaAnotar", "bancosMargenUnion", "bancosHoraResumen", "bancosAvisoDetenida", "bancosCuadreDias"];
(function llenarHorasResumen() {
  const sel = document.getElementById("bancosHoraResumen");
  for (let h = 0; h < 24; h++) {
    const o = document.createElement("option");
    o.value = String(h);
    const doce = h % 12 === 0 ? 12 : h % 12;
    o.textContent = `${doce} ${h < 12 ? "am" : "pm"}${h === 3 ? " (con el cierre)" : ""}`;
    sel.appendChild(o);
  }
})();
let ajustesBancosSinGuardar = false;
IDS_AJUSTES_BANCOS.forEach((id) => {
  const el = document.getElementById(id);
  el.addEventListener("change", () => (ajustesBancosSinGuardar = true));
  el.addEventListener("input", () => (ajustesBancosSinGuardar = true));
});

function pintarSeguridadBancos() {
  const a = bancosDatos.ajustes || {};
  const poner = (id, valor, prop) => {
    const el = document.getElementById(id);
    if (el && !ajustesBancosSinGuardar) el[prop] = valor;
  };
  poner("bancosAlertas", !!a.alertas, "checked");
  poner("bancosAlertaCredito", !!a.alertaCredito, "checked");
  poner("bancosAlertaMonto", a.alertaMonto ?? 100, "value");
  poner("bancosAlertaDoble", !!a.alertaDoble, "checked");
  poner("bancosAlertaMadrugada", !!a.alertaMadrugada, "checked");
  poner("bancosAvisoDetenida", !!a.avisoDetenida, "checked");
  poner("bancosReglaAnotar", a.reglaAnotar !== false, "checked");
  poner("bancosMargenUnion", a.margenUnion ?? 5, "value");
  poner("bancosHoraResumen", String(a.horaResumen ?? 3), "value");

  const locales = document.getElementById("bancosLocales");
  locales.innerHTML = "";
  const lista = bancosDatos.localesCliente || [];
  if (!lista.length) locales.appendChild(elB("span", "text-[11px] text-slate-400", "Ninguno todavía. Se agregan solos cuando respondes 3 en WhatsApp."));
  lista.forEach((l) =>
    locales.appendChild(
      botonB(`${l.toUpperCase()} ✕`, "bg-white border border-slate-200 text-slate-600", () => {
        if (!confirm(`¿Quitar ${l.toUpperCase()}? Sus consumos volverán a contar como gasto (o a preguntarte).`)) return;
        accionBancos("/api/cuentas/locales", "POST", { lista: lista.filter((x) => x !== l) });
      })
    )
  );
  poner("bancosCuadreDias", String(a.cuadreCadaDias ?? 3), "value");

  const cont = document.getElementById("bancosCuadres");
  cont.innerHTML = "";
  const cuadres = bancosDatos.cuadres || [];
  if (!cuadres.length) {
    cont.appendChild(elB("p", "text-[11px] text-slate-400", "Todavía no hay cuadres."));
    return;
  }
  cuadres.forEach((c) => {
    const fila = elB("div", "bg-slate-50 rounded-lg px-2.5 py-1.5");
    const cuando = new Date(c.ms).toLocaleString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    const estado = c.estado === "ok" ? "✅ Cuadró" : c.estado === "ajustado" ? "⚖️ Se ajustó" : "⏳ Sin respuesta";
    fila.appendChild(elB("p", "text-xs font-semibold text-slate-700", `${cuando} · ${estado}`));
    (c.ajustes || []).forEach((x) => {
      const signo = x.diferencia >= 0 ? "+" : "−";
      fila.appendChild(elB("p", "text-[11px] text-slate-500", `${x.nombre}: ${formatSoles(x.antes)} → ${formatSoles(x.real)} (${signo}${formatSoles(Math.abs(x.diferencia))})`));
    });
    cont.appendChild(fila);
  });
}

document.getElementById("bancosAjustesGuardar").addEventListener("click", async () => {
  const valor = (id) => document.getElementById(id);
  const ok = await accionBancos("/api/cuentas/ajustes", "POST", {
    alertas: valor("bancosAlertas").checked,
    alertaCredito: valor("bancosAlertaCredito").checked,
    alertaMonto: valor("bancosAlertaMonto").value || 0,
    alertaDoble: valor("bancosAlertaDoble").checked,
    alertaMadrugada: valor("bancosAlertaMadrugada").checked,
    avisoDetenida: valor("bancosAvisoDetenida").checked,
    reglaAnotar: valor("bancosReglaAnotar").checked,
    margenUnion: valor("bancosMargenUnion").value || 0,
    horaResumen: valor("bancosHoraResumen").value,
    cuadreCadaDias: valor("bancosCuadreDias").value,
  });
  if (ok) {
    ajustesBancosSinGuardar = false;
    pintarSeguridadBancos();
    alert("Guardado ✅");
  }
});

document.getElementById("bancosLocalAgregar").addEventListener("click", async () => {
  const input = document.getElementById("bancosLocalNuevo");
  const nuevo = input.value.trim();
  if (!nuevo) return;
  if (await accionBancos("/api/cuentas/locales", "POST", { lista: [...(bancosDatos.localesCliente || []), nuevo] })) input.value = "";
});

document.getElementById("bancosCuadreAhora").addEventListener("click", async () => {
  if (await accionBancos("/api/cuentas/cuadre-ahora", "POST")) alert("Listo: en un momento te llega el cuadre por WhatsApp.");
});

document.getElementById("bancosRespaldoWhatsapp").addEventListener("click", async () => {
  try {
    await pedirBancos("/api/cuentas/respaldo-whatsapp", "POST", {});
    alert("Listo: te mandé el Excel por WhatsApp ✅");
  } catch (err) {
    alert(err.message);
  }
});

// ---------- Correos de los bancos (script de Gmail) ----------
function haceCuanto(ms) {
  const min = Math.round((Date.now() - ms) / 60000);
  return min < 1 ? "recién" : min < 60 ? `hace ${min} min` : min < 1440 ? `hace ${Math.round(min / 60)} h` : `hace ${Math.round(min / 1440)} días`;
}

function pintarCorreoBancos() {
  const d = bancosDatos;
  const estado = document.getElementById("bancosCorreoEstado");
  if (d.ultimoCorreo && d.ultimoCorreo.ms) {
    estado.textContent = `✅ Conectado. El script mandó correos ${haceCuanto(d.ultimoCorreo.ms)}.`;
    estado.className = "text-xs text-brand-green mt-1 font-semibold";
  } else {
    estado.textContent = "Todavía no está conectado tu Gmail.";
    estado.className = "text-xs text-slate-500 mt-1";
  }
  const rem = d.remitentes || { banco: [], extra: [], vistos: [] };
  const nombres = [...new Set(rem.banco.map((b) => b.nombre))];
  document.getElementById("bancosRemitentes").textContent = nombres.join(", ") + (rem.extra.length ? ", y los que sumaste:" : ".");
  const extra = document.getElementById("bancosRemitentesExtra");
  extra.innerHTML = "";
  rem.extra.forEach((dom) => {
    extra.appendChild(
      botonB(`${dom} ✕`, "bg-white border border-slate-200 text-slate-600", () => {
        if (!confirm(`¿Dejar de leer los correos de ${dom}?`)) return;
        accionBancos("/api/cuentas/remitentes", "POST", { extra: rem.extra.filter((x) => x !== dom) });
      })
    );
  });
  const vistosCard = document.getElementById("bancosRemitentesVistosCard");
  const vistos = document.getElementById("bancosRemitentesVistos");
  vistos.innerHTML = "";
  vistosCard.classList.toggle("hidden", !rem.vistos.length);
  rem.vistos.forEach((v) => {
    const fila = elB("div", "flex items-center gap-2 bg-slate-50 rounded-lg px-2.5 py-1.5");
    const izq = elB("div", "min-w-0 flex-1");
    izq.appendChild(elB("p", "text-xs font-semibold text-slate-700 truncate", v.nombre ? `${v.nombre} (${v.dominio})` : v.dominio));
    izq.appendChild(elB("p", "text-[11px] text-slate-400 truncate", `${v.asunto || ""} · ${v.n} ${v.n === 1 ? "correo" : "correos"}`));
    fila.appendChild(izq);
    fila.appendChild(
      botonB("＋ Leer", "shrink-0 bg-brand-green text-white", () => accionBancos("/api/cuentas/remitentes", "POST", { extra: [...rem.extra, v.dominio] }))
    );
    vistos.appendChild(fila);
  });
}

document.getElementById("bancosCopiarScript").addEventListener("click", async () => {
  const area = document.getElementById("bancosScriptTexto");
  let codigo;
  try {
    const res = await fetch(`/api/cuentas/gmail-script?u=${encodeURIComponent(location.origin)}`);
    codigo = await res.text();
    if (!res.ok) throw new Error(codigo);
  } catch (err) {
    alert("No se pudo armar el código. Prueba otra vez.");
    return;
  }
  area.value = codigo;
  try {
    await navigator.clipboard.writeText(codigo);
    area.classList.add("hidden");
    alert("Código copiado ✅\n\nAhora toca \"2. Abrir Google Apps Script\", borra lo que aparece y pega.");
  } catch (_) {
    // Sin permiso para copiar: se muestra para copiarlo a mano.
    area.classList.remove("hidden");
    area.focus();
    area.select();
    alert("Mantén presionado el texto de abajo → Seleccionar todo → Copiar.");
  }
});

openBancos.addEventListener("click", () => {
  bancosOverlay.classList.remove("hidden");
  bancosOverlay.classList.add("flex");
  bancosAbierto = null;
  renderBancos();
});

document.getElementById("closeBancos").addEventListener("click", () => {
  bancosOverlay.classList.add("hidden");
  bancosOverlay.classList.remove("flex");
});

// Mientras está abierta, lo que llega del celular aparece solo, cada 5
// segundos (sin pisar lo que estás escribiendo).
setInterval(() => {
  if (bancosOverlay.classList.contains("hidden") || document.hidden) return;
  if (bancosOverlay.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (bancosAbierto || !document.getElementById("bancosNuevaForm").classList.contains("hidden") || !document.getElementById("bancosAddMovForm").classList.contains("hidden")) return;
  if (bancosOverlay.querySelector("#bancosLista .bg-slate-50")) return; // editando una cuenta
  renderBancos();
}, 5000);

// ---------- Precios de productos ----------
const priceImportInput = document.getElementById("priceImportInput");
const priceImportBtn = document.getElementById("priceImportBtn");
const priceImportStatus = document.getElementById("priceImportStatus");
const priceSearchInput = document.getElementById("priceSearchInput");
const priceList = document.getElementById("priceList");
const priceCount = document.getElementById("priceCount");

function formatearPrecioSoles(n) {
  return Number.isInteger(n) ? `S/ ${n}` : `S/ ${n.toFixed(2)}`;
}

function renderPrices(precios) {
  priceCount.textContent = precios.length;
  priceList.innerHTML = "";

  if (precios.length === 0) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = priceSearchInput.value.trim()
      ? "Ningún precio con esa búsqueda."
      : "Todavía no hay precios guardados.";
    priceList.appendChild(p);
    return;
  }

  precios.forEach((item) => {
    const fila = document.createElement("div");
    fila.className = "flex items-center gap-2 bg-white rounded-xl px-3 py-2 border border-slate-200 text-sm";

    const precio = document.createElement("span");
    precio.className = "shrink-0 font-bold text-brand-green";
    precio.textContent = formatearPrecioSoles(item.precio);

    const desc = document.createElement("span");
    desc.className = "flex-1 min-w-0 truncate text-slate-600";
    desc.textContent = item.descripcion;
    desc.title = item.descripcion;

    const borrar = document.createElement("button");
    borrar.innerHTML = '<i class="fa-solid fa-xmark text-xs"></i>';
    borrar.className = "shrink-0 text-slate-400 hover:text-brand-red";
    borrar.title = "Borrar este precio";
    borrar.addEventListener("click", async () => {
      if (!confirm(`¿Borrar "${formatearPrecioSoles(item.precio)} ${item.descripcion}"?`)) return;
      const res = await fetch(`/api/prices/${item.id}/remove`, { method: "POST" });
      if (res.ok) fetchPrices();
    });

    fila.appendChild(precio);
    fila.appendChild(desc);
    fila.appendChild(borrar);
    priceList.appendChild(fila);
  });
}

async function fetchPrices() {
  try {
    const q = priceSearchInput.value.trim();
    const res = await fetch(`/api/prices${q ? `?q=${encodeURIComponent(q)}` : ""}`);
    const data = await res.json();
    renderPrices(data.precios || []);
  } catch (err) {
    console.error("No se pudo cargar los precios:", err);
  }
}

priceSearchInput.addEventListener("input", () => fetchPrices());

priceImportBtn.addEventListener("click", async () => {
  const texto = priceImportInput.value.trim();
  if (!texto) return;
  try {
    const res = await fetch("/api/prices/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ texto }),
    });
    const data = await res.json();
    // Se avisa cuántas líneas no se entendieron (y cuáles), así se pueden
    // corregir en vez de darlas por cargadas.
    let msg = `Se cargaron ${data.agregados} precio${data.agregados === 1 ? "" : "s"} ✓`;
    if (data.ignoradas?.length) {
      msg += `\nNo se entendieron ${data.ignoradas.length}: ${data.ignoradas.slice(0, 3).join(" | ")}`;
    }
    priceImportStatus.textContent = msg;
    priceImportStatus.className = `text-xs mt-2 whitespace-pre-line ${
      data.ignoradas?.length ? "text-brand-orange" : "text-brand-green"
    }`;
    if (data.agregados > 0) priceImportInput.value = "";
    renderPrices(data.precios || []);
  } catch (err) {
    priceImportStatus.textContent = "No se pudieron cargar los precios.";
    priceImportStatus.className = "text-xs mt-2 text-brand-red";
  }
});

// ---------- Respaldo de los datos ----------
// La descarga es un <a href="/api/backup" download>, no hace falta JS.
// Acá va solo la restauración, que sí necesita confirmación: primero se
// lee el archivo y se muestra qué trae, y recién ahí se pisan los datos.
const backupFileInput = document.getElementById("backupFileInput");
const backupPreview = document.getElementById("backupPreview");
const backupPreviewText = document.getElementById("backupPreviewText");
const backupRestoreBtn = document.getElementById("backupRestoreBtn");
const backupStatus = document.getElementById("backupStatus");

let backupPendiente = null;

function mostrarEstadoBackup(texto, esError) {
  backupStatus.textContent = texto;
  backupStatus.className = `text-xs mt-2 whitespace-pre-line ${esError ? "text-brand-red" : "text-brand-green"}`;
}

backupFileInput.addEventListener("change", async () => {
  backupPreview.classList.add("hidden");
  backupPendiente = null;
  backupStatus.textContent = "";

  const archivo = backupFileInput.files?.[0];
  if (!archivo) return;

  try {
    const contenido = JSON.parse(await archivo.text());
    const res = await fetch("/api/backup/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ backup: contenido }),
    });
    const data = await res.json();
    if (!res.ok) {
      mostrarEstadoBackup(data.error || "No se pudo leer el respaldo", true);
      return;
    }
    const r = data.resumen;
    const fecha = r.fecha ? new Date(r.fecha).toLocaleString("es-PE") : "sin fecha";
    backupPreviewText.textContent =
      `Respaldo del ${fecha}\n` +
      `· ${r.diasCerrados} días de caja cerrados\n` +
      `· ${r.movimientos} movimientos\n` +
      `· ${r.precios} precios de productos\n` +
      `· ${r.archivos} archivos de datos`;
    backupPendiente = contenido;
    backupPreview.classList.remove("hidden");
  } catch (err) {
    mostrarEstadoBackup("Ese archivo no es un respaldo válido.", true);
  }
});

backupRestoreBtn.addEventListener("click", async () => {
  if (!backupPendiente) return;
  if (!confirm("Esto REEMPLAZA tus datos actuales por los del respaldo. ¿Seguro?")) return;

  backupRestoreBtn.disabled = true;
  try {
    const res = await fetch("/api/backup/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ backup: backupPendiente }),
    });
    const data = await res.json();
    if (res.ok) {
      backupPreview.classList.add("hidden");
      backupFileInput.value = "";
      backupPendiente = null;
      mostrarEstadoBackup(`Restaurado ✓ (${data.restaurados.length} archivos)\n⚠️ ${data.aviso}`, false);
    } else {
      mostrarEstadoBackup(data.error || "No se pudo restaurar", true);
    }
  } catch (err) {
    mostrarEstadoBackup("No se pudo restaurar", true);
  }
  backupRestoreBtn.disabled = false;
});

// ---------- Inicialización ----------
document.addEventListener("DOMContentLoaded", () => {
  fetchSesion();
  fetchMarca();
  fetchChatConfig();
  updateBotUI();
  pollStatus();
  setInterval(pollStatus, 3000);
  fetchCashboxToday();
  setInterval(fetchCashboxToday, 15000);
  fetchFinanceSummaryExtras();
  fetchReminderBadge();
  setInterval(fetchReminderBadge, 60000);
  // La navegacion (barra de abajo + sub-pestanas) arranca sola al final
  // del archivo con irAPanel("financeTabResumen").
  updatePushStatus();
});

// ---------- Días que no trabaja ----------
// La meta diaria se reparte solo entre los dias que si sale. Cada cambio
// vuelve a pedir las metas para que el numero de arriba se actualice al
// toque.
const NOMBRES_DIAS = ["D", "L", "M", "M", "J", "V", "S"];
const NOMBRES_DIAS_LARGO = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

function pintarDiasLibres(config) {
  if (!diasLibresSemana) return;
  diasLibresSemana.innerHTML = "";
  NOMBRES_DIAS.forEach((letra, i) => {
    const b = document.createElement("button");
    const libre = (config.semanales || []).includes(i);
    b.className =
      "rounded-lg py-2 text-xs font-bold border transition-all active:scale-90 " +
      (libre ? "bg-slate-700 text-white border-slate-700" : "bg-white text-slate-500 border-slate-200");
    b.textContent = letra;
    b.title = libre ? "Descansas los " + NOMBRES_DIAS_LARGO[i] : "Trabajas los " + NOMBRES_DIAS_LARGO[i];
    b.addEventListener("click", async () => {
      const actuales = new Set(config.semanales || []);
      if (actuales.has(i)) actuales.delete(i);
      else actuales.add(i);
      const res = await fetch("/api/finance/dias-libres/semanales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dias: [...actuales] }),
      });
      pintarDiasLibres(await res.json());
      fetchGoalsAndProgress();
    });
    diasLibresSemana.appendChild(b);
  });

  diasLibresFechas.innerHTML = "";
  (config.fechas || []).forEach((fecha) => {
    const chip = document.createElement("button");
    chip.className =
      "rounded-full px-2.5 py-1 text-xs bg-slate-100 text-slate-600 border border-slate-200 active:scale-95 transition-all";
    chip.textContent = ddmm(fecha) + " ×";
    chip.title = "Quitar";
    chip.addEventListener("click", async () => {
      const res = await fetch("/api/finance/dias-libres/fechas/" + encodeURIComponent(fecha), { method: "DELETE" });
      pintarDiasLibres(await res.json());
      fetchGoalsAndProgress();
    });
    diasLibresFechas.appendChild(chip);
  });
  if (!(config.fechas || []).length) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = "Ninguno por ahora.";
    diasLibresFechas.appendChild(p);
  }
}

async function cargarDiasLibres() {
  try {
    const res = await fetch("/api/finance/dias-libres");
    pintarDiasLibres(await res.json());
  } catch (err) {
    console.error("No se pudo cargar los días libres:", err);
  }
}

if (diaLibreAddBtn) {
  diaLibreAddBtn.addEventListener("click", async () => {
    if (!diaLibreFecha.value) return;
    const res = await fetch("/api/finance/dias-libres/fechas", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fecha: diaLibreFecha.value }),
    });
    if (res.ok) {
      pintarDiasLibres(await res.json());
      diaLibreFecha.value = "";
      fetchGoalsAndProgress();
    }
  });
}

cargarDiasLibres();

// ---------- Rendimiento de la gasolina ----------
const combustibleResumen = document.getElementById("combustibleResumen");
const combustiblePalabras = document.getElementById("combustiblePalabras");
const combustiblePalabra = document.getElementById("combustiblePalabra");
const combustibleAddBtn = document.getElementById("combustibleAddBtn");

function filaCombustible(titulo, d, comparar) {
  const row = document.createElement("div");
  row.className = "rounded-xl border border-slate-100 bg-slate-50 px-3 py-2";

  const top = document.createElement("div");
  top.className = "flex items-center justify-between gap-2 text-xs";
  const t = document.createElement("span");
  t.className = "font-semibold text-slate-700";
  t.textContent = titulo;
  const cifras = document.createElement("span");
  cifras.className = "text-slate-500";
  cifras.textContent = formatSoles(d.combustible) + " de gasolina → " + formatSoles(d.ganancias);
  top.appendChild(t);
  top.appendChild(cifras);
  row.appendChild(top);

  const abajo = document.createElement("p");
  abajo.className = "text-sm font-bold mt-0.5 " + (d.porSol === null ? "text-slate-400" : "text-slate-800");
  if (d.porSol === null) {
    // Sin gasto de gasolina no hay division posible: se dice, en vez de
    // mostrar un 0 que parecería un dato real.
    abajo.textContent = "Todavía no anotaste gasolina en este periodo.";
  } else {
    abajo.textContent = formatSoles(d.porSol) + " por cada sol";
  }
  row.appendChild(abajo);

  if (comparar && comparar.porSol !== null && d.porSol !== null && comparar.porSol > 0) {
    const pct = Math.round(((d.porSol - comparar.porSol) / comparar.porSol) * 100);
    if (pct !== 0) {
      const cmp = document.createElement("p");
      const mejor = pct > 0;
      cmp.className = "text-xs mt-0.5 " + (mejor ? "text-emerald-600" : "text-brand-red");
      cmp.textContent = (mejor ? "↑ " : "↓ ") + Math.abs(pct) + "% que el mes pasado";
      row.appendChild(cmp);
    }
  }

  if (d.porReparto !== null) {
    const pr = document.createElement("p");
    pr.className = "text-xs text-slate-400 mt-0.5";
    pr.textContent = formatSoles(d.porReparto) + " de gasolina por pedido (" + d.repartos + " pedidos)";
    row.appendChild(pr);
  }
  return row;
}

function pintarPalabrasCombustible(palabras) {
  combustiblePalabras.innerHTML = "";
  (palabras || []).forEach((p) => {
    const chip = document.createElement("button");
    chip.className = "rounded-full px-2.5 py-1 text-xs bg-slate-100 text-slate-600 border border-slate-200 active:scale-95 transition-all";
    chip.textContent = p + " ×";
    chip.title = "Quitar";
    chip.addEventListener("click", async () => {
      await fetch("/api/finance/combustible/palabras/" + encodeURIComponent(p), { method: "DELETE" });
      cargarCombustible();
    });
    combustiblePalabras.appendChild(chip);
  });
}

async function cargarCombustible() {
  if (!combustibleResumen) return;
  try {
    const res = await fetch("/api/finance/combustible");
    const d = await res.json();
    combustibleResumen.innerHTML = "";
    combustibleResumen.appendChild(filaCombustible("Esta semana", d.semana));
    combustibleResumen.appendChild(filaCombustible("Este mes", d.mes, d.mesAnterior));
    combustibleResumen.appendChild(filaCombustible("Mes pasado", d.mesAnterior));
    pintarPalabrasCombustible(d.palabras);
  } catch (err) {
    console.error("No se pudo cargar el rendimiento de la gasolina:", err);
  }
}

if (combustibleAddBtn) {
  combustibleAddBtn.addEventListener("click", async () => {
    if (!combustiblePalabra.value.trim()) return;
    const res = await fetch("/api/finance/combustible/palabras", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ palabra: combustiblePalabra.value }),
    });
    if (res.ok) {
      combustiblePalabra.value = "";
      cargarCombustible();
    }
  });
}

cargarCombustible();

// Muestra la foto de la boleta en grande. Se cierra tocando cualquier
// parte, que en el celular es lo mas natural.
function abrirRecibo(id) {
  const fondo = document.createElement("div");
  fondo.className = "fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4";
  const img = document.createElement("img");
  img.src = "/api/recibos/" + encodeURIComponent(id);
  img.alt = "Boleta";
  img.className = "max-w-full max-h-full rounded-xl";
  img.addEventListener("error", () => {
    fondo.innerHTML = '<p class="text-white text-sm">No se pudo cargar la foto.</p>';
  });
  fondo.appendChild(img);
  fondo.addEventListener("click", () => fondo.remove());
  document.body.appendChild(fondo);
}

// ---------- De dónde vienen las ganancias ----------
const fuentesResumen = document.getElementById("fuentesResumen");
const fuentesLista = document.getElementById("fuentesLista");
const fuenteNueva = document.getElementById("fuenteNueva");
const fuenteAddBtn = document.getElementById("fuenteAddBtn");

function pintarResumenFuentes(resumen) {
  fuentesResumen.innerHTML = "";
  if (!resumen || !resumen.detalle.length) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400";
    p.textContent = "Todavía no hay ganancias este mes.";
    fuentesResumen.appendChild(p);
    return;
  }
  resumen.detalle.forEach((f) => {
    const row = document.createElement("div");
    const top = document.createElement("div");
    top.className = "flex items-center justify-between gap-2 text-xs mb-1";
    const nombre = document.createElement("span");
    nombre.className = "font-semibold text-slate-700";
    nombre.textContent = f.label + " (" + f.cantidad + ")";
    const monto = document.createElement("span");
    monto.className = "text-slate-500 shrink-0";
    monto.textContent = formatSoles(f.monto) + " · " + f.porcentaje + "%";
    top.appendChild(nombre);
    top.appendChild(monto);
    const barBg = document.createElement("div");
    barBg.className = "w-full h-2 rounded-full bg-slate-100 overflow-hidden";
    const bar = document.createElement("div");
    bar.className = "h-full bg-brand-green";
    bar.style.width = f.porcentaje + "%";
    barBg.appendChild(bar);
    row.appendChild(top);
    row.appendChild(barBg);
    fuentesResumen.appendChild(row);
  });
}

function pintarListaFuentes(fuentes) {
  fuentesLista.innerHTML = "";
  fuentes.forEach((f) => {
    const card = document.createElement("div");
    card.className = "rounded-xl border border-slate-200 p-2";

    const top = document.createElement("div");
    top.className = "flex items-center justify-between gap-2";
    const nombre = document.createElement("span");
    nombre.className = "text-xs font-semibold text-slate-700";
    nombre.textContent = f.label + (f.porDefecto ? " (por defecto)" : "");
    top.appendChild(nombre);

    if (!f.porDefecto) {
      const del = document.createElement("button");
      del.innerHTML = '<i class="fa-solid fa-trash text-rose-400"></i>';
      del.className = "w-6 h-6 flex items-center justify-center shrink-0";
      del.addEventListener("click", async () => {
        if (!confirm("¿Borrar la fuente \"" + f.label + "\"? Sus ganancias vuelven a la fuente por defecto.")) return;
        await fetch("/api/finance/fuentes/" + encodeURIComponent(f.id), { method: "DELETE" });
        cargarFuentes();
        fetchMovimientos();
      });
      top.appendChild(del);
    }
    card.appendChild(top);

    // Marcar si esa plata se gano trabajando. La que no (un deposito del
    // banco, plata de Ana) sigue contando en la caja y en las metas:
    // solo queda fuera del promedio por dia, para que ese numero diga de
    // verdad cuanto rinde repartiendo.
    const marca = document.createElement("button");
    const esTrabajo = f.esTrabajo !== false;
    marca.className =
      "mt-1 rounded-full px-2.5 py-1 text-[11px] font-semibold border active:scale-95 transition-all " +
      (esTrabajo
        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
        : "bg-slate-100 text-slate-500 border-slate-200");
    marca.textContent = esTrabajo ? "✓ La gano trabajando" : "No la gano trabajando";
    marca.title = esTrabajo
      ? "Cuenta para tu promedio por día"
      : "No cuenta para tu promedio por día, pero sí para tu caja";
    marca.addEventListener("click", async () => {
      await fetch("/api/finance/fuentes/" + encodeURIComponent(f.id), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ esTrabajo: !esTrabajo }),
      });
      await cargarFuentes();
      fetchGoalsAndProgress();
    });
    card.appendChild(marca);

    const chips = document.createElement("div");
    chips.className = "flex flex-wrap gap-1 mt-1";
    (f.keywords || []).forEach((kw) => {
      const chip = document.createElement("button");
      chip.className = "rounded-full px-2 py-0.5 text-xs bg-slate-100 text-slate-600 border border-slate-200 active:scale-95";
      chip.textContent = kw + " ×";
      chip.addEventListener("click", async () => {
        await guardarKeywords(f, (f.keywords || []).filter((x) => x !== kw));
      });
      chips.appendChild(chip);
    });
    if (!(f.keywords || []).length) {
      const vacio = document.createElement("span");
      vacio.className = "text-xs text-slate-400";
      vacio.textContent = f.porDefecto ? "Acá cae todo lo que no matchee con otra." : "Sin palabras todavía.";
      chips.appendChild(vacio);
    }
    card.appendChild(chips);

    const fila = document.createElement("div");
    fila.className = "flex gap-1 mt-1";
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = "palabra que la detecte";
    input.className = "flex-1 min-w-0 bg-white rounded-lg px-2 py-1 text-xs border border-slate-200";
    const add = document.createElement("button");
    add.textContent = "+";
    add.className = "shrink-0 w-7 rounded-lg text-xs font-bold bg-slate-200 text-slate-600 active:scale-90";
    add.addEventListener("click", async () => {
      if (!input.value.trim()) return;
      await guardarKeywords(f, [...(f.keywords || []), input.value.trim()]);
    });
    fila.appendChild(input);
    fila.appendChild(add);
    card.appendChild(fila);

    fuentesLista.appendChild(card);
  });
}

async function guardarKeywords(fuente, keywords) {
  await fetch("/api/finance/fuentes/" + encodeURIComponent(fuente.id), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keywords }),
  });
  await cargarFuentes();
  fetchMovimientos();
}

async function cargarFuentes() {
  if (!fuentesResumen) return;
  try {
    const res = await fetch("/api/finance/fuentes");
    const d = await res.json();
    fuentesCache = d.fuentes || [];
    pintarResumenFuentes(d.mes);
    pintarListaFuentes(fuentesCache);
  } catch (err) {
    console.error("No se pudieron cargar las fuentes:", err);
  }
}

if (fuenteAddBtn) {
  fuenteAddBtn.addEventListener("click", async () => {
    if (!fuenteNueva.value.trim()) return;
    const res = await fetch("/api/finance/fuentes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: fuenteNueva.value.trim(), keywords: [] }),
    });
    if (res.ok) {
      fuenteNueva.value = "";
      await cargarFuentes();
      fetchMovimientos();
    }
  });
}

cargarFuentes();

// Que dias NO trabaja dentro del periodo que se esta calculando, y de
// donde sale cada uno. Sin esto es facil creer que solo cuentan las
// fechas agregadas a mano y no darse cuenta de que un boton de la semana
// esta descontando dias de mas.
function pintarConteoLibres(m) {
  if (!diasLibresConteo || !m) return;
  const libres = m.diasLibresEnPeriodo || [];
  diasLibresConteo.innerHTML = "";

  const resumen = document.createElement("p");
  resumen.className = "font-semibold text-slate-700";
  if (!libres.length) {
    resumen.textContent =
      "De hoy al " + ddmm(m.hasta) + " trabajas los " + m.diasRestantes + " días. No hay ninguno marcado como libre.";
    diasLibresConteo.appendChild(resumen);
    return;
  }
  resumen.textContent =
    "De hoy al " + ddmm(m.hasta) + " descansas " + libres.length +
    (libres.length === 1 ? " día" : " días") + " y trabajas " + m.diasHabiles + ":";
  diasLibresConteo.appendChild(resumen);

  const lista = document.createElement("div");
  lista.className = "flex flex-wrap gap-1 mt-1";
  libres.forEach((d) => {
    const chip = document.createElement("span");
    const porBoton = d.motivo === "semanal";
    chip.className =
      "rounded-full px-2 py-0.5 border " +
      (porBoton ? "bg-amber-50 text-amber-700 border-amber-200" : "bg-white text-slate-600 border-slate-200");
    chip.textContent = ddmm(d.fecha);
    chip.title = porBoton ? "Sale del botón del día de la semana" : "Fecha que agregaste a mano";
    lista.appendChild(chip);
  });
  diasLibresConteo.appendChild(lista);

  if (libres.some((d) => d.motivo === "semanal")) {
    const nota = document.createElement("p");
    nota.className = "text-amber-700 mt-1";
    nota.textContent = "Los amarillos vienen de un botón de la semana, no de tus fechas.";
    diasLibresConteo.appendChild(nota);
  }
}

// La meta del dia en la pestaña Resumen: el numero que le dice cuanto
// tiene que hacer hoy, con una barra de cuanto lleva. Se alimenta de lo
// mismo que la pestaña Metas, para que los dos digan siempre igual.
const resumenMetaDia = document.getElementById("resumenMetaDia");
const resumenMetaBarra = document.getElementById("resumenMetaBarra");
const resumenMetaTexto = document.getElementById("resumenMetaTexto");
const resumenMetaAtrasados = document.getElementById("resumenMetaAtrasados");

function pintarMetaEnResumen(data) {
  if (!resumenMetaDia || !data) return;
  const m = data.automaticas;
  const ganadoHoy = (data.diaria && data.diaria.actual) || 0;
  if (!m) return;

  // Lo vencido sin pagar ya está sumado en la meta: se dice, para que se
  // entienda por qué subió y qué hacer si ya lo pagó.
  if (resumenMetaAtrasados) {
    const atrasados = (m.detalle && m.detalle.atrasados && m.detalle.atrasados.items) || [];
    resumenMetaAtrasados.classList.toggle("hidden", atrasados.length === 0 || m.cubierto);
    if (atrasados.length > 0) {
      const varios = atrasados.length > 1;
      resumenMetaAtrasados.textContent =
        "⚠️ Incluye " + formatSoles(m.detalle.atrasados.total) + " de pago" + (varios ? "s" : "") + " atrasado" +
        (varios ? "s" : "") + " (" + atrasados.map((p) => p.label).join(", ") + "). Si ya " + (varios ? "los" : "lo") +
        " pagaste, toca \"Ya pagué\" en Pendientes.";
    }
  }

  if (m.cubierto) {
    resumenMetaDia.textContent = "Listo";
    resumenMetaDia.className = "text-lg font-extrabold text-emerald-600 leading-none";
    resumenMetaBarra.style.width = "100%";
    resumenMetaBarra.className = "h-full bg-emerald-500 transition-all duration-500";
    resumenMetaTexto.textContent = "Ya cubriste todo lo que tienes que pagar este mes.";
    return;
  }

  // Hoy descansas: no hay meta que cumplir. Lo que falta ya está
  // repartido entre los días que sí vas a salir, así que pedirte hoy la
  // meta de un día de trabajo sería pedirte algo que no te propusiste.
  if (m.hoyEsLibre) {
    resumenMetaDia.textContent = "Descanso";
    resumenMetaDia.className = "text-lg font-extrabold text-sky-600 leading-none";
    resumenMetaBarra.style.width = "100%";
    resumenMetaBarra.className = "h-full bg-sky-400 transition-all duration-500";
    resumenMetaTexto.textContent =
      ganadoHoy > 0
        ? "Hoy no te toca trabajar, así que los " + formatSoles(ganadoHoy) +
          " que hiciste son extra: bajan lo que te falta para los días que sí sales."
        : "Hoy no te toca trabajar. Lo que falta está repartido entre tus " +
          m.diasHabiles + " días de trabajo, a " + formatSoles(m.diaria) + " cada uno.";
    return;
  }

  resumenMetaDia.textContent = formatSoles(m.diaria);
  resumenMetaDia.className = "text-lg font-extrabold text-brand-green leading-none";
  const pct = m.diaria > 0 ? Math.min(Math.max(ganadoHoy / m.diaria, 0), 1) : 0;
  // (m.diaria es la meta de hoy tal como era al empezar el día: lo que vas
  // ganando es avance y no la achica. Ver metasAutomaticas.js.)
  resumenMetaBarra.style.width = Math.round(pct * 100) + "%";
  resumenMetaBarra.className =
    "h-full transition-all duration-500 " + (pct >= 1 ? "bg-emerald-500" : "bg-brand-green");

  const falta = Math.max(m.diaria - ganadoHoy, 0);
  resumenMetaTexto.textContent =
    falta <= 0
      ? "Ya hiciste tu meta de hoy. Llevas " + formatSoles(ganadoHoy) + "."
      : "Llevas " + formatSoles(ganadoHoy) + ". Te faltan " + formatSoles(falta) + " para la meta de hoy.";
}

// ---------- Para cerrar el mes tranquilo ----------
// Lo mismo que dice el mensaje de las 7am, pero en vivo: tres caminos lado a
// lado (lo justo, tu mínimo y tu ritmo), lo atrasado, lo que vence hoy y
// cuánto puedes gastar en gustos. Todo viene calculado del servidor.
const cierreCard = document.getElementById("cierreCard");
const cierreTitulo = document.getElementById("cierreTitulo");
const cierreSub = document.getElementById("cierreSub");
const cierreTengo = document.getElementById("cierreTengo");
const cierreNecesito = document.getElementById("cierreNecesito");
const cierreFalta = document.getElementById("cierreFalta");
const cierreEscenarios = document.getElementById("cierreEscenarios");
const cierreAvisos = document.getElementById("cierreAvisos");
const cierreGustos = document.getElementById("cierreGustos");
const NOMBRE_MES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre"];

function filaEscenario(icono, titulo, porDia, resultado, claseResultado) {
  const fila = document.createElement("div");
  fila.className = "flex items-start justify-between gap-2 text-xs";
  const izq = document.createElement("div");
  izq.className = "min-w-0";
  const t = document.createElement("p");
  t.className = "font-semibold text-slate-700";
  t.textContent = icono + " " + titulo;
  izq.appendChild(t);
  if (porDia) {
    const sub = document.createElement("p");
    sub.className = "text-[11px] text-slate-400";
    sub.textContent = porDia;
    izq.appendChild(sub);
  }
  const der = document.createElement("p");
  der.className = "shrink-0 text-right font-bold " + claseResultado;
  der.textContent = resultado;
  fila.appendChild(izq);
  fila.appendChild(der);
  return fila;
}

function textoSobra(sobra) {
  return sobra >= 0 ? "te sobran " + formatSoles(sobra) : "te faltan " + formatSoles(Math.abs(sobra));
}

function pintarCierre(data) {
  if (!cierreCard || !data || !data.automaticas || !data.automaticas.escenarios) return;
  const m = data.automaticas;
  cierreCard.classList.remove("hidden");

  const mes = NOMBRE_MES[Number(m.hasta.slice(5, 7)) - 1] || "el mes";
  cierreTitulo.textContent = m.esFinDeMes
    ? "PARA CERRAR " + mes.toUpperCase() + " TRANQUILO"
    : "PARA LLEGAR TRANQUILO AL " + ddmm(m.hasta);
  cierreSub.textContent =
    m.diasHabiles + (m.diasHabiles === 1 ? " día" : " días") + " de trabajo de hoy al " + ddmm(m.hasta) +
    ". Cambia solo con cada ingreso o gasto.";
  cierreTengo.textContent = formatSoles(m.tengo);
  cierreNecesito.textContent = formatSoles(m.necesito);
  cierreFalta.textContent = formatSoles(m.falta);
  cierreFalta.className = m.falta > 0 ? "text-brand-red" : "text-emerald-600";

  const e = m.escenarios;
  cierreEscenarios.innerHTML = "";
  if (m.cubierto) {
    cierreEscenarios.appendChild(filaEscenario("✅", "Ya tienes todo cubierto", "", "listo", "text-emerald-600"));
  } else {
    cierreEscenarios.appendChild(
      filaEscenario("🎯", "Lo justo", formatSoles(e.justo.porDia) + " por día", "sin sobrar nada", "text-slate-500")
    );
  }
  if (e.minimo) {
    cierreEscenarios.appendChild(
      filaEscenario(
        "💪",
        "Tu mínimo",
        formatSoles(e.minimo.porDia) + " por día" + (e.minimo.alcanza ? "" : " · necesitas al menos " + formatSoles(e.justo.porDia)),
        textoSobra(e.minimo.sobra),
        e.minimo.alcanza ? "text-emerald-600" : "text-brand-red"
      )
    );
  } else {
    cierreEscenarios.appendChild(filaEscenario("💪", "Tu mínimo", "Ponlo en Plan → Tu mínimo por día", "—", "text-slate-300"));
  }
  if (e.ritmo) {
    cierreEscenarios.appendChild(
      filaEscenario(
        "📈",
        "A tu ritmo",
        formatSoles(e.ritmo.porDia) + " por día",
        textoSobra(e.ritmo.sobra),
        e.ritmo.alcanza ? "text-emerald-600" : "text-brand-red"
      )
    );
  }

  cierreAvisos.innerHTML = "";
  const aviso = (texto, clase) => {
    const p = document.createElement("p");
    p.className = "text-[11px] " + clase;
    p.textContent = texto;
    cierreAvisos.appendChild(p);
  };
  const atrasados = (m.detalle.atrasados && m.detalle.atrasados.items) || [];
  if (atrasados.length <= 3) {
    atrasados.forEach((p) =>
      aviso("⚠️ Atrasado: " + p.label + " " + formatSoles(p.monto) + (p.fecha ? " (venció " + ddmm(p.fecha) + ")" : ""), "text-amber-700")
    );
  } else {
    aviso(
      "⚠️ " + atrasados.length + " pagos atrasados por " + formatSoles(m.detalle.atrasados.total) + ": " +
        atrasados.slice(0, 3).map((p) => p.label).join(", ") + " y " + (atrasados.length - 3) + " más",
      "text-amber-700"
    );
  }
  ((m.detalle.vencenHoy && m.detalle.vencenHoy.items) || []).forEach((p) =>
    aviso("📌 Hoy vence: " + p.label + " " + formatSoles(p.monto), "text-slate-600")
  );

  cierreGustos.classList.toggle("hidden", !e.minimo);
  if (e.minimo) {
    if (m.gustosPorDia > 0) {
      cierreGustos.className = "text-xs font-semibold mt-2 text-emerald-700";
      cierreGustos.textContent =
        "💸 Si haces tu mínimo, puedes darte gustos de hasta " + formatSoles(m.gustosPorDia) + " por día sin afectar nada.";
    } else {
      cierreGustos.className = "text-xs font-semibold mt-2 text-amber-700";
      cierreGustos.textContent = "💸 Por ahora no hay margen para gustos: lo que hagas va a lo que tienes que pagar.";
    }
  }
}

// ---------- Guía: el manual de la app ----------
// Todo lo que la app sabe hacer, explicado como se usa y no como está
// programado. Vive acá y no en el HTML para poder buscarlo y para que
// agregar un tema sea agregar un objeto a esta lista.
const GUIA = [
  {
    icono: "💬",
    titulo: "Anotar desde WhatsApp",
    resumen: "La forma más rápida: escribes en el chat y listo.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "Escribes en el chat que elegiste en Ajustes. El bot lee ese chat y nada más. " +
          "Puedes mandar varias cosas en un mismo mensaje: una por línea.",
      },
      {
        tipo: "ejemplos",
        titulo: "Lo del día a día",
        items: [
          ["7 bum", "Ganaste S/7 en un reparto para Bumanguesa"],
          ["15.50 pollo", "Los decimales también valen"],
          ["menos 20 gasolina", "Gastaste S/20 en gasolina"],
          ["menos 38.5 grifo", "Igual, con decimales"],
        ],
      },
      {
        tipo: "ejemplos",
        titulo: "Cuadrar la caja",
        items: [
          ["1050 caja", "Contaste y tienes S/1,050. Ajusta el efectivo esperado a ese número"],
          ["menos 10 falto", "Faltaron S/10 al cuadrar. Resta de la caja y suma al total de faltantes"],
        ],
      },
      {
        tipo: "ejemplos",
        titulo: "Plata de otras personas",
        items: [
          ["menos 100 Juan debe", "Juan te debe S/100. No resta de tu caja"],
          ["100 Juan pago", "Juan te pagó. Baja su deuda, no suma a tu caja"],
          ["50 Ana guardo", "Ana te dejó S/50 para guardar. Va aparte, no es tuya"],
          ["menos 30 Ana guardo", "Gastó S/30 de lo suyo, o se lo devolviste"],
        ],
      },
      {
        tipo: "aviso",
        texto:
          "Para que funcione lo de guardar plata de alguien, esa persona tiene que estar dada de alta " +
          "en la pestaña Custodia. Si no, el bot no sabe de quién hablas.",
      },
      {
        tipo: "ejemplos",
        titulo: "Anotaciones que NO tocan la caja",
        items: [
          ["685 efectivo", "Queda como nota en la pestaña Cuentas"],
          ["Total 1463.67", "Igual, es parte de tu conteo"],
        ],
      },
      {
        tipo: "texto",
        texto:
          "Cualquier frase que mencione una de tus cuentas configuradas (yape, plin, efectivo, y las que " +
          "agregues) se guarda como anotación y no suma ni resta. Es para que puedas pegar tu conteo " +
          "completo sin que ensucie la caja.",
      },
      {
        tipo: "texto",
        texto:
          "Si mandas una FOTO con el texto del gasto de pie de foto, se registra el gasto y además queda " +
          "guardada la boleta. La ves después en Movimientos, en 'Ver boleta'.",
      },
    ],
  },
  {
    icono: "📊",
    titulo: "Qué significa cada número",
    resumen: "Para que el Resumen se entienda de un vistazo.",
    bloques: [
      {
        tipo: "definiciones",
        items: [
          ["Efectivo esperado", "Lo que deberías tener en la mano ahora. Es la caja inicial más lo que ganaste hoy menos lo que gastaste."],
          ["Caja inicial", "Con cuánto empezaste el día. Sale del cierre del día anterior."],
          ["Ganaste hoy / Gastaste hoy", "Solo del día en curso. El día corre de 7am a 7am, así que lo que anotes a la 1am cuenta para el día anterior."],
          ["Tu meta de hoy", "Cuánto necesitas hacer hoy para cubrir todo lo que tienes que pagar, incluso lo que ya se venció y no pagaste. Lo que ganas hoy cuenta como avance; si gastas algo de más, sube al toque."],
          ["Para cerrar el mes tranquilo", "Lo que tienes, lo que te toca cubrir hasta fin de mes y tres caminos: lo justo, tu mínimo y tu ritmo. Te dice cuánto te sobraría y cuánto puedes gastar en gustos. Es lo mismo que el mensaje de las 7am, pero cambia solo con cada ingreso o gasto."],
          ["Te deben", "Lo que otros te deben a ti. No es plata en mano, por eso va aparte."],
          ["Faltantes", "Todo lo que se ha perdido al cuadrar la caja, sumado."],
          ["Guardas de otros", "Plata que te dejaron a guardar. No es tuya y no entra a tu caja."],
        ],
      },
    ],
  },
  {
    icono: "🎯",
    titulo: "Metas y ahorro",
    resumen: "La app calcula sola cuánto tienes que hacer.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "No escribes tus metas: salen de lo que realmente tienes que pagar. La cuenta es: " +
          "lo que tienes que gastar de aquí a una fecha, menos lo que ya tienes. Eso repartido en los días que te quedan.",
      },
      {
        tipo: "definiciones",
        items: [
          ["Lo que tienes que gastar", "Pendientes por pagar + gastos programados + tu meta de ahorro."],
          ["Lo que ya tienes", "El efectivo esperado. Por eso la meta baja sola cada vez que anotas un ingreso."],
          ["Hasta cuándo", "Con los botones Fin de mes / Quincena / Otra fecha eliges el plazo. Todo se recalcula."],
          ["Días que descansas", "Marca los días que no sales. La meta se reparte solo entre los días que sí trabajas."],
          ["Plan de ahorro", "Cuánto quieres juntar y hasta qué día. Se suma a lo que tienes que generar."],
        ],
      },
      {
        tipo: "aviso",
        texto:
          "Lo que te deben NO se cuenta como plata tuya. Sale como aviso aparte: si lo cobras, tu meta baja.",
      },
    ],
  },
  {
    icono: "🔔",
    titulo: "Pendientes (pagos que se repiten)",
    resumen: "Luz, internet, cuotas: te avisa y registra el gasto.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "Das de alta un pago con su monto y cada cuándo toca: cada semana, un día fijo del mes, " +
          "fin de mes, o una sola vez. Cuando le toca, te aparece como pendiente.",
      },
      {
        tipo: "definiciones",
        items: [
          ["Ya pagué", "Marca el pendiente y además registra el gasto en tu caja."],
          ["Si ya lo escribiste en el grupo", "No lo duplica: lo detecta y solo marca el pendiente."],
          ["Montos que cambian", "Al marcar te pregunta cuánto pagaste. La luz y el agua no siempre son igual."],
          ["Deshacer un pago", "En \"Pagos que marcaste\", cada pago tiene su botón Deshacer, en cualquier momento. La cuota vuelve a quedar pendiente."],
          ["Dos pagos parecidos", "Si tienes dos juntas (una de S/ 100 y otra de S/ 50), \"menos 50 junta\" marca la de 50: gana la que coincide en monto. Si no se puede saber, el bot te pregunta de cuál es."],
          ["Pagos a medias", "Si pagas menos de la cuota (S/ 50 de S/ 100), te pregunta si fue un abono: la cuota sigue pendiente por lo que falta."],
          ["Préstamo terminado", "Si con un pago el préstamo queda en cero, el pendiente se termina solo. Si pagas mucho o escribes \"total\" o \"cancelado\", te pregunta si terminaste."],
          ["Deshacer desde WhatsApp", "Responde \"no\" citando el aviso \"✅ También marqué...\" y se desmarca. \"borra\" citando tu mensaje borra lo que anotó."],
        ],
      },
      {
        tipo: "texto",
        texto:
          "Los pendientes alimentan tus metas: son la mayor parte de 'lo que tienes que gastar'. " +
          "Salen ordenados del que vence más pronto al más lejano.",
      },
    ],
  },
  {
    icono: "🔁",
    titulo: "Gastos programados",
    resumen: "Los de todos los días: almuerzo, gasolina.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "Distintos de los pendientes. Un pendiente es un pago puntual que marcas cuando lo haces; " +
          "un gasto programado es algo que sabes que vas a gastar todos los días o todas las semanas, " +
          "y sirve para proyectar. No se registra solo: es una previsión.",
      },
      {
        tipo: "ejemplos",
        titulo: "Ejemplos",
        items: [
          ["Almuerzo, S/10 por día", "Proyecta S/10 por cada día que falte"],
          ["Gasolina, S/40 los lunes", "Proyecta S/40 por cada lunes que quede"],
        ],
      },
    ],
  },
];

GUIA.push(
  {
    icono: "🏷️",
    titulo: "Clasificar gastos y ganancias",
    resumen: "Categorías para lo que sale, fuentes para lo que entra.",
    bloques: [
      {
        tipo: "definiciones",
        items: [
          ["Categorías (gastos)", "Comida, servicios, cuotas. Se detectan por palabra y las corriges a mano en Movimientos."],
          ["Fuentes (ganancias)", "De qué tipo es esa plata: delivery, otro trabajo, una venta."],
          ["Locales", "Otra cosa: QUÉ restaurante te dio el pedido. Un movimiento tiene fuente y local a la vez."],
        ],
      },
      {
        tipo: "texto",
        texto:
          "A cada categoría o fuente le pones palabras clave y la app clasifica sola lo que escribas. " +
          "Busca palabra completa: si le pones 'taller', un gasto que diga 'tallerista' no cae ahí.",
      },
      {
        tipo: "texto",
        texto:
          "En Presupuesto le pones un límite mensual a cada categoría y te avisa cuando te estás pasando. " +
          "Los locales tienen su ranking: cuál te da más pedidos y cuánto te deja cada uno.",
      },
    ],
  },
  {
    icono: "🧾",
    titulo: "Cuentas de referencia (tu conteo)",
    resumen: "Para pegar tu cuadre sin ensuciar la caja.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "Son palabras que marcan una línea como anotación en vez de movimiento. Vienen yape, plin, " +
          "sip y efectivo, y agregas las que uses. Cualquier frase que contenga una de ellas se guarda " +
          "en la pestaña Cuentas y no toca tu caja.",
      },
      {
        tipo: "ejemplos",
        titulo: "Un conteo completo, tal cual lo pegas",
        items: [
          ["870 efectivo", "anotación"],
          ["237.09 - 5 yape", "anotación"],
          ["Total 1764.14", "anotación"],
        ],
      },
      {
        tipo: "aviso",
        texto:
          "Cuidado con palabras comunes. Si pones 'efectivo', un mensaje como '50 pedido efectivo' " +
          "también se va a anotaciones en vez de contarse como ganancia. Si eso te pasa, sácala de la lista.",
      },
    ],
  },
  {
    icono: "🤖",
    titulo: "Preguntarle al bot",
    resumen: "Le escribes por WhatsApp y te responde con tus números.",
    bloques: [
      {
        tipo: "ejemplos",
        titulo: "Algunas de las que entiende",
        items: [
          ["cuánto vendí hoy", "Las ganancias del día"],
          ["cuánto gasté hoy", "Los gastos del día"],
          ["cuánto hay en caja", "El efectivo esperado"],
          ["cuánto puedo gastar hoy", "Lo que te sobra sin descuidar tus pagos"],
          ["quién me debe", "La lista de deudas por cobrar"],
          ["cuánto debe Juan", "La deuda de una persona"],
          ["pagos de la semana", "Lo que vence pronto"],
          ["resumen del mes", "Cómo vas en el mes"],
          ["cuál fue mi gasto más fuerte", "El gasto más grande"],
        ],
      },
      {
        tipo: "texto",
        texto:
          "Las frases son editables en la pestaña Consultas: puedes cambiar cómo se pregunta y cómo te responde.",
      },
    ],
  },
  {
    icono: "⚙️",
    titulo: "Ajustes y respaldo",
    resumen: "Dónde escucha el bot, avisos y copia de seguridad.",
    bloques: [
      {
        tipo: "definiciones",
        items: [
          ["Dónde anotas", "El chat que el bot va a leer. Si trabajas solo, lo más cómodo es usar tus propios mensajes."],
          ["Notificaciones", "Te avisa en el celular si no llegaste a la meta o si tienes pagos pendientes."],
          ["Descargar respaldo", "Una copia de todo tu historial. Guárdala cada tanto en tu celular o Drive."],
          ["Restaurar", "Reemplaza TODO por lo del archivo. Primero te muestra qué trae para que confirmes."],
        ],
      },
      {
        tipo: "aviso",
        texto:
          "El respaldo no incluye la sesión de WhatsApp a propósito: son tus credenciales. Si restauras, " +
          "vuelves a escanear el QR y listo.",
      },
    ],
  },
  {
    icono: "🩺",
    titulo: "Si algo no cuadra",
    resumen: "Los problemas más comunes y cómo resolverlos.",
    bloques: [
      {
        tipo: "definiciones",
        items: [
          [
            "Escribí algo y no aparece en Movimientos",
            "Fíjate primero en la pestaña Cuentas: si la frase tenía una palabra configurada (efectivo, yape, total…), se guardó como anotación. Si tampoco está ahí, revisa que el bot diga Conectado.",
          ],
          [
            "Busqué un monto y no lo encuentro",
            "El buscador de Movimientos busca por descripción y por monto. Revisa también que los filtros de fecha estén vacíos.",
          ],
          [
            "Marqué un pendiente y no registró el gasto",
            "Quiere decir que encontró un gasto parecido dentro del mismo ciclo y no lo duplicó. Búscalo en Movimientos; si de verdad no está, desmarca el pendiente y vuelve a marcarlo.",
          ],
          [
            "La app dice que tengo más de lo que tengo",
            "Haz un conteo: escribe el monto real seguido de la palabra caja (ejemplo: 1050 caja). Ajusta el esperado sin borrar lo que ganaste ese día.",
          ],
          [
            "Un movimiento entró mal",
            "En Movimientos, el lápiz corrige el monto y la descripción; el bote de basura lo elimina. Los totales del día se ajustan solos.",
          ],
        ],
      },
    ],
  },
  {
    icono: "💡",
    titulo: "Cosas que quizá no sabías",
    resumen: "Funciones que están y se usan poco.",
    bloques: [
      {
        tipo: "definiciones",
        items: [
          ["Rendimiento de la gasolina", "En Gráficos: cuánto generas por cada sol de combustible, y si bajó respecto al mes pasado."],
          ["Ahorro entre dos fechas", "En Metas: eliges desde y hasta, y te dice cuánto te quedó neto en ese tramo."],
          ["Excel de todo", "En Resumen, abajo: descarga el historial completo día por día."],
          ["Precios de productos", "Un segundo chat donde anotas precios y después le preguntas cuánto cuesta algo."],
          ["Tareas", "Pendientes que no son plata (botar la basura) y te insisten hasta que los marcas."],
          ["Corregir un día entero", "En Movimientos, en el historial diario, el lápiz corrige las cifras de un día ya cerrado."],
          ["Días de descanso", "En Metas marcas los días que no sales. Esos días no tienen meta: lo que falta se reparte entre los que sí trabajas. Si igual sales un rato, eso es extra y no te baja el promedio."],
          ["Entrar a un rubro", "En el desglose, toca una línea de \"De dónde vino\" o \"En qué se fue\" y ves SOLO eso: el total, la comparación y la lista uno por uno. \"Ver todo otra vez\" te saca."],
        ],
      },
    ],
  }
);

// Dibuja la guía: un buscador arriba y las secciones plegadas. Se arma una
// sola vez, la primera vez que se abre la pestaña.
const guiaPanel = document.getElementById("financeTabGuia");
let guiaArmada = false;
const guiaIndice = []; // { seccion, texto } para poder filtrar al buscar

function guiaCrearBloque(b) {
  if (b.tipo === "texto") {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-500 leading-relaxed";
    p.textContent = b.texto;
    return p;
  }

  if (b.tipo === "aviso") {
    const d = document.createElement("div");
    d.className = "rounded-xl bg-amber-50 border border-amber-200 px-3 py-2";
    const p = document.createElement("p");
    p.className = "text-xs text-amber-800 leading-relaxed";
    p.textContent = b.texto;
    d.appendChild(p);
    return d;
  }

  if (b.tipo === "ejemplos") {
    const d = document.createElement("div");
    if (b.titulo) {
      const t = document.createElement("p");
      t.className = "text-[11px] font-bold text-slate-400 tracking-wide mb-1.5";
      t.textContent = b.titulo.toUpperCase();
      d.appendChild(t);
    }
    b.items.forEach(([escribe, hace]) => {
      const fila = document.createElement("div");
      fila.className = "flex flex-col gap-0.5 mb-2";
      const code = document.createElement("code");
      code.className =
        "self-start rounded-lg bg-slate-800 text-emerald-300 px-2 py-1 text-[11px] font-mono";
      code.textContent = escribe;
      const exp = document.createElement("span");
      exp.className = "text-[11px] text-slate-500 leading-snug";
      exp.textContent = hace;
      fila.appendChild(code);
      fila.appendChild(exp);
      d.appendChild(fila);
    });
    return d;
  }

  if (b.tipo === "definiciones") {
    const d = document.createElement("div");
    d.className = "space-y-2";
    b.items.forEach(([termino, texto]) => {
      const fila = document.createElement("div");
      const t = document.createElement("p");
      t.className = "text-xs font-bold text-slate-700";
      t.textContent = termino;
      const x = document.createElement("p");
      x.className = "text-[11px] text-slate-500 leading-relaxed mt-0.5";
      x.textContent = texto;
      fila.appendChild(t);
      fila.appendChild(x);
      d.appendChild(fila);
    });
    return d;
  }

  return document.createElement("div");
}

function guiaTextoDe(seccion) {
  const partes = [seccion.titulo, seccion.resumen];
  (seccion.bloques || []).forEach((b) => {
    if (b.texto) partes.push(b.texto);
    if (b.titulo) partes.push(b.titulo);
    (b.items || []).forEach((par) => partes.push(par[0], par[1]));
  });
  return partes.join(" ").toLowerCase();
}

function renderGuia() {
  if (!guiaPanel || guiaArmada) return;
  guiaArmada = true;
  guiaPanel.innerHTML = "";

  const intro = document.createElement("section");
  intro.className = "card bg-white border border-slate-100 py-3";
  const introTitulo = document.createElement("p");
  introTitulo.className = "text-sm font-bold text-slate-800";
  introTitulo.textContent = "Cómo funciona tu app";
  const introTexto = document.createElement("p");
  introTexto.className = "text-xs text-slate-500 mt-1 leading-relaxed";
  introTexto.textContent =
    "Todo lo que puede hacer, explicado con ejemplos. Busca abajo o toca un tema para abrirlo.";
  const buscador = document.createElement("input");
  buscador.type = "text";
  buscador.placeholder = "Buscar: gasolina, deuda, meta, respaldo…";
  buscador.className =
    "w-full mt-2 bg-white rounded-xl px-3 py-2 text-sm border border-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-green/40";
  intro.appendChild(introTitulo);
  intro.appendChild(introTexto);
  intro.appendChild(buscador);
  guiaPanel.appendChild(intro);

  const vacio = document.createElement("p");
  vacio.className = "hidden text-xs text-slate-400 text-center py-6";
  vacio.textContent = "No encontré nada con eso. Prueba con otra palabra.";
  guiaPanel.appendChild(vacio);

  GUIA.forEach((seccion) => {
    const card = document.createElement("section");
    card.className = "card bg-white border border-slate-100 py-3";

    const cabecera = document.createElement("button");
    cabecera.className = "w-full flex items-center gap-3 text-left active:scale-[0.99] transition-all";
    const icono = document.createElement("span");
    icono.className = "text-xl shrink-0";
    icono.textContent = seccion.icono;
    const textos = document.createElement("div");
    textos.className = "min-w-0 flex-1";
    const t = document.createElement("p");
    t.className = "text-sm font-bold text-slate-800";
    t.textContent = seccion.titulo;
    const r = document.createElement("p");
    r.className = "text-[11px] text-slate-400 mt-0.5";
    r.textContent = seccion.resumen;
    textos.appendChild(t);
    textos.appendChild(r);
    const flecha = document.createElement("i");
    flecha.className = "fa-solid fa-chevron-down text-slate-300 text-xs shrink-0 transition-transform";
    cabecera.appendChild(icono);
    cabecera.appendChild(textos);
    cabecera.appendChild(flecha);

    const cuerpo = document.createElement("div");
    cuerpo.className = "hidden mt-3 pt-3 border-t border-slate-100 space-y-3";
    (seccion.bloques || []).forEach((b) => cuerpo.appendChild(guiaCrearBloque(b)));

    cabecera.addEventListener("click", () => {
      const abierto = !cuerpo.classList.toggle("hidden");
      flecha.style.transform = abierto ? "rotate(180deg)" : "";
    });

    card.appendChild(cabecera);
    card.appendChild(cuerpo);
    guiaPanel.appendChild(card);
    guiaIndice.push({ card, cuerpo, flecha, texto: guiaTextoDe(seccion) });
  });

  buscador.addEventListener("input", () => {
    const q = buscador.value.trim().toLowerCase();
    let visibles = 0;
    guiaIndice.forEach(({ card, cuerpo, flecha, texto }) => {
      const calza = !q || texto.includes(q);
      card.classList.toggle("hidden", !calza);
      if (calza) visibles++;
      // Buscando, se abren solas para que se vea el contenido que calzó.
      if (q && calza) {
        cuerpo.classList.remove("hidden");
        flecha.style.transform = "rotate(180deg)";
      } else if (!q) {
        cuerpo.classList.add("hidden");
        flecha.style.transform = "";
      }
    });
    vacio.classList.toggle("hidden", visibles > 0);
  });
}

// ---------- Qué día de la semana rinde más ----------
// Promedio de ganancias por día de la semana, de todo el historial cerrado.
// Un promedio y no un total, para que no gane un día solo por haber
// aparecido más veces en el calendario.
let chartDiaSemanaInstance = null;
const NOMBRES_DIA_SEMANA = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

function renderChartDiaSemana(cierres, hoy) {
  const canvas = document.getElementById("chartDiaSemana");
  const empty = document.getElementById("chartDiaSemanaEmpty");
  if (!canvas) return;

  const acumulado = NOMBRES_DIA_SEMANA.map(() => ({ total: 0, dias: 0 }));
  const sumar = (fecha, ganancias) => {
    if (!fecha) return;
    const [y, m, d] = fecha.split("-").map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    acumulado[dow].total += ganancias || 0;
    acumulado[dow].dias += 1;
  };
  (cierres || []).forEach((c) => sumar(c.fecha, c.ganancias));
  if (hoy && hoy.fecha) sumar(hoy.fecha, hoy.ganancias);

  const conDatos = acumulado.some((a) => a.dias > 0);
  if (!conDatos) {
    canvas.classList.add("hidden");
    if (empty) empty.classList.remove("hidden");
    return;
  }
  canvas.classList.remove("hidden");
  if (empty) empty.classList.add("hidden");

  // Se arranca en lunes, que es como uno piensa la semana.
  const orden = [1, 2, 3, 4, 5, 6, 0];
  const promedios = orden.map((i) => (acumulado[i].dias ? acumulado[i].total / acumulado[i].dias : 0));
  const mejor = Math.max(...promedios);

  if (chartDiaSemanaInstance) chartDiaSemanaInstance.destroy();
  chartDiaSemanaInstance = new Chart(canvas, {
    type: "bar",
    data: {
      labels: orden.map((i) => NOMBRES_DIA_SEMANA[i].slice(0, 3)),
      datasets: [
        {
          label: "Promedio del día",
          data: promedios.map((p) => Math.round(p * 100) / 100),
          // El mejor día resaltado: es la respuesta que uno viene a buscar.
          backgroundColor: promedios.map((p) => (p === mejor && mejor > 0 ? "#15803D" : "#86EFAC")),
          borderRadius: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: { y: { beginAtZero: true } },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const i = orden[ctx.dataIndex];
              return formatSoles(ctx.parsed.y) + " en promedio (" + acumulado[i].dias + " días)";
            },
          },
        },
      },
    },
  });
}

// ---------- Locales que más te dejan ----------
let chartLocalesInstance = null;
let mesGraficoLocales = "";

function renderChartLocales(ranking) {
  const canvas = document.getElementById("chartLocales");
  const empty = document.getElementById("chartLocalesEmpty");
  if (!canvas) return;

  const conPedidos = (ranking || []).filter((l) => l.pedidos > 0).sort((a, b) => b.total - a.total).slice(0, 8);
  if (!conPedidos.length) {
    canvas.classList.add("hidden");
    if (empty) empty.classList.remove("hidden");
    return;
  }
  canvas.classList.remove("hidden");
  if (empty) empty.classList.add("hidden");

  if (chartLocalesInstance) chartLocalesInstance.destroy();
  chartLocalesInstance = new Chart(canvas, {
    type: "bar",
    data: {
      labels: conPedidos.map((l) => l.nombre),
      datasets: [
        {
          label: "Ganancia",
          data: conPedidos.map((l) => Math.round(l.total * 100) / 100),
          backgroundColor: "#22C55E",
          borderRadius: 6,
        },
      ],
    },
    options: {
      indexAxis: "y", // barras horizontales: los nombres de local no entran arriba
      responsive: true,
      maintainAspectRatio: false,
      scales: { x: { beginAtZero: true } },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              const l = conPedidos[ctx.dataIndex];
              return formatSoles(l.total) + " en " + l.pedidos + " reparto" + (l.pedidos === 1 ? "" : "s");
            },
          },
        },
      },
      onClick: (evt, elementos) => {
        if (!elementos.length) return;
        const local = conPedidos[elementos[0].index];
        if (!local) return;
        abrirDesglose({
          tipo: "ganancia",
          titulo: local.nombre,
          periodo: "mes",
          filtroExtra: (m) => m.localEfectivo === local.id,
        });
      },
    },
  });
}

async function fetchChartLocales(mes) {
  try {
    const url = "/api/finance/locales" + (mes ? "?mes=" + encodeURIComponent(mes) : "");
    const d = await (await fetch(url)).json();
    renderChartLocales(d.ranking || []);
    poblarSelectorMesLocales(d.meses || [], mes);
  } catch (err) {
    console.error("No se pudo cargar el ranking de locales:", err);
  }
}

function poblarSelectorMesLocales(meses, seleccionado) {
  const sel = document.getElementById("chartLocalesMes");
  if (!sel || sel.dataset.listo === "1") {
    if (sel) sel.value = seleccionado || "";
    return;
  }
  sel.innerHTML = "";
  const todos = document.createElement("option");
  todos.value = "";
  todos.textContent = "Todo el historial";
  sel.appendChild(todos);
  meses.forEach((m) => {
    const o = document.createElement("option");
    o.value = m;
    const [anio, mes] = m.split("-");
    o.textContent = MESES_CORTO[Number(mes) - 1] + " " + anio.slice(2);
    sel.appendChild(o);
  });
  sel.value = seleccionado || "";
  sel.dataset.listo = "1";
  sel.addEventListener("change", () => {
    mesGraficoLocales = sel.value;
    fetchChartLocales(mesGraficoLocales);
  });
}

// ---------- Navegacion por secciones ----------
// Antes eran 14 pestanas en una fila que se deslizaba: para llegar a
// "Guia" habia que arrastrar a ciegas y no se veia que habia fuera de
// pantalla. Ahora son 5 secciones fijas abajo, cada una con sus
// sub-pestanas, mas una pantalla "Todo" que es el indice buscable.
const SECCIONES = [
  { id: "inicio", icono: "fa-house", label: "Inicio",
    paneles: [["financeTabResumen", "Resumen"]] },
  { id: "registros", icono: "fa-receipt", label: "Registros",
    paneles: [
      ["financeTabMovimientos", "Movimientos"],
      ["financeTabCuentas", "Anotaciones"],
      ["financeTabFaltantes", "Faltantes"],
      ["financeTabDeudas", "Me deben"],
      ["financeTabPrestamos", "Lo que debo"],
      ["financeTabAna", "Custodia"],
    ] },
  { id: "analisis", icono: "fa-chart-simple", label: "Analisis",
    paneles: [
      ["financeTabGraficos", "Graficos"],
      ["financeTabCalendario", "Calendario"],
      ["financeTabHormiga", "Gastos hormiga"],
      ["financeTabAhorrado", "Lo que te ahorraste"],
      ["financeTabLocales", "Locales"],
      ["financeTabPresupuesto", "Presupuesto"],
    ] },
  { id: "plan", icono: "fa-bullseye", label: "Plan",
    paneles: [["financeTabMetas", "Metas y ahorro"]] },
  { id: "mas", icono: "fa-grip", label: "Mas",
    paneles: [
      ["financeTabTodo", "Todo"],
      ["financeTabPrecios", "Precios"],
      ["financeTabConsultas", "Consultas"],
      ["financeTabAjustes", "Ajustes"],
      ["financeTabBitacora", "Historial de cambios"],
      ["financeTabGuia", "Guia"],
    ] },
];

const bottomNav = document.getElementById("bottomNav");
const subTabs = document.getElementById("subTabs");
let seccionActual = "inicio";
let pendientesPorPagar = 0;

function seccionDe(panelId) {
  return SECCIONES.find((s) => s.paneles.some(([id]) => id === panelId));
}

// Ir a un panel desde cualquier lado: acomoda la seccion y las
// sub-pestanas para que la barra de abajo siempre refleje donde estas.
function irAPanel(panelId) {
  const seccion = seccionDe(panelId);
  if (!seccion) return;
  seccionActual = seccion.id;
  pintarBottomNav();
  pintarSubTabs(seccion, panelId);
  showFinanceTab(panelId);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function pintarBottomNav() {
  if (!bottomNav) return;
  bottomNav.innerHTML = "";
  SECCIONES.forEach((s) => {
    const b = document.createElement("button");
    const activa = s.id === seccionActual;
    b.className =
      "flex-1 flex flex-col items-center gap-0.5 py-2.5 active:scale-90 transition-all " +
      (activa ? "text-brand-green" : "text-slate-400");
    const i = document.createElement("i");
    i.className = "fa-solid " + s.icono + " text-[17px]";
    const t = document.createElement("span");
    t.className = "text-[10px] font-semibold leading-none";
    t.textContent = s.label;
    // Un punto en Plan cuando hay pagos venciendo: para verlo sin entrar.
    if (s.id === "plan" && pendientesPorPagar > 0) {
      const punto = document.createElement("span");
      punto.className = "absolute top-1.5 ml-7 w-2 h-2 rounded-full bg-brand-red";
      b.classList.add("relative");
      b.appendChild(punto);
    }
    b.appendChild(i);
    b.appendChild(t);
    b.addEventListener("click", () => irAPanel(s.paneles[0][0]));
    bottomNav.appendChild(b);
  });
}

function pintarSubTabs(seccion, panelActivo) {
  if (!subTabs) return;
  subTabs.innerHTML = "";
  // Con un solo panel no hace falta una fila de una sola pestana.
  if (seccion.paneles.length < 2) {
    subTabs.classList.add("hidden");
    return;
  }
  subTabs.classList.remove("hidden");
  seccion.paneles.forEach((par) => {
    const id = par[0];
    const nombre = par[1];
    const b = document.createElement("button");
    const activo = id === panelActivo;
    b.className =
      "shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all active:scale-95 " +
      (activo ? "bg-brand-green text-white" : "text-slate-500");
    b.textContent = nombre;
    b.addEventListener("click", () => irAPanel(id));
    subTabs.appendChild(b);
  });
}
GUIA.push(
  {
    icono: "📅",
    titulo: "El calendario del mes",
    resumen: "El mes entero de un vistazo, no como lista.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "Está en Análisis → Calendario. Cada día que ya pasó muestra en verde lo que ganaste " +
          "y en rojo lo que gastaste. Los días que vienen muestran en naranja lo que te toca pagar. " +
          "El punto naranja marca los días con un pago con nombre (Junta, Natura, Luz).",
      },
      {
        tipo: "lista",
        titulo: "Qué puedes hacer",
        items: [
          "Tocar un día que ya pasó te lleva a Movimientos filtrado por ese día, y ahí lo corriges.",
          "Tocar un día que viene te dice qué se paga ese día.",
          "Las flechas de arriba te mueven de mes: sirve para comparar cómo te fue antes.",
          "En Pendientes, al elegir \"Cada mes (día fijo)\" tocas el día en una cuadrícula y te dice en qué fecha cae el próximo.",
          "Abajo está el resumen del mes: cuánto ganaste, cuántos días trabajaste y tu mejor día.",
        ],
      },
    ],
  },
  {
    icono: "💳",
    titulo: "Dónde está tu plata",
    resumen: "Separar lo que está en el bolsillo de lo que está en Yape o el banco.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "La app siempre dio por hecho que todo era efectivo, así que el efectivo esperado contaba " +
          "plata que no tenías en la mano. El total no cambia — esa plata es tuya y sirve igual para " +
          "pagar — pero ahora ves cuánto está en cada lado.",
      },
      {
        tipo: "ejemplos",
        titulo: "Cómo se anota",
        items: [
          ["80 bum yape", "La palabra yape hace que esa ganancia quede en Yape, no en efectivo"],
          ["menos 30 recarga plin", "Lo mismo del lado de los gastos"],
        ],
      },
      {
        tipo: "lista",
        titulo: "Para tenerlo en cuenta",
        items: [
          "Los lugares y sus palabras se editan en Ajustes → Dónde está tu plata.",
          "El efectivo es el lugar por defecto: todo lo que no nombre otro lugar cae ahí.",
          "Puedes cambiar el lugar de un movimiento ya anotado desde el lápiz, abajo del todo.",
          "Si una palabra está en Anotaciones (cuentas configuradas), eso manda: esa frase queda como nota y no cuenta.",
        ],
      },
    ],
  },
  {
    icono: "🐜",
    titulo: "Gastos hormiga",
    resumen: "Lo chiquito que se repite y suma más de lo que parece.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "Está en Análisis → Gastos hormiga. Junta los gastos chicos por lo que son (almuerzo, " +
          "gasolina, pasaje) y los muestra sumados. Treinta almuerzos de S/6 se ven como S/180, " +
          "que es lo que de verdad son.",
      },
      {
        tipo: "lista",
        titulo: "Cómo se usa",
        items: [
          "Eliges desde qué fecha hasta qué fecha quieres mirar.",
          "\"Cuenta como chico hasta\" decide qué es un gasto chico: por defecto S/25.",
          "Solo aparece lo que se repitió 4 veces o más; algo suelto no es un gasto hormiga.",
          "\"Ver estos gastos\" te lleva a Movimientos con esos gastos filtrados.",
        ],
      },
    ],
  },
  {
    icono: "🕘",
    titulo: "Historial de cambios",
    resumen: "Para cuando algo no cuadra y quieres saber por qué.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "Está en Más → Historial de cambios. Cada vez que algo cambia queda una línea: qué fue, " +
          "a qué hora, y de dónde vino (del panel, por WhatsApp, o algo que la app hizo sola). " +
          "Si corregiste un movimiento, dice exactamente qué cambió: \"monto: 50 → 80\".",
      },
      {
        tipo: "lista",
        titulo: "Para tenerlo en cuenta",
        items: [
          "No se puede editar ni borrar. Si se pudiera, dejaría de servir para lo único que sirve.",
          "También anota los cierres de día y los conteos de caja, con cuánto sobraba o faltaba.",
          "El selector de arriba filtra por tipo: solo deudas, solo custodia, solo conteos.",
        ],
      },
    ],
  },
  {
    icono: "📶",
    titulo: "Anotar sin señal",
    resumen: "Si no hay internet, lo que anotes no se pierde.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "Antes, si estabas en una zona sin señal, la pantalla abría pero lo que anotabas se perdía. " +
          "Ahora queda guardado en tu celular y sale solo apenas vuelve la señal. Mientras tanto ves " +
          "un aviso naranja abajo que dice cuántas cosas están esperando.",
      },
      {
        tipo: "lista",
        titulo: "Para tenerlo en cuenta",
        items: [
          "Vale para anotar cosas nuevas desde el panel.",
          "Corregir y borrar sí necesitan señal: hacerlo a ciegas podría pisar algo que no viste.",
          "Si cierras la app no pasa nada: lo pendiente sigue guardado y se manda cuando la abras.",
        ],
      },
    ],
  },
);
GUIA.push(
  {
    icono: "🏦",
    titulo: "Lo que debo (créditos y préstamos)",
    resumen: "La plata prestada entra a tu caja, pero hay que devolverla.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "Un crédito de Yape es plata de verdad y sirve para pagar, así que suma a tu caja como " +
          "cualquier ganancia. Pero no la generaste trabajando y hay que devolverla. Antes la app solo " +
          "entendía la primera mitad: sacar S/400 se leía como S/400 de sobra, cuando en realidad era " +
          "una deuda nueva.",
      },
      {
        tipo: "ejemplos",
        titulo: "Cómo se anota",
        items: [
          ["400 yape credito", "Entran S/400 a tu caja Y queda anotado que le debes S/400 a Yape"],
          ["200 prestamo tio", "Lo mismo, pero la deuda queda a nombre de tu tío"],
        ],
      },
      {
        tipo: "lista",
        titulo: "Lo primero que tienes que hacer después",
        items: [
          "El bot no sabe cuánto te cobran de interés: anota lo que recibiste.",
          "Entra a Registros → Lo que debo, toca Editar y pon el total que vas a devolver.",
          "Si pediste S/400 y devuelves S/440, ese es el número que va ahí.",
        ],
      },
      {
        tipo: "lista",
        titulo: "Y esto es lo importante: no se cuenta dos veces",
        items: [
          "Si ya tienes el pago anotado en Pendientes, átalo desde Editar → \"¿Con qué pendiente lo pagas?\".",
          "Desde ahí manda el pendiente: es el que cuenta en tus metas, igual que antes.",
          "Cada vez que tocas \"Ya pagué\", el saldo del préstamo baja solo por ese monto.",
          "Si NO lo atas a ningún pendiente, entonces sí cuenta por su cuenta en tus metas.",
          "Sin pendiente puedes ponerle una cuota y un día del mes, y proyecta solo lo que cae en el periodo.",
        ],
      },
      {
        tipo: "lista",
        titulo: "Lo demás que hay ahí",
        items: [
          "Arriba, cuánto debes en total y cuánto te costaron los intereses este año.",
          "Un aviso si buena parte de lo que entró este mes fue prestado: ahí el mes no se sostuvo con el trabajo.",
          "\"¿Me conviene sacarlo?\": antes de pedirlo te dice cómo quedarías con y sin el crédito.",
          "Las palabras que lo disparan se cambian ahí mismo, al final de la pantalla.",
        ],
      },
    ],
  },
  {
    icono: "⚖️",
    titulo: "Tu plata de verdad",
    resumen: "De lo que tienes en la mano, cuánto es tuyo.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "El número verde grande es lo que deberías tener en la mano, y no cambia. Debajo se reparte: " +
          "cuánto le estás guardando a otras personas, cuánto es prestado y hay que devolver, y lo que " +
          "queda es tuyo de verdad. Si devolvieras todo lo ajeno hoy, eso es lo que te quedaría.",
      },
      {
        tipo: "lista",
        titulo: "Para tenerlo en cuenta",
        items: [
          "Solo aparece si le guardas plata a alguien o si debes algo. Si no, tu plata es tu plata.",
          "Puede salir en rojo: eso significa que debes más de lo que tienes.",
        ],
      },
    ],
  },
  {
    icono: "🤝",
    titulo: "Me deben vs. Lo que debo",
    resumen: "Son dos pantallas distintas y es fácil confundirlas.",
    bloques: [
      {
        tipo: "lista",
        titulo: "Cuál es cuál",
        items: [
          "Me deben: plata que TE deben a ti. Se anota con \"menos 20 Juan debe\" y no toca tu caja.",
          "Lo que debo: créditos y préstamos TUYOS. La plata entró a tu caja y hay que devolverla.",
          "Custodia: plata de otra persona que tú guardas. No es tuya ni se la debes: la tienes.",
        ],
      },
    ],
  },
);
GUIA.push(
  {
    icono: "🐷",
    titulo: "Lo que te ahorraste",
    resumen: "Lo que tenías planeado gastar y no gastaste.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "Está en Análisis → Lo que te ahorraste. Los días que no sales, el almuerzo y la gasolina " +
          "de ese día no ocurren. Esa plata no es una ganancia (así que no sale en ganancias) ni es " +
          "un gasto (así que tampoco sale en gastos): simplemente no se gastó, y no se veía en ningún " +
          "lado. Acá se mira día por día qué tenías planeado y qué gastaste de verdad.",
      },
      {
        tipo: "lista",
        titulo: "Qué ves ahí",
        items: [
          "El total del mes, y de cuánto planeado fue.",
          "Un calendario: mientras más azul el día, más te ahorraste ese día. Tócalo para ver de qué.",
          "De qué te ahorraste: cuántos días no gastaste cada cosa.",
          "Y abajo, el acumulado entre dos fechas cualesquiera.",
        ],
      },
      {
        tipo: "aviso",
        texto:
          "Solo cuenta hacia atrás. Un día que todavía no llegó no te ahorró nada, y contarlo sería " +
          "inventarse plata.",
      },
      {
        tipo: "lista",
        titulo: "Qué cuenta y qué no",
        items: [
          "Cuentan los gastos programados: los de todos los días y los de cada semana.",
          "NO cuentan los pagos de Pendientes: si no pagaste la luz no te la ahorraste, la debes.",
          "Si dos gastos programados comparten una palabra (Almuerzos y Almuerzos diarios), un gasto tuyo lo reconocen los dos y las cuentas salen mal. La app te avisa ahí mismo cuáles son.",
        ],
      },
    ],
  },
  {
    icono: "✏️",
    titulo: "Cambiar un pago pendiente",
    resumen: "Nombre, monto, cada cuánto, qué día y hasta cuándo.",
    bloques: [
      {
        tipo: "texto",
        texto:
          "En Pendientes, el lápiz de cada pago abre todo para cambiarlo. Antes había que borrarlo y " +
          "crearlo de nuevo, y se perdía su historial de pagos.",
      },
      {
        tipo: "lista",
        titulo: "Lo nuevo: hasta cuándo se paga",
        items: [
          "Una cuota se termina: Natura en 6 meses, una deuda hasta marzo.",
          "Le pones la fecha de término y, pasada esa fecha, deja de avisarte solo.",
          "Mientras tanto la lista te dice \"hasta 31/03\", y al terminar, \"Terminado el 31/03\".",
          "Vacío = se repite para siempre, como era antes.",
        ],
      },
      {
        tipo: "lista",
        titulo: "Para tenerlo en cuenta",
        items: [
          "Cambiar de \"cada semana\" a \"cada mes\" te va a pedir el día nuevo: son cosas distintas.",
          "Un pago terminado deja de contar en tus metas y en el calendario.",
        ],
      },
    ],
  },
);

// ---------- La pantalla "Todo": el indice de la app ----------
const DESTINOS = [
  { icono: "🔍", nombre: "Buscar en todo", que: "Un número o palabra en registros, cuentas, deudas y custodia", overlay: "openBuscarTodo" },
  { icono: "🏠", nombre: "Resumen", que: "Cuánto tienes hoy y tu meta del día", panel: "financeTabResumen" },
  { icono: "📒", nombre: "Movimientos", que: "Todo lo anotado: corregir, borrar, filtrar y buscar", panel: "financeTabMovimientos" },
  { icono: "🧾", nombre: "Anotaciones", que: "Tus conteos de yape, plin y efectivo", panel: "financeTabCuentas" },
  { icono: "⚠️", nombre: "Faltantes", que: "Lo que se perdió al cuadrar la caja", panel: "financeTabFaltantes" },
  { icono: "🤝", nombre: "Me deben", que: "Quién te debe a ti y cuánto te han pagado", panel: "financeTabDeudas" },
  { icono: "🏦", nombre: "Lo que debo", que: "Créditos y préstamos tuyos: cuánto falta devolver", panel: "financeTabPrestamos" },
  { icono: "🛡️", nombre: "Custodia", que: "Plata de otras personas que guardas", panel: "financeTabAna" },
  { icono: "📊", nombre: "Gráficos", que: "Qué día rinde más, gasolina, categorías y meses", panel: "financeTabGraficos" },
  { icono: "📅", nombre: "Calendario", que: "El mes entero: qué hiciste cada día y qué te toca pagar", panel: "financeTabCalendario" },
  { icono: "🐜", nombre: "Gastos hormiga", que: "Lo chiquito que se repite y no se nota", panel: "financeTabHormiga" },
  { icono: "🐷", nombre: "Lo que te ahorraste", que: "Lo planeado que no gastaste, día por día", panel: "financeTabAhorrado" },
  { icono: "🕘", nombre: "Historial de cambios", que: "Qué se tocó, cuándo y de dónde vino", panel: "financeTabBitacora" },
  { icono: "🏪", nombre: "Locales", que: "Qué restaurante te deja más", panel: "financeTabLocales" },
  { icono: "💸", nombre: "Presupuesto", que: "Límites por categoría y gastos programados", panel: "financeTabPresupuesto" },
  { icono: "🎯", nombre: "Metas y ahorro", que: "Cuánto necesitas por día y tu plan de ahorro", panel: "financeTabMetas" },
  { icono: "🏷️", nombre: "Precios", que: "Cuánto cuesta cada producto y dónde", panel: "financeTabPrecios" },
  { icono: "💬", nombre: "Consultas", que: "Las frases que le puedes preguntar al bot", panel: "financeTabConsultas" },
  { icono: "⚙️", nombre: "Ajustes", que: "Chat que escucha, notificaciones y respaldo", panel: "financeTabAjustes" },
  { icono: "📖", nombre: "Guía", que: "El manual: qué hace la app y cómo se usa", panel: "financeTabGuia" },
  { icono: "🔔", nombre: "Pendientes", que: "Pagos que se repiten y tareas por hacer", overlay: "openReminders" },
  { icono: "💳", nombre: "Mis cuentas", que: "Saldos de Yape, bancos y tarjetas, solos con los avisos del celular", overlay: "openBancos" },
  { icono: "👥", nombre: "Mi cuenta", que: "Usuarios, nombre e ícono de la app", overlay: "openCuentas" },
];

const todoPanel = document.getElementById("financeTabTodo");
let todoArmado = false;
let favoritasCont = null;

// ---------- Las que más usas ----------
// Con 20 secciones, las que se usan seguido quedaban perdidas en la lista.
// Se cuenta cuántas veces se abre cada una en este celular y arriba de
// "Todo" salen las 4 más usadas. El Resumen no cuenta: ya está en la barra.
const USO_SECCIONES_KEY = "mora-uso-secciones";
const NO_CUENTAN_USO = new Set(["financeTabTodo", "financeTabResumen"]);

function leerUsoSecciones() {
  try {
    return JSON.parse(localStorage.getItem(USO_SECCIONES_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function contarUsoSeccion(clave) {
  try {
    // Dentro del try: al arrancar la app se abre un panel antes de que esta
    // parte del archivo termine de cargar.
    if (!clave || NO_CUENTAN_USO.has(clave)) return;
    const uso = leerUsoSecciones();
    uso[clave] = (uso[clave] || 0) + 1;
    localStorage.setItem(USO_SECCIONES_KEY, JSON.stringify(uso));
  } catch {
    // sin almacenamiento (modo privado): no hay favoritas, y nada se rompe
  }
}

function seccionesFavoritas() {
  const uso = leerUsoSecciones();
  const clave = (d) => d.panel || d.overlay;
  return DESTINOS.filter((d) => !NO_CUENTAN_USO.has(clave(d)) && (uso[clave(d)] || 0) >= 2)
    .sort((a, b) => (uso[clave(b)] || 0) - (uso[clave(a)] || 0))
    .slice(0, 4);
}

function abrirDestino(d) {
  if (d.panel) {
    irAPanel(d.panel);
    return;
  }
  const disparador = document.getElementById(d.overlay);
  if (disparador) disparador.click();
}

function pintarFavoritas() {
  if (!favoritasCont) return;
  const lista = seccionesFavoritas();
  favoritasCont.innerHTML = "";
  favoritasCont.classList.toggle("hidden", lista.length === 0);
  if (!lista.length) return;
  const t = document.createElement("p");
  t.className = "text-xs font-bold text-slate-500 px-1";
  t.textContent = "⭐ Las que más usas";
  favoritasCont.appendChild(t);
  const grilla = document.createElement("div");
  grilla.className = "grid grid-cols-2 gap-2 mt-1.5";
  lista.forEach((d) => {
    const b = document.createElement("button");
    b.className =
      "flex items-center gap-2 text-left rounded-2xl bg-white border border-slate-100 px-3 py-2.5 active:scale-[0.98] transition-all min-w-0";
    const ic = document.createElement("span");
    ic.className = "text-lg shrink-0";
    ic.textContent = d.icono;
    const n = document.createElement("span");
    n.className = "text-sm font-bold text-slate-800 truncate";
    n.textContent = d.nombre;
    b.appendChild(ic);
    b.appendChild(n);
    b.addEventListener("click", () => abrirDestino(d));
    grilla.appendChild(b);
  });
  favoritasCont.appendChild(grilla);
}

// Las ventanas que se abren con un botón (Pendientes, Mi cuenta) también cuentan.
DESTINOS.filter((d) => d.overlay).forEach((d) => {
  const boton = document.getElementById(d.overlay);
  if (boton) boton.addEventListener("click", () => contarUsoSeccion(d.overlay));
});

function renderTodo() {
  if (!todoPanel) return;
  if (!todoArmado) armarTodo();
  pintarFavoritas();
}

function armarTodo() {
  todoArmado = true;
  todoPanel.innerHTML = "";

  const cab = document.createElement("section");
  cab.className = "card bg-white border border-slate-100 py-3";
  const t = document.createElement("p");
  t.className = "text-sm font-bold text-slate-800";
  t.textContent = "Todo lo que hay";
  const st = document.createElement("p");
  st.className = "text-xs text-slate-500 mt-1";
  st.textContent = "Busca lo que necesites o tócalo en la lista.";
  const buscador = document.createElement("input");
  buscador.type = "text";
  buscador.placeholder = "Buscar: deuda, gasolina, respaldo, meta...";
  buscador.className =
    "w-full mt-2 bg-white rounded-xl px-3 py-2 text-sm border border-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-green/40";
  cab.appendChild(t);
  cab.appendChild(st);
  cab.appendChild(buscador);
  todoPanel.appendChild(cab);

  favoritasCont = document.createElement("section");
  favoritasCont.className = "hidden";
  todoPanel.appendChild(favoritasCont);

  const lista = document.createElement("div");
  lista.className = "space-y-2";
  todoPanel.appendChild(lista);

  const vacio = document.createElement("p");
  vacio.className = "hidden text-xs text-slate-400 text-center py-6";
  vacio.textContent = "No encontré nada con eso.";
  todoPanel.appendChild(vacio);

  const filas = DESTINOS.map((d) => {
    const b = document.createElement("button");
    b.className =
      "w-full flex items-center gap-3 text-left rounded-2xl bg-white border border-slate-100 px-3 py-2.5 active:scale-[0.98] transition-all";
    const ic = document.createElement("span");
    ic.className = "text-xl shrink-0";
    ic.textContent = d.icono;
    const caja = document.createElement("div");
    caja.className = "min-w-0 flex-1";
    const n = document.createElement("p");
    n.className = "text-sm font-bold text-slate-800";
    n.textContent = d.nombre;
    const q = document.createElement("p");
    q.className = "text-[11px] text-slate-400 leading-snug";
    q.textContent = d.que;
    caja.appendChild(n);
    caja.appendChild(q);
    const fl = document.createElement("i");
    fl.className = "fa-solid fa-chevron-right text-slate-300 text-xs shrink-0";
    b.appendChild(ic);
    b.appendChild(caja);
    b.appendChild(fl);
    b.addEventListener("click", () => abrirDestino(d));
    lista.appendChild(b);
    return { b, texto: (d.nombre + " " + d.que).toLowerCase() };
  });

  buscador.addEventListener("input", () => {
    const q = buscador.value.trim().toLowerCase();
    if (favoritasCont) favoritasCont.classList.toggle("hidden", Boolean(q) || seccionesFavoritas().length === 0);
    let n = 0;
    filas.forEach((f) => {
      const calza = !q || f.texto.includes(q);
      f.b.classList.toggle("hidden", !calza);
      if (calza) n++;
    });
    vacio.classList.toggle("hidden", n > 0);
  });
}

// Arranque: la app abre en Inicio con la barra ya pintada.

// ---------- Desglose: de donde sale cada cifra ----------
// Se abre tocando cualquier numero del Resumen. Muestra el total del
// periodo, como se reparte, la comparacion con el periodo anterior y
// todos los movimientos que lo componen. Todo se filtra en el navegador
// sobre los movimientos que ya se descargan, asi que cambiar de periodo
// es instantaneo y no pega otra vez al servidor.
const desgloseOverlay = document.getElementById("desgloseOverlay");
const desgloseTitulo = document.getElementById("desgloseTitulo");
const desglosePeriodos = document.getElementById("desglosePeriodos");
const desgloseRango = document.getElementById("desgloseRango");
const desgloseDesde = document.getElementById("desgloseDesde");
const desgloseHasta = document.getElementById("desgloseHasta");
const desgloseBuscar = document.getElementById("desgloseBuscar");
const desgloseCuerpo = document.getElementById("desgloseCuerpo");

let desgloseConfig = null;
// El rubro en el que entraste (vacío = estás viendo todo junto).
let desgloseGrupo = "";
let desgloseGrupoNombre = "";
let desglosePeriodo = "mes";
let desgloseDatos = null; // { movimientos, hoy }
// id -> nombre legible. Sin esto el desglose mostraba "comida_diaria" y
// "patrick_gastos", que son los identificadores internos.
const nombresDeGrupo = new Map();

const PERIODOS = [
  { id: "hoy", label: "Hoy" },
  { id: "semana", label: "Semana" },
  { id: "quincena", label: "Quincena" },
  { id: "mes", label: "Mes" },
  { id: "todo", label: "Todo" },
  { id: "rango", label: "Fechas" },
];

function sumarDias(label, n) {
  const partes = label.split("-").map(Number);
  const dt = new Date(Date.UTC(partes[0], partes[1] - 1, partes[2]));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

// Rango { desde, hasta } del periodo elegido.
function rangoDelPeriodo(periodo, hoy) {
  if (periodo === "hoy") return { desde: hoy, hasta: hoy };
  if (periodo === "semana") {
    const partes = hoy.split("-").map(Number);
    const dow = new Date(Date.UTC(partes[0], partes[1] - 1, partes[2])).getUTCDay();
    return { desde: sumarDias(hoy, -(dow === 0 ? 6 : dow - 1)), hasta: hoy };
  }
  if (periodo === "quincena") {
    const dia = Number(hoy.slice(8, 10));
    return { desde: hoy.slice(0, 8) + (dia <= 15 ? "01" : "16"), hasta: hoy };
  }
  if (periodo === "mes") return { desde: hoy.slice(0, 8) + "01", hasta: hoy };
  if (periodo === "rango") {
    return { desde: desgloseDesde.value || "0000-01-01", hasta: desgloseHasta.value || hoy };
  }
  return { desde: "0000-01-01", hasta: hoy };
}

function diasEntreLabels(a, b) {
  const ms = new Date(b + "T00:00:00Z") - new Date(a + "T00:00:00Z");
  return Math.round(ms / 86400000) + 1;
}

function filtrarMovimientos(rango) {
  return filtrarMovimientosBuscados(rango);
}

function filtrarMovimientosBase(rango) {
  return (desgloseDatos.movimientos || []).filter((m) => {
    if (m.tipo !== desgloseConfig.tipo) return false;
    // Si entraste a un rubro, todo lo de esta pantalla es de ese rubro:
    // el total de arriba, la comparación y la lista. Si no, no servía de
    // nada entrar: seguirías viendo las mismas cifras de todo junto.
    if (desgloseGrupo && claveDeGrupo(m) !== desgloseGrupo) return false;
    if (m.fecha < rango.desde || m.fecha > rango.hasta) return false;
    if (desgloseConfig.filtroExtra && !desgloseConfig.filtroExtra(m)) return false;
    return true;
  });
}

// Lo mismo, más lo que escribió en el buscador del desglose (el mismo
// buscador de Registros: "ana", "50" trae los parecidos, "40-60"…).
function filtrarMovimientosBuscados(rango) {
  const base = filtrarMovimientosBase(rango);
  const q = (desgloseBuscar.value || "").trim();
  if (!q || !window.Buscador) return base;
  const r = Buscador.buscar(base, q, { leer: leerRegistro });
  const encontrados = new Set(r.cercanos.map((x) => x.item));
  return base.filter((m) => encontrados.has(m));
}

// Los gastos se agrupan por categoria y las ganancias por fuente: es la
// clasificacion que ya trae cada movimiento resuelta desde el servidor.
// A qué rubro pertenece un movimiento: su categoría si es gasto, su
// fuente si es ganancia. Antes esto estaba escrito suelto adentro de
// agruparMovimientos; ahora lo usan también el filtro y el "entrar" a un
// grupo, y tienen que coincidir siempre.
function claveDeGrupo(m) {
  return desgloseConfig.tipo === "gasto" ? m.categoriaEfectiva || "otros" : m.fuenteEfectiva || "sin fuente";
}

function agruparMovimientos(movs) {
  const porGrupo = new Map();
  movs.forEach((m) => {
    const clave = claveDeGrupo(m);
    const actual = porGrupo.get(clave) || { monto: 0, cantidad: 0 };
    actual.monto += m.monto || 0;
    actual.cantidad += 1;
    porGrupo.set(clave, actual);
  });
  const total = movs.reduce((s, m) => s + (m.monto || 0), 0);
  return Array.from(porGrupo.entries())
    .map((par) => ({
      // La clave viaja junto al nombre: es con lo que se filtra al tocar.
      clave: par[0],
      nombre: nombresDeGrupo.get(par[0]) || par[0],
      monto: par[1].monto,
      cantidad: par[1].cantidad,
      pct: total > 0 ? Math.round((par[1].monto / total) * 100) : 0,
    }))
    .sort((a, b) => b.monto - a.monto);
}

const iconoLapiz = "<i class=\"fa-solid fa-pen text-slate-400 text-xs\"></i>";
const iconoBasura = "<i class=\"fa-solid fa-trash text-rose-400 text-xs\"></i>";

// Tras corregir, se vuelven a pedir los movimientos y se repinta todo:
// el desglose, el resumen y las metas, para que ninguno quede viejo.
async function recargarDesglose() {
  try {
    const mov = await (await fetch("/api/finance/movements")).json();
    desgloseDatos.movimientos = mov.movimientos || [];
    pintarDesglose();
    fetchCashboxToday();
    fetchGoalsAndProgress();
  } catch (err) {
    console.error("No se pudo recargar el desglose:", err);
  }
}

async function editarMovimientoDesdeDesglose(m) {
  await abrirHojaMovimiento(m, recargarDesglose);
}

const DIAS_LARGOS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES_LARGOS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "set", "oct", "nov", "dic"];

// "Hoy", "Ayer" o "lunes 8 set": leer una fecha cruda cuesta mas de lo
// que parece cuando la lista es larga.
function etiquetaFecha(fecha, hoy) {
  if (!fecha) return "";
  if (fecha === hoy) return "Hoy";
  const p = fecha.split("-").map(Number);
  const dt = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  const h = hoy.split("-").map(Number);
  const ayer = new Date(Date.UTC(h[0], h[1] - 1, h[2] - 1));
  if (dt.getTime() === ayer.getTime()) return "Ayer";
  return DIAS_LARGOS[dt.getUTCDay()] + " " + p[2] + " " + MESES_LARGOS[p[1] - 1];
}

function mensajeDesglose(texto) {
  desgloseCuerpo.innerHTML = "";
  const p = document.createElement("p");
  p.className = "text-xs text-slate-400 text-center py-8";
  p.textContent = texto;
  desgloseCuerpo.appendChild(p);
}

function barraDe(pct, esGasto) {
  const fondo = document.createElement("div");
  fondo.className = "w-full h-2 rounded-full bg-slate-100 overflow-hidden";
  const barra = document.createElement("div");
  barra.className = "h-full " + (esGasto ? "bg-rose-400" : "bg-brand-green");
  barra.style.width = pct + "%";
  fondo.appendChild(barra);
  return fondo;
}

function entrarAlGrupo(clave, nombre) {
  desgloseGrupo = clave;
  desgloseGrupoNombre = nombre;
  pintarDesglose();
  desgloseCuerpo.scrollTop = 0;
}

function salirDelGrupo() {
  desgloseGrupo = "";
  desgloseGrupoNombre = "";
  pintarDesglose();
  desgloseCuerpo.scrollTop = 0;
}

function pintarDesglose() {
  if (!desgloseDatos || !desgloseConfig) return;
  const hoy = desgloseDatos.hoy;
  const rango = rangoDelPeriodo(desglosePeriodo, hoy);
  const movs = filtrarMovimientos(rango);
  const total = movs.reduce((s, m) => s + (m.monto || 0), 0);
  const esGasto = desgloseConfig.tipo === "gasto";

  // Mismo largo de periodo corrido hacia atras, para poder comparar.
  const base = rango.desde === "0000-01-01" ? hoy : rango.desde;
  const largo = diasEntreLabels(base, rango.hasta);
  const rangoPrevio = { desde: sumarDias(base, -largo), hasta: sumarDias(base, -1) };
  const previos = desglosePeriodo === "todo" ? [] : filtrarMovimientos(rangoPrevio);
  const totalPrevio = previos.reduce((s, m) => s + (m.monto || 0), 0);

  desgloseCuerpo.innerHTML = "";

  if (desgloseGrupo) {
    const volver = document.createElement("button");
    volver.className =
      "w-full flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold bg-slate-100 text-slate-600 active:scale-95 transition-all";
    volver.innerHTML =
      '<i class="fa-solid fa-arrow-left"></i><span>Ver todo otra vez</span>' +
      '<span class="ml-auto text-slate-400">' + desgloseGrupoNombre + "</span>";
    volver.addEventListener("click", salirDelGrupo);
    desgloseCuerpo.appendChild(volver);
  }

  const cab = document.createElement("section");
  cab.className = "card border-0 py-4 text-white";
  cab.style.background = esGasto
    ? "linear-gradient(135deg, #F43F5E 0%, #BE123C 100%)"
    : "linear-gradient(135deg, #22C55E 0%, #15803D 100%)";
  const et = document.createElement("p");
  et.className = "text-[10px] font-bold tracking-[0.1em] text-white/75";
  et.textContent = desgloseGrupo
    ? desgloseGrupoNombre.toUpperCase() + " · " + (esGasto ? "GASTADO" : "GANADO")
    : esGasto
    ? "TOTAL GASTADO"
    : "TOTAL GANADO";
  const num = document.createElement("p");
  num.className = "text-[34px] font-extrabold leading-none mt-1 tracking-tight";
  num.textContent = formatSoles(total);
  const sub = document.createElement("p");
  sub.className = "text-xs text-white/80 mt-2";
  const desdeReal = movs.length ? movs.reduce((a, m) => (m.fecha < a ? m.fecha : a), movs[0].fecha) : rango.desde;
  sub.textContent =
    (desglosePeriodo === "todo" ? "Desde " + ddmm(desdeReal) : "Del " + ddmm(rango.desde) + " al " + ddmm(rango.hasta)) +
    " · " +
    movs.length +
    (esGasto ? " gastos" : " ingresos");
  cab.appendChild(et);
  cab.appendChild(num);
  cab.appendChild(sub);

  if (desglosePeriodo !== "todo" && totalPrevio > 0) {
    const pct = Math.round(((total - totalPrevio) / totalPrevio) * 100);
    const cmp = document.createElement("p");
    cmp.className = "text-xs mt-2 pt-2 border-t border-white/25 text-white/90";
    cmp.textContent =
      pct === 0
        ? "Igual que el periodo anterior."
        : Math.abs(pct) +
          "% " +
          (pct > 0 ? "más" : "menos") +
          " que los " +
          largo +
          " días anteriores (" +
          formatSoles(totalPrevio) +
          ").";
    cab.appendChild(cmp);
  }
  desgloseCuerpo.appendChild(cab);

  if (!movs.length) {
    const p = document.createElement("p");
    p.className = "text-xs text-slate-400 text-center py-8";
    p.textContent = "No hay nada en este periodo.";
    desgloseCuerpo.appendChild(p);
    return;
  }

  // En qué se fue / de dónde vino. Cada rubro se toca para entrar y ver
  // solo lo suyo. Si ya entraste a uno, esta lista no aporta nada (sería
  // una sola barra al 100%), así que no se dibuja.
  const grupos = agruparMovimientos(movs);
  if (!desgloseGrupo) {
    const secGrupos = document.createElement("section");
    secGrupos.className = "card bg-white border border-slate-100 py-3";
    const tg = document.createElement("p");
    tg.className = "eyebrow text-slate-600";
    tg.textContent = esGasto ? "EN QUÉ SE FUE" : "DE DÓNDE VINO";
    const sg = document.createElement("p");
    sg.className = "text-[11px] text-slate-400 mt-0.5 mb-2";
    sg.textContent = "Toca uno para ver todo lo suyo.";
    secGrupos.appendChild(tg);
    secGrupos.appendChild(sg);

    grupos.forEach((g) => {
      const fila = document.createElement("button");
      fila.className = "w-full text-left mb-2 rounded-lg px-2 py-1.5 -mx-2 active:scale-[0.98] active:bg-slate-50 transition-all";
      const top = document.createElement("div");
      top.className = "flex items-center justify-between gap-2 text-xs mb-1";
      const n = document.createElement("span");
      n.className = "font-semibold text-slate-700 truncate";
      n.textContent = g.nombre + " (" + g.cantidad + ")";
      const v = document.createElement("span");
      v.className = "text-slate-500 shrink-0 flex items-center gap-1.5";
      v.innerHTML =
        "<span>" + formatSoles(g.monto) + " · " + g.pct + "%</span>" +
        '<i class="fa-solid fa-chevron-right text-slate-300"></i>';
      top.appendChild(n);
      top.appendChild(v);
      fila.appendChild(top);
      fila.appendChild(barraDe(g.pct, esGasto));
      fila.addEventListener("click", () => entrarAlGrupo(g.clave, g.nombre));
      secGrupos.appendChild(fila);
    });
    desgloseCuerpo.appendChild(secGrupos);
  }

  // Este periodo contra el anterior del mismo largo, rubro por rubro.
  // Eligiendo "Mes" queda la comparacion de este mes contra el pasado.
  if (desglosePeriodo !== "todo" && previos.length) {
    const antes = new Map(agruparMovimientos(previos).map((g) => [g.nombre, g.monto]));
    const ahora = new Map(grupos.map((g) => [g.nombre, g.monto]));
    const nombres = Array.from(new Set(Array.from(ahora.keys()).concat(Array.from(antes.keys()))));

    const secCmp = document.createElement("section");
    secCmp.className = "card bg-white border border-slate-100 py-3";
    const tc = document.createElement("p");
    tc.className = "eyebrow text-slate-600";
    tc.textContent = "CONTRA EL PERIODO ANTERIOR";
    const sc = document.createElement("p");
    sc.className = "text-[11px] text-slate-400 mt-0.5 mb-2";
    sc.textContent = "Del " + ddmm(rangoPrevio.desde) + " al " + ddmm(rangoPrevio.hasta) + ", mismo largo.";
    secCmp.appendChild(tc);
    secCmp.appendChild(sc);

    nombres
      .map((n) => ({ n, a: ahora.get(n) || 0, b: antes.get(n) || 0 }))
      .sort((x, y) => Math.abs(y.a - y.b) - Math.abs(x.a - x.b))
      .forEach((f) => {
        const fila = document.createElement("div");
        fila.className = "flex items-baseline justify-between gap-2 py-1 border-b border-slate-50";
        const n = document.createElement("span");
        n.className = "text-xs text-slate-700 truncate min-w-0";
        n.textContent = f.n;
        const der = document.createElement("span");
        der.className = "text-xs shrink-0 text-right";
        const dif = f.a - f.b;
        // Subir un gasto es malo y subir una ganancia es bueno: el color
        // tiene que decir eso, no solo el signo.
        const bueno = esGasto ? dif < 0 : dif > 0;
        const color = dif === 0 ? "text-slate-400" : bueno ? "text-emerald-600" : "text-brand-red";
        const pct = f.b > 0 ? Math.round((dif / f.b) * 100) : null;
        der.innerHTML = "";
        const montos = document.createElement("span");
        montos.className = "text-slate-500";
        montos.textContent = formatSoles(f.a) + " vs " + formatSoles(f.b) + "  ";
        const cambio = document.createElement("b");
        cambio.className = color;
        cambio.textContent =
          dif === 0 ? "igual" : (dif > 0 ? "+" : "") + (pct === null ? formatSoles(dif) : pct + "%");
        der.appendChild(montos);
        der.appendChild(cambio);
        fila.appendChild(n);
        fila.appendChild(der);
        secCmp.appendChild(fila);
      });
    desgloseCuerpo.appendChild(secCmp);
  }

  // Día por día
  const porDia = new Map();
  movs.forEach((m) => porDia.set(m.fecha, (porDia.get(m.fecha) || 0) + (m.monto || 0)));
  const dias = Array.from(porDia.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  if (dias.length > 1) {
    const secDias = document.createElement("section");
    secDias.className = "card bg-white border border-slate-100 py-3";
    const td = document.createElement("p");
    td.className = "eyebrow text-slate-600 mb-2";
    td.textContent = "DÍA POR DÍA";
    secDias.appendChild(td);
    const maxDia = Math.max.apply(null, dias.map((d) => d[1]));
    dias.slice(0, 31).forEach((par) => {
      const fila = document.createElement("div");
      fila.className = "flex items-center gap-2 mb-1.5";
      const f = document.createElement("span");
      f.className = "text-[11px] text-slate-400 w-12 shrink-0";
      f.textContent = ddmm(par[0]);
      const contBar = document.createElement("div");
      contBar.className = "flex-1";
      contBar.appendChild(barraDe(maxDia > 0 ? Math.round((par[1] / maxDia) * 100) : 0, esGasto));
      const v = document.createElement("span");
      v.className = "text-[11px] font-semibold text-slate-600 w-16 text-right shrink-0";
      v.textContent = formatSoles(par[1]);
      fila.appendChild(f);
      fila.appendChild(contBar);
      fila.appendChild(v);
      secDias.appendChild(fila);
    });
    desgloseCuerpo.appendChild(secDias);
  }

  // Uno por uno
  const secLista = document.createElement("section");
  secLista.className = "card bg-white border border-slate-100 py-3";
  const tl = document.createElement("p");
  tl.className = "eyebrow text-slate-600 mb-2";
  tl.textContent = "UNO POR UNO (" + movs.length + ")";
  secLista.appendChild(tl);
  let fechaEnCurso = null;
  movs
    .slice()
    .sort((a, b) => (b.fecha + (b.hora || "")).localeCompare(a.fecha + (a.hora || "")))
    .slice(0, 300)
    .forEach((m) => {
      // Un separador cada vez que cambia el dia: 300 filas seguidas sin
      // cortes no hay quien las lea.
      if (m.fecha !== fechaEnCurso) {
        fechaEnCurso = m.fecha;
        const sep = document.createElement("p");
        sep.className = "text-[10px] font-bold text-slate-400 tracking-wide mt-3 mb-1 first:mt-0";
        sep.textContent = etiquetaFecha(m.fecha, desgloseDatos.hoy).toUpperCase();
        secLista.appendChild(sep);
      }
      const fila = document.createElement("div");
      fila.className = "flex items-baseline justify-between gap-2 py-1 border-b border-slate-50";
      const izq = document.createElement("div");
      izq.className = "min-w-0";
      const d = document.createElement("p");
      d.className = "text-xs text-slate-700 truncate";
      d.textContent = m.descripcion || "(sin descripción)";
      const f = document.createElement("p");
      f.className = "text-[10px] text-slate-400";
      f.textContent = ddmm(m.fecha) + " " + (m.hora || "");
      izq.appendChild(d);
      izq.appendChild(f);
      const v = document.createElement("span");
      v.className = "text-xs font-bold shrink-0 " + (esGasto ? "text-rose-600" : "text-brand-green");
      v.textContent = (esGasto ? "-" : "+") + formatSoles(m.monto);

      // Corregir sin salir del desglose: si ves algo mal aca, lo arreglas
      // aca. Antes habia que ir a buscarlo a Movimientos.
      const acciones = document.createElement("div");
      acciones.className = "flex items-center gap-1 shrink-0";
      const editar = document.createElement("button");
      editar.className = "w-7 h-7 flex items-center justify-center";
      editar.innerHTML = iconoLapiz;
      editar.addEventListener("click", (ev) => {
        ev.stopPropagation();
        editarMovimientoDesdeDesglose(m);
      });
      const borrar = document.createElement("button");
      borrar.className = "w-7 h-7 flex items-center justify-center";
      borrar.innerHTML = iconoBasura;
      borrar.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const copia = { ...m };
        const resBorrado = await fetch("/api/finance/movements/" + encodeURIComponent(copia.id), { method: "DELETE" });
        const borrado = await resBorrado.json().catch(() => ({}));
        await recargarDesglose();
        mostrarAviso("Movimiento eliminado." + textoEfectoHoy(borrado.efectivoHoy), {
          label: "Deshacer",
          hacer: async () => {
            const resDevuelto = await fetch("/api/finance/movements", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                tipo: copia.tipo,
                monto: copia.monto,
                descripcion: copia.descripcion,
                fecha: copia.fecha,
                hora: copia.hora,
                categoriaId: copia.categoriaId,
                fuenteId: copia.fuenteId,
                localId: copia.localId,
              }),
            });
            const devuelto = await resDevuelto.json().catch(() => ({}));
            await recargarDesglose();
            mostrarAviso("Lo devolví.");
          },
        });
      });
      acciones.appendChild(editar);
      acciones.appendChild(borrar);

      fila.appendChild(izq);
      fila.appendChild(v);
      fila.appendChild(acciones);

      // Moverlo de categoria (o de fuente) sin salir del desglose.
      const bloque = document.createElement("div");
      bloque.className = "py-1 border-b border-slate-50";
      fila.classList.remove("border-b", "border-slate-50");
      bloque.appendChild(fila);
      const selector = esGasto
        ? (categoriasParaSelector.length
            ? crearSelectorCategoria(m.categoriaEfectiva || "otros", m.id, categoriasParaSelector, recargarDesglose)
            : null)
        : (fuentesCache.length
            ? crearSelectorFuente(m.fuenteEfectiva || fuentesCache[0].id, m.id, fuentesCache, recargarDesglose)
            : null);
      if (selector) {
        selector.classList.add("mt-1");
        bloque.appendChild(selector);
      }
      secLista.appendChild(bloque);
    });
  if (movs.length > 300) {
    const nota = document.createElement("p");
    nota.className = "text-[11px] text-slate-400 text-center mt-2";
    nota.textContent = "Mostrando los 300 más recientes de " + movs.length + ".";
    secLista.appendChild(nota);
  }
  desgloseCuerpo.appendChild(secLista);
}

function pintarPeriodos() {
  desglosePeriodos.innerHTML = "";
  PERIODOS.forEach((p) => {
    const b = document.createElement("button");
    const activo = p.id === desglosePeriodo;
    b.className =
      "shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all active:scale-95 " +
      (activo ? "bg-brand-green text-white" : "bg-slate-100 text-slate-500");
    b.textContent = p.label;
    b.addEventListener("click", () => {
      desglosePeriodo = p.id;
      desgloseRango.classList.toggle("hidden", p.id !== "rango");
      pintarPeriodos();
      pintarDesglose();
    });
    desglosePeriodos.appendChild(b);
  });
}

async function abrirDesglose(config) {
  desgloseConfig = config;
  desgloseGrupo = "";
  desgloseGrupoNombre = "";
  desglosePeriodo = config.periodo || "mes";
  desgloseTitulo.textContent = config.titulo;
  desgloseBuscar.value = config.texto || "";
  desgloseRango.classList.add("hidden");
  desgloseOverlay.classList.remove("hidden");
  desgloseOverlay.classList.add("flex");
  mensajeDesglose("Cargando…");
  pintarPeriodos();

  try {
    const movRes = await fetch("/api/finance/movements");
    const histRes = await fetch("/api/finance/history");
    const mov = await movRes.json();
    const hist = await histRes.json();

    // Los nombres se piden una sola vez y se guardan.
    if (!nombresDeGrupo.size) {
      try {
        const cats = await (await fetch("/api/budget/categories")).json();
        (cats.categorias || []).forEach((c) => nombresDeGrupo.set(c.id, c.label || c.id));
        nombresDeGrupo.set("otros", "Otros gastos");
        const fts = await (await fetch("/api/finance/fuentes")).json();
        (fts.fuentes || []).forEach((f) => nombresDeGrupo.set(f.id, f.label || f.id));
      } catch (err) {
        console.error("No se pudieron cargar los nombres de las categorías:", err);
      }
    }
    desgloseDatos = {
      movimientos: mov.movimientos || [],
      hoy: (hist.hoy && hist.hoy.fecha) || new Date().toISOString().slice(0, 10),
    };
    // Las listas para los selectores: si nunca abrio Movimientos ni
    // Gráficos todavia estan vacias y no se podria mover nada.
    if (!categoriasParaSelector.length) {
      try {
        const cat = await (await fetch("/api/budget/categories")).json();
        categoriasParaSelector = cat.categorias || [];
      } catch (err) {
        console.error("No se pudieron cargar las categorías:", err);
      }
    }
    if (!fuentesCache.length) await cargarFuentes();

    if (!desgloseDesde.value) desgloseDesde.value = desgloseDatos.hoy.slice(0, 8) + "01";
    if (!desgloseHasta.value) desgloseHasta.value = desgloseDatos.hoy;
    pintarDesglose();
  } catch (err) {
    mensajeDesglose("No se pudo cargar.");
  }
}

if (desgloseOverlay) {
  document.getElementById("closeDesglose").addEventListener("click", () => {
    desgloseOverlay.classList.add("hidden");
    desgloseOverlay.classList.remove("flex");
  });
  desgloseBuscar.addEventListener("input", () => pintarDesglose());
  [desgloseDesde, desgloseHasta].forEach((el) =>
    el.addEventListener("change", () => {
      desglosePeriodo = "rango";
      pintarPeriodos();
      pintarDesglose();
    })
  );
}

// Las cifras del Resumen se vuelven botones: tocarlas abre su desglose.
function hacerTocable(id, config) {
  const el = document.getElementById(id);
  if (!el) return;
  const tarjeta = el.closest("section");
  if (!tarjeta) return;
  tarjeta.classList.add("cursor-pointer", "active:scale-[0.98]", "transition-all");
  tarjeta.addEventListener("click", () => abrirDesglose(config));
  // Una pista de que se puede tocar, sin ocupar lugar.
  if (!tarjeta.querySelector(".pista-toque")) {
    const pista = document.createElement("p");
    pista.className = "pista-toque text-[10px] text-slate-300 mt-1";
    pista.textContent = "Ver detalle ›";
    tarjeta.appendChild(pista);
  }
}

hacerTocable("statGanancias", { tipo: "ganancia", titulo: "Ganancias", periodo: "hoy" });
hacerTocable("statGastos", { tipo: "gasto", titulo: "Gastos", periodo: "hoy" });

// El resto de las cifras del Resumen llevan a su pantalla, que ya tiene
// el detalle completo de esa plata.
function hacerNavegable(id, panelId) {
  const el = document.getElementById(id);
  if (!el) return;
  const tarjeta = el.closest("section");
  if (!tarjeta) return;
  tarjeta.classList.add("cursor-pointer", "active:scale-[0.98]", "transition-all");
  tarjeta.addEventListener("click", () => irAPanel(panelId));
  if (!tarjeta.querySelector(".pista-toque")) {
    const pista = document.createElement("p");
    pista.className = "pista-toque text-[10px] text-slate-300 mt-1";
    pista.textContent = "Ver detalle ›";
    tarjeta.appendChild(pista);
  }
}

hacerNavegable("statDeudasTotal", "financeTabDeudas");
hacerNavegable("statFaltanteTotal", "financeTabFaltantes");
hacerNavegable("statAnaSaldo", "financeTabAna");
// El efectivo esperado se explica: de dónde sale, y cómo corregirlo.
(function () {
  const el = document.getElementById("statEsperado");
  const tarjeta = el && el.closest("section");
  if (!tarjeta) return;
  tarjeta.classList.add("cursor-pointer", "active:scale-[0.98]", "transition-all");
  tarjeta.addEventListener("click", explicarEfectivoEsperado);
  const pista = document.createElement("p");
  pista.className = "pista-toque text-[10px] text-white/70 mt-1";
  pista.textContent = "De dónde sale ›";
  tarjeta.appendChild(pista);
})();

// Una hoja que muestra la cuenta de un número calculado, con lo que se
// puede hacer para corregirlo.
function abrirExplicacion({ titulo, filas, nota, botones }) {
  cerrarHojaSimple();
  const cont = document.createElement("div");
  cont.className = "fixed inset-0 z-[60] flex items-end justify-center";
  const fondo = document.createElement("div");
  fondo.className = "absolute inset-0 bg-slate-900/50";
  fondo.addEventListener("click", cerrarHojaSimple);
  const hoja = document.createElement("div");
  hoja.className = "relative w-full max-w-[420px] bg-white rounded-t-3xl px-5 pt-3 pb-7 max-h-[88vh] overflow-y-auto";
  const agarre = document.createElement("div");
  agarre.className = "w-10 h-1 rounded-full bg-slate-200 mx-auto mb-4";
  hoja.appendChild(agarre);
  const tit = document.createElement("p");
  tit.className = "text-sm font-bold text-slate-800 mb-3";
  tit.textContent = titulo;
  hoja.appendChild(tit);
  (filas || []).forEach((f) => {
    const fila = document.createElement(f.alTocar ? "button" : "div");
    fila.className = `w-full flex items-center justify-between gap-2 py-2 text-left ${f.total ? "border-t-2 border-slate-200 mt-1 pt-3" : "border-b border-slate-100"}`;
    const izq = document.createElement("span");
    izq.className = `text-sm ${f.total ? "font-bold text-slate-800" : "text-slate-600"}`;
    izq.textContent = (f.signo ? f.signo + " " : "") + f.etiqueta;
    const der = document.createElement("span");
    der.className = `text-sm font-bold shrink-0 ${f.total ? "text-slate-900" : f.signo === "−" ? "text-rose-600" : "text-slate-800"}`;
    der.textContent = f.valor;
    if (f.alTocar) {
      fila.addEventListener("click", () => {
        cerrarHojaSimple();
        f.alTocar();
      });
      der.textContent += " ›";
    }
    fila.appendChild(izq);
    fila.appendChild(der);
    hoja.appendChild(fila);
  });
  if (nota) {
    const p = document.createElement("p");
    p.className = "text-[11px] text-slate-400 mt-3";
    p.textContent = nota;
    hoja.appendChild(p);
  }
  (botones || []).forEach((b, i) => {
    const btn = document.createElement("button");
    btn.className = `w-full ${i ? "mt-2" : "mt-4"} rounded-xl px-4 py-3 text-sm font-bold active:scale-95 transition-all ${i ? "bg-slate-100 text-slate-700" : "bg-brand-green text-white"}`;
    btn.textContent = b.texto;
    btn.addEventListener("click", () => {
      cerrarHojaSimple();
      b.hacer();
    });
    hoja.appendChild(btn);
  });
  cont.appendChild(fondo);
  cont.appendChild(hoja);
  document.body.appendChild(cont);
  hojaSimpleNodo = cont;
}

function explicarEfectivoEsperado() {
  const d = ultimaCajaDatos || { caja: 0, ganancias: 0, gastos: 0, esperado: esperadoActual };
  abrirExplicacion({
    titulo: "De dónde sale tu efectivo esperado",
    filas: [
      { etiqueta: "Caja al empezar (o tu último conteo)", valor: formatSoles(d.caja) },
      { signo: "+", etiqueta: "Lo que ganaste hoy", valor: formatSoles(d.ganancias), alTocar: () => irAPanel("financeTabMovimientos") },
      { signo: "−", etiqueta: "Lo que gastaste hoy", valor: formatSoles(d.gastos), alTocar: () => irAPanel("financeTabMovimientos") },
      { total: true, etiqueta: "Efectivo esperado", valor: formatSoles(d.esperado) },
    ],
    nota: "Si lo que tienes en la mano no es esto, cuenta tu caja: MORA la deja en lo que contaste y anota la diferencia (se puede deshacer).",
    botones: [
      { texto: "Contar mi caja", hacer: contarCajaPanel },
      { texto: "Ver los movimientos de hoy", hacer: () => irAPanel("financeTabMovimientos") },
      { texto: "Mandar un conteo por cuenta (efectivo, yape…)", hacer: () => irAPanel("financeTabCuentas") },
    ],
  });
}

function contarCajaPanel() {
  abrirHojaSimple({
    titulo: "¿Cuánto tienes en total ahora?",
    campos: [{ id: "monto", etiqueta: `MORA espera ${formatSoles(esperadoActual)}`, tipo: "numero", valor: "" }],
    alGuardar: async (v) => {
      if (!Number.isFinite(v.monto) || v.monto < 0) {
        mostrarAviso("Pon cuánto contaste.");
        return false;
      }
      const res = await fetch("/api/cashbox/contar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monto: v.monto }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "no se pudo");
      const dif = data.diferencia || 0;
      mostrarAviso(
        Math.abs(dif) < 0.01 ? "Tu caja cuadra." : `Caja ajustada: ${dif > 0 ? "sobraban" : "faltaban"} ${formatSoles(Math.abs(dif))}.`
      );
    },
  });
}


// ---------- A tu ritmo, y si te alcanza ----------
// El promedio es de GANANCIAS por dia trabajado. "Lo que te falta" ya es
// lo que hay que generar, porque los gastos que vienen estan contados
// dentro de "lo que tienes que gastar": promediar el neto restaria dos
// veces lo mismo.
const ritmoPromedio = document.getElementById("ritmoPromedio");
const ritmoDetalle = document.getElementById("ritmoDetalle");
const ritmoVeredicto = document.getElementById("ritmoVeredicto");
const alcanzaMonto = document.getElementById("alcanzaMonto");
const alcanzaBtn = document.getElementById("alcanzaBtn");
const alcanzaResp = document.getElementById("alcanzaResp");

let ultimasMetas = null; // para el "me alcanza" sin volver a pedir nada

function pintarRitmo(data) {
  if (!ritmoPromedio || !data || !data.automaticas) return;
  const m = data.automaticas;
  ultimasMetas = m;
  const r = m.ritmo;
  if (!r) return;

  ritmoPromedio.textContent = formatSoles(r.promedioDiario) + " por día";

  if (r.diasMedidos === 0) {
    ritmoDetalle.textContent = "Todavía no hay días trabajados para sacar un promedio.";
    ritmoVeredicto.textContent = "";
    return;
  }

  ritmoDetalle.textContent =
    "Promedio de tus últimos " + r.diasMedidos + (r.diasMedidos === 1 ? " día" : " días") +
    " trabajados. En los " + m.diasHabiles + " que te quedan harías " + formatSoles(r.proyectado) + "." +
    (r.ingresosNoTrabajo > 0
      ? " Aparte entraron " + formatSoles(r.ingresosNoTrabajo) + " que no ganaste trabajando (sí cuentan en tu caja)."
      : "");

  if (m.cubierto) {
    ritmoVeredicto.className = "text-xs font-semibold mt-2 text-emerald-600";
    ritmoVeredicto.textContent = "Ya cubriste todo lo del mes.";
    return;
  }

  if (r.alcanza) {
    ritmoVeredicto.className = "text-xs font-semibold mt-2 text-emerald-600";
    ritmoVeredicto.textContent =
      "A este ritmo te alcanza: te sobrarían " + formatSoles(r.diferencia) + ".";
  } else {
    const porDia = m.diasHabiles > 0 ? m.falta / m.diasHabiles : m.falta;
    ritmoVeredicto.className = "text-xs font-semibold mt-2 text-brand-red";
    ritmoVeredicto.textContent =
      "A este ritmo NO te alcanza: te faltarían " + formatSoles(Math.abs(r.diferencia)) +
      ". Tendrías que hacer " + formatSoles(porDia) + " por día.";
  }
}

// ¿Me alcanza para un gasto de X? Se compara contra lo que sobraría
// despues de cubrir todo, al ritmo actual.
function responderAlcanza() {
  if (!alcanzaResp) return;
  const monto = parseFloat(alcanzaMonto.value);
  if (!Number.isFinite(monto) || monto <= 0) {
    alcanzaResp.className = "text-xs mt-2 text-slate-400";
    alcanzaResp.textContent = "Escribe cuánto quieres gastar.";
    return;
  }
  if (!ultimasMetas || !ultimasMetas.ritmo) {
    alcanzaResp.className = "text-xs mt-2 text-slate-400";
    alcanzaResp.textContent = "Todavía no cargaron tus números. Espera un momento.";
    return;
  }
  const m = ultimasMetas;
  // Lo que sobra: lo que tienes mas lo que harias a tu ritmo, menos todo
  // lo que hay que pagar.
  const sobra = m.tengo + m.ritmo.proyectado - m.necesito;

  if (monto <= sobra) {
    alcanzaResp.className = "text-xs mt-2 text-emerald-600 font-semibold";
    alcanzaResp.textContent =
      "Sí te alcanza. Después de cubrir todo lo del mes te quedarían " +
      formatSoles(sobra - monto) + ".";
    return;
  }

  const faltaria = monto - sobra;
  const porDiaExtra = m.diasHabiles > 0 ? faltaria / m.diasHabiles : faltaria;
  alcanzaResp.className = "text-xs mt-2 text-brand-red font-semibold";
  alcanzaResp.textContent =
    "No te alcanza: te faltarían " + formatSoles(faltaria) +
    ". Tendrías que hacer " + formatSoles(m.ritmo.promedioDiario + porDiaExtra) +
    " por día en vez de " + formatSoles(m.ritmo.promedioDiario) + ".";
}

if (alcanzaBtn) alcanzaBtn.addEventListener("click", responderAlcanza);
if (alcanzaMonto) {
  alcanzaMonto.addEventListener("keydown", (e) => {
    if (e.key === "Enter") responderAlcanza();
  });
}


// ---------- Aviso flotante, con deshacer ----------
// Antes nada confirmaba que algo se habia guardado, y un borrado no tenia
// vuelta atras. El aviso dura unos segundos y, cuando se puede, ofrece
// deshacer lo que se acaba de hacer.
const avisoFlotante = document.getElementById("avisoFlotante");
const avisoTexto = document.getElementById("avisoTexto");
const avisoAccion = document.getElementById("avisoAccion");
let avisoTimer = null;

function hojaAbiertaAhora() {
  try {
    return Boolean(hojaSimpleNodo);
  } catch (err) {
    return false;
  }
}

function mostrarAviso(texto, accion) {
  if (!avisoFlotante) return;
  // Si lo que se acaba de guardar dejó líneas en el historial, el
  // "Deshacer" es ese (vuelve todo exacto: mismo id, mismas fechas, lo
  // enlazado). Un aviso sin botón también lo lleva.
  const pend = deshacerPendiente && Date.now() < deshacerPendiente.hasta ? deshacerPendiente : null;
  if (pend && (!accion || /deshacer|rehacer|devolv/i.test(accion.label || ""))) {
    const etiqueta = accion && accion.label ? accion.label : pend.etiqueta;
    accion = { label: etiqueta, hacer: () => deshacerDelAviso(pend.ids, etiqueta) };
  }
  clearTimeout(avisoTimer);
  avisoTexto.textContent = texto;
  avisoFlotante.classList.remove("hidden");
  avisoFlotante.classList.add("flex");

  if (accion && accion.label && typeof accion.hacer === "function") {
    avisoAccion.textContent = accion.label;
    avisoAccion.classList.remove("hidden");
    avisoAccion.onclick = async () => {
      clearTimeout(avisoTimer);
      ocultarAviso();
      await accion.hacer();
    };
  } else {
    avisoAccion.classList.add("hidden");
    avisoAccion.onclick = null;
  }

  avisoTimer = setTimeout(ocultarAviso, accion ? 7000 : texto.length > 40 ? 6000 : 2500);
}

// Corregir algo de un día pasado ahora llega hasta el efectivo de hoy
// (salvo que después se haya contado la caja). Esto arma la frase que lo
// dice, a partir del "efectivoHoy" que devuelve el servidor.
function textoEfectoHoy(e) {
  if (!e) return "";
  const cambio = Math.round(((Number(e.despues) || 0) - (Number(e.antes) || 0)) * 100) / 100;
  if (cambio) return " Tu efectivo de hoy pasó de " + formatSoles(e.antes) + " a " + formatSoles(e.despues) + ".";
  if (e.conteo) return " No cambia tu efectivo de hoy: el " + fmtFecha(e.conteo) + " contaste tu caja, y eso manda.";
  return "";
}

function ocultarAviso() {
  if (!avisoFlotante) return;
  avisoFlotante.classList.add("hidden");
  avisoFlotante.classList.remove("flex");
}


// ---------- Anotar sin señal ----------
// Antes, si estabas en una zona sin señal, la pantalla cargaba (queda
// guardada en el celular) pero lo que anotabas se perdía: el pedido
// fallaba y no quedaba nada. Ahora lo que no se puede mandar queda
// esperando en el celular y sale solo apenas vuelve la señal.
//
// Solo se guardan COSAS NUEVAS, no correcciones ni borrados: corregir sin
// señal, con el panel abierto en dos lados, terminaría pisando cambios
// que no viste.
const COLA_CLAVE = "finanzas-pendientes-de-mandar";
const sinSenalAviso = document.getElementById("sinSenalAviso");
const sinSenalTexto = document.getElementById("sinSenalTexto");

function leerCola() {
  try {
    const crudo = localStorage.getItem(COLA_CLAVE);
    const lista = crudo ? JSON.parse(crudo) : [];
    return Array.isArray(lista) ? lista : [];
  } catch (err) {
    return [];
  }
}

function guardarCola(lista) {
  try {
    localStorage.setItem(COLA_CLAVE, JSON.stringify(lista));
  } catch (err) {
    console.error("No se pudo guardar lo pendiente:", err);
  }
}

function pintarSinSenal() {
  if (!sinSenalAviso) return;
  const n = leerCola().length;
  if (n === 0) {
    sinSenalAviso.classList.add("hidden");
    sinSenalAviso.classList.remove("flex");
    return;
  }
  sinSenalTexto.textContent =
    n === 1 ? "1 anotación esperando señal" : n + " anotaciones esperando señal";
  sinSenalAviso.classList.remove("hidden");
  sinSenalAviso.classList.add("flex");
}

// Manda algo; si no hay señal, lo deja esperando en el celular en vez de
// perderlo. Devuelve { ok, enCola }.
async function mandarOGuardar(url, opciones, descripcion) {
  try {
    const res = await fetch(url, opciones);
    // Un 4xx/5xx no es falta de señal: el servidor contestó y dijo que no.
    // Guardarlo para reintentarlo lo repetiría para siempre.
    return { ok: res.ok, enCola: false, res };
  } catch (err) {
    const cola = leerCola();
    cola.push({
      id: "cola_" + Date.now() + "_" + cola.length,
      url,
      metodo: opciones.method || "POST",
      cuerpo: opciones.body || null,
      descripcion: descripcion || "",
      cuando: new Date().toISOString(),
    });
    guardarCola(cola);
    pintarSinSenal();
    return { ok: false, enCola: true };
  }
}

// Intenta mandar lo que quedó esperando. Se llama al volver la señal, al
// abrir la app, y cada tanto.
let mandandoCola = false;
async function vaciarCola() {
  if (mandandoCola) return;
  const cola = leerCola();
  if (cola.length === 0) return;
  mandandoCola = true;
  const quedan = [];
  let mandados = 0;

  for (const item of cola) {
    try {
      const res = await fetch(item.url, {
        method: item.metodo,
        headers: { "Content-Type": "application/json" },
        body: item.cuerpo,
      });
      if (res.ok) mandados += 1;
      // Si el servidor contestó que no, no sirve reintentarlo: se
      // descarta para que no quede trabado para siempre.
      else if (res.status >= 500) quedan.push(item);
    } catch (err) {
      quedan.push(item); // sigue sin señal
    }
  }

  guardarCola(quedan);
  mandandoCola = false;
  pintarSinSenal();

  if (mandados > 0) {
    mostrarAviso(
      mandados === 1 ? "Mandé la anotación que estaba esperando." : "Mandé " + mandados + " anotaciones que estaban esperando."
    );
    if (typeof refrescarPorMovimiento === "function") await refrescarPorMovimiento();
  }
}

window.addEventListener("online", vaciarCola);
window.addEventListener("load", () => {
  pintarSinSenal();
  vaciarCola();
});
// Por si el navegador no avisa el "online" (pasa en algunos celulares).
setInterval(vaciarCola, 60000);

// ---------- Tu plata de verdad ----------
// El número grande de arriba es lo que tienes en la mano. Pero parte es
// de otros (custodia) y parte es prestada. Esta tarjeta reparte ESE
// número, no inventa otro: así no hay dos verdades en la misma pantalla.
const deVerdadCard = document.getElementById("deVerdadCard");
const deVerdadLista = document.getElementById("deVerdadLista");
const deVerdadNota = document.getElementById("deVerdadNota");
const deVerdadVerMas = document.getElementById("deVerdadVerMas");

function pintarPlataDeVerdad(d) {
  if (!deVerdadCard || !d) return;
  // Si no le guardas plata a nadie y no debes nada, tu plata es tu plata
  // y la tarjeta solo estorbaría.
  if (!d.deOtros && !d.prestado && !d.tePusiste) {
    deVerdadCard.classList.add("hidden");
    return;
  }
  deVerdadCard.classList.remove("hidden");

  const filas = [["Tienes en la mano", d.esperado, "text-slate-800"]];
  if (d.deOtros) filas.push(["De otras personas", -d.deOtros, "text-violet-700"]);
  if (d.prestado) filas.push(["Prestado, hay que devolverlo", -d.prestado, "text-amber-600"]);

  deVerdadLista.innerHTML = "";
  filas.forEach(([label, monto, clase]) => {
    const fila = document.createElement("div");
    fila.className = "flex items-center justify-between gap-2 text-xs";
    const nombre = document.createElement("span");
    nombre.className = "text-slate-600 truncate";
    nombre.textContent = label;
    const valor = document.createElement("b");
    valor.className = clase + " shrink-0";
    valor.textContent = (monto < 0 ? "-" : "") + formatSoles(Math.abs(monto));
    fila.appendChild(nombre);
    fila.appendChild(valor);
    deVerdadLista.appendChild(fila);
  });

  const total = document.createElement("div");
  total.className = "flex items-center justify-between gap-2 text-xs pt-1.5 mt-1.5 border-t border-slate-100";
  total.innerHTML = '<span class="font-bold text-slate-700">Tuyo de verdad</span>';
  const b = document.createElement("b");
  b.className = (d.tuyo < 0 ? "text-brand-red" : "text-brand-green") + " shrink-0 text-sm";
  b.textContent = formatSoles(d.tuyo);
  total.appendChild(b);
  deVerdadLista.appendChild(total);

  // Lo que pusiste de tu plata por otras personas: te lo deben, pero no
  // está en tu mano, así que no suma a "tuyo de verdad".
  if (d.tePusiste) {
    const extra = document.createElement("div");
    extra.className = "flex items-center justify-between gap-2 text-[11px] text-slate-400 pt-1";
    const n = document.createElement("span");
    n.textContent = "Pusiste de tu plata por otros (te lo deben, no suma)";
    const v = document.createElement("span");
    v.className = "shrink-0";
    v.textContent = formatSoles(d.tePusiste);
    extra.appendChild(n);
    extra.appendChild(v);
    deVerdadLista.appendChild(extra);
  }

  deVerdadNota.textContent =
    d.tuyo < 0
      ? "Si devolvieras todo hoy, quedarías debiendo."
      : "Si devolvieras todo lo ajeno hoy, te quedaría esto.";
}

if (deVerdadVerMas) {
  deVerdadVerMas.addEventListener("click", () => irAPanel("financeTabPrestamos"));
}

// ---------- Dónde está la plata ----------
// El total sigue siendo el mismo: esa plata es suya y sirve para pagar.
// Lo que faltaba era saber cuánto está en el bolsillo y cuánto no.
const lugaresCard = document.getElementById("lugaresCard");
const lugaresLista = document.getElementById("lugaresLista");
const lugaresNota = document.getElementById("lugaresNota");
const lugaresVerMas = document.getElementById("lugaresVerMas");

let lugaresCache = [];
let ultimosLugares = null;

async function fetchLugares() {
  if (!lugaresCard) return;
  try {
    const data = await (await fetch("/api/finance/lugares")).json();
    lugaresCache = data.lugares || [];
    pintarLugares(data);
  } catch (err) {
    console.error("No se pudo obtener dónde está la plata:", err);
  }
}

function pintarLugares(data) {
  ultimosLugares = data;
  pintarLugaresAjustes(data.lugares || []);
  (data.detalle || []).forEach((l) => {
    const nodo = document.querySelector('[data-lugar-saldo="' + l.id + '"]');
    if (nodo) {
      nodo.textContent = l.movimientos === 0
        ? "Todavia nada cayo aca."
        : l.movimientos + " movimientos · queda " + formatSoles(l.saldo);
    }
  });
  const fueraDelBolsillo = (data.detalle || []).filter((l) => !l.esEfectivo && l.movimientos > 0);
  // Si todo esta en efectivo, la tarjeta no aporta nada y estorba.
  if (fueraDelBolsillo.length === 0) {
    lugaresCard.classList.add("hidden");
    return;
  }
  lugaresCard.classList.remove("hidden");

  // El bolsillo es lo que queda del efectivo esperado despues de sacar lo
  // que esta en Yape o en el banco. Asi las lineas suman exactamente el
  // numero grande de arriba y no hay dos verdades en la misma pantalla.
  const enBolsillo = esperadoActual - (data.fueraDelEfectivo || 0);
  const filas = [{ label: "En el bolsillo", monto: enBolsillo, icono: "fa-money-bill-wave" }].concat(
    fueraDelBolsillo.map((l) => ({ label: l.label, monto: l.saldo, icono: "fa-mobile-screen" }))
  );

  lugaresLista.innerHTML = "";
  filas.forEach((f) => {
    const fila = document.createElement("div");
    fila.className = "flex items-center justify-between gap-2 text-xs";
    const nombre = document.createElement("span");
    nombre.className = "text-slate-600 truncate";
    nombre.innerHTML = '<i class="fa-solid ' + f.icono + ' text-slate-300 mr-1.5"></i>' + f.label;
    const monto = document.createElement("b");
    monto.className = f.monto < 0 ? "text-brand-red shrink-0" : "text-slate-800 shrink-0";
    monto.textContent = formatSoles(f.monto);
    fila.appendChild(nombre);
    fila.appendChild(monto);
    lugaresLista.appendChild(fila);
  });

  lugaresNota.textContent =
    "De tus " + formatSoles(esperadoActual) + ", " + formatSoles(data.fueraDelEfectivo) +
    " no están en el bolsillo.";
}

if (lugaresVerMas) {
  lugaresVerMas.addEventListener("click", () => irAPanel("financeTabAjustes"));
}


// ---------- Lo que TÚ debes ----------
// Es lo contrario de "Me deben". Un crédito de Yape entra a la caja como
// cualquier ganancia, pero hay que devolverlo: sin esto la app creía que
// pedir prestado te dejaba mejor.
//
// La regla para no contar dos veces: si el préstamo cuelga de un
// pendiente, el pendiente es el que cuenta en tus metas y acá solo se
// lleva el saldo. Si no cuelga de ninguno, acá sí cuenta.
const prestamosList = document.getElementById("prestamosList");
const prestamosEmpty = document.getElementById("prestamosEmpty");
const prestamosResumen = document.getElementById("prestamosResumen");
const prestamosTotal = document.getElementById("prestamosTotal");
const prestamosContexto = document.getElementById("prestamosContexto");
const prestamosAlerta = document.getElementById("prestamosAlerta");
const prestamosAlertaTexto = document.getElementById("prestamosAlertaTexto");
const prestamoPalabras = document.getElementById("prestamoPalabras");
const addPrestamoBtn = document.getElementById("addPrestamoBtn");

let recordatoriosParaPrestamo = [];

async function fetchPrestamos() {
  if (!prestamosList) return;
  try {
    const data = await (await fetch("/api/finance/prestamos")).json();
    recordatoriosParaPrestamo = data.recordatorios || [];
    if (document.activeElement !== prestamoPalabras) {
      prestamoPalabras.value = (data.palabras || []).join(", ");
    }
    pintarPrestamos(data);
  } catch (err) {
    console.error("No se pudo obtener lo que debes:", err);
  }
}

function pintarPrestamos(data) {
  const lista = data.prestamos || [];
  const abiertos = lista.filter((p) => !p.saldado);
  const t = data.totales || {};

  prestamosResumen.classList.toggle("hidden", abiertos.length === 0);
  prestamosTotal.textContent = formatSoles(t.debes || 0);
  const partes = [];
  if (abiertos.length) {
    partes.push(abiertos.length === 1 ? "1 préstamo abierto" : abiertos.length + " préstamos abiertos");
  }
  if (data.interesesDelAnio > 0) {
    partes.push("Este año los intereses te costaron " + formatSoles(data.interesesDelAnio));
  }
  prestamosContexto.textContent = partes.join(" · ");

  // Si buena parte de lo que entró este mes fue prestado, el mes no se
  // sostuvo con el trabajo. Eso no se ve en ningún otro lado.
  const em = data.esteMes || {};
  const mucho = em.porcentaje >= 25 && em.prestado > 0;
  prestamosAlerta.classList.toggle("hidden", !mucho);
  if (mucho) {
    prestamosAlertaTexto.textContent =
      "Este mes el " + em.porcentaje + "% de lo que entró fue prestado (" +
      formatSoles(em.prestado) + " de " + formatSoles(em.entrado) +
      "). Sin eso no te alcanzaba.";
  }

  prestamosList.innerHTML = "";
  prestamosEmpty.classList.toggle("hidden", lista.length > 0);

  // Primero los que debes, después los ya pagados.
  lista
    .slice()
    .sort((a, b) => Number(a.saldado) - Number(b.saldado) || b.saldo - a.saldo)
    .forEach((p) => prestamosList.appendChild(tarjetaPrestamo(p)));
}

function tarjetaPrestamo(p) {
  const card = document.createElement("div");
  card.className = "card py-3 " + (p.saldado ? "bg-slate-50 border border-slate-200 opacity-70" : "bg-white border border-slate-100");

  const top = document.createElement("div");
  top.className = "flex items-baseline justify-between gap-2";
  const nombre = document.createElement("p");
  nombre.className = "text-sm font-bold text-slate-800 truncate";
  nombre.textContent = p.label;
  const monto = document.createElement("b");
  monto.className = (p.saldado ? "text-emerald-600" : "text-amber-600") + " shrink-0";
  monto.textContent = p.saldado ? "Pagado" : formatSoles(p.saldo);
  top.appendChild(nombre);
  top.appendChild(monto);
  card.appendChild(top);

  const detalle = document.createElement("p");
  detalle.className = "text-[11px] text-slate-400 mt-0.5";
  detalle.textContent =
    "Te prestaron " + formatSoles(p.recibido) + " · devuelves " + formatSoles(p.aDevolver) +
    (p.interes > 0 ? " (S/ " + p.interes + " de interés)" : " (sin interés)") +
    " · desde " + fmtFecha(p.fecha);
  card.appendChild(detalle);

  if (!p.saldado) {
    const barra = document.createElement("div");
    barra.className = "w-full h-1.5 rounded-full bg-slate-100 overflow-hidden mt-2";
    const relleno = document.createElement("div");
    relleno.className = "h-full bg-amber-400";
    relleno.style.width = (p.aDevolver > 0 ? Math.min(100, (p.pagado / p.aDevolver) * 100) : 0) + "%";
    barra.appendChild(relleno);
    card.appendChild(barra);

    const avance = document.createElement("p");
    avance.className = "text-[11px] text-slate-400 mt-1";
    avance.textContent = "Llevas pagado " + formatSoles(p.pagado) + " de " + formatSoles(p.aDevolver);
    card.appendChild(avance);
  }

  // De dónde sale el pago: esto es lo que decide si cuenta o no en la meta.
  const atado = recordatoriosParaPrestamo.find((r) => r.id === p.recordatorioId);
  const quien = document.createElement("p");
  quien.className = "text-[11px] mt-1 " + (atado ? "text-emerald-600" : "text-slate-400");
  quien.textContent = atado
    ? "Lo pagas con el pendiente “" + atado.label + "”. Se descuenta solo cuando marcas Ya pagué."
    : p.cuota && p.diaDelMes
    ? "Sin pendiente: cuenta " + formatSoles(p.cuota) + " cada día " + p.diaDelMes + " en tu meta."
    : "Sin pendiente ni cuota: cuenta entero en tu meta.";
  card.appendChild(quien);

  const acciones = document.createElement("div");
  acciones.className = "flex flex-wrap gap-2 mt-2";

  if (!p.saldado) {
    const pagar = document.createElement("button");
    pagar.className = "rounded-lg px-3 py-1.5 text-xs font-bold bg-emerald-50 text-emerald-700 active:scale-95 transition-all";
    pagar.textContent = "Anotar un pago";
    pagar.addEventListener("click", () => abrirPagoPrestamo(p));
    acciones.appendChild(pagar);
  }

  const editar = document.createElement("button");
  editar.className = "rounded-lg px-3 py-1.5 text-xs font-semibold bg-slate-100 text-slate-600 active:scale-95 transition-all";
  editar.textContent = "Editar";
  editar.addEventListener("click", () => abrirEditarPrestamo(p));
  acciones.appendChild(editar);

  if ((p.pagos || []).length) {
    const verPagos = document.createElement("button");
    verPagos.className = "rounded-lg px-3 py-1.5 text-xs font-semibold bg-slate-100 text-slate-600 active:scale-95 transition-all";
    verPagos.textContent = "Ver pagos (" + p.pagos.length + ")";
    const historial = document.createElement("div");
    historial.className = "hidden mt-2 space-y-1";
    verPagos.addEventListener("click", () => {
      historial.classList.toggle("hidden");
      if (!historial.classList.contains("hidden")) pintarPagosPrestamo(historial, p);
    });
    acciones.appendChild(verPagos);
    card.appendChild(acciones);
    card.appendChild(historial);
    return card;
  }

  card.appendChild(acciones);
  return card;
}

function pintarPagosPrestamo(cont, p) {
  cont.innerHTML = "";
  p.pagos
    .slice()
    .reverse()
    .forEach((pago) => {
      const fila = document.createElement("div");
      fila.className = "flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs bg-slate-50 border border-slate-100";
      const info = document.createElement("div");
      info.className = "min-w-0";
      const l1 = document.createElement("p");
      l1.className = "font-semibold text-slate-800";
      l1.textContent = formatSoles(pago.monto);
      const l2 = document.createElement("p");
      l2.className = "text-slate-400";
      l2.textContent =
        fmtFecha(pago.fecha) + " " + pago.hora +
        (pago.origen === "pendiente" ? " · desde el pendiente" : " · a mano");
      info.appendChild(l1);
      info.appendChild(l2);

      const borrar = document.createElement("button");
      borrar.innerHTML = '<i class="fa-solid fa-trash text-rose-400"></i>';
      borrar.className = "w-7 h-7 flex items-center justify-center shrink-0";
      borrar.addEventListener("click", async () => {
        if (!confirm("¿Borrar este pago? El saldo vuelve a subir.")) return;
        await fetch(
          "/api/finance/prestamos/" + encodeURIComponent(p.id) + "/pagos/" + encodeURIComponent(pago.id),
          { method: "DELETE" }
        );
        await fetchPrestamos();
        fetchCashboxToday();
        mostrarAviso("Listo.");
      });

      fila.appendChild(info);
      fila.appendChild(borrar);
      cont.appendChild(fila);
    });
}

function abrirPagoPrestamo(p) {
  abrirHojaSimple({
    titulo: "Pago a " + p.label,
    campos: [
      { id: "monto", etiqueta: "Cuánto pagaste", tipo: "numero", valor: p.cuota || "" },
      { id: "fecha", etiqueta: "Cuándo", tipo: "fecha", valor: "" },
      { id: "descripcion", etiqueta: "Nota (opcional)", tipo: "texto", valor: "" },
    ],
    alGuardar: async (v) => {
      if (!Number.isFinite(v.monto) || v.monto <= 0) {
        mostrarAviso("¿De cuánto fue el pago?");
        return false;
      }
      const res = await fetch("/api/finance/prestamos/" + encodeURIComponent(p.id) + "/pagos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(v),
      });
      const data = await res.json();
      if (data.error) {
        mostrarAviso(data.error);
        return false;
      }
      await fetchPrestamos();
      fetchCashboxToday();
      fetchGoalsAndProgress();
      mostrarAviso(
        data.prestamo && data.prestamo.saldado
          ? "¡Terminaste de pagarle a " + p.label + "!"
          : "Anotado. Falta " + formatSoles(data.prestamo.saldo) + "."
      );
    },
  });
}

function abrirEditarPrestamo(p) {
  const opciones = [{ valor: "", label: "— Ninguno: que cuente en mi meta —" }].concat(
    recordatoriosParaPrestamo.map((r) => ({ valor: r.id, label: r.label }))
  );
  abrirHojaSimple({
    ref: p.id,
    titulo: "Préstamo de " + p.label,
    campos: [
      { id: "label", etiqueta: "De quién", tipo: "texto", valor: p.label },
      { id: "recibido", etiqueta: "Cuánto te prestaron", tipo: "numero", valor: p.recibido },
      { id: "aDevolver", etiqueta: "Cuánto devuelves (con interés)", tipo: "numero", valor: p.aDevolver },
      { id: "fecha", etiqueta: "Desde cuándo", tipo: "fecha", valor: p.fecha },
      { id: "recordatorioId", etiqueta: "¿Con qué pendiente lo pagas?", tipo: "opciones", valor: p.recordatorioId || "", opciones },
      { id: "cuota", etiqueta: "Cuota (solo si no tiene pendiente)", tipo: "numero", valor: p.cuota || "" },
      { id: "diaDelMes", etiqueta: "Qué día del mes", tipo: "numero", valor: p.diaDelMes || "" },
    ],
    alGuardar: async (v) => {
      if (!Number.isFinite(v.aDevolver) || v.aDevolver <= 0) {
        mostrarAviso("¿Cuánto tienes que devolver?");
        return false;
      }
      await fetch("/api/finance/prestamos/" + encodeURIComponent(p.id), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(v),
      });
      await fetchPrestamos();
      fetchCashboxToday();
      fetchGoalsAndProgress();
      mostrarAviso("Guardado.");
    },
    alEliminar: async () => {
      if (!confirm("¿Borrar este préstamo? El movimiento que dejó en tu caja no se toca.")) return;
      await fetch("/api/finance/prestamos/" + encodeURIComponent(p.id), { method: "DELETE" });
      await fetchPrestamos();
      fetchCashboxToday();
      fetchGoalsAndProgress();
      mostrarAviso("Borrado.");
    },
  });
}

if (addPrestamoBtn) {
  addPrestamoBtn.addEventListener("click", async () => {
    const label = document.getElementById("prestamoNuevoLabel").value.trim();
    const recibido = parseFloat(document.getElementById("prestamoNuevoRecibido").value);
    const aDevolverRaw = parseFloat(document.getElementById("prestamoNuevoDevolver").value);
    if (!label || !Number.isFinite(recibido) || recibido <= 0) {
      return mostrarAviso("Ponle nombre y cuánto te prestaron.");
    }
    const res = await fetch("/api/finance/prestamos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label, recibido, aDevolver: Number.isFinite(aDevolverRaw) ? aDevolverRaw : recibido }),
    });
    const data = await res.json();
    if (data.error) return mostrarAviso(data.error);
    document.getElementById("prestamoNuevoLabel").value = "";
    document.getElementById("prestamoNuevoRecibido").value = "";
    document.getElementById("prestamoNuevoDevolver").value = "";
    await fetchPrestamos();
    fetchCashboxToday();
    mostrarAviso("Anotado.");
  });
}

if (prestamoPalabras) {
  prestamoPalabras.addEventListener("change", async () => {
    await fetch("/api/finance/prestamos-palabras", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ palabras: prestamoPalabras.value.split(",").map((p) => p.trim()).filter(Boolean) }),
    });
    await fetchPrestamos();
    mostrarAviso("Guardado.");
  });
}

// ---------- ¿Me conviene sacarlo? ----------
// Antes de pedirlo, no después. Lo honesto es mostrar las dos mitades: lo
// que entra ahora te deja mejor, la cuota te deja peor.
const simBtn = document.getElementById("simBtn");
const simResultado = document.getElementById("simResultado");

if (simBtn) {
  simBtn.addEventListener("click", async () => {
    const monto = parseFloat(document.getElementById("simMonto").value);
    const meses = parseInt(document.getElementById("simMeses").value, 10);
    const interes = parseFloat(document.getElementById("simInteres").value) || 0;
    if (!Number.isFinite(monto) || monto <= 0 || !Number.isFinite(meses) || meses <= 0) {
      simResultado.className = "text-xs mt-2 text-slate-400";
      simResultado.textContent = "Escribe cuánto quieres sacar y en cuántos meses.";
      return;
    }
    const params = new URLSearchParams({ monto, meses, interes });
    const d = await (await fetch("/api/finance/prestamos-simular?" + params.toString())).json();

    simResultado.className = "text-xs mt-2 space-y-1";
    simResultado.innerHTML = "";
    const filas = [
      ["Te entran ahora", formatSoles(d.recibes), "text-brand-green"],
      ["Devuelves en total", formatSoles(d.aDevolver), "text-brand-red"],
      ["Te cuesta de más", formatSoles(d.interes), "text-brand-red"],
      ["Cuota por mes", formatSoles(d.cuota), "text-slate-800"],
    ];
    filas.forEach(([label, valor, clase]) => {
      const f = document.createElement("div");
      f.className = "flex items-center justify-between gap-2";
      f.innerHTML = '<span class="text-slate-500">' + label + "</span>";
      const b = document.createElement("b");
      b.className = clase + " shrink-0";
      b.textContent = valor;
      f.appendChild(b);
      simResultado.appendChild(f);
    });

    const veredicto = document.createElement("p");
    const mejora = d.sobraConCredito - d.sobraAhora;
    veredicto.className =
      "text-xs font-semibold mt-2 " + (d.sobraConCredito >= 0 ? "text-emerald-600" : "text-brand-red");
    veredicto.textContent =
      "Hasta " + fmtFecha(d.hasta) + ": hoy te sobrarían " + formatSoles(d.sobraAhora) +
      "; con el crédito, " + formatSoles(d.sobraConCredito) +
      (mejora >= 0 ? "." : ".") +
      (d.sobraConCredito < 0 ? " Aun con el crédito no te alcanza." : "");
    simResultado.appendChild(veredicto);

    const nota = document.createElement("p");
    nota.className = "text-[11px] text-slate-400";
    nota.textContent =
      "Ojo: eso es solo hasta esa fecha. Los " + formatSoles(d.aDevolver) +
      " los terminas de pagar en " + d.meses + (d.meses === 1 ? " mes." : " meses.");
    simResultado.appendChild(nota);
  });
}

// ---------- El mes visto como mes ----------
const calGrilla = document.getElementById("calGrilla");
const calMesTitulo = document.getElementById("calMesTitulo");
const calResumen = document.getElementById("calResumen");
const calPorVenir = document.getElementById("calPorVenir");
const calAnterior = document.getElementById("calAnterior");
const calSiguiente = document.getElementById("calSiguiente");

const MESES_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre"];

let calMes = "";

function mesVecino(mes, paso) {
  const [y, mo] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + paso, 1));
  return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0");
}

async function fetchCalendario(mes) {
  if (!calGrilla) return;
  try {
    const url = "/api/finance/calendario" + (mes ? "?mes=" + encodeURIComponent(mes) : "");
    const data = await (await fetch(url)).json();
    calMes = data.mes;
    pintarCalendario(data);
  } catch (err) {
    console.error("No se pudo obtener el calendario:", err);
  }
}

function pintarCalendario(data) {
  const [y, mo] = data.mes.split("-").map(Number);
  calMesTitulo.textContent = MESES_ES[mo - 1] + " " + y;

  calGrilla.innerHTML = "";
  // Huecos hasta que empiece el mes, para que cada día caiga en su
  // columna de la semana.
  for (let i = 0; i < data.empiezaEn; i++) {
    const hueco = document.createElement("div");
    calGrilla.appendChild(hueco);
  }

  data.dias.forEach((d) => {
    const celda = document.createElement("button");
    const base = "rounded-lg py-1 px-0.5 text-center active:scale-95 transition-all border ";
    celda.className =
      base +
      (d.esHoy
        ? "bg-brand-green text-white border-brand-green"
        : d.esFuturo
        ? "bg-white border-slate-100"
        : d.movimientos > 0
        ? "bg-slate-50 border-slate-100"
        : "bg-white border-slate-50");

    const num = document.createElement("p");
    num.className = "text-[11px] font-bold " + (d.esHoy ? "text-white" : "text-slate-700");
    num.textContent = d.dia;
    celda.appendChild(num);

    if (!d.esFuturo && d.movimientos > 0) {
      const g = document.createElement("p");
      g.className = "text-[9px] font-semibold leading-tight " + (d.esHoy ? "text-white/90" : "text-brand-green");
      g.textContent = Math.round(d.ganancias);
      celda.appendChild(g);
      if (d.gastos > 0) {
        const gs = document.createElement("p");
        gs.className = "text-[9px] leading-tight " + (d.esHoy ? "text-white/80" : "text-brand-red");
        gs.textContent = "-" + Math.round(d.gastos);
        celda.appendChild(gs);
      }
    } else if (d.esFuturo && d.porPagar > 0) {
      const p = document.createElement("p");
      p.className = "text-[9px] font-semibold text-amber-600 leading-tight";
      p.textContent = "-" + Math.round(d.porPagar);
      celda.appendChild(p);
    }

    // Un puntito si ese día hay un pago con nombre (Junta, Natura...).
    if (d.pagos.length > 0) {
      const punto = document.createElement("span");
      punto.className = "block w-1 h-1 rounded-full bg-amber-500 mx-auto mt-0.5";
      celda.appendChild(punto);
    }

    celda.addEventListener("click", () => abrirDiaDelCalendario(d));
    calGrilla.appendChild(celda);
  });

  const t = data.totales;
  calResumen.innerHTML = "";
  const filas = [
    ["Ganaste", formatSoles(t.ganancias), "text-brand-green"],
    ["Gastaste", formatSoles(t.gastos), "text-brand-red"],
    ["Te quedó", formatSoles(t.neto), t.neto < 0 ? "text-brand-red" : "text-slate-800"],
    ["Días que trabajaste", String(t.diasTrabajados), "text-slate-800"],
    ["Falta pagar este mes", formatSoles(t.porPagar), "text-amber-600"],
  ];
  if (t.mejorDia && t.mejorDia.ganancias > 0) {
    filas.push(["Tu mejor día", fmtFecha(t.mejorDia.fecha) + " · " + formatSoles(t.mejorDia.ganancias), "text-slate-800"]);
  }
  filas.forEach(([label, valor, clase]) => {
    const f = document.createElement("div");
    f.className = "flex items-center justify-between gap-2";
    f.innerHTML = '<span class="text-slate-500">' + label + "</span>";
    const b = document.createElement("b");
    b.className = clase + " shrink-0";
    b.textContent = valor;
    f.appendChild(b);
    calResumen.appendChild(f);
  });

  // Lo que viene: los próximos días con algo que pagar.
  calPorVenir.innerHTML = "";
  const proximos = data.dias.filter((d) => d.esFuturo && d.porPagar > 0).slice(0, 8);
  if (proximos.length === 0) {
    const vacio = document.createElement("p");
    vacio.className = "text-xs text-slate-400 text-center py-3";
    vacio.textContent = "No te queda nada programado para lo que resta del mes.";
    calPorVenir.appendChild(vacio);
  }
  proximos.forEach((d) => {
    const fila = document.createElement("button");
    fila.className =
      "w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs bg-white border border-slate-100 active:scale-95 transition-all text-left";
    const izq = document.createElement("div");
    izq.className = "min-w-0";
    const l1 = document.createElement("p");
    l1.className = "font-semibold text-slate-800";
    l1.textContent = fmtFecha(d.fecha);
    const l2 = document.createElement("p");
    l2.className = "text-slate-400 truncate";
    l2.textContent = d.pagos.length ? d.pagos.map((p) => p.label).join(", ") : "Gastos de todos los días";
    izq.appendChild(l1);
    izq.appendChild(l2);
    const monto = document.createElement("b");
    monto.className = "text-amber-600 shrink-0";
    monto.textContent = formatSoles(d.porPagar);
    fila.appendChild(izq);
    fila.appendChild(monto);
    fila.addEventListener("click", () => abrirDiaDelCalendario(d));
    calPorVenir.appendChild(fila);
  });
}

// Tocar un día: si ya pasó, se abre Movimientos filtrado por ese día
// (ahí se ven las dos cosas y se pueden corregir); si viene, se muestra
// lo que hay que pagar.
function abrirDiaDelCalendario(d) {
  if (!d.esFuturo && d.movimientos > 0) {
    irAPanel("financeTabMovimientos");
    movFiltroDesde.value = d.fecha;
    movFiltroHasta.value = d.fecha;
    movFiltroTipo.value = "";
    movFiltroTexto.value = "";
    renderMovimientos();
    mostrarAviso(fmtFecha(d.fecha) + ": " + d.movimientos + (d.movimientos === 1 ? " movimiento" : " movimientos"));
    return;
  }
  if (d.porPagar > 0) {
    const detalle = d.pagos.map((p) => p.label + " " + formatSoles(p.monto)).join(" · ");
    mostrarAviso(
      fmtFecha(d.fecha) + ": " + formatSoles(d.porPagar) + (detalle ? " · " + detalle : " en gastos de todos los días")
    );
    return;
  }
  mostrarAviso(fmtFecha(d.fecha) + ": no hay nada anotado.");
}

if (calAnterior) {
  calAnterior.addEventListener("click", () => fetchCalendario(mesVecino(calMes, -1)));
  calSiguiente.addEventListener("click", () => fetchCalendario(mesVecino(calMes, 1)));
}


// ---------- Lo que te ahorraste ----------
// Los días que no sales, el almuerzo y la gasolina de ese día no ocurren.
// Esa plata no es ganancia ni gasto, así que no aparecía en ningún lado:
// simplemente no se gastó y no se veía.
const ahorradoGrilla = document.getElementById("ahorradoGrilla");
const ahorradoMesTitulo = document.getElementById("ahorradoMesTitulo");
const ahorradoTotal = document.getElementById("ahorradoTotal");
const ahorradoContexto = document.getElementById("ahorradoContexto");
const ahorradoConceptos = document.getElementById("ahorradoConceptos");
const ahorradoVacio = document.getElementById("ahorradoVacio");
const ahorradoAnterior = document.getElementById("ahorradoAnterior");
const ahorradoSiguiente = document.getElementById("ahorradoSiguiente");

let ahorradoMes = "";

async function fetchAhorrado(mes) {
  if (!ahorradoGrilla) return;
  try {
    const url = "/api/finance/ahorrado" + (mes ? "?mes=" + encodeURIComponent(mes) : "");
    const data = await (await fetch(url)).json();
    ahorradoMes = data.mes;
    pintarAhorrado(data);
  } catch (err) {
    console.error("No se pudo calcular lo que te ahorraste:", err);
  }
}

function pintarAhorrado(data) {
  const [y, mo] = data.mes.split("-").map(Number);
  ahorradoMesTitulo.textContent = MESES_ES[mo - 1] + " " + y;
  ahorradoTotal.textContent = formatSoles(data.total);

  const partes = [];
  if (data.planeado > 0) {
    const pct = Math.round((data.total / data.planeado) * 100);
    partes.push("De " + formatSoles(data.planeado) + " planeados gastaste " + formatSoles(data.gastado) + " (" + pct + "% sin gastar)");
  }
  if (data.diasSinGastar > 0) {
    partes.push(data.diasSinGastar + (data.diasSinGastar === 1 ? " día sin gastar nada" : " días sin gastar nada"));
  }
  ahorradoContexto.textContent = partes.join(" · ") || "Todavía no tienes gastos programados que medir.";

  // El calendario del mes, en azul lo que no se gastó.
  ahorradoGrilla.innerHTML = "";
  for (let i = 0; i < data.empiezaEn; i++) ahorradoGrilla.appendChild(document.createElement("div"));

  const maximo = data.dias.reduce((m, d) => (d.ahorro > m ? d.ahorro : m), 0);
  data.dias.forEach((d) => {
    const celda = document.createElement("button");
    const fuerza = maximo > 0 ? d.ahorro / maximo : 0;
    celda.className =
      "rounded-lg py-1 px-0.5 text-center active:scale-95 transition-all border " +
      (d.ahorro > 0 ? "border-sky-200" : "bg-white border-slate-50");
    if (d.ahorro > 0) {
      // Cuanto más te ahorraste, más fuerte el azul.
      celda.style.backgroundColor = "rgba(14, 165, 233, " + (0.12 + fuerza * 0.45).toFixed(2) + ")";
    }

    const num = document.createElement("p");
    num.className = "text-[11px] font-bold text-slate-700";
    num.textContent = d.dia;
    celda.appendChild(num);

    if (d.ahorro > 0) {
      const a = document.createElement("p");
      a.className = "text-[9px] font-semibold text-sky-700 leading-tight";
      a.textContent = Math.round(d.ahorro);
      celda.appendChild(a);
    }

    celda.addEventListener("click", () => {
      if (d.planeado === 0) return mostrarAviso(fmtFecha(d.fecha) + ": no tenías nada planeado.");
      if (d.ahorro === 0) {
        return mostrarAviso(fmtFecha(d.fecha) + ": gastaste todo lo planeado (" + formatSoles(d.planeado) + ").");
      }
      const de = d.detalle.map((x) => x.label + " " + formatSoles(x.ahorro)).join(" · ");
      mostrarAviso(fmtFecha(d.fecha) + ": te ahorraste " + formatSoles(d.ahorro) + (de ? " · " + de : ""));
    });
    ahorradoGrilla.appendChild(celda);
  });

  // Si dos gastos programados comparten una palabra, un gasto real lo
  // reconocen los dos y las cuentas salen mal en los DOS lados: acá y en
  // la proyeccion de "lo que tengo que gastar". No se puede adivinar cual
  // era, asi que se avisa.
  pintarConflictosAhorro(data.conflictos || []);

  // De qué te ahorraste.
  ahorradoConceptos.innerHTML = "";
  ahorradoVacio.classList.toggle("hidden", data.conceptos.length > 0);
  data.conceptos.forEach((c) => {
    const card = document.createElement("div");
    card.className = "card bg-white border border-slate-100 py-3";
    const top = document.createElement("div");
    top.className = "flex items-baseline justify-between gap-2";
    const nombre = document.createElement("p");
    nombre.className = "text-sm font-bold text-slate-800 truncate";
    nombre.textContent = c.label;
    const monto = document.createElement("b");
    monto.className = "text-sky-600 shrink-0";
    monto.textContent = formatSoles(c.ahorro);
    top.appendChild(nombre);
    top.appendChild(monto);

    const detalle = document.createElement("p");
    detalle.className = "text-[11px] text-slate-400 mt-0.5";
    detalle.textContent =
      c.veces + (c.veces === 1 ? " día" : " días") + " que no lo gastaste, de " + formatSoles(c.planeado) + " planeados";

    const barra = document.createElement("div");
    barra.className = "w-full h-1.5 rounded-full bg-slate-100 overflow-hidden mt-2";
    const relleno = document.createElement("div");
    relleno.className = "h-full bg-sky-400";
    relleno.style.width = (c.planeado > 0 ? Math.min(100, (c.ahorro / c.planeado) * 100) : 0) + "%";
    barra.appendChild(relleno);

    card.appendChild(top);
    card.appendChild(detalle);
    card.appendChild(barra);
    ahorradoConceptos.appendChild(card);
  });
}

function pintarConflictosAhorro(conflictos) {
  const caja = document.getElementById("ahorradoConflictos");
  if (!caja) return;
  caja.innerHTML = "";
  caja.classList.toggle("hidden", conflictos.length === 0);
  if (!conflictos.length) return;

  const titulo = document.createElement("p");
  titulo.className = "eyebrow text-rose-700";
  const icono = document.createElement("i");
  icono.className = "fa-solid fa-triangle-exclamation";
  titulo.appendChild(icono);
  titulo.appendChild(document.createTextNode(" GASTOS PROGRAMADOS QUE SE PISAN"));
  caja.appendChild(titulo);

  const texto = document.createElement("p");
  texto.className = "text-xs text-rose-700 mt-1";
  texto.textContent =
    "Estos comparten una palabra, así que un mismo gasto tuyo lo reconocen todos. " +
    "Eso descuadra este número y también la meta. Cámbiales el nombre o borra el repetido en Análisis → Presupuesto.";
  caja.appendChild(texto);

  conflictos.forEach((c) => {
    const fila = document.createElement("p");
    fila.className = "text-xs text-rose-800 font-semibold mt-1.5";
    fila.textContent = c.repetido
      ? String.fromCharCode(34) + c.cuales[0] + String.fromCharCode(34) + " está dos veces"
      : c.cuales.join(", ") + " (todos por la palabra " + String.fromCharCode(34) + c.palabra + String.fromCharCode(34) + ")";
    caja.appendChild(fila);
  });
}

if (ahorradoAnterior) {
  ahorradoAnterior.addEventListener("click", () => fetchAhorrado(mesVecino(ahorradoMes, -1)));
  ahorradoSiguiente.addEventListener("click", () => fetchAhorrado(mesVecino(ahorradoMes, 1)));
}

// El acumulado de un tramo cualquiera.
const ahorradoVerRango = document.getElementById("ahorradoVerRango");
const ahorradoRangoResultado = document.getElementById("ahorradoRangoResultado");

if (ahorradoVerRango) {
  ahorradoVerRango.addEventListener("click", async () => {
    const params = new URLSearchParams();
    const desde = document.getElementById("ahorradoDesde").value;
    const hasta = document.getElementById("ahorradoHasta").value;
    if (desde) params.set("desde", desde);
    if (hasta) params.set("hasta", hasta);
    const d = await (await fetch("/api/finance/ahorrado-rango?" + params.toString())).json();

    ahorradoRangoResultado.innerHTML = "";
    const filas = [
      ["Tenías planeado", formatSoles(d.planeado), "text-slate-800"],
      ["Gastaste", formatSoles(d.gastado), "text-brand-red"],
      ["No gastaste", formatSoles(d.total), "text-sky-600"],
    ];
    filas.forEach(([label, valor, clase]) => {
      const f = document.createElement("div");
      f.className = "flex items-center justify-between gap-2";
      f.innerHTML = '<span class="text-slate-500">' + label + "</span>";
      const b = document.createElement("b");
      b.className = clase + " shrink-0";
      b.textContent = valor;
      f.appendChild(b);
      ahorradoRangoResultado.appendChild(f);
    });

    const nota = document.createElement("p");
    nota.className = "text-[11px] text-slate-400 pt-1";
    nota.textContent =
      "Del " + fmtFecha(d.desde) + " al " + fmtFecha(d.hasta) +
      (d.mejorDia && d.mejorDia.ahorro > 0
        ? ". El día que más te ahorraste fue el " + fmtFecha(d.mejorDia.fecha) + " (" + formatSoles(d.mejorDia.ahorro) + ")."
        : ".");
    ahorradoRangoResultado.appendChild(nota);
  });
}

// ---------- Gastos hormiga ----------
const hormigaDesde = document.getElementById("hormigaDesde");
const hormigaHasta = document.getElementById("hormigaHasta");
const hormigaTope = document.getElementById("hormigaTope");
const hormigaVer = document.getElementById("hormigaVer");
const hormigaLista = document.getElementById("hormigaLista");
const hormigaVacio = document.getElementById("hormigaVacio");
const hormigaTotalCard = document.getElementById("hormigaTotalCard");
const hormigaTotal = document.getElementById("hormigaTotal");
const hormigaContexto = document.getElementById("hormigaContexto");

async function fetchHormiga() {
  if (!hormigaLista) return;
  const params = new URLSearchParams();
  if (hormigaDesde.value) params.set("desde", hormigaDesde.value);
  if (hormigaHasta.value) params.set("hasta", hormigaHasta.value);
  if (hormigaTope.value) params.set("tope", hormigaTope.value);
  try {
    const data = await (await fetch("/api/finance/hormiga?" + params.toString())).json();
    pintarHormiga(data);
  } catch (err) {
    console.error("No se pudo calcular los gastos hormiga:", err);
  }
}

function pintarHormiga(data) {
  hormigaLista.innerHTML = "";
  const hay = (data.grupos || []).length > 0;
  hormigaVacio.classList.toggle("hidden", hay);
  hormigaTotalCard.classList.toggle("hidden", !hay);
  if (!hay) return;

  hormigaTotal.textContent = formatSoles(data.totalHormiga);
  const porcentaje = data.totalGastos > 0 ? Math.round((data.totalHormiga / data.totalGastos) * 100) : 0;
  // Compararlo contra algo que sí mira todos los meses es lo que hace
  // que el número se entienda.
  const dias = ultimasMetas && ultimasMetas.ritmo && ultimasMetas.ritmo.promedioDiario > 0
    ? Math.round((data.totalHormiga / ultimasMetas.ritmo.promedioDiario) * 10) / 10
    : 0;
  hormigaContexto.textContent =
    "Es el " + porcentaje + "% de todo lo que gastaste" +
    (dias > 0 ? ". Son " + dias + (dias === 1 ? " día" : " días") + " de trabajo tuyos." : ".");

  data.grupos.forEach((g) => {
    const card = document.createElement("div");
    card.className = "card bg-white border border-slate-100 py-3";

    const top = document.createElement("div");
    top.className = "flex items-baseline justify-between gap-2";
    const nombre = document.createElement("p");
    nombre.className = "text-sm font-bold text-slate-800 truncate";
    nombre.textContent = g.label;
    const monto = document.createElement("b");
    monto.className = "text-brand-red shrink-0";
    monto.textContent = formatSoles(g.total);
    top.appendChild(nombre);
    top.appendChild(monto);

    const detalle = document.createElement("p");
    detalle.className = "text-[11px] text-slate-400 mt-0.5";
    detalle.textContent =
      g.veces + " veces de " + formatSoles(g.promedio) + " · " + g.porcentaje + "% de tus gastos";

    const barra = document.createElement("div");
    barra.className = "w-full h-1.5 rounded-full bg-slate-100 overflow-hidden mt-2";
    const relleno = document.createElement("div");
    relleno.className = "h-full bg-rose-400";
    relleno.style.width = Math.min(100, g.porcentaje * 3) + "%";
    barra.appendChild(relleno);

    const ver = document.createElement("button");
    ver.className = "text-[11px] font-bold text-brand-green mt-2";
    ver.textContent = "Ver estos gastos";
    ver.addEventListener("click", () => {
      irAPanel("financeTabMovimientos");
      movFiltroTipo.value = "gasto";
      movFiltroTexto.value = g.label.toLowerCase();
      if (data.desde) movFiltroDesde.value = data.desde;
      if (data.hasta) movFiltroHasta.value = data.hasta;
      renderMovimientos();
    });

    card.appendChild(top);
    card.appendChild(detalle);
    card.appendChild(barra);
    card.appendChild(ver);
    hormigaLista.appendChild(card);
  });
}

if (hormigaVer) hormigaVer.addEventListener("click", fetchHormiga);

// ---------- Historial de cambios ----------
const bitacoraLista = document.getElementById("bitacoraLista");
const bitacoraVacio = document.getElementById("bitacoraVacio");
const bitacoraFiltro = document.getElementById("bitacoraFiltro");

const BITACORA_ICONO = {
  movimiento: "fa-receipt",
  caja: "fa-cash-register",
  dia: "fa-calendar-day",
  deuda: "fa-handshake",
  custodia: "fa-user-shield",
  faltante: "fa-triangle-exclamation",
  conteo: "fa-calculator",
  prestamo: "fa-building-columns",
  cuenta: "fa-credit-card",
  ajuste: "fa-sliders",
};

const BITACORA_ORIGEN = {
  panel: "desde el panel",
  whatsapp: "por WhatsApp",
  automatico: "solo",
};

const BITACORA_CAMPO = {
  tipo: "qué es",
  monto: "monto",
  descripcion: "descripción",
  fecha: "fecha",
  hora: "hora",
  categoriaId: "categoría",
  fuenteId: "de dónde vino",
  localId: "local",
  lugarId: "dónde está",
};

async function fetchBitacora() {
  if (!bitacoraLista) return;
  const params = new URLSearchParams({ limite: "200" });
  if (bitacoraFiltro.value) params.set("que", bitacoraFiltro.value);
  try {
    const data = await (await fetch("/api/finance/bitacora?" + params.toString())).json();
    pintarBitacora(data.entradas || []);
  } catch (err) {
    console.error("No se pudo obtener el historial de cambios:", err);
  }
}

function pintarBitacora(entradas) {
  bitacoraLista.innerHTML = "";
  bitacoraVacio.classList.toggle("hidden", entradas.length > 0);

  let ultimaFecha = "";
  entradas.forEach((e) => {
    if (e.fecha !== ultimaFecha) {
      ultimaFecha = e.fecha;
      const cabecera = document.createElement("p");
      cabecera.className = "text-[11px] font-bold text-slate-400 pt-2";
      cabecera.textContent = fmtFecha(e.fecha);
      bitacoraLista.appendChild(cabecera);
    }

    const fila = document.createElement("div");
    fila.className = "rounded-lg px-3 py-2 text-xs bg-white border border-slate-100";

    const top = document.createElement("div");
    top.className = "flex items-start gap-2";
    const icono = document.createElement("i");
    icono.className = "fa-solid " + (BITACORA_ICONO[e.que] || "fa-circle") + " text-slate-300 mt-0.5 shrink-0";
    const texto = document.createElement("div");
    texto.className = "min-w-0 flex-1";
    const l1 = document.createElement("p");
    l1.className = "text-slate-800 break-words";
    l1.textContent = e.resumen;
    const l2 = document.createElement("p");
    l2.className = "text-slate-400";
    l2.textContent = e.hora + " · " + (BITACORA_ORIGEN[e.origen] || e.origen);
    texto.appendChild(l1);
    texto.appendChild(l2);
    top.appendChild(icono);
    top.appendChild(texto);
    fila.appendChild(top);

    // Qué cambió exactamente. Sin esto diría "se editó" y no serviría.
    (e.cambios || []).forEach((c) => {
      const cambio = document.createElement("p");
      cambio.className = "text-[11px] text-slate-500 mt-1 pl-6";
      const antes = c.antes === null || c.antes === "" ? "(vacío)" : c.antes;
      const despues = c.despues === null || c.despues === "" ? "(vacío)" : c.despues;
      cambio.textContent = (BITACORA_CAMPO[c.campo] || c.campo) + ": " + antes + " → " + despues;
      fila.appendChild(cambio);
    });

    // Deshacer: hace el cambio contrario (y lo que se hizo junto con este).
    const pie = document.createElement("div");
    pie.className = "flex flex-wrap items-center gap-1.5 mt-1.5 pl-6";
    if (e.deshecha) {
      const chip = document.createElement("span");
      chip.className = "rounded-full px-2 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-700";
      chip.textContent = "↩️ Deshecho";
      pie.appendChild(chip);
      fila.classList.add("opacity-70");
    } else if (e.puedeDeshacer) {
      const btn = document.createElement("button");
      btn.className = "rounded-lg px-2 py-1 text-[11px] font-semibold bg-white border border-slate-200 text-slate-600 active:scale-95 transition-all";
      btn.textContent = "↩️ Deshacer" + (e.juntos > 1 ? ` (${e.juntos} cambios juntos)` : "");
      btn.setAttribute("data-bitacora", e.id);
      btn.addEventListener("click", () => deshacerDesdeBitacora(e));
      pie.appendChild(btn);
    }
    if (e.interna) {
      const nota = document.createElement("span");
      nota.className = "text-[10px] text-slate-400";
      nota.textContent = "parte de un cambio más grande";
      pie.appendChild(nota);
    }
    if (pie.childNodes.length) fila.appendChild(pie);

    bitacoraLista.appendChild(fila);
  });
}

async function deshacerDesdeBitacora(e) {
  const juntos = e.juntos > 1 ? `\n\nSe deshacen juntos los ${e.juntos} cambios que se hicieron a la vez.` : "";
  if (!confirm(`¿Deshacer esto?\n\n${e.resumen}${juntos}`)) return;
  try {
    const res = await fetch(`/api/finance/bitacora/${encodeURIComponent(e.id)}/deshacer`, { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      mostrarAviso("No se pudo deshacer: " + (data.error || ""));
      return;
    }
    if (data.avisos && data.avisos.length) mostrarAviso("Deshecho, pero: " + data.avisos[0]);
    await fetchBitacora();
  } catch (err) {
    mostrarAviso("No se pudo deshacer.");
  }
}

if (bitacoraFiltro) bitacoraFiltro.addEventListener("change", fetchBitacora);


// ---------- Ajustar los lugares (efectivo, Yape, banco) ----------
const lugaresAjustes = document.getElementById("lugaresAjustes");
const lugarNuevoNombre = document.getElementById("lugarNuevoNombre");
const addLugarBtn = document.getElementById("addLugarBtn");

function pintarLugaresAjustes(lugares) {
  if (!lugaresAjustes) return;
  lugaresAjustes.innerHTML = "";
  (lugares || []).forEach((l) => {
    const card = document.createElement("div");
    card.className = "rounded-xl px-3 py-2.5 bg-slate-50 border border-slate-100";

    const top = document.createElement("div");
    top.className = "flex items-center justify-between gap-2";
    const nombre = document.createElement("p");
    nombre.className = "text-sm font-bold text-slate-800 truncate";
    nombre.textContent = l.label + (l.porDefecto ? " (por defecto)" : "");
    top.appendChild(nombre);

    if (!l.porDefecto) {
      const borrar = document.createElement("button");
      borrar.innerHTML = '<i class="fa-solid fa-trash text-rose-400"></i>';
      borrar.className = "w-7 h-7 flex items-center justify-center shrink-0";
      borrar.addEventListener("click", async () => {
        if (!confirm("¿Borrar " + l.label + "? Lo que estaba ahí vuelve a contar como efectivo.")) return;
        const res = await fetch("/api/finance/lugares/" + encodeURIComponent(l.id), { method: "DELETE" });
        const data = await res.json();
        if (data.error) return mostrarAviso(data.error);
        await fetchLugares();
        mostrarAviso("Listo.");
      });
      top.appendChild(borrar);
    }
    card.appendChild(top);

    // Las palabras que hacen que una anotación caiga acá.
    const palabras = document.createElement("input");
    palabras.type = "text";
    palabras.value = (l.keywords || []).join(", ");
    palabras.placeholder = l.porDefecto ? "Todo lo que no sea de otro lugar cae acá" : "yape, plin, transferencia";
    palabras.disabled = l.porDefecto;
    palabras.className =
      "w-full mt-2 bg-white rounded-lg px-3 py-2 text-xs border border-slate-200 disabled:opacity-60";
    palabras.addEventListener("change", async () => {
      await fetch("/api/finance/lugares/" + encodeURIComponent(l.id), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywords: palabras.value.split(",").map((p) => p.trim()).filter(Boolean) }),
      });
      await fetchLugares();
      mostrarAviso("Guardado.");
    });
    card.appendChild(palabras);

    const saldo = document.createElement("p");
    saldo.className = "text-[11px] text-slate-400 mt-1.5";
    saldo.dataset.lugarSaldo = l.id;
    card.appendChild(saldo);

    lugaresAjustes.appendChild(card);
  });
}

if (addLugarBtn) {
  addLugarBtn.addEventListener("click", async () => {
    const label = lugarNuevoNombre.value.trim();
    if (!label) return;
    const res = await fetch("/api/finance/lugares", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label, keywords: [] }),
    });
    const data = await res.json();
    if (data.error) return mostrarAviso(data.error);
    lugarNuevoNombre.value = "";
    await fetchLugares();
    mostrarAviso("Agregué " + label + ". Ponle las palabras que lo reconocen.");
  });
}

// ---------- Gastos hormiga: arrancar en el mes en curso ----------
let hormigaPreparada = false;
function prepararHormiga() {
  if (!hormigaDesde) return;
  if (!hormigaPreparada) {
    const hoy = new Date();
    const y = hoy.getFullYear();
    const mo = String(hoy.getMonth() + 1).padStart(2, "0");
    hormigaDesde.value = y + "-" + mo + "-01";
    hormigaHasta.value = hoy.toISOString().slice(0, 10);
    hormigaPreparada = true;
  }
  fetchHormiga();
}

// ---------- Hoja generica para editar cualquier fila ----------
// Deudas, faltantes y custodia se editaban con los cuadritos del
// navegador (prompt), uno por campo y sin poder cancelar a medias. Esta
// hoja es la misma de Movimientos pero armada al vuelo: quien la abre
// dice que campos quiere y que hacer al guardar.
//
// campos: [{ id, etiqueta, tipo, valor, opciones }]
//   tipo: "numero" | "texto" | "fecha" | "hora" | "opciones"
// Devuelve un objeto { id: valor } al guardar.
let hojaSimpleNodo = null;

function cerrarHojaSimple() {
  if (hojaSimpleNodo) hojaSimpleNodo.remove();
  hojaSimpleNodo = null;
}

// "Deshacer el último cambio" de un registro, por su id (ver el Historial).
async function deshacerUltimoDe(ref) {
  try {
    const res = await fetch("/api/finance/bitacora/deshacer-ref", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      mostrarAviso(data.error || "No se pudo deshacer.");
      return false;
    }
    mostrarAviso("Deshecho: " + (data.resumen || "el último cambio") + (data.avisos && data.avisos.length ? ". Ojo: " + data.avisos[0] : ""));
    return true;
  } catch (err) {
    mostrarAviso("No se pudo deshacer.");
    return false;
  }
}

function abrirHojaSimple({ titulo, campos, alGuardar, alEliminar, textoEliminar, ref }) {
  cerrarHojaSimple();

  const cont = document.createElement("div");
  cont.className = "fixed inset-0 z-[60] flex items-end justify-center";

  const fondo = document.createElement("div");
  fondo.className = "absolute inset-0 bg-slate-900/50";
  fondo.addEventListener("click", cerrarHojaSimple);

  const hoja = document.createElement("div");
  hoja.className =
    "relative w-full max-w-[420px] bg-white rounded-t-3xl px-5 pt-3 pb-7 max-h-[88vh] overflow-y-auto";

  const agarre = document.createElement("div");
  agarre.className = "w-10 h-1 rounded-full bg-slate-200 mx-auto mb-4";
  const tit = document.createElement("p");
  tit.className = "text-sm font-bold text-slate-800 mb-3";
  tit.textContent = titulo || "Editar";
  hoja.appendChild(agarre);
  hoja.appendChild(tit);

  const entradas = {};
  (campos || []).forEach((c) => {
    const label = document.createElement("label");
    label.className = "block text-[11px] font-semibold text-slate-400 mt-2";
    label.textContent = c.etiqueta;

    let input;
    if (c.tipo === "opciones") {
      input = document.createElement("select");
      (c.opciones || []).forEach((o) => {
        const op = document.createElement("option");
        op.value = o.valor;
        op.textContent = o.label;
        if (String(o.valor) === String(c.valor)) op.selected = true;
        input.appendChild(op);
      });
    } else {
      input = document.createElement("input");
      input.type =
        c.tipo === "numero" ? "number" : c.tipo === "fecha" ? "date" : c.tipo === "hora" ? "time" : "text";
      if (c.tipo === "numero") input.step = "0.01";
      input.value = c.valor === undefined || c.valor === null ? "" : c.valor;
    }
    input.className =
      "w-full mt-0.5 bg-white rounded-xl px-3 py-2.5 text-sm border border-slate-200 focus:outline-none focus:ring-2 focus:ring-brand-green/40";

    label.appendChild(input);
    hoja.appendChild(label);
    entradas[c.id] = { input, tipo: c.tipo };
  });

  const guardar = document.createElement("button");
  guardar.className =
    "w-full mt-4 rounded-xl px-4 py-3 text-sm font-bold bg-brand-green text-white active:scale-95 transition-all";
  guardar.textContent = "Guardar";
  guardar.addEventListener("click", async () => {
    const valores = {};
    for (const [id, e] of Object.entries(entradas)) {
      valores[id] = e.tipo === "numero" ? parseFloat(e.input.value) : e.input.value;
    }
    guardar.disabled = true;
    try {
      const r = await alGuardar(valores);
      if (r === false) {
        guardar.disabled = false;
        return;
      }
    } catch (err) {
      console.error("No se pudo guardar:", err);
      guardar.disabled = false;
      mostrarAviso("No se pudo guardar.");
      return;
    }
    cerrarHojaSimple();
  });
  hoja.appendChild(guardar);

  const fila = document.createElement("div");
  fila.className = "flex gap-2 mt-2";
  const cancelar = document.createElement("button");
  cancelar.className =
    "flex-1 rounded-xl px-4 py-2.5 text-sm font-semibold bg-slate-100 text-slate-600 active:scale-95 transition-all";
  cancelar.textContent = "Cancelar";
  cancelar.addEventListener("click", cerrarHojaSimple);
  fila.appendChild(cancelar);

  if (typeof alEliminar === "function") {
    const eliminar = document.createElement("button");
    eliminar.className =
      "flex-1 rounded-xl px-4 py-2.5 text-sm font-semibold bg-rose-50 text-rose-600 active:scale-95 transition-all";
    eliminar.textContent = textoEliminar || "Eliminar";
    eliminar.addEventListener("click", async () => {
      cerrarHojaSimple();
      await alEliminar();
    });
    fila.appendChild(eliminar);
  }
  hoja.appendChild(fila);

  if (ref) {
    const deshacerBtn = document.createElement("button");
    deshacerBtn.className =
      "w-full mt-2 rounded-xl px-4 py-2.5 text-xs font-semibold bg-white border border-slate-200 text-slate-600 active:scale-95 transition-all";
    deshacerBtn.textContent = "↩️ Deshacer el último cambio de este";
    deshacerBtn.addEventListener("click", async () => {
      cerrarHojaSimple();
      await deshacerUltimoDe(ref);
    });
    hoja.appendChild(deshacerBtn);
  }

  cont.appendChild(fondo);
  cont.appendChild(hoja);
  document.body.appendChild(cont);
  hojaSimpleNodo = cont;
}

// El id del movimiento si lo tiene; si no, su posicion (datos viejos).
function refDeMov(m) {
  return encodeURIComponent(m && m.id ? m.id : m.index);
}

// ---------- Hoja para editar un movimiento ----------
const hojaMovimiento = document.getElementById("hojaMovimiento");
const hojaTitulo = document.getElementById("hojaTitulo");
const hojaMonto = document.getElementById("hojaMonto");
const hojaDesc = document.getElementById("hojaDesc");
const hojaFecha = document.getElementById("hojaFecha");
const hojaHora = document.getElementById("hojaHora");
const hojaClasif = document.getElementById("hojaClasif");

let hojaMov = null;
let hojaTipo = "gasto";
let hojaAlGuardar = null;
let localesParaSelector = [];

function pintarHojaTipo() {
  document.querySelectorAll(".hoja-tipo").forEach((b) => {
    const activo = b.dataset.hojaTipo === hojaTipo;
    const esGanancia = b.dataset.hojaTipo === "ganancia";
    b.className =
      "hoja-tipo flex-1 rounded-xl py-2 text-sm font-semibold border transition-all active:scale-95 " +
      (activo
        ? esGanancia
          ? "bg-brand-green text-white border-brand-green"
          : "bg-rose-500 text-white border-rose-500"
        : "bg-white text-slate-500 border-slate-200");
  });
  pintarHojaClasif();
}

// El selector de clasificacion cambia segun el tipo: categoria para un
// gasto, fuente para una ganancia.
function pintarHojaClasif() {
  if (!hojaClasif || !hojaMov) return;
  hojaClasif.innerHTML = "";
  if (hojaMov.tipo === "caja") return;

  const etiqueta = document.createElement("p");
  etiqueta.className = "text-[11px] font-semibold text-slate-400 mb-0.5";
  etiqueta.textContent = hojaTipo === "gasto" ? "Categoría" : "De dónde vino";
  const select = document.createElement("select");
  select.id = "hojaClasifSelect";
  select.className = "w-full bg-white rounded-xl px-3 py-2.5 text-sm border border-slate-200";

  const lista = hojaTipo === "gasto" ? categoriasParaSelector : fuentesCache;
  const actual = hojaTipo === "gasto" ? hojaMov.categoriaEfectiva : hojaMov.fuenteEfectiva;
  (lista || []).forEach((c) => {
    const o = document.createElement("option");
    o.value = c.id;
    o.textContent = c.label;
    if (c.id === actual) o.selected = true;
    select.appendChild(o);
  });
  if (hojaTipo === "gasto" && !(lista || []).some((c) => c.id === "otros")) {
    const o = document.createElement("option");
    o.value = "otros";
    o.textContent = "Otros gastos";
    if (actual === "otros") o.selected = true;
    select.appendChild(o);
  }

  hojaClasif.appendChild(etiqueta);
  hojaClasif.appendChild(select);

  // Para una ganancia, ademas, de que local vino. El local se adivina por
  // la descripcion; esto permite corregirlo cuando la descripcion no basta.
  if (hojaTipo === "ganancia" && localesParaSelector.length) {
    const et2 = document.createElement("p");
    et2.className = "text-[11px] font-semibold text-slate-400 mb-0.5 mt-2";
    et2.textContent = "De qué local";
    const sel2 = document.createElement("select");
    sel2.id = "hojaLocalSelect";
    sel2.className = "w-full bg-white rounded-xl px-3 py-2.5 text-sm border border-slate-200";
    const ninguno = document.createElement("option");
    ninguno.value = "";
    ninguno.textContent = "— Que lo adivine por el texto —";
    sel2.appendChild(ninguno);
    localesParaSelector.forEach((l) => {
      const o = document.createElement("option");
      o.value = l.id;
      o.textContent = l.nombre;
      if (l.id === hojaMov.localEfectivo) o.selected = true;
      sel2.appendChild(o);
    });
    hojaClasif.appendChild(et2);
    hojaClasif.appendChild(sel2);
  }
}

function cerrarHoja() {
  hojaMovimiento.classList.add("hidden");
  hojaMovimiento.classList.remove("flex");
  hojaMov = null;
}

// m: el movimiento tal cual viene de /api/finance/movements.
// alGuardar: que repintar despues de tocar algo.
async function abrirHojaMovimiento(m, alGuardar) {
  hojaMov = m;
  const hojaDeshacerBtn = document.getElementById("hojaDeshacer");
  if (hojaDeshacerBtn) hojaDeshacerBtn.classList.toggle("hidden", !m.id);
  hojaAlGuardar = alGuardar;
  hojaTipo = m.tipo === "ganancia" ? "ganancia" : "gasto";
  hojaTitulo.textContent = m.tipo === "caja" ? "Conteo de caja" : "Editar movimiento";
  hojaMonto.value = m.monto;
  hojaDesc.value = m.descripcion || "";
  hojaFecha.value = m.fecha || "";
  hojaHora.value = (m.hora || "").slice(0, 5);

  // Las listas para clasificar, por si nunca abrio esas pantallas.
  if (!categoriasParaSelector.length) {
    try {
      const cat = await (await fetch("/api/budget/categories")).json();
      categoriasParaSelector = cat.categorias || [];
    } catch (err) {
      console.error("No se pudieron cargar las categorías:", err);
    }
  }
  if (!fuentesCache.length) await cargarFuentes();
  if (!lugaresCache.length) await fetchLugares();
  if (!localesParaSelector.length) {
    try {
      const loc = await (await fetch("/api/finance/locales")).json();
      localesParaSelector = (loc.ranking || []).map((l) => ({ id: l.id, nombre: l.nombre }));
    } catch (err) {
      console.error("No se pudieron cargar los locales:", err);
    }
  }

  document.querySelectorAll(".hoja-tipo").forEach((b) => {
    b.disabled = m.tipo === "caja";
    b.style.opacity = m.tipo === "caja" ? "0.4" : "";
  });

  pintarHojaTipo();
  hojaMovimiento.classList.remove("hidden");
  hojaMovimiento.classList.add("flex");
}

async function guardarHoja() {
  if (!hojaMov) return;
  const monto = parseFloat(hojaMonto.value);
  if (!Number.isFinite(monto) || monto <= 0) {
    mostrarAviso("El monto tiene que ser mayor que cero.");
    return;
  }
  const cuerpo = {
    monto,
    descripcion: hojaDesc.value,
    fecha: hojaFecha.value || hojaMov.fecha,
    hora: hojaHora.value || hojaMov.hora,
  };
  if (hojaMov.tipo !== "caja") cuerpo.tipo = hojaTipo;

  const select = document.getElementById("hojaClasifSelect");
  if (select && select.value) {
    if (hojaTipo === "gasto") cuerpo.categoriaId = select.value;
    else cuerpo.fuenteId = select.value;
  }
  const selLocal = document.getElementById("hojaLocalSelect");
  // Vacio = que vuelva a adivinarlo por el texto.
  if (selLocal) cuerpo.localId = selLocal.value || null;

  const resGuardado = await fetch("/api/finance/movements/" + encodeURIComponent(hojaMov.id), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cuerpo),
  });
  const guardado = await resGuardado.json().catch(() => ({}));
  cerrarHoja();
  mostrarAviso("Guardado." + textoEfectoHoy(guardado.efectivoHoy));
  if (hojaAlGuardar) await hojaAlGuardar();
}

// Borrar con vuelta atras: se guarda lo borrado y el aviso ofrece
// recrearlo por unos segundos.
async function eliminarDesdeHoja() {
  if (!hojaMov) return;
  const copia = { ...hojaMov };
  const resBorrado = await fetch("/api/finance/movements/" + encodeURIComponent(copia.id), { method: "DELETE" });
  const borrado = await resBorrado.json().catch(() => ({}));
  cerrarHoja();
  if (hojaAlGuardar) await hojaAlGuardar();

  mostrarAviso("Movimiento eliminado." + textoEfectoHoy(borrado.efectivoHoy), {
    label: "Deshacer",
    hacer: async () => {
      const resDevuelto = await fetch("/api/finance/movements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tipo: copia.tipo,
          monto: copia.monto,
          descripcion: copia.descripcion,
          fecha: copia.fecha,
          hora: copia.hora,
          categoriaId: copia.categoriaId,
          fuenteId: copia.fuenteId,
          localId: copia.localId,
        }),
      });
      const devuelto = await resDevuelto.json().catch(() => ({}));
      if (hojaAlGuardar) await hojaAlGuardar();
      mostrarAviso("Lo devolví." + textoEfectoHoy(devuelto.efectivoHoy));
    },
  });
}

if (hojaMovimiento) {
  document.querySelectorAll(".hoja-tipo").forEach((b) => {
    b.addEventListener("click", () => {
      if (b.disabled) return;
      hojaTipo = b.dataset.hojaTipo;
      pintarHojaTipo();
    });
  });
  document.getElementById("hojaGuardar").addEventListener("click", guardarHoja);
  document.getElementById("hojaCancelar").addEventListener("click", cerrarHoja);
  document.getElementById("hojaEliminar").addEventListener("click", eliminarDesdeHoja);
  const hojaDeshacerBtn = document.getElementById("hojaDeshacer");
  if (hojaDeshacerBtn) {
    hojaDeshacerBtn.addEventListener("click", async () => {
      const m = hojaMov;
      cerrarHoja();
      if (m && m.id) await deshacerUltimoDe(m.id);
    });
  }
  document.getElementById("hojaFondo").addEventListener("click", cerrarHoja);
}


// ---------- Modo oscuro ----------
// La preferencia es de este celular, no de la cuenta: por eso va en el
// navegador y no en el servidor.
const toggleOscuro = document.getElementById("toggleOscuro");
const toggleOscuroBolita = document.getElementById("toggleOscuroBolita");

function pintarToggleOscuro(activo) {
  if (!toggleOscuro) return;
  toggleOscuro.className =
    "shrink-0 rounded-full w-14 h-8 p-1 transition-all active:scale-95 " +
    (activo ? "bg-brand-green" : "bg-slate-200");
  toggleOscuroBolita.className =
    "block w-6 h-6 rounded-full bg-white shadow transition-all " + (activo ? "translate-x-6" : "");
}

function aplicarModoOscuro(activo) {
  document.body.classList.toggle("oscuro", activo);
  pintarToggleOscuro(activo);
  try {
    localStorage.setItem("modoOscuro", activo ? "1" : "0");
  } catch (err) {
    // En una ventana privada esto puede fallar; el modo igual queda
    // aplicado hasta que cierre la app.
  }
}

if (toggleOscuro) {
  let guardado = false;
  try {
    guardado = localStorage.getItem("modoOscuro") === "1";
  } catch (err) {}
  aplicarModoOscuro(guardado);
  toggleOscuro.addEventListener("click", () => aplicarModoOscuro(!document.body.classList.contains("oscuro")));
}
irAPanel("financeTabResumen");

// ---------- Buscar en todo (ver busquedaGeneral.js en el servidor) ----------
const buscarTodoOverlay = document.getElementById("buscarTodoOverlay");
const buscarTodoInput = document.getElementById("buscarTodoInput");
const buscarTodoResultados = document.getElementById("buscarTodoResultados");
let buscarTodoReloj = null;
let buscarTodoPedido = 0;

document.getElementById("openBuscarTodo").addEventListener("click", () => {
  buscarTodoOverlay.classList.remove("hidden");
  buscarTodoOverlay.classList.add("flex");
  setTimeout(() => buscarTodoInput.focus(), 50);
  if (buscarTodoInput.value.trim()) buscarEnTodo();
});
document.getElementById("closeBuscarTodo").addEventListener("click", () => {
  buscarTodoOverlay.classList.add("hidden");
  buscarTodoOverlay.classList.remove("flex");
});
buscarTodoInput.addEventListener("input", () => {
  clearTimeout(buscarTodoReloj);
  buscarTodoReloj = setTimeout(buscarEnTodo, 300);
});

function ddmmFecha(fecha) {
  const m = String(fecha || "").match(/^\d{4}-(\d{2})-(\d{2})/);
  return m ? `${m[2]}/${m[1]}` : String(fecha || "");
}

async function buscarEnTodo() {
  const q = buscarTodoInput.value.trim();
  const pedido = ++buscarTodoPedido;
  if (!q) {
    buscarTodoResultados.innerHTML = "";
    return;
  }
  let data;
  try {
    const res = await fetch(`/api/finance/buscar?q=${encodeURIComponent(q)}`);
    data = await res.json();
    if (!res.ok) throw new Error(data.error || "No se pudo buscar.");
  } catch (err) {
    if (pedido === buscarTodoPedido) buscarTodoResultados.innerHTML = `<p class="text-xs text-brand-red">${err.message}</p>`;
    return;
  }
  if (pedido !== buscarTodoPedido) return; // ya escribió otra cosa
  buscarTodoResultados.innerHTML = "";
  const secciones = data.secciones || [];
  if (!secciones.length) {
    buscarTodoResultados.innerHTML = '<p class="text-center text-sm text-slate-400 py-6">No encontré nada con eso.</p>';
    return;
  }
  secciones.forEach((s) => {
    const card = document.createElement("section");
    card.className = "card bg-white space-y-1.5";
    const cab = document.createElement("div");
    cab.className = "flex items-center justify-between gap-2";
    const titulo = document.createElement("p");
    titulo.className = "text-sm font-bold text-slate-800";
    titulo.textContent = `${s.icono} ${s.nombre}${s.total ? ` · ${s.total}` : ""}`;
    cab.appendChild(titulo);
    // Abrir la sección con lo mismo buscado (donde se puede corregir).
    const abrir = document.createElement("button");
    abrir.className = "text-[11px] font-bold text-brand-green shrink-0";
    abrir.textContent = "Abrir ›";
    abrir.addEventListener("click", () => abrirSeccionBuscada(s.id, q));
    cab.appendChild(abrir);
    card.appendChild(cab);
    if (s.soloLejanos) {
      const nota = document.createElement("p");
      nota.className = "text-[11px] text-slate-400";
      nota.textContent = "No hay iguales: estos son los más cercanos.";
      card.appendChild(nota);
    }
    s.resultados.forEach((f) => {
      const fila = document.createElement("div");
      fila.className = "flex items-start justify-between gap-2 py-1 border-t border-slate-50";
      const izq = document.createElement("div");
      izq.className = "min-w-0";
      const t = document.createElement("p");
      t.className = "text-sm text-slate-700 break-words";
      t.textContent = f.texto;
      const d = document.createElement("p");
      d.className = "text-[11px] text-slate-400";
      d.textContent = `${ddmmFecha(f.fecha)} ${f.hora || ""}${f.detalle ? ` · ${f.detalle}` : ""}`;
      izq.append(t, d);
      if (f.dif !== null && f.dif !== undefined) {
        const tag = document.createElement("span");
        tag.className = `inline-block mt-0.5 px-1.5 rounded-full text-[10px] font-bold ${
          f.exacto ? "bg-emerald-100 text-emerald-700" : f.porTexto ? "bg-sky-100 text-sky-700" : "bg-slate-100 text-slate-500"
        }`;
        tag.textContent = f.exacto ? "exacto" : f.porTexto ? "en la descripción" : Buscador.textoDiferencia(f.dif);
        izq.appendChild(tag);
      }
      const monto = document.createElement("span");
      monto.className = `shrink-0 text-sm font-bold ${f.signo === "+" ? "text-brand-green" : "text-slate-800"}`;
      monto.textContent = `${f.signo || ""}${formatSoles(f.monto)}`;
      fila.append(izq, monto);
      card.appendChild(fila);
    });
    buscarTodoResultados.appendChild(card);
  });
}

function abrirSeccionBuscada(id, q) {
  buscarTodoOverlay.classList.add("hidden");
  buscarTodoOverlay.classList.remove("flex");
  if (id === "registros") {
    irAPanel("financeTabMovimientos");
    movFiltroDesde.value = "";
    movFiltroHasta.value = "";
    movFiltroTipo.value = "";
    movFiltroTexto.value = q;
    movLejanosVisibles = 0;
    renderMovimientos();
  } else if (id === "cuentas") {
    document.getElementById("openBancos").click();
    bancosBuscar.value = q;
    bancosLejanosVisibles = 0;
    setTimeout(() => pintarMovsBancos(), 300);
  } else if (id === "deudas") {
    irAPanel("financeTabDeudas");
    debtsBuscar.value = q.replace(/\d+([.,]\d+)?/g, "").trim();
    renderDebts(deudasCache);
  } else if (id === "custodia") {
    irAPanel("financeTabAna");
  } else if (id === "faltantes") {
    irAPanel("financeTabFaltantes");
  }
}
